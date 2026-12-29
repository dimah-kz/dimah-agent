import {
  docsRoute,
  githubRepoUrl,
  npmPackageUrls,
  siteDescription,
  xProfileUrl,
} from "./shared";
import { getSiteUrl } from "./site-url";

export const LLM_PAGE_PRIORITY = [
  "/docs",
  "/docs/quickstart",
  "/docs/turn",
  "/docs/agents",
  "/docs/handler",
  "/docs/generate",
  "/docs/tools",
  "/docs/mcp",
  "/docs/plugins",
  "/docs/errors",
  "/docs/usage",
  "/docs/usage/schema",
  "/docs/usage/quote",
  "/docs/usage/holds",
  "/docs/usage/budgets",
  "/docs/usage/history",
] as const;

export const llmMarkdownHeaders = {
  "Content-Type": "text/markdown; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
} as const;

export const llmCorpusHeaders = {
  ...llmMarkdownHeaders,
  "X-Robots-Tag": "noindex",
} as const;

export function markdownPageHeaders(htmlPathname: string) {
  const canonical = new URL(htmlPathname, getSiteUrl().origin).href;

  return {
    ...llmMarkdownHeaders,
    Link: `<${canonical}>; rel="canonical", </llms.txt>; rel="describedby"`,
    Vary: "Accept",
  };
}

export function absolutizeMarkdownUrls(markdown: string, origin: string) {
  return markdown.replaceAll("](/", `](${origin}/`);
}

export function toMarkdownTwinUrls(markdown: string, origin: string) {
  const docsBase = `${origin}${docsRoute}`;

  return markdown.replaceAll(/\[[^\]]+\]\([^)]+\)/g, (full) => {
    const splitAt = full.indexOf("](");
    const title = full.slice(1, splitAt);
    const url = full.slice(splitAt + 2, -1);
    if (!url.startsWith(docsBase)) return full;
    if (/\.(?:md|mdx|txt)$/i.test(url)) return full;
    return `[${title}](${url}.md)`;
  });
}

export function llmDecisionSheet(): string {
  return `# dimah-agent

> ${siteDescription}

The AI SDK runs the model and tool loop. dimah-agent checks access before calling the model. Its server API follows the Better Auth pattern of one instance, an HTTP handler, an in-process API and plugins. Use your app's authentication library.

Use Node.js 24+ with \`@dimah-agent/server\` and \`ai@^7.1.15\`. Install \`@dimah-agent/usage\` at the same version as the server for credit accounting.

- Create one \`dimahAgent()\` instance. Resolve the session in \`resolveSubject\` and check agent access in \`authorize\`. Keep provider keys on the server.
- Point \`DefaultChatTransport\` at \`/api/agent/:agent\` for \`useChat\`. Mount \`agents.handler\` on the server.
- Call \`agents.api.generate\` from jobs with a trusted subject and a stable idempotency key.
- Load tools in \`connect\` and allow names in \`policy\`. Each step respects the allow-list, which defaults to empty.
- With \`usage()\`, quote a hold for all budgets and convert aggregate token usage to credits. Schedule \`agents.usage.releaseExpired()\`.
- Reuse the user message ID for retries. Each chat can contain many turns.
`;
}

export function llmFileLists(origin = getSiteUrl().origin): string {
  return `## Packages

- [@dimah-agent/server](${npmPackageUrls[0]}): instance, handler, generate, allow-list, plugins
- [@dimah-agent/usage](${npmPackageUrls[1]}): credit hold, settlement, schema, adapters

## Resources

- [Full documentation](${origin}/llms-full.txt)
- [GitHub](${githubRepoUrl()})
- [X](${xProfileUrl})
`;
}
