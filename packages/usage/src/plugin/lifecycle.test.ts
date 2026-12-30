import { agentError, dimahAgent, type AgentPlugin } from "@dimah-agent/server";
import { expect, it, vi } from "vitest";
import { createMemoryLedger } from "../testing";
import { model, request } from "../test/chat";
import { usage } from "./usage";

const subject = { id: "arya" };
const job = {
  agent: "support" as const,
  subject,
  idempotencyKey: "job",
  prompt: "hello",
};
const budget = { id: "team" };
function credits() {
  return usage({
    ledger: createMemoryLedger(),
    quote: () => ({
      hold: 10,
      budgets: [{ ...budget, limit: 100, maxOpenHolds: 1 }],
    }),
    toCredits: () => 3,
    canReadBudget: () => false,
  });
}

it("rejects invalid expiry work limits before cleanup", async () => {
  const meter = credits();
  for (const limit of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(meter.api.releaseExpired({ limit })).rejects.toThrow(
      RangeError,
    );
  }
});

it.each([true, false])(
  "keeps reservations pending through the last check (usage first: %s)",
  async (first) => {
    for (const mode of ["chat", "job"]) {
      for (const deny of [true, false]) {
        const meter = credits();
        const provider = model();
        const check: AgentPlugin = {
          id: "check",
          hooks: {
            async beforeProvider() {
              await meter.api.releaseExpired({
                now: new Date(Date.now() + 7_200_000),
              });
              if (deny) throw agentError("AGENT_FORBIDDEN");
            },
          },
        };
        const agents = dimahAgent({
          resolveSubject: () => subject,
          agents: { support: { model: provider } },
          plugins: first ? [meter, check] : [check, meter],
        });
        const code = deny ? "AGENT_FORBIDDEN" : "STORE_UNAVAILABLE";
        const failure =
          mode === "chat"
            ? await (await agents.handler(request("m"))).json()
            : await agents.api.generate(job).catch((error: unknown) => error);
        expect(failure).toMatchObject({ code });
        expect(await meter.api.budget(budget)).toMatchObject({
          used: 0,
          openHolds: 0,
        });
        expect(provider.doStreamCalls).toHaveLength(0);
        expect(provider.doGenerateCalls).toHaveLength(0);
      }
    }
  },
);

it.each(["chat", "job"])(
  "releases a cancelled %s before slow discovery returns and closes the late connection once",
  async (mode) => {
    const meter = credits();
    const provider = model();
    const close = vi.fn();
    const policy = vi.fn(() => ({ tools: [] }));
    const controller = new AbortController();
    const started = Promise.withResolvers<AbortSignal>();
    const gate = Promise.withResolvers<void>();
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: {
        support: {
          model: provider,
          policy,
          async connect({ abortSignal }) {
            started.resolve(abortSignal);
            await gate.promise;
            return { tools: {}, close };
          },
        },
      },
      plugins: [meter],
    });
    const first =
      mode === "chat"
        ? agents
            .handler(
              new Request(request("first"), { signal: controller.signal }),
            )
            .then((r) => r.json())
        : agents.api
            .generate({ ...job, abortSignal: controller.signal })
            .catch((error: unknown) => error);
    const signal = await started.promise;
    controller.abort();
    try {
      expect(signal.aborted).toBe(true);
      expect(await first).toMatchObject({ code: "TURN_ABORTED" });
      expect(await meter.api.budget(budget)).toMatchObject({
        used: 0,
        openHolds: 0,
      });
      expect(policy).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
    }
    await vi.waitFor(() => expect(close).toHaveBeenCalledExactlyOnceWith());
    expect(provider.doGenerateCalls).toHaveLength(0);
    expect(provider.doStreamCalls).toHaveLength(0);
  },
);

it("times out policy, closes the connection and lets the same job retry", async () => {
  const provider = model();
  const meter = credits();
  const close = vi.fn();
  const policy = vi
    .fn<() => Promise<{ tools: string[] }>>()
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValue({ tools: [] });
  const agents = dimahAgent({
    resolveSubject: () => subject,
    agents: {
      support: {
        model: provider,
        setupTimeoutMs: 50,
        connect: () => ({ tools: {}, close }),
        policy,
      },
    },
    plugins: [meter],
  });
  await expect(agents.api.generate(job)).rejects.toMatchObject({
    code: "TURN_TIMEOUT",
  });
  expect(close).toHaveBeenCalledTimes(1);
  expect(await meter.api.budget(budget)).toMatchObject({
    used: 0,
    openHolds: 0,
  });
  await expect(agents.api.generate(job)).resolves.toMatchObject({ text: "ok" });
  expect(provider.doGenerateCalls).toHaveLength(1);
});

