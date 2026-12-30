import { describe, expect, it } from "vitest";
import { prismaAdapter } from "../adapters/prisma";
import { migrate } from "../migrate";
import { testDatabases } from "../test/databases";
import { createFumaLedger } from "./fuma-ledger";
import type { ListHoldsInput } from "./history";
import type { UsageStore } from "./ledger";
import { createMemoryLedger } from "./memory-ledger";

async function checkHistory(ledger: UsageStore, reopen: () => Promise<void>) {
  const now = new Date();
  const next = new Date(now.getTime() + 1);
  const turn = (id: string) => ({
    holdId: id,
    subjectId: "arya",
    agent: "support",
    userMessageId: id,
    operationId: id,
    trigger: "generate" as const,
    modelId: "small",
    provider: "test",
    now,
    pendingTtlMs: 60_000,
    quote: {
      hold: 10,
      budgets: [
        { id: "org", limit: 500 },
        { id: "user", limit: 100 },
      ],
      pricingVersion: "v1",
      metadata: { chat: "آزمایش" },
    },
  });
  const a = turn("a");
  await ledger.admit(a);
  await ledger.markLiable(a, 60_000);
  await ledger.settle({
    ...a,
    credits: 5,
    inputTokens: 10,
    outputTokens: 3,
    cacheReadTokens: 0,
    reasoningTokens: 1,
  });
  await ledger.admit(turn("b"));
  await ledger.release(turn("b"));
  await ledger.admit(turn("c"));
  await ledger.markLiable(turn("c"), 60_000);
  await ledger.admit({ ...turn("d"), now: next });
  await ledger.admit({
    ...turn("other"),
    quote: { hold: 1, budgets: [{ id: "other", limit: 10 }] },
  });

  await reopen();
  expect(await ledger.getOperation(a)).toEqual({
    attemptId: "a",
    status: "settled",
    pruned: false,
  });
  expect(await ledger.getOperation(turn("b"))).toBeNull();
  expect(await ledger.getOperation(turn("c"))).toEqual({
    attemptId: "c",
    status: "liable",
    pruned: false,
  });
  for (const other of [
    { ...a, subjectId: "other" },
    { ...a, agent: "other" },
    { ...a, trigger: "submit-message" as const },
    { ...a, operationId: "missing" },
  ]) {
    expect(await ledger.getOperation(other)).toBeNull();
  }
  const snapshot = await ledger.getHold({ id: "a" });
  expect(snapshot).toMatchObject({
    status: "settled",
    reservedCredits: 10,
    settledCredits: 5,
    createdAt: now,
    inputTokens: 10,
    outputTokens: 3,
    cacheReadTokens: 0,
    cacheWriteTokens: null,
    reasoningTokens: 1,
    closeReason: "usage",
    pricingVersion: "v1",
    metadata: { chat: "آزمایش" },
    provider: "test",
    modelId: "small",
    budgets: a.quote.budgets,
  });
  expect(await ledger.getHold({ id: "missing" })).toBeNull();
  const first = await ledger.listHolds({ budgetId: "org", limit: 2 });
  expect(first.holds.map((row) => row.id)).toEqual(["d", "c"]);
  expect(first.nextCursor).toBeTruthy();
  const last = await ledger.listHolds({
    budgetId: "org",
    limit: 2,
    cursor: first.nextCursor ?? "",
  });
  expect(last.holds.map((row) => row.id)).toEqual(["b", "a"]);
  expect(last.nextCursor).toBeNull();
  expect(
    (await ledger.listHolds({ budgetId: "user", status: "liable" })).holds.map(
      (row) => row.id,
    ),
  ).toEqual(["c"]);
  expect(
    (await ledger.listHolds({ status: "pending" })).holds.map((row) => row.id),
  ).toEqual(["d", "other"]);
  expect(
    (await ledger.listHolds({ budgetId: "org", status: "pending" })).holds.map(
      (row) => row.id,
    ),
  ).toEqual(["d"]);
  expect(
    (await ledger.listHolds({ budgetId: "other", status: "liable" })).holds,
  ).toEqual([]);
  expect(
    await ledger.summary({ budgetId: "org", from: now, to: next }),
  ).toEqual({
    budgetId: "org",
    counts: { pending: 0, liable: 1, settled: 1, released: 1 },
    reservedCredits: 10,
    settledCredits: 5,
    unreported: 0,
    overHoldCount: 0,
    overHoldCredits: 0,
    expiredLiableCount: 0,
    expiredLiableCredits: 0,
    inputTokens: 10,
    outputTokens: 3,
    cacheReadTokens: 0,
    cacheWriteTokens: null,
    reasoningTokens: 1,
  });
  expect(await ledger.summary({ budgetId: "user", from: next })).toMatchObject({
    reservedCredits: 10,
    settledCredits: 0,
    inputTokens: null,
  });
  const retry = { ...a, holdId: "retry" };
  await expect(ledger.admit(retry)).rejects.toMatchObject({
    code: "TURN_SETTLED",
  });
  await expect(
    ledger.admit({ ...turn("c"), holdId: "repeat" }),
  ).rejects.toMatchObject({ code: "TURN_IN_PROGRESS" });
  const before = new Date(Date.now() + 120_000);
  expect(await ledger.pruneHistory({ before, limit: 1 })).toEqual({
    pruned: 1,
  });
  expect(await ledger.pruneHistory({ before })).toEqual({ pruned: 1 });
  expect(await ledger.pruneHistory({ before })).toEqual({ pruned: 0 });
  expect(await ledger.getHold({ id: "a" })).toBeNull();
  expect(await ledger.getOperation(a)).toEqual({
    attemptId: "a",
    status: "settled",
    pruned: true,
  });
  expect(
    await ledger.getOperation({ ...a, trigger: "submit-message" }),
  ).toBeNull();
  expect(await ledger.budget("org")).toMatchObject({ used: 25 });
  expect(await ledger.summary({ budgetId: "org" })).toMatchObject({
    settledCredits: 0,
    reservedCredits: 20,
  });
  await expect(ledger.admit(retry)).rejects.toMatchObject({
    code: "TURN_SETTLED",
  });
  await ledger.admit({ ...turn("b"), holdId: "retry-b" });
  expect(await ledger.getOperation(turn("b"))).toEqual({
    attemptId: "retry-b",
    status: "pending",
    pruned: false,
  });
  const regen = {
    ...retry,
    operationId: "regen-a",
    trigger: "regenerate-message" as const,
  };
  await ledger.admit(regen);
  await ledger.markLiable(regen, 60_000);
  await ledger.releaseExpired(before);
  expect(await ledger.getOperation(turn("b"))).toBeNull();
  expect(await ledger.getOperation(regen)).toEqual({
    attemptId: "retry",
    status: "settled",
    pruned: false,
  });
  expect(await ledger.summary({ budgetId: "org" })).toMatchObject({
    settledCredits: 20,
    reservedCredits: 0,
    unreported: 2,
  });
  expect(await ledger.pruneHistory({ before })).toEqual({ pruned: 0 });
  expect(await ledger.pruneHistory({ before: new Date(+before + 1) })).toEqual({
    pruned: 5,
  });
  expect(await ledger.getOperation(regen)).toEqual({
    attemptId: "retry",
    status: "settled",
    pruned: true,
  });
  expect(
    await ledger.getOperation({ ...regen, trigger: "continue" }),
  ).toBeNull();
  expect(await ledger.budget("org")).toMatchObject({ used: 25 });
  await expect(ledger.admit({ ...a, holdId: "again" })).rejects.toMatchObject({
    code: "TURN_SETTLED",
  });
}

