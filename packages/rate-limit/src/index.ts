import {
  AgentError,
  agentError,
  type AgentPlugin,
  type AgentSubject,
  type TurnContext,
} from "@dimah-agent/server";
import { z } from "zod";

const rule = z.object({
  key: z
    .string()
    .max(255)
    .refine((key) => !!key.trim() && key.isWellFormed() && !key.includes("\0")),
  limit: z.int32().positive(),
  windowMs: z.int32().positive(),
});

export type RateLimitRule = z.infer<typeof rule>;
const rules = z
  .array(rule)
  .min(1)
  .refine(
    (items) =>
      new Set(items.map((item) => JSON.stringify([item.key, item.windowMs])))
        .size === items.length,
  );

export interface RateLimitWindow extends RateLimitRule {
  /** Exclusive end of this fixed window, in Unix milliseconds. */
  resetAt: number;
}
export interface RateLimitStore {
  /** Atomically consume all windows or none. Return the latest blocked reset time, or null on success. */
  consume(windows: readonly RateLimitWindow[]): Promise<number | null>;
}

export interface RateLimitOptions<
  S extends AgentSubject = AgentSubject,
  C = unknown,
> {
  store: RateLimitStore;
  rules: (
    ctx: TurnContext<S, C>,
  ) => readonly RateLimitRule[] | Promise<readonly RateLimitRule[]>;
}

export const RATE_LIMIT_ERROR_STATUS = {
  RATE_LIMITED: 429,
  RATE_LIMIT_STORE_UNAVAILABLE: 503,
} as const;

export function rateLimit<S extends AgentSubject = AgentSubject, C = unknown>(
  options: RateLimitOptions<S, C>,
): AgentPlugin<S, C> & { id: "rate-limit" } {
  if (
    typeof options.store?.consume !== "function" ||
    typeof options.rules !== "function"
  )
    throw new TypeError("rateLimit requires a store and a rules function.");
  return {
    id: "rate-limit",
    errorCodes: RATE_LIMIT_ERROR_STATUS,
    hooks: {
      async admit(ctx) {
        const parsed = rules.safeParse(await options.rules(ctx));
        if (!parsed.success)
          throw agentError(
            "CONFIGURATION_ERROR",
            "Expected nonempty, unique rate limit rules with positive integer limits and windows.",
          );
        ctx.abortSignal?.throwIfAborted();
        const now = Date.now();
        // Keep the lock order stable when callers list their rules in different orders.
        const windows = parsed.data
          .sort((a, b) =>
            a.key === b.key ? a.windowMs - b.windowMs : a.key < b.key ? -1 : 1,
          )
          .map((item) => ({
            ...item,
            resetAt: now - (now % item.windowMs) + item.windowMs,
          }));
        let until: number | null;
        try {
          until = await options.store.consume(windows);
          if (until === null) return;
          if (!Number.isSafeInteger(until) || until <= now)
            throw new RangeError("Invalid rate limit reset.");
        } catch (cause) {
          throw new AgentError(
            "RATE_LIMIT_STORE_UNAVAILABLE",
            503,
            "Request limits are unavailable.",
            { cause },
          );
        }
        throw new AgentError("RATE_LIMITED", 429, "Too many requests.", {
          retryable: true,
          retryAfterSeconds: Math.max(
            1,
            Math.ceil((until - Date.now()) / 1000),
          ),
        });
      },
    },
  };
}
