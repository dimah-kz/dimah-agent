import {
  APICallError,
  hasToolCall,
  isLoopFinished,
  Output,
  tool,
  type ModelMessage,
} from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import { dimahAgent, type GenerateInput } from "../dimah-agent";
import { AgentError } from "../error";
import type { ChatEndEvent } from "./chat";

const subject = { id: "arya", org: "team" };
const job = {
  agent: "support" as const,
  subject,
  prompt: "hello",
  idempotencyKey: "job",
};
const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
};
const finish = {
  finishReason: { unified: "stop", raw: "stop" },
  usage,
} as const;

function chatRequest(extra: unknown[] = []) {
  return new Request("https://app.test/api/agent/support", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      messages: [
        { id: "u", role: "user", parts: [{ type: "text", text: "hello" }] },
        ...extra,
      ],
      sendReasoning: true,
      sendSources: false,
      maxRetries: 8,
    }),
  });
}

describe("SDK job output", () => {
  const output = Output.object({ schema: z.object({ answer: z.number() }) });
  function setup(text: string) {
    const settle = vi.fn();
    const model = new MockLanguageModelV4({
      doGenerate: async () => ({
        ...finish,
        content: [{ type: "text", text }],
        warnings: [],
      }),
    });
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: { support: { model } },
      plugins: [{ id: "ledger", hooks: { settle } }],
    });
    return { agents, model, settle };
  }

  it("infers the SDK output schema without changing plain text calls", async () => {
    const { agents, model, settle } = setup('{"answer":42}');
    const result = await agents.api.generate({ ...job, output });
    expectTypeOf(job).not.toMatchTypeOf<
      GenerateInput<typeof subject, "support", undefined, typeof output>
    >();
    expectTypeOf(result.output).toEqualTypeOf<{ answer: number }>();
    expect(result.output.answer).toBe(42);
    expect(result.text).toBe('{"answer":42}');
    expect(model.doGenerateCalls[0]?.responseFormat?.type).toBe("json");
    expect(settle).toHaveBeenCalledTimes(1);
    const save = vi.fn();
    expect(
      await agents.api.generate({ ...job, onResult: save }),
    ).not.toHaveProperty("output");
    expect(save.mock.calls[0]?.[0]).not.toHaveProperty("output");
  });

  it("isolates nested output from edits during and after persistence", async () => {
    const text = '{"items":[{"value":7}]}';
    const { agents, settle } = setup(text);
    const schema = z.object({
      items: z.array(z.object({ value: z.number().min(0) })),
    });
    const save = vi.fn(({ output }: { output: z.infer<typeof schema> }) => {
      for (const item of output.items) item.value = -1;
    });
    const result = await agents.api.generate({
      ...job,
      output: Output.object({ schema }),
      onResult: save,
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(result.output).toEqual({ items: [{ value: 7 }] });
    save.mock.calls[0]?.[0].output.items.pop();
    expect(result.output).toEqual({ items: [{ value: 7 }] });
    expect(result.text).toBe(text);
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it("keeps earlier output and save errors when settlement also fails", async () => {
    const { agents, settle } = setup('{"answer":42}');
    const failure = new AgentError("STORE_UNAVAILABLE", 503);
    settle.mockRejectedValue(failure);
    await expect(
      agents.api.generate({
        ...job,
        output: Output.object({ schema: z.object({ missing: z.string() }) }),
      }),
    ).rejects.toMatchObject({ code: "PROVIDER_ERROR", retryable: false });
    await expect(
      agents.api.generate({
        ...job,
        output,
        onResult() {
          throw new Error("save failed");
        },
      }),
    ).rejects.toMatchObject({ code: "RESULT_SAVE_FAILED", retryable: false });
    expect(settle).toHaveBeenCalledTimes(2);
  });

  it("only requires cloneable output for persistence and still settles a failed copy", async () => {
    const { agents, settle } = setup("hello");
    const custom = {
      ...Output.text(),
      parseCompleteOutput: async () => ({ read: () => "hello" }),
    };
    const result = await agents.api.generate({ ...job, output: custom });
    expect(result.output.read()).toBe("hello");
    const save = vi.fn();
    await expect(
      agents.api.generate({ ...job, output: custom, onResult: save }),
    ).rejects.toMatchObject({ code: "RESULT_SAVE_FAILED", retryable: false });
    expect(save).not.toHaveBeenCalled();
    expect(settle).toHaveBeenCalledTimes(2);
  });

  it("saves only validated, typed results before billing", async () => {
    const { agents, settle } = setup('{"answer":42}');
    const save = vi.fn();
    const result = await agents.api.generate({
      ...job,
      output,
      async onResult(event) {
        expectTypeOf(event.output.answer).toBeNumber();
        expect(settle).not.toHaveBeenCalled();
        save(event);
      },
    });
    expect(save).toHaveBeenCalledExactlyOnceWith({
      attemptId: result.attemptId,
      text: result.text,
      output: result.output,
      finishReason: "stop",
      stoppedBy: "model",
      stepCount: 1,
      stopReasons: [],
    });
    expect(settle).toHaveBeenCalledTimes(1);
    const invalid = setup('{"answer":false}');
    await expect(
      invalid.agents.api.generate({ ...job, output, onResult: save }),
    ).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
    expect(save).toHaveBeenCalledTimes(1);
    expect(invalid.settle).toHaveBeenCalledTimes(1);
  });

  it("rejects multiple final admission owners at setup", () => {
    const hooks = { commitAdmission: vi.fn() };
    expect(() =>
      dimahAgent({
        resolveSubject: () => subject,
        agents: { support: { model: "model" } },
        plugins: [
          { id: "one", hooks },
          { id: "two", hooks },
        ],
      }),
    ).toThrow("Only one plugin");
  });

  it("settles reported usage once when a paid answer fails schema validation", async () => {
    const { agents, settle } = setup('{"answer":"private"}');
    await expect(agents.api.generate({ ...job, output })).rejects.toMatchObject(
      {
        code: "PROVIDER_ERROR",
        retryable: false,
        message: expect.not.stringContaining("private"),
      },
    );
    expect(settle).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        usage: expect.objectContaining({ inputTokens: 3, outputTokens: 2 }),
      }),
    );
  });

  it("requires a result or a matching final approval for every pending call before admission", async () => {
    const admit = vi.fn();
    const execute = vi.fn(async () => "ok");
    const model = new MockLanguageModelV4({
      doGenerate: async () => ({
        ...finish,
        content: [{ type: "text", text: "done" }],
        warnings: [],
      }),
    });
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: {
        support: {
          model,
          connect: () => ({
            tools: { read: tool({ inputSchema: z.object({}), execute }) },
          }),
          policy: () => ({ tools: ["read"], maxToolCalls: 1 }),
        },
      },
      plugins: [{ id: "ledger", hooks: { admit } }],
    });
    const call = {
      type: "tool-call",
      toolName: "read",
      toolCallId: "c",
      input: {},
    } as const;
    const request = {
      type: "tool-approval-request",
      approvalId: "a",
      toolCallId: "c",
    } as const;
    const approved: ModelMessage = {
      role: "tool",
      content: [
        { type: "tool-approval-response", approvalId: "a", approved: true },
      ],
    };
    const run = (prompt: ModelMessage[]) =>
      agents.api.generate({ ...job, prompt });
    await expect(
      run([{ role: "assistant", content: [call] }]),
    ).rejects.toMatchObject({ code: "INVALID_BODY" });
    await expect(
      run([
        {
          role: "assistant",
          content: [call, request, { ...call, toolCallId: "other" }],
        },
        approved,
      ]),
    ).rejects.toMatchObject({ code: "INVALID_BODY" });
    expect(admit).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();

    await expect(
      run([{ role: "assistant", content: [call, request] }, approved]),
    ).resolves.toMatchObject({ text: "done" });
    expect(admit).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(model.doGenerateCalls[0]?.tools ?? []).toEqual([]);
  });

  it("rejects orphaned tool results and approvals before admission", async () => {
    const admit = vi.fn();
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: { support: { model: "test/model" } },
      plugins: [{ id: "ledger", hooks: { admit } }],
    });
    const messages: ModelMessage[] = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "x",
            toolName: "read",
            output: { type: "text", value: "invalid" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          { type: "tool-approval-response", approvalId: "a1", approved: true },
        ],
      },
    ];
    for (const message of messages)
      await expect(
        agents.api.generate({ ...job, prompt: [message] }),
      ).rejects.toMatchObject({ code: "INVALID_BODY" });
    expect(admit).not.toHaveBeenCalled();
  });
});

