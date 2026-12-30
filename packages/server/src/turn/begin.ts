import {
  generateText,
  isStepCount,
  streamText,
  type InferGenerateOutput,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type OutputInterface,
  type PrepareStepFunction,
  type StepResult,
  type StopCondition,
  type ToolSet,
  type UIMessage,
} from "ai";
import type {
  AgentPlugin,
  AgentSubject,
  StepUsage,
  TurnContext,
  TurnTrigger,
} from "../plugin/types";
import type { Attempt } from "./attempt";
import { agentError } from "../error";
import { chatPrompt, prepareChat, type PrepareMessages } from "./messages";
import { chatResponse, type AgentChatOptions } from "./chat";
import { finishHooks } from "./hooks";
import { filterTools, wrapPrepareStep } from "./tools";

export interface AgentDefinition<
  Subject extends AgentSubject = AgentSubject,
  Context = undefined,
> {
  model: LanguageModel;
  instructions?: string;
  /** Tool-loop ceiling. Defaults to 8. The AI SDK default stops after one step. */
  maxSteps?: number;
  /** Additional SDK stop conditions. The step ceiling always applies. */
  stopWhen?: StopCondition<ToolSet> | readonly StopCondition<ToolSet>[];
  /** Provider retries per model call. The SDK defaults to two. */
  maxRetries?: number;
  /** Maximum concurrent tool executions within an SDK step. */
  toolCallConcurrency?: number;
  /** Controls the UI stream and optional server-side message persistence. */
  chat?: AgentChatOptions<Subject, Context>;
  /** Per model step, across both entry points. */
  maxOutputTokens?: number;
  /** Cooperative deadline across the model call and its tool loop. */
  timeoutMs?: number;
  /** Check access before preparing history, reserving credits or opening tools. */
  authorize?: (ctx: {
    subject: Subject;
    context: Context;
    agent: string;
    trigger: TurnTrigger;
    request?: Request;
  }) => boolean | Promise<boolean>;
  /** Chat only. Return trusted history ending in the same user turn. */
  prepareMessages?: PrepareMessages<Subject, Context>;
  connect?: (ctx: {
    subject: Subject;
    context: Context;
    agent: string;
    request?: Request;
  }) => Promise<AgentConnection> | AgentConnection;
  policy?: (ctx: {
    subject: Subject;
    context: Context;
    agent: string;
  }) => Promise<AgentPolicy> | AgentPolicy;
  prepareStep?: PrepareStepFunction<ToolSet>;
}

export interface AgentConnection {
  tools: ToolSet;
  close?: () => Promise<void> | void;
}

export interface AgentPolicy {
  tools: readonly string[];
}

interface BeginInput<Subject extends AgentSubject, Context> {
  attempt: Attempt<Subject>;
  subject: Subject;
  agentName: string;
  context: Context;
  operationId: string;
  agent: AgentDefinition<Subject, Context>;
  plugins: readonly AgentPlugin<Subject, Context>[];
  userMessageId: string;
}

interface StreamInput {
  mode: "stream";
  request: Request;
  messages: UIMessage[];
  trigger: Exclude<TurnTrigger, "generate">;
}

interface GenerateInput<
  Spec extends OutputInterface | undefined = OutputInterface | undefined,
> {
  mode: "generate";
  request?: never;
  prompt: string | ModelMessage[];
  output?: Spec;
  trigger: "generate";
}

export type GenerateOutcome<
  Spec extends OutputInterface | undefined = undefined,
> = {
  attemptId: string;
  text: string;
  usage: LanguageModelUsage;
} & (Spec extends OutputInterface
  ? { output: InferGenerateOutput<Spec> }
  : unknown);

export function begin<Subject extends AgentSubject, Context>(
  input: BeginInput<Subject, Context> & StreamInput,
): Promise<Response>;
export function begin<
  Subject extends AgentSubject,
  Context,
  Spec extends OutputInterface | undefined,
