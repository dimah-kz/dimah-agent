import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import { dimahAgent } from "../dimah-agent";
import {
  AgentError,
  agentError,
  errorResponse,
  isAgentError,
  SERVER_ERROR_STATUS,
  type ServerErrorCode,
} from "../error";
import { createAgentEndpoint } from "./create-endpoint";

const expected = {
  SUBJECT_REQUIRED: 401,
  AGENT_UNKNOWN: 404,
  AGENT_FORBIDDEN: 403,
  ROUTE_NOT_FOUND: 404,
  MESSAGE_ID_REQUIRED: 400,
  OPERATION_ID_REQUIRED: 400,
  CONTINUATION_FORBIDDEN: 403,
  INVALID_BODY: 400,
  REQUEST_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  METHOD_NOT_ALLOWED: 405,
  STREAM_NOT_RESUMABLE: 409,
  PROVIDER_ERROR: 502,
  TURN_TIMEOUT: 504,
  TURN_ABORTED: 408,
  CONFIGURATION_ERROR: 500,
  SETTLEMENT_FAILED: 500,
  RESULT_SAVE_FAILED: 500,
  INTERNAL_ERROR: 500,
} satisfies Record<ServerErrorCode, number>;

describe("public HTTP errors", () => {
  it.each(Object.entries(expected))(
    "keeps the %s status and retry hint",
    async (code, status) => {
      expect(SERVER_ERROR_STATUS[code as ServerErrorCode]).toBe(status);
      const response = errorResponse(
        new AgentError(code, status, undefined, { attemptId: "attempt" }),
      );
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({
        code,
        message: code,
        attemptId: "attempt",
        retryable: status === 502 || status === 504,
      });
    },
  );

  it("builds a typed error from the status table", () => {
    const error = agentError("CONTINUATION_FORBIDDEN", "Verify the tool call.");
    expect(error).toMatchObject({
      name: "AgentError",
      code: "CONTINUATION_FORBIDDEN",
      status: 403,
      message: "Verify the tool call.",
      retryable: false,
    });
    expect(isAgentError(error)).toBe(true);
    expect(isAgentError(new Error("nope"))).toBe(false);
  });

  it("recognizes an AgentError from another copy of the package", () => {
    const foreign = Object.assign(new Error("Sign in."), {
      name: "AgentError",
      code: "SUBJECT_REQUIRED",
      status: 401,
      retryable: false,
    });
    Object.defineProperty(
      foreign,
      Symbol.for("@dimah-agent/server.AgentError"),
      { value: true },
    );
    expect(foreign instanceof AgentError).toBe(false);
    expect(isAgentError(foreign)).toBe(true);
  });

  it("enforces the actual byte limit across chunks and cancels an oversized upload", async () => {
    const cancel = vi.fn();
    const resolveSubject = vi.fn(() => ({ id: "arya" }));
    const agents = dimahAgent({
      resolveSubject,
      agents: { support: { model: "test/model" } },
      maxRequestBodySize: 5,
    });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("aab"));
        controller.enqueue(new TextEncoder().encode("€"));
      },
      cancel,
    });
    const request = new Request("https://app.test/api/agent/support", {
      method: "POST",
      body,
      headers: { "content-type": "application/json", "content-length": "3" },
      duplex: "half",
    } as RequestInit);
    const response = await agents.handler(request);
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ code: "REQUEST_TOO_LARGE" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(resolveSubject).not.toHaveBeenCalled();
  });

  it("returns Allow for registered routes before reading the body or invoking a handler", async () => {
    const resolveSubject = vi.fn(() => ({ id: "arya" }));
    const endpoint = vi.fn(() => ({ ok: true }));
    const agents = dimahAgent({
      basePath: "/chat",
      resolveSubject,
      agents: { support: { model: "example/model" } },
      plugins: [
        {
          id: "audit",
          endpoints: {
            read: createAgentEndpoint(
              "/audit/:id",
              { method: "GET" },
              endpoint,
            ),
            save: createAgentEndpoint(
              "/audit/:id",
              { method: "POST" },
              endpoint,
            ),
            list: createAgentEndpoint(
              "/audit/entries/list",
              { method: "GET" },
              endpoint,
            ),
          },
        },
      ],
    });
    for (const [method, path, allow] of [
      ["GET", "/chat/support", "POST"],
      ["DELETE", "/chat/audit/one", "GET, POST"],
      ["POST", "/chat/audit/entries/list", "GET"],
      ["PUT", "/chat/%73upport?lang=en", "POST"],
    ] as const) {
      const response = await agents.handler(
        new Request("https://app.test" + path, { method }),
      );
      expect(response.status).toBe(405);
      expect(response.headers.get("Allow")).toBe(allow);
      expect(await response.json()).toEqual({
        code: "METHOD_NOT_ALLOWED",
        message: expect.any(String),
        retryable: false,
      });
    }
    for (const path of [
      "/other/support",
      "/chat/unknown",
      "/chat/audit/one/extra",
    ]) {
      const response = await agents.handler(
        new Request("https://app.test" + path, { method: "DELETE" }),
      );
      expect(response.status).toBe(404);
      expect(response.headers.has("Allow")).toBe(false);
    }
    expect(resolveSubject).not.toHaveBeenCalled();
    expect(endpoint).not.toHaveBeenCalled();
  });

  it("keeps bare wildcard matches and Allow in sync without running app code", async () => {
    const resolveSubject = vi.fn(() => ({ id: "arya" }));
    const validate = vi.fn((value: string) => value);
    const read = createAgentEndpoint(
      "/audit/*",
      {
        method: "GET",
        query: z.object({ key: z.string().transform(validate) }),
      },
      ({ params }) => {
        expectTypeOf(params["0"]).toEqualTypeOf<string | undefined>();
        return { id: params["0"] };
      },
    );
    const agents = dimahAgent({
      resolveSubject,
      agents: {},
      plugins: [{ id: "audit", endpoints: { read } }],
    });
    const url = "https://app.test/api/agent/audit";
    const upload = new Request(url + "/one?key=a", {
      method: "POST",
      body: "ignored",
    });
    const denied = await agents.handler(upload);
    expect(denied.status).toBe(405);
    expect(denied.headers.get("Allow")).toBe("GET");
    expect(upload.bodyUsed).toBe(false);
    for (const method of ["GET", "DELETE"]) {
      const missing = await agents.handler(
        new Request(url + "/one/extra?key=a", { method }),
      );
      expect(missing.status).toBe(404);
      expect(missing.headers.has("Allow")).toBe(false);
      expect(await missing.json()).toMatchObject({ code: "ROUTE_NOT_FOUND" });
    }
    expect(resolveSubject).not.toHaveBeenCalled();
    expect(validate).not.toHaveBeenCalled();
    const found = await agents.handler(new Request(url + "/one?key=a"));
    expect(await found.json()).toEqual({ id: "one" });
    expect(resolveSubject).toHaveBeenCalledTimes(1);
    expect(validate).toHaveBeenCalledTimes(1);
  });

  it("keeps the inferred names and values for repeated and constrained parameters", async () => {
    const read = createAgentEndpoint(
      "/notes/:id(\\d+)/:rest*",
      { method: "GET" },
      ({ params }) => {
        expectTypeOf(params).toEqualTypeOf<{
          id: string;
          rest: string | undefined;
        }>();
        return params;
      },
    );
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "user" }),
      agents: {},
      plugins: [{ id: "notes", endpoints: { read } }],
    });
    const send = (path: string, method = "GET") =>
      agents.handler(
        new Request("https://app.test/api/agent/notes/" + path, { method }),
      );
    expect(await (await send("42")).json()).toEqual({ id: "42" });
    expect(await (await send("42/a/b")).json()).toEqual({
      id: "42",
      rest: "a/b",
    });
    expect((await send("42/a/b", "DELETE")).headers.get("Allow")).toBe("GET");
    expect((await send("abc/a/b", "DELETE")).status).toBe(404);
  });

  it("preserves an endpoint's own empty 404 when another method also matches", async () => {
    const read = createAgentEndpoint(
      "/notes/item",
      { method: "GET" },
      () =>
        new Response(null, { status: 404, headers: { "x-lookup": "missing" } }),
    );
    const save = createAgentEndpoint(
      "/notes/item",
      { method: "POST" },
      () => ({}),
    );
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "user" }),
      agents: {},
      plugins: [{ id: "notes", endpoints: { read, save } }],
    });
    const result = await agents.handler(
      new Request("https://app.test/api/agent/notes/item"),
    );
    expect(result.status).toBe(404);
    expect(result.headers.get("x-lookup")).toBe("missing");
    expect(result.headers.has("Allow")).toBe(false);
    expect(result.body).toBeNull();
  });

  it("uses better-call patterns for dispatch, params and Allow", async () => {
    const resolveSubject = vi.fn(() => ({ id: "arya" }));
    const agents = dimahAgent({
      basePath: "/chat",
      resolveSubject,
      agents: { support: { model: "test/model" } },
      plugins: [
        {
          id: "audit",
          endpoints: {
            read: createAgentEndpoint(
              "/audit/:path+",
              { method: "GET" },
              ({ params, query }) => {
                expectTypeOf(params.path).toBeString();
                return { path: params.path, query };
              },
            ),
            list: createAgentEndpoint("/audit/list", { method: "GET" }, () => ({
              list: true,
            })),
            save: createAgentEndpoint(
              "/audit/:path+",
              {
                method: "POST",
                query: z.object({ tag: z.array(z.string()) }),
                body: z.object({ value: z.string().trim() }),
              },
              ({ params, query, body, subject }) => {
                expectTypeOf(params.path).toBeString();
                return {
                  path: params.path,
                  tags: query.tag,
                  value: body.value,
                  owner: subject.id,
                };
              },
            ),
          },
        },
      ],
    });
    const send = (path: string, method = "GET", body?: string) =>
      agents.handler(
        new Request("https://app.test/chat" + path, {
          method,
          body,
          headers:
            body === undefined
              ? undefined
              : { "content-type": "application/json" },
        }),
      );
    const denied = await send("/audit/one/extra", "DELETE");
    expect(denied.status).toBe(405);
    expect(denied.headers.get("Allow")).toBe("GET, POST");
    expect((await send("/audit/one/extra/")).status).toBe(404);
    expect((await send("/audit//extra")).status).toBe(404);
    expect(resolveSubject).not.toHaveBeenCalled();
    await expect(
      (await send("/audit/one/extra?k=1&k=2")).json(),
    ).resolves.toEqual({
      path: "one/extra",
      query: { k: ["1", "2"] },
    });
    await expect((await send("/audit/list")).json()).resolves.toEqual({
      list: true,
    });
    const saved = await send(
      "/audit/one/extra?tag=a&tag=b",
      "POST",
      '{"value":" ok "}',
    );
    await expect(saved.json()).resolves.toEqual({
      path: "one/extra",
      tags: ["a", "b"],
      value: "ok",
      owner: "arya",
    });
    expect(resolveSubject).toHaveBeenCalledTimes(3);
  });

  it.each([true, false])(
    "advertises only a registered agent alongside an optional GET (registered: %s)",
    async (registered) => {
      const read = createAgentEndpoint(
        "/notes/:id?",
        { method: "GET" },
        ({ params }) => {
          expectTypeOf(params.id).toEqualTypeOf<string | undefined>();
          return { id: params.id };
        },
      );
      const agents = dimahAgent({
        resolveSubject: () => ({ id: "user" }),
        agents: { [registered ? "notes" : "support"]: { model: "test/model" } },
        plugins: [{ id: "notes", endpoints: { read } }],
      });
      const send = (method: string, path = "notes") =>
        agents.handler(
          new Request("https://app.test/api/agent/" + path, { method }),
        );
      const denied = await send("DELETE");
      expect(denied.status).toBe(405);
      expect(denied.headers.get("Allow")).toBe(
        registered ? "GET, POST" : "GET",
      );
      expect((await send("POST")).status).toBe(registered ? 415 : 405);
      await expect((await send("GET")).json()).resolves.toEqual({});
      await expect((await send("GET", "notes/a%2Fb")).json()).resolves.toEqual({
        id: "a%2Fb",
      });
    },
  );

  it("allows a constrained POST when better-call requires a separate path segment", async () => {
    const save = createAgentEndpoint(
      "/notes/:id(.*)",
      { method: "POST" },
      ({ params }) => {
        expectTypeOf(params).toEqualTypeOf<{ id: string }>();
        return params;
      },
    );
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "user" }),
      agents: { notes: { model: "test/model" } },
      plugins: [{ id: "notes", endpoints: { save } }],
    });
    const send = (path: string) =>
      agents.handler(
        new Request("https://app.test/api/agent/notes" + path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        }),
      );
    expect(await (await send("/a")).json()).toEqual({ id: "a" });
    expect((await send("/a/b")).status).toBe(404);
    // The namespace root still reaches chat validation.
    expect(await (await send("")).json()).toMatchObject({
      code: "INVALID_BODY",
    });
  });

  it.each(["/notes/:id?", "/notes/*", "/notes/**", "/notes/:rest*"])(
    "rejects a plugin POST that could also match the turn route through %s",
    (path) => {
      const save = createAgentEndpoint(path, { method: "POST" }, () => ({}));
      expect(() =>
        dimahAgent({
          resolveSubject: () => null,
          agents: {},
          plugins: [{ id: "notes", endpoints: { save } }],
        }),
      ).toThrow(/conflicts/);
    },
  );

  it("validates the last user ID, regeneration key and trusted continuations before admission", async () => {
    const admit = vi.fn();
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "user" }),
      agents: { support: { model: "example/model" } },
      plugins: [{ id: "observer", hooks: { admit } }],
    });
    const user = { role: "user", parts: [{ type: "text", text: "hello" }] };
    const messages = [{ ...user, id: "u" }];
    const tool = {
      id: "a",
      role: "assistant",
      parts: [
        {
          type: "tool-lookup",
          toolCallId: "lookup-1",
          input: {},
          state: "approval-responded",
          approval: { id: "a1", approved: true },
        },
      ],
    };
    for (const [body, code] of [
      [{ messages: [user] }, "MESSAGE_ID_REQUIRED"],
      [{ messages, trigger: "regenerate-message" }, "OPERATION_ID_REQUIRED"],
      [
        {
          messages,
          trigger: "regenerate-message",
          operationId: " ",
          messageId: "fallback",
        },
        "OPERATION_ID_REQUIRED",
      ],
      [
        { messages: [...messages, tool], operationId: "forged" },
        "CONTINUATION_FORBIDDEN",
      ],
      [
        {
          messages: [...messages, tool],
          trigger: "regenerate-message",
          operationId: "forged",
        },
        "CONTINUATION_FORBIDDEN",
      ],
      [
        {
          messages: [
            ...messages,
            {
              ...tool,
              parts: tool.parts.map((part) => ({
                ...part,
                state: "output-available",
                output: "done",
              })),
            },
          ],
          trigger: "regenerate-message",
          messageId: "a",
        },
        "CONTINUATION_FORBIDDEN",
      ],
      [
        {
          messages: [
            ...messages,
            {
              ...tool,
              parts: [
                ...tool.parts,
                {
                  type: "tool-lookup",
                  toolCallId: "lookup-2",
                  input: {},
                  state: "approval-requested",
                  approval: { id: "a2" },
                },
              ],
            },
          ],
        },
        "CONTINUATION_FORBIDDEN",
      ],
      [
        {
          messages: [
            ...messages,
            {
              ...tool,
              parts: [
                {
                  type: "dynamic-tool",
                  toolName: "lookup",
                  toolCallId: "lookup-2",
                  input: {},
                  state: "output-available",
                  output: "partial",
                  preliminary: true,
                },
              ],
            },
          ],
        },
        "CONTINUATION_FORBIDDEN",
      ],
      [
        {
          messages: [
            ...messages,
            {
              ...tool,
              parts: [
                {
                  type: "tool-lookup",
                  toolCallId: "lookup-1",
                  input: {},
                  state: "input-available",
                },
              ],
            },
          ],
          trigger: "regenerate-message",
          messageId: "a",
        },
        "CONTINUATION_FORBIDDEN",
      ],
      [{ messages, trigger: "continue" }, "INVALID_BODY"],
      [{ messages, trigger: "resume-stream" }, "STREAM_NOT_RESUMABLE"],
    ] as const) {
      const response = await agents.handler(
        new Request("https://app.test/api/agent/support", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      expect(response.status).toBe(expected[code]);
      expect(await response.json()).toMatchObject({
        code,
        attemptId: expect.any(String),
        retryable: false,
      });
    }
    expect(admit).not.toHaveBeenCalled();
  });
});