async function checkFilters(ledger: UsageStore) {
  const from = new Date();
  const to = new Date(+from + 1);
  const scope = { budgetId: "team", subjectId: " آریا ", agent: "support" };
  const turn = (id: string) => ({
    holdId: id,
    subjectId: scope.subjectId,
    agent: scope.agent,
    userMessageId: id,
    operationId: id,
    trigger: "generate" as const,
    now: from,
    pendingTtlMs: 60_000,
    quote: {
      hold: 10,
      budgets: [
        { id: "team", limit: 500 },
        { id: "month", limit: 500 },
      ],
    },
  });
  const settled = turn("a");
  const otherSubject = {
    ...turn("b"),
    subjectId: scope.subjectId.trim(),
    trigger: "submit-message" as const,
  };
  const otherAgent = { ...turn("c"), agent: "Support" };
  for (const attempt of [settled, otherSubject, otherAgent]) {
    await ledger.admit(attempt);
    await ledger.markLiable(attempt, 60_000);
  }
  await ledger.settle({
    ...settled,
    credits: 6,
    inputTokens: 4,
    outputTokens: 0,
  });
  await ledger.settle({ ...otherSubject, credits: 12 });
  await ledger.settle({ ...otherAgent, credits: 3, outputTokens: 1 });
  await ledger.admit(turn("d"));
  await ledger.markLiable(turn("d"), 60_000);
  await ledger.admit(turn("e"));
  await ledger.release(turn("e"));
  await ledger.admit({ ...turn("f"), now: to });
  await ledger.admit({
    ...turn("g"),
    quote: { hold: 10, budgets: [{ id: "month", limit: 500 }] },
  });

  const window = { ...scope, from, to };
  const page = await ledger.listHolds(window);
  expect(page.holds.map(({ id }) => id)).toEqual(["e", "d", "a"]);
  expect(page.nextCursor).toBeNull();
  expect(await ledger.summary(window)).toMatchObject({
    counts: { pending: 0, liable: 1, settled: 1, released: 1 },
    reservedCredits: 10,
    settledCredits: 6,
    inputTokens: 4,
    outputTokens: 0,
    unreported: 0,
  });
  expect(
    await ledger.summary({ budgetId: "team", subjectId: scope.subjectId }),
  ).toMatchObject({
    settledCredits: 9,
    reservedCredits: 20,
    outputTokens: 1,
    unreported: 0,
  });
  expect(
    await ledger.summary({ budgetId: "team", agent: scope.agent }),
  ).toMatchObject({
    settledCredits: 18,
    reservedCredits: 20,
    outputTokens: 0,
    unreported: 1,
  });
  expect(await ledger.summary({ ...scope, agent: "missing" })).toMatchObject({
    counts: { pending: 0, liable: 0, settled: 0, released: 0 },
    reservedCredits: 0,
    settledCredits: 0,
    inputTokens: null,
    outputTokens: null,
  });
  const team = { budgetId: scope.budgetId, from, to };
  const byAgent = await ledger.breakdown({ ...team, by: "agent" });
  expect(byAgent.total).toEqual(await ledger.summary(team));
  expect(byAgent.groups).toEqual([
    {
      key: scope.agent,
      ...(await ledger.summary({ ...team, agent: scope.agent })),
    },
    {
      key: otherAgent.agent,
      ...(await ledger.summary({ ...team, agent: otherAgent.agent })),
    },
  ]);
  const byMember = await ledger.breakdown({
    ...team,
    agent: scope.agent,
    by: "subjectId",
  });
  expect(byMember.groups).toMatchObject([
    {
      key: otherSubject.subjectId,
      settledCredits: 12,
      inputTokens: null,
      outputTokens: null,
      unreported: 1,
    },
    {
      key: scope.subjectId,
      counts: { pending: 0, liable: 1, settled: 1, released: 1 },
      reservedCredits: 10,
      settledCredits: 6,
      outputTokens: 0,
      unreported: 0,
    },
  ]);
  expect(await ledger.breakdown({ ...team, by: "source" })).toMatchObject({
    total: byAgent.total,
    groups: [
      { key: "chat", settledCredits: 12, reservedCredits: 0 },
      { key: "job", settledCredits: 9, reservedCredits: 10 },
    ],
  });
  expect(await ledger.budget("team")).toMatchObject({ used: 41 });

  const ids = async (input: ListHoldsInput) =>
    (await ledger.listHolds(input)).holds.map(({ id }) => id);
  expect(await ids({ agent: scope.agent, status: "settled" })).toEqual([
    "b",
    "a",
  ]);
  expect(await ids({ subjectId: scope.subjectId, status: "settled" })).toEqual([
    "c",
    "a",
  ]);
  expect(await ids({ ...scope, status: "settled" })).toEqual(["a"]);
  expect(await ids({ ...scope, status: "pending" })).toEqual(["f"]);
  expect(await ids({ ...scope, from: to })).toEqual(["f"]);
  expect(await ids({ agent: scope.agent, subjectId: scope.subjectId })).toEqual(
    ["f", "g", "e", "d", "a"],
  );
  await ledger.pruneHistory({ before: new Date(Date.now() + 1000) });
  expect(await ids(scope)).toEqual(["f", "d"]);
  const retained = await ledger.breakdown({ ...scope, by: "source" });
  expect(retained.groups).toEqual([{ key: "job", ...retained.total }]);
  expect(
    await ledger.breakdown({
      ...team,
      by: "agent",
      subjectId: otherSubject.subjectId,
    }),
  ).toMatchObject({
    total: { settledCredits: 0, reservedCredits: 0, inputTokens: null },
    groups: [],
  });
  expect(await ledger.summary(scope)).toMatchObject({
    counts: { pending: 1, liable: 1, settled: 0, released: 0 },
    reservedCredits: 20,
    settledCredits: 0,
    inputTokens: null,
  });
  expect(await ledger.budget("team")).toMatchObject({ used: 41 });
}