>(
  input: BeginInput<Subject, Context> & GenerateInput<Spec>,
): Promise<GenerateOutcome<Spec>>;
export async function begin<Subject extends AgentSubject, Context>(
  input: BeginInput<Subject, Context> & (StreamInput | GenerateInput),
): Promise<Response | GenerateOutcome<OutputInterface | undefined>> {
  const { agent, attempt } = input;
  const { model } = agent;
  let ctx: TurnContext<Subject, Context> = {
    attemptId: attempt.id,
    source: input.mode === "generate" ? "job" : "chat",
    operationId: input.operationId,
    context: input.context,
    subject: input.subject,
    agent: input.agentName,
    modelId: typeof model === "string" ? model : model.modelId,
    provider: typeof model === "string" ? undefined : model.provider,
    userMessageId: input.userMessageId,
    trigger: input.trigger,
    request: input.request,
  };

  const admitted: AgentPlugin<Subject, Context>[] = [];
  const completed: StepUsage[] = [];
  let started = false;
  let connection: AgentConnection | undefined;
  let finished = false;

  // If generate succeeded, surface its first settlement failure to the job.
  // Streaming and cleanup failures are observable even after a response or denial.
  const finish = async (
    usage?: LanguageModelUsage | null,
    propagate = false,
  ) => {
    if (finished) return;
    finished = true;
    // A deadline reached during settlement or close must not reclassify
    // an earlier failure when Attempt.run receives it after cleanup.
    if (!attempt.signal?.aborted) attempt.signal = undefined;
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
      try {
        await connection?.close?.();
      } catch (error) {
        attempt.report(error, "close");
      }
    }
    if (failure) {
      attempt.phase = phase;
      attempt.pluginId = failure.pluginId;
      throw failure.error;
    }
  };

  try {
    attempt.signal?.throwIfAborted();
    if (agent.authorize !== undefined) {
      attempt.phase = "authorize";
      const allowed: unknown = await agent.authorize({
        subject: input.subject,
        context: input.context,
        agent: input.agentName,
        trigger: input.trigger,
        request: input.request,
      });
      if (allowed !== true) {
        throw agentError("AGENT_FORBIDDEN", "Access to this agent was denied.");
      }
      attempt.signal?.throwIfAborted();
    }
    let messages: UIMessage[] | undefined;
    if (input.mode === "stream") {
      attempt.phase = "prepareMessages";
      const chat = await prepareChat(
        {
          messages: input.messages,
          subject: input.subject,
          context: input.context,
          agent: input.agentName,
          request: input.request,
          trigger: input.trigger,
        },
        agent.prepareMessages,
        input.userMessageId,
        input.operationId,
      );
      messages = chat.messages;
      ctx = { ...ctx, operationId: chat.operationId };
    }

    attempt.phase = "admit";
    for (const plugin of input.plugins) {
      attempt.signal?.throwIfAborted();
      attempt.pluginId = plugin.id;
      await plugin.hooks?.admit?.(ctx);
      admitted.push(plugin);
      attempt.pluginId = undefined;
    }

    attempt.signal?.throwIfAborted();
    attempt.phase = "connect";
    connection = agent.connect
      ? await agent.connect({
          subject: input.subject,
          context: input.context,
          agent: input.agentName,
          request: input.request,
        })
      : { tools: {} };

    attempt.signal?.throwIfAborted();
    attempt.phase = "policy";
    const policy = agent.policy
      ? await agent.policy({
          subject: input.subject,
          context: input.context,
          agent: input.agentName,
        })
      : { tools: [] };
    attempt.signal?.throwIfAborted();
    const tools = filterTools(connection.tools, policy.tools);
    const allow = Object.keys(tools);
    attempt.phase = "prepareMessages";
    const prompt =
      input.mode === "generate"
        ? { prompt: input.prompt }
        : {
            messages: await chatPrompt(
              messages ?? input.messages,
              tools,
              input.trigger,
            ),
          };

    attempt.phase = "beforeProvider";
    for (const plugin of admitted) {
      attempt.signal?.throwIfAborted();
      attempt.pluginId = plugin.id;
      await plugin.hooks?.beforeProvider?.(ctx);
      attempt.pluginId = undefined;
    }
    attempt.signal?.throwIfAborted();
    if (agent.timeoutMs !== undefined) {
      const timeout = AbortSignal.timeout(agent.timeoutMs);
      attempt.signal = attempt.signal
        ? AbortSignal.any([attempt.signal, timeout])
        : timeout;
    }
    // The SDK may fail during preparation before invoking any provider.
    // Approved tool executions may start even earlier than the first model call.
    const markStarted = () => {
      started = true;
    };
    const prepareStep = wrapPrepareStep(
      allow,
      agent.prepareStep,
      agent.maxOutputTokens,
    );
    const stopWhen: StopCondition<ToolSet>[] = [
      isStepCount(agent.maxSteps ?? 8),
    ];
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
    const signal = attempt.signal;
    const settings = {
      ...prompt,
      model,
      instructions: agent.instructions,
      // Incoming chat system messages were rejected before the app hook.
      allowSystemInMessages: input.mode === "stream" && !!agent.prepareMessages,
      tools,
      activeTools: allow,
      onLanguageModelCallStart: markStarted,
      onToolExecutionStart: markStarted,
      prepareStep: async (options: Parameters<typeof prepareStep>[0]) => {
        signal?.throwIfAborted();
        let step;
        try {
          step = await prepareStep(options);
        } catch (error) {
          attempt.phase = "prepareStep";
          throw error;
        }
        signal?.throwIfAborted();
        return step;
      },
      stopWhen,
      maxRetries: agent.maxRetries,
      toolCallConcurrency: agent.toolCallConcurrency,
      maxOutputTokens: agent.maxOutputTokens,
      abortSignal: signal,
      onStepEnd: ({ stepNumber, model, usage }: StepResult<ToolSet>) => {
        completed.push({
          stepNumber,
          modelId: model.modelId,
          provider: model.provider,
          usage,
        });
      },
    };
    attempt.phase = "provider";
    if (input.mode === "generate") {
      const result = await generateText({ ...settings, output: input.output });
      await finish(result.usage, true);
      // Only read the SDK's output getter when requested. A tool-only
      // response without a final text step may legitimately have no output.
      return {
        attemptId: attempt.id,
        text: result.text,
        usage: result.usage,
        ...(input.output && { output: result.output }),
      };
    }

    let reported = false;
    const reportStreamFailure = (error: unknown) => {
      if (!reported) attempt.report(error);
      reported = true;
    };
    const result = streamText({
      ...settings,
      onEnd: (event) => {
        // A failing loop callback can leave the previous step's finish
        // reason and empty totals. Keep the work already reported.
        if (event.finishReason === "error" || attempt.phase !== "provider") {
          return finish(usageFromSteps(completed));
        }
        return finish(event.usage);
      },
      onAbort: (event) => {
        reportStreamFailure(event.reason);
        return finish(usageFromSteps(completed));
      },
      // An error part can precede a final usage event.
      onError: ({ error }) => reportStreamFailure(error),
      onStepError: ({ error }) => reportStreamFailure(error),
    });

    return chatResponse({
      result,
      tools,
      chat: agent.chat,
      ctx,
      messages: messages ?? input.messages,
      attempt,
      reportStreamFailure,
      onDrained: () => finish(usageFromSteps(completed)),
    });
  } catch (error) {
    await finish(usageFromSteps(completed));
    throw error;
  }
}

function usageFromSteps(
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
