import {
  convertToModelMessages,
  validateUIMessages,
  createUIMessageStreamResponse,
  generateText,
  isStepCount,
  streamText,
  toUIMessageStream,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type PrepareStepFunction,
  type StepResult,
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
import { finishHooks } from "./hooks";
import { filterTools, wrapPrepareStep } from "./tools";

export interface AgentDefinition<Subject extends AgentSubject = AgentSubject> {
  model: LanguageModel;
  instructions?: string;
  /** Tool-loop ceiling. Defaults to 8. The AI SDK default stops after one step. */
  maxSteps?: number;
  /** Per model step, across both entry points. */
  maxOutputTokens?: number;
  /** Cooperative deadline across the model call and its tool loop. */
  timeoutMs?: number;
  /** Check access before preparing history, reserving credits or opening tools. */
  authorize?: (ctx: {
    subject: Subject;
    agent: string;
    trigger: TurnTrigger;
    request?: Request;
  }) => boolean | Promise<boolean>;
  /** Chat only. Return trusted history ending in the same user turn. */
  prepareMessages?: (ctx: {
    messages: UIMessage[];
    subject: Subject;
    agent: string;
    request: Request;
    trigger: StreamInput["trigger"];
  }) => UIMessage[] | Promise<UIMessage[]>;
  connect?: (ctx: {
    subject: Subject;
    agent: string;
    request?: Request;
  }) => Promise<AgentConnection> | AgentConnection;
  policy?: (ctx: {
    subject: Subject;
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

interface BeginInput<Subject extends AgentSubject> {
  attempt: Attempt<Subject>;
  subject: Subject;
  agentName: string;
  agent: AgentDefinition<Subject>;
  plugins: readonly AgentPlugin<Subject>[];
  userMessageId: string;
}

interface StreamInput {
  mode: "stream";
  request: Request;
  messages: UIMessage[];
  trigger: Exclude<TurnTrigger, "generate">;
}

interface GenerateInput {
  mode: "generate";
  request?: never;
  prompt: string | ModelMessage[];
  trigger: "generate";
}

export interface GenerateOutcome {
  attemptId: string;
  text: string;
  usage: LanguageModelUsage;
}

export function begin<Subject extends AgentSubject>(
  input: BeginInput<Subject> & StreamInput,
): Promise<Response>;
export function begin<Subject extends AgentSubject>(
  input: BeginInput<Subject> & GenerateInput,
): Promise<GenerateOutcome>;
export async function begin<Subject extends AgentSubject>(
  input: BeginInput<Subject> & (StreamInput | GenerateInput),
): Promise<Response | GenerateOutcome> {
  const { agent, attempt } = input;
  const { model } = agent;
  const ctx: TurnContext<Subject> = {
    attemptId: attempt.id,
    subject: input.subject,
    agent: input.agentName,
    modelId: typeof model === "string" ? model : model.modelId,
    provider: typeof model === "string" ? undefined : model.provider,
    userMessageId: input.userMessageId,
    trigger: input.trigger,
    request: input.request,
  };

  const admitted: AgentPlugin<Subject>[] = [];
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
        agent: input.agentName,
        trigger: input.trigger,
        request: input.request,
      });
      if (allowed !== true) {
        throw agentError("AGENT_FORBIDDEN", "Access to this agent was denied.");
      }
      attempt.signal?.throwIfAborted();
    }
    let messages = input.mode === "stream" ? input.messages : undefined;
    if (input.mode === "stream" && agent.prepareMessages) {
      attempt.phase = "prepareMessages";
      const prepared = await agent.prepareMessages({
        messages: input.messages,
        subject: input.subject,
        agent: input.agentName,
        request: input.request,
        trigger: input.trigger,
      });
      messages = await validateUIMessages({ messages: prepared });
      if (
        messages.findLast(({ role }) => role === "user")?.id !==
        input.userMessageId
      ) {
        throw agentError(
          "CONFIGURATION_ERROR",
          "Prepared messages must preserve the user message ID.",
        );
      }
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
          agent: input.agentName,
          request: input.request,
        })
      : { tools: {} };

    attempt.phase = "policy";
    const policy = agent.policy
      ? await agent.policy({
          subject: input.subject,
          agent: input.agentName,
        })
      : { tools: [] };
    const tools = filterTools(connection.tools, policy.tools);
    const allow = Object.keys(tools);
    attempt.phase = "prepareMessages";
    const prompt =
      input.mode === "generate"
        ? { prompt: input.prompt }
        : {
            messages: await convertToModelMessages(messages ?? input.messages),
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
    const settings = {
      ...prompt,
      model,
      instructions: agent.instructions,
      // Incoming chat system messages were rejected before the app hook.
      allowSystemInMessages: input.mode === "stream" && !!agent.prepareMessages,
      tools,
      activeTools: allow,
      prepareStep: wrapPrepareStep(
        allow,
        agent.prepareStep,
        agent.maxOutputTokens,
      ),
      stopWhen: isStepCount(agent.maxSteps ?? 8),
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
    attempt.phase = "provider";
    started = true;
    if (input.mode === "generate") {
      const result = await generateText(settings);
      await finish(result.usage, true);
      return { attemptId: attempt.id, text: result.text, usage: result.usage };
    }

    let reported = false;
    const reportStreamFailure = (error: unknown) => {
      if (!reported) attempt.report(error, "provider");
      reported = true;
    };
    const result = streamText({
      ...settings,
      onEnd: (event) =>
        finish(
          event.finishReason === "error"
            ? usageFromSteps(completed)
            : event.usage,
        ),
      onAbort: (event) => {
        reportStreamFailure(event.reason);
        return finish(usageFromSteps(completed));
      },
      // An error part can precede a final usage event.
      onError: ({ error }) => reportStreamFailure(error),
      onStepError: ({ error }) => reportStreamFailure(error),
    });

    const response = createUIMessageStreamResponse({
      stream: toUIMessageStream({
        stream: result.stream,
        redactToolErrors: true,
        onError: () => "The turn failed.",
      }),
      headers: { "x-dimah-attempt-id": attempt.id },
    });
    // Keep consuming if the HTTP reader disconnects. An empty or failed
    // stream can close without either onEnd or onAbort.
    void Promise.resolve(result.consumeStream({ onError: reportStreamFailure }))
      .catch(reportStreamFailure)
      .then(() => finish(usageFromSteps(completed)))
      .catch(reportStreamFailure);
    return response;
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
