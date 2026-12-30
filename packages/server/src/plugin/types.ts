import type { LanguageModelUsage } from "ai";
import type { Endpoint } from "better-call";

/** The caller the app resolved. `id` is the only field the library reads. */
export interface AgentSubject {
  id: string;
}

export type TurnTrigger =
  "submit-message" | "regenerate-message" | "continue" | "generate";

/** Shared by every plugin hook for one turn. */
export interface TurnContext<
  Subject extends AgentSubject = AgentSubject,
  Context = unknown,
> {
  /** Unique to this attempt, even when the caller retries the same message. */
  readonly attemptId: string;
  /** Model configured for this turn. A string model has no explicit provider. */
  readonly modelId?: string;
  readonly provider?: string;
  readonly source: "chat" | "job";
  readonly operationId: string;
  readonly context: Context;
  readonly subject: Subject;
  readonly agent: string;
  readonly userMessageId: string;
  readonly trigger: TurnTrigger;
  readonly request?: Request;
  /** Cooperative cancellation for setup hooks. Cleanup must still run. */
  readonly abortSignal?: AbortSignal;
}

/** Pricing data for one completed AI SDK step, without messages or tool results. */
export interface StepUsage {
  readonly stepNumber: number;
  readonly modelId: string;
  readonly provider: string;
  readonly usage: LanguageModelUsage;
}

export interface SettleContext<
  Subject extends AgentSubject = AgentSubject,
  Context = unknown,
> extends TurnContext<Subject, Context> {
  /** Sum of every step. In AI SDK 7.1 this is `usage` on the end event. */
  readonly usage: LanguageModelUsage;
  readonly steps: readonly StepUsage[];
}

/** What a plugin endpoint handler receives after the subject is resolved. */
export interface PluginEndpointContext<
  Subject extends AgentSubject = AgentSubject,
> {
  request: Request;
  subject: Subject;
  query: Record<string, unknown>;
  body: unknown;
  params: Record<string, string>;
}

/**
 * A plugin may admit, settle, or observe a turn, and may add HTTP endpoints.
 * It must not start the model. `api` is mounted on the instance under `id`.
 * Each endpoint path sits under `/{id}/`.
 */
export interface AgentPlugin<
  Subject extends AgentSubject = AgentSubject,
  Context = unknown,
> {
  id: string;
  errorCodes?: Readonly<Record<string, number>>;
  api?: object;
  endpoints?: Readonly<Record<string, Endpoint>>;
  hooks?: {
    /** Runs before the provider. Throw `agentError` to deny the turn. */
    admit?: (ctx: TurnContext<Subject, Context>) => Promise<void> | void;
    /** Runs after tool setup, before the final admission commit. */
    beforeProvider?: (
      ctx: TurnContext<Subject, Context>,
    ) => Promise<void> | void;
    /** Exclusive final admission write, after all beforeProvider checks. */
    commitAdmission?: (
      ctx: TurnContext<Subject, Context>,
    ) => Promise<void> | void;
    /** Stop before another SDK step. Only receives completed step metrics. */
    stopWhen?: (
      ctx: SettleContext<Subject, Context>,
    ) => boolean | PromiseLike<boolean>;
    /** Provider usage arrived. */
    settle?: (ctx: SettleContext<Subject, Context>) => Promise<void> | void;
    /** No provider call or tool execution started. Release anything `admit` reserved. */
    release?: (ctx: TurnContext<Subject, Context>) => Promise<void> | void;
    /**
     * A model call or tool execution started and usage never arrived.
     * A reservation stays charged.
     */
    abandon?: (ctx: TurnContext<Subject, Context>) => Promise<void> | void;
  };
}

type PluginApi<Plugin> = Plugin extends {
  id: infer Id extends string;
  api: infer Api;
}
  ? { [Key in Id]: Api }
  : never;

/** Methods contributed by the installed plugins, keyed by plugin id. */
export type PluginApis<
  Plugins extends readonly { id: string; api?: object }[],
> = UnionToIntersection<PluginApi<Plugins[number]>>;

type UnionToIntersection<Union> = (
  Union extends unknown ? (value: Union) => void : never
) extends (value: infer Intersection) => void
  ? Intersection
  : never;
