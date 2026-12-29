import { modelMessageSchema, type ModelMessage } from "ai";
import {
  begin,
  type AgentDefinition,
  type GenerateOutcome,
} from "../turn/begin";
import { Attempt, type ErrorHandler } from "../turn/attempt";
import { agentError } from "../error";
import type { AgentPlugin, AgentSubject } from "../plugin/types";

export type GenerateInput<
  Subject extends AgentSubject,
  Name extends string = string,
  Context = undefined,
> = {
  agent: Name;
  subject: Subject;
  prompt: string | ModelMessage[];
  /** Same role as the user message id. A retry with this key does not spend twice. */
  idempotencyKey: string;
  abortSignal?: AbortSignal;
} & ([Context] extends [undefined]
  ? { context?: undefined }
  : { context: Context });

export function createGenerate<Subject extends AgentSubject, Context>(options: {
  requiresContext: boolean;
  agents: ReadonlyMap<string, AgentDefinition<Subject, Context>>;
  plugins: readonly AgentPlugin<Subject, Context>[];
  onError?: ErrorHandler<Subject>;
}): (
  input: GenerateInput<Subject, string, Context>,
) => Promise<GenerateOutcome> {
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
      // The SDK rejects empty message lists and system roles in prompts.
      // Reject them before a plugin can mark the reservation liable.
      const { prompt } = input;
      if (
        typeof prompt !== "string" &&
        (!Array.isArray(prompt) ||
          !prompt.length ||
          prompt.some(
            (message) =>
              !modelMessageSchema.safeParse(message).success ||
              message.role === "system",
          ))
      ) {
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
        mode: "generate",
      });
    });
  };
}
