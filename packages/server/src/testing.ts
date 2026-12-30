import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import type { UIMessage } from "ai";
import { dimahAgent, type DimahAgentOptions } from "./dimah-agent";
import type { AgentPlugin, AgentSubject } from "./plugin/types";
import type { AgentDefinition } from "./turn/types";

function replyModel(text: string) {
  const finish = {
    finishReason: { unified: "stop", raw: "stop" },
    usage: {
      inputTokens: { total: 4, noCache: 4, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    },
  } as const;
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text }],
      warnings: [],
      ...finish,
    }),
    doStream: async () => ({
      stream: convertArrayToReadableStream([
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "t" },
        { type: "text-delta", id: "t", delta: text },
        { type: "text-end", id: "t" },
        { type: "finish", ...finish },
      ]),
    }),
  });
}

/** Exercise a single named agent through the real HTTP and job entry points. */
export function createTestAgent<
  S extends AgentSubject,
  C = undefined,
  const P extends readonly AgentPlugin<S, C>[] = [],
>(
  options: Pick<DimahAgentOptions<S, P, "test", C>, "plugins" | "onError"> & {
    subject: S;
    agent?: Omit<AgentDefinition<S, C>, "model">;
    model?: MockLanguageModelV4;
    reply?: string;
  } & ([C] extends [undefined] ? { context?: undefined } : { context: C }),
) {
  const { subject, context, plugins, onError } = options;
  const model = options.model ?? replyModel(options.reply ?? "ok");
  const agents = dimahAgent<S, P, "test", C>({
    resolveSubject: () => subject,
    resolveContext: context === undefined ? undefined : () => context as C,
    agents: { test: { ...options.agent, model } },
    plugins,
    onError,
  });
  return {
    agents,
    model,
    chat(
      body: {
        messages: UIMessage[];
        trigger?: "submit-message" | "regenerate-message";
        operationId?: string;
        messageId?: string;
      },
      signal?: AbortSignal,
    ) {
      return agents.handler(
        new Request("https://app.test/api/agent/test", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal,
        }),
      );
    },
  };
}
