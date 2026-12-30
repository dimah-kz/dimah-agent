import type { LanguageModelUsage } from "ai";

export function usageFromSteps(
  steps: readonly { usage: LanguageModelUsage }[],
): LanguageModelUsage | null {
  // A missing count and an explicit zero have different billing semantics.
  function sum(read: (usage: LanguageModelUsage) => number | undefined) {
    let total: number | undefined;
    for (const step of steps) {
      const count = read(step.usage);
      if (count !== undefined) total = (total ?? 0) + count;
    }
    return total;
  }

  const inputTokens = sum((usage) => usage.inputTokens);
  const outputTokens = sum((usage) => usage.outputTokens);
  if (inputTokens === undefined && outputTokens === undefined) return null;
  if (steps.length === 1) return steps[0]?.usage ?? null;
  return {
    inputTokens,
    outputTokens,
    totalTokens: (inputTokens ?? 0) + (outputTokens ?? 0),
    inputTokenDetails: {
      noCacheTokens: sum((usage) => usage.inputTokenDetails.noCacheTokens),
      cacheReadTokens: sum((usage) => usage.inputTokenDetails.cacheReadTokens),
      cacheWriteTokens: sum(
        (usage) => usage.inputTokenDetails.cacheWriteTokens,
      ),
    },
    outputTokenDetails: {
      textTokens: sum((usage) => usage.outputTokenDetails.textTokens),
      reasoningTokens: sum((usage) => usage.outputTokenDetails.reasoningTokens),
    },
  };
}
