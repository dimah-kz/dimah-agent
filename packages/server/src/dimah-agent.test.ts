import { APICallError, LoadAPIKeyError, jsonSchema } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import { createAgentEndpoint } from "./http/create-endpoint";
import { dimahAgent } from "./dimah-agent";
import { AgentError } from "./error";
import type { AgentPlugin } from "./plugin/types";

function textModel(text: string) {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 2, text: 2, reasoning: 0 },
      },
      warnings: [],
    }),
    doStream: async () => ({
      stream: convertArrayToReadableStream([
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: text },
        { type: "text-end", id: "t1" },
        {
          type: "finish",
          finishReason: { unified: "stop", raw: "stop" },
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
}

function chatRequest(agent = "support") {
  return new Request(`https://app.test/api/agent/${agent}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: "chat-1",
      trigger: "submit-message",
      messages: [
        {
          id: "user-1",
          role: "user",
          parts: [{ type: "text", text: "hello" }],
        },
      ],
    }),
  });
}

describe("dimahAgent handler", () => {
  it("denies a request with no subject before any stream byte", async () => {
    const agents = dimahAgent({
      resolveSubject: () => null,
      agents: { support: { model: textModel("hi") } },
    });
    const response = await agents.handler(chatRequest());
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      code: "SUBJECT_REQUIRED",
    });
  });

  it("reads a proxied POST the way Next.js App Router passes the request", async () => {
    const agents = dimahAgent({
      resolveSubject: () => null,
      agents: { support: { model: textModel("hi") } },
    });
    const request = chatRequest();
    const proxied = new Proxy(request, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    // Node rejects a Proxy as a Request input. The message differs by version.
    expect(() => new Request(proxied, { body: "{}" })).toThrow();
    const response = await agents.handler(proxied);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      code: "SUBJECT_REQUIRED",
    });
  });

  it("lists the turn route at runtime", () => {
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: textModel("hi") } },
    });
    expect(agents.routes).toEqual([
      { method: "POST", path: "/api/agent/:agent" },
    ]);
  });

  it("trims trailing slashes while rejecting empty or ambiguous base paths", () => {
    const create = (basePath: string) =>
      dimahAgent({
        basePath,
        resolveSubject: () => ({ id: "arya" }),
        agents: { support: { model: textModel("hi") } },
      });
    expect(create("/chat///").routes).toEqual([
      { method: "POST", path: "/chat/:agent" },
    ]);
    expect(() => create("///")).toThrow(/basePath/);
    expect(() => create("/chat//internal")).toThrow(/basePath/);
  });

  it("mounts a plugin endpoint under the plugin id", async () => {
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: textModel("hi") } },
      plugins: [
        {
          id: "audit",
          endpoints: {
            ping: createAgentEndpoint(
              "/audit/ping",
              { method: "GET" },
              (ctx) => ({ subject: ctx.subject.id }),
            ),
          },
        },
      ],
    });
    expect(agents.routes).toContainEqual({
      method: "GET",
      path: "/api/agent/audit/ping",
    });
    const response = await agents.handler(
      new Request("https://app.test/api/agent/audit/ping"),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ subject: "arya" });
  });

  it("returns a JSON error when no route matches", async () => {
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: textModel("hi") } },
    });
    const response = await agents.handler(
      new Request("https://app.test/api/other/support", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      code: "ROUTE_NOT_FOUND",
    });
  });

  it("denies an unknown agent", async () => {
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: textModel("hi") } },
    });
    const response = await agents.handler(chatRequest("billing"));
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      code: "AGENT_UNKNOWN",
    });
  });

  it("only starts configured agents on both entry points", async () => {
    const admit = vi.fn();
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: {},
      plugins: [{ id: "observe", hooks: { admit } }],
    });
    for (const agent of ["constructor", "toString", "__proto__", "%zz"]) {
      const response = await agents.handler(chatRequest(agent));
      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toMatchObject({
        code: "AGENT_UNKNOWN",
      });
      await expect(
        agents.api.generate({
          // @ts-expect-error Exercise the runtime check for untyped callers.
          agent,
          subject: { id: "arya" },
          prompt: "hi",
          idempotencyKey: "job",
        }),
      ).rejects.toMatchObject({ code: "AGENT_UNKNOWN" });
    }
    expect(admit).not.toHaveBeenCalled();
  });

  it("validates and types plugin inputs and rejects an empty subject id", async () => {
    let subjectId = "arya";
    const save = createAgentEndpoint(
      "/notes/save",
      {
        method: "POST",
        query: z.object({ id: z.coerce.number() }),
        body: z.object({ text: z.string().trim() }),
      },
      ({ query, body }) => {
        expectTypeOf(query.id).toEqualTypeOf<number>();
        expectTypeOf(body.text).toEqualTypeOf<string>();
        return { id: query.id, text: body.text };
      },
    );
    const agents = dimahAgent({
      resolveSubject: () => ({ id: subjectId }),
      agents: { support: { model: textModel("hi") } },
      plugins: [{ id: "notes", endpoints: { save } }],
    });
    const send = (body: string) =>
      agents.handler(
        new Request("https://app.test/api/agent/notes/save?id=2", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        }),
      );
    const valid = JSON.stringify({ text: " hi " });
    await expect((await send(valid)).json()).resolves.toEqual({
      id: 2,
      text: "hi",
    });
    for (const body of ["{", "{}"]) {
      const response = await send(body);
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        code: "INVALID_BODY",
      });
    }
    subjectId = "";
    expect((await send(valid)).status).toBe(401);
    expect((await agents.handler(chatRequest())).status).toBe(401);
  });

  it("does not let a plugin POST shadow the turn route", () => {
    const shadow = createAgentEndpoint(
      "/notes",
      { method: "POST" },
      () => ({}),
    );
    expect(() =>
      dimahAgent({
        resolveSubject: () => null,
        agents: {},
        plugins: [{ id: "notes", endpoints: { shadow } }],
      }),
    ).toThrow(/conflicts/);
  });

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

  it("streams a turn for a signed-in subject", async () => {
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: textModel("hello from the model") } },
    });
    const response = await agents.handler(chatRequest());
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("hello from the model");
  });

  it("does not offer a tool the policy left out", async () => {
    const model = textModel("ok");
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: {
        support: {
          model,
          connect: () => ({
            tools: {
              search_code: {
                description: "search",
                inputSchema: jsonSchema({ type: "object", properties: {} }),
              },
              create_issue: {
                description: "create",
                inputSchema: jsonSchema({ type: "object", properties: {} }),
              },
            },
          }),
          policy: () => ({ tools: ["search_code"] }),
        },
      },
    });
    const response = await agents.handler(chatRequest());
    expect(response.status).toBe(200);
    await response.text();
    const offered = model.doStreamCalls[0]?.tools?.map((tool) => tool.name);
    expect(offered).toEqual(["search_code"]);
  });

  it("rejects a body that is not JSON", async () => {
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: textModel("hi") } },
    });
    const response = await agents.handler(
      new Request("https://app.test/api/agent/support", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "hello",
      }),
    );
    expect(response.status).toBe(415);
    await expect(response.json()).resolves.toMatchObject({
      code: "UNSUPPORTED_MEDIA_TYPE",
    });
  });

  it("rejects a body over the size cap", async () => {
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: textModel("hi") } },
      maxRequestBodySize: 32,
    });
    const response = await agents.handler(chatRequest());
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({
      code: "REQUEST_TOO_LARGE",
    });
  });

  it("rejects messages that are not UI messages", async () => {
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: textModel("hi") } },
    });
    const response = await agents.handler(
      new Request("https://app.test/api/agent/support", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          messages: [{ id: "user-1", role: "user" }],
        }),
      }),
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: "INVALID_BODY",
    });
  });

  it("lets a plugin deny the turn before the model is called", async () => {
    const model = textModel("nope");
    const deny: AgentPlugin = {
      id: "usage",
      errorCodes: { QUOTA_EXCEEDED: 402 },
      hooks: {
        admit() {
          throw new AgentError("QUOTA_EXCEEDED", 402);
        },
      },
    };
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model } },
      plugins: [deny],
    });
    const response = await agents.handler(chatRequest());
    expect(response.status).toBe(402);
    expect(model.doStreamCalls).toHaveLength(0);
  });
});

describe("dimahAgent api.generate", () => {
  it("runs remaining settlement hooks when an observer fails", async () => {
    const close = vi.fn();
    const settle = vi.fn();
    const abandon = vi.fn();
    const agents = dimahAgent({
      resolveSubject: () => null,
      agents: {
        support: {
          model: textModel("ok"),
          connect: () => ({ tools: {}, close }),
        },
      },
      plugins: [
        {
          id: "observer",
          hooks: {
            settle() {
              throw new Error("observer failed");
            },
          },
        },
        { id: "ledger", hooks: { settle, abandon } },
      ],
    });
    await expect(
      agents.api.generate({
        agent: "support",
        subject: { id: "arya" },
        prompt: "hello",
        idempotencyKey: "job",
      }),
    ).rejects.toMatchObject({
      code: "SETTLEMENT_FAILED",
      cause: new Error("observer failed"),
      retryable: false,
    });
    expect(settle).toHaveBeenCalledTimes(1);
    expect(abandon).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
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

describe("turn controls and reporting", () => {
  const subject = { id: "arya" };
  const job = {
    agent: "support" as const,
    subject,
    prompt: "hello",
    idempotencyKey: "job",
  };

  it("checks agent access before history, plugins or tools on both paths", async () => {
    const model = textModel("unused");
    const admit = vi.fn();
    const connect = vi.fn(() => ({ tools: {} }));
    const prepareMessages = vi.fn(() => []);
    const onError = vi.fn();
    const agents = dimahAgent({
      resolveSubject: async () => ({ ...subject, plan: "free" }),
      agents: {
        support: {
          model,
          authorize: async ({ subject, agent, request, trigger }) => {
            expect(agent).toBe("support");
            expect(request !== undefined).toBe(trigger !== "generate");
            return subject.plan === "pro";
          },
          prepareMessages,
          connect,
        },
      },
      plugins: [{ id: "observer", hooks: { admit } }],
      onError,
    });
    const denied = await agents.handler(chatRequest());
    expect(denied.status).toBe(403);
    const error = {
      code: "AGENT_FORBIDDEN",
      retryable: false,
      attemptId: expect.any(String),
    };
    expect(await denied.json()).toMatchObject(error);
    await expect(
      agents.api.generate({ ...job, subject: { ...subject, plan: "free" } }),
    ).rejects.toMatchObject({ ...error, status: 403 });
    expect(agents.$ERROR_CODES.AGENT_FORBIDDEN).toBe(403);
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "authorize" }),
    );
    expect(prepareMessages).not.toHaveBeenCalled();
    expect(admit).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(model.doStreamCalls).toHaveLength(0);
  });

  it("supports job-only agents and infers the registered names", async () => {
    const model = textModel("ok");
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: {
        support: { model, authorize: ({ trigger }) => trigger === "generate" },
        search: { model },
      },
    });
    type Input = Parameters<typeof agents.api.generate>[0];
    expectTypeOf<Input["agent"]>().toEqualTypeOf<"support" | "search">();
    expect((await agents.handler(chatRequest())).status).toBe(403);
    expect((await agents.api.generate(job)).text).toBe("ok");
  });

  it("rejects malformed agent checks and plugin factories at startup", () => {
    const model = textModel("unused");
    const resolveSubject = () => subject;
    expect(() =>
      dimahAgent({
        resolveSubject,
        // @ts-expect-error Simulate invalid JavaScript configuration.
        agents: { support: { model, authorize: false } },
      }),
    ).toThrow(/authorize/);
    expect(() =>
      dimahAgent({
        resolveSubject,
        agents: { support: { model } },
        // @ts-expect-error A missing return must not silently disable admission.
        plugins: () => undefined,
      }),
    ).toThrow(/plugins/);
  });

  it("requires a literal true authorization decision", async () => {
    const model = textModel("unused");
    const agents = dimahAgent({
      resolveSubject: () => subject,
      // @ts-expect-error A truthy string is not an authorization decision.
      agents: { support: { model, authorize: () => "false" } },
    });
    expect((await agents.handler(chatRequest())).status).toBe(403);
    expect(model.doStreamCalls).toHaveLength(0);
  });

  it("reports failed authorization privately and stops the turn", async () => {
    const model = textModel("unused");
    const failure = new Error("private plan lookup");
    const onError = vi.fn();
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: {
        support: {
          model,
          authorize: () => {
            throw failure;
          },
        },
      },
      onError,
    });
    const response = await agents.handler(chatRequest());
    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).toContain("CONFIGURATION_ERROR");
    expect(body).not.toContain(failure.message);
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ phase: "authorize", error: failure }),
    );
    expect(model.doStreamCalls).toHaveLength(0);
  });

  it("reports all background failures with the same ID without leaking them into chat", async () => {
    const onError = vi.fn(async () => {
      throw new Error("logger unavailable");
    });
    const agents = dimahAgent({
      resolveSubject: () => subject,
      onError,
      agents: {
        support: {
          model: textModel("ok"),
          connect: () => ({
            tools: {},
            close() {
              throw new Error("private close");
            },
          }),
        },
      },
      plugins: [
        {
          id: "ledger",
          hooks: {
            settle() {
              throw new Error("private settle");
            },
          },
        },
      ],
    });
    const response = await agents.handler(chatRequest());
    const attemptId = response.headers.get("x-dimah-attempt-id");
    expect(attemptId).toBeTruthy();
    const text = await response.text();
    expect(text).toContain("ok");
    expect(text).not.toContain("private");
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(2));
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "support",
        subject,
        phase: "settle",
        attemptId,
        pluginId: "ledger",
        error: new Error("private settle"),
      }),
    );
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "close", attemptId }),
    );
  });

  it("redacts provider errors and keeps the original exception server-side", async () => {
    const failure = new Error("private provider response");
    const onError = vi.fn(() => {
      throw new Error("logger unavailable");
    });
    const agents = dimahAgent({
      resolveSubject: () => subject,
      onError,
      agents: {
        support: {
          model: new MockLanguageModelV4({
            doGenerate: async () => {
              throw failure;
            },
            doStream: async () => {
              throw failure;
            },
          }),
        },
      },
    });
    await expect(agents.api.generate(job)).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      status: 502,
      attemptId: expect.any(String),
      message: "The model call failed.",
      cause: failure,
      retryable: true,
    });
    const response = await agents.handler(chatRequest());
    expect(await response.text()).not.toContain("private provider");
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(2));
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: "provider",
        error: failure,
        attemptId: response.headers.get("x-dimah-attempt-id"),
      }),
    );
  });

  it("rejects client system messages and preserves the user key across preparation", async () => {
    const model = textModel("ok");
    const admit = vi.fn();
    const system = {
      id: "s",
      role: "system" as const,
      parts: [{ type: "text" as const, text: "trusted" }],
    };
    const prepare = vi.fn();
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: {
        support: {
          model,
          maxOutputTokens: 42,
          timeoutMs: 10_000,
          prepareMessages({ messages, subject }) {
            prepare(subject);
            return [system, ...messages];
          },
        },
      },
      plugins: [{ id: "ledger", hooks: { admit } }],
    });
    const request = chatRequest();
    const original = (await request.json()) as { messages: unknown[] };
    const denied = await agents.handler(
      new Request(request.url, {
        method: "POST",
        headers: request.headers,
        body: JSON.stringify({ messages: [system, ...original.messages] }),
      }),
    );
    expect(await denied.json()).toMatchObject({
      code: "INVALID_BODY",
      retryable: false,
      attemptId: expect.any(String),
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(admit).not.toHaveBeenCalled();
    const response = await agents.handler(chatRequest());
    await response.text();
    expect(admit).toHaveBeenCalledWith(
      expect.objectContaining({ userMessageId: "user-1" }),
    );
    expect(model.doStreamCalls[0]).toMatchObject({ maxOutputTokens: 42 });
    expect(model.doStreamCalls[0]?.prompt[0]).toMatchObject({
      role: "system",
      content: "trusted",
    });
    const result = await agents.api.generate(job);
    expect(result.attemptId).toBeTruthy();
    expect(model.doGenerateCalls[0]).toMatchObject({ maxOutputTokens: 42 });
    expect(prepare).toHaveBeenCalledExactlyOnceWith(subject);
  });

  it("fails closed if the prepared turn changes the last user ID", async () => {
    const admit = vi.fn();
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: {
        support: {
          model: textModel("unused"),
          prepareMessages: ({ messages }) =>
            messages.map((message) => ({ ...message, id: "new" })),
        },
      },
      plugins: [{ id: "ledger", hooks: { admit } }],
    });
    expect(await (await agents.handler(chatRequest())).json()).toMatchObject({
      code: "CONFIGURATION_ERROR",
      retryable: false,
    });
    expect(admit).not.toHaveBeenCalled();
  });

  it.each([
    { maxOutputTokens: 0 },
    { timeoutMs: 1.1 },
    { timeoutMs: 2 ** 31 },
    { maxSteps: NaN },
  ])("validates limits at setup %#", (limits) => {
    expect(() =>
      dimahAgent({
        resolveSubject: () => subject,
        agents: {
          support: { model: textModel("unused"), ...limits },
        },
      }),
    ).toThrow(RangeError);
  });

  it("rejects a malformed job prompt before a hold can become liable", async () => {
    const admit = vi.fn();
    const model = textModel("unused");
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: { support: { model } },
      plugins: [{ id: "ledger", hooks: { admit } }],
    });
    await expect(
      agents.api.generate({ ...job, prompt: [] }),
    ).rejects.toMatchObject({
      code: "INVALID_BODY",
      retryable: false,
    });
    await expect(
      agents.api.generate({
        ...job,
        prompt: [{ role: "system", content: "private" }],
      }),
    ).rejects.toMatchObject({ code: "INVALID_BODY" });
    expect(admit).not.toHaveBeenCalled();
    expect(model.doGenerateCalls).toHaveLength(0);
    await expect(
      agents.api.generate({
        ...job,
        prompt: [{ role: "user", content: "hello" }],
      }),
    ).resolves.toMatchObject({ text: "unused" });
  });

  it.each([
    [
      new LoadAPIKeyError({ message: "private settings" }),
      "CONFIGURATION_ERROR",
    ],
    [
      new APICallError({
        message: "private provider failure",
        url: "https://provider.test",
        requestBodyValues: {},
        statusCode: 400,
        isRetryable: false,
      }),
      "PROVIDER_ERROR",
    ],
  ] as const)(
    "respects permanent provider failures %#",
    async (failure, code) => {
      const agents = dimahAgent({
        resolveSubject: () => subject,
        agents: {
          support: {
            model: new MockLanguageModelV4({
              doGenerate: async () => {
                throw failure;
              },
            }),
          },
        },
      });
      await expect(agents.api.generate(job)).rejects.toMatchObject({
        code,
        retryable: false,
        cause: failure,
        message: expect.not.stringContaining("private"),
      });
    },
  );

  it("skips policy and closes the connection if a job is cancelled during setup", async () => {
    const controller = new AbortController();
    const close = vi.fn();
    const release = vi.fn();
    const policy = vi.fn(() => ({ tools: [] }));
    const model = textModel("unused");
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: {
        support: {
          model,
          connect() {
            controller.abort();
            return { tools: {}, close };
          },
          policy,
        },
      },
      plugins: [{ id: "ledger", hooks: { release } }],
    });
    await expect(
      agents.api.generate({ ...job, abortSignal: controller.signal }),
    ).rejects.toMatchObject({ code: "TURN_ABORTED" });
    expect(policy).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  function cancelFirstStep() {
    const controller = new AbortController();
    const release = vi.fn();
    const abandon = vi.fn();
    const model = textModel("unused");
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: {
        support: {
          model,
          prepareStep() {
            controller.abort();
            return {};
          },
        },
      },
      plugins: [{ id: "ledger", hooks: { release, abandon } }],
    });
    return { agents, model, signal: controller.signal, release, abandon };
  }

  it("releases the hold if the first prepareStep is cancelled on a job", async () => {
    const { agents, model, signal, release, abandon } = cancelFirstStep();
    await expect(
      agents.api.generate({ ...job, abortSignal: signal }),
    ).rejects.toMatchObject({ code: "TURN_ABORTED" });
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(release).toHaveBeenCalledOnce();
    expect(abandon).not.toHaveBeenCalled();
  });

  it("releases the hold if the first prepareStep is cancelled on chat", async () => {
    const { agents, model, signal, release, abandon } = cancelFirstStep();
    const response = await agents.handler(
      new Request(chatRequest(), { signal }),
    );
    await response.text();
    // The SDK can finish the UI stream before the step resumes.
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(model.doStreamCalls).toHaveLength(0);
    expect(release).toHaveBeenCalledOnce();
    expect(abandon).not.toHaveBeenCalled();
  });

  it("preserves a permanent provider failure when the deadline expires during cleanup", async () => {
    const controller = new AbortController();
    const failure = new APICallError({
      message: "invalid request",
      url: "https://provider.test",
      requestBodyValues: {},
      statusCode: 400,
      isRetryable: false,
    });
    const abandon = vi.fn();
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: {
        support: {
          model: new MockLanguageModelV4({
            doGenerate: async () => {
              throw failure;
            },
          }),
          connect: () => ({
            tools: {},
            close: () =>
              controller.abort(new DOMException("late", "TimeoutError")),
          }),
        },
      },
      plugins: [{ id: "ledger", hooks: { abandon } }],
    });
    await expect(
      agents.api.generate({ ...job, abortSignal: controller.signal }),
    ).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      retryable: false,
      cause: failure,
    });
    expect(abandon).toHaveBeenCalledOnce();
  });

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
