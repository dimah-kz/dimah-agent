import {
  consumeStream,
  createUIMessageStreamResponse,
  generateId,
  toUIMessageStream,
  type streamText,
  type ToolSet,
  type UIMessage,
  type UIMessageStreamOnEndCallback,
  type UIMessageStreamOptions,
} from "ai";
import type { AgentSubject, TurnContext } from "../plugin/types";
import type { TurnDetails } from "./types";
import type { Attempt } from "./attempt";

type StreamEnd = Parameters<UIMessageStreamOnEndCallback<UIMessage>>[0];

export type ChatEndEvent<
  Subject extends AgentSubject = AgentSubject,
  Context = undefined,
> = Omit<StreamEnd, "messages"> &
  TurnDetails &
  Pick<
    TurnContext<Subject, Context>,
    | "agent"
    | "subject"
    | "context"
    | "attemptId"
    | "operationId"
    | "userMessageId"
  >;

export type AgentChatOptions<
  Subject extends AgentSubject = AgentSubject,
  Context = undefined,
> = Pick<UIMessageStreamOptions<UIMessage>, "sendSources" | "sendReasoning"> & {
  /** Observe the exact assistant message sent to the UI. */
  onEnd?: (event: ChatEndEvent<Subject, Context>) => void | PromiseLike<void>;
};

export function chatResponse<Subject extends AgentSubject, Context>({
  result,
  tools,
  chat,
  messages,
  ctx,
  attempt,
  details,
  reportStreamFailure,
  onDrained,
}: {
  result: Pick<ReturnType<typeof streamText>, "stream" | "consumeStream">;
  tools: ToolSet;
  chat?: AgentChatOptions<Subject, Context>;
  messages: UIMessage[];
  ctx: TurnContext<Subject, Context>;
  attempt: Attempt<Subject>;
  details: () => TurnDetails;
  reportStreamFailure: (error: unknown) => void;
  onDrained: () => Promise<void>;
}): Response {
  const { agent, subject, context, attemptId, userMessageId, operationId } =
    ctx;
  const onEnd = chat?.onEnd;
  return createUIMessageStreamResponse({
    headers: { "x-dimah-attempt-id": attemptId },
    stream: toUIMessageStream({
      stream: result.stream,
      tools,
      sendSources: chat?.sendSources,
      sendReasoning: chat?.sendReasoning,
      redactToolErrors: true,
      onError: () => "The turn failed.",
      // Only a verified continuation may reuse an incoming assistant ID.
      originalMessages: onEnd
        ? ctx.trigger === "continue"
          ? messages
          : []
        : undefined,
      generateMessageId: onEnd ? generateId : undefined,
      onEnd:
        onEnd &&
        (async ({ messages: _history, ...event }) => {
          try {
            await onEnd({
              ...event,
              ...details(),
              agent,
              subject,
              context,
              attemptId,
              userMessageId,
              operationId,
            });
          } catch (error) {
            attempt.report(error, "chatEnd");
          }
        }),
    }),
    // Keep UI persistence running even if the HTTP reader disconnects.
    consumeSseStream: async ({ stream }) => {
      try {
        let failed = false;
        await consumeStream({
          stream,
          onError(error) {
            failed = true;
            reportStreamFailure(error);
          },
        });
        // A tool result can fail SSE encoding while the model is still
        // working. Drain the original SDK result before closing its tools.
        if (failed)
          await result.consumeStream({ onError: reportStreamFailure });
      } catch (error) {
        reportStreamFailure(error);
      } finally {
        await onDrained().catch(reportStreamFailure);
      }
    },
  });
}
