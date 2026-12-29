import {
  AgentError,
  SERVER_ERROR_STATUS,
  type TurnContext,
  type TurnTrigger,
} from "@dimah-agent/server";

// Apply the same bound to every adapter. Reject strings a driver could
// truncate or replace, and preserve the original spelling of a valid key.
export function isUsageId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 255 &&
    value.trim().length > 0 &&
    !value.includes("\0") &&
    value.isWellFormed()
  );
}

export function isTurnTrigger(value: unknown): value is TurnTrigger {
  return (
    value === "generate" ||
    value === "submit-message" ||
    value === "regenerate-message" ||
    value === "continue"
  );
}

export function assertTurnIds(ctx: TurnContext): void {
  if (!isUsageId(ctx.subject.id)) {
    throw new AgentError(
      "SUBJECT_REQUIRED",
      SERVER_ERROR_STATUS.SUBJECT_REQUIRED,
      "A valid subject id is required.",
    );
  }
  if (!isUsageId(ctx.agent)) {
    throw new AgentError(
      "AGENT_UNKNOWN",
      SERVER_ERROR_STATUS.AGENT_UNKNOWN,
      "The agent name is invalid.",
    );
  }
  if (!isUsageId(ctx.userMessageId)) {
    throw new AgentError(
      "MESSAGE_ID_REQUIRED",
      SERVER_ERROR_STATUS.MESSAGE_ID_REQUIRED,
      "A valid user message id or idempotency key is required.",
    );
  }
  if (!isUsageId(ctx.operationId)) {
    throw new AgentError(
      "OPERATION_ID_REQUIRED",
      SERVER_ERROR_STATUS.OPERATION_ID_REQUIRED,
      "A valid operation ID is required.",
    );
  }
}
