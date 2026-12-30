import {
  getTableName,
  getTableSchema,
  sql,
  type SQL,
  type Table,
} from "drizzle-orm";
import type { FumaDBAdapter } from "fumadb/adapters";
import {
  drizzleAdapter as createDrizzleAdapter,
  type DrizzleConfig as FumaDrizzleConfig,
} from "fumadb/adapters/drizzle";
import { reportSelect, template, withReports } from "../store/report";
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

// Use the same table objects as FumaDB, including any schema set by pgSchema().
function table(db: unknown, name: string) {
  const relations = (
    db as { _: { relations: Record<string, { table: Table }> } }
  )._.relations;
  const table = relations[name]?.table;
  if (!table) throw new Error(`Missing Drizzle relation for ${name}.`);
  return table;
}

// Kysely migrations store an explicit version row. Drizzle Kit creates an
// empty settings table with the version in the database column default.
// Reading the generated TypeScript default alone would accept a stale database.
async function databaseVersion({ db, provider }: DrizzleConfig) {
  const settings = table(db, "private_dimah_agent_usage_settings");
  const query = sql`select value from ${settings} where "key" = 'version'`;
  if (provider === "sqlite") {
    const sqlite = db as {
      all(
        query: SQL,
      ): Promise<{ value: string | null }[]> | { value: string | null }[];
    };
    const [row] = await sqlite.all(query);
    if (row) return row.value ?? undefined;
    const [column] = await sqlite.all(
      sql`select dflt_value as value from pragma_table_info(${getTableName(settings)}) where name = 'value'`,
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
  const schema = getTableSchema(settings);
  const name = getTableName(settings);
  const regclass =
    schema === undefined
      ? sql`quote_ident(${name}::text)`
      : sql`quote_ident(${schema}::text) || '.' || quote_ident(${name}::text)`;
  const column = await first(sql`select pg_get_expr(d.adbin, d.adrelid) as value
    from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
    where d.adrelid = (${regclass})::regclass and a.attname = 'value'`);
  return column?.value?.match(
    /^'([^']+)'(?:::text|::character varying)?$/,
  )?.[1];
}

/** Pass a Drizzle instance with the generated usage relations. */
export function drizzleAdapter(options: DrizzleConfig): FumaDBAdapter {
  assertProvider(options.provider);
  const client = (options.db as { $client?: SyncSqlite } | undefined)?.$client;
  const sync =
    options.provider === "sqlite" &&
    typeof client?.exec === "function" &&
    typeof client.inTransaction === "boolean"
      ? client
      : undefined;
  const original = createDrizzleAdapter(options);
  const adapter = withReports(
    {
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
    },
    options.provider,
    async (query) => {
      const statement = sql`SELECT ${sql.raw(reportSelect(query.fields))}
        FROM ${table(options.db, "usageHoldBudget")} l
        JOIN ${table(options.db, "usageHold")} h ON h.id = l.hold_id
        WHERE ${sql(template(query.where), ...query.values)}
        GROUP BY h.status, 2`;
      type Rows = Record<string, unknown>[];
      if (options.provider === "sqlite") {
        const sqlite = options.db as { all(query: SQL): Promise<Rows> | Rows };
        const read = async () => sqlite.all(statement);
        return sync ? enqueue(sync, read) : read();
      }
      const pg = options.db as {
        execute(query: SQL): Promise<Rows | { rows: Rows }>;
      };
      const result = await pg.execute(statement);
      return Array.isArray(result) ? result : result.rows;
    },
  );
  if (!sync) return adapter;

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
          enqueue(sync, () => orm.aggregate(table, query)),
        findFirst: (table, query) =>
          enqueue(sync, () => orm.findFirst(table, query)),
        findMany: (table, query) =>
          enqueue(sync, () => orm.findMany(table, query)),
        transaction: (run) =>
          enqueue(sync, async () => {
            sync.exec("BEGIN IMMEDIATE");
            try {
              const result = await run(orm);
              sync.exec("COMMIT");
              return result;
            } catch (error) {
              if (sync.inTransaction) sync.exec("ROLLBACK");
              throw error;
            }
          }),
      };
    },
  };
}
