import serverPackage from "../../../../packages/server/package.json";

export const appName = "dimah-agent";
export const packageVersion = serverPackage.version;

export function shareImage(url: string, alt: string) {
  return { url, alt, width: 1200, height: 630, type: "image/png" };
}

export const docsRoute = "/docs";
export const docsImageRoute = "/og/docs";
export const docsContentRoute = "/llms.mdx/docs";
export const blogRoute = "/blog";
export const blogImageRoute = "/og/blog";
export const blogContentRoute = "/llms.mdx/blog";
export const rssRoute = "/rss.xml";

export const siteTagline = "TypeScript backend for AI SDK agents";
export const heroTitle = {
  lead: "One backend for",
  sdk: "AI SDK",
  subject: "agents",
} as const;
export const siteSlogan =
  "Define an agent once. Run it in chat and background jobs.";
export const siteTitle = `${appName} — ${siteTagline}`;
export const siteDescription =
  "Define a Vercel AI SDK agent in TypeScript and run it in streaming chat and background jobs. Set tool permissions on the server and add optional credit limits.";

export const pageBrandKeywords = [appName, "Vercel AI SDK", "TypeScript"];
export const siteKeywords = [
  ...pageBrandKeywords,
  "named agents",
  "AI agent backend",
  "tool permissions",
  "MCP tools",
  "useChat",
  "streaming chat",
  "background jobs",
  "usage-based billing",
  "credit reservations",
];

export const gitConfig = {
  user: "dimah-kz",
  repo: "dimah-agent",
  branch: "main",
  contentRoot: "apps/docs/content",
};

export const xProfileUrl = "https://x.com/dimahkzx";

export const npmPackageUrls = [
  "https://www.npmjs.com/package/@dimah-agent/server",
  "https://www.npmjs.com/package/@dimah-agent/usage",
  "https://www.npmjs.com/package/@dimah-agent/rate-limit",
] as const;

export function githubRepoUrl() {
  return `https://github.com/${gitConfig.user}/${gitConfig.repo}`;
}

export const exampleUrl = `${githubRepoUrl()}/tree/${gitConfig.branch}/examples/with-nextjs`;

export function githubContentUrl(file: string, mode: "view" | "edit") {
  const action = mode === "edit" ? "edit" : "blob";
  return `${githubRepoUrl()}/${action}/${gitConfig.branch}/${gitConfig.contentRoot}/${file}`;
}