describe.each([...testDatabases, { name: "memory", create: undefined }])(
  "$name history",
  (factory) => {
    async function withLedger(check: typeof checkHistory) {
      if (!factory.create) return check(createMemoryLedger(), async () => {});
      const { client, close } = await factory.create();
      try {
        await check(createFumaLedger(client), async () => {
          if (factory.name.startsWith("kysely")) await migrate(client);
        });
      } finally {
        await close();
      }
    }

    it("preserves active holds and settled retries across setup and pruning", async () => {
      expect.hasAssertions();
      await withLedger(checkHistory);
    });

    it("measures per-attempt excess and only counts expiry that kept a charge", async () => {
      await withLedger(async (ledger) => {
        const now = new Date();
        const scope = { budgetId: "team" };
        const turn = (id: string, agent = "support") => ({
          holdId: id,
          agent,
          subjectId: "arya",
          userMessageId: id,
          operationId: id,
          trigger: "generate" as const,
          quote: {
            hold: 10,
            budgets: [
              { id: "team", limit: 200 },
              { id: "user", limit: 200 },
            ],
          },
          now,
          pendingTtlMs: 60_000,
        });
        for (const credits of [17, 3, 10]) {
          const input = turn(String(credits));
          await ledger.admit(input);
          await ledger.markLiable(input, 60_000);
          await ledger.settle({ ...input, credits, inputTokens: 1 });
        }
        const liable = turn("liable", "writer");
        await ledger.admit(liable);
        await ledger.markLiable(liable, 60_000);
        await ledger.admit(turn("pending", "writer"));
        const cutoff = new Date(+now + 120_000);
        expect(await ledger.releaseExpired(cutoff)).toEqual({
          kept: 1,
          released: 1,
        });
        const total = await ledger.summary(scope);
        expect(total).toMatchObject({
          settledCredits: 40,
          unreported: 1,
          overHoldCount: 1,
          overHoldCredits: 7,
          expiredLiableCount: 1,
          expiredLiableCredits: 10,
        });
        const report = await ledger.breakdown({ ...scope, by: "agent" });
        expect(report.total).toEqual(total);
        expect(report.groups).toMatchObject([
          {
            key: "support",
            overHoldCount: 1,
            overHoldCredits: 7,
            expiredLiableCount: 0,
            expiredLiableCredits: 0,
          },
          {
            key: "writer",
            overHoldCount: 0,
            overHoldCredits: 0,
            expiredLiableCount: 1,
            expiredLiableCredits: 10,
          },
        ]);
        expect(
          await ledger.summary({ ...scope, agent: "writer" }),
        ).toMatchObject({
          overHoldCount: 0,
          expiredLiableCredits: 10,
        });
        expect(await ledger.summary({ budgetId: "user" })).toEqual({
          ...total,
          budgetId: "user",
        });
        await ledger.pruneHistory({ before: new Date(+cutoff + 1) });
        expect(await ledger.summary(scope)).toMatchObject({
          overHoldCount: 0,
          overHoldCredits: 0,
          expiredLiableCount: 0,
          expiredLiableCredits: 0,
        });
        expect(await ledger.budget("team")).toMatchObject({ used: 40 });
      });
    });

    it("groups configured models and UTC periods and bounds cleanup across both states", async () => {
      expect.hasAssertions();
      await withLedger(async (ledger) => {
        const scope = { budgetId: "team" };
        const turn = (id: string, now: Date) => ({
          holdId: id,
          agent: "support",
          subjectId: "arya",
          userMessageId: id,
          operationId: id,
          trigger: "generate" as const,
          quote: {
            hold: 10,
            budgets: [{ id: "team", limit: 100, maxOpenHolds: 3 }],
          },
          now,
          pendingTtlMs: 60_000,
        });
        const first = turn("early", new Date("2000-12-31T23:59:59.999Z"));
        const second = {
          ...turn("late", new Date("2001-01-01T00:00:00.000Z")),
          modelId: "small",
          provider: "test",
        };
        const third = {
          ...turn("live", new Date()),
          provider: "test",
          modelId: "unknown",
        };
        await ledger.admit(first);
        await ledger.admit(second);
        await ledger.admit(third);
        await ledger.markLiable(third, 60_000);
        expect(
          await ledger.breakdown({ ...scope, by: "modelId" }),
        ).toMatchObject({
          groups: [
            { key: "small", reservedCredits: 10 },
            { key: "unknown", reservedCredits: 10 },
          ],
          unattributed: { reservedCredits: 10 },
          total: { reservedCredits: 30 },
        });
        expect(
          await ledger.breakdown({ ...scope, by: "provider" }),
        ).toMatchObject({
          groups: [{ key: "test", reservedCredits: 20 }],
          unattributed: { reservedCredits: 10 },
        });
        expect(
          await ledger.summary({
            ...scope,
            provider: "test",
            modelId: "small",
          }),
        ).toMatchObject({ reservedCredits: 10 });
        expect(
          (await ledger.listHolds({ ...scope, modelId: "small" })).holds.map(
            (row) => row.id,
          ),
        ).toEqual(["late"]);
        for (const [by, start] of [
          ["hour", "2000-12-31T23:00:00.000Z"],
          ["day", "2000-12-31T00:00:00.000Z"],
          ["month", "2000-12-01T00:00:00.000Z"],
        ] as const) {
          const report = await ledger.breakdown({
            ...scope,
            by,
            to: new Date("2001-01-01T00:00:00.001Z"),
          });
          expect(report.groups.map((g) => g.key)).toEqual([
            start,
            second.now.toISOString(),
          ]);
          expect(report.total.reservedCredits).toBe(20);
        }
        const now = new Date(Date.now() + 120_000);
        expect(await ledger.releaseExpired(now, 1)).toEqual({
          released: 1,
          kept: 0,
        });
        expect((await ledger.getHold({ id: "early" }))?.status).toBe(
          "released",
        );
        expect(await ledger.budget("team")).toMatchObject({
          openHolds: 2,
          used: 20,
        });
        expect(await ledger.releaseExpired(now, 2)).toEqual({
          released: 1,
          kept: 1,
        });
        expect(await ledger.budget("team")).toMatchObject({
          openHolds: 0,
          used: 10,
        });
        expect(await ledger.releaseExpired(now, 1)).toEqual({
          released: 0,
          kept: 0,
        });
      });
    });

    it("keeps exact keys, partial counts and safe totals on the aggregate path", async () => {
      expect.hasAssertions();
      await withLedger(async (ledger) => {
        const budgetId = "team?'نمونه";
        const now = new Date();
        const scope = {
          budgetId,
          from: now,
          to: new Date(+now + 1),
          agent: "a?'",
          modelId: "",
        };
        for (const id of ["one", "two", "three"]) {
          const turn = {
            holdId: id,
            agent: scope.agent,
            subjectId: "a",
            userMessageId: id,
            operationId: id,
            trigger: "generate" as const,
            modelId: "",
            now,
            pendingTtlMs: 60_000,
            quote: { hold: 1, budgets: [{ id: budgetId, limit: 50 }] },
          };
          await ledger.admit(turn);
          await ledger.markLiable(turn, 60_000);
          await ledger.settle({
            ...turn,
            credits: 1,
            inputTokens: id === "one" ? 0 : undefined,
            outputTokens: id === "three" ? 1 : undefined,
          });
        }
        const report = await ledger.breakdown({ ...scope, by: "modelId" });
        expect(report.total).toMatchObject({
          settledCredits: 3,
          inputTokens: 0,
          outputTokens: 1,
          unreported: 1,
        });
        expect(report.groups).toEqual([{ key: "", ...report.total }]);
        expect(await ledger.summary({ budgetId, agent: "a" })).toMatchObject({
          settledCredits: 0,
        });
        for (const id of ["large", "more"]) {
          const turn = {
            holdId: id,
            agent: "other",
            subjectId: "a",
            userMessageId: id,
            operationId: id,
            trigger: "generate" as const,
            now,
            pendingTtlMs: 60_000,
            quote: { hold: 1, budgets: [{ id: budgetId, limit: 50 }] },
          };
          await ledger.admit(turn);
          await ledger.markLiable(turn, 60_000);
          await ledger.settle({
            ...turn,
            credits: 1,
            inputTokens: Number.MAX_SAFE_INTEGER,
          });
        }
        await expect(ledger.summary({ budgetId })).rejects.toMatchObject({
          code: "STORE_UNAVAILABLE",
        });
      });
    });

    it("filters a shared budget by exact subject, agent and admission time", async () => {
      expect.hasAssertions();
      await withLedger(checkFilters);
    });
  },
);

