import { afterEach, describe, expect, it, vi } from "vitest";
import { createFumaLedger } from "./fuma-ledger";
import { USAGE_SCHEMA_VERSION } from "../fuma-db";
import { migrate } from "../migrate";
import { testDatabases } from "../test/databases";

const quote = {
  hold: 80,
  budgets: [{ id: "arya:2026-12", limit: 100 }],
};

it("cleans up multiple batches without skipping rows or releasing future holds", async () => {
  const sqlite = testDatabases.find(
    ({ name }) => name === "kysely + better-sqlite3",
  );
  if (!sqlite) throw new Error("Missing SQLite test database");
  const { client, close } = await sqlite.create();
  try {
    const ledger = createFumaLedger(client);
    const now = new Date();
    for (let i = 0; i < 102; i++) {
      await ledger.admit({
        holdId: String(i),
        subjectId: "arya",
        agent: "support",
        userMessageId: String(i),
        operationId: String(i),
        trigger: "generate",
        quote: { hold: 1, budgets: [{ id: "batch", limit: 102 }] },
        now,
        pendingTtlMs: i === 101 ? 1001 : 1000,
      });
    }
    const cutoff = new Date(now.getTime() + 1000);
    expect(await ledger.releaseExpired(cutoff)).toEqual({
      released: 101,
      kept: 0,
    });
    expect(await ledger.releaseExpired(cutoff)).toEqual({
      released: 0,
      kept: 0,
    });
    expect(await ledger.budget("batch")).toMatchObject({ used: 1 });
    expect(await ledger.summary({ budgetId: "batch" })).toMatchObject({
      counts: { released: 101, pending: 1 },
      reservedCredits: 1,
    });
    const page = await ledger.listHolds({ budgetId: "batch", limit: 100 });
    expect(page.holds).toHaveLength(100);
    expect(
      (
        await ledger.listHolds({
          budgetId: "batch",
          cursor: page.nextCursor ?? "",
        })
      ).holds,
    ).toHaveLength(2);
  } finally {
    await close();
  }
});

describe.each(testDatabases.filter(({ name }) => name.startsWith("kysely")))(
  "$name migrations",
  (factory) => {
    it("leaves an existing schema alone and propagates version failures", async () => {
      const { client, close } = await factory.create();
      try {
        const migrator = client.createMigrator();
        vi.spyOn(client, "createMigrator").mockReturnValue(migrator);
        const initialize = vi.spyOn(migrator, "migrateToLatest");
        expect(await migrator.getVersion()).toBe(USAGE_SCHEMA_VERSION);
        await migrate(client);
        const version = vi.spyOn(migrator, "getVersion");
        version.mockResolvedValueOnce("unknown");
        await expect(migrate(client)).rejects.toThrow("found unknown");
        version.mockRejectedValueOnce(new Error("offline"));
        await expect(migrate(client)).rejects.toThrow("offline");
        expect(initialize).not.toHaveBeenCalled();
      } finally {
        await close();
      }
    });
  },
);

