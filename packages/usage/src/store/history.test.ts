import { describe, expect, it } from "vitest";
import { migrate } from "../migrate";
import { testDatabases } from "../test/databases";
import { createFumaLedger } from "./fuma-ledger";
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

it("keeps the in-memory history consistent with the adapters", async () => {
  expect.hasAssertions();
  await checkHistory(createMemoryLedger(), async () => {});
});

describe.each(testDatabases)("$name history", (factory) => {
  it("preserves active holds and settled retries across setup and pruning", async () => {
    expect.hasAssertions();
    const { client, close } = await factory.create();
    try {
      await checkHistory(createFumaLedger(client), async () => {
        if (factory.name.startsWith("kysely")) await migrate(client);
      });
    } finally {
      await close();
    }
  });
});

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
  await expect(
    ledger.summary({ budgetId: "a", from: new Date(1), to: new Date(1) }),
  ).rejects.toThrow(RangeError);
  await expect(ledger.pruneHistory({ before: new Date(NaN) })).rejects.toThrow(
    RangeError,
  );
});
