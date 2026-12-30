import { dimahAgent, type AgentDefinition } from "@dimah-agent/server";
import {
  DefaultChatTransport,
  readUIMessageStream,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type UIMessage,
} from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createMemoryLedger } from "../testing";
import { memoryStore } from "../store/ledger";
import { model, request } from "../test/chat";
import { usage, type UsageOptions } from "./usage";

const subject = { id: "arya" };
const job = {
  agent: "support" as const,
  subject,
  prompt: "hello",
  idempotencyKey: "shared",
};
const jobKey = {
  subjectId: subject.id,
  agent: job.agent,
  trigger: "generate",
  operationId: job.idempotencyKey,
} as const;

function setup(
  agent: AgentDefinition,
  options: Partial<
    Pick<UsageOptions, "onSettlementFailure" | "toCredits">
  > = {},
) {
  const onError = vi.fn();
  const ledger = createMemoryLedger();
  const agents = dimahAgent({
    agents: { support: agent },
    resolveSubject: () => subject,
    onError,
    plugins: [
      usage({
        ledger,
        quote: () => ({ hold: 80, budgets: [{ id: "user", limit: 500 }] }),
        canReadBudget: () => false,
        toCredits: () => 5,
        ...options,
      }),
    ],
  });
  return { agents, onError, ledger };
}

