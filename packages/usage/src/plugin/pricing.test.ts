import { tool } from "ai";
import { dimahAgent } from "@dimah-agent/server";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import { createMemoryLedger } from "../testing";
import { model, request, unreportedModel } from "../test/chat";
import { usage, type UsageOptions } from "./usage";

const subject = { id: "arya", orgId: "team", plan: "pro" };
const job = {
  agent: "support" as const,
  subject,
  prompt: "hello",
  idempotencyKey: "job",
};

function searchModel(report = true, inputTokens = 3) {
  const call = {
    type: "tool-call",
    toolCallId: "one",
    toolName: "search",
    input: "{}",
  } as const;
  const finish = {
    finishReason: { unified: "tool-calls", raw: "tool-calls" },
    usage: {
      inputTokens: {
        total: report ? inputTokens : undefined,
        noCache: report ? 2 : undefined,
        cacheRead: report ? 1 : undefined,
        cacheWrite: report ? 0 : undefined,
      },
      outputTokens: {
        total: report ? 2 : undefined,
        text: report ? 1 : undefined,
        reasoning: report ? 1 : undefined,
      },
    },
  } as const;
  return new MockLanguageModelV4({
    modelId: "search-model",
    provider: "first",
    doGenerate: async () => ({ content: [call], warnings: [], ...finish }),
    doStream: async () => ({
      stream: convertArrayToReadableStream([
        { type: "stream-start", warnings: [] },
        call,
        { type: "finish", ...finish },
      ]),
    }),
  });
}

