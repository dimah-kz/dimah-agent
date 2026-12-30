import {
  isStepCount,
  type PrepareStepFunction,
  type StepResult,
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
import type { AgentDefinition } from "./begin";
import { aggregateUsage } from "./usage";
import { wrapPrepareStep } from "./tools";

function stepUsage({
  stepNumber,
  model,
  usage,
}: StepResult<ToolSet>): StepUsage {
  return {
    stepNumber,
    modelId: model.modelId,
    provider: model.provider,
    usage,
  };
}

interface SdkOptions<S extends AgentSubject, C> {
  agent: AgentDefinition<S, C>;
  attempt: Attempt<S>;
  tools: ToolSet;
  completed: StepUsage[];
  markStarted: () => void;
  plugins: readonly AgentPlugin<S, C>[];
  ctx: TurnContext<S, C>;
}

export function sdkSettings<S extends AgentSubject, C>({
  agent,
  attempt,
  tools,
  completed,
  markStarted,
  plugins,
  ctx,
}: SdkOptions<S, C>) {
  const allow = Object.keys(tools);
  const prepareStep = wrapPrepareStep(
    allow,
    agent.prepareStep,
    agent.maxOutputTokens,
  );
  const stopWhen: StopCondition<ToolSet>[] = [isStepCount(agent.maxSteps ?? 8)];
  const conditions =
    typeof agent.stopWhen === "function"
      ? [agent.stopWhen]
      : (agent.stopWhen ?? []);
  for (const condition of conditions) {
    stopWhen.push(async (options) => {
      try {
        return await condition(options);
      } catch (error) {
        attempt.phase = "stopWhen";
        throw error;
      }
    });
  }
  for (const { hooks, id } of plugins) {
    const check = hooks?.stopWhen;
    if (check === undefined) continue;
    stopWhen.push(async ({ steps }) => {
      try {
        // A preview must not change the provider metrics used for settlement.
        const snapshot = structuredClone(steps.map(stepUsage));
        const stop = await check({
          ...ctx,
          steps: snapshot,
          usage: aggregateUsage(snapshot),
          abortSignal: attempt.signal,
        });
        if (typeof stop !== "boolean")
          throw new TypeError("Expected a boolean stop decision.");
        return stop;
      } catch (error) {
        attempt.phase = "stopWhen";
        attempt.pluginId = id;
        throw error;
      }
    });
  }
  const prepare: PrepareStepFunction<ToolSet> = async (options) => {
    try {
      return await prepareStep(options);
    } catch (error) {
      attempt.phase = "prepareStep";
      throw error;
    }
  };
  return {
    model: agent.model,
    instructions: agent.instructions,
    tools,
    activeTools: allow,
    onLanguageModelCallStart: markStarted,
    onToolExecutionStart: markStarted,
    prepareStep: prepare,
    stopWhen,
    maxRetries: agent.maxRetries,
    toolCallConcurrency: agent.toolCallConcurrency,
    maxOutputTokens: agent.maxOutputTokens,
    abortSignal: attempt.signal,
    onStepEnd: (step: StepResult<ToolSet>) => {
      completed.push(stepUsage(step));
    },
  };
}
