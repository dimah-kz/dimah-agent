import { fumadb, type FumaDBFactory, type InferFumaDB } from "fumadb";
import { usageSchemaV1 } from "./schema/v1";
import { usageSchemaV1_1 } from "./schema/v1-1";
import { usageSchema } from "./schema/schema";

/**
 * FumaDB library for the usage tables. The app builds a client with an adapter
 * from `@dimah-agent/usage/adapters/*` and does not install `fumadb`.
 */
export const AgentUsage: FumaDBFactory<
  [typeof usageSchemaV1, typeof usageSchemaV1_1, typeof usageSchema]
> = fumadb({
  namespace: "dimah_agent_usage",
  schemas: [usageSchemaV1, usageSchemaV1_1, usageSchema],
});

export type AgentUsageClient = InferFumaDB<typeof AgentUsage>;

export const USAGE_SCHEMA_VERSION = usageSchema.version;

export function currentOrm(client: AgentUsageClient) {
  return client.orm(USAGE_SCHEMA_VERSION);
}

export type UsageOrm = ReturnType<typeof currentOrm>;
