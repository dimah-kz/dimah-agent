---
packages:
  "@dimah-agent/server": minor
---

### Plugin routes match the methods in Allow

The server checks allowed methods using the same route patterns as better-call. `createAgentEndpoint` infers the handler's `params` from the route pattern.

#### Breaking changes

- **Wildcards.** Use `/files/:path+` to match nested paths. With `/files/*`, a request for `/files/dir/report` now returns `404` for unsupported methods as well as `GET`.
- **Plugin POST routes.** Use `/files/:path+` for one or more segments. Setup rejects POST patterns that can also match the chat route.
- **Parameter types.** Use the names declared in the route and check optional parameters for `undefined`.
