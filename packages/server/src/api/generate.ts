import { modelMessageSchema, type ModelMessage } from "ai";
import {
  begin,
  type AgentDefinition,
  type GenerateOutcome,
} from "../turn/begin";
import { Attempt, type ErrorHandler } from "../turn/attempt";
import { agentError } from "../error";
import type { AgentPlugin, AgentSubject } from "../plugin/types";

export interface GenerateInput<
  Subject extends AgentSubject,
  Name extends string = string,
> {
  agent: Name;
  subject: Subject;
  prompt: string | ModelMessage[];
  /** Same role as the user message id. A retry with this key does not spend twice. */
  idempotencyKey: string;
  abortSignal?: AbortSignal;
}

export function createGenerate<Subject extends AgentSubject>(options: {
  agents: ReadonlyMap<string, AgentDefinition<Subject>>;
  plugins: readonly AgentPlugin<Subject>[];
  onError?: ErrorHandler<Subject>;
}): (input: GenerateInput<Subject>) => Promise<GenerateOutcome> {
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
      if (!input.idempotencyKey) {
        throw agentError(
          "MESSAGE_ID_REQUIRED",
          "generate requires an idempotency key.",
        );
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
        userMessageId: input.idempotencyKey,
        trigger: "generate",
        prompt,
        mode: "generate",
      });
    });
  };
}
