import { dimahAgent } from "@dimah-agent/server";
import { expect, expectTypeOf, it, vi } from "vitest";
import { createMemoryLedger } from "../testing";
import { usage } from "./usage";
import { model, request } from "../test/chat";
import {
  USAGE_ERROR_STATUS,
  usageError,
  type UsageErrorCode,
} from "../store/credits";

const statuses = {
  QUOTA_EXCEEDED: 402,
  TOO_MANY_OPEN_HOLDS: 429,
  TURN_IN_PROGRESS: 409,
  TURN_SETTLED: 409,
  STORE_UNAVAILABLE: 503,
  QUOTE_INVALID: 500,
  FORBIDDEN: 403,
} satisfies Record<UsageErrorCode, number>;
it.each(Object.keys(statuses) as UsageErrorCode[])(
  "keeps the %s status and retry hint",
  (code) => {
    const status = statuses[code];
    expect(USAGE_ERROR_STATUS[code]).toBe(status);
    expect(usageError(code)).toMatchObject({
      code,
      status,
      retryable: status === 503 || status === 429,
    });
  },
);

it("resolves server context for chat, accepts trusted job context and isolates concurrent turns", async () => {
  const subject = { id: "user", org: "team" };
  const seen: string[] = [];
  const provider = model();
  const resolve = vi.fn();
  const agents = dimahAgent({
    resolveSubject: () => subject,
    resolveContext: async ({ subject, agent, request }) => {
      expectTypeOf(subject.org).toBeString();
      resolve(agent, subject.org);
      if (request.headers.has("offline"))
        throw new Error("private lookup failed");
      return { projectId: "http" };
    },
    agents: {
      support: {
        model: provider,
        authorize: ({ context }) => {
          seen.push("authorize/" + context.projectId);
          return true;
        },
        connect: ({ context }) => {
          seen.push("connect/" + context.projectId);
          return { tools: {} };
        },
        policy: ({ context }) => {
          seen.push("policy/" + context.projectId);
          return { tools: [] };
        },
        prepareMessages: ({ context, messages }) => {
          seen.push("prepare/" + context.projectId);
          return messages;
        },
      },
    },
    plugins: (_config) => [
      usage({
        ledger: createMemoryLedger(),
        quote: ({ context, source, subject }) => {
          expectTypeOf(context.projectId).toBeString();
          seen.push("quote/" + context.projectId);
          return {
            hold: 10,
            budgets: [{ id: subject.org + "-" + source, limit: 100 }],
          };
        },
        toCredits: ({ context }) => {
          seen.push("settle/" + context.projectId);
          return 3;
        },
        canReadBudget: () => false,
      }),
    ],
  });
  const body = (await request("one").json()) as Record<string, unknown>;
  const chat = new Request(request("one"), {
    body: JSON.stringify({
      ...body,
      context: { projectId: "untrusted" },
    }),
  });
  const job = {
    subject,
    agent: "support" as const,
    prompt: "hello",
    idempotencyKey: "one",
  };
  const [response] = await Promise.all([
    agents.handler(chat),
    agents.api.generate({ ...job, context: { projectId: "job" } }),
  ]);
  await response.text();
  expect(response.status).toBe(200);
  expect(resolve).toHaveBeenCalledExactlyOnceWith("support", "team");
  for (const id of ["http", "job"]) {
    expect(seen.filter((item) => item.endsWith("/" + id))).toEqual([
      "authorize/" + id,
      ...(id === "http" ? ["prepare/http"] : []),
      "quote/" + id,
      "connect/" + id,
      "policy/" + id,
      "settle/" + id,
    ]);
  }
  expect(seen).not.toContain("authorize/untrusted");
  for (const hold of (await agents.usage.listHolds()).holds) {
    expect(hold).not.toHaveProperty("context");
    expect(hold.metadata).toBeNull();
  }
  const offline = request("two");
  offline.headers.set("offline", "1");
  const failed = await agents.handler(offline);
  expect(await failed.json()).toMatchObject({ code: "CONFIGURATION_ERROR" });
  // @ts-expect-error Jobs must supply the context from resolveContext.
  await expect(agents.api.generate(job)).rejects.toMatchObject({
    code: "INVALID_BODY",
  });
  expect(provider.doGenerateCalls).toHaveLength(1);
  expect(provider.doStreamCalls).toHaveLength(1);
});
