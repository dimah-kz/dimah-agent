import {
  APIError,
  createEndpoint,
  createRouter,
  type Endpoint,
  type RouterConfig,
} from "better-call";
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

  const config = { basePath: options.basePath, openapi: { disabled: true } };
  const allows = allowedMethods(
    options.pluginEndpoints,
    options.agents,
    config,
  );

  const router = createRouter(
    { turn, ...options.pluginEndpoints },
    {
      ...config,
      allowedMediaTypes: ["application/json"],
      routerContext: {
        resolveSubject: options.resolveSubject,
      },
      onRequest: async (request) => {
        if (request.method !== "POST") return;
        // Reject a POST to a read-only endpoint before touching the upload.
        if (
          (await allows("GET", request.url)) &&
          !(await allows("POST", request.url))
        ) {
          return methodError(["GET"]);
        }
        assertJsonContentType(request);
        const body = await readCappedBody(request, options.maxRequestBodySize);
        return new Request(request, { body });
      },
      async onResponse(response, request) {
        if (response.status !== 404 || response.body !== null) return;
        // An endpoint can deliberately return an empty 404.
        const allowed = [];
        if (await allows("GET", request.url)) allowed.push("GET");
        if (await allows("POST", request.url)) allowed.push("POST");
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
        return errorResponse(
          agentError("INTERNAL_ERROR", "The request failed."),
        );
      },
    },
  );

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

// better-call has no public allowedMethods lookup (better-auth/better-call#266).
// Use its own path grammar with body-free markers. Never run app endpoints,
// authentication or schemas just to compute Allow.
function allowedMethods(
  endpoints: Record<string, Endpoint>,
  agents: ReadonlyMap<string, unknown>,
  config: RouterConfig,
) {
  const markers: Record<string, Endpoint> = {
    turn: createEndpoint(
      AGENT_ROUTES.turn.path,
      { method: "POST", disableBody: true },
      async ({ params }) => {
        try {
          if (agents.has(decodeURIComponent(params.agent)))
            return new Response(null, { status: 204 });
        } catch {
          // Invalid escapes do not name a registered agent.
        }
        return new Response(null, { status: 404 });
      },
    ),
  };
  let hasGet = false;
  for (const [key, { path, options }] of Object.entries(endpoints)) {
    const method = options.method;
    if (method !== "GET" && method !== "POST") continue;
    if (method === "GET") hasGet = true;
    markers[key] = createEndpoint(
      path,
      { method, disableBody: true },
      async () => new Response(null, { status: 204 }),
    );
  }
  const lookup = createRouter(markers, config);
  return async (method: "GET" | "POST", url: string) =>
    (method === "POST" || hasGet) &&
    (await lookup.handler(new Request(url, { method }))).status === 204;
}
