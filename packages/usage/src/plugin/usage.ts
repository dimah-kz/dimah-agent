import { agentError } from "@dimah-agent/server";
import type {
  AgentPlugin,
  AgentSubject,
  SettleContext,
  TurnContext,
} from "@dimah-agent/server";
import {
  assertCredits,
  MAX_OPEN_HOLDS,
  usageError,
  USAGE_ERROR_STATUS,
} from "../store/credits";
import { createFumaLedger } from "../store/fuma-ledger";
import type { AgentUsageClient } from "../fuma-db";
import { assertTurnIds, isTurnTrigger, isUsageId } from "../schema/identifiers";
import { tokenFields, type HistoryApi } from "../store/history";
import { memoryStore } from "../store/ledger";
import type {
  BudgetSnapshot,
  OperationKey,
  OperationSnapshot,
  TurnKey,
  MemoryLedger,
  RecoveryInput,
  SettlementResult,
  UsageQuote,
  UsageMetadata,
} from "../store/ledger";
import { usageEndpoints } from "./endpoints";

const DEFAULT_PENDING_TTL_MS = 15 * 60 * 1000;
const DEFAULT_LIABLE_TTL_MS = 60 * 60 * 1000;

type StorageOptions =
  | { client: AgentUsageClient; ledger?: never }
  | { client?: never; ledger: MemoryLedger };

type PricingContext<Subject extends AgentSubject, Context> = Pick<
  TurnContext<Subject, Context>,
  | "agent"
  | "subject"
  | "attemptId"
  | "trigger"
  | "context"
  | "operationId"
  | "source"
  | "userMessageId"
  | "modelId"
  | "provider"
>;

type PriceInput<S extends AgentSubject, C> = PricingContext<S, C> &
  Pick<SettleContext, "usage" | "steps"> & { pricingVersion?: string };

export type UsageOptions<
  Subject extends AgentSubject = AgentSubject,
  Context = unknown,
> = StorageOptions & {
  toCredits: (input: PriceInput<Subject, Context>) => number | Promise<number>;
  quote: (
    input: PricingContext<Subject, Context> & { abortSignal?: AbortSignal },
  ) => UsageQuote | Promise<UsageQuote>;
  /** Opt in to pricing completed steps before the SDK starts another step.
   * toCredits must be pure. Final settlement still uses the provider report. */
  stopWhen?: (
    input: PriceInput<Subject, Context> & {
      heldCredits: number;
      spentCredits: number;
      abortSignal?: AbortSignal;
    },
  ) => boolean | PromiseLike<boolean>;
  /** Successful turn with neither input nor output tokens reported. Defaults to "hold". */
  unreportedUsage?: "hold" | "toCredits";
  /** Persist the reported usage for a trusted settlement retry, even if pricing failed. */
  onSettlementFailure?: (event: {
    error: unknown;
    recovery: Omit<RecoveryInput, "credits"> & { credits?: number };
    pricingVersion?: string;
    steps: SettleContext["steps"];
  }) => void | Promise<void>;
  pendingTtlMs?: number;
  liableTtlMs?: number;
  /**
   * Who may read a budget over HTTP. The in-process `budget()` call does not
   * use this check.
   */
  canReadBudget: (input: {
    subject: Subject;
    id: string;
  }) => boolean | Promise<boolean>;
};

export interface UsageApi extends HistoryApi {
  /** Find the open or settled attempt for this key. Released attempts do not block retries. */
  getOperation: (input: OperationKey) => Promise<OperationSnapshot | null>;
  recoverSettlement: (input: RecoveryInput) => Promise<SettlementResult>;
  budget: (input: { id: string }) => Promise<BudgetSnapshot>;
  releaseExpired: (input?: { now?: Date; limit?: number }) => Promise<{
    released: number;
    kept: number;
  }>;
}

export type UsagePlugin<
  Subject extends AgentSubject = AgentSubject,
  Context = unknown,
> = AgentPlugin<Subject, Context> & {
  id: "usage";
  api: UsageApi;
};

export function usage<
  Subject extends AgentSubject = AgentSubject,
  Context = unknown,
