import {
  generateText,
  streamText,
  type InferGenerateOutput,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type OutputInterface,
  type PrepareStepFunction,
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
import { finalizer } from "./finalize";
import { usageFromSteps } from "./usage";
import { sdkSettings } from "./settings";
import { setupDeadline, lookup, connectTools } from "./setup";
import { admit, commitAdmission } from "./hooks";

export type SetupContext<S extends AgentSubject, C> = Pick<
  TurnContext<S, C>,
  "subject" | "context" | "agent" | "trigger"
> & { readonly abortSignal: AbortSignal };

/** Operation identity is final only after trusted history has been prepared. */
export type ToolContext<
  S extends AgentSubject = AgentSubject,
  C = undefined,
> = SetupContext<S, C> &
  Pick<
    TurnContext<S, C>,
    "source" | "attemptId" | "userMessageId" | "operationId"
  >;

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
  /** Separate deadline for authorization, admission and tool setup. */
  setupTimeoutMs?: number;
  /** Check access before preparing history, reserving credits or opening tools. */
  authorize?: (
    ctx: SetupContext<Subject, Context> & { request?: Request },
  ) => boolean | Promise<boolean>;
  /** Chat only. Return trusted history ending in the same user turn. */
  prepareMessages?: PrepareMessages<Subject, Context>;
  connect?: (
    ctx: ToolContext<Subject, Context> & { request?: Request },
  ) => Promise<AgentConnection> | AgentConnection;
  policy?: (
    ctx: ToolContext<Subject, Context>,
  ) => Promise<AgentPolicy> | AgentPolicy;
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
  onResult?(
    result: Omit<GenerateOutcome<Spec>, "usage">,
  ): void | PromiseLike<void>;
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
  const caller = attempt.signal;
  const setup = setupDeadline(caller, agent.setupTimeoutMs);
  const abortSignal = setup.signal;
  attempt.signal = abortSignal;
  const ctx = {
    abortSignal,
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
  } satisfies TurnContext<Subject, Context>;

  const admitted: AgentPlugin<Subject, Context>[] = [];
  const completed: StepUsage[] = [];
  const { finish, markStarted, connected } = finalizer(
    attempt,
    ctx,
    admitted,
    completed,
  );
  try {
    attempt.signal?.throwIfAborted();
    const authorize = agent.authorize;
    if (authorize !== undefined) {
      attempt.phase = "authorize";
      const allowed: unknown = await lookup(abortSignal, () =>
        authorize({
          abortSignal,
          subject: input.subject,
          context: input.context,
          agent: input.agentName,
          trigger: input.trigger,
          request: input.request,
        }),
      );
      if (allowed !== true) {
        throw agentError("AGENT_FORBIDDEN", "Access to this agent was denied.");
      }
      attempt.signal?.throwIfAborted();
    }
    let messages: UIMessage[] | undefined;
    if (input.mode === "stream") {
      attempt.phase = "prepareMessages";
      const chat = await lookup(abortSignal, () =>
        prepareChat(
          {
            abortSignal,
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
        ),
      );
      messages = chat.messages;
      ctx.operationId = chat.operationId;
    }

    await admit(input.plugins, admitted, attempt, ctx);
    const tools = await connectTools(agent, attempt, ctx, connected);

    attempt.phase = "prepareMessages";
    const prompt =
      input.mode === "generate"
        ? { prompt: input.prompt }
        : {
            messages: await lookup(abortSignal, () =>
              chatPrompt(messages ?? input.messages, tools, input.trigger),
            ),
          };

    await commitAdmission(admitted, attempt, ctx);
    setup.stop();
    attempt.signal = caller;
    if (agent.timeoutMs !== undefined) {
      const timeout = AbortSignal.timeout(agent.timeoutMs);
      attempt.signal = attempt.signal
        ? AbortSignal.any([attempt.signal, timeout])
        : timeout;
    }
    // The SDK may fail during preparation before invoking any provider.
    // Approved tool executions may start even earlier than the first model call.
    const settings = {
      ...prompt,
      ...sdkSettings({
        agent,
        attempt,
        tools,
        completed,
        markStarted,
        plugins: admitted,
        ctx,
      }),
      allowSystemInMessages: input.mode === "stream" && !!agent.prepareMessages,
    };
    attempt.phase = "provider";
    if (input.mode === "generate") {
      const result = await generateText({ ...settings, output: input.output });
      // Keep mutable billing data out of the app persistence callback.
      let saved = false;
      try {
        const response = {
          attemptId: attempt.id,
          text: result.text,
          ...(input.output && { output: result.output }),
        };
        if (input.onResult) {
          attempt.phase = "onResult";
          await input.onResult({ ...response });
          attempt.phase = "provider";
        }
        saved = true;
        return { ...response, usage: result.usage };
      } finally {
        // Invalid output and failed persistence still incur provider usage.
        await finish(result.usage, saved);
      }
    }

    let reported = false;
    const reportStreamFailure = (error: unknown) => {
      if (!reported) attempt.report(error, attempt.phase, attempt.pluginId);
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
  } finally {
    setup.stop();
  }
}
