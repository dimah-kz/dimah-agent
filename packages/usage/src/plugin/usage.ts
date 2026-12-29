import type {
  AgentPlugin,
  AgentSubject,
  SettleContext,
  TurnContext,
} from "@dimah-agent/server";
import {
  assertCredits,
  usageError,
  USAGE_ERROR_STATUS,
} from "../store/credits";
import { createFumaLedger } from "../store/fuma-ledger";
import type { AgentUsageClient } from "../fuma-db";
import { assertTurnIds, isUsageId } from "../schema/identifiers";
import { tokenFields, type HistoryApi } from "../store/history";
import type {
  BudgetSnapshot,
  TurnKey,
  UsageLedger,
  UsageQuote,
  UsageMetadata,
} from "../store/ledger";
import { usageEndpoints } from "./endpoints";

const DEFAULT_PENDING_TTL_MS = 15 * 60 * 1000;
const DEFAULT_LIABLE_TTL_MS = 60 * 60 * 1000;

type UsageStore =
  | { client: AgentUsageClient; ledger?: never }
  | { client?: never; ledger: UsageLedger };

type PricingContext<Subject extends AgentSubject> = Pick<
  TurnContext<Subject>,
  | "agent"
  | "subject"
  | "attemptId"
  | "trigger"
  | "userMessageId"
  | "modelId"
  | "provider"
>;

export type UsageOptions<Subject extends AgentSubject = AgentSubject> =
  UsageStore & {
    toCredits: (
      input: PricingContext<Subject> &
        Pick<SettleContext<Subject>, "usage" | "steps"> & {
          pricingVersion?: string;
        },
    ) => number | Promise<number>;
    quote: (input: PricingContext<Subject>) => UsageQuote | Promise<UsageQuote>;
    /** Successful turn with neither input nor output tokens reported. Defaults to "hold". */
    unreportedUsage?: "hold" | "toCredits";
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
  budget: (input: { id: string }) => Promise<BudgetSnapshot>;
  releaseExpired: (input?: { now?: Date }) => Promise<{
    released: number;
    kept: number;
  }>;
}

export type UsagePlugin<Subject extends AgentSubject = AgentSubject> =
  AgentPlugin<Subject> & {
    id: "usage";
    api: UsageApi;
  };

export function usage<Subject extends AgentSubject = AgentSubject>(
  options: UsageOptions<Subject>,
): UsagePlugin<Subject> {
  const pendingTtlMs = options.pendingTtlMs ?? DEFAULT_PENDING_TTL_MS;
  const liableTtlMs = options.liableTtlMs ?? DEFAULT_LIABLE_TTL_MS;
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
  const ledger = options.ledger ?? createFumaLedger(options.client);

  // Bind the rate card chosen at admission to this attempt, including
  // overlapping jobs using different prices for the same subject.
  const pricing = new Map<
    string,
    Pick<UsageQuote, "hold" | "pricingVersion">
  >();

  const api: UsageApi = {
    getHold: (input) => ledger.getHold(input),
    listHolds: (input) => ledger.listHolds(input),
    summary: (input) => ledger.summary(input),
    pruneHistory: (input) => ledger.pruneHistory(input),
    async budget({ id }) {
      if (!isUsageId(id)) throw new RangeError("Invalid budget id.");
      return ledger.budget(id);
    },
    async releaseExpired({ now = new Date() } = {}) {
      if (!Number.isFinite(now.getTime())) {
        throw new RangeError("Invalid cleanup date.");
      }
      return ledger.releaseExpired(new Date(now));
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
        const quote = validateQuote(await options.quote(pricingContext(ctx)));
        await ledger.admit({
          ...reservation(ctx),
          trigger: ctx.trigger,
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
      async beforeProvider(ctx) {
        await ledger.markLiable(reservation(ctx), liableTtlMs);
      },
      async settle(ctx) {
        const quote = pricing.get(ctx.attemptId);
        pricing.delete(ctx.attemptId);
        if (!quote)
          throw usageError(
            "STORE_UNAVAILABLE",
            "The turn quote is unavailable.",
          );
        const tokens = {
          inputTokens: ctx.usage.inputTokens,
          outputTokens: ctx.usage.outputTokens,
          cacheReadTokens: ctx.usage.inputTokenDetails.cacheReadTokens,
          cacheWriteTokens: ctx.usage.inputTokenDetails.cacheWriteTokens,
          reasoningTokens: ctx.usage.outputTokenDetails.reasoningTokens,
        };
        for (const field of tokenFields) {
          const value = tokens[field];
          if (value !== undefined) assertCredits(value, field);
        }
        const missing =
          tokens.inputTokens === undefined && tokens.outputTokens === undefined;
        const credits =
          missing && unreported === "hold"
            ? quote.hold
            : assertCredits(
                await options.toCredits({
                  ...pricingContext(ctx),
                  pricingVersion: quote.pricingVersion,
                  usage: ctx.usage,
                  steps: ctx.steps,
                }),
                "toCredits",
              );
        await ledger.settle({
          ...reservation(ctx),
          credits,
          ...tokens,
        });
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

function pricingContext<Subject extends AgentSubject>({
  agent,
  subject,
  attemptId,
  trigger,
  userMessageId,
  provider,
  modelId,
}: TurnContext<Subject>): PricingContext<Subject> {
  return {
    agent,
    subject,
    attemptId,
    trigger,
    userMessageId,
    provider,
    modelId,
  };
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
    budgets.push({ id, limit: assertCredits(budget.limit, "limit") });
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
