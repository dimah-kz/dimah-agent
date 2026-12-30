/** Public JSON fields sent before a chat stream starts. */
export interface AgentErrorBody {
  code: string;
  message: string;
  retryable: boolean;
  attemptId?: string;
  retryAfterSeconds?: number;
}

/** Decode a transport failure without retaining the request or response headers. */
export function parseAgentError(error: unknown): AgentErrorBody | undefined {
  if (!error || typeof error !== "object") return;
  try {
    const body = "responseBody" in error ? error.responseBody : undefined;
    const text = body ?? ("message" in error ? error.message : undefined);
    if (typeof text !== "string") return;
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const { code, message, retryable, attemptId, retryAfterSeconds } =
      value as Record<string, unknown>;
    if (
      typeof code !== "string" ||
      !code.trim() ||
      typeof message !== "string" ||
      typeof retryable !== "boolean" ||
      (attemptId !== undefined &&
        (typeof attemptId !== "string" || !attemptId.trim())) ||
      (retryAfterSeconds !== undefined &&
        (typeof retryAfterSeconds !== "number" ||
          !Number.isSafeInteger(retryAfterSeconds) ||
          retryAfterSeconds < 1))
    )
      return;
    return {
      code,
      message,
      retryable,
      ...(attemptId !== undefined && { attemptId }),
      ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
    };
  } catch {
    return undefined;
  }
}