>(options: UsageOptions<Subject, Context>): UsagePlugin<Subject, Context> {
  const pendingTtlMs = options.pendingTtlMs ?? DEFAULT_PENDING_TTL_MS;
  const liableTtlMs = options.liableTtlMs ?? DEFAULT_LIABLE_TTL_MS;
  const stopWhen = options.stopWhen;
  if (stopWhen !== undefined && typeof stopWhen !== "function")
    throw new TypeError("Expected a usage stop condition.");
  const unreported = options.unreportedUsage ?? "hold";
  if (unreported !== "hold" && unreported !== "toCredits") {
    throw new RangeError('unreportedUsage must be "hold" or "toCredits".');
  }
  for (const [name, ttl] of Object.entries({ pendingTtlMs, liableTtlMs })) {
    if (
      !Number.isSafeInteger(ttl) ||
      ttl <= 0 ||
      !Number.isFinite(new Date(Date.now() + ttl).getTime())
    ) {
      throw new RangeError(
        `${name} must be a positive duration in milliseconds.`,
      );
    }
  }
  if (Boolean(options.client) === Boolean(options.ledger)) {
    throw new Error("usage() needs exactly one of client or ledger.");
  }
  const ledger = options.client
    ? createFumaLedger(options.client)
    : options.ledger[memoryStore];
  if (!ledger)
    throw new TypeError("Expected a ledger from @dimah-agent/usage/testing.");

  // Bind the rate card chosen at admission to this attempt, including
  // overlapping jobs using different prices for the same subject.
  const pricing = new Map<
    string,
    Pick<UsageQuote, "hold" | "pricingVersion">
  >();

  function quoted(attemptId: string) {
    const quote = pricing.get(attemptId);
    if (!quote)
      throw usageError("STORE_UNAVAILABLE", "The turn quote is unavailable.");
    return quote;
  }

  async function price(
    ctx: SettleContext<Subject, Context>,
    quote: ReturnType<typeof quoted>,
    tokens = tokenCounts(ctx.usage),
  ) {
    // A negative step can be hidden by a larger positive count in the total.
    validateTokens(tokens);
    for (const step of ctx.steps) validateTokens(tokenCounts(step.usage));
    if (
      ctx.usage.inputTokens === undefined &&
      ctx.usage.outputTokens === undefined &&
      unreported === "hold"
    )
      return quote.hold;
    return assertCredits(
      await options.toCredits({
        ...pricingContext(ctx),
        pricingVersion: quote.pricingVersion,
        usage: ctx.usage,
        steps: ctx.steps,
      }),
      "toCredits",
    );
  }

  const api: UsageApi = {
    async getOperation({ subjectId, agent, trigger, operationId }) {
      if (
        !isUsageId(subjectId) ||
        !isUsageId(agent) ||
        !isTurnTrigger(trigger) ||
        !isUsageId(operationId)
      ) {
        throw new RangeError("Invalid operation key.");
      }
      return ledger.getOperation({ subjectId, agent, trigger, operationId });
    },
    async recoverSettlement({
      id,
      credits,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      reasoningTokens,
    }) {
      const tokens = {
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        reasoningTokens,
      };
      validateTokens(tokens);
      assertCredits(credits, "credits");
      const hold = await ledger.getHold({ id });
      if (!hold) return { status: "not-liable" };
      return ledger.settle({
        holdId: id,
        agent: hold.agent,
        subjectId: hold.subjectId,
        userMessageId: hold.userMessageId,
        credits,
        ...tokens,
      });
    },
    getHold: (input) => ledger.getHold(input),
    listHolds: (input) => ledger.listHolds(input),
    summary: (input) => ledger.summary(input),
    breakdown: (input) => ledger.breakdown(input),
    pruneHistory: (input) => ledger.pruneHistory(input),
    async budget({ id }) {
      if (!isUsageId(id)) throw new RangeError("Invalid budget id.");
      return ledger.budget(id);
    },
    async releaseExpired({ now = new Date(), limit } = {}) {
      if (!Number.isFinite(now.getTime())) {
        throw new RangeError("Invalid cleanup date.");
      }
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))
        throw new RangeError("Cleanup limit must be a positive safe integer.");
      return ledger.releaseExpired(new Date(now), limit);
    },
  };

  return {
    id: "usage",
    errorCodes: USAGE_ERROR_STATUS,
    api,
    endpoints: usageEndpoints(api, (input) =>
      options.canReadBudget({
        subject: input.subject as Subject,
        id: input.id,
      }),
    ),
    hooks: {
      async admit(ctx) {
        assertTurnIds(ctx);
        const quote = validateQuote(
          await options.quote({
            ...pricingContext(ctx),
            abortSignal: ctx.abortSignal,
          }),
        );
        ctx.abortSignal?.throwIfAborted();
        await ledger.admit({
          ...reservation(ctx),
          trigger: ctx.trigger,
          operationId: ctx.operationId,
          provider: ctx.provider,
          modelId: ctx.modelId,
          quote,
          now: new Date(),
          pendingTtlMs,
        });
        pricing.set(ctx.attemptId, {
          hold: quote.hold,
          pricingVersion: quote.pricingVersion,
        });
      },
      async commitAdmission(ctx) {
        await ledger.markLiable(reservation(ctx), liableTtlMs);
      },
      stopWhen:
        stopWhen &&
        (async (ctx) => {
          const quote = quoted(ctx.attemptId);
          ctx.abortSignal?.throwIfAborted();
          const spentCredits = await price(ctx, quote);
          ctx.abortSignal?.throwIfAborted();
          return stopWhen({
            ...pricingContext(ctx),
            spentCredits,
            heldCredits: quote.hold,
            pricingVersion: quote.pricingVersion,
            steps: ctx.steps,
            usage: ctx.usage,
            abortSignal: ctx.abortSignal,
          });
        }),
      async settle(ctx) {
        const quote = quoted(ctx.attemptId);
        pricing.delete(ctx.attemptId);
        const tokens = tokenCounts(ctx.usage);
        let credits: number | undefined;
        try {
          credits = await price(ctx, quote, tokens);
          const result = await ledger.settle({
            ...reservation(ctx),
            credits,
            ...tokens,
          });
          if (result.status === "expired" || result.status === "not-liable") {
            throw agentError(
              "SETTLEMENT_FAILED",
              result.status === "expired"
                ? "The hold expired before settlement."
                : "The hold is no longer liable.",
            );
          }
        } catch (error) {
          if (options.onSettlementFailure) {
            try {
              await options.onSettlementFailure({
                error,
                recovery: { id: ctx.attemptId, credits, ...tokens },
                pricingVersion: quote.pricingVersion,
                steps: ctx.steps,
              });
            } catch (reportError) {
              throw new AggregateError(
                [error, reportError],
                "Settlement and recovery reporting failed.",
                { cause: reportError },
              );
            }
          }
          throw error;
        }
      },
      async release(ctx) {
        pricing.delete(ctx.attemptId);
        await ledger.release(reservation(ctx));
      },
      async abandon(ctx) {
        pricing.delete(ctx.attemptId);
        await ledger.abandon(reservation(ctx));
      },
    },
  };
}

