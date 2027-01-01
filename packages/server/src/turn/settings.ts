import {
  isStepCount,
  type PrepareStepFunction,
  type StepResult,
  type StoppedBy,
  type StopCondition,
  type ToolSet,
} from "ai";
import type {
  AgentPlugin,
  AgentSubject,
  StepUsage,
  TurnContext,
} from "../plugin/types";
import type { Attempt } from "./attempt";
import type { AgentDefinition, StopReason, TurnDetails } from "./types";
import type { limitTools } from "./tool-limits";
import { aggregateUsage } from "./usage";
import { wrapPrepareStep } from "./tools";
import { toolContext } from "./setup";
import { toolExecution } from "./tool-execution";

function stepUsage({
  stepNumber,
  model,
  usage,
}: StepResult<ToolSet>): StepUsage {
  return {
    stepNumber,
    modelId: model.modelId,
    provider: model.provider,
    usage: structuredClone(usage),
  };
}

// SDK steps have getters such as toolCalls. Keep them and the original tool
// outputs, which may be non-cloneable, while isolating the mutable metrics.
function appSteps(steps: StepResult<ToolSet>[]): StepResult<ToolSet>[] {
  return steps.map((step) =>
    Object.assign(
      Object.create(Object.getPrototypeOf(step)) as StepResult<ToolSet>,
      step,
      { usage: structuredClone(step.usage), model: { ...step.model } },
    ),
  );
}

interface SdkOptions<S extends AgentSubject, C> {
  agent: AgentDefinition<S, C>;
  attempt: Attempt<S>;
  access: ReturnType<typeof limitTools>;
  completed: StepUsage[];
  markStarted: () => void;
  plugins: readonly AgentPlugin<S, C>[];
  ctx: TurnContext<S, C> & { abortSignal: AbortSignal };
}

export function sdkSettings<S extends AgentSubject, C>({
  agent,
  attempt,
  access,
  completed,
  markStarted,
  plugins,
  ctx,
}: SdkOptions<S, C>) {
  const { tools, available, blocked } = access;
  const allow = Object.keys(tools);
  const prepare = agent.prepareStep;
  const turn = Object.freeze(
    toolContext(ctx, attempt.signal ?? ctx.abortSignal),
  );
  const prepareStep = wrapPrepareStep(
    allow,
    prepare &&
      ((options) =>
        prepare({ ...options, steps: appSteps(options.steps) }, turn)),
    agent.maxOutputTokens,
    available,
  );

  const maxSteps = agent.maxSteps ?? 8;
  const stopWhen: StopCondition<ToolSet>[] = [isStepCount(maxSteps)];
  const matched: (StopReason | undefined)[] = [];
  if (blocked) stopWhen.push(blocked);

  function observe(reason: StopReason, check: StopCondition<ToolSet>) {
    // The SDK evaluates predicates concurrently. Preserve registration order
    // and never invoke them again to explain a completed turn.
    const index = matched.length;
    matched.push(undefined);
    stopWhen.push(async (options) => {
      try {
        const stop = await check(options);
        if (typeof stop !== "boolean")
          throw new TypeError("Expected a boolean stop decision.");
        if (stop) matched[index] = reason;
        return stop;
      } catch (error) {
        attempt.phase = "stopWhen";
        attempt.pluginId =
          reason.type === "plugin" ? reason.pluginId : undefined;
        throw error;
      }
    });
  }

  const conditions =
    typeof agent.stopWhen === "function"
      ? [agent.stopWhen]
      : (agent.stopWhen ?? []);
  conditions.forEach((condition, index) => {
    observe({ type: "agent", index }, ({ steps }) =>
      condition({ steps: appSteps(steps) }),
    );
  });
  for (const { hooks, id } of plugins) {
    const check = hooks?.stopWhen;
    if (check === undefined) continue;
    observe({ type: "plugin", pluginId: id }, () => {
      const snapshot = structuredClone(completed);
      return check({
        ...ctx,
        steps: snapshot,
        usage: aggregateUsage(snapshot),
        abortSignal: attempt.signal,
      });
    });
  }

  const guardedPrepare: PrepareStepFunction<ToolSet> = async (options) => {
    try {
      turn.abortSignal.throwIfAborted();
      const result = await prepareStep(options);
      turn.abortSignal.throwIfAborted();
      return result;
    } catch (error) {
      attempt.phase = "prepareStep";
      throw error;
    }
  };
  return {
    details(stoppedBy?: StoppedBy): TurnDetails {
      const stepCount = completed.length;
      const stopReasons: StopReason[] = [];
      if (stoppedBy === "stop-condition") {
        if (stepCount === maxSteps) stopReasons.push({ type: "maxSteps" });
        stopReasons.push(
          ...(access.reasons?.() ?? []),
          ...matched.filter((reason) => reason !== undefined),
        );
      }
      return { stepCount, stoppedBy, stopReasons };
    },
    settings: {
      model: agent.model,
      instructions: agent.instructions,
      ...toolExecution(agent, turn, access, attempt, markStarted),
      activeTools: allow,
      onLanguageModelCallStart: markStarted,
      prepareStep: guardedPrepare,
      stopWhen,
      maxRetries: agent.maxRetries,
      toolCallConcurrency: agent.toolCallConcurrency,
      maxOutputTokens: agent.maxOutputTokens,
      abortSignal: attempt.signal,
      onStepEnd: (step: StepResult<ToolSet>) => {
        completed.push(stepUsage(step));
      },
    },
  };
}
