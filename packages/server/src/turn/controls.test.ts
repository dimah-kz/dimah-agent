import { APICallError, LoadAPIKeyError, Output } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { dimahAgent } from "../dimah-agent";
import { textModel } from "../test/models";
import { chatRequest } from "../test/chat";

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

  it("keeps trigger-based authorization distinct from a private job", async () => {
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

  it("hides job-only names from chat and method lookup but preserves structured jobs", async () => {
    const model = textModel('{"result":"ok"}');
    const resolveContext = vi.fn(() => ({ org: "team" }));
    const admit = vi.fn();
    const settle = vi.fn();
    const authorize = vi.fn(() => true);
    const prepareMessages = vi.fn(() => []);
    const save = vi.fn();
    const agents = dimahAgent({
      resolveSubject: () => subject,
      resolveContext,
      agents: {
        support: { model, chat: false, authorize, prepareMessages },
        search: { model: textModel("public") },
      },
      plugins: [{ id: "billing", hooks: { admit, settle } }],
    });
    const request = chatRequest();
    const approval = new Request(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify({
        messages: [
          { id: "u", role: "user", parts: [{ type: "text", text: "hello" }] },
          {
            id: "a",
            role: "assistant",
            parts: [
              {
                type: "tool-write",
                toolCallId: "c",
                input: {},
                state: "approval-responded",
                approval: { id: "confirm", approved: true },
              },
            ],
          },
        ],
      }),
    });
    for (const post of [request, approval, chatRequest("%73upport")]) {
      const response = await agents.handler(post);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "AGENT_UNKNOWN" });
    }
    const get = await agents.handler(new Request(request.url));
    expect(get.status).toBe(404);
    expect(get.headers.has("Allow")).toBe(false);
    for (const callback of [
      resolveContext,
      authorize,
      prepareMessages,
      admit,
      settle,
    ])
      expect(callback).not.toHaveBeenCalled();
    expect(model.doStreamCalls).toHaveLength(0);

    const result = await agents.api.generate({
      ...job,
      context: { org: "team" },
      output: Output.choice({ options: ["ok", "retry"] }),
      onResult: save,
    });
    expectTypeOf(result.output).toEqualTypeOf<"ok" | "retry">();
    expect(result.output).toBe("ok");
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        output: "ok",
        attemptId: result.attemptId,
      }),
    );
    for (const callback of [authorize, admit, settle])
      expect(callback).toHaveBeenCalledTimes(1);
    expect(
      await (await agents.handler(chatRequest("search"))).text(),
    ).toContain("public");
  });

  it("routes overlapping requests on one agent without exposing trusted context to the provider", async () => {
    const standard = textModel("standard");
    const priority = textModel("priority");
    const both = Promise.withResolvers<void>();
    const ids = new Set<string>();
    const agents = dimahAgent({
      resolveSubject: ({ request }) => ({
        id: request.headers.get("user") ?? "guest",
      }),
      resolveContext: ({ subject }) => ({
        priority: subject.id === "member",
        privateKey: "server-only",
      }),
      agents: {
        support: {
          model: standard,
          maxOutputTokens: 100,
          async prepareStep({ stepNumber }, turn) {
            ids.add(turn.attemptId);
            if (ids.size === 2) both.resolve();
            await both.promise;
            expect(stepNumber).toBe(0);
            return turn.context.priority
              ? { model: priority, maxOutputTokens: 200 }
              : { maxOutputTokens: 50 };
          },
        },
      },
    });
    const member = chatRequest();
    member.headers.set("user", "member");
    const replies = await Promise.all(
      [member, chatRequest()].map(async (request) => {
        const response = await agents.handler(request);
        return response.text();
      }),
    );
    expect(replies).toEqual([
      expect.stringContaining("priority"),
      expect.stringContaining("standard"),
    ]);
    expect(priority.doStreamCalls[0]?.maxOutputTokens).toBe(100);
    expect(standard.doStreamCalls[0]?.maxOutputTokens).toBe(50);
    for (const model of [standard, priority]) {
      expect(model.doStreamCalls).toHaveLength(1);
      expect(JSON.stringify(model.doStreamCalls)).not.toContain("server-only");
    }
  });

  it("stops a cancelled routing decision before dispatching the selected model", async () => {
    const controller = new AbortController();
    const selected = textModel("unused");
    const release = vi.fn();
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: {
        support: {
          model: textModel("default"),
          timeoutMs: 30_000,
          prepareStep: async (_, { abortSignal }) => {
            controller.abort();
            expect(abortSignal.aborted).toBe(true);
            return { model: selected };
          },
        },
      },
      plugins: [{ id: "billing", hooks: { release } }],
    });
    await expect(
      agents.api.generate({ ...job, abortSignal: controller.signal }),
    ).rejects.toMatchObject({ code: "TURN_ABORTED" });
    expect(selected.doGenerateCalls).toHaveLength(0);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed agent checks and plugin factories at startup", () => {
    const model = textModel("unused");
    const resolveSubject = () => subject;
    expect(() =>
      dimahAgent({
        resolveSubject,
        // @ts-expect-error A string flag must not accidentally expose the agent.
        agents: { support: { model, chat: "false" } },
      }),
    ).toThrow(/chat/);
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
    { setupTimeoutMs: 0 },
    { setupTimeoutMs: 2 ** 31 },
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
});