function pricingContext<Subject extends AgentSubject, Context>({
  agent,
  subject,
  attemptId,
  trigger,
  userMessageId,
  context,
  source,
  operationId,
  provider,
  modelId,
}: TurnContext<Subject, Context>): PricingContext<Subject, Context> {
  return {
    agent,
    subject,
    attemptId,
    trigger,
    userMessageId,
    context,
    source,
    operationId,
    provider,
    modelId,
  };
}

function tokenCounts(usage: SettleContext["usage"]) {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.inputTokenDetails.cacheReadTokens,
    cacheWriteTokens: usage.inputTokenDetails.cacheWriteTokens,
    reasoningTokens: usage.outputTokenDetails.reasoningTokens,
  };
}

function validateTokens(tokens: Omit<RecoveryInput, "id" | "credits">) {
  for (const field of tokenFields) {
    const value = tokens[field];
    if (value !== undefined) assertCredits(value, field);
  }
}

function reservation(ctx: TurnContext): TurnKey {
  return {
    holdId: ctx.attemptId,
    subjectId: ctx.subject.id,
    agent: ctx.agent,
    userMessageId: ctx.userMessageId,
  };
}

/** Snapshot validated values before the ledger awaits any store operation. */
function validateQuote(quote: UsageQuote): UsageQuote {
  const hold = assertCredits(quote?.hold, "hold");
  if (hold === 0) {
    throw usageError("QUOTE_INVALID", "hold must be greater than zero.");
  }
  if (!Array.isArray(quote.budgets) || quote.budgets.length === 0) {
    throw usageError("QUOTE_INVALID", "A turn needs at least one budget.");
  }
  const seen = new Set<string>();
  const budgets = [];
  for (const budget of quote.budgets) {
    const id = budget?.id;
    if (!isUsageId(id)) {
      throw usageError("QUOTE_INVALID", "A valid budget id is required.");
    }
    if (seen.has(id)) {
      throw usageError("QUOTE_INVALID", "Budget ids must be unique.");
    }
    seen.add(id);
    const maxOpenHolds = budget.maxOpenHolds;
    if (
      maxOpenHolds !== undefined &&
      (!Number.isInteger(maxOpenHolds) ||
        maxOpenHolds < 1 ||
        maxOpenHolds > MAX_OPEN_HOLDS)
    ) {
      throw usageError(
        "QUOTE_INVALID",
        `maxOpenHolds must be an integer between 1 and ${MAX_OPEN_HOLDS}.`,
      );
    }
    budgets.push({
      id,
      limit: assertCredits(budget.limit, "limit"),
      ...(maxOpenHolds !== undefined && { maxOpenHolds }),
    });
  }
  const pricingVersion = quote.pricingVersion;
  if (pricingVersion !== undefined && !isUsageId(pricingVersion)) {
    throw usageError("QUOTE_INVALID", "Invalid pricing version.");
  }
  return {
    hold,
    budgets,
    pricingVersion,
    metadata: validateMetadata(quote.metadata),
  };
}

function validateMetadata(
  value: UsageMetadata | undefined,
): UsageMetadata | undefined {
  if (value === undefined) return;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    throw usageError("QUOTE_INVALID", "Metadata must be a string record.");
  }
  const entries = Object.entries(value);
  if (
    entries.length > 16 ||
    entries.some(([key, item]) => !isUsageId(key) || !isUsageId(item))
  ) {
    throw usageError(
      "QUOTE_INVALID",
      "Metadata accepts up to 16 short string pairs.",
    );
  }
  const metadata = Object.fromEntries(entries);
  if (Buffer.byteLength(JSON.stringify(metadata)) > 2048) {
    throw usageError("QUOTE_INVALID", "Metadata exceeds 2048 bytes.");
  }
  return metadata;
}
