import type { FumaDBAdapter } from "fumadb/adapters";
import { prismaAdapter as createPrismaAdapter } from "fumadb/adapters/prisma";
import { reportSelect, template, withReports } from "../store/report";
import { assertProvider, type UsageProvider } from "./provider";

// Keep the optional MongoDB driver out of SQL consumers' declarations.
export interface PrismaConfig {
  provider: UsageProvider;
  prisma: unknown;
  /** Enable PostgreSQL aggregation in the same schema as Prisma Client. */
  reportSchema?: string;
  relationMode?: "prisma" | "foreign-keys";
}

/** `AgentUsage.client(prismaAdapter({ prisma, provider: "postgresql" }))`. */
export function prismaAdapter(options: PrismaConfig): FumaDBAdapter {
  assertProvider(options.provider);
  const adapter = createPrismaAdapter(options);
  const client: FumaDBAdapter = {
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
        {
          where: { key: "version" },
        },
      );
      return stored ? stored.value : adapter.getSchemaVersion.call(this);
    },
  };
  // PrismaPg's schema option scopes models but leaves raw SQL on search_path.
  // Keep reads on the scoped ORM unless the app supplies the matching schema.
  const schema =
    options.provider === "postgresql" ? options.reportSchema : undefined;
  if (options.provider === "postgresql" && schema === undefined) return client;
  // PostgreSQL identifiers cannot be bound as values. Restrict names before
  // quoting them so neither punctuation nor truncation can change the target.
  if (
    schema !== undefined &&
    (typeof schema !== "string" || !/^[\w-]{1,63}$/.test(schema))
  )
    throw new TypeError("Invalid PostgreSQL report schema.");
  const prefix = schema === undefined ? "" : `"${schema}".`;
  return withReports(
    client,
    options.provider,
    (query) => {
      const prisma = options.prisma as {
        $queryRaw(
          sql: TemplateStringsArray,
          ...values: unknown[]
        ): Promise<Record<string, unknown>[]>;
      };
      const statement = template(`SELECT ${reportSelect(query.fields)}
        FROM ${prefix}dimah_agent_usage_hold_budget l
        JOIN ${prefix}dimah_agent_usage_hold h ON h.id = l.hold_id
        WHERE ${query.where} GROUP BY h.status, 2`);
      return prisma.$queryRaw(statement, ...query.values);
    },
    true,
  );
}
