import { MockLanguageModelV4 } from "ai/test";

const tokenUsage = {
  inputTokens: {
    total: 4,
    noCache: 4,
    cacheRead: 0,
    cacheWrite: 0,
  },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

type TokenUsage = Awaited<
  ReturnType<MockLanguageModelV4["doGenerate"]>
>["usage"];

export function model(waitFor?: Promise<void>, usage: TokenUsage = tokenUsage) {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text: "ok" }],
      finishReason: { unified: "stop", raw: "stop" },
      usage,
      warnings: [],
    }),
    doStream: async () => {
      await waitFor;
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "t1" });
            controller.enqueue({ type: "text-delta", id: "t1", delta: "ok" });
            controller.enqueue({ type: "text-end", id: "t1" });
            controller.enqueue({
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage,
            });
            controller.close();
          },
        }),
      };
    },
  });
}

export function unreportedModel(input?: number, output?: number) {
  return model(undefined, {
    inputTokens: {
      total: input,
      noCache: undefined,
      cacheRead: undefined,
      cacheWrite: undefined,
    },
    outputTokens: { total: output, text: undefined, reasoning: undefined },
  });
}

export function request(
  messageId: string,
  trigger: "submit-message" | "regenerate-message" = "submit-message",
  operationId = trigger === "regenerate-message" ? "regenerate-1" : undefined,
): Request {
  return new Request("https://app.test/api/agent/support", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      trigger,
      operationId,
      messages: [
        {
          id: messageId,
          role: "user",
          parts: [{ type: "text", text: "hello" }],
        },
      ],
    }),
  });
}
