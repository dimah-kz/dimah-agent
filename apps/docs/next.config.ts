import { createMDX } from "fumadocs-mdx/next";
import type { NextConfig } from "next";
import { PRODUCTION_SITE_ORIGIN } from "./src/lib/site-url";

const withMDX = createMDX();

/** Redirect public aliases to the canonical host. */
const alternateHosts = [
  "www.agent.dimah.dev",
  "dimah-agent.vercel.app",
  "dimah-agent-docs.vercel.app",
] as const;

type PermanentRedirect = {
  source: string;
  destination: string;
  permanent: true;
  has: [{ type: "host"; value: string }];
};

function hostRedirect(
  host: string,
  source: string,
  destination: string,
): PermanentRedirect {
  return {
    source,
    destination,
    permanent: true,
    has: [{ type: "host", value: host }],
  };
}

const nextConfig: NextConfig = {
  // Indexable URLs have no trailing slash (`/docs`, not `/docs/`).
  trailingSlash: false,
  // Every docs URL is prerendered (`generateStaticParams` + `ensureStatic =
  // "navigation"`). Partial prefetching only ships the shared shell and streams
  // each article on click, so keep the full static prefetch.
  cacheComponents: true,
  partialPrefetching: false,
  reactCompiler: true,
  // Takumi (share images, icons) loads a native `.node` addon, which can't be bundled.
  serverExternalPackages: ["@takumi-rs/core"],
  experimental: {
    // Native Rust React Compiler inside Turbopack (default bundler in Next 16).
    turbopackRustReactCompiler: true,
  },
  async headers() {
    const cors = { key: "Access-Control-Allow-Origin", value: "*" };
    const describedBy = {
      key: "Link",
      value: '</llms.txt>; rel="describedby"',
    };
    const preview =
      process.env.VERCEL_ENV === "preview" &&
      process.env.VERCEL_GIT_COMMIT_REF !== "main";
    const corpusRobots = { key: "X-Robots-Tag", value: "noindex" };

    return [
      ...(preview
        ? [
            {
              source: "/:path*",
              headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
            },
          ]
        : []),
      { source: "/", headers: [describedBy] },
      { source: "/:section(docs|blog)", headers: [describedBy] },
      // Markdown handlers supply their own Link with both canonical and describedby.
      {
        source: "/:section(docs|blog)/:path((?!.*\\.mdx?$).+)",
        headers: [describedBy],
      },
      { source: "/llms.txt", headers: [cors, corpusRobots] },
      { source: "/llms-full.txt", headers: [cors, corpusRobots] },
    ];
  },
  async rewrites() {
    return [
      { source: "/docs.md", destination: "/llms.mdx/docs" },
      { source: "/docs.mdx", destination: "/llms.mdx/docs" },
      { source: "/docs/:path*.md", destination: "/llms.mdx/docs/:path*" },
      { source: "/docs/:path*.mdx", destination: "/llms.mdx/docs/:path*" },
      { source: "/blog.md", destination: "/llms.mdx/blog" },
      { source: "/blog.mdx", destination: "/llms.mdx/blog" },
      { source: "/blog/:path*.md", destination: "/llms.mdx/blog/:path*" },
      { source: "/blog/:path*.mdx", destination: "/llms.mdx/blog/:path*" },
    ];
  },
  async redirects() {
    return [
      {
        source: "/docs/guides",
        destination: "/docs/quickstart",
        permanent: true,
      },
      {
        source: "/docs/guides/authentication",
        destination: "/docs/quickstart",
        permanent: true,
      },
      { source: "/docs/guides/mcp", destination: "/docs/mcp", permanent: true },
      {
        source: "/docs/guides/credits",
        destination: "/docs/usage",
        permanent: true,
      },
      {
        source: "/docs/guides/jobs",
        destination: "/docs/generate",
        permanent: true,
      },
      { source: "/docs/comparison", destination: "/docs", permanent: true },
      {
        source: "/docs/report-an-issue",
        destination: "/docs",
        permanent: true,
      },
      { source: "/docs/server", destination: "/docs", permanent: true },
      {
        source: "/docs/server/setup",
        destination: "/docs/quickstart",
        permanent: true,
      },
      {
        source: "/docs/server/handler",
        destination: "/docs/handler",
        permanent: true,
      },
      {
        source: "/docs/server/generate",
        destination: "/docs/generate",
        permanent: true,
      },
      {
        source: "/docs/server/agents",
        destination: "/docs/agents",
        permanent: true,
      },
      {
        source: "/docs/server/tools",
        destination: "/docs/tools",
        permanent: true,
      },
      {
        source: "/docs/server/connect",
        destination: "/docs/mcp",
        permanent: true,
      },
      {
        source: "/docs/server/plugins",
        destination: "/docs/plugins",
        permanent: true,
      },
      {
        source: "/docs/server/errors",
        destination: "/docs/errors",
        permanent: true,
      },
      {
        source: "/docs/server/security",
        destination: "/docs",
        permanent: true,
      },
      {
        source: "/docs/usage/setup",
        destination: "/docs/usage",
        permanent: true,
      },
      {
        source: "/docs/usage/adapters",
        destination: "/docs/usage",
        permanent: true,
      },
      ...alternateHosts.flatMap((host) => [
        hostRedirect(host, "/:path+/", `${PRODUCTION_SITE_ORIGIN}/:path+`),
        hostRedirect(host, "/", PRODUCTION_SITE_ORIGIN),
        hostRedirect(host, "/:path+", `${PRODUCTION_SITE_ORIGIN}/:path+`),
      ]),
    ];
  },
};

export default withMDX(nextConfig);
