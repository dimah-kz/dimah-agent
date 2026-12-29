import { safeValidateUIMessages, type UIMessage } from "ai";
import { z } from "zod";
import { isContinuation } from "../turn/messages";
import { agentError } from "../error";

// Validate only the transport envelope here. The SDK owns the message format.
const envelope = z.object({
  messages: z.array(z.unknown()),
  trigger: z
    .enum(["submit-message", "regenerate-message", "resume-stream"])
    .default("submit-message"),
  operationId: z.unknown().optional(),
  messageId: z.unknown().optional(),
});

export interface ChatRequestBody {
  messages: UIMessage[];
  trigger: z.infer<typeof envelope>["trigger"] | "continue";
  operationId?: string;
}

/**
 * The user message id is the `id` of the last `user` message.
 * `body.id` is the chat id. The top-level `messageId` is unset on a normal send.
 */
export function userMessageId(messages: readonly UIMessage[]): string {
  const last = messages.findLast((message) => message.role === "user");
  if (last?.id.trim()) return last.id;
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
  const parsed = envelope.safeParse(body);
  if (!parsed.success)
    throw agentError("INVALID_BODY", "Invalid chat request.");
  const record = parsed.data;
  const { trigger } = record;
  const result = await safeValidateUIMessages({ messages: record.messages });
  if (!result.success) {
    // Preserve the more specific public error for a missing ID.
    const last = record.messages.findLast(
      (part) =>
        typeof part === "object" &&
        part !== null &&
        "role" in part &&
        part.role === "user",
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
    throw agentError("INVALID_BODY", "The request messages are not valid.");
  }
  const messages = result.data;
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
