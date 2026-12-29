import { validateUIMessages, type UIMessage } from "ai";
import { isContinuation } from "../turn/messages";
import { agentError } from "../error";

export type ChatTrigger =
  "submit-message" | "regenerate-message" | "resume-stream";

export interface ChatRequestBody {
  messages: UIMessage[];
  trigger: ChatTrigger | "continue";
  operationId?: string;
}

/**
 * The user message id is the `id` of the last `user` message.
 * `body.id` is the chat id. The top-level `messageId` is unset on a normal send.
 */
export function userMessageId(messages: readonly UIMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "user") {
      if (!message.id?.trim()) break;
      return message.id;
    }
  }
  throw agentError(
    "MESSAGE_ID_REQUIRED",
    "The request has no user message id.",
  );
}

export async function readChatBody(request: Request): Promise<ChatRequestBody> {
  let body: unknown;
  try {
    body = (await request.json()) as unknown;
  } catch {
    throw agentError("INVALID_BODY", "The request body is not JSON.");
  }
  if (typeof body !== "object" || body === null) {
    throw agentError("INVALID_BODY", "The request body is not an object.");
  }
  const record = body as Record<string, unknown>;
  const trigger = record.trigger;
  if (
    trigger !== undefined &&
    trigger !== "submit-message" &&
    trigger !== "regenerate-message" &&
    trigger !== "resume-stream"
  ) {
    throw agentError("INVALID_BODY", "The request trigger is not recognized.");
  }

  if (Array.isArray(record.messages)) {
    const last: unknown = record.messages.findLast(
      (item: unknown) =>
        !!item &&
        typeof item === "object" &&
        "role" in item &&
        item.role === "user",
    );
    if (
      last &&
      typeof last === "object" &&
      (!("id" in last) || typeof last.id !== "string" || !last.id.trim())
    ) {
      throw agentError(
        "MESSAGE_ID_REQUIRED",
        "The last user message needs an ID.",
      );
    }
  }
  let messages: UIMessage[];
  try {
    messages = await validateUIMessages({ messages: record.messages });
  } catch {
    throw agentError("INVALID_BODY", "The request messages are not valid.");
  }

  if (messages.some((message) => message.role === "system")) {
    throw agentError(
      "INVALID_BODY",
      "System messages are reserved for the server.",
    );
  }

  if (trigger === "regenerate-message") {
    // DefaultChatTransport includes the target ID when regenerate({messageId}) is used.
    const id = record.operationId ?? record.messageId;
    if (typeof id !== "string" || !id.trim()) {
      throw agentError(
        "OPERATION_ID_REQUIRED",
        "Regeneration requires an operation ID or target message ID.",
      );
    }
    return { messages, trigger, operationId: id };
  }
  if (trigger === "resume-stream") return { messages, trigger };
  return {
    messages,
    trigger: isContinuation(messages) ? "continue" : "submit-message",
  };
}
