import {
  createGenerate,
  type Generate,
  type GenerateInput,
} from "./api/generate";
import { createAgentRouter } from "./http/router";
import { publicRoutes, type AgentRoute } from "./http/routes";
import { applyPlugins } from "./plugin/apply-plugins";
import type { AgentPlugin, AgentSubject, PluginApis } from "./plugin/types";
import { DEFAULT_MAX_REQUEST_BODY_SIZE } from "./http/body";
import type { ErrorHandler } from "./turn/attempt";
import type { AgentDefinition } from "./turn/types";

export interface DimahAgentOptions<
  Subject extends AgentSubject,
  Plugins extends readonly AgentPlugin<Subject, Context>[],
  Name extends string = string,
  Context = undefined,
> {
  resolveSubject: (ctx: {
    request: Request;
  }) => Promise<Subject | null> | Subject | null;
  /** Resolve app-owned HTTP context once. Jobs supply the same type directly. */
  resolveContext?: (input: {
    request: Request;
    subject: Subject;
    agent: Name;
  }) => Context | Promise<Context>;
  agents: Record<Name, AgentDefinition<Subject, Context>>;
  /** The factory runs once, with the subject type inferred from resolveSubject. */
  plugins?: Plugins | ((config: { agentNames: readonly Name[] }) => Plugins);
  /** Server-side only. Reporting failures cannot block a turn. */
  onError?: ErrorHandler<Subject>;
  /** Chat body cap in bytes. Defaults to 1 MiB. */
  maxRequestBodySize?: number;
  /** Path the handler is mounted on. Defaults to `/api/agent`. */
  basePath?: string;
}

export type DimahAgent<
  Subject extends AgentSubject,
  Plugins extends readonly AgentPlugin<Subject, Context>[],
  Name extends string = string,
  Context = undefined,
> = {
  handler: (request: Request) => Promise<Response>;
  api: {
    generate: Generate<Subject, Name, Context>;
  };
  $ERROR_CODES: Record<string, number>;
  /** Routes the handler serves, including `basePath`. */
  routes: readonly AgentRoute[];
} & PluginApis<Plugins>;

export type { GenerateInput };

export function dimahAgent<
  Subject extends AgentSubject,
  const Plugins extends readonly AgentPlugin<Subject, Context>[] =
    readonly AgentPlugin<Subject>[],
  Name extends string = string,
  Context = undefined,
>(
  options: DimahAgentOptions<Subject, Plugins, Name, Context>,
): DimahAgent<Subject, Plugins, Name, Context> {
  if (
    options.resolveContext !== undefined &&
    typeof options.resolveContext !== "function"
  ) {
    throw new TypeError("resolveContext must be a function.");
  }
  const resolveContext = options.resolveContext;
  const definitions: Record<
    string,
    AgentDefinition<Subject, Context>
  > = options.agents;
  const agents = new Map(Object.entries(definitions));
  const configured =
    typeof options.plugins === "function"
      ? options.plugins({ agentNames: [...agents.keys()] as Name[] })
      : (options.plugins ?? []);
  if (!Array.isArray(configured)) {
    throw new TypeError("Expected an array of agent plugins.");
  }
  const plugins: AgentPlugin<Subject, Context>[] = [...configured];
  const applied = applyPlugins(plugins);
  const chatAgents = new Map<string, AgentDefinition<Subject, Context>>();
  for (const [name, agent] of agents) {
    const { chat } = agent;
    if (chat !== false) {
      if (
        chat !== undefined &&
        (!chat || typeof chat !== "object" || Array.isArray(chat))
      )
        throw new TypeError(
          `chat for "${name}" must be false or a chat configuration.`,
        );
      chatAgents.set(name, agent);
    }
    for (const key of [
      "authorize",
      "prepareStep",
      "onToolExecutionStart",
      "onToolExecutionEnd",
    ] as const) {
      if (agent[key] !== undefined && typeof agent[key] !== "function")
        throw new TypeError(`${key} for "${name}" must be a function.`);
    }
    if (agent.stopWhen !== undefined) {
      const conditions = Array.isArray(agent.stopWhen)
        ? agent.stopWhen
        : [agent.stopWhen];
      if (conditions.some((condition) => typeof condition !== "function")) {
        throw new TypeError(
          `stopWhen for "${name}" needs SDK stop conditions.`,
        );
      }
    }
    for (const key of [
      "maxSteps",
      "maxOutputTokens",
      "timeoutMs",
      "setupTimeoutMs",
      "toolCallConcurrency",
      "maxRetries",
    ] as const) {
      const value = agent[key];
      const timeout = key === "timeoutMs" || key === "setupTimeoutMs";
      const minimum = key === "maxRetries" ? 0 : 1;
      if (
        value !== undefined &&
        (!Number.isSafeInteger(value) ||
          value < minimum ||
          (timeout && value > 2_147_483_647))
      ) {
        throw new RangeError(
          `${key} for "${name}" must be a ${minimum ? "positive" : "nonnegative"} integer${timeout ? " up to 2147483647" : ""}.`,
        );
      }
    }
  }
  const maxRequestBodySize =
    options.maxRequestBodySize ?? DEFAULT_MAX_REQUEST_BODY_SIZE;
  if (!Number.isSafeInteger(maxRequestBodySize) || maxRequestBodySize <= 0) {
    throw new Error("maxRequestBodySize must be a positive integer.");
  }
  const basePath = normalizeBasePath(options.basePath ?? "/api/agent");

  return {
    handler: createAgentRouter({
      basePath,
      onError: options.onError,
      resolveSubject: options.resolveSubject,
      resolveContext: resolveContext
        ? (input) => resolveContext({ ...input, agent: input.agent as Name })
        : undefined,
      agents: chatAgents,
      plugins,
      pluginEndpoints: applied.endpoints,
      maxRequestBodySize,
    }),
    routes: publicRoutes(basePath, applied.routes),
    api: {
      generate: createGenerate({
        agents,
        plugins,
        requiresContext: !!options.resolveContext,
        onError: options.onError,
      }),
    },
    $ERROR_CODES: applied.errorCodes,
    ...applied.apis,
  } as DimahAgent<Subject, Plugins, Name, Context>;
}

function normalizeBasePath(basePath: string): string {
  let end = basePath.length;
  while (end > 0 && basePath[end - 1] === "/") end--;
  const path = basePath.slice(0, end);
  if (
    !path.startsWith("/") ||
    path.includes("//") ||
    /[?#\\]/.test(path) ||
    new URL(path, "https://agent.local").pathname !== path
  ) {
    throw new Error('basePath must start with "/" and name a path.');
  }
  return path;
}
