import { filterActiveTools, type PrepareStepFunction, type ToolSet } from "ai";
import { agentError } from "../error";

/** Keep only the tools the allow-list names and the connection actually returned. */
export function filterTools(tools: ToolSet, allow: readonly string[]): ToolSet {
  // The SDK treats undefined as unrestricted. An invalid app policy must fail closed.
  if (!Array.isArray(allow) || allow.some((name) => typeof name !== "string")) {
    throw agentError(
      "CONFIGURATION_ERROR",
      "The tool policy must return an allow-list.",
    );
  }
  return filterActiveTools({ tools, activeTools: allow });
}

/**
 * Intersect the allow-list on every step. `prepareStep` can turn a tool back
 * on, so filtering the tool object once is not enough.
 */
export function wrapPrepareStep(
  allow: readonly string[],
  prepareStep: PrepareStepFunction<ToolSet> | undefined,
  maxOutputTokens?: number,
  available?: (name: string) => boolean,
): PrepareStepFunction<ToolSet> {
  const allowed = new Set(allow);
  return async (options) => {
    const next = (prepareStep ? await prepareStep(options) : {}) ?? {};
    const activeTools = (next.activeTools ?? allow).filter(
      (name) => allowed.has(name) && (!available || available(name)),
    );
    const step = { ...next, activeTools };
    if (
      (typeof step.toolChoice === "object" &&
        !activeTools.includes(step.toolChoice.toolName)) ||
      (activeTools.length === 0 && step.toolChoice === "required")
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
