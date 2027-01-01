import assert from "node:assert/strict";
import { parseAgentError } from "@dimah-agent/server/client";
import { createTestAgent } from "@dimah-agent/server/testing";
import { rateLimit } from "@dimah-agent/rate-limit";
import { createMemoryRateLimitStore } from "@dimah-agent/rate-limit/testing";
import {
  agentError,
  createAgentEndpoint,
  dimahAgent,
  isAgentError,
  toolReceiptKey,
  type StopReason,
  type ToolExecutionEndEvent,
  type TurnDetails,
} from "@dimah-agent/server";
import {
  usage,
  type BreakdownInput,
  type OperationKey,
  type OperationSnapshot,
  type SummaryInput,
  type UsageBreakdown,
} from "@dimah-agent/usage";
import { createMemoryLedger } from "@dimah-agent/usage/testing";
import { Output } from "ai";
import { MockLanguageModelV4 } from "ai/test";

const subject = { id: "arya", orgId: "team", plan: "pro" };
const harness = createTestAgent({
  subject,
  context: { ticketId: "123" },
  agent: {
    connect({ context, source, userMessageId, attemptId }) {
      assert.equal(context.ticketId, "123");
      assert.equal(source, "chat");
      assert.equal(userMessageId, "u");
      assert(attemptId);
      return { tools: {} };
    },
    policy({ subject, operationId, trigger }) {
      assert.equal(subject.plan, "pro");
      assert.equal(trigger, "submit-message");
      assert.equal(operationId, "u");
      return { tools: [], maxToolCalls: 2 };
    },
    onToolExecutionStart(event) {
      assert.equal(event.subject.orgId, subject.orgId);
      assert.equal(event.context.ticketId, "123");
      assert.equal(event.receiptKey, toolReceiptKey(event, event));
    },
    onToolExecutionEnd(event) {
      const status: ToolExecutionEndEvent["status"] = event.status;
      assert(status);
      // @ts-expect-error Receipts carry no raw tool input.
      assert.equal(event.input, undefined);
    },
  },
  plugins: [
    usage({
      ledger: createMemoryLedger(),
      canReadBudget: () => false,
      quote: () => ({ hold: 10, budgets: [{ id: "example", limit: 10 }] }),
      toCredits: () => 5,
      stopWhen: ({ spentCredits, heldCredits }) => spentCredits >= heldCredits,
    }),
  ],
});
const chat = await harness.chat({
  messages: [{ role: "user", id: "u", parts: [{ type: "text", text: "hi" }] }],
});
assert.equal(chat.status, 200);
await chat.text();
assert.equal(harness.model.doStreamCalls.length, 1);
assert.equal((await harness.agents.usage.budget({ id: "example" })).used, 5);