describe("SDK tool loop", () => {
  it.each([
    { mode: "job", stopWhen: hasToolCall("write"), maxSteps: 8 },
    { mode: "chat", stopWhen: [hasToolCall("write")], maxSteps: 8 },
    { mode: "job", stopWhen: isLoopFinished(), maxSteps: 1 },
  ])(
    "enforces the step ceiling and tool concurrency on $mode %#",
    async ({ mode, stopWhen, maxSteps }) => {
      const calls = ["a", "b"].map((toolCallId) => ({
        type: "tool-call" as const,
        toolName: "write",
        input: "{}",
        toolCallId,
      }));
      const end = {
        finishReason: { unified: "tool-calls", raw: "tool-calls" },
        usage,
      } as const;
      const provider = new MockLanguageModelV4({
        doGenerate: async () => ({ ...end, content: calls, warnings: [] }),
        doStream: async () => ({
          stream: convertArrayToReadableStream([
            { type: "stream-start", warnings: [] },
            ...calls,
            { type: "finish", ...end },
          ]),
        }),
      });
      const events: string[] = [];
      const write = tool({
        inputSchema: z.object({}),
        async execute(_, { toolCallId }) {
          events.push("start/" + toolCallId);
          await new Promise((resolve) => setTimeout(resolve, 5));
          events.push("done/" + toolCallId);
          return "ok";
        },
      });
      const agents = dimahAgent({
        resolveSubject: () => subject,
        agents: {
          support: {
            model: provider,
            stopWhen,
            maxSteps,
            toolCallConcurrency: 1,
            connect: () => ({ tools: { write } }),
            policy: () => ({ tools: ["write"] }),
          },
        },
      });
      if (mode === "chat") await (await agents.handler(chatRequest())).text();
      else await agents.api.generate(job);
      expect(events).toEqual(["start/a", "done/a", "start/b", "done/b"]);
      expect(
        provider.doGenerateCalls.length + provider.doStreamCalls.length,
      ).toBe(1);
    },
  );

  it("leaves retry decisions to the provider SDK with a configurable ceiling", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new APICallError({
          url: "https://example.test",
          requestBodyValues: {},
          message: "retry",
          statusCode: 503,
          isRetryable: true,
        });
      },
    });
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: { support: { model, maxRetries: 0 } },
    });
    await expect(agents.api.generate(job)).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
    });
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it.each([{ maxRetries: -1 }, { toolCallConcurrency: 0 }])(
    "checks limits at setup %#",
    (limits) => {
      expect(() =>
        dimahAgent({
          resolveSubject: () => subject,
          agents: { support: { model: "test/model", ...limits } },
        }),
      ).toThrow(RangeError);
    },
  );
});

