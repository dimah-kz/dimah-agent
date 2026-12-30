import { jsonSchema } from "ai";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import { createAgentEndpoint } from "./http/create-endpoint";
import { dimahAgent } from "./dimah-agent";
import { AgentError } from "./error";
import type { AgentPlugin } from "./plugin/types";
import { textModel } from "./test/models";
import { chatRequest } from "./test/chat";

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
