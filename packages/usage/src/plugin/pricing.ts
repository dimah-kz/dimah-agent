import type {
  AgentSubject,
  SettleContext,
  TurnContext,
} from "@dimah-agent/server";
import { assertCredits } from "../store/credits";
import type { UsageQuote, RecoveryInput } from "../store/ledger";
import { validateTokens } from "./validation";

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

export type PricingOptions<
  Subject extends AgentSubject = AgentSubject,
  Context = unknown,
> = {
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
};

export function createPrice<Subject extends AgentSubject, Context>(
  options: PricingOptions<Subject, Context>,
) {
  const unreported = options.unreportedUsage ?? "hold";
  if (unreported !== "hold" && unreported !== "toCredits") {
    throw new RangeError('unreportedUsage must be "hold" or "toCredits".');
  }
  return async function price(
    ctx: SettleContext<Subject, Context>,
    quote: Pick<UsageQuote, "hold" | "pricingVersion">,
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
        // Pricing must not rewrite a later stop check or a recovery report.
        ...structuredClone({ usage: ctx.usage, steps: ctx.steps }),
      }),
      "toCredits",
    );
  };
}

export function pricingContext<Subject extends AgentSubject, Context>({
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

export function tokenCounts(usage: SettleContext["usage"]) {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.inputTokenDetails.cacheReadTokens,
    cacheWriteTokens: usage.inputTokenDetails.cacheWriteTokens,
    reasoningTokens: usage.outputTokenDetails.reasoningTokens,
  };
}
