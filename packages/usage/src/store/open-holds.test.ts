import { describe, expect, it } from "vitest";
import { currentOrm } from "../fuma-db";
import { usageApi } from "../plugin/api";
import { testDatabases } from "../test/databases";
import { createFumaLedger } from "./fuma-ledger";
import type { AdmitInput, BudgetQuote, UsageStore } from "./ledger";
import { createMemoryLedger } from "./memory-ledger";

function turn(id: string, ...budgets: BudgetQuote[]): AdmitInput {
  return {
    holdId: id,
    subjectId: id,
    agent: "support",
    trigger: "generate",
    operationId: id,
    userMessageId: id,
    now: new Date(),
    pendingTtlMs: 60_000,
    quote: { hold: 10, budgets },
  };
}

const full = { code: "TOO_MANY_OPEN_HOLDS", status: 429, retryable: true };

it.each(testDatabases)(
  "$name denies a full budget without overflowing the counter",
  async (factory) => {
    const { client, close } = await factory.create();
    try {
      const ledger = createFumaLedger(client);
      const budget = {
        id: "busy",
        limit: 3_000_000_000,
        maxOpenHolds: 2_147_483_647,
      };
      await currentOrm(client).create("usageBudget", {
        id: budget.id,
        usedCredits: BigInt(budget.maxOpenHolds),
        limitCredits: BigInt(budget.limit),
        openHolds: budget.maxOpenHolds,
        maxOpenHolds: budget.maxOpenHolds,
      });
      const before = await ledger.budget(budget.id);
      await expect(ledger.admit(turn("blocked", budget))).rejects.toMatchObject(
        full,
      );
      await expect(
        ledger.admit(turn("uncapped", { id: budget.id, limit: budget.limit })),
      ).rejects.toMatchObject({ code: "STORE_UNAVAILABLE" });
      expect(await ledger.budget(budget.id)).toEqual(before);
      expect(await ledger.getHold({ id: "blocked" })).toBeNull();
    } finally {
      await close();
    }
  },
);

async function checkCapacity(ledger: UsageStore) {
  const team = { id: "team", limit: 500, maxOpenHolds: 2 };
  const personal = { id: "personal", limit: 100, maxOpenHolds: 1 };
  const first = turn("first", team, personal);
  const second = turn("second", team);
  await ledger.admit(first);
  await expect(ledger.admit(turn("blocked", personal))).rejects.toMatchObject(
    full,
  );
  await expect(
    ledger.admit(turn("out-of-credit", { ...personal, limit: 10 })),
  ).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
  await ledger.markLiable(first, 60_000);
  await ledger.admit(second);
  await expect(
    ledger.admit({ ...second, holdId: "duplicate" }),
  ).rejects.toMatchObject({
    code: "TURN_IN_PROGRESS",
  });
  const third = turn("third", { ...team, limit: 900 }, { id: "a", limit: 100 });
  await expect(ledger.admit(third)).rejects.toMatchObject(full);
  expect(await ledger.getOperation(third)).toBeNull();
  expect(await ledger.getHold({ id: third.holdId })).toBeNull();
  expect(await ledger.budget("a")).toMatchObject({
    used: 0,
    openHolds: 0,
    limit: 0,
  });
  expect(await ledger.budget("team")).toMatchObject({
    used: 20,
    limit: 500,
    openHolds: 2,
    maxOpenHolds: 2,
  });

  // Charging the full reservation changes no credits but frees one slot.
  await ledger.settle({ ...first, credits: 10 });
  await ledger.settle({ ...first, credits: 10 });
  expect(await ledger.budget("personal")).toMatchObject({
    used: 10,
    openHolds: 0,
  });
  expect(await ledger.budget("team")).toMatchObject({ used: 20, openHolds: 1 });
  await ledger.admit(third);
  await expect(
    ledger.admit({ ...first, holdId: "replay" }),
  ).rejects.toMatchObject({
    code: "TURN_SETTLED",
  });
  await ledger.release(third);
  await ledger.release(third);
  await ledger.markLiable(second, 60_000);
  await ledger.abandon(second);

  // Lowering a cap does not cancel open work. Uncapped turns still count.
  const smaller = { ...team, maxOpenHolds: 1 };
  await expect(ledger.admit(turn("late", smaller))).rejects.toMatchObject(full);
  await ledger.admit(turn("uncapped", { id: team.id, limit: team.limit }));
  expect(await ledger.budget("team")).toMatchObject({
    openHolds: 2,
    maxOpenHolds: null,
  });
  expect((await ledger.getHold({ id: second.holdId }))?.budgets).toEqual([
    team,
  ]);
  await expect(ledger.admit(turn("next", team))).rejects.toMatchObject(full);
  const now = new Date(Date.now() + 120_000);
  expect(await ledger.releaseExpired(now)).toEqual({ released: 1, kept: 1 });
  expect(await ledger.releaseExpired(now)).toEqual({ released: 0, kept: 0 });
  await ledger.pruneHistory({ before: new Date(+now + 1) });
  expect(await ledger.budget("team")).toMatchObject({ used: 20, openHolds: 0 });
  await ledger.admit(turn("next", smaller));
  expect(await ledger.budget("team")).toMatchObject({
    used: 30,
    openHolds: 1,
    maxOpenHolds: 1,
  });
}

