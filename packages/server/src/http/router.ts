import {
  APIError,
  createEndpoint,
  createRouter,
  type Endpoint,
} from "better-call";
import { addRoute, createRouter as createMatcher, findRoute } from "rou3";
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

  // Match plugin patterns with the same router as better-call, without
  // invoking their handlers or reading a body for a disallowed method.
  const methods = createMatcher<string>();
  for (const endpoint of Object.values(options.pluginEndpoints)) {
    if (endpoint.path)
      addRoute(
        methods,
        String(endpoint.options.method),
        endpoint.path,
        endpoint.path,
      );
  }
  function methodError(request: Request) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith(options.basePath + "/")) return;
    const path = pathname.slice(options.basePath.length);
    if (path.includes("//")) return;
    const allowed = ["GET", "POST"].filter((method) => {
      const match = findRoute(methods, method, path);
      if (match && match.data.endsWith("/") === path.endsWith("/")) return true;
      if (method !== "POST" || path.includes("/", 1)) return false;
      try {
        return options.agents.has(decodeURIComponent(path.slice(1)));
      } catch {
        return false;
      }
    });
    if (!allowed.length || allowed.includes(request.method)) return;
    const response = errorResponse(
      agentError(
        "METHOD_NOT_ALLOWED",
        "This route does not accept the request method.",
      ),
    );
    response.headers.set("Allow", allowed.join(", "));
    return response;
  }

  const router = createRouter(
    { turn, ...options.pluginEndpoints },
    {
      basePath: options.basePath,
      allowedMediaTypes: ["application/json"],
      openapi: { disabled: true },
      routerContext: {
        resolveSubject: options.resolveSubject,
      },
      onRequest: async (request) => {
        const denied = methodError(request);
        if (denied) return denied;
        if (request.method !== "POST") return request;
        assertJsonContentType(request);
        const body = await readCappedBody(request, options.maxRequestBodySize);
        return new Request(request, { body });
      },
      onError(error) {
        if (!isAgentError(error) || !error.attemptId) {
          reportError(options.onError, { error, phase: "request" });
        }
        if (isAgentError(error)) return errorResponse(error);
        if (error instanceof APIError && error.statusCode === 400) {
          return errorResponse(
            agentError("INVALID_BODY", "The request body or query is invalid."),
          );
        }
        return errorResponse(
          agentError("INTERNAL_ERROR", "The request failed."),
        );
      },
    },
  );

  return async (request) => {
    const response = await router.handler(request);
    if (response.status === 404 && response.body === null) {
      return errorResponse(
        agentError("ROUTE_NOT_FOUND", "No route matches this request."),
      );
    }
    return response;
  };
}