const agents = dimahAgent({
  resolveSubject: async ({ request }) =>
    request.headers.has("cookie") ? subject : null,
  resolveContext: async ({ subject }) => ({ projectId: subject.orgId }),
  agents: {
    summary: {
      chat: false,
      model: new MockLanguageModelV4({
        doGenerate: async ({ responseFormat }) => ({
          content: [
            {
              type: "text",
              text: responseFormat?.type === "json" ? '{"result":"ok"}' : "ok",
            },
          ],
          finishReason: { unified: "stop", raw: "stop" },
          usage: {
            inputTokens: { total: 4, noCache: 4, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        }),
      }),
      authorize: ({ subject, context }) =>
        context.projectId === subject.orgId && subject.plan === "pro",
      prepareStep({ stepNumber }, turn) {
        assert.equal(turn.context.projectId, turn.subject.orgId);
        assert.equal(turn.trigger, "generate");
        assert.equal(stepNumber, 0);
        return { maxOutputTokens: 64 };
      },
    },
  },
  plugins: ({ agentNames }) => [
    {
      id: "files",
      endpoints: {
        read: createAgentEndpoint(
          "/files/:path+",
          { method: "GET" },
          ({ params }) => {
            const path: string = params.path;
            // @ts-expect-error The route declares only the path parameter.
            assert.equal(params.typo, undefined);
            return { path };
          },
        ),
      },
    },
    rateLimit({
      store: createMemoryRateLimitStore(),
      rules: ({ subject, context }) => [
        { key: subject.orgId + context.projectId, limit: 10, windowMs: 60_000 },
      ],
    }),
    usage({
      ledger: createMemoryLedger(),
      quote: ({ context }) => ({
        hold: 20,
        budgets: [{ id: context.projectId, limit: 100, maxOpenHolds: 2 }],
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

const file = await agents.handler(
  new Request("https://app.test/api/agent/files/dir/report", {
    headers: { cookie: "session=test" },
  }),
);
assert.deepEqual(await file.json(), { path: "dir/report" });

const denied = agentError("SUBJECT_REQUIRED", "Sign in.");
assert.equal(denied.status, 401);
assert.equal(isAgentError(denied), true);
assert.equal(
  parseAgentError(
    new Error(
      JSON.stringify({
        code: denied.code,
        message: denied.message,
        retryable: denied.retryable,
      }),
    ),
  )?.code,
  "SUBJECT_REQUIRED",
);

type Job = Parameters<typeof agents.api.generate>[0];
// @ts-expect-error Only names in the agent registry can start jobs.
const typo: Job["agent"] = "sumary";
// @ts-expect-error A job must supply the complete resolved subject.
const incomplete: Job["subject"] = { id: subject.id };

// @ts-expect-error The job needs the context resolved for chat.
const missingContext: Job = {
  agent: "summary",
  subject,
  prompt: "hello",
  idempotencyKey: "job",
};

const result = await agents.api.generate({
  agent: "summary",
  subject,
  context: { projectId: subject.orgId },
  prompt: "hello",
  idempotencyKey: "job",
});
assert.equal(result.text, "ok");
const details: TurnDetails = result;
const reasons: readonly StopReason[] = details.stopReasons;
assert.deepEqual(reasons, []);
assert.equal(details.stepCount, 1);
assert.equal(details.stoppedBy, "model");
assert.equal(result.finishReason, "stop");
// @ts-expect-error Plain text calls do not promise a parsed result.
assert.equal(result.output, undefined);
const balance = await agents.usage.budget({ id: subject.orgId });
assert.equal(balance.used, 2);
assert.equal(balance.openHolds, 0);
assert.equal(balance.maxOpenHolds, 2);
assert.equal(agents.$ERROR_CODES.TOO_MANY_OPEN_HOLDS, 429);
assert.equal(agents.$ERROR_CODES.RATE_LIMITED, 429);
const key: OperationKey = {
  subjectId: subject.id,
  agent: "summary",
  trigger: "generate",
  operationId: "job",
};
const operation: OperationSnapshot | null =
  await agents.usage.getOperation(key);
assert.deepEqual(operation, {
  attemptId: result.attemptId,
  status: "settled",
  pruned: false,
});
const hold = await agents.usage.getHold({ id: result.attemptId });
assert.deepEqual(
  await agents.usage.deferExpiry({
    id: result.attemptId,
    until: new Date(Date.now() + 7_200_000),
  }),
  { status: "already-settled" },
);
assert.equal(hold?.metadata?.agents, "summary");
assert.equal(hold?.budgets[0]?.maxOpenHolds, 2);

const structured = await agents.api.generate({
  agent: "summary",
  subject: { ...subject, id: "dara" },
  context: { projectId: subject.orgId },
  prompt: "hello",
  idempotencyKey: "choice-output",
  onResult(event) {
    const saved: "ok" | "retry" = event.output;
    assert.equal(event.stepCount, 1);
    assert.equal(event.finishReason, "stop");
    assert.deepEqual(event.stopReasons, []);
    assert.equal(saved, "ok");
  },
  output: Output.choice({ options: ["ok", "retry"] }),
});
const choice: "ok" | "retry" = structured.output;
assert.equal(choice, "ok");
assert.equal((await agents.usage.budget({ id: subject.orgId })).used, 4);

const scope: SummaryInput = {
  budgetId: subject.orgId,
  agent: "summary",
  subjectId: subject.id,
};
assert.equal((await agents.usage.summary(scope)).settledCredits, 2);
const members: BreakdownInput = {
  budgetId: subject.orgId,
  agent: "summary",
  by: "subjectId",
};
const report: UsageBreakdown = await agents.usage.breakdown(members);
assert.equal(report.total.settledCredits, 4);
assert.equal(report.total.overHoldCredits, 0);
assert.equal(report.total.overHoldCount, 0);
assert.equal(report.total.expiredLiableCredits, 0);
assert.equal(report.total.expiredLiableCount, 0);
assert.deepEqual(
  report.groups.map(({ key, settledCredits }) => [key, settledCredits]),
  [
    ["arya", 2],
    ["dara", 2],
  ],
);
const page = await agents.usage.listHolds({ ...scope, status: "settled" });
assert.deepEqual(
  page.holds.map(({ id }) => id),
  [result.attemptId],
);

// A quota denial after reservation must return the entire hold, including its slot.
const metered = dimahAgent({
  resolveSubject: () => subject,
  agents: { support: { model: new MockLanguageModelV4() } },
  plugins: [
    usage({
      ledger: createMemoryLedger(),
      quote: () => ({
        hold: 5,
        budgets: [{ id: "org", limit: 10, maxOpenHolds: 1 }],
      }),
      toCredits: () => 1,
      canReadBudget: () => false,
    }),
    rateLimit({
      store: {
        async consume(windows) {
          return windows[0]!.resetAt;
        },
      },
      rules: () => [{ key: "org", limit: 1, windowMs: 60_000 }],
    }),
  ],
});
await assert.rejects(
  metered.api.generate({
    agent: "support",
    subject,
    prompt: "hello",
    idempotencyKey: "limited",
  }),
  { code: "RATE_LIMITED", status: 429 },
);
const restored = await metered.usage.budget({ id: "org" });
assert.equal(restored.used, 0);
assert.equal(restored.openHolds, 0);
const days = await agents.usage.breakdown({ budgetId: "team", by: "day" });
assert.equal(days.total.settledCredits, 4);
assert.ok(days.groups.length >= 1);
