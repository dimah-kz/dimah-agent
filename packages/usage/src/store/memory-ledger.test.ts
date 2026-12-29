import { describe, expect, it } from "vitest";
import { createMemoryLedger } from "./memory-ledger";

const quote = {
  hold: 80,
  budgets: [{ id: "arya:2026-12", limit: 100 }],
};

function admit(
  ledger: ReturnType<typeof createMemoryLedger>,
  messageId: string,
) {
  return ledger.admit({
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
}

describe("memory ledger", () => {
  it("lets only one of two concurrent turns take the last credit", async () => {
    const ledger = createMemoryLedger();
    const results = await Promise.allSettled([
      admit(ledger, "msg-a"),
      admit(ledger, "msg-b"),
    ]);
    const rejected = results.filter((result) => result.status === "rejected");
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const budget = await ledger.budget("arya:2026-12");
    expect(budget.used).toBe(80);
  });

  it("settles from actual credits and returns the unused hold", async () => {
    const ledger = createMemoryLedger();
    await admit(ledger, "msg-1");
    await ledger.markLiable(
      {
        subjectId: "arya",
        agent: "support",
        userMessageId: "msg-1",
        holdId: "msg-1",
      },
      60_000,
    );
    await ledger.settle({
      subjectId: "arya",
      agent: "support",
      userMessageId: "msg-1",
      holdId: "msg-1",
      credits: 30,
      inputTokens: 10,
      outputTokens: 5,
    });
    await expect(ledger.budget("arya:2026-12")).resolves.toMatchObject({
      used: 30,
      remaining: 70,
    });
  });

  it("releases a pending hold and keeps a liable hold", async () => {
    const ledger = createMemoryLedger();
    await admit(ledger, "pending");
    await ledger.release({
      subjectId: "arya",
      agent: "support",
      userMessageId: "pending",
      holdId: "pending",
    });
    await expect(ledger.budget("arya:2026-12")).resolves.toMatchObject({
      used: 0,
    });

    await admit(ledger, "liable");
    await ledger.markLiable(
      {
        subjectId: "arya",
        agent: "support",
        userMessageId: "liable",
        holdId: "liable",
      },
      60_000,
    );
    await ledger.abandon({
      subjectId: "arya",
      agent: "support",
      userMessageId: "liable",
      holdId: "liable",
    });
    await expect(ledger.budget("arya:2026-12")).resolves.toMatchObject({
      used: 80,
    });
  });
});
