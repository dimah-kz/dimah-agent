import type { LanguageModelUsage } from "ai";

export function usageFromSteps(
  steps: readonly { usage: LanguageModelUsage }[],
): LanguageModelUsage | null {
  const usage = aggregateUsage(steps);
  return usage.inputTokens === undefined && usage.outputTokens === undefined
    ? null
    : usage;
}

export function aggregateUsage(
  steps: readonly { usage: LanguageModelUsage }[],
): LanguageModelUsage {
  if (steps.length === 1 && steps[0]) return steps[0].usage;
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
  return {
    inputTokens,
    outputTokens,
    totalTokens:
      inputTokens === undefined && outputTokens === undefined
        ? undefined
        : (inputTokens ?? 0) + (outputTokens ?? 0),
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
