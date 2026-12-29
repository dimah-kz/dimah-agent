import assert from "node:assert/strict";
import { dimahAgent } from "@dimah-agent/server";
import { usage, createMemoryLedger } from "@dimah-agent/usage";
import { MockLanguageModelV4 } from "ai/test";

const subject = { id: "arya", orgId: "team", plan: "pro" };
const agents = dimahAgent({
  resolveSubject: async ({ request }) =>
    request.headers.has("cookie") ? subject : null,
  agents: {
    summary: {
      model: new MockLanguageModelV4({
        doGenerate: async () => ({
          content: [{ type: "text", text: "ok" }],
          finishReason: { unified: "stop", raw: "stop" },
          usage: {
            inputTokens: { total: 4, noCache: 4, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        }),
      }),
      authorize: ({ subject, trigger }) =>
        subject.plan === "pro" && trigger === "generate",
    },
  },
  plugins: ({ agentNames }) => [
    usage({
      ledger: createMemoryLedger(),
      quote: ({ subject }) => ({
        hold: 20,
        budgets: [{ id: subject.orgId, limit: 100 }],
        metadata: { agents: agentNames.join(",") },
      }),
      toCredits: ({ steps, subject }) =>
        steps.reduce(
          (sum, step) =>
            sum +
            (step.usage.outputTokens ?? 0) * (subject.plan === "pro" ? 2 : 4),
          0,
        ),
      canReadBudget: ({ subject, id }) => subject.orgId === id,
    }),
  ],
});

type Job = Parameters<typeof agents.api.generate>[0];
// @ts-expect-error Only names in the agent registry can start jobs.
const typo: Job["agent"] = "sumary";
// @ts-expect-error A job must supply the complete resolved subject.
const incomplete: Job["subject"] = { id: subject.id };

const result = await agents.api.generate({
  agent: "summary",
  subject,
  prompt: "hello",
  idempotencyKey: "job",
});
assert.equal(result.text, "ok");
assert.equal((await agents.usage.budget({ id: subject.orgId })).used, 2);
assert.equal(
  (await agents.usage.getHold({ id: result.attemptId }))?.metadata?.agents,
  "summary",
);
