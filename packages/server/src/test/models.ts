import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
};

/** Issue one batch of parallel calls per step, then return a text answer. */
export function scriptedModel(batches: string[][], text = "ok") {
  let index = 0;
  function next() {
    const tools = batches[index++];
    const reason = tools ? "tool-calls" : "stop";
    const finish = {
      finishReason: { unified: reason, raw: reason },
      usage,
    } as const;
    const calls = tools?.map((toolName, n) => ({
      type: "tool-call" as const,
      toolName,
      toolCallId: index + "-" + n,
      input: "{}",
    }));
    return { calls, finish };
  }

  return new MockLanguageModelV4({
    doGenerate: async () => {
      const { calls, finish } = next();
      return {
        content: calls ?? [{ type: "text", text }],
        warnings: [],
        ...finish,
      };
    },
    doStream: async () => {
      const { calls, finish } = next();
      return {
        stream: convertArrayToReadableStream([
          { type: "stream-start", warnings: [] },
          ...(calls ?? [
            { type: "text-start" as const, id: "t1" },
            { type: "text-delta" as const, id: "t1", delta: text },
            { type: "text-end" as const, id: "t1" },
          ]),
          { type: "finish", ...finish },
        ]),
      };
    },
  });
}

export function textModel(text: string) {
  return scriptedModel([], text);
}
