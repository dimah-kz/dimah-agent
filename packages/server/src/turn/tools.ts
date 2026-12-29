import type { PrepareStepFunction, ToolSet } from "ai";

/** Keep only the tools the allow-list names and the connection actually returned. */
export function filterTools(tools: ToolSet, allow: readonly string[]): ToolSet {
  const allowed = new Set(allow);
  return Object.fromEntries(
    Object.entries(tools).filter(([name]) => allowed.has(name)),
  );
}

/**
 * Intersect the allow-list on every step. `prepareStep` can turn a tool back
 * on, so filtering the tool object once is not enough.
 */
export function wrapPrepareStep(
  allow: readonly string[],
  prepareStep: PrepareStepFunction<ToolSet> | undefined,
  maxOutputTokens?: number,
): PrepareStepFunction<ToolSet> {
  const allowed = new Set(allow);
  return async (options) => {
    const next = (prepareStep ? await prepareStep(options) : {}) ?? {};
    const activeTools = (next.activeTools ?? allow).filter((name) =>
      allowed.has(name),
    );
    const step = { ...next, activeTools };
    if (
      typeof step.toolChoice === "object" &&
      !activeTools.includes(step.toolChoice.toolName)
    ) {
      step.toolChoice = "none";
    }
    if (maxOutputTokens !== undefined) {
      const requested = step.maxOutputTokens;
      step.maxOutputTokens =
        requested !== undefined &&
        Number.isSafeInteger(requested) &&
        requested > 0
          ? Math.min(requested, maxOutputTokens)
          : maxOutputTokens;
    }
    return step;
  };
}