describe("operation identity", () => {
  it("rejects malformed operation keys before querying the ledger", async () => {
    const { agents, ledger } = setup({ model: model() });
    const lookup = vi.spyOn(ledger[memoryStore], "getOperation");
    for (const invalid of [
      { subjectId: " " },
      { agent: "a\0b" },
      { operationId: "x".repeat(256) },
    ]) {
      await expect(
        agents.usage.getOperation({ ...jobKey, ...invalid }),
      ).rejects.toThrow(RangeError);
    }
    await expect(
      // @ts-expect-error Legacy replay keys are internal to the store.
      agents.usage.getOperation({ ...jobKey, trigger: "legacy" }),
    ).rejects.toThrow(RangeError);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("finds the original attempt after a duplicate delivery, even after pruning", async () => {
    const provider = model();
    const { agents } = setup({ model: provider });
    expect(await agents.usage.getOperation(jobKey)).toBeNull();
    const { attemptId } = await agents.api.generate(job);
    await expect(agents.api.generate(job)).rejects.toMatchObject({
      code: "TURN_SETTLED",
      attemptId: expect.not.stringMatching(attemptId),
    });
    expect(await agents.usage.getOperation(jobKey)).toEqual({
      attemptId,
      status: "settled",
      pruned: false,
    });
    await agents.usage.pruneHistory({ before: new Date(Date.now() + 1000) });
    expect(await agents.usage.getHold({ id: attemptId })).toBeNull();
    expect(await agents.usage.getOperation(jobKey)).toEqual({
      attemptId,
      status: "settled",
      pruned: true,
    });
    expect(provider.doGenerateCalls).toHaveLength(1);
    expect(await agents.usage.budget({ id: "user" })).toMatchObject({
      used: 5,
    });
  });

  it("isolates jobs, submits and intentional regenerations, including after pruning", async () => {
    const wait = Promise.withResolvers<void>();
    const provider = model(wait.promise);
    const { agents } = setup({ model: provider });
    const chat = await agents.handler(request("shared"));
    const result = await agents.api.generate(job);
    expect(
      await agents.usage.getOperation({ ...jobKey, trigger: "submit-message" }),
    ).toEqual({
      attemptId: chat.headers.get("x-dimah-attempt-id"),
      status: "liable",
      pruned: false,
    });
    expect(await agents.usage.getOperation(jobKey)).toEqual({
      attemptId: result.attemptId,
      status: "settled",
      pruned: false,
    });
    const overlap = await agents.handler(
      request("shared", "regenerate-message", "op"),
    );
    expect(await overlap.json()).toMatchObject({ code: "TURN_IN_PROGRESS" });
    const regeneration = {
      ...jobKey,
      trigger: "regenerate-message" as const,
      operationId: "op",
    };
    expect(await agents.usage.getOperation(regeneration)).toBeNull();
    wait.resolve();
    await chat.text();
    const regenerate = () =>
      agents.handler(request("shared", "regenerate-message", "op"));
    const first = await regenerate();
    expect(first.status).toBe(200);
    await first.text();
    expect(await (await regenerate()).json()).toMatchObject({
      code: "TURN_SETTLED",
    });
    const { holds } = await agents.usage.listHolds();
    expect(holds).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "job", operationId: "shared" }),
        expect.objectContaining({ source: "chat", operationId: "shared" }),
        expect.objectContaining({
          source: "chat",
          operationId: "op",
          userMessageId: "shared",
        }),
      ]),
    );
    expect(
      await agents.usage.pruneHistory({ before: new Date(Date.now() + 1000) }),
    ).toEqual({ pruned: 3 });
    expect(await agents.usage.getOperation(regeneration)).toEqual({
      attemptId: first.headers.get("x-dimah-attempt-id"),
      status: "settled",
      pruned: true,
    });
    expect(await (await regenerate()).json()).toMatchObject({
      code: "TURN_SETTLED",
    });
    await expect(agents.api.generate(job)).rejects.toMatchObject({
      code: "TURN_SETTLED",
    });
    const next = await agents.handler(
      request("shared", "regenerate-message", "op2"),
    );
    expect(next.status).toBe(200);
    await next.text();
    expect(provider.doStreamCalls).toHaveLength(3);
    expect(await agents.usage.budget({ id: "user" })).toMatchObject({
      used: 20,
    });
  });

  it("uses the SDK regeneration target when no operation ID is supplied", async () => {
    const provider = model();
    const { agents } = setup({ model: provider });
    const transport = new DefaultChatTransport({
      api: "https://app.test/api/agent/support",
      fetch: async (url, params) => agents.handler(new Request(url, params)),
    });
    async function regenerate() {
      const stream = await transport.sendMessages({
        chatId: "chat",
        messages: [
          {
            role: "user",
            id: "question",
            parts: [{ type: "text", text: "hello" }],
          },
        ],
        trigger: "regenerate-message",
        messageId: "answer",
        abortSignal: undefined,
        headers: undefined,
        metadata: undefined,
        body: undefined,
      });
      await stream.pipeTo(new WritableStream());
    }
    await regenerate();
    await expect(regenerate()).rejects.toThrow("TURN_SETTLED");
    expect(provider.doStreamCalls).toHaveLength(1);
    expect((await agents.usage.listHolds()).holds).toMatchObject([
      {
        userMessageId: "question",
        operationId: "answer",
        trigger: "regenerate-message",
      },
    ]);
  });

  it("continues an SDK approval only with trusted history and charges each operation once", async () => {
    const execute = vi.fn(async () => "approved");
    const provider = new MockLanguageModelV4({
      doStream: async () => ({
        stream: convertArrayToReadableStream([
          { type: "stream-start", warnings: [] },
          {
            type: "tool-call",
            toolName: "lookup",
            toolCallId: "lookup-1",
            input: "{}",
          },
          {
            type: "finish",
            finishReason: { unified: "tool-calls", raw: "tool-calls" },
            usage: {
              inputTokens: {
                total: 3,
                noCache: 3,
                cacheRead: 0,
                cacheWrite: 0,
              },
              outputTokens: { total: 2, text: 2, reasoning: 0 },
            },
          },
        ]),
      }),
    });
    const verified: UIMessage[] = [];
    const saved: UIMessage[] = [];
    const afterApproval = model();
    const { agents, onError } = setup({
      model: provider,
      chat: {
        onEnd({ outcome, responseMessage }) {
          if (outcome.status === "completed") saved.push(responseMessage);
        },
      },
      connect: () => ({
        tools: {
          lookup: { inputSchema: z.object({}), needsApproval: true, execute },
        },
      }),
      policy: () => ({ tools: ["lookup"], toolLimits: { lookup: 1 } }),
      prepareStep: () => (verified.length ? { model: afterApproval } : {}),
      prepareMessages: ({ messages, trigger }) =>
        trigger === "continue" && verified.length
          ? { messages: verified, operationId: "approval-1" }
          : messages,
    });
    const transport = new DefaultChatTransport({
      api: "https://app.test/api/agent/support",
      fetch: async (url, params) => agents.handler(new Request(url, params)),
    });
    const user: UIMessage = {
      role: "user",
      id: "u1",
      parts: [{ type: "text", text: "Look it up" }],
    };
    const messages = [user];
    async function send() {
      const stream = await transport.sendMessages({
        chatId: "c",
        messages,
        trigger: "submit-message",
        messageId: messages.at(1)?.id,
        abortSignal: undefined,
        headers: undefined,
        metadata: undefined,
        body: { operationId: crypto.randomUUID() },
      });
      let answer: UIMessage | undefined;
      for await (const event of readUIMessageStream({
        stream,
        // The SDK updates the assistant message in place as it reads.
        // Keep the original request unchanged for the replay.
        message: structuredClone(messages[1]),
        terminateOnError: true,
      }))
        answer = event;
      return answer;
    }
    const assistant = await send();
    if (!assistant) throw new Error("Missing assistant response");
    expect(assistant.id).toBeTruthy();
    expect(saved[0]?.id).toBe(assistant.id);
    const part = assistant.parts.find(
      (part) => "state" in part && part.state === "approval-requested",
    );
    if (!part || !("state" in part) || part.state !== "approval-requested")
      throw new Error("Expected approval request");
    Object.assign(part, {
      state: "approval-responded",
      approval: { id: part.approval.id, approved: true },
    });
    messages.push(assistant);
    expect(
      lastAssistantMessageIsCompleteWithApprovalResponses({ messages }),
    ).toBe(true);
    await expect(send()).rejects.toThrow("CONTINUATION_FORBIDDEN");
    expect(execute).not.toHaveBeenCalled();
    // Apply just the caller's decision to the approval saved by the server.
    const pending = saved[0];
    const original = pending?.parts.find(
      (item) => "state" in item && item.state === "approval-requested",
    );
    if (
      !pending ||
      !original ||
      !("state" in original) ||
      original.state !== "approval-requested"
    )
      throw new Error("Missing stored approval");
    expect(original.approval.id).toBe(part.approval.id);
    Object.assign(original, {
      state: "approval-responded",
      approval: { id: original.approval.id, approved: true },
    });
    verified.push(user, pending);
    const answer = await send();
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        phase: "prepareMessages",
        error: expect.objectContaining({ code: "CONTINUATION_FORBIDDEN" }),
      }),
    );
    expect(answer?.id).toBe(assistant.id);
    expect(saved[1]?.id).toBe(assistant.id);
    expect(afterApproval.doStreamCalls).toHaveLength(1);
    expect(afterApproval.doStreamCalls[0]?.tools ?? []).toEqual([]);
    await expect(send()).rejects.toThrow("TURN_SETTLED");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(await agents.usage.budget({ id: "user" })).toMatchObject({
      used: 10,
    });
  });
});

