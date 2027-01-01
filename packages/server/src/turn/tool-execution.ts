import { createHash } from "node:crypto";
import type {
  OnToolExecutionEndCallback,
  OnToolExecutionStartCallback,
  Tool,
  ToolExecutionStartEvent as SdkStart,
  ToolSet,
} from "ai";
import type { AgentSubject } from "../plugin/types";
import type { Attempt } from "./attempt";
import type { limitTools } from "./tool-limits";
import type {
  AgentDefinition,
  ToolContext,
  ToolExecutionStartEvent,
} from "./types";

/** Reconstruct the receipt inside execute so the app can commit it with the write. */
export function toolReceiptKey(
  turn: Pick<
    ToolContext<AgentSubject, unknown>,
    "subject" | "agent" | "trigger" | "operationId"
  >,
  call: { toolName: string; toolCallId: string },
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        turn.subject.id,
        turn.agent,
        turn.trigger,
        turn.operationId,
        call.toolName,
        call.toolCallId,
      ]),
    )
    .digest("hex");
}

export function toolExecution<S extends AgentSubject, C>(
  agent: AgentDefinition<S, C>,
  turn: ToolContext<S, C>,
  access: ReturnType<typeof limitTools>,
  attempt: Attempt<S>,
  markStarted: () => void,
): {
  tools: ToolSet;
  onToolExecutionStart?: OnToolExecutionStartCallback<ToolSet>;
  onToolExecutionEnd?: OnToolExecutionEndCallback<ToolSet>;
} {
  const { onToolExecutionStart: start, onToolExecutionEnd: end } = agent;
  const observe = !!(start || end);
  if (!observe && !access.claim)
    return { tools: access.tools, onToolExecutionStart: markStarted };

  // SDK callbacks are awaited but their errors are swallowed. Check permission
  // synchronously at execute, preserving the tool's original AsyncIterable.
  type Execution = {
    call: SdkStart["toolCall"];
    event: ToolExecutionStartEvent<S, C>;
    state: "waiting" | "ready" | "running" | "blocked";
  };
  const calls = new Map<string, Execution>();
  const tools = { ...access.tools };
  for (const [name, tool] of Object.entries(access.tools)) {
    if (typeof tool.execute !== "function") continue;
    const execute: NonNullable<Tool["execute"]> = tool.execute;
    const guarded: typeof execute = (input, options) => {
      if (observe) {
        const entry = calls.get(options.toolCallId);
        if (entry?.state !== "ready" || entry.event.toolName !== name)
          throw new Error("The tool execution was not admitted.");
        options.abortSignal?.throwIfAborted();
        entry.state = "running";
      } else if (access.claim?.(name) === false) {
        throw new Error("The tool execution limit for this turn was reached.");
      }
      markStarted();
      return execute.call(tool, input, options);
    };
    tools[name] = { ...tool, execute: guarded };
  }
  if (!observe) return { tools };

  return {
    tools,
    async onToolExecutionStart({ toolCall }) {
      const { toolName, toolCallId } = toolCall;
      if (turn.abortSignal.aborted) return;
      const previous = calls.get(toolCallId);
      if (previous) {
        // Ambiguous parallel IDs must never use another call's permission.
        if (previous.state !== "running") previous.state = "blocked";
        return;
      }
      if (access.claim?.(toolName) === false) return;
      const event = Object.freeze({
        ...turn,
        toolName,
        toolCallId,
        receiptKey: toolReceiptKey(turn, toolCall),
      });
      const entry: Execution = {
        call: toolCall,
        event,
        state: "waiting",
      };
      calls.set(toolCallId, entry);
      try {
        await start?.(event);
        if (entry.state === "waiting") entry.state = "ready";
      } catch (error) {
        attempt.report(error, "toolStart");
      }
    },
    async onToolExecutionEnd({ toolCall, toolOutput, toolExecutionMs }) {
      const entry = calls.get(toolCall.toolCallId);
      if (entry?.call !== toolCall) return;
      calls.delete(toolCall.toolCallId);
      if (entry.state !== "running") return;
      const status =
        toolOutput.type === "tool-result"
          ? "success"
          : turn.abortSignal.aborted
            ? "interrupted"
            : "error";
      try {
        await end?.({ ...entry.event, status, toolExecutionMs });
      } catch (error) {
        attempt.report(error, "toolEnd");
      }
    },
  };
}
