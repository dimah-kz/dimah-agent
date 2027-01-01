import { dynamicTool, hasToolCall, tool, type UIMessage } from "ai";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type {
  AgentDefinition,
  AgentPlugin,
  AgentPolicy,
  TurnDetails,
} from "../index";
import { createTestAgent } from "../testing";
import { scriptedModel } from "../test/models";

const subject = { id: "staff" };
const user: UIMessage = {
  id: "u",
  role: "user",
  parts: [{ type: "text", text: "hello" }],
};
const job = {
  agent: "test" as const,
  subject,
  prompt: "hello",
  idempotencyKey: "j",
};
const inputSchema = z.object({});
const read = tool({ inputSchema, execute: () => "ok" });

describe.each(["chat", "job"] as const)("%s turn details", (source) => {
  async function run(
    batches: string[][],
    agent: Omit<AgentDefinition, "model">,
    plugins: AgentPlugin[] = [],
  ) {
    const model = scriptedModel(batches);
    const settle = vi.fn();
    const save = vi.fn<(event: TurnDetails) => void>();
    const { agents, chat } = createTestAgent({
      subject,
      model,
      plugins: [...plugins, { id: "billing", hooks: { settle } }],
      agent: { ...agent, chat: { onEnd: save } },
    });
    if (source === "chat") {
      const response = await chat({ messages: [user] });
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).not.toContain("stopReasons");
      expect(body).not.toContain("execution limit");
    } else {
      const result = await agents.api.generate({ ...job, onResult: save });
      expect(result).toMatchObject(save.mock.calls[0]?.[0] ?? {});
      expect(result.usage.inputTokens).toBe(result.stepCount * 3);
    }
    expect(settle).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
    const calls =
      source === "chat" ? model.doStreamCalls : model.doGenerateCalls;
    const event = save.mock.calls[0]?.[0];
    if (!event) throw new Error("Missing saved result");
    expect(event.stepCount).toBe(calls.length);
    return { calls, event, charge: settle.mock.calls[0]?.[0] };
  }

  it("reports all matches once in configuration order and isolates SDK metrics", async () => {
    const check = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return true;
    });
    const pluginStop = vi.fn(() => true);
    const { event, charge } = await run(
      [["read"]],
      {
        maxSteps: 1,
        connect: () => ({ tools: { read } }),
        policy: () => ({ tools: ["read"] }),
        stopWhen: [
          check,
          ({ steps }) => {
            if (steps[0]) steps[0].usage.inputTokens = 99;
            return false;
          },
          hasToolCall("read"),
        ],
      },
      [
        { id: "first", hooks: { stopWhen: pluginStop } },
        { id: "second", hooks: { stopWhen: () => true } },
      ],
    );
    expect(check).toHaveBeenCalledTimes(1);
    expect(pluginStop).toHaveBeenCalledTimes(1);
    expect(event).toMatchObject({
      finishReason: "tool-calls",
      stoppedBy: "stop-condition",
      stepCount: 1,
      stopReasons: [
        { type: "maxSteps" },
        { type: "agent", index: 0 },
        { type: "agent", index: 2 },
        { type: "plugin", pluginId: "first" },
        { type: "plugin", pluginId: "second" },
      ],
    });
    expect(charge.usage.inputTokens).toBe(3);
    expect(charge.steps[0].usage.inputTokens).toBe(3);
  });

  it("counts parallel local and dynamic executions before dispatch and settles the whole step", async () => {
    const write = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return "done";
    });
    const lookup = vi.fn(() => "done");
    const { event, charge } = await run([["write", "write", "read", "read"]], {
      connect: () => ({
        tools: {
          write: tool({ inputSchema, execute: write }),
          read: dynamicTool({ inputSchema, execute: lookup }),
        },
      }),
      policy: () => ({
        tools: ["write", "read"],
        maxToolCalls: 2,
        toolLimits: { write: 1 },
      }),
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(event).toMatchObject({
      stoppedBy: "stop-condition",
      stepCount: 1,
      stopReasons: [
        { type: "maxToolCalls" },
        { type: "toolLimit", toolName: "write" },
      ],
    });
    expect(charge.usage.totalTokens).toBe(5);
  });

  it("removes exhausted tools across steps, keeps a final answer and isolates prepareStep", async () => {
    const { calls, event, charge } = await run([["write"], ["read"]], {
      maxSteps: 3,
      connect: () => ({
        tools: {
          read,
          write: tool({
            inputSchema,
            execute(): string {
              throw new Error("failed");
            },
          }),
        },
      }),
      policy: () => ({
        tools: ["read", "write"],
        maxToolCalls: 2,
        toolLimits: { write: 1 },
      }),
      prepareStep({ steps, stepNumber }) {
        if (steps[0]) steps[0].usage.inputTokens = 200;
        return {
          activeTools: ["read", "write"],
          toolChoice:
            stepNumber === 2 ? { type: "tool", toolName: "write" } : "required",
        };
      },
    });
    expect(calls.map((call) => call.tools?.map((t) => t.name) ?? [])).toEqual([
      ["read", "write"],
      ["read"],
      [],
    ]);
    expect(calls[1]?.toolChoice?.type).toBe("required");
    expect(event).toMatchObject({
      stoppedBy: "model",
      finishReason: "stop",
      stepCount: 3,
      stopReasons: [],
    });
    expect(charge.usage.inputTokens).toBe(9);
    expect(charge.steps[0].usage.inputTokens).toBe(3);
  });

  it("distinguishes an approval from the step ceiling", async () => {
    const execute = vi.fn(() => "ok");
    const start = vi.fn();
    const end = vi.fn();
    const { event } = await run([["write"]], {
      maxSteps: 1,
      connect: () => ({
        tools: { write: tool({ inputSchema, needsApproval: true, execute }) },
      }),
      policy: () => ({ tools: ["write"], maxToolCalls: 1 }),
      onToolExecutionStart: start,
      onToolExecutionEnd: end,
    });
    expect(event).toMatchObject({
      stoppedBy: "approval",
      stepCount: 1,
      stopReasons: [],
    });
    expect(execute).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
  });
});

