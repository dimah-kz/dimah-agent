import type { LanguageModelUsage } from "ai";
import type {
  AgentPlugin,
  AgentSubject,
  StepUsage,
  TurnContext,
} from "../plugin/types";
import type { Attempt } from "./attempt";
import type { AgentConnection } from "./types";
import { finishHooks } from "./hooks";
import { closeConnection } from "./setup";

export type Finish = ReturnType<typeof finalizer>["finish"];

export function finalizer<S extends AgentSubject, C>(
  attempt: Attempt<S>,
  ctx: TurnContext<S, C>,
  admitted: AgentPlugin<S, C>[],
  completed: StepUsage[],
) {
  let started = false;
  let finished = false;
  let connection: AgentConnection | undefined;
  // If generate succeeded, surface its first settlement failure to the job.
  // Streaming and cleanup failures are observable even after a response or denial.
  const finish = async (
    usage?: LanguageModelUsage | null,
    propagate = false,
  ) => {
    if (finished) return;
    finished = true;
    const outcome = usage
      ? { usage, steps: completed }
      : started
        ? "abandon"
        : "release";
    const phase = typeof outcome === "string" ? outcome : "settle";
    let failure: { error: unknown; pluginId: string } | undefined;
    try {
      await finishHooks(admitted, ctx, outcome, (error, pluginId) => {
        if (propagate && !failure) failure = { error, pluginId };
        else attempt.report(error, phase, pluginId);
      });
    } finally {
      await closeConnection(attempt, connection);
    }
    if (failure) {
      attempt.phase = phase;
      attempt.pluginId = failure.pluginId;
      throw failure.error;
    }
  };

  return {
    finish,
    markStarted() {
      started = true;
    },
    connected(value: AgentConnection) {
      connection = value;
    },
  };
}
