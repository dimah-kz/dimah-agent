import {
  modelMessageSchema,
  validateModelMessages,
  type ModelMessage,
  type OutputInterface,
} from "ai";
import { begin } from "../turn/begin";
import type { AgentDefinition, GenerateOutcome } from "../turn/types";
import { Attempt, type ErrorHandler } from "../turn/attempt";
import { agentError } from "../error";
import type { AgentPlugin, AgentSubject } from "../plugin/types";

export type GenerateInput<
  Subject extends AgentSubject,
  Name extends string = string,
  Context = undefined,
  Spec extends OutputInterface | undefined = OutputInterface | undefined,
> = {
  agent: Name;
  subject: Subject;
  prompt: string | ModelMessage[];
  /** Same role as the user message id. The usage plugin enforces deduplication. */
  idempotencyKey: string;
  abortSignal?: AbortSignal;
  /** Save a structured clone of the validated job result before settlement. */
  onResult?: (
    result: Omit<GenerateOutcome<NoInfer<Spec>>, "usage">,
  ) => void | PromiseLike<void>;
} & ([Context] extends [undefined]
  ? { context?: undefined }
  : { context: Context }) &
  (undefined extends Spec ? { output?: Spec } : { output: Spec });

export type Generate<
  Subject extends AgentSubject,
  Name extends string,
  Context,
> = <Spec extends OutputInterface | undefined = undefined>(
  input: GenerateInput<Subject, Name, Context, Spec>,
) => Promise<GenerateOutcome<Spec>>;

export function createGenerate<Subject extends AgentSubject, Context>(options: {
  requiresContext: boolean;
  agents: ReadonlyMap<string, AgentDefinition<Subject, Context>>;
  plugins: readonly AgentPlugin<Subject, Context>[];
  onError?: ErrorHandler<Subject>;
}): Generate<Subject, string, Context> {
  return async (input) => {
    const attempt = new Attempt(input.agent, options.onError);
    attempt.subject = input.subject;
    attempt.signal = input.abortSignal;
    return attempt.run(async () => {
      const agent = options.agents.get(input.agent);
      if (!agent) {
        throw agentError("AGENT_UNKNOWN", `Unknown agent: ${input.agent}`);
      }
      if (!input.subject?.id) {
        throw agentError("SUBJECT_REQUIRED", "A subject id is required.");
      }
      if (
        typeof input.idempotencyKey !== "string" ||
        !input.idempotencyKey.trim()
      ) {
        throw agentError(
          "MESSAGE_ID_REQUIRED",
          "generate requires an idempotency key.",
        );
      }
      if (options.requiresContext && input.context == null) {
        throw agentError("INVALID_BODY", "The job requires a context.");
      }
      if (input.onResult !== undefined && typeof input.onResult !== "function")
        throw agentError("INVALID_BODY", "Expected an onResult callback.");
      const { prompt } = input;
      if (typeof prompt !== "string" && !validJobHistory(prompt)) {
        throw agentError(
          "INVALID_BODY",
          "Expected a string or a nonempty list of model messages without system roles.",
        );
      }
      return begin({
        attempt,
        subject: input.subject,
        agentName: input.agent,
        agent,
        plugins: options.plugins,
        context: input.context as Context,
        operationId: input.idempotencyKey,
        userMessageId: input.idempotencyKey,
        trigger: "generate",
        prompt,
        output: input.output,
        onResult: input.onResult,
        mode: "generate",
      });
    });
  };
}

function validJobHistory(messages: ModelMessage[]) {
  if (
    !Array.isArray(messages) ||
    messages.length === 0 ||
    messages.some((message) => !modelMessageSchema.safeParse(message).success)
  )
    return false;
  const result = validateModelMessages({
    messages,
    allowSystemMessages: false,
    allowTrailingPendingToolCalls: false,
  });
  if (result.valid) return true;

  // generateText resolves approvals in the final tool message itself.
  // Only those calls can still be waiting for a result at admission.
  const last = messages.at(-1);
  if (last?.role !== "tool") return false;
  const responses = new Set(
    last.content
      .filter((part) => part.type === "tool-approval-response")
      .map((part) => part.approvalId),
  );
  return result.issues.every(({ code, messageIndex, toolCallId }) => {
    if (code !== "missing-tool-result" || messageIndex === undefined)
      return false;
    const message = messages[messageIndex];
    return (
      message?.role === "assistant" &&
      Array.isArray(message.content) &&
      message.content.some(
        (part) =>
          part.type === "tool-approval-request" &&
          part.toolCallId === toolCallId &&
          responses.has(part.approvalId),
      )
    );
  });
}