it("charges failed persistence once and preserves the original operation", async () => {
  const meter = credits();
  const provider = model();
  const onError = vi.fn();
  const agents = dimahAgent({
    resolveSubject: () => subject,
    agents: { support: { model: provider } },
    onError,
    plugins: [meter],
  });
  const save = vi.fn(() => {
    throw new Error("private write error");
  });
  await expect(
    agents.api.generate({ ...job, onResult: save }),
  ).rejects.toMatchObject({
    code: "RESULT_SAVE_FAILED",
    retryable: false,
    message: expect.not.stringContaining("private"),
  });
  expect(onError).toHaveBeenCalledWith(
    expect.objectContaining({ phase: "onResult" }),
  );
  expect(await meter.api.budget(budget)).toMatchObject({
    used: 3,
    openHolds: 0,
  });
  await expect(
    agents.api.generate({ ...job, onResult: save }),
  ).rejects.toMatchObject({ code: "TURN_SETTLED" });
  expect(save).toHaveBeenCalledTimes(1);
  expect(provider.doGenerateCalls).toHaveLength(1);
});

it("recovers a saved job after failed settlement without repeating generation", async () => {
  const provider = model();
  const results = new Map<string, string>();
  const meter = usage({
    ledger: createMemoryLedger(),
    quote: () => ({ hold: 10, budgets: [{ id: "team", limit: 100 }] }),
    toCredits: () => {
      throw new Error("offline");
    },
    canReadBudget: () => false,
  });
  const agents = dimahAgent({
    resolveSubject: () => subject,
    agents: { support: { model: provider } },
    plugins: [meter],
  });
  await expect(
    agents.api.generate({
      ...job,
      onResult({ attemptId, text }) {
        results.set(attemptId, text);
      },
    }),
  ).rejects.toMatchObject({ code: "SETTLEMENT_FAILED" });
  const operation = await meter.api.getOperation({
    agent: job.agent,
    subjectId: subject.id,
    trigger: "generate",
    operationId: job.idempotencyKey,
  });
  if (!operation) throw new Error("Missing attempt");
  expect(results.get(operation.attemptId)).toBe("ok");
  expect(
    await meter.api.recoverSettlement({ id: operation.attemptId, credits: 3 }),
  ).toEqual({ status: "settled" });
  expect(provider.doGenerateCalls).toHaveLength(1);
});

it("waits for an admission write before releasing on cancellation", async () => {
  const meter = credits();
  const controller = new AbortController();
  const provider = model();
  const release = vi.fn();
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const agents = dimahAgent({
    resolveSubject: () => subject,
    agents: { support: { model: provider } },
    plugins: [
      meter,
      {
        id: "writer",
        hooks: {
          async admit() {
            started.resolve();
            await gate.promise;
          },
          release,
        },
      },
    ],
  });
  const result = agents.api.generate({
    ...job,
    abortSignal: controller.signal,
  });
  await started.promise;
  controller.abort();
  expect(release).not.toHaveBeenCalled();
  gate.resolve();
  await expect(result).rejects.toMatchObject({ code: "TURN_ABORTED" });
  expect(release).toHaveBeenCalledTimes(1);
  expect(await meter.api.budget(budget)).toMatchObject({
    used: 0,
    openHolds: 0,
  });
  expect(provider.doGenerateCalls).toHaveLength(0);
});

it("reports both failures when storage and settlement fail", async () => {
  const provider = model();
  const onError = vi.fn();
  const agents = dimahAgent({
    resolveSubject: () => subject,
    agents: { support: { model: provider } },
    onError,
    plugins: [
      {
        id: "broken",
        hooks: {
          settle() {
            throw new Error("charge");
          },
        },
      },
    ],
  });
  await expect(
    agents.api.generate({
      ...job,
      onResult() {
        throw new Error("save");
      },
    }),
  ).rejects.toMatchObject({ code: "RESULT_SAVE_FAILED" });
  expect(onError.mock.calls.map(([event]) => event.phase)).toEqual([
    "settle",
    "onResult",
  ]);
});
