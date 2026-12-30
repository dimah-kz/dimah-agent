import type { Tool, ToolSet } from "ai";
import { agentError } from "../error";
import type { AgentPolicy, StopReason } from "./types";

/** Counters belong to one admitted attempt. Never mutate a shared tool definition. */
export function limitTools(tools: ToolSet, policy: AgentPolicy) {
  const { maxToolCalls, toolLimits } = policy;
  if (maxToolCalls === undefined && toolLimits === undefined) return { tools };

  let remaining = maxToolCalls === undefined ? Infinity : limit(maxToolCalls);
  const perTool = new Map<string, number>();
  if (toolLimits !== undefined) {
    if (
      !toolLimits ||
      typeof toolLimits !== "object" ||
      (Object.getPrototypeOf(toolLimits) !== Object.prototype &&
        Object.getPrototypeOf(toolLimits) !== null)
    )
      throw agentError(
        "CONFIGURATION_ERROR",
        "Expected a record of tool limits.",
      );
    for (const [name, value] of Object.entries(toolLimits)) {
      if (!policy.tools.includes(name))
        throw agentError(
          "CONFIGURATION_ERROR",
          "A tool limit must name an allowed tool.",
        );
      perTool.set(name, limit(value));
    }
  }

  let blockedTotal = false;
  const blockedNames = new Set<string>();
  const available = (name: string) => remaining > 0 && perTool.get(name) !== 0;

  // Claim both slots synchronously before dispatch, including parallel, approved
  // and streaming calls. Failed executions still consumed their slots.
  function claim(name: string) {
    const left = perTool.get(name);
    if (!available(name)) {
      if (!remaining) blockedTotal = true;
      if (left === 0) blockedNames.add(name);
      // The SDK turns this into a tool error. Let the step report usage.
      throw new Error("The tool execution limit for this turn was reached.");
    }
    remaining--;
    if (left !== undefined) perTool.set(name, left - 1);
  }

  const guarded = { ...tools };
  for (const [name, tool] of Object.entries(tools)) {
    if (maxToolCalls === undefined && !perTool.has(name)) continue;
    if (tool.type === "provider" || typeof tool.execute !== "function")
      throw agentError(
        "CONFIGURATION_ERROR",
        "Tool limits require server-executed tools.",
      );
    const execute: NonNullable<Tool["execute"]> = tool.execute;
    const guardedExecute: typeof execute = (input, options) => {
      claim(name);
      return execute.call(tool, input, options);
    };
    guarded[name] = { ...tool, execute: guardedExecute };
  }
  return {
    tools: guarded,
    available,
    blocked: () => blockedTotal || blockedNames.size > 0,
    reasons(): StopReason[] {
      const reasons: StopReason[] = [];
      if (blockedTotal) reasons.push({ type: "maxToolCalls" });
      for (const toolName of [...blockedNames].sort())
        reasons.push({ type: "toolLimit", toolName });
      return reasons;
    },
  };
}

function limit(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0)
    throw agentError(
      "CONFIGURATION_ERROR",
      "Tool limits must be positive safe integers.",
    );
  return value;
}
