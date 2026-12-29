import type { FumaDBAdapter } from "fumadb/adapters";
import { prismaAdapter as createPrismaAdapter } from "fumadb/adapters/prisma";
import { assertProvider, type UsageProvider } from "./provider";

// Keep the optional MongoDB driver out of SQL consumers' declarations.
export interface PrismaConfig {
  provider: UsageProvider;
  prisma: unknown;
  relationMode?: "prisma" | "foreign-keys";
}

/** `AgentUsage.client(prismaAdapter({ prisma, provider: "postgresql" }))`. */
export function prismaAdapter(options: PrismaConfig): FumaDBAdapter {
  assertProvider(options.provider);
  const adapter = createPrismaAdapter(options);
  return {
    ...adapter,
    async getSchemaVersion() {
      const prisma = options.prisma as {
        private_dimah_agent_usage_settings: {
          findUnique(query: {
            where: { key: string };
          }): Promise<{ value: string } | null>;
        };
      };
      const stored = await prisma.private_dimah_agent_usage_settings.findUnique(
        { where: { key: "version" } },
      );
      return stored ? stored.value : adapter.getSchemaVersion.call(this);
    },
  };
}