it("paginates sparse budget matches across empty batches at the same timestamp", async () => {
  const sqlite = testDatabases.find(
    ({ name }) => name === "kysely + better-sqlite3",
  );
  if (!sqlite) throw new Error("Missing SQLite test database");
  const { client, close } = await sqlite.create();
  try {
    const ledger = createFumaLedger(client);
    const now = new Date();
    const scope = { budgetId: "team", agent: "support", subjectId: "arya" };
    // Descending IDs 201..102 yield no matches. Only 101 and 000 match
    // in the next two batches, so a one-row page must look past 100 misses.
    for (let i = 0; i < 202; i++) {
      const id = String(i).padStart(3, "0");
      await ledger.admit({
        holdId: id,
        agent: i > 101 ? "sales" : scope.agent,
        subjectId: i > 0 && i < 101 ? "other" : scope.subjectId,
        userMessageId: id,
        operationId: id,
        trigger: "generate",
        quote: { hold: 1, budgets: [{ id: scope.budgetId, limit: 202 }] },
        now,
        pendingTtlMs: 60_000,
      });
    }
    const first = await ledger.listHolds({ ...scope, limit: 1 });
    expect(first.holds.map(({ id }) => id)).toEqual(["101"]);
    expect(first.nextCursor).toBeTruthy();
    const last = await ledger.listHolds({
      ...scope,
      limit: 1,
      cursor: first.nextCursor ?? "",
    });
    expect(last.holds.map(({ id }) => id)).toEqual(["000"]);
    expect(last.nextCursor).toBeNull();
    expect(await ledger.summary(scope)).toMatchObject({
      reservedCredits: 2,
      counts: { pending: 2 },
    });
    expect(
      await ledger.breakdown({ budgetId: scope.budgetId, by: "agent" }),
    ).toMatchObject({
      total: { reservedCredits: 202 },
      groups: [
        { key: "support", reservedCredits: 102 },
        { key: "sales", reservedCredits: 100 },
      ],
    });
    expect(await ledger.breakdown({ ...scope, by: "subjectId" })).toMatchObject(
      {
        groups: [{ key: "arya", reservedCredits: 2 }],
      },
    );
  } finally {
    await close();
  }
});

