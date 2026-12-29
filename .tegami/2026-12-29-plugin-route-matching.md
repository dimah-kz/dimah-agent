---
packages:
  "@dimah-agent/server": minor
---

### Plugin routes match the methods in Allow

The server uses rou3 1 to select an endpoint and list its allowed HTTP methods. `createAgentEndpoint` infers the handler's `params` from the route pattern.

#### Breaking changes

- **Wildcards.** Replace `/files/*` with `/files/:id` to match a single segment. A bare `*` can now capture several segments in `params["0"]`.
- **Plugin POST routes.** Use `/files/:path+` for one or more segments. Setup rejects POST patterns that can also match the chat route.
- **Parameter types.** Use the names declared in the route and check optional parameters for `undefined`.
