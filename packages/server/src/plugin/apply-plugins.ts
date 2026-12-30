import type { Endpoint } from "better-call";
import { routesOverlap } from "rou3";
import { AGENT_ROUTES } from "../http/routes";
import { SERVER_ERROR_STATUS } from "../error";
import type { AgentPlugin, AgentSubject } from "./types";

const RESERVED_PLUGIN_IDS = new Set([
  "handler",
  "api",
  "routes",
  "$ERROR_CODES",
]);

const PLUGIN_ID = /^[a-z][a-z0-9-]{0,62}$/;

export interface AppliedPlugins {
  errorCodes: Record<string, number>;
  apis: Record<string, object>;
  endpoints: Record<string, Endpoint>;
  routes: { method: string; path: string }[];
}

/** Merge plugin ids, methods, endpoints, and error codes once, at startup. */
export function applyPlugins<Subject extends AgentSubject, Context>(
  plugins: readonly AgentPlugin<Subject, Context>[],
): AppliedPlugins {
  const errorCodes: Record<string, number> = { ...SERVER_ERROR_STATUS };
  const apis: Record<string, object> = {};
  const endpoints: Record<string, Endpoint> = {};
  const routes: { method: string; path: string }[] = [];
  const seenRoutes = new Set<string>();

  let hasCommit = false;
  for (const plugin of plugins) {
    if (plugin.hooks?.commitAdmission) {
      if (hasCommit) throw new Error("Only one plugin can commit admission.");
      hasCommit = true;
    }
    if (!PLUGIN_ID.test(plugin.id)) {
      throw new Error(
        `Plugin id "${plugin.id}" is invalid. Use a lowercase letter, then letters, digits, or hyphens.`,
      );
    }
    if (apis[plugin.id] || RESERVED_PLUGIN_IDS.has(plugin.id)) {
      throw new Error(`Plugin id is reserved or duplicated: ${plugin.id}`);
    }
    apis[plugin.id] = plugin.api ?? {};
    for (const [code, status] of Object.entries(plugin.errorCodes ?? {})) {
      if (code in errorCodes) {
        throw new Error(`Duplicate error code: ${code}`);
      }
      errorCodes[code] = status;
    }
    collectEndpoints(plugin, endpoints, routes, seenRoutes);
  }

  return { errorCodes, apis, endpoints, routes };
}

function collectEndpoints<Subject extends AgentSubject, Context>(
  plugin: AgentPlugin<Subject, Context>,
  endpoints: Record<string, Endpoint>,
  routes: { method: string; path: string }[],
  seenRoutes: Set<string>,
): void {
  const namespace = `/${plugin.id}`;
  for (const [name, endpoint] of Object.entries(plugin.endpoints ?? {})) {
    const path = endpoint.path;
    if (
      typeof path !== "string" ||
      (path !== namespace && !path.startsWith(`${namespace}/`))
    ) {
      throw new Error(
        `Plugin "${plugin.id}" endpoint "${name}" needs a path under "${namespace}/".`,
      );
    }
    const verb = endpoint.options?.method;
    if (
      endpoint.options?.metadata?.agentEndpoint !== true ||
      (verb !== "GET" && verb !== "POST")
    ) {
      throw new TypeError(
        `Plugin "${plugin.id}" endpoint "${name}" must use createAgentEndpoint.`,
      );
    }
    if (
      verb === AGENT_ROUTES.turn.method &&
      routesOverlap(path, AGENT_ROUTES.turn.path)
    ) {
      throw new Error(
        `Plugin route POST ${path} conflicts with the agent route.`,
      );
    }
    const route = `${verb} ${path}`;
    if (seenRoutes.has(route)) {
      throw new Error(`Duplicate route: ${route}`);
    }
    seenRoutes.add(route);
    endpoints[`${plugin.id}_${name}`] = endpoint;
    routes.push({ method: verb, path });
  }
}
