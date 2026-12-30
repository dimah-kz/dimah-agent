import type { AgentErrorBody } from "./client";

const AGENT_ERROR = Symbol.for("@dimah-agent/server.AgentError");

/** Stable error codes. The HTTP status is part of the contract. */
export const SERVER_ERROR_STATUS = {
  SUBJECT_REQUIRED: 401,
  AGENT_UNKNOWN: 404,
  AGENT_FORBIDDEN: 403,
  ROUTE_NOT_FOUND: 404,
  MESSAGE_ID_REQUIRED: 400,
  OPERATION_ID_REQUIRED: 400,
  CONTINUATION_FORBIDDEN: 403,
  INVALID_BODY: 400,
  REQUEST_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  METHOD_NOT_ALLOWED: 405,
  STREAM_NOT_RESUMABLE: 409,
  PROVIDER_ERROR: 502,
  TURN_TIMEOUT: 504,
  TURN_ABORTED: 408,
  CONFIGURATION_ERROR: 500,
  SETTLEMENT_FAILED: 500,
  RESULT_SAVE_FAILED: 500,
  INTERNAL_ERROR: 500,
} as const;

export type ServerErrorCode = keyof typeof SERVER_ERROR_STATUS;

export class AgentError extends Error {
  readonly code: string;
  readonly status: number;
  readonly attemptId?: string;
  readonly retryable: boolean;
  readonly retryAfterSeconds?: number;

  constructor(
    code: string,
    status: number,
    message?: string,
    options?: ErrorOptions & {
      attemptId?: string;
      retryable?: boolean;
      retryAfterSeconds?: number;
    },
  ) {
    super(message ?? code, options);
    this.name = "AgentError";
    this.code = code;
    this.status = status;
    this.attemptId = options?.attemptId;
    this.retryAfterSeconds = options?.retryAfterSeconds;
    this.retryable =
      options?.retryable ??
      (status === 503 || status === 502 || status === 504);
    Object.defineProperty(this, AGENT_ERROR, { value: true });
  }
}

export function agentError(
  code: ServerErrorCode,
  message?: string,
): AgentError {
  return new AgentError(code, SERVER_ERROR_STATUS[code], message);
}

export function errorResponse(error: AgentError): Response {
  return Response.json(
    {
      code: error.code,
      message: error.message,
      attemptId: error.attemptId,
      retryable: error.retryable,
      retryAfterSeconds: error.retryAfterSeconds,
    } satisfies AgentErrorBody,
    {
      status: error.status,
      headers:
        error.retryAfterSeconds !== undefined
          ? { "Retry-After": String(error.retryAfterSeconds) }
          : undefined,
    },
  );
}

export function isAgentError(error: unknown): error is AgentError {
  return (
    error instanceof AgentError ||
    (typeof error === "object" && error !== null && AGENT_ERROR in error)
  );
}
