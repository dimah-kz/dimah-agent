import { AgentError, dimahAgent } from "@dimah-agent/server";
import { describe, expect, it, vi } from "vitest";
import { createMemoryLedger } from "../testing";
import { memoryStore } from "../store/ledger";
import { model, request } from "../test/chat";
import { usage } from "./usage";

describe("usage plugin", () => {
  it.each([0, -1, 1.5, NaN, Infinity, 2_147_483_648, null, "2"])(
    "rejects an invalid maxOpenHolds before reserving credits (%#)",
    async (maxOpenHolds) => {
      const provider = model();
      const agents = dimahAgent({
        resolveSubject: () => ({ id: "arya" }),
        agents: { support: { model: provider } },
        plugins: [
          usage({
            ledger: createMemoryLedger(),
            quote: () => ({
              hold: 1,
              // @ts-expect-error Untyped callers can supply null or a string.
              budgets: [{ id: "team", limit: 100, maxOpenHolds }],
            }),
            toCredits: () => 1,
            canReadBudget: () => false,
          }),
        ],
      });
      const response = await agents.handler(request("m"));
      expect(await response.json()).toMatchObject({
        code: "QUOTE_INVALID",
        retryable: false,
      });
      expect((await agents.usage.listHolds()).holds).toEqual([]);
      expect(provider.doStreamCalls).toHaveLength(0);
    },
  );

  it("shares capacity between chat and jobs before connecting tools", async () => {
    const ledger = createMemoryLedger();
    const gate = Promise.withResolvers<void>();
    const provider = model(gate.promise);
    const connect = vi.fn(() => ({ tools: {} }));
    function server() {
      return dimahAgent({
        resolveSubject: () => ({ id: "arya" }),
        agents: {
          support: { model: provider, connect },
          summary: { model: provider, connect },
        },
        plugins: [
          usage({
            ledger,
            quote: () => ({
              hold: 10,
              budgets: [{ id: "team", limit: 100, maxOpenHolds: 1 }],
            }),
            toCredits: () => 3,
            canReadBudget: () => true,
          }),
        ],
      });
    }
    const chat = server();
    const worker = server();
    const job = {
      agent: "summary" as const,
      subject: { id: "dara" },
      prompt: "hello",
      idempotencyKey: "job",
    };
    const first = await chat.handler(request("first"));
    try {
      expect(first.status).toBe(200);
      expect(worker.$ERROR_CODES.TOO_MANY_OPEN_HOLDS).toBe(429);
      const denied = await worker.handler(request("second"));
      expect(denied.status).toBe(429);
      const error = {
        code: "TOO_MANY_OPEN_HOLDS",
        retryable: true,
        attemptId: expect.any(String),
      };
      expect(await denied.json()).toMatchObject(error);
      await expect(worker.api.generate(job)).rejects.toMatchObject({
        ...error,
        status: 429,
      });
      expect(connect).toHaveBeenCalledTimes(1);
      expect(provider.doGenerateCalls).toHaveLength(0);
      const balance = await worker.handler(
        new Request("https://app.test/api/agent/usage/budget?id=team"),
      );
      expect(await balance.json()).toMatchObject({
        used: 10,
        openHolds: 1,
        maxOpenHolds: 1,
      });
    } finally {
      gate.resolve();
      await first.text();
    }
    await expect(worker.api.generate(job)).resolves.toMatchObject({
      text: "ok",
    });
    expect(await chat.usage.budget({ id: "team" })).toMatchObject({
      used: 6,
      openHolds: 0,
    });
    expect((await chat.usage.listHolds()).holds).toHaveLength(2);
  });

  it.each([
    { pricingVersion: " " },
    { metadata: { job: "a".repeat(256) } },
    {
      metadata: Object.fromEntries(
        Array.from({ length: 17 }, (_, index) => [String(index), "x"]),
      ),
    },
    {
      metadata: Object.fromEntries(
        Array.from({ length: 5 }, (_, index) => [
          String(index),
          "آ".repeat(255),
        ]),
      ),
    },
  ])("rejects invalid quote metadata before reservation %#", async (fields) => {
    const provider = model();
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: provider } },
      plugins: [
        usage({
          ledger: createMemoryLedger(),
          quote: () => ({
            hold: 4,
            budgets: [{ id: "a", limit: 100 }],
            ...fields,
          }),
          toCredits: () => 1,
          canReadBudget: () => false,
        }),
      ],
    });
    expect(await (await agents.handler(request("m"))).json()).toMatchObject({
      code: "QUOTE_INVALID",
      retryable: false,
    });
    expect(await agents.usage.listHolds()).toEqual({
      holds: [],
      nextCursor: null,
    });
    expect(provider.doStreamCalls).toHaveLength(0);
  });

  it("isolates overlapping quotes and limits inspection to server calls", async () => {
    const waiting = Promise.withResolvers<void>();
    const metadata = { project: "first" };
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: model(waiting.promise) } },
      plugins: [
        usage({
          ledger: createMemoryLedger(),
          quote: ({ userMessageId }) => ({
            hold: 10,
            budgets: [{ id: "a", limit: 100 }],
            pricingVersion: userMessageId,
            metadata,
          }),
          toCredits: ({ pricingVersion }) => (pricingVersion === "old" ? 1 : 7),
          canReadBudget: () => true,
        }),
      ],
    });
    const first = await agents.handler(request("old"));
    const id = first.headers.get("x-dimah-attempt-id") ?? "";
    metadata.project = "later";
    const snapshot = await agents.usage.getHold({ id });
    expect(snapshot).toMatchObject({
      status: "liable",
      pricingVersion: "old",
      metadata: { project: "first" },
    });
    snapshot?.expiresAt.setTime(0);
    expect(await agents.usage.releaseExpired()).toEqual({
      released: 0,
      kept: 0,
    });
    const second = await agents.handler(request("new"));
    waiting.resolve();
    await Promise.all([first.text(), second.text()]);
    expect(await agents.usage.getHold({ id })).toMatchObject({
      settledCredits: 1,
    });
    expect(await agents.usage.summary({ budgetId: "a" })).toMatchObject({
      settledCredits: 8,
    });
    expect(agents.routes.map(({ path }) => path)).toEqual([
      "/api/agent/:agent",
      "/api/agent/usage/budget",
    ]);
  });

  it.each([" ", "a\0b", "\ud800", "x".repeat(256)])(
    "rejects invalid keys before pricing or starting a model (%#)",
    async (key) => {
      const provider = model();
      const quote = vi.fn(() => ({
        hold: 1,
        budgets: [{ id: "valid", limit: 10 }],
      }));
      const canReadBudget = vi.fn(() => true);
      const agents = dimahAgent({
        resolveSubject: () => ({ id: "arya" }),
        agents: { support: { model: provider } },
        plugins: [
          usage({
            ledger: createMemoryLedger(),
            quote,
            toCredits: () => 1,
            canReadBudget,
          }),
        ],
      });
      const response = await agents.handler(request(key));
      expect(response.status).toBe(400);
      await expect(
        agents.api.generate({
          agent: "support",
          subject: { id: "arya" },
          prompt: "hello",
          idempotencyKey: key,
        }),
      ).rejects.toMatchObject({ code: "MESSAGE_ID_REQUIRED" });
      expect(quote).not.toHaveBeenCalled();
      await expect(agents.usage.budget({ id: key })).rejects.toThrow(
        RangeError,
      );
      quote.mockReturnValue({ hold: 1, budgets: [{ id: key, limit: 10 }] });
      await expect(
        (await agents.handler(request("valid"))).json(),
      ).resolves.toMatchObject({ code: "QUOTE_INVALID" });
      expect(provider.doStreamCalls).toHaveLength(0);
      expect(provider.doGenerateCalls).toHaveLength(0);
    },
  );

  it("preserves valid Unicode keys and rejects an invalid cleanup date", async () => {
    const key = "آ".repeat(255);
    const ledger = createMemoryLedger();
    const canReadBudget = vi.fn(() => true);
    const agents = dimahAgent({
      resolveSubject: () => ({ id: key }),
      agents: { support: { model: model() } },
      plugins: [
        usage({
          ledger,
          quote: () => ({ hold: 2, budgets: [{ id: key, limit: 10 }] }),
          toCredits: () => 1,
          canReadBudget,
        }),
      ],
    });
    const response = await agents.handler(request(key));
    expect(response.status).toBe(200);
    await response.text();
    expect(await agents.usage.budget({ id: key })).toMatchObject({
      id: key,
      used: 1,
    });
    const invalid = await agents.handler(
      new Request("https://app.test/api/agent/usage/budget?id=abc%00def"),
    );
    expect(invalid.status).toBe(400);
    expect(canReadBudget).not.toHaveBeenCalled();
    await expect(
      agents.usage.releaseExpired({ now: new Date(Number.NaN) }),
    ).rejects.toThrow(RangeError);
  });

  it.each(["admit", "beforeProvider"] as const)(
    "refunds the hold if a later plugin rejects %s",
    async (hook) => {
      const provider = model();
      const agents = dimahAgent({
        resolveSubject: () => ({ id: "arya" }),
        agents: { support: { model: provider } },
        plugins: [
          usage({
            ledger: createMemoryLedger(),
            quote: () => ({ hold: 80, budgets: [{ id: "month", limit: 100 }] }),
            toCredits: () => 10,
            canReadBudget: () => true,
          }),
          {
            id: "gate",
            hooks: {
              [hook]() {
                throw new AgentError("DENIED", 403);
              },
            },
          },
        ],
      });
      expect((await agents.handler(request("same"))).status).toBe(403);
      expect(await agents.usage.budget({ id: "month" })).toMatchObject({
        used: 0,
      });
      expect(provider.doStreamCalls).toHaveLength(0);
    },
  );

  it("does not give an expired request the retry's hold", async () => {
    const provider = model();
    const first = Promise.withResolvers<void>();
    const retry = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const retried = Promise.withResolvers<void>();
    let attempts = 0;
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: {
        support: {
          model: provider,
          async connect() {
            if (++attempts === 1) {
              started.resolve();
              await first.promise;
            } else {
              retried.resolve();
              await retry.promise;
            }
            return { tools: {} };
          },
        },
      },
      plugins: [
        usage({
          ledger: createMemoryLedger(),
          quote: () => ({ hold: 80, budgets: [{ id: "month", limit: 100 }] }),
          toCredits: () => 10,
          canReadBudget: () => true,
        }),
      ],
    });
    const original = agents.handler(request("same"));
    await started.promise;
    await agents.usage.releaseExpired({
      now: new Date(Date.now() + 3_600_000),
    });
    const replacement = agents.handler(request("same"));
    await retried.promise;
    first.resolve();
    const denied = await original;
    retry.resolve();
    const accepted = await replacement;
    await accepted.text();
    expect(denied.status).toBe(503);
    expect(accepted.status).toBe(200);
    expect(provider.doStreamCalls).toHaveLength(1);
    expect(await agents.usage.budget({ id: "month" })).toMatchObject({
      used: 10,
    });
  });

  it("refuses the turn before the stream when the hold does not fit", async () => {
    const ledger = createMemoryLedger();
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: model() } },
      plugins: [
        usage({
          ledger,
          quote: () => ({
            hold: 80,
            budgets: [{ id: "arya:month", limit: 50 }],
          }),
          toCredits: () => 10,
          canReadBudget: () => true,
        }),
      ],
    });

    const response = await agents.handler(request("user-1"));
    expect(response.status).toBe(402);
    await expect(response.json()).resolves.toMatchObject({
      code: "QUOTA_EXCEEDED",
    });
    await expect(
      ledger[memoryStore].budget("arya:month"),
    ).resolves.toMatchObject({
      used: 0,
    });
  });

  it("settles a finished stream from provider usage", async () => {
    const ledger = createMemoryLedger();
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: model() } },
      plugins: [
        usage({
          ledger,
          quote: () => ({
            hold: 80,
            budgets: [{ id: "arya:month", limit: 100 }],
          }),
          toCredits: ({ usage: tokens }) =>
            (tokens.inputTokens ?? 0) + (tokens.outputTokens ?? 0) * 4,
          canReadBudget: ({ subject, id }) => id === `${subject.id}:month`,
        }),
      ],
    });

    const response = await agents.handler(request("user-2"));
    expect(response.status).toBe(200);
    await response.text();
    await expect(
      ledger[memoryStore].budget("arya:month"),
    ).resolves.toMatchObject({
      used: 8,
    });
  });

  it("serves a budget the subject may read", async () => {
    const ledger = createMemoryLedger();
    await ledger[memoryStore].admit({
      subjectId: "arya",
      agent: "support",
      userMessageId: "seed",
      operationId: "seed",
      holdId: "seed",
      trigger: "generate",
      quote: { hold: 20, budgets: [{ id: "arya:month", limit: 100 }] },
      now: new Date(),
      pendingTtlMs: 60_000,
    });
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: model() } },
      plugins: [
        usage({
          ledger,
          quote: () => ({
            hold: 20,
            budgets: [{ id: "arya:month", limit: 100 }],
          }),
          toCredits: () => 1,
          canReadBudget: ({ subject, id }) => id === `${subject.id}:month`,
        }),
      ],
    });

    const allowed = await agents.handler(
      new Request("https://app.test/api/agent/usage/budget?id=arya:month"),
    );
    expect(allowed.status).toBe(200);
    await expect(allowed.json()).resolves.toMatchObject({
      id: "arya:month",
      used: 20,
    });

    const denied = await agents.handler(
      new Request("https://app.test/api/agent/usage/budget?id=other:month"),
    );
    expect(denied.status).toBe(403);

    const invalid = await agents.handler(
      new Request("https://app.test/api/agent/usage/budget"),
    );
    expect(invalid.status).toBe(400);
    await expect(invalid.json()).resolves.toMatchObject({
      code: "INVALID_BODY",
    });
  });

  it("settles api.generate from provider usage", async () => {
    const ledger = createMemoryLedger();
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: model() } },
      plugins: [
        usage({
          ledger,
          quote: () => ({
            hold: 80,
            budgets: [{ id: "arya:month", limit: 100 }],
          }),
          toCredits: ({ usage: tokens }) =>
            (tokens.inputTokens ?? 0) + (tokens.outputTokens ?? 0) * 4,
          canReadBudget: () => true,
        }),
      ],
    });

    const result = await agents.api.generate({
      agent: "support",
      subject: { id: "arya" },
      prompt: "hello",
      idempotencyKey: "job-1",
    });
    expect(result.text).toBe("ok");
    await expect(
      ledger[memoryStore].budget("arya:month"),
    ).resolves.toMatchObject({
      used: 8,
    });
  });

  it("refuses a generate replay and a generate that does not fit", async () => {
    const ledger = createMemoryLedger();
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: model() } },
      plugins: [
        usage({
          ledger,
          quote: () => ({
            hold: 80,
            budgets: [{ id: "arya:month", limit: 80 }],
          }),
          toCredits: () => 8,
          canReadBudget: () => true,
        }),
      ],
    });

    await agents.api.generate({
      agent: "support",
      subject: { id: "arya" },
      prompt: "hello",
      idempotencyKey: "job-2",
    });
    await expect(
      agents.api.generate({
        agent: "support",
        subject: { id: "arya" },
        prompt: "hello",
        idempotencyKey: "job-2",
      }),
    ).rejects.toMatchObject({ code: "TURN_SETTLED" });
    await expect(
      agents.api.generate({
        agent: "support",
        subject: { id: "arya" },
        prompt: "hello",
        idempotencyKey: "job-3",
      }),
    ).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
  });
});
