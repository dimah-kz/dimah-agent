/// <reference types="node" />
import { createRequire } from "node:module";
import { packageConfig } from "@workspace/tsdown-config";

const { version } = createRequire(import.meta.url)("./package.json") as {
  version: string;
};

export default packageConfig({
  entry: [
    "src/index.ts",
    "src/cli.ts",
    "src/testing.ts",
    "src/adapters/drizzle.ts",
    "src/adapters/kysely.ts",
    "src/adapters/prisma.ts",
  ],
  define: {
    __DIMAH_AGENT_USAGE_VERSION__: JSON.stringify(version),
  },
});
