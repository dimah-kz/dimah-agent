import { packageConfig } from "@workspace/tsdown-config";

export default packageConfig({
  entry: ["src/index.ts", "src/drizzle.ts", "src/kysely.ts", "src/testing.ts"],
});
