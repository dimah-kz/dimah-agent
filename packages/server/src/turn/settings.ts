import {
  isStepCount,
  type PrepareStepFunction,
  type StepResult,
  type StopCondition,
  type ToolSet,
} from "ai";
import type { AgentSubject, StepUsage } from "../plugin/types";
import type { Attempt } from "./attempt";
import type { AgentDefinition } from "./begin";
import { wrapPrepareStep } from "./tools";

export function sdkSettings<S extends AgentSubject, C>(
  agent: AgentDefinition<S, C>,
  attempt: Attempt<S>,
  tools: ToolSet,
  completed: StepUsage[],
  markStarted: () => void,
) {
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
    onStepEnd: ({ stepNumber, model, usage }: StepResult<ToolSet>) => {
      completed.push({
        stepNumber,
        modelId: model.modelId,
        provider: model.provider,
        usage,
      });
    },
  };
}
