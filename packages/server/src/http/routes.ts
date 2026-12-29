import type { Endpoint } from "better-call";
import { addRoute, createRouter, findRoute } from "rou3";

/** HTTP routes the server serves. Plugin routes join this list at startup. */
export const AGENT_ROUTES = {
  turn: { method: "POST", path: "/:agent" },
} as const;

export interface AgentRoute {
  method: string;
  path: string;
}

export function publicRoutes(
  basePath: string,
  pluginRoutes: readonly AgentRoute[] = [],
): AgentRoute[] {
  return [
    {
      method: AGENT_ROUTES.turn.method,
      path: `${basePath}${AGENT_ROUTES.turn.path}`,
    },
    ...pluginRoutes.map((route) => ({
      method: route.method,
      path: `${basePath}${route.path}`,
    })),
  ];
}

// better-auth/better-call#266: the router does not expose allowed methods.
// Index the same endpoints with its matching library without running handlers.
export function createMethodLookup(
  endpoints: Record<string, Endpoint>,
  basePath: string,
  agents: ReadonlyMap<string, unknown>,
) {
  const index = createRouter<string>();
  for (const { path, options } of Object.values(endpoints)) {
    addRoute(index, String(options.method), path, path);
  }
  return (url: string) => {
    const { pathname } = new URL(url);
    if (!pathname.startsWith(basePath + "/")) return [];
    const path = pathname.slice(basePath.length);
    if (path.includes("//")) return [];
    return ["GET", "POST"].filter((method) => {
      const match = findRoute(index, method, path);
      if (!match || match.data.endsWith("/") !== path.endsWith("/"))
        return false;
      if (match.data !== AGENT_ROUTES.turn.path) return true;
      // The chat route matches any name. Advertise only registered agents.
      const name = match.params?.agent;
      if (!name) return false;
      try {
        return agents.has(decodeURIComponent(name));
      } catch {
        return false;
      }
    });
  };
}
