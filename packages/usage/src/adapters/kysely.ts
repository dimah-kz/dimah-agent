import { sql, type SqlBool } from "kysely";
import { template, withReports } from "../store/report";
import type { KyselyConfig as FumaKyselyConfig } from "fumadb";
import type { FumaDBAdapter } from "fumadb/adapters";
import { kyselyAdapter as createKyselyAdapter } from "fumadb/adapters/kysely";
import { assertProvider, type UsageProvider } from "./provider";

export type KyselyConfig = Omit<FumaKyselyConfig, "provider"> & {
  provider: UsageProvider;
};

/** `AgentUsage.client(kyselyAdapter({ db, provider: "postgresql" }))`. */
export function kyselyAdapter(options: KyselyConfig): FumaDBAdapter {
  assertProvider(options.provider);
  return withReports(
    createKyselyAdapter(options),
    options.provider,
    // Keep tables in the query tree so withSchema() scopes the same tables as writes.
    ({ fields, where, values }) =>
      options.db
        .selectFrom("dimah_agent_usage_hold_budget as l")
        .innerJoin("dimah_agent_usage_hold as h", "h.id", "l.hold_id")
        .select(
          Object.entries(fields).map(([alias, expr]) =>
            sql.raw(expr).as(alias),
          ),
        )
        .where(sql<SqlBool>(template(where), ...values))
        .groupBy(["h.status", sql.lit(2)])
        .execute(),
  );
}
