import { openai } from "@ai-sdk/openai";
import { MockLanguageModelV4 } from "ai/test";
import { PARALLEL_SEARCH } from "./session";

interface MockCall {
  prompt: { role: string }[];
  tools?: { type: string; name: string }[];
}

const usage = {
  inputTokens: {
    total: 4,
    noCache: 4,
    cacheRead: 0,
    cacheWrite: 0,
  },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function hasSearchTool(options: MockCall) {
  return (
    options.tools?.some(
      (tool) => tool.type === "function" && tool.name === "search_code",
    ) ?? false
  );
}

function sawToolResult(options: MockCall) {
  return options.prompt.at(-1)?.role === "tool";
}

function textStream(text: string) {
  return new ReadableStream({
    async start(controller) {
      controller.enqueue({ type: "stream-start", warnings: [] });
      controller.enqueue({ type: "text-start", id: "t1" });
      for (const word of text.split(" ")) {
        controller.enqueue({
          type: "text-delta",
          id: "t1",
          delta: `${word} `,
        });
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      controller.enqueue({ type: "text-end", id: "t1" });
      controller.enqueue({
        type: "finish",
        finishReason: { unified: "stop", raw: "stop" },
        usage,
      });
      controller.close();
    },
  });
}

/** Offline stand-in so the example runs without a provider key. */
export function demoModel() {
  return new MockLanguageModelV4({
    doGenerate: async (options) => {
      if (hasSearchTool(options) && !sawToolResult(options)) {
        return {
          content: [
            {
              type: "tool-call",
              toolCallId: "call-1",
              toolName: "search_code",
              input: JSON.stringify({ query: "credit hold" }),
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool-calls" },
          usage,
          warnings: [],
        };
      }
      return {
        content: [
          {
            type: "text",
            text: hasSearchTool(options)
              ? "The repository search found a credit hold."
              : "The customer asked about credit holds. Support explained how a reservation settles against reported usage.",
          },
        ],
        finishReason: { unified: "stop", raw: "stop" },
        usage,
        warnings: [],
      };
    },
    doStream: async (options) => {
      if (hasSearchTool(options) && !sawToolResult(options)) {
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "stream-start", warnings: [] });
              const last = options.prompt.at(-1);
              const parallel =
                last?.role === "user" &&
                last.content.some(
                  (part) =>
                    part.type === "text" && part.text === PARALLEL_SEARCH,
                );
              const queries = parallel
                ? ["credit hold", "settlement"]
                : ["credit hold"];
              for (const query of queries) {
                controller.enqueue({
                  type: "tool-call",
                  toolCallId: crypto.randomUUID(),
                  toolName: "search_code",
                  input: JSON.stringify({ query }),
                });
              }
              controller.enqueue({
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "tool-calls" },
                usage,
              });
              controller.close();
            },
          }),
        };
      }
      return {
        stream: textStream(
          "The support agent searched the repository through MCP. Credits settle from this turn's usage.",
        ),
      };
    },
  });
}

export function exampleModel() {
  return process.env.OPENAI_API_KEY ? openai("gpt-4.1-mini") : demoModel();
}

export function modelLabel() {
  return process.env.OPENAI_API_KEY ? "OpenAI gpt-4.1-mini" : "Local mock";
}
