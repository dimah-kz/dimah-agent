import {
  APIError,
  createEndpoint,
  createRouter,
  type Endpoint,
} from "better-call";
import { reportError, type ErrorHandler } from "../turn/attempt";
import type { AgentDefinition } from "../turn/types";
import { agentError, errorResponse, isAgentError } from "../error";
import type { AgentPlugin, AgentSubject } from "../plugin/types";
import { assertJsonContentType, readCappedBody } from "./body";
import { AGENT_ROUTES, createMethodLookup } from "./routes";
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
      requireRequest: true,
    },
    async (ctx) => {
      const agentName = ctx.params.agent;
      if (!agentName) {
        throw agentError("AGENT_UNKNOWN", "The URL has no agent name.");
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

  const endpoints = { turn, ...options.pluginEndpoints };
  const hasGet = Object.values(options.pluginEndpoints).some(
    (endpoint) => endpoint.options.method === "GET",
  );
  const allowedMethods = createMethodLookup(
    endpoints,
    options.basePath,
    options.agents,
  );
  const router = createRouter(endpoints, {
    basePath: options.basePath,
    openapi: { disabled: true },
    allowedMediaTypes: ["application/json"],
    routerContext: {
      resolveSubject: options.resolveSubject,
    },
    onRequest: async (request) => {
      if (request.method !== "POST") return;
      // Reject a POST to a read-only endpoint before touching the upload.
      if (hasGet) {
        const allowed = allowedMethods(request.url);
        if (allowed.length && !allowed.includes(request.method))
          return methodError(allowed);
      }
      assertJsonContentType(request);
      const body = await readCappedBody(request, options.maxRequestBodySize);
      // Next.js App Router wraps the request in a Proxy. Node rejects that
      // wrapper as a Request input and tries to parse "[object Request]".
      return new Request(request.url, {
        method: request.method,
        headers: request.headers,
        body,
        signal: request.signal,
      });
    },
    onResponse(response, request) {
      if (response.status !== 404 || response.body !== null) return;
      // An endpoint can deliberately return an empty 404.
      const allowed = allowedMethods(request.url);
      if (allowed.includes(request.method)) return;
      if (allowed.length) return methodError(allowed);
      return errorResponse(
        agentError("ROUTE_NOT_FOUND", "No route matches this request."),
      );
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
      return errorResponse(agentError("INTERNAL_ERROR", "The request failed."));
    },
  });

  return router.handler;
}

function methodError(allowed: string[]) {
  const response = errorResponse(
    agentError(
      "METHOD_NOT_ALLOWED",
      "This route does not accept the request method.",
    ),
  );
  response.headers.set("Allow", allowed.join(", "));
  return response;
}