describe.each(testDatabases)("$name ledger", (databaseFactory) => {
  let close: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it("rolls back earlier budgets and the hold if a later budget is full", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const ledger = createFumaLedger(database.client);
    const turn = {
      holdId: "multi",
      subjectId: "arya",
      agent: "support",
      userMessageId: "multi",
      operationId: "multi",
      trigger: "generate" as const,
      now: new Date(),
      pendingTtlMs: 60_000,
    };
    const first = { id: "a", limit: 100 };
    const last = { id: "b", limit: 100 };
    await ledger.admit({
      ...turn,
      holdId: "seed",
      userMessageId: "seed",
      operationId: "seed",
      quote: { hold: 60, budgets: [last] },
    });
    await expect(
      ledger.admit({ ...turn, quote: { hold: 50, budgets: [first, last] } }),
    ).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
    expect(await ledger.budget("a")).toMatchObject({ used: 0 });
    expect(await ledger.budget("b")).toMatchObject({ used: 60 });
    await ledger.admit({
      ...turn,
      quote: { hold: 40, budgets: [last, first] },
    });
    await ledger.release(turn);
    expect(await ledger.budget("a")).toMatchObject({ used: 0 });
    expect(await ledger.budget("b")).toMatchObject({ used: 60 });
  });

  it("settles or refunds each hold once when two workers finish it", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const ledger = createFumaLedger(database.client);
    const turn = {
      subjectId: "arya",
      agent: "support",
      userMessageId: "once",
      operationId: "once",
      holdId: "once",
      trigger: "generate" as const,
      quote,
      now: new Date(),
      pendingTtlMs: 60_000,
    };
    await ledger.admit(turn);
    const expire = () => ledger.releaseExpired(new Date(Date.now() + 120_000));
    const results = await Promise.all([expire(), expire()]);
    expect(results[0].released + results[1].released).toBe(1);
    expect(await ledger.budget("arya:2026-12")).toMatchObject({ used: 0 });
    const retry = { ...turn, holdId: "retry" };
    await ledger.admit(retry);
    await ledger.markLiable(retry, 60_000);
    const settle = () =>
      ledger.settle({
        ...retry,
        credits: 60,
        inputTokens: 10,
        outputTokens: 5,
      });
    const settled = await Promise.all([settle(), settle()]);
    expect(settled.map((row) => row.status).sort()).toEqual([
      "already-settled",
      "settled",
    ]);
    expect(await ledger.budget("arya:2026-12")).toMatchObject({ used: 60 });
  });

  it("isolates retries from late callbacks and rejects an expired pending hold", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const ledger = createFumaLedger(database.client);
    const old = {
      subjectId: "arya",
      agent: "support",
      userMessageId: "retry",
      operationId: "retry",
      holdId: "old",
      trigger: "generate" as const,
      quote,
      now: new Date(Date.now() - 120_000),
      pendingTtlMs: 60_000,
    };
    await ledger.admit(old);
    await expect(ledger.markLiable(old, 60_000)).rejects.toMatchObject({
      code: "STORE_UNAVAILABLE",
    });
    await ledger.releaseExpired(new Date());
    const retry = { ...old, holdId: "new", now: new Date() };
    await ledger.admit(retry);
    await expect(ledger.markLiable(old, 60_000)).rejects.toMatchObject({
      code: "STORE_UNAVAILABLE",
    });
    await ledger.release(old);
    await ledger.markLiable(retry, 60_000);
    const late = await ledger.settle({
      ...old,
      credits: 5,
      inputTokens: 2,
      outputTokens: 3,
    });
    expect(await ledger.budget("arya:2026-12")).toMatchObject({ used: 80 });
    expect(late).toEqual({ status: "expired" });
    // A later hook denies this attempt before the provider starts.
    await ledger.release(retry);
    expect(await ledger.budget("arya:2026-12")).toMatchObject({ used: 0 });
  });

  it("rejects a second turn that does not fit the remaining credit", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const ledger = createFumaLedger(database.client);
    const admit = (messageId: string) =>
      ledger.admit({
        subjectId: "arya",
        agent: "support",
        userMessageId: messageId,
        operationId: messageId,
        holdId: messageId,
        trigger: "submit-message",
        quote,
        now: new Date(),
        pendingTtlMs: 60_000,
      });

    await admit("msg-a");
    await expect(admit("msg-b")).rejects.toMatchObject({
      code: "QUOTA_EXCEEDED",
    });
    await expect(ledger.budget("arya:2026-12")).resolves.toMatchObject({
      used: 80,
      limit: 100,
    });
  });

  it("lets only one of two concurrent admits take the last credit", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const ledger = createFumaLedger(database.client);
    const admit = (messageId: string) =>
      ledger.admit({
        subjectId: "arya",
        agent: "support",
        userMessageId: messageId,
        operationId: messageId,
        holdId: messageId,
        trigger: "submit-message",
        quote,
        now: new Date(),
        pendingTtlMs: 60_000,
      });

    const results = await Promise.allSettled([
      admit("race-a"),
      admit("race-b"),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    await expect(ledger.budget("arya:2026-12")).resolves.toMatchObject({
      used: 80,
    });
  });

  it("admits both first-time reservations when the shared budget fits", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const ledger = createFumaLedger(database.client);
    await Promise.all(
      ["a", "b"].map((userMessageId) =>
        ledger.admit({
          subjectId: "arya",
          agent: "support",
          userMessageId,
          operationId: userMessageId,
          holdId: userMessageId,
          trigger: "generate",
          quote: { ...quote, hold: 50 },
          now: new Date(),
          pendingTtlMs: 60_000,
        }),
      ),
    );
    expect(await ledger.budget("arya:2026-12")).toMatchObject({
      used: 100,
      remaining: 0,
    });
  });

  it("keeps historical limits and distinguishes zero from unreported usage", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const ledger = createFumaLedger(database.client);
    const db = database.client.orm(USAGE_SCHEMA_VERSION);
    const turn = {
      subjectId: "arya",
      agent: "support",
      userMessageId: "msg-1",
      operationId: "msg-1",
      holdId: "msg-1",
      trigger: "submit-message" as const,
      quote,
      now: new Date(),
      pendingTtlMs: 60_000,
    };
    await ledger.admit(turn);
    await ledger.markLiable(turn, 60_000);
    await ledger.settle({ ...turn, credits: 120, inputTokens: 0 });
    expect(await ledger.budget("arya:2026-12")).toMatchObject({
      used: 120,
      remaining: 0,
    });
    await ledger.admit({
      ...turn,
      holdId: "msg-2",
      trigger: "regenerate-message",
      operationId: "regen",
      quote: { hold: 80, budgets: [{ id: "arya:2026-12", limit: 200 }] },
    });
    expect(
      await db.findFirst("usageHold", {
        where: (b) => b("id", "=", turn.holdId),
      }),
    ).toMatchObject({
      active: null,
      status: "settled",
      reservedCredits: 80n,
      settledCredits: 120n,
      inputTokens: 0n,
      outputTokens: null,
      closeReason: "usage",
      createdAt: turn.now,
      liableAt: expect.any(Date),
      closedAt: expect.any(Date),
    });
    expect(
      await db.findFirst("usageHoldBudget", {
        where: (b) => b("holdId", "=", turn.holdId),
      }),
    ).toMatchObject({ limitCredits: 100n });
    expect(await ledger.budget("arya:2026-12")).toMatchObject({ limit: 200 });
  });

  it("rejects orphaned and duplicate budget links and detects a missing link", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const ledger = createFumaLedger(database.client);
    const db = database.client.orm(USAGE_SCHEMA_VERSION);
    const turn = {
      subjectId: "arya",
      agent: "support",
      userMessageId: "multi",
      operationId: "multi",
      holdId: "multi",
      trigger: "generate" as const,
      now: new Date(),
      pendingTtlMs: 60_000,
      quote: {
        hold: 10,
        budgets: [
          { id: "a", limit: 50 },
          { id: "b", limit: 50 },
        ],
      },
    };
    await ledger.admit(turn);
    const link = {
      createdAt: turn.now,
      holdId: "multi",
      budgetId: "a",
      limitCredits: 50n,
    };
    await expect(db.create("usageHoldBudget", link)).rejects.toThrow();
    await expect(
      db.create("usageHoldBudget", { ...link, budgetId: "missing" }),
    ).rejects.toThrow();
    await expect(
      db.create("usageHoldBudget", { ...link, holdId: "missing" }),
    ).rejects.toThrow();
    await expect(
      db.deleteMany("usageBudget", { where: (b) => b("id", "=", "a") }),
    ).rejects.toThrow();
    await expect(
      db.deleteMany("usageHold", { where: (b) => b("id", "=", "multi") }),
    ).rejects.toThrow();

    await db.deleteMany("usageHoldBudget", {
      where: (b) => b("budgetId", "=", "b"),
    });
    await expect(ledger.release(turn)).rejects.toMatchObject({
      code: "STORE_UNAVAILABLE",
    });
    expect(await ledger.budget("a")).toMatchObject({ used: 10 });
    expect(await db.findFirst("usageHold", {})).toMatchObject({
      status: "pending",
      active: true,
    });
  });

  it("rolls back every charge if a budget would leave the safe integer range", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const ledger = createFumaLedger(database.client);
    const turn = {
      subjectId: "arya",
      agent: "support",
      userMessageId: "overflow",
      operationId: "overflow",
      holdId: "overflow",
      trigger: "generate" as const,
      now: new Date(),
      pendingTtlMs: 60_000,
    };
    const first = { id: "a", limit: Number.MAX_SAFE_INTEGER };
    const last = { id: "b", limit: Number.MAX_SAFE_INTEGER };
    await ledger.admit({
      ...turn,
      userMessageId: "seed",
      operationId: "seed",
      holdId: "seed",
      quote: { hold: Number.MAX_SAFE_INTEGER - 1, budgets: [last] },
    });
    await ledger.admit({ ...turn, quote: { hold: 1, budgets: [first, last] } });
    await ledger.markLiable(turn, 60_000);
    await expect(ledger.settle({ ...turn, credits: 2 })).rejects.toMatchObject({
      code: "STORE_UNAVAILABLE",
    });
    expect(await ledger.budget("a")).toMatchObject({ used: 1, openHolds: 1 });
    expect(await ledger.budget("b")).toMatchObject({
      used: Number.MAX_SAFE_INTEGER,
      openHolds: 2,
    });
    await ledger.settle({ ...turn, credits: 0 });
    expect(await ledger.budget("a")).toMatchObject({ used: 0 });
    expect(await ledger.budget("b")).toMatchObject({
      used: Number.MAX_SAFE_INTEGER - 1,
      openHolds: 1,
    });
  });
});