it.each(["", "x".repeat(64), 'tenant".other', "tenant?"])(
  "rejects invalid PostgreSQL report schema %j before executing SQL",
  (reportSchema) => {
    expect(() =>
      prismaAdapter({
        prisma: undefined,
        provider: "postgresql",
        reportSchema,
      }),
    ).toThrow(TypeError);
  },
);

it("validates pagination, windows and cleanup before touching history", async () => {
  const ledger = createMemoryLedger();
  for (const input of [
    { limit: 0 },
    { limit: 101 },
    { cursor: "bad" },
    { from: new Date(NaN) },
    { budgetId: " " },
  ]) {
    await expect(ledger.listHolds(input)).rejects.toThrow(RangeError);
  }
  for (const value of [" ", "a\0b", "\ud800", "x".repeat(256)]) {
    for (const input of [{ agent: value }, { subjectId: value }]) {
      await expect(ledger.listHolds(input)).rejects.toThrow(RangeError);
      await expect(ledger.summary({ budgetId: "a", ...input })).rejects.toThrow(
        RangeError,
      );
    }
  }
  await expect(
    // @ts-expect-error A subject alone cannot select a budget for a report.
    ledger.summary({ subjectId: "arya" }),
  ).rejects.toThrow(RangeError);
  await expect(
    // @ts-expect-error Grouping cannot expose other stored fields.
    ledger.breakdown({ budgetId: "team", by: "metadata" }),
  ).rejects.toThrow(RangeError);
  await expect(
    // @ts-expect-error A breakdown requires a single budget.
    ledger.breakdown({ by: "agent" }),
  ).rejects.toThrow(RangeError);
  await expect(
    ledger.summary({ budgetId: "a", from: new Date(1), to: new Date(1) }),
  ).rejects.toThrow(RangeError);
  await expect(ledger.pruneHistory({ before: new Date(NaN) })).rejects.toThrow(
    RangeError,
  );
});