it.each([
  { maxToolCalls: 0 },
  { maxToolCalls: -1 },
  { maxToolCalls: 1.5 },
  { toolLimits: { read: Number.MAX_SAFE_INTEGER + 1 } },
  { toolLimits: { unknown: 2 } },
  { toolLimits: null },
  { toolLimits: [] },
  { toolLimits: { read: "1" } },
])("rejects malformed limits before the provider %#", async (limits) => {
  const close = vi.fn();
  const release = vi.fn();
  const { agents, model } = createTestAgent({
    subject,
    agent: {
      connect: () => ({ tools: { read }, close }),
      policy: () => ({ tools: ["read"], ...limits }) as AgentPolicy,
    },
    plugins: [{ id: "hold", hooks: { release } }],
  });
  await expect(agents.api.generate(job)).rejects.toMatchObject({
    code: "CONFIGURATION_ERROR",
  });
  expect(model.doGenerateCalls).toHaveLength(0);
  expect(release).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});

it("rejects a cap on tools that run outside the server", async () => {
  const { agents } = createTestAgent({
    subject,
    agent: {
      connect: () => ({ tools: { browser: { inputSchema } } }),
      policy: () => ({ tools: ["browser"], maxToolCalls: 1 }),
    },
  });
  await expect(agents.api.generate(job)).rejects.toMatchObject({
    code: "CONFIGURATION_ERROR",
  });
});

it("keeps saved condition details independent of the returned job", async () => {
  const { agents } = createTestAgent({
    subject,
    model: scriptedModel([["read"]]),
    agent: {
      connect: () => ({ tools: { read } }),
      policy: () => ({ tools: ["read"] }),
      stopWhen: () => true,
    },
  });
  const result = await agents.api.generate({
    ...job,
    onResult({ stopReasons }) {
      const [first] = stopReasons;
      if (first?.type === "agent") first.index = 9;
    },
  });
  expect(result.stopReasons).toEqual([{ type: "agent", index: 0 }]);
});

it("counts a streaming tool once per execution and keeps concurrent attempts independent", async () => {
  const execute = vi.fn(async function* () {
    yield "partial";
    yield "complete";
  });
  const shared = tool({ inputSchema, execute });
  const { agents } = createTestAgent({
    subject,
    model: scriptedModel([
      ["read", "read"],
      ["read", "read"],
    ]),
    agent: {
      connect: () => ({ tools: { read: shared } }),
      policy: () => ({ tools: ["read"], toolLimits: { read: 1 } }),
    },
  });
  const results = await Promise.all(
    ["a", "b"].map((idempotencyKey) =>
      agents.api.generate({ ...job, idempotencyKey }),
    ),
  );
  expect(shared.execute).toBe(execute);
  expect(execute).toHaveBeenCalledTimes(2);
  for (const result of results)
    expect(result.stopReasons).toEqual([
      { type: "toolLimit", toolName: "read" },
    ]);
});
