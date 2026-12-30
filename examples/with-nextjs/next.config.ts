import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  reactCompiler: true,
  serverExternalPackages: [
    "better-sqlite3",
    "drizzle-orm",
    "better-auth",
    "fumadb",
    "mcp-handler",
    "@modelcontextprotocol/server",
    "@dimah-agent/rate-limit",
    "@dimah-agent/server",
    "@dimah-agent/usage",
  ],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
