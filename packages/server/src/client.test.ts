import { DefaultChatTransport } from "ai";
import { expect, it } from "vitest";
import { parseAgentError } from "./client";
import { AgentError } from "./error";
import { createTestAgent } from "./testing";

const failure = { code: "PLAN_BUSY", message: "Try later.", retryable: true };

it("reads a plugin denial through the AI SDK transport and real handler", async () => {
  const { agents, model } = createTestAgent({
    subject: { id: "arya" },
    plugins: [
      {
        id: "plan",
        hooks: {
          admit() {
            throw new AgentError(failure.code, 429, failure.message, {
              retryable: true,
              retryAfterSeconds: 10,
            });
          },
        },
      },
    ],
  });
  const transport = new DefaultChatTransport({
    api: "https://app.test/api/agent/test",
    fetch: (url, init) => agents.handler(new Request(url, init)),
  });
  const error = await transport
    .sendMessages({
      chatId: "chat",
      messages: [
        { id: "u", role: "user", parts: [{ type: "text", text: "hi" }] },
      ],
      trigger: "submit-message",
      messageId: undefined,
      abortSignal: undefined,
      headers: undefined,
      metadata: undefined,
      body: undefined,
    })
    .catch((error: unknown) => error);
  expect(parseAgentError(error)).toStrictEqual({
    ...failure,
    attemptId: expect.any(String),
    retryAfterSeconds: 10,
  });
  expect(model.doStreamCalls).toHaveLength(0);
});

it("prefers the body, accepts a serialized error message and copies only public fields", () => {
  const error = new Error(JSON.stringify(failure));
  expect(parseAgentError(error)).toStrictEqual(failure);
  const denied = { ...failure, code: "TURN_SETTLED", retryable: false };
  expect(
    parseAgentError(
      Object.assign(error, {
        responseBody: JSON.stringify({ ...denied, internal: "omit" }),
        responseHeaders: { authorization: "omit" },
        requestBodyValues: { prompt: "omit" },
      }),
    ),
  ).toStrictEqual(denied);
  expect(
    parseAgentError({ responseBody: "<html>", message: error.message }),
  ).toBeUndefined();
});

it("ignores network, stream and malformed errors", () => {
  for (const error of [
    undefined,
    null,
    {},
    new Error("network"),
    new Error("stream ended"),
    { responseBody: failure },
  ])
    expect(parseAgentError(error)).toBeUndefined();
  for (const value of [
    null,
    [],
    {},
    { code: "OTHER" },
    { ...failure, code: " " },
    { ...failure, message: null },
    { ...failure, retryable: "false" },
    { ...failure, attemptId: 7 },
    { ...failure, attemptId: "" },
    ...[0, -1, 0.1, "1", null, Number.MAX_SAFE_INTEGER + 1].map(
      (retryAfterSeconds) => ({ ...failure, retryAfterSeconds }),
    ),
  ])
    expect(
      parseAgentError({ responseBody: JSON.stringify(value) }),
    ).toBeUndefined();
});
