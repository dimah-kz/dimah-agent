import {
  APICallError,
  LoadAPIKeyError,
  LoadSettingError,
  NoSuchModelError,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  RetryError,
} from "ai";
import {
  AgentError,
  agentError,
  isAgentError,
  SERVER_ERROR_STATUS,
} from "../error";
import type { AgentSubject } from "../plugin/types";

export type ErrorPhase =
  | "request"
  | "resolveSubject"
  | "resolveContext"
  | "authorize"
  | "prepareMessages"
  | "admit"
  | "connect"
  | "policy"
  | "beforeProvider"
  | "prepareStep"
  | "toolStart"
  | "toolEnd"
  | "stopWhen"
  | "provider"
  | "chatEnd"
  | "onResult"
  | "settle"
  | "release"
  | "abandon"
  | "close";

export interface AgentErrorEvent<Subject extends AgentSubject = AgentSubject> {
  error: unknown;
  phase: ErrorPhase;
  agent?: string;
  subject?: Subject;
  attemptId?: string;
  pluginId?: string;
}

export type ErrorHandler<Subject extends AgentSubject> = (
  event: AgentErrorEvent<Subject>,
) => void | Promise<void>;

export function reportError<Subject extends AgentSubject>(
  handler: ErrorHandler<Subject> | undefined,
  event: AgentErrorEvent<Subject>,
) {
  if (!handler) return;
  try {
    void Promise.resolve(handler(event)).catch(() => undefined);
  } catch {
    // Observability must never change admission, cleanup or the response.
  }
}

/** One ID from preflight through background stream finalization. */
export class Attempt<Subject extends AgentSubject> {
  readonly id = crypto.randomUUID();
  phase: ErrorPhase = "request";
  subject?: Subject;
  pluginId?: string;
  signal?: AbortSignal;
  agent: string;
  private readonly handler?: ErrorHandler<Subject>;
  constructor(agent: string, handler?: ErrorHandler<Subject>) {
    this.agent = agent;
    this.handler = handler;
  }

  report(error: unknown, phase = this.phase, pluginId?: string) {
    reportError(this.handler, {
      error,
      phase,
      pluginId,
      attemptId: this.id,
      agent: this.agent,
      subject: this.subject,
    });
  }

  async run<T>(turn: () => Promise<T>): Promise<T> {
    try {
      return await turn();
    } catch (error) {
      const failure = this.failure(error);
      this.report(error, this.phase, this.pluginId);
      throw new AgentError(failure.code, failure.status, failure.message, {
        attemptId: this.id,
        retryable: failure.retryable,
        retryAfterSeconds: failure.retryAfterSeconds,
        cause: error,
      });
    }
  }

  private failure(error: unknown) {
    if (this.phase === "onResult")
      return agentError(
        "RESULT_SAVE_FAILED",
        "The job result could not be saved.",
      );
    // A retryable plugin error here must never replay a completed job.
    if (this.phase === "settle")
      return agentError("SETTLEMENT_FAILED", "The turn could not be settled.");
    if (isAgentError(error)) return error;
    if (this.signal?.aborted) {
      return this.signal.reason instanceof DOMException &&
        this.signal.reason.name === "TimeoutError"
        ? agentError("TURN_TIMEOUT", "The turn timed out.")
        : agentError("TURN_ABORTED", "The turn was cancelled.");
    }
    if (this.phase === "provider") {
      const cause = RetryError.isInstance(error) ? error.lastError : error;
      if (
        LoadAPIKeyError.isInstance(cause) ||
        LoadSettingError.isInstance(cause) ||
        NoSuchModelError.isInstance(cause)
      ) {
        return agentError(
          "CONFIGURATION_ERROR",
          "The model is not configured correctly.",
        );
      }
      if (
        NoObjectGeneratedError.isInstance(cause) ||
        NoOutputGeneratedError.isInstance(cause)
      ) {
        // The provider may already have billed this operation.
        return new AgentError(
          "PROVIDER_ERROR",
          SERVER_ERROR_STATUS.PROVIDER_ERROR,
          "The model did not return the requested output.",
          { retryable: false },
        );
      }
      return new AgentError(
        "PROVIDER_ERROR",
        SERVER_ERROR_STATUS.PROVIDER_ERROR,
        "The model call failed.",
        {
          retryable: APICallError.isInstance(cause) ? cause.isRetryable : true,
        },
      );
    }
    if (
      this.phase === "resolveContext" ||
      this.phase === "prepareStep" ||
      this.phase === "stopWhen" ||
      this.phase === "authorize" ||
      this.phase === "prepareMessages" ||
      this.phase === "policy"
    ) {
      return agentError(
        "CONFIGURATION_ERROR",
        "The agent could not prepare the turn.",
      );
    }
    return agentError("INTERNAL_ERROR", "The turn failed.");
  }
}
