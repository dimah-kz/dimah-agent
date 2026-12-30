import { USAGE_SCHEMA_VERSION, type AgentUsageClient } from "./fuma-db";

/**
 * Initializes or upgrades the usage schema. Needs the Kysely adapter.
 * Postgres and SQLite both work. With Drizzle or Prisma, generate the schema
 * with `runCli` and apply it with that ORM.
 */
export async function migrate(client: AgentUsageClient): Promise<void> {
  const migrator = client.createMigrator();
  const version = await migrator.getVersion();
  if (version === USAGE_SCHEMA_VERSION) return;
  if (version !== undefined && version !== "1.0.0" && version !== "1.1.0") {
    throw new Error(
      `Expected usage schema ${USAGE_SCHEMA_VERSION}, found ${version}.`,
    );
  }
  const migration = await migrator.migrateToLatest();
  await migration.execute();
}
