import {
  docsRoute,
  exampleUrl,
  githubRepoUrl,
  npmPackageUrls,
  siteDescription,
} from "./shared";
import { getSiteUrl } from "./site-url";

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

  return markdown.replaceAll(
    /\]\(([^)#?]+)([?#][^)]*)?\)/g,
    (link, path: string, suffix = "") => {
      if (path !== docsBase && !path.startsWith(`${docsBase}/`)) return link;
      if (/\.(?:md|mdx|txt)$/i.test(path)) return link;
      return `](${path}.md${suffix})`;
    },
  );
}

export function llmDecisionSheet(): string {
  return `# dimah-agent

> ${siteDescription}

Use Node.js 24+ with \`@dimah-agent/server\` and \`ai@^7.1.15\`. The AI SDK runs the model and tool loop. Your app supplies authentication, provider credentials, and business rules.

## Integration rules

- Create one \`dimahAgent()\` instance on the server. Keep models, keys, and tool definitions there.
- For chat, mount \`agents.handler\` for POST and point \`DefaultChatTransport\` at \`/api/agent/:agent\`. Read the session in \`resolveSubject\`. Verify history and pending approvals in \`prepareMessages\`.
- For jobs, call \`agents.api.generate\` with a trusted \`subject\`, the configured \`context\` if required, a prompt, and a stable \`idempotencyKey\`.
- Use \`authorize\` for access to an agent. Load tools in \`connect\` and return allowed names in \`policy\`. The default allows no tools. Check access to individual records inside each tool.
- Use \`setupTimeoutMs\` for setup and \`timeoutMs\` for generation. Save validated job results with \`onResult\` before settlement.
- For fixed request windows, install \`@dimah-agent/rate-limit\` and respect \`Retry-After\`.
- For credit limits, install \`@dimah-agent/usage\` at the same version as the server. Configure \`quote\`, \`toCredits\`, and \`canReadBudget\`. Schedule \`agents.usage.releaseExpired()\`.
- Retry a submit with the last user message ID, a regeneration or verified continuation with its operation ID, and a job with its job key. Only the usage plugin tracks duplicates. Save generated text in the app.
- Branch on error \`code\` and trace failures with \`attemptId\`. Monitor \`onError\` for failures after streaming begins.
`;
}

export function llmFileLists(origin = getSiteUrl().origin): string {
  return `## Packages

- [@dimah-agent/server](${npmPackageUrls[0]}) — named agents, chat, jobs, tool permissions, and plugins
- [@dimah-agent/usage](${npmPackageUrls[1]}) — credit reservations, pricing, database adapters, and usage history
- [@dimah-agent/rate-limit](${npmPackageUrls[2]}) — request windows shared across chat and jobs

## Resources

- [Full documentation](${origin}/llms-full.txt)
- [GitHub](${githubRepoUrl()})
- [Working Next.js example](${exampleUrl})
`;
}
