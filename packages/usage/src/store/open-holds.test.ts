import { describe, expect, it } from "vitest";
import { currentOrm } from "../fuma-db";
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

describe.each([...testDatabases, { name: "memory", create: undefined }])(
  "$name open holds",
  (factory) => {
    it("reserves every slot atomically and frees each slot exactly once", async () => {
      expect.hasAssertions();
      if (!factory.create) return checkCapacity(createMemoryLedger());
      const { client, close } = await factory.create();
      try {
        await checkCapacity(createFumaLedger(client));
      } finally {
        await close();
      }
    });
  },
);
