import {
  convertToModelMessages,
  isToolUIPart,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  lastAssistantMessageIsCompleteWithToolCalls,
  safeValidateUIMessages,
  validateUIMessages,
  type ToolSet,
  type UIMessage,
} from "ai";
import { agentError } from "../error";
import type { SetupContext } from "./begin";
import type { AgentSubject, TurnTrigger } from "../plugin/types";

/** Only app-verified history can continue a tool call. Reuse its ID across retries. */
export interface TrustedContinuation {
  messages: UIMessage[];
  operationId: string;
}

type PreparedMessages = UIMessage[] | TrustedContinuation;

type ChatInput<Subject extends AgentSubject, Context> = SetupContext<
  Subject,
  Context
> & {
  messages: UIMessage[];
  request: Request;
  trigger: Exclude<TurnTrigger, "generate">;
};

export type PrepareMessages<Subject extends AgentSubject, Context> = (
  input: ChatInput<Subject, Context>,
) => PreparedMessages | Promise<PreparedMessages>;

export function isContinuation(messages: UIMessage[]) {
  const last = messages.at(-1);
  if (last?.role !== "assistant") return false;
  const start = last.parts.findLastIndex((part) => part.type === "step-start");
  const tools = last.parts.slice(start + 1).filter(isToolUIPart);
  if (!tools.length) return false;

  if (lastAssistantMessageIsCompleteWithApprovalResponses({ messages }))
    return true;
  // The SDK's client-tool check skips provider-executed parts. Don't let a
  // completed client result mask a pending approval or preliminary output.
  if (
    lastAssistantMessageIsCompleteWithToolCalls({ messages }) &&
    !tools.some(
      (part) =>
        part.state === "approval-requested" ||
        (part.state === "output-available" && part.preliminary),
    )
  )
    return true;
  throw unverified();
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
  // Regeneration must not resubmit a tool step as an ordinary turn.
  if (trigger === "regenerate-message" && isContinuation(messages))
    throw unverified();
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

/** Use the tool schemas and output converters only for app-verified continuations. */
export async function chatPrompt(
  messages: UIMessage[],
  tools: ToolSet,
  trigger: TurnTrigger,
) {
  if (trigger !== "continue") return convertToModelMessages(messages);
  const validated = await safeValidateUIMessages({ messages, tools });
  if (!validated.success) throw unverified();
  return convertToModelMessages(validated.data, { tools });
}