describe("usage pricing", () => {
  it.each([0, 1])(
    "stops before pricing invalid token counts on step %i",
    async (invalidStep) => {
      const valid = searchModel();
      const invalid = searchModel(true, -1);
      const price = vi.fn(() => 1);
      const stopWhen = vi.fn(() => false);
      const agents = dimahAgent({
        resolveSubject: () => subject,
        agents: {
          support: {
            model: valid,
            maxSteps: 3,
            prepareStep: ({ stepNumber }) => ({
              model: stepNumber === invalidStep ? invalid : valid,
            }),
            connect: () => ({
              tools: {
                search: tool({
                  inputSchema: z.object({}),
                  execute: () => "ok",
                }),
              },
            }),
            policy: () => ({ tools: ["search"] }),
          },
        },
        plugins: [
          usage({
            ledger: createMemoryLedger(),
            quote: () => ({ hold: 10, budgets: [{ id: "team", limit: 20 }] }),
            toCredits: price,
            stopWhen,
            canReadBudget: () => false,
          }),
        ],
      });
      await expect(agents.api.generate(job)).rejects.toThrow();
      expect(valid.doGenerateCalls).toHaveLength(invalidStep);
      expect(invalid.doGenerateCalls).toHaveLength(1);
      expect(price).toHaveBeenCalledTimes(invalidStep);
      expect(stopWhen).toHaveBeenCalledTimes(invalidStep);
      expect(await agents.usage.budget({ id: "team" })).toMatchObject({
        used: 10,
        openHolds: 1,
      });
    },
  );

  it.each(["hold", "toCredits"] as const)(
    "applies the %s fallback to missing step totals without another model call",
    async (unreportedUsage) => {
      const provider = searchModel(false);
      const price = vi.fn(() => 4);
      const stopWhen = vi.fn(() => true);
      const agents = dimahAgent({
        resolveSubject: () => subject,
        agents: {
          support: {
            model: provider,
            connect: () => ({
              tools: {
                search: tool({
                  inputSchema: z.object({}),
                  execute: () => "ok",
                }),
              },
            }),
            policy: () => ({ tools: ["search"] }),
          },
        },
        plugins: [
          usage({
            ledger: createMemoryLedger(),
            quote: () => ({ hold: 10, budgets: [{ id: "team", limit: 20 }] }),
            toCredits: price,
            canReadBudget: () => false,
            stopWhen,
            unreportedUsage,
          }),
        ],
      });
      await agents.api.generate(job);
      const expected = unreportedUsage === "hold" ? 10 : 4;
      expect(stopWhen).toHaveBeenCalledWith(
        expect.objectContaining({ heldCredits: 10, spentCredits: expected }),
      );
      expect(provider.doGenerateCalls).toHaveLength(1);
      expect(price).toHaveBeenCalledTimes(unreportedUsage === "hold" ? 0 : 2);
      expect(await agents.usage.budget({ id: "team" })).toMatchObject({
        used: expected,
        openHolds: 0,
      });
    },
  );

  it.each(["chat", "job"] as const)(
    "stops %s after the reported cost reaches the hold",
    async (source) => {
      const first = searchModel();
      const second = searchModel();
      const agentStop = vi.fn(() => false);
      const save = vi.fn();
      const stopWhen = vi.fn<NonNullable<UsageOptions["stopWhen"]>>(
        async (preview) => {
          expect(preview.pricingVersion).toBe("v2");
          expect(preview.source).toBe(source);
          expect(preview.usage.inputTokens).toBe(3 * preview.steps.length);
          expect(preview.spentCredits).toBe(preview.steps.length * 5);
          // A preview cannot change either a later preview or the final charge.
          const [step] = preview.steps;
          if (!step) throw new Error("Missing preview step");
          step.usage.inputTokens = 500;
          return preview.spentCredits >= preview.heldCredits;
        },
      );
      const close = vi.fn();
      const agents = dimahAgent({
        resolveSubject: () => subject,
        agents: {
          support: {
            model: first,
            prepareStep: ({ stepNumber }) =>
              stepNumber ? { model: second } : {},
            connect: () => ({
              tools: {
                search: tool({
                  inputSchema: z.object({}),
                  execute: () => "ok",
                }),
              },
              close,
            }),
            policy: () => ({ tools: ["search"] }),
            stopWhen: agentStop,
            chat: { onEnd: save },
          },
        },
        plugins: [
          usage({
            ledger: createMemoryLedger(),
            quote: () => ({
              hold: 8,
              pricingVersion: "v2",
              budgets: [{ id: "team", limit: 8 }],
            }),
            toCredits: ({ steps }) =>
              steps.reduce(
                (n, step) =>
                  n +
                  (step.usage.inputTokens ?? 0) +
                  (step.usage.outputTokens ?? 0),
                0,
              ),
            stopWhen,
            canReadBudget: () => false,
          }),
        ],
      });
      if (source === "chat") await (await agents.handler(request("m"))).text();
      else await agents.api.generate({ ...job, onResult: save });
      expect(save.mock.calls[0]?.[0]).toMatchObject({
        stoppedBy: "stop-condition",
        finishReason: "tool-calls",
        stepCount: 2,
        stopReasons: [{ type: "plugin", pluginId: "usage" }],
      });
      expect(stopWhen).toHaveBeenCalledTimes(2);
      expect(agentStop).toHaveBeenCalledTimes(2);
      expect(close).toHaveBeenCalledTimes(1);
      expect(await agents.usage.budget({ id: "team" })).toMatchObject({
        used: 10,
        openHolds: 0,
      });
      expect((await agents.usage.listHolds()).holds).toMatchObject([
        { status: "settled", inputTokens: 6, outputTokens: 4 },
      ]);
    },
  );

  it.each(["chat", "job"] as const)(
    "settles completed %s work when a cost check fails",
    async (source) => {
      const provider = searchModel();
      const onError = vi.fn();
      const agents = dimahAgent({
        resolveSubject: () => subject,
        onError,
        agents: {
          support: {
            model: provider,
            connect: () => ({
              tools: {
                search: tool({
                  inputSchema: z.object({}),
                  execute: () => "ok",
                }),
              },
            }),
            policy: () => ({ tools: ["search"] }),
          },
        },
        plugins: [
          usage({
            ledger: createMemoryLedger(),
            quote: () => ({ hold: 20, budgets: [{ id: "team", limit: 80 }] }),
            toCredits: ({ usage }) => usage.totalTokens ?? 0,
            canReadBudget: () => false,
            stopWhen: () => {
              throw new Error("failed check");
            },
          }),
        ],
      });
      const result =
        source === "chat"
          ? (await agents.handler(request("m"))).text()
          : agents.api.generate(job);
      await expect(result).rejects.toMatchObject(
        source === "chat"
          ? { message: "failed check" }
          : { code: "CONFIGURATION_ERROR" },
      );
      await vi.waitFor(() =>
        expect(onError).toHaveBeenCalledWith(
          expect.objectContaining({ phase: "stopWhen", pluginId: "usage" }),
        ),
      );
      expect(await agents.usage.budget({ id: "team" })).toMatchObject({
        used: 5,
        openHolds: 0,
      });
      expect(
        provider.doStreamCalls.length + provider.doGenerateCalls.length,
      ).toBe(1);
    },
  );
  it("settles both model steps if a tool result cannot be serialized for the UI", async () => {
    const wait = Promise.withResolvers<void>();
    const second = model(wait.promise);
    const close = vi.fn();
    const onError = vi.fn();
    const price = vi.fn<UsageOptions["toCredits"]>(
      ({ usage }) => usage.totalTokens ?? 0,
    );
    const search = tool({
      inputSchema: z.object({}),
      // Valid for this tool's model converter, invalid in a JSON event.
      execute: async () => ({ id: 123n }),
      toModelOutput: ({ output }) => ({
        type: "text",
        value: String(output.id),
      }),
    });
    const agents = dimahAgent({
      resolveSubject: () => subject,
      onError,
      agents: {
        support: {
          model: searchModel(),
          connect: () => ({ tools: { search }, close }),
          policy: () => ({ tools: ["search"] }),
          prepareStep: ({ stepNumber }) =>
            stepNumber ? { model: second } : {},
        },
      },
      plugins: [
        usage({
          ledger: createMemoryLedger(),
          quote: () => ({ hold: 80, budgets: [{ id: "team", limit: 100 }] }),
          toCredits: price,
          canReadBudget: () => false,
        }),
      ],
    });
    const response = await agents.handler(request("m"));
    try {
      await expect(response.text()).rejects.toThrow();
      expect(close).not.toHaveBeenCalled();
    } finally {
      wait.resolve();
    }
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(price).toHaveBeenCalledTimes(1);
    expect(price.mock.calls[0]?.[0].steps).toHaveLength(2);
    expect((await agents.usage.listHolds()).holds).toMatchObject([
      {
        status: "settled",
        settledCredits: 10,
        inputTokens: 7,
        outputTokens: 3,
      },
    ]);
  });

  it("rejects an unknown unreported usage policy at setup", () => {
    expect(() =>
      usage({
        ledger: createMemoryLedger(),
        quote: () => ({ hold: 80, budgets: [{ id: "team", limit: 100 }] }),
        // @ts-expect-error Exercise validation for untyped callers.
        unreportedUsage: "ignore",
        toCredits: () => 0,
        canReadBudget: () => false,
      }),
    ).toThrow(/unreportedUsage/);
  });

  it.each([
    ["chat", "prepareStep"],
    ["job", "prepareStep"],
    ["chat", "stopWhen"],
    ["job", "stopWhen"],
  ])(
    "settles the completed step in a %s when %s fails",
    async (mode, phase) => {
      const first = searchModel();
      const price = vi.fn<UsageOptions["toCredits"]>(() => 7);
      const onError = vi.fn();
      const agents = dimahAgent({
        resolveSubject: () => subject,
        onError,
        agents: {
          support: {
            model: first,
            connect: () => ({
              tools: {
                search: {
                  inputSchema: z.object({}),
                  execute: async () => "found",
                },
              },
            }),
            policy: () => ({ tools: ["search"] }),
            prepareStep: ({ stepNumber }) => {
              if (phase === "prepareStep" && stepNumber)
                throw new Error("step setup failed");
              return {};
            },
            stopWhen() {
              if (phase === "stopWhen")
                throw new Error("stop condition failed");
              return false;
            },
          },
        },
        plugins: [
          usage({
            ledger: createMemoryLedger(),
            quote: () => ({ hold: 80, budgets: [{ id: "team", limit: 100 }] }),
            toCredits: price,
            canReadBudget: () => false,
          }),
        ],
      });
      // The SDK can terminate a stream after the HTTP response has started.
      const result =
        mode === "chat"
          ? await agents.handler(request("m"))
          : await agents.api.generate(job).catch((error: unknown) => error);
      if (result instanceof Response)
        await result.text().catch(() => undefined);
      expect(result).toMatchObject(
        mode === "chat"
          ? { status: 200 }
          : { code: "CONFIGURATION_ERROR", retryable: false },
      );
      await vi.waitFor(() =>
        expect(onError).toHaveBeenCalledWith(
          expect.objectContaining({ phase }),
        ),
      );
      expect(price).toHaveBeenCalledTimes(1);
      expect(price.mock.calls[0]?.[0].steps).toHaveLength(1);
      expect((await agents.usage.listHolds()).holds).toMatchObject([
        {
          status: "settled",
          settledCredits: 7,
          inputTokens: 3,
          outputTokens: 2,
        },
      ]);
    },
  );

  it.each(["chat", "job"])(
    "prices each model and caps both steps for %s",
    async (mode) => {
      const first = searchModel();
      const second = model();
      const price = vi.fn<UsageOptions<typeof subject>["toCredits"]>(
        ({ steps }) =>
          steps.reduce(
            (sum, step) =>
              sum +
              (step.usage.outputTokens ?? 0) *
                (step.modelId === first.modelId ? 5 : 2),
            0,
          ),
      );
      let setups = 0;
      const agents = dimahAgent({
        resolveSubject: async ({ request }) =>
          request.headers.has("content-type") ? subject : null,
        agents: {
          support: {
            model: first,
            maxOutputTokens: 100,
            authorize: ({ subject }) => subject.plan === "pro",
            connect: () => ({
              tools: {
                search: {
                  inputSchema: z.object({}),
                  execute: async () => "found",
                },
              },
            }),
            policy: () => ({ tools: ["search"] }),
            prepareStep: ({ stepNumber }) =>
              stepNumber === 0
                ? { maxOutputTokens: 45 }
                : { model: second, maxOutputTokens: 250 },
          },
        },
        plugins: ({ agentNames }) => {
          setups++;
          expectTypeOf(agentNames).toEqualTypeOf<readonly "support"[]>();
          expect(agentNames).toEqual(["support"]);
          return [
            usage({
              ledger: createMemoryLedger(),
              quote: ({ subject }) => {
                expectTypeOf(subject.orgId).toBeString();
                return {
                  hold: 80,
                  pricingVersion: "v1",
                  budgets: [{ id: subject.orgId, limit: 100 }],
                };
              },
              toCredits: (input) => {
                expectTypeOf(input.subject.plan).toBeString();
                return price(input);
              },
              canReadBudget: ({ subject, id }) => subject.orgId === id,
            }),
          ];
        },
      });
      let id: string;
      if (mode === "chat") {
        const response = await agents.handler(request("m"));
        await response.text();
        id = response.headers.get("x-dimah-attempt-id") ?? "";
      } else {
        id = (await agents.api.generate(job)).attemptId;
      }
      expect(setups).toBe(1);
      const calls = mode === "chat" ? "doStreamCalls" : "doGenerateCalls";
      expect(first[calls][0]?.maxOutputTokens).toBe(45);
      expect(second[calls][0]?.maxOutputTokens).toBe(100);
      expect(price).toHaveBeenCalledTimes(1);
      const input = price.mock.calls[0]?.[0];
      expect(input).toMatchObject({
        modelId: first.modelId,
        provider: first.provider,
        pricingVersion: "v1",
        usage: { inputTokens: 7, outputTokens: 3 },
        steps: [
          {
            stepNumber: 0,
            modelId: first.modelId,
            provider: first.provider,
            usage: {
              inputTokens: 3,
              outputTokens: 2,
              inputTokenDetails: { cacheReadTokens: 1 },
              outputTokenDetails: { reasoningTokens: 1 },
            },
          },
          {
            stepNumber: 1,
            modelId: second.modelId,
            provider: second.provider,
            usage: { inputTokens: 4, outputTokens: 1 },
          },
        ],
      });
      for (const step of input?.steps ?? []) {
        expect(Object.keys(step).sort()).toEqual([
          "modelId",
          "provider",
          "stepNumber",
          "usage",
        ]);
      }
      expect(await agents.usage.getHold({ id })).toMatchObject({
        modelId: first.modelId,
        inputTokens: 7,
        outputTokens: 3,
        settledCredits: 12,
      });
      expect(await agents.usage.budget({ id: subject.orgId })).toMatchObject({
        used: 12,
      });
    },
  );

  it.each([
    { input: undefined, output: undefined, policy: undefined, expected: 80 },
    { input: undefined, output: undefined, policy: "toCredits", expected: 7 },
    { input: 0, output: 0, policy: "hold", expected: 0 },
    { input: undefined, output: 3, policy: undefined, expected: 3 },
    { input: 4, output: undefined, policy: undefined, expected: 4 },
  ] as const)(
    "distinguishes unreported, zero and partial counts for both paths %#",
    async ({ input, output, policy, expected }) => {
      const price = vi.fn<UsageOptions["toCredits"]>(({ usage }) =>
        usage.inputTokens === undefined && usage.outputTokens === undefined
          ? 7
          : (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0),
      );
      const provider = unreportedModel(input, output);
      const agents = dimahAgent({
        resolveSubject: () => subject,
        agents: { support: { model: provider } },
        plugins: [
          usage({
            ledger: createMemoryLedger(),
            quote: () => ({
              hold: 80,
              budgets: [
                { id: "user", limit: 200 },
                { id: "team", limit: 200 },
              ],
            }),
            unreportedUsage: policy,
            toCredits: price,
            canReadBudget: () => false,
          }),
        ],
      });
      const chat = await agents.handler(request("m"));
      await chat.text();
      await agents.api.generate(job);
      expect(price).toHaveBeenCalledTimes(expected === 80 ? 0 : 2);
      const { holds } = await agents.usage.listHolds();
      expect(holds).toHaveLength(2);
      for (const hold of holds) {
        expect(hold).toMatchObject({
          status: "settled",
          settledCredits: expected,
          inputTokens: input ?? null,
          outputTokens: output ?? null,
        });
      }
      for (const id of ["user", "team"]) {
        expect(await agents.usage.budget({ id })).toMatchObject({
          used: 2 * expected,
        });
      }
      await expect(agents.api.generate(job)).rejects.toMatchObject({
        code: "TURN_SETTLED",
      });
    },
  );

  it("keeps an interrupted turn liable when no completed step reported tokens", async () => {
    const price = vi.fn(() => 0);
    const agents = dimahAgent({
      resolveSubject: () => subject,
      agents: {
        support: {
          model: new MockLanguageModelV4({
            doGenerate: async () => {
              throw new Error("unavailable");
            },
          }),
        },
      },
      plugins: [
        usage({
          ledger: createMemoryLedger(),
          quote: () => ({ hold: 80, budgets: [{ id: "team", limit: 100 }] }),
          unreportedUsage: "toCredits",
          toCredits: price,
          canReadBudget: () => false,
        }),
      ],
    });
    await expect(agents.api.generate(job)).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
    });
    expect(price).not.toHaveBeenCalled();
    expect((await agents.usage.listHolds()).holds[0]?.status).toBe("liable");
    expect(
      await agents.usage.releaseExpired({
        now: new Date(Date.now() + 7_200_000),
      }),
    ).toEqual({ released: 0, kept: 1 });
  });
});
