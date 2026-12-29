import {
  createEndpoint,
  type Endpoint,
  type InferParam,
  type StandardSchemaV1,
} from "better-call";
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

// better-auth/better-call#267: 1.4.9 treats a named repeat as a separate
// wildcard and keeps modifiers in parameter keys. Only adjust types here.
type InferencePath<Path extends string> =
  Path extends `${infer Segment}/${infer Rest}`
    ? `${InferencePath<Segment>}/${InferencePath<Rest>}`
    : Path extends `:${infer Name}(${string})${infer Suffix}`
      ? InferencePath<`:${Name}${Suffix}`>
      : Path extends `:${infer Name}*`
        ? `:${Name}?`
        : Path;

type EndpointParams<
  Path extends string,
  Params = NonNullable<InferParam<InferencePath<Path>>>,
> = {
  [
    Key in keyof Params as Key extends `${infer Name}${"?" | "+"}` ? Name : Key
  ]: Key extends `${string}?` ? Params[Key] | undefined : Params[Key];
};

type ValidatedContext<
  Path extends string,
  Options extends AgentEndpointOptions,
> = Omit<PluginEndpointContext, "query" | "body" | "params"> & {
  params: EndpointParams<Path>;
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

  const endpointOptions = {
    query: options.query,
    requireRequest: true as const,
    metadata: { agentEndpoint: true },
    ...(options.method === "GET"
      ? { method: "GET" as const }
      : { method: "POST" as const, body: options.body }),
  };

  return createEndpoint(path, endpointOptions, async (ctx) => {
    const { request } = ctx;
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
