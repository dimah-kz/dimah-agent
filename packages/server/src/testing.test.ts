import { tool, type UIMessage } from "ai";
import { expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import { createTestAgent } from "./testing";
import type { ToolContext, TurnTrigger } from "./index";

const subject = { id: "staff", org: "team" };
const context = { ticket: 123 };
const user: UIMessage = {
  id: "question",
  role: "user",
  parts: [{ type: "text", text: "hello" }],
};
const assistant: UIMessage = {
  id: "reply",
  role: "assistant",
  parts: [
    {
      type: "tool-read",
      state: "output-available",
      input: {},
      output: "ok",
      toolCallId: "read-1",
    },
  ],
};
const read = tool({ inputSchema: z.object({}), execute: () => "ok" });
const grants = {
  "submit-message": ["read", "write"],
  "regenerate-message": ["read"],
  continue: ["read", "confirm"],
  generate: [],
} satisfies Record<TurnTrigger, string[]>;

it.each([
  ["submit-message", "question"],
  ["regenerate-message", "retry-1"],
  ["continue", "verified"],
  ["generate", "job-1"],
] as const)(
  "exposes the final %s identity and enforces its tools",
  async (trigger, operationId) => {
    const close = vi.fn();
    const settle = vi.fn();
    const admit = vi.fn();
    const seen: ToolContext<typeof subject, typeof context>[] = [];
    const { agents, model, chat } = createTestAgent({
      subject,
      context,
      agent: {
        prepareMessages: ({ trigger, messages }) =>
          trigger === "continue"
            ? { messages: [user, assistant], operationId: "verified" }
            : messages,
        connect(ctx) {
          expectTypeOf(ctx.subject.org).toBeString();
          expectTypeOf(ctx.context.ticket).toBeNumber();
          seen.push(ctx);
          return { tools: { read, write: read, confirm: read }, close };
        },
        policy(ctx) {
          seen.push(ctx);
          expect(ctx).not.toHaveProperty("request");
          return { tools: grants[ctx.trigger] };
        },
        prepareStep(_options, turn) {
          expectTypeOf(turn.context.ticket).toBeNumber();
          expectTypeOf(turn.subject.org).toBeString();
          seen.push(turn);
          return { activeTools: ["read", "write", "confirm"] };
        },
      },
      plugins: [{ id: "observer", hooks: { admit, settle } }],
    });
    const job = trigger === "generate";
    const spoofed = { source: "job", attemptId: "untrusted" };
    let attemptId: string | null;
    if (job) {
      const result = await agents.api.generate({
        agent: "test",
        subject,
        context,
        prompt: "hello",
        idempotencyKey: operationId,
      });
      attemptId = result.attemptId;
    } else {
      const response = await chat({
        messages: trigger === "continue" ? [user, assistant] : [user],
        trigger: trigger === "regenerate-message" ? trigger : "submit-message",
        operationId:
          trigger === "regenerate-message" ? operationId : "untrusted",
        ...spoofed,
      });
      await response.text();
      attemptId = response.headers.get("x-dimah-attempt-id");
    }
    expect(attemptId).toBeTruthy();
    expect(attemptId).not.toBe("untrusted");
    const expected = {
      subject,
      context,
      agent: "test",
      source: job ? "job" : "chat",
      trigger,
      attemptId,
      operationId,
      userMessageId: job ? operationId : user.id,
    };
    expect(seen).toMatchObject([expected, expected, expected]);
    expect(seen[2]).not.toHaveProperty("request");
    expect(Object.isFrozen(seen[2])).toBe(true);
    for (const hook of [admit, settle])
      expect(hook).toHaveBeenCalledWith(expect.objectContaining(expected));
    expect(close).toHaveBeenCalledTimes(1);
    const [call] = job ? model.doGenerateCalls : model.doStreamCalls;
    expect(call).toBeDefined();
    expect(call?.tools?.map((t) => t.name) ?? []).toEqual(grants[trigger]);
  },
);

it("rejects unverified continuations before tool setup", async () => {
  const connect = vi.fn();
  const { chat, model } = createTestAgent({ subject, agent: { connect } });
  expect((await chat({ messages: [user, assistant] })).status).toBe(403);
  expect(connect).not.toHaveBeenCalled();
  expect(model.doStreamCalls).toHaveLength(0);
});
