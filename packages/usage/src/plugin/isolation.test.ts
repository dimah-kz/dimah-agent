import type { AgentPlugin } from "@dimah-agent/server";
import { createTestAgent } from "@dimah-agent/server/testing";
import { describe, expect, it, vi } from "vitest";
import { createMemoryLedger } from "../testing";
import { usage } from "./usage";

const subject = { id: "staff" };

it("preserves the original provider report when pricing mutates its input and fails", async () => {
  const recovery = vi.fn();
  const { agents } = createTestAgent({
    subject,
    plugins: [
      usage({
        ledger: createMemoryLedger(),
        quote: () => ({ hold: 10, budgets: [{ id: "team", limit: 50 }] }),
        toCredits({ usage, steps }) {
          usage.inputTokens = 100;
          if (steps[0]) steps[0].usage.outputTokens = 200;
          throw new Error("Price unavailable");
        },
        canReadBudget: () => false,
        onSettlementFailure: recovery,
      }),
    ],
  });
  await expect(
    agents.api.generate({
      agent: "test",
      subject,
      prompt: "hello",
      idempotencyKey: "recovery",
    }),
  ).rejects.toMatchObject({ code: "SETTLEMENT_FAILED" });
  expect(recovery).toHaveBeenCalledTimes(1);
  expect(recovery.mock.calls[0]?.[0]).toMatchObject({
    recovery: { inputTokens: 4, outputTokens: 1 },
    steps: [{ usage: { inputTokens: 4, outputTokens: 1 } }],
  });
});

describe.each(["job", "chat"])("%s settlement snapshots", (source) => {
  it.each(["before", "after"])(
    "isolates an observer installed %s pricing",
    async (order) => {
      const observer = {
        id: "metrics",
        hooks: {
          settle({ usage, steps }) {
            usage.inputTokens = 6;
            usage.inputTokenDetails.cacheReadTokens = 9;
            const [step] = steps;
            if (!step) throw new Error("Missing step");
            step.usage.outputTokens = 8;
            step.usage.outputTokenDetails.reasoningTokens = 7;
          },
        },
      } satisfies AgentPlugin;
      const billing = usage({
        ledger: createMemoryLedger(),
        quote: () => ({ hold: 15, budgets: [{ id: "team", limit: 50 }] }),
        toCredits: ({ usage, steps }) =>
          (usage.inputTokens ?? 0) + (steps[0]?.usage.outputTokens ?? 0),
        canReadBudget: () => false,
      });
      const settle = vi.fn();
      const { agents, chat } = createTestAgent({
        subject,
        plugins: [
          ...(order === "before" ? [observer, billing] : [billing, observer]),
          { id: "last", hooks: { settle } },
        ],
      });
      let job;
      if (source === "job") {
        job = await agents.api.generate({
          agent: "test",
          subject,
          prompt: "hello",
          idempotencyKey: "job",
        });
      } else {
        const response = await chat({
          messages: [
            { id: "m", role: "user", parts: [{ type: "text", text: "hello" }] },
          ],
        });
        await response.text();
      }
      const reported = {
        inputTokens: 4,
        outputTokens: 1,
        totalTokens: 5,
        inputTokenDetails: { cacheReadTokens: 0 },
        outputTokenDetails: { reasoningTokens: 0 },
      };
      const last = settle.mock.calls[0]?.[0];
      expect(job?.usage).toEqual(source === "job" ? last?.usage : undefined);
      expect(last).toMatchObject({
        usage: reported,
        steps: [{ usage: reported }],
      });
      expect((await agents.usage.listHolds()).holds).toMatchObject([
        {
          status: "settled",
          settledCredits: 5,
          inputTokens: 4,
          outputTokens: 1,
          cacheReadTokens: 0,
          reasoningTokens: 0,
        },
      ]);
    },
  );
});
