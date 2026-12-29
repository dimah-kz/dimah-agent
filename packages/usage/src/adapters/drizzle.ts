import { sql, type SQL } from "drizzle-orm";
import type { FumaDBAdapter } from "fumadb/adapters";
import {
  drizzleAdapter as createDrizzleAdapter,
  type DrizzleConfig as FumaDrizzleConfig,
} from "fumadb/adapters/drizzle";
import { assertProvider, type UsageProvider } from "./provider";

export type DrizzleConfig = Omit<FumaDrizzleConfig, "provider"> & {
  provider: UsageProvider;
};

interface SyncSqlite {
  exec(sql: string): void;
  inTransaction: boolean;
}

const queues = new WeakMap<SyncSqlite, Promise<void>>();

function enqueue<T>(client: SyncSqlite, run: () => Promise<T>): Promise<T> {
  const result = (queues.get(client) ?? Promise.resolve()).then(run);
  queues.set(
    client,
    result.then(
      () => undefined,
      () => undefined,
    ),
  );
  return result;
}

// Kysely migrations store an explicit version row. Drizzle Kit creates an
// empty settings table with the version in the database column default.
// Reading the generated TypeScript default alone would accept a stale database.
async function databaseVersion({ db, provider }: DrizzleConfig) {
  const query = sql`select value from private_dimah_agent_usage_settings where "key" = 'version'`;
  if (provider === "sqlite") {
    const sqlite = db as {
      all(
        query: SQL,
      ): Promise<{ value: string | null }[]> | { value: string | null }[];
    };
    const [row] = await sqlite.all(query);
    if (row) return row.value ?? undefined;
    const [column] = await sqlite.all(
      sql`select dflt_value as value from pragma_table_info('private_dimah_agent_usage_settings') where name = 'value'`,
    );
    return column?.value?.match(/^'([^']+)'$/)?.[1];
  }
  type Rows = { value: string | null }[];
  const pg = db as { execute(query: SQL): Promise<Rows | { rows: Rows }> };
  async function first(statement: SQL) {
    const result = await pg.execute(statement);
    return (Array.isArray(result) ? result : result.rows)[0];
  }
  const row = await first(query);
  if (row) return row.value ?? undefined;
  const column = await first(sql`select pg_get_expr(d.adbin, d.adrelid) as value
    from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
    where d.adrelid = 'private_dimah_agent_usage_settings'::regclass and a.attname = 'value'`);
  return column?.value?.match(
    /^'([^']+)'(?:::text|::character varying)?$/,
  )?.[1];
}

/** Pass a Drizzle instance with the generated usage relations. */
export function drizzleAdapter(options: DrizzleConfig): FumaDBAdapter {
  assertProvider(options.provider);
  const original = createDrizzleAdapter(options);
  const adapter: FumaDBAdapter = {
    ...original,
    async getSchemaVersion() {
      const expected = await original.getSchemaVersion.call(this);
      const stored = await databaseVersion(options);
      if (expected !== stored)
        throw new Error(
          "Generated Drizzle schema differs from the usage database.",
        );
      return stored;
    },
  };
  const client = (options.db as { $client?: SyncSqlite } | undefined)?.$client;
  if (
    options.provider !== "sqlite" ||
    typeof client?.exec !== "function" ||
    typeof client.inTransaction !== "boolean"
  ) {
    return adapter;
  }

  // better-sqlite3 commits its synchronous transaction as soon as the callback
  // returns a Promise. Keep the transaction open through FumaDB's final await.
  // Serialize access across all usage clients sharing this connection.
  return {
    ...adapter,
    createORM(schema) {
      const orm = adapter.createORM.call(this, schema);
      return {
        ...orm,
        aggregate: (table, query) =>
          enqueue(client, () => orm.aggregate(table, query)),
        findFirst: (table, query) =>
          enqueue(client, () => orm.findFirst(table, query)),
        findMany: (table, query) =>
          enqueue(client, () => orm.findMany(table, query)),
        transaction: (run) =>
          enqueue(client, async () => {
            client.exec("BEGIN IMMEDIATE");
            try {
              const result = await run(orm);
              client.exec("COMMIT");
              return result;
            } catch (error) {
              if (client.inTransaction) client.exec("ROLLBACK");
              throw error;
            }
          }),
      };
    },
  };
}
