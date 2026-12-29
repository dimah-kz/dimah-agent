import { APIError, createEndpoint, type Endpoint } from "better-call";
import { addRoute, createRouter, findRoute } from "rou3";
import { reportError, type ErrorHandler } from "../turn/attempt";
import type { AgentDefinition } from "../turn/begin";
import { agentError, errorResponse, isAgentError } from "../error";
import type { AgentPlugin, AgentSubject } from "../plugin/types";
import { assertJsonContentType, readCappedBody } from "./body";
import { AGENT_ROUTES } from "./routes";
import { runTurn } from "./turn";

export function createAgentRouter<
  Subject extends AgentSubject,
  Context,
>(options: {
  basePath: string;
  resolveSubject: (ctx: {
    request: Request;
  }) => Promise<Subject | null> | Subject | null;
  resolveContext?: (input: {
    request: Request;
    subject: Subject;
    agent: string;
  }) => Context | Promise<Context>;
  agents: ReadonlyMap<string, AgentDefinition<Subject, Context>>;
  plugins: readonly AgentPlugin<Subject, Context>[];
  pluginEndpoints: Record<string, Endpoint>;
  maxRequestBodySize: number;
  onError?: ErrorHandler<Subject>;
}): (request: Request) => Promise<Response> {
  const turn = createEndpoint(
    AGENT_ROUTES.turn.path,
    {
      method: AGENT_ROUTES.turn.method,
      disableBody: true,
    },
    async (ctx) => {
      const agentName = ctx.params.agent;
      if (!agentName) {
        throw agentError("AGENT_UNKNOWN", "The URL has no agent name.");
      }
      if (!ctx.request) {
        throw agentError("INTERNAL_ERROR", "The route has no request.");
      }
      return runTurn({
        request: ctx.request,
        agentName,
        resolveSubject: options.resolveSubject,
        resolveContext: options.resolveContext,
        agents: options.agents,
        plugins: options.plugins,
        onError: options.onError,
      });
    },
  );

  // Match once per method. better-call's bundled router uses an older
  // wildcard grammar, so invoke the selected better-call endpoint directly.
  const routes = createRouter<Endpoint>();
  addRoute(routes, AGENT_ROUTES.turn.method, turn.path, turn);
  for (const endpoint of Object.values(options.pluginEndpoints)) {
    addRoute(routes, String(endpoint.options.method), endpoint.path, endpoint);
  }

  function match(method: "GET" | "POST", path: string) {
    const route = findRoute(routes, method, path);
    if (route && route.data.path.endsWith("/") === path.endsWith("/"))
      return route;
  }

  function knownAgent(name?: string) {
    try {
      return !!name && options.agents.has(decodeURIComponent(name));
    } catch {
      return false;
    }
  }

  function resolveRoute(method: string, path: string) {
    const get = match("GET", path);
    if (method === "GET" && get) return get;

    const post = match("POST", path);
    // A direct POST to an unknown agent must still authenticate in runTurn.
    // Only registered agents belong in Allow or share a path with a plugin GET.
    if (method === "POST" && post && !get) return post;
    const canPost =
      post && (post.data !== turn || knownAgent(post.params?.agent));
    if (method === "POST" && post && canPost) return post;

    const allowed = [];
    if (get) allowed.push("GET");
    if (canPost) allowed.push("POST");
    if (!allowed.length) return notFound();
    const response = errorResponse(
      agentError(
        "METHOD_NOT_ALLOWED",
        "This route does not accept the request method.",
      ),
    );
    response.headers.set("Allow", allowed.join(", "));
    return response;
  }

  return async (request) => {
    try {
      const url = new URL(request.url);
      if (!url.pathname.startsWith(options.basePath + "/")) return notFound();
      const path = url.pathname.slice(options.basePath.length);
      if (path.includes("//")) return notFound();
      const route = resolveRoute(request.method, path);
      if (route instanceof Response) return route;

      let body: unknown;
      if (request.method === "POST") {
        assertJsonContentType(request);
        const bytes = await readCappedBody(request, options.maxRequestBodySize);
        request = new Request(request, { body: bytes });
        if (!route.data.options.disableBody) {
          try {
            body = await request.json();
          } catch {
            throw agentError("INVALID_BODY", "The request body is not JSON.");
          }
        }
      }
      const response: unknown = await route.data({
        request,
        path,
        headers: request.headers,
        method: request.method,
        params: { ...route.params },
        query: readQuery(url.searchParams),
        body,
        context: { resolveSubject: options.resolveSubject },
        asResponse: true,
      });
      if (!(response instanceof Response)) {
        throw agentError(
          "INTERNAL_ERROR",
          "The endpoint returned an invalid response.",
        );
      }
      return response;
    } catch (error) {
      if (!isAgentError(error) || !error.attemptId) {
        reportError(options.onError, { error, phase: "request" });
      }
      if (isAgentError(error)) return errorResponse(error);
      if (error instanceof APIError && error.statusCode === 400) {
        return errorResponse(
          agentError("INVALID_BODY", "The request body or query is invalid."),
        );
      }
      return errorResponse(agentError("INTERNAL_ERROR", "The request failed."));
    }
  };
}

function notFound() {
  return errorResponse(
    agentError("ROUTE_NOT_FOUND", "No route matches this request."),
  );
}

// Preserve repeated query keys for better-call's Standard Schema validation.
function readQuery(params: URLSearchParams) {
  const values = new Map<string, string | string[]>();
  for (const [key, value] of params) {
    const previous = values.get(key);
    if (Array.isArray(previous)) previous.push(value);
    else values.set(key, previous === undefined ? value : [previous, value]);
  }
  return Object.fromEntries(values);
}
