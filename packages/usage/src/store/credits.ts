import { AgentError } from "@dimah-agent/server";

export const USAGE_ERROR_STATUS = {
  QUOTA_EXCEEDED: 402,
  TOO_MANY_OPEN_HOLDS: 429,
  TURN_IN_PROGRESS: 409,
  TURN_SETTLED: 409,
  STORE_UNAVAILABLE: 503,
  QUOTE_INVALID: 500,
  FORBIDDEN: 403,
} as const;

export type UsageErrorCode = keyof typeof USAGE_ERROR_STATUS;

export function usageError(
  code: UsageErrorCode,
  message?: string,
  cause?: unknown,
): AgentError {
  return new AgentError(code, USAGE_ERROR_STATUS[code], message, {
    cause,
    retryable: code === "TOO_MANY_OPEN_HOLDS" ? true : undefined,
  });
}

export const MAX_OPEN_HOLDS = 2_147_483_647;

/** Explain denials consistently across the test double and conditional SQL writes. */
export function checkCapacity(
  used: number,
  hold: number,
  limit: number,
  openHolds: number,
  cap?: number,
) {
  if (used > limit - hold)
    throw usageError("QUOTA_EXCEEDED", "Not enough credit for this turn.");
  checkOpenHolds(openHolds, cap);
}

/** Check the current count before reserving another slot. */
export function checkOpenHolds(count: number, cap?: number) {
  if (!Number.isInteger(count) || count < 0 || count > MAX_OPEN_HOLDS)
    throw usageError("STORE_UNAVAILABLE", "Invalid open hold count.");
  if (cap !== undefined && count >= cap)
    throw usageError(
      "TOO_MANY_OPEN_HOLDS",
      "Too many turns are open for this budget.",
    );
  if (count === MAX_OPEN_HOLDS)
    throw usageError("STORE_UNAVAILABLE", "The open hold counter is full.");
}

/** Credits are non-negative safe integers. */
export function assertCredits(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw usageError(
      "QUOTE_INVALID",
      `${label} must be a non-negative safe integer.`,
    );
  }
  return value;
}

export function asNumber(value: unknown): number {
  if (
    typeof value === "bigint" ||
    typeof value === "number" ||
    (typeof value === "string" && /^\d+$/.test(value))
  ) {
    const credits = Number(value);
    if (Number.isSafeInteger(credits) && credits >= 0) return credits;
  }
  throw usageError("STORE_UNAVAILABLE", "The stored credit amount is invalid.");
}
