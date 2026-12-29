import { isToolUIPart, validateUIMessages, type UIMessage } from "ai";
import { agentError } from "../error";
import type { AgentSubject, TurnTrigger } from "../plugin/types";

/** Only app-verified history can continue a tool call. Reuse its ID across retries. */
export interface TrustedContinuation {
  messages: UIMessage[];
  operationId: string;
}

type PreparedMessages = UIMessage[] | TrustedContinuation;

interface ChatInput<Subject, Context> {
  messages: UIMessage[];
  subject: Subject;
  context: Context;
  agent: string;
  request: Request;
  trigger: Exclude<TurnTrigger, "generate">;
}

export type PrepareMessages<Subject extends AgentSubject, Context> = (
  input: ChatInput<Subject, Context>,
) => PreparedMessages | Promise<PreparedMessages>;

export function isContinuation(messages: UIMessage[]) {
  const last = messages.at(-1);
  if (last?.role !== "assistant") return false;
  const start = last.parts.findLastIndex((part) => part.type === "step-start");
  return last.parts.some(
    (part, index) =>
      index > start &&
      isToolUIPart(part) &&
      (part.state === "approval-responded" ||
        part.state === "output-available" ||
        part.state === "output-error" ||
        part.state === "output-denied"),
  );
}

function unverified() {
  return agentError(
    "CONTINUATION_FORBIDDEN",
    "The tool continuation was not verified.",
  );
}

/** Bind the key before any admission hook sees it, even if the app mutates its input. */
export async function prepareChat<Subject extends AgentSubject, Context>(
  input: ChatInput<Subject, Context>,
  prepare: PrepareMessages<Subject, Context> | undefined,
  userMessageId: string,
  operationId: string,
) {
  const { trigger } = input;
  const prepared = prepare ? await prepare(input) : input.messages;
  const continuation = Array.isArray(prepared) ? undefined : prepared;
  if (trigger === "continue" && !continuation) throw unverified();
  if (
    continuation &&
    (trigger !== "continue" ||
      typeof continuation.operationId !== "string" ||
      !continuation.operationId.trim())
  ) {
    throw agentError(
      "CONFIGURATION_ERROR",
      "Expected a verified continuation with a stable ID.",
    );
  }
  const messages = prepare
    ? await validateUIMessages({ messages: continuation?.messages ?? prepared })
    : input.messages;
  if (
    messages.findLast((message) => message.role === "user")?.id !==
    userMessageId
  ) {
    throw agentError(
      "CONFIGURATION_ERROR",
      "Prepared messages must preserve the user message ID.",
    );
  }

  if (continuation) {
    if (!isContinuation(messages)) throw unverified();
    return { messages, operationId: continuation.operationId };
  }
  // The SDK can also encode an approval on a completed tool part. Reject
  // those on the trailing assistant message unless the app verified the step.
  const last = messages.at(-1);
  if (
    messages.some((message) =>
      message.parts.some(
        (part) =>
          isToolUIPart(part) &&
          (part.state === "approval-responded" ||
            (message === last && part.approval?.approved != null)),
      ),
    )
  ) {
    throw unverified();
  }
  return { messages, operationId };
}
