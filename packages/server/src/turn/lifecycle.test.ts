import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { dimahAgent } from "../dimah-agent";
import { AgentError } from "../error";
import { textModel } from "../test/models";
import { chatRequest } from "../test/chat";

describe("turn cleanup", () => {
  it("releases admitted plugins in reverse and always closes the connection", async () => {
    const events: string[] = [];
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: {
        support: {
          model: textModel("unused"),
          connect: () => ({
            tools: {},
            close() {
              events.push("close");
            },
          }),
          policy() {
            throw new Error("policy unavailable");
          },
        },
      },
      plugins: [
        {
          id: "first",
          hooks: {
            release() {
              events.push("first");
            },
          },
        },
        {
          id: "second",
          hooks: {
            release() {
              events.push("second");
              throw new Error("cleanup failed");
            },
          },
        },
      ],
    });
    expect((await agents.handler(chatRequest())).status).toBe(500);
    expect(events).toEqual(["second", "first", "close"]);
  });

  it("abandons a failed stream with no usage and closes once", async () => {
    const close = vi.fn();
    const abandon = vi.fn();
    const settle = vi.fn();
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: {
        support: {
          model: new MockLanguageModelV4({
            doStream: async () => {
              throw new Error("no output");
            },
          }),
          connect: () => ({ tools: {}, close }),
        },
      },
      plugins: [{ id: "observer", hooks: { settle, abandon } }],
    });
    const response = await agents.handler(chatRequest());
    await response.text();
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(abandon).toHaveBeenCalledTimes(1);
    expect(settle).not.toHaveBeenCalled();
  });

  it("settles completed steps on abort and keeps their usage details", async () => {
    const controller = new AbortController();
    const close = vi.fn();
    const settle = vi.fn();
    const abandon = vi.fn();
    let call = 0;
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(stream) {
            if (++call === 2) {
              controller.abort();
            } else {
              stream.enqueue({ type: "stream-start", warnings: [] });
              stream.enqueue({
                type: "tool-call",
                toolCallId: "first",
                toolName: "search",
                input: "{}",
              });
              stream.enqueue({
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "tool-calls" },
                usage: {
                  inputTokens: {
                    total: 4,
                    noCache: 3,
                    cacheRead: 1,
                    cacheWrite: 0,
                  },
                  outputTokens: { total: 2, text: 1, reasoning: 1 },
                },
              });
            }
            stream.close();
          },
        }),
      }),
    });
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: {
        support: {
          model,
          connect: () => ({
            tools: {
              search: { inputSchema: z.object({}), execute: async () => "ok" },
            },
            close,
          }),
          policy: () => ({ tools: ["search"] }),
        },
      },
      plugins: [{ id: "observer", hooks: { settle, abandon } }],
    });
    const response = await agents.handler(
      new Request(chatRequest(), { signal: controller.signal }),
    );
    await response.text();
    expect(call).toBe(2);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(settle.mock.calls[0]?.[0]).toMatchObject({
      steps: [
        {
          stepNumber: 0,
          modelId: model.modelId,
          provider: model.provider,
          usage: { inputTokens: 4, outputTokens: 2 },
        },
      ],
      usage: {
        inputTokens: 4,
        outputTokens: 2,
        totalTokens: 6,
        inputTokenDetails: { cacheReadTokens: 1 },
        outputTokenDetails: { reasoningTokens: 1 },
      },
    });
    expect(abandon).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe("dimahAgent api.generate", () => {
  const job = {
    agent: "support" as const,
    subject: { id: "arya" },
    prompt: "hello",
    idempotencyKey: "job",
  };
  const outage = new AgentError("STORE_UNAVAILABLE", 503, "offline", {
    retryAfterSeconds: 30,
  });

  it.each([new Error("observer failed"), outage])(
    "keeps a saved job non-retryable and runs remaining hooks after %s",
    async (failure) => {
      const close = vi.fn();
      const settle = vi.fn();
      const abandon = vi.fn();
      const onResult = vi.fn();
      const onError = vi.fn();
      const model = textModel("ok");
      const agents = dimahAgent({
        onError,
        resolveSubject: () => null,
        agents: {
          support: {
            model,
            connect: () => ({ tools: {}, close }),
          },
        },
        plugins: [
          {
            id: "observer",
            hooks: {
              settle() {
                throw failure;
              },
            },
          },
          { id: "ledger", hooks: { settle, abandon } },
        ],
      });
      await expect(
        agents.api.generate({ ...job, onResult }),
      ).rejects.toMatchObject({
        code: "SETTLEMENT_FAILED",
        status: 500,
        cause: failure,
        retryable: false,
        retryAfterSeconds: undefined,
      });
      expect(onError).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          phase: "settle",
          pluginId: "observer",
          error: failure,
        }),
      );
      expect(model.doGenerateCalls).toHaveLength(1);
      expect(onResult).toHaveBeenCalledTimes(1);
      expect(settle).toHaveBeenCalledTimes(1);
      expect(abandon).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps a store outage retryable before the provider starts", async () => {
    const model = textModel("unused");
    const agents = dimahAgent({
      resolveSubject: () => null,
      agents: { support: { model } },
      plugins: [
        {
          id: "ledger",
          hooks: {
            admit() {
              throw outage;
            },
          },
        },
      ],
    });
    await expect(agents.api.generate(job)).rejects.toMatchObject({
      code: "STORE_UNAVAILABLE",
      status: 503,
      retryable: true,
      retryAfterSeconds: 30,
    });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("runs the same admission path and returns text", async () => {
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: textModel("generated") } },
    });
    const result = await agents.api.generate({
      agent: "support",
      subject: { id: "arya" },
      prompt: "hello",
      idempotencyKey: "job-1",
    });
    expect(result.text).toBe("generated");
  });
});
describe("cancellation", () => {
  const subject = { id: "arya" };
  const job = {
    agent: "support" as const,
    subject,
    prompt: "hello",
    idempotencyKey: "job",
  };

  it("releases a cancelled job before calling the provider", async () => {
    const controller = new AbortController();
    const release = vi.fn();
    const model = textModel("unused");
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: { support: { model } },
      plugins: [
        {
          id: "ledger",
          hooks: { release, beforeProvider: () => controller.abort() },
        },
      ],
    });
    await expect(
      agents.api.generate({ ...job, abortSignal: controller.signal }),
    ).rejects.toMatchObject({
      code: "TURN_ABORTED",
      retryable: false,
    });
    expect(release).toHaveBeenCalledTimes(1);
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("honors the earlier deadline and abandons when no tokens have arrived", async () => {
    const abandon = vi.fn();
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: {
        support: {
          timeoutMs: 20,
          model: new MockLanguageModelV4({
            doGenerate: async ({ abortSignal }) =>
              new Promise((_, reject) => {
                abortSignal?.throwIfAborted();
                abortSignal?.addEventListener(
                  "abort",
                  () => reject(new Error("cancelled")),
                  { once: true },
                );
              }),
          }),
        },
      },
      plugins: [{ id: "ledger", hooks: { abandon } }],
    });
    await expect(
      agents.api.generate({ ...job, abortSignal: AbortSignal.timeout(10_000) }),
    ).rejects.toMatchObject({
      code: "TURN_TIMEOUT",
      status: 504,
      retryable: true,
    });
    expect(abandon).toHaveBeenCalledTimes(1);
  });

  it("settles completed job steps once when a later step aborts", async () => {
    const controller = new AbortController();
    const settle = vi.fn();
    const abandon = vi.fn();
    let calls = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        if (++calls === 2) {
          controller.abort();
          throw controller.signal.reason;
        }
        return {
          content: [
            {
              type: "tool-call",
              toolCallId: "first",
              toolName: "search",
              input: "{}",
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool-calls" },
          warnings: [],
          usage: {
            inputTokens: { total: 4, noCache: 3, cacheRead: 1, cacheWrite: 0 },
            outputTokens: { total: 2, text: 1, reasoning: 1 },
          },
        };
      },
    });
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: {
        support: {
          model,
          connect: () => ({
            tools: {
              search: { inputSchema: z.object({}), execute: async () => "ok" },
            },
          }),
          policy: () => ({ tools: ["search"] }),
        },
      },
      plugins: [{ id: "ledger", hooks: { settle, abandon } }],
    });
    await expect(
      agents.api.generate({ ...job, abortSignal: controller.signal }),
    ).rejects.toMatchObject({ code: "TURN_ABORTED" });
    expect(settle).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        steps: [
          expect.objectContaining({
            stepNumber: 0,
            modelId: model.modelId,
            provider: model.provider,
          }),
        ],
        usage: expect.objectContaining({ inputTokens: 4, outputTokens: 2 }),
      }),
    );
    expect(abandon).not.toHaveBeenCalled();
  });
});
