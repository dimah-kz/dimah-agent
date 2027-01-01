import { dynamicTool, tool, type UIMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import {
  toolReceiptKey,
  type ToolExecutionEndEvent,
  type ToolExecutionStartEvent,
} from "../index";
import { createTestAgent } from "../testing";
import { scriptedModel } from "../test/models";

const subject = { id: "staff", org: "team" };
const context = { ticket: 42 };
const inputSchema = z.object({});
const job = {
  agent: "test" as const,
  subject,
  prompt: "hello",
  idempotencyKey: "job",
};
const user: UIMessage = {
  id: "u",
  role: "user",
  parts: [{ type: "text", text: "hello" }],
};

it("lets the app commit the same receipt on retries and separates distinct operations", async () => {
  const receipts = new Set<string>();
  const start =
    vi.fn<
      (event: ToolExecutionStartEvent<typeof subject, typeof context>) => void
    >();
  const end =
    vi.fn<
      (event: ToolExecutionEndEvent<typeof subject, typeof context>) => void
    >();
  const { agents } = createTestAgent({
    subject,
    context,
    agent: {
      maxSteps: 1,
      prepareStep: () => ({ model: scriptedModel([["write"]]) }),
      connect(turn) {
        return {
          tools: {
            write: tool({
              inputSchema,
              execute(_, { toolCallId }) {
                receipts.add(
                  toolReceiptKey(turn, { toolName: "write", toolCallId }),
                );
                return "private result";
              },
            }),
          },
        };
      },
      policy: () => ({ tools: ["write"] }),
      onToolExecutionStart(event) {
        expectTypeOf(event.subject.org).toBeString();
        expectTypeOf(event.context.ticket).toBeNumber();
        start(event);
      },
      onToolExecutionEnd: end,
    },
  });
  const results = await Promise.all(
    ["job", "job", "next"].map((idempotencyKey) =>
      agents.api.generate({ ...job, idempotencyKey, context }),
    ),
  );
  expect(receipts.size).toBe(2);
  expect(start).toHaveBeenCalledTimes(3);
  expect(end).toHaveBeenCalledTimes(3);
  for (const result of results) {
    const event = start.mock.calls.find(
      ([e]) => e.attemptId === result.attemptId,
    )?.[0];
    expect(event).toMatchObject({
      source: "job",
      agent: "test",
      trigger: "generate",
      subject,
      context,
      toolName: "write",
      toolCallId: "1-0",
      receiptKey: expect.any(String),
    });
    expect(receipts).toContain(event?.receiptKey);
    expect(end).toHaveBeenCalledWith({
      ...event,
      status: "success",
      toolExecutionMs: expect.any(Number),
    });
    expect(event).not.toHaveProperty("input");
    expect(event).not.toHaveProperty("messages");
    expect(event).not.toHaveProperty("request");
  }
  const first = start.mock.calls[0]?.[0];
  if (!first) throw new Error("Missing receipt");
  for (const change of [
    { agent: "other" },
    { subject: { id: "other" } },
    { trigger: "continue" as const },
    { toolName: "other" },
    { toolCallId: "other" },
  ]) {
    const changed = { ...first, ...change };
    expect(toolReceiptKey(changed, changed)).not.toBe(first.receiptKey);
  }
});

it("observes only approved local executions and uses the verified continuation key", async () => {
  const execute = vi.fn(() => "saved");
  const start = vi.fn();
  const end = vi.fn();
  const { chat } = createTestAgent({
    subject,
    agent: {
      connect: () => ({
        tools: { write: tool({ inputSchema, execute, needsApproval: true }) },
      }),
      policy: () => ({ tools: ["write"], maxToolCalls: 1 }),
      prepareMessages: ({ messages }) => ({
        messages,
        operationId: "verified",
      }),
      onToolExecutionStart: start,
      onToolExecutionEnd: end,
    },
  });
  let attemptId: string | null = null;
  for (const approved of [false, true]) {
    const response = await chat({
      operationId: "forged",
      messages: [
        user,
        {
          id: "a",
          role: "assistant",
          parts: [
            {
              type: "tool-write",
              state: "approval-responded",
              toolCallId: "c",
              input: {},
              approval: { id: "approval", approved },
            },
          ],
        },
      ],
    });
    expect(response.status).toBe(200);
    await response.text();
    for (const callback of [start, execute, end])
      expect(callback).toHaveBeenCalledTimes(approved ? 1 : 0);
    attemptId = response.headers.get("x-dimah-attempt-id");
  }
  expect(end).toHaveBeenCalledWith(
    expect.objectContaining({
      source: "chat",
      trigger: "continue",
      operationId: "verified",
      toolCallId: "c",
      attemptId,
      status: "success",
    }),
  );
});

it("reserves slots before async hooks and observes one end per parallel or streamed execution", async () => {
  const end = vi.fn<(event: ToolExecutionEndEvent) => void>();
  const events: string[] = [];
  const both = Promise.withResolvers<void>();
  const write = tool({
    inputSchema,
    async *execute() {
      events.push("write");
      yield "partial";
      yield "done";
      events.push("drained");
    },
  });
  const read = dynamicTool({
    inputSchema,
    execute() {
      throw new Error("private failure");
    },
  });
  const { agents } = createTestAgent({
    subject,
    model: scriptedModel([["write", "write", "read"]]),
    agent: {
      connect: () => ({ tools: { write, read } }),
      policy: () => ({ tools: ["write", "read"], toolLimits: { write: 1 } }),
      async onToolExecutionStart({ toolName }) {
        events.push("start " + toolName);
        if (events.length === 2) both.resolve();
        await both.promise;
        events.push("ready " + toolName);
      },
      onToolExecutionEnd(event) {
        end(event);
        events.push("end " + event.toolName);
      },
    },
  });
  const result = await agents.api.generate(job);
  expect(result.stopReasons).toEqual([
    { type: "toolLimit", toolName: "write" },
  ]);
  expect(events.filter((e) => e.includes("write"))).toEqual([
    "start write",
    "ready write",
    "write",
    "end write",
  ]);
  expect(events).toContain("drained");
  expect(events.indexOf("drained")).toBeLessThan(events.indexOf("end write"));
  expect(end).toHaveBeenCalledTimes(2);
  const calls = end.mock.calls.map(([event]) => event);
  expect(calls).toContainEqual(
    expect.objectContaining({ toolName: "write", status: "success" }),
  );
  expect(calls).toContainEqual(
    expect.objectContaining({ toolName: "read", status: "error" }),
  );
  expect(new Set(calls.map((event) => event.receiptKey)).size).toBe(2);
  for (const event of calls) {
    expect(event.toolExecutionMs).toBeGreaterThanOrEqual(0);
    for (const key of [
      "input",
      "output",
      "messages",
      "toolCall",
      "toolOutput",
      "error",
    ])
      expect(event).not.toHaveProperty(key);
  }
});

it("keeps a successful receipt when the next chat step fails", async () => {
  const start = vi.fn();
  const end = vi.fn();
  const settle = vi.fn();
  const onError = vi.fn();
  const failed = new MockLanguageModelV4({
    doStream: async () => {
      throw new Error("later failure");
    },
  });
  const { chat } = createTestAgent({
    subject,
    onError,
    model: scriptedModel([["write"]]),
    plugins: [{ id: "billing", hooks: { settle } }],
    agent: {
      connect: () => ({
        tools: { write: tool({ inputSchema, execute: () => "saved" }) },
      }),
      policy: () => ({ tools: ["write"] }),
      prepareStep: ({ stepNumber }) => (stepNumber ? { model: failed } : {}),
      onToolExecutionStart: start,
      onToolExecutionEnd: end,
    },
  });
  const response = await chat({ messages: [user] });
  const body = await response.text();
  expect(body).not.toContain("receiptKey");
  expect(failed.doStreamCalls).toHaveLength(1);
  expect(start).toHaveBeenCalledTimes(1);
  expect(end).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ status: "success" }),
  );
  expect(onError).toHaveBeenCalledWith(
    expect.objectContaining({ phase: "provider" }),
  );
  expect(settle).toHaveBeenCalledTimes(1);
});