describe("settlement boundaries", () => {
  it.each([
    { mode: "chat", expected: expect.stringContaining("The turn failed.") },
    {
      mode: "job",
      expected: expect.objectContaining({ code: "CONFIGURATION_ERROR" }),
    },
  ])(
    "refunds a failed first prepareStep before any $mode model call",
    async ({ mode, expected }) => {
      const provider = model();
      const { agents, onError } = setup({
        model: provider,
        prepareStep: () => {
          throw new Error("bad settings");
        },
      });
      const outcome =
        mode === "chat"
          ? await (await agents.handler(request("shared"))).text()
          : await agents.api.generate(job).catch((error: unknown) => error);
      expect(outcome).toEqual(expected);
      await vi.waitFor(() =>
        expect(onError).toHaveBeenCalledWith(
          expect.objectContaining({ phase: "prepareStep" }),
        ),
      );
      expect(provider.doGenerateCalls).toHaveLength(0);
      expect(provider.doStreamCalls).toHaveLength(0);
      expect((await agents.usage.listHolds()).holds[0]).toMatchObject({
        status: "released",
      });
      expect(
        await agents.usage.releaseExpired({
          now: new Date(Date.now() + 7200000),
        }),
      ).toEqual({ released: 0, kept: 0 });
      expect(await agents.usage.budget({ id: "user" })).toMatchObject({
        used: 0,
      });
    },
  );

  it("reports a late stream settlement against the HTTP attempt ID", async () => {
    const wait = Promise.withResolvers<void>();
    const onSettlementFailure = vi.fn();
    const { agents, onError } = setup(
      { model: model(wait.promise) },
      { onSettlementFailure },
    );
    const response = await agents.handler(request("late"));
    const attemptId = response.headers.get("x-dimah-attempt-id");
    expect(response.status).toBe(200);
    expect(
      await agents.usage.releaseExpired({
        now: new Date(Date.now() + 7200000),
      }),
    ).toEqual({ released: 0, kept: 1 });
    wait.resolve();
    await response.text();
    await vi.waitFor(() =>
      expect(onError).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          attemptId,
          phase: "settle",
          pluginId: "usage",
          error: expect.objectContaining({ code: "SETTLEMENT_FAILED" }),
        }),
      ),
    );
    expect(onSettlementFailure).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        recovery: expect.objectContaining({ id: attemptId, credits: 5 }),
      }),
    );
    expect(await agents.usage.budget({ id: "user" })).toMatchObject({
      used: 80,
    });
  });

  it("reports a lost expiry race without rewriting a closed charge", async () => {
    const waiting = Promise.withResolvers<void>();
    const priced = Promise.withResolvers<number>();
    const onSettlementFailure = vi.fn();
    const { agents, onError } = setup(
      { model: model() },
      {
        onSettlementFailure,
        toCredits: () => {
          waiting.resolve();
          return priced.promise;
        },
      },
    );
    const result = agents.api.generate(job);
    await waiting.promise;
    expect(
      await agents.usage.releaseExpired({
        now: new Date(Date.now() + 7200000),
      }),
    ).toEqual({ released: 0, kept: 1 });
    priced.resolve(5);
    await expect(result).rejects.toMatchObject({
      code: "SETTLEMENT_FAILED",
      retryable: false,
    });
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "settle", pluginId: "usage" }),
    );
    const [hold] = (await agents.usage.listHolds()).holds;
    if (!hold) throw new Error("Missing expired hold");
    expect(onSettlementFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        recovery: expect.objectContaining({ id: hold.id, credits: 5 }),
      }),
    );
    expect(
      await agents.usage.recoverSettlement({ id: hold.id, credits: 5 }),
    ).toEqual({ status: "expired" });
    expect(await agents.usage.budget({ id: "user" })).toMatchObject({
      used: 80,
    });
  });

  it("persists a failed settlement for recovery without rerunning the model", async () => {
    const provider = model();
    const save = vi.fn<NonNullable<UsageOptions["onSettlementFailure"]>>();
    const { agents, ledger } = setup(
      { model: provider },
      { onSettlementFailure: save },
    );
    vi.spyOn(ledger[memoryStore], "settle").mockRejectedValueOnce(
      new Error("offline"),
    );
    await expect(agents.api.generate(job)).rejects.toMatchObject({
      code: "SETTLEMENT_FAILED",
    });
    const recovery = save.mock.calls[0]?.[0].recovery;
    if (recovery?.credits === undefined) throw new Error("Missing recovery");
    const input = { ...recovery, credits: recovery.credits };
    await expect(
      agents.usage.recoverSettlement({ ...input, credits: -1 }),
    ).rejects.toMatchObject({ code: "QUOTE_INVALID" });
    expect(await agents.usage.recoverSettlement(input)).toEqual({
      status: "settled",
    });
    expect(await agents.usage.recoverSettlement(input)).toEqual({
      status: "already-settled",
    });
    expect(await agents.usage.getHold({ id: input.id })).toMatchObject({
      settledCredits: 5,
      inputTokens: 4,
      outputTokens: 1,
    });
    expect(provider.doGenerateCalls).toHaveLength(1);
  });
});
