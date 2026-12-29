import { dimahAgent } from "@dimah-agent/server";
import { afterEach, describe, expect, it } from "vitest";
import { USAGE_SCHEMA_VERSION } from "../fuma-db";
import { createFumaLedger } from "../store/fuma-ledger";
import { model, request, unreportedModel } from "../test/chat";
import { testDatabases } from "../test/databases";
import { usage } from "./usage";

describe.each(testDatabases)("usage plugin on $name", (databaseFactory) => {
  let close: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it("settles an unreported success at the hold and preserves null counts", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: unreportedModel() } },
      plugins: [
        usage({
          client: database.client,
          quote: () => ({ hold: 60, budgets: [{ id: "team", limit: 100 }] }),
          toCredits: () => 0,
          canReadBudget: () => false,
        }),
      ],
    });
    const result = await agents.api.generate({
      agent: "support",
      subject: { id: "arya" },
      prompt: "hello",
      idempotencyKey: "unknown",
    });
    expect(await agents.usage.getHold({ id: result.attemptId })).toMatchObject({
      status: "settled",
      closeReason: "usage",
      settledCredits: 60,
      inputTokens: null,
      outputTokens: null,
    });
    expect(await agents.usage.summary({ budgetId: "team" })).toMatchObject({
      unreported: 1,
      reservedCredits: 0,
      settledCredits: 60,
    });
  });

  it("settles a finished stream through the FumaDB client", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: model() } },
      plugins: [
        usage({
          client: database.client,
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

    const response = await agents.handler(request("user-fuma-1"));
    expect(response.status).toBe(200);
    await response.text();
    await expect(
      agents.usage.budget({ id: "arya:month" }),
    ).resolves.toMatchObject({
      used: 8,
      remaining: 92,
    });
  });

  it("lets only one of two overlapping turns take the last credit", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const gate = Promise.withResolvers<void>();
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: model(gate.promise) } },
      plugins: [
        usage({
          client: database.client,
          quote: () => ({
            hold: 80,
            budgets: [{ id: "arya:month", limit: 100 }],
          }),
          toCredits: () => 8,
          canReadBudget: () => true,
        }),
      ],
    });

    const [first, second] = await Promise.all([
      agents.handler(request("race-a")),
      agents.handler(request("race-b")),
    ]);
    gate.resolve();
    const statuses = [first.status, second.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 402]);
    const denied = first.status === 402 ? first : second;
    await expect(denied.json()).resolves.toMatchObject({
      code: "QUOTA_EXCEEDED",
    });
    await (first.status === 200 ? first : second).text();
  });

  it("refuses a replay of a settled submit and allows regenerate", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: model() } },
      plugins: [
        usage({
          client: database.client,
          quote: () => ({
            hold: 20,
            budgets: [{ id: "arya:month", limit: 100 }],
          }),
          toCredits: () => 8,
          canReadBudget: () => true,
        }),
      ],
    });

    const first = await agents.handler(request("same-user"));
    expect(first.status).toBe(200);
    await first.text();

    const replay = await agents.handler(request("same-user"));
    expect(replay.status).toBe(409);
    await expect(replay.json()).resolves.toMatchObject({
      code: "TURN_SETTLED",
    });

    const regenerated = await agents.handler(
      request("same-user", "regenerate-message"),
    );
    expect(regenerated.status).toBe(200);
    await regenerated.text();
    await expect(
      agents.usage.budget({ id: "arya:month" }),
    ).resolves.toMatchObject({ used: 16 });
  });

  it("refuses a second submit while the first hold is still open", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const gate = Promise.withResolvers<void>();
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: model(gate.promise) } },
      plugins: [
        usage({
          client: database.client,
          quote: () => ({
            hold: 20,
            budgets: [{ id: "arya:month", limit: 100 }],
          }),
          toCredits: () => 8,
          canReadBudget: () => true,
        }),
      ],
    });

    const first = await agents.handler(request("open-turn"));
    const second = await agents.handler(request("open-turn"));
    gate.resolve();
    expect(second.status).toBe(409);
    await expect(second.json()).resolves.toMatchObject({
      code: "TURN_IN_PROGRESS",
    });
    expect(first.status).toBe(200);
    await first.text();
  });

  it("releases a pending hold when connect fails", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: {
        support: {
          model: model(),
          connect: () => {
            throw new Error("MCP is down.");
          },
        },
      },
      plugins: [
        usage({
          client: database.client,
          quote: () => ({
            hold: 80,
            budgets: [{ id: "arya:month", limit: 100 }],
          }),
          toCredits: () => 8,
          canReadBudget: () => true,
        }),
      ],
    });

    const response = await agents.handler(request("connect-fail"));
    expect(response.status).toBe(500);
    await expect(
      agents.usage.budget({ id: "arya:month" }),
    ).resolves.toMatchObject({ used: 0 });
  });

  it("denies the turn when the usage schema is missing", async () => {
    const database = await databaseFactory.createUnmigrated();
    close = database.close;
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: model() } },
      plugins: [
        usage({
          client: database.client,
          quote: () => ({
            hold: 20,
            budgets: [{ id: "arya:month", limit: 100 }],
          }),
          toCredits: () => 8,
          canReadBudget: () => true,
        }),
      ],
    });

    const response = await agents.handler(request("no-schema"));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: "STORE_UNAVAILABLE",
    });
  });

  it("releases an expired pending hold and keeps an expired liable hold", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const ledger = createFumaLedger(database.client);
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: model() } },
      plugins: [
        usage({
          client: database.client,
          quote: () => ({
            hold: 20,
            budgets: [{ id: "arya:month", limit: 100 }],
          }),
          toCredits: () => 8,
          canReadBudget: () => true,
          pendingTtlMs: 1,
          liableTtlMs: 1,
        }),
      ],
    });

    await ledger.admit({
      subjectId: "arya",
      agent: "support",
      userMessageId: "pending-expired",
      holdId: "pending-expired",
      trigger: "submit-message",
      quote: { hold: 20, budgets: [{ id: "arya:month", limit: 100 }] },
      now: new Date(Date.now() - 1_000),
      pendingTtlMs: 1,
    });
    await ledger.admit({
      subjectId: "arya",
      agent: "support",
      userMessageId: "liable-expired",
      holdId: "liable-expired",
      trigger: "submit-message",
      quote: { hold: 20, budgets: [{ id: "arya:month", limit: 100 }] },
      now: new Date(),
      pendingTtlMs: 60_000,
    });
    await ledger.markLiable(
      {
        subjectId: "arya",
        agent: "support",
        userMessageId: "liable-expired",
        holdId: "liable-expired",
      },
      1,
    );

    const now = new Date(Date.now() + 1_000);
    await expect(agents.usage.releaseExpired({ now })).resolves.toEqual({
      released: 1,
      kept: 1,
    });
    const holds = await database.client
      .orm(USAGE_SCHEMA_VERSION)
      .findMany("usageHold", {
        orderBy: ["id", "asc"],
      });
    expect(holds).toMatchObject([
      {
        status: "settled",
        active: null,
        closeReason: "expired",
        closedAt: now,
        settledCredits: 20n,
        inputTokens: null,
        outputTokens: null,
      },
      {
        status: "released",
        active: null,
        closeReason: "expired",
        closedAt: now,
        settledCredits: null,
        liableAt: null,
      },
    ]);
    await expect(
      agents.usage.budget({ id: "arya:month" }),
    ).resolves.toMatchObject({ used: 20 });
  });

  it("settles api.generate and refuses a replay of the same key", async () => {
    const database = await databaseFactory.create();
    close = database.close;
    const provider = model();
    const agents = dimahAgent({
      resolveSubject: () => ({ id: "arya" }),
      agents: { support: { model: provider } },
      plugins: [
        usage({
          client: database.client,
          quote: () => ({
            hold: 80,
            pricingVersion: "rates-a",
            metadata: { job: "sync" },
            budgets: [{ id: "arya:month", limit: 100 }],
          }),
          toCredits: ({ usage: tokens, pricingVersion, modelId }) => {
            expect(pricingVersion).toBe("rates-a");
            expect(modelId).toBe(provider.modelId);
            return (tokens.inputTokens ?? 0) + (tokens.outputTokens ?? 0) * 4;
          },
          canReadBudget: () => true,
        }),
      ],
    });

    const result = await agents.api.generate({
      agent: "support",
      subject: { id: "arya" },
      prompt: "hello",
      idempotencyKey: "job-fuma-1",
    });
    expect(result.text).toBe("ok");
    expect(await agents.usage.getHold({ id: result.attemptId })).toMatchObject({
      provider: provider.provider,
      modelId: provider.modelId,
      metadata: { job: "sync" },
      pricingVersion: "rates-a",
      inputTokens: 4,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
    });
    expect(
      await agents.usage.summary({ budgetId: "arya:month" }),
    ).toMatchObject({ settledCredits: 8 });
    expect((await agents.usage.listHolds()).holds).toHaveLength(1);
    await expect(
      agents.usage.budget({ id: "arya:month" }),
    ).resolves.toMatchObject({ used: 8 });
    await expect(
      agents.api.generate({
        agent: "support",
        subject: { id: "arya" },
        prompt: "hello",
        idempotencyKey: "job-fuma-1",
      }),
    ).rejects.toMatchObject({ code: "TURN_SETTLED" });
  });
});