async function checkDeferral(ledger: UsageStore) {
  const api = usageApi(ledger);
  const team = { id: "team", limit: 100, maxOpenHolds: 2 };
  const released = turn("released", team);
  await ledger.admit(released);
  await ledger.release(released);
  const billed = turn("billed", team);
  const pending = turn("other", team);
  const id = billed.holdId;
  const now = new Date(Date.now() + 120_000);
  const until = new Date(+now + 60_000);
  await ledger.admit(billed);
  await ledger.markLiable(billed, 1_000);
  await ledger.admit(pending);
  for (const other of ["missing", released.holdId, pending.holdId]) {
    expect(await api.deferExpiry({ id: other, until })).toEqual({
      status: "not-liable",
    });
  }
  const deadline = new Date(until);
  const extension = api.deferExpiry({ id, until: deadline });
  deadline.setTime(0);
  expect(await extension).toEqual({ status: "deferred" });
  for (const earlier of [now, until]) {
    expect(await api.deferExpiry({ id, until: earlier })).toEqual({
      status: "unchanged",
    });
  }
  expect(await api.getHold({ id })).toMatchObject({
    status: "liable",
    expiresAt: until,
  });
  expect(await api.releaseExpired({ now, limit: 1 })).toEqual({
    released: 1,
    kept: 0,
  });
  expect(await api.budget(team)).toMatchObject({ used: 10, openHolds: 1 });
  await expect(
    ledger.admit(turn("blocked", { ...team, maxOpenHolds: 1 })),
  ).rejects.toMatchObject(full);
  expect(await api.recoverSettlement({ id, credits: 3 })).toEqual({
    status: "settled",
  });
  expect(await api.deferExpiry({ id, until })).toEqual({
    status: "already-settled",
  });
  expect(await api.budget(team)).toMatchObject({ used: 3, openHolds: 0 });

  const late = turn("late", team);
  await ledger.admit(late);
  await ledger.markLiable(late, 1_000);
  await api.deferExpiry({ id: late.holdId, until });
  expect(await api.releaseExpired({ now: new Date(+until - 1) })).toEqual({
    released: 0,
    kept: 0,
  });
  expect(await api.releaseExpired({ now: until })).toEqual({
    released: 0,
    kept: 1,
  });
  expect(
    await api.deferExpiry({ id: late.holdId, until: new Date(+until + 1) }),
  ).toEqual({ status: "expired" });
  expect(await api.recoverSettlement({ id: late.holdId, credits: 3 })).toEqual({
    status: "expired",
  });
  expect(await api.budget(team)).toMatchObject({ used: 13, openHolds: 0 });
}

it("rejects invalid attempt IDs and non-future deadlines", async () => {
  const api = usageApi(createMemoryLedger());
  for (const id of ["", " ", "a".repeat(37), "bad\0id"]) {
    await expect(
      api.deferExpiry({ id, until: new Date(Date.now() + 60_000) }),
    ).rejects.toThrow(RangeError);
  }
  for (const until of [new Date(0), new Date(), new Date(NaN)]) {
    await expect(api.deferExpiry({ id: "attempt", until })).rejects.toThrow(
      RangeError,
    );
  }
});

describe.each([...testDatabases, { name: "memory", create: undefined }])(
  "$name open holds",
  (factory) => {
    it.each([
      [
        "reserves every slot atomically and frees each slot exactly once",
        checkCapacity,
      ],
      [
        "defers only one liable attempt and preserves the deadline across retries",
        checkDeferral,
      ],
    ] as const)("%s", async (_, check) => {
      expect.hasAssertions();
      if (!factory.create) return check(createMemoryLedger());
      const { client, close } = await factory.create();
      try {
        await check(createFumaLedger(client));
      } finally {
        await close();
      }
    });
  },
);
