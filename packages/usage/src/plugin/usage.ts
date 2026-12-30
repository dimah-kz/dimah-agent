import {
  agentError,
  type AgentPlugin,
  type AgentSubject,
  type TurnContext,
} from "@dimah-agent/server";
import { usageError, USAGE_ERROR_STATUS } from "../store/credits";
import { createFumaLedger } from "../store/fuma-ledger";
import type { AgentUsageClient } from "../fuma-db";
import { assertTurnIds } from "../schema/identifiers";
import {
  memoryStore,
  type MemoryLedger,
  type TurnKey,
  type UsageQuote,
} from "../store/ledger";
import { usageApi, type UsageApi } from "./api";
import { usageEndpoints } from "./endpoints";
import {
  createPrice,
  pricingContext,
  tokenCounts,
  type PricingOptions,
} from "./pricing";
import { validateQuote } from "./validation";

const DEFAULT_PENDING_TTL_MS = 15 * 60 * 1000;
const DEFAULT_LIABLE_TTL_MS = 60 * 60 * 1000;

type StorageOptions =
  | { client: AgentUsageClient; ledger?: never }
  | { client?: never; ledger: MemoryLedger };

export type UsageOptions<
  Subject extends AgentSubject = AgentSubject,
  Context = unknown,
> = StorageOptions &
  PricingOptions<Subject, Context> & {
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
  const price = createPrice(options);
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

  const api = usageApi(ledger);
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

function reservation(ctx: TurnContext): TurnKey {
  return {
    holdId: ctx.attemptId,
    subjectId: ctx.subject.id,
    agent: ctx.agent,
    userMessageId: ctx.userMessageId,
  };
}
