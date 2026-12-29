import {
  createEndpoint,
  type Endpoint,
  type StandardSchemaV1,
} from "better-call";
import type { InferRouteParams } from "rou3";
import { agentError } from "../error";
import type { AgentSubject, PluginEndpointContext } from "../plugin/types";

export type AgentEndpointMethod = "GET" | "POST";

export interface AgentEndpointOptions {
  method: AgentEndpointMethod;
  query?: StandardSchemaV1;
  body?: StandardSchemaV1;
}

export interface AgentEndpointContext {
  resolveSubject: (ctx: {
    request: Request;
  }) => Promise<AgentSubject | null> | AgentSubject | null;
}

type ValidatedContext<
  Path extends string,
  Options extends AgentEndpointOptions,
> = Omit<PluginEndpointContext, "query" | "body" | "params"> & {
  params: string extends Path
    ? Record<string, string | undefined>
    : InferRouteParams<Path>;
  query: Options extends { query: infer Schema extends StandardSchemaV1 }
    ? StandardSchemaV1.InferOutput<Schema>
    : Record<string, unknown>;
  body: Options extends {
    method: "POST";
    body: infer Schema extends StandardSchemaV1;
  }
    ? StandardSchemaV1.InferOutput<Schema>
    : unknown;
};

/**
 * Creates a plugin endpoint under `/{pluginId}/`.
 *
 * `GET` reads the query. `POST` reads a JSON body.
 * The subject is resolved before the handler runs.
 */
export function createAgentEndpoint<
  Path extends string,
  Options extends AgentEndpointOptions,
  Result,
>(
  path: Path,
  options: Options,
  handler: (ctx: ValidatedContext<Path, Options>) => Promise<Result> | Result,
): Endpoint {
  if (!path.startsWith("/") || path.includes("//") || path.includes("..")) {
    throw new Error(`Endpoint path must be a single path: ${path}`);
  }

  const endpointOptions =
    options.method === "GET"
      ? {
          method: "GET" as const,
          query: options.query,
          metadata: { agentEndpoint: true },
        }
      : {
          method: "POST" as const,
          query: options.query,
          body: options.body,
          metadata: { agentEndpoint: true },
        };

  return createEndpoint(path, endpointOptions, async (ctx) => {
    const request = ctx.request;
    if (!request) {
      throw agentError("INTERNAL_ERROR", "The route has no request.");
    }
    const runtime = ctx.context as AgentEndpointContext;
    const subject = await runtime.resolveSubject({ request });
    if (!subject?.id) {
      throw agentError("SUBJECT_REQUIRED", "Sign in to call this endpoint.");
    }
    return handler({
      request,
      subject,
      query: ctx.query,
      body: ctx.body,
      params: ctx.params ?? {},
    } as ValidatedContext<Path, Options>);
  });
}