it("reports interruption without exposing an abort reason as a tool result", async () => {
  const controller = new AbortController();
  const end = vi.fn();
  const { agents } = createTestAgent({
    subject,
    model: scriptedModel([["write"]]),
    agent: {
      connect: () => ({
        tools: {
          write: tool({
            inputSchema,
            execute(): string {
              controller.abort();
              throw controller.signal.reason;
            },
          }),
        },
      }),
      policy: () => ({ tools: ["write"] }),
      onToolExecutionEnd: end,
    },
  });
  await expect(
    agents.api.generate({ ...job, abortSignal: controller.signal }),
  ).rejects.toMatchObject({ code: "TURN_ABORTED" });
  expect(end).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ status: "interrupted" }),
  );
});

it.each(["toolStart", "toolEnd"])(
  "reports %s errors privately without repeating work",
  async (phase) => {
    const onError = vi.fn();
    const execute = vi.fn(() => "saved");
    const settle = vi.fn();
    const failure = new Error("receipt unavailable");
    const { agents, model } = createTestAgent({
      subject,
      onError,
      model: scriptedModel([["write"]]),
      plugins: [{ id: "billing", hooks: { settle } }],
      agent: {
        connect: () => ({ tools: { write: tool({ inputSchema, execute }) } }),
        policy: () => ({ tools: ["write"] }),
        async onToolExecutionStart() {
          if (phase === "toolStart") throw failure;
        },
        onToolExecutionEnd() {
          throw failure;
        },
      },
    });
    const result = await agents.api.generate(job);
    expect(result.text).toBe("ok");
    expect(execute).toHaveBeenCalledTimes(phase === "toolStart" ? 0 : 1);
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        error: failure,
        phase,
        attemptId: result.attemptId,
      }),
    );
    expect(JSON.stringify(model.doGenerateCalls)).not.toContain(
      failure.message,
    );
    expect(settle).toHaveBeenCalledTimes(1);
  },
);
