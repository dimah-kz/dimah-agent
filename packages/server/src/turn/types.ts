import type {
  FinishReason,
  InferGenerateOutput,
  LanguageModel,
  LanguageModelUsage,
  ModelMessage,
  OutputInterface,
  PrepareStepFunction,
  StopCondition,
  StoppedBy,
  ToolSet,
  UIMessage,
} from "ai";
import type {
  AgentPlugin,
  AgentSubject,
  TurnContext,
  TurnTrigger,
} from "../plugin/types";
import type { Attempt } from "./attempt";
import type { AgentChatOptions } from "./chat";
import type { PrepareMessages } from "./messages";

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

/** Server-side identifiers only. Tool inputs, outputs and messages stay in the SDK. */
export type ToolExecutionStartEvent<
  Subject extends AgentSubject = AgentSubject,
  Context = undefined,
> = ToolContext<Subject, Context> & {
  readonly toolName: string;
  readonly toolCallId: string;
  readonly receiptKey: string;
};

export type ToolExecutionEndEvent<
  Subject extends AgentSubject = AgentSubject,
  Context = undefined,
> = ToolExecutionStartEvent<Subject, Context> & {
  readonly status: "success" | "error" | "interrupted";
  readonly toolExecutionMs: number;
};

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
  /** Set to false to make this agent available only through api.generate. */
  chat?: false | AgentChatOptions<Subject, Context>;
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
  /** Awaited after approval and limits. A failure prevents dispatch. */
  onToolExecutionStart?: (
    event: ToolExecutionStartEvent<Subject, Context>,
  ) => void | PromiseLike<void>;
  /** Observe a local execution, including the end of a streamed result. */
  onToolExecutionEnd?: (
    event: ToolExecutionEndEvent<Subject, Context>,
  ) => void | PromiseLike<void>;
  /** Adjust one SDK step using the final, server-resolved turn identity. */
  prepareStep?: (
    options: Parameters<PrepareStepFunction<ToolSet>>[0],
    turn: ToolContext<Subject, Context>,
  ) => ReturnType<PrepareStepFunction<ToolSet>>;
}

export interface AgentConnection {
  tools: ToolSet;
  close?: () => Promise<void> | void;
}

export interface AgentPolicy {
  tools: readonly string[];
  /** Maximum local tool executions across all steps in this attempt. */
  maxToolCalls?: number;
  /** Maximum local executions of each named tool in this attempt. */
  toolLimits?: Readonly<Record<string, number>>;
}

export interface BeginInput<Subject extends AgentSubject, Context> {
  attempt: Attempt<Subject>;
  subject: Subject;
  agentName: string;
  context: Context;
  operationId: string;
  agent: AgentDefinition<Subject, Context>;
  plugins: readonly AgentPlugin<Subject, Context>[];
  userMessageId: string;
}

export interface StreamInput {
  mode: "stream";
  request: Request;
  messages: UIMessage[];
  trigger: Exclude<TurnTrigger, "generate">;
}

export interface GenerateInput<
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

/** Conditions that actually stopped the SDK loop, in configuration order. */
export type StopReason =
  | { type: "maxSteps" }
  | { type: "agent"; index: number }
  | { type: "plugin"; pluginId: string }
  | { type: "maxToolCalls" }
  | { type: "toolLimit"; toolName: string };

export interface TurnDetails {
  /** How the last model call ended. A stream may end before reporting it. */
  finishReason?: FinishReason;
  /** The SDK's overall reason for ending the loop, when reported. */
  stoppedBy?: StoppedBy;
  /** Number of completed model steps, including steps with no usage. */
  stepCount: number;
  stopReasons: readonly StopReason[];
}

export type GenerateOutcome<
  Spec extends OutputInterface | undefined = undefined,
> = TurnDetails & {
  attemptId: string;
  finishReason: FinishReason;
  text: string;
  usage: LanguageModelUsage;
} & (Spec extends OutputInterface
    ? { output: InferGenerateOutput<Spec> }
    : unknown);