describe("SDK chat stream", () => {
  it("rejects a mixed step with an outstanding provider approval before calling the app", async () => {
    const prepareMessages = vi.fn(() => []);
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: { support: { model: "test/model", prepareMessages } },
    });
    const response = await agents.handler(
      chatRequest([
        {
          id: "a",
          role: "assistant",
          parts: [
            {
              type: "tool-read",
              toolCallId: "c",
              state: "output-available",
              input: {},
              output: "ok",
            },
            {
              type: "tool-lookup",
              toolCallId: "p",
              state: "approval-requested",
              input: {},
              providerExecuted: true,
              approval: { id: "pending" },
            },
          ],
        },
      ]),
    );
    expect(await response.json()).toMatchObject({
      code: "CONTINUATION_FORBIDDEN",
    });
    expect(prepareMessages).not.toHaveBeenCalled();
  });

  it("checks a verified tool result against the connected schema before formatting it for the model", async () => {
    const release = vi.fn();
    const format = vi.fn(() => ({ type: "text" as const, value: "formatted" }));
    const provider = new MockLanguageModelV4({
      doStream: async () => ({
        stream: convertArrayToReadableStream([
          { type: "stream-start", warnings: [] },
          { type: "finish", ...finish },
        ]),
      }),
    });
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: {
        support: {
          model: provider,
          prepareMessages: ({ messages }) => ({
            messages,
            operationId: "result",
          }),
          connect: () => ({
            tools: {
              lookup: tool({
                inputSchema: z.object({}),
                outputSchema: z.number(),
                toModelOutput: format,
              }),
            },
          }),
          policy: () => ({ tools: ["lookup"] }),
        },
      },
      plugins: [{ id: "ledger", hooks: { release } }],
    });
    const submit = (output: unknown) =>
      agents.handler(
        chatRequest([
          {
            id: "a",
            role: "assistant",
            parts: [
              {
                type: "tool-lookup",
                toolCallId: "call",
                state: "output-available",
                input: {},
                output,
              },
            ],
          },
        ]),
      );
    const invalid = await submit("bad");
    expect(await invalid.json()).toMatchObject({
      code: "CONTINUATION_FORBIDDEN",
    });
    expect(release).toHaveBeenCalledTimes(1);
    expect(provider.doStreamCalls).toHaveLength(0);
    expect(format).not.toHaveBeenCalled();
    const valid = await submit(42);
    await valid.text();
    expect(format).toHaveBeenCalledTimes(1);
    expect(provider.doStreamCalls[0]?.prompt.at(-1)).toMatchObject({
      role: "tool",
      content: [
        { type: "tool-result", output: { type: "text", value: "formatted" } },
      ],
    });
  });

  function setup() {
    const settle = vi.fn();
    const onError = vi.fn();
    const save =
      vi.fn<
        (event: ChatEndEvent<typeof subject, { ticket: string }>) => void
      >();
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: convertArrayToReadableStream([
          { type: "stream-start", warnings: [] },
          { type: "reasoning-start", id: "r" },
          { type: "reasoning-delta", id: "r", delta: "private reasoning" },
          { type: "reasoning-end", id: "r" },
          {
            type: "source",
            sourceType: "url",
            id: "src",
            url: "https://docs.test",
          },
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: "hello" },
          { type: "text-end", id: "t" },
          { type: "finish", ...finish },
        ]),
      }),
    });
    const agents = dimahAgent({
      resolveSubject: () => subject,
      resolveContext: () => ({ ticket: "case-1" }),
      agents: {
        support: {
          model,
          chat: {
            sendReasoning: false,
            sendSources: true,
            onEnd(event) {
              expectTypeOf(event.context.ticket).toBeString();
              save(event);
            },
          },
        },
      },
      plugins: [{ id: "ledger", hooks: { settle } }],
      onError,
    });
    return { agents, onError, settle, save };
  }

  it("uses the same server ID and visibility options for storage and the browser", async () => {
    const { agents, save } = setup();
    const response = await agents.handler(chatRequest());
    const body = await response.text();
    const event = save.mock.calls[0]?.[0];
    expect(event).toMatchObject({
      outcome: { status: "completed" },
      finishReason: "stop",
      stoppedBy: "model",
      stepCount: 1,
      stopReasons: [],
      subject,
      context: { ticket: "case-1" },
      attemptId: response.headers.get("x-dimah-attempt-id"),
      userMessageId: "u",
      operationId: "u",
      isContinuation: false,
    });
    expect(event).not.toHaveProperty("messages");
    expect(body).toContain(event?.responseMessage.id);
    expect(body).toContain("https://docs.test");
    expect(body).not.toContain("private reasoning");
    expect(JSON.stringify(event?.responseMessage)).not.toContain(
      "private reasoning",
    );
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("finishes a disconnected UI stream without repeating settlement", async () => {
    const { agents, save, settle } = setup();
    const response = await agents.handler(chatRequest());
    await response.body?.cancel();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[0].outcome.status).toBe("completed");
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it("reports failed persistence privately without undoing completed usage", async () => {
    const { agents, save, settle, onError } = setup();
    save.mockImplementation(() => {
      throw new Error("storage details");
    });
    const response = await agents.handler(chatRequest());
    expect(await response.text()).not.toContain("storage details");
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        phase: "chatEnd",
        attemptId: response.headers.get("x-dimah-attempt-id"),
      }),
    );
    expect(settle).toHaveBeenCalledTimes(1);
  });
});
