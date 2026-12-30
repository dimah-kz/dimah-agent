import type { FumaDBAdapter } from "fumadb/adapters";
import type { UsageProvider } from "../adapters/provider";
import { asNumber, usageError } from "./credits";
import type { BreakdownInput, HistoryQuery, ReportRow } from "./history";

type Rows = Record<string, unknown>[];
interface ReportQuery {
  fields: Record<string, string>;
  where: string;
  values: (string | number)[];
}

// Only the fixed expressions below enter the statement. The driver's tag binds
// each value separately, including IDs containing SQL punctuation.
export function template(statement: string): TemplateStringsArray {
  const parts = statement.split("?");
  return Object.assign(parts, { raw: parts.slice() });
}

export function reportSelect(fields: ReportQuery["fields"]) {
  return Object.entries(fields)
    .map(([alias, expr]) => `${expr} AS ${alias}`)
    .join(", ");
}

export type Report = (
  query: HistoryQuery,
  by?: BreakdownInput["by"],
) => Promise<ReportRow[]>;

// FumaDB aggregate cannot join a budget membership or count missing usage.
// Attach a read-only query to our adapters. Keep the ORM fallback for other clients.
const report = Symbol.for("@dimah-agent/usage/report/1.2.0");

export function reportFor(adapter: FumaDBAdapter) {
  return (adapter as FumaDBAdapter & { [report]?: Report })[report];
}

const columns = {
  subjectId: "h.subject_id",
  agent: "h.agent",
  source: "h.source",
  modelId: "h.model_id",
  provider: "h.provider",
};
const periods = {
  hour: ['YYYY-MM-DD"T"HH24:00:00.000"Z"', "%Y-%m-%dT%H:00:00.000Z"],
  day: ['YYYY-MM-DD"T"00:00:00.000"Z"', "%Y-%m-%dT00:00:00.000Z"],
  month: ['YYYY-MM-01"T"00:00:00.000"Z"', "%Y-%m-01T00:00:00.000Z"],
};

function groupKey(
  by: BreakdownInput["by"] | undefined,
  sqlite: boolean,
  created: string,
) {
  if (!by) return "NULL";
  if (by !== "hour" && by !== "day" && by !== "month") return columns[by];
  const [pg, format] = periods[by];
  return sqlite
    ? `strftime('${format}', (${created}) / 1000.0, 'unixepoch')`
    : `to_char(${created}, '${pg}')`;
}

function nullable(value: unknown) {
  return value === null ? null : asNumber(value);
}

function decode(row: Record<string, unknown>): ReportRow {
  const { status, dimension } = row;
  if (
    (status !== "pending" &&
      status !== "liable" &&
      status !== "settled" &&
      status !== "released") ||
    (dimension !== null && typeof dimension !== "string") ||
    asNumber(row.invalid) !== 0
  )
    throw usageError("STORE_UNAVAILABLE");
  return {
    key: dimension,
    status,
    count: asNumber(row.attempts),
    unreported: asNumber(row.missing),
    overHoldCount: asNumber(row.overruns),
    overHoldCredits: asNumber(row.excess),
    expiredLiableCount: asNumber(row.expirations),
    expiredLiableCredits: asNumber(row.kept),
    reservedCredits: asNumber(row.reserved),
    settledCredits: nullable(row.charged),
    inputTokens: nullable(row.inputs),
    outputTokens: nullable(row.outputs),
    reasoningTokens: nullable(row.reasoning),
    cacheReadTokens: nullable(row.reads),
    cacheWriteTokens: nullable(row.writes),
  };
}

export function withReports(
  adapter: FumaDBAdapter,
  provider: UsageProvider,
  execute: (query: ReportQuery) => Promise<Rows>,
  prisma = false,
): FumaDBAdapter {
  const sqlite = provider === "sqlite";
  // Prisma's SQLite drivers can store either ISO timestamps or Unix milliseconds.
  const created =
    sqlite && prisma
      ? `CASE WHEN typeof(l.created_at) = 'text' THEN strftime('%s',l.created_at) * 1000 + substr(strftime('%f',l.created_at),4,3) ELSE l.created_at END`
      : "l.created_at";
  const timestamp = (date: Date) =>
    sqlite ? date.getTime() : date.toISOString().slice(0, -1).replace("T", " ");
  const run: Report = async (query, by) => {
    const { budgetId, from, to } = query;
    if (budgetId === undefined) throw usageError("STORE_UNAVAILABLE");
    const filters = ["l.budget_id = ?"];
    const values: (string | number)[] = [budgetId];
    for (const field of [
      "agent",
      "subjectId",
      "modelId",
      "provider",
    ] as const) {
      const value = query[field];
      if (value !== undefined) {
        filters.push(`${columns[field]} = ?`);
        values.push(value);
      }
    }
    if (from) {
      filters.push(`${created} >= ?`);
      values.push(timestamp(from));
    }
    if (to) {
      filters.push(`${created} < ?`);
      values.push(timestamp(to));
    }
    // Group by state to share one snapshot across totals and groups. Return sums
    // as text so even PostgreSQL numeric results reach the safe-integer check.
    // Compare each charge with its own hold before grouping. Smaller charges
    // must never cancel out excess spending on another attempt.
    const over = "h.settled_credits > h.reserved_credits";
    const expired = "h.status = 'settled' AND h.close_reason = 'expired'";
    const fields = {
      status: "h.status",
      dimension: groupKey(by, sqlite, created),
      attempts: "COUNT(*)",
      overruns: `COUNT(CASE WHEN ${over} THEN 1 END)`,
      excess: `CAST(SUM(CASE WHEN ${over} THEN h.settled_credits - h.reserved_credits ELSE 0 END) AS TEXT)`,
      expirations: `COUNT(CASE WHEN ${expired} THEN 1 END)`,
      kept: `CAST(SUM(CASE WHEN ${expired} THEN h.settled_credits ELSE 0 END) AS TEXT)`,
      missing:
        "COUNT(CASE WHEN h.input_tokens IS NULL AND h.output_tokens IS NULL THEN 1 END)",
      invalid: `COUNT(CASE WHEN h.reserved_credits < 0 OR h.reserved_credits > ${Number.MAX_SAFE_INTEGER}
        OR h.settled_credits < 0 OR (h.status = 'settled' AND h.settled_credits IS NULL)
        OR h.input_tokens < 0 OR h.output_tokens < 0 OR h.reasoning_tokens < 0
        OR h.cache_read_tokens < 0 OR h.cache_write_tokens < 0 THEN 1 END)`,
      reserved:
        "CAST(SUM(CASE WHEN h.status IN ('pending','liable') THEN h.reserved_credits ELSE 0 END) AS TEXT)",
      charged: "CAST(SUM(h.settled_credits) AS TEXT)",
      inputs: "CAST(SUM(h.input_tokens) AS TEXT)",
      outputs: "CAST(SUM(h.output_tokens) AS TEXT)",
      reasoning: "CAST(SUM(h.reasoning_tokens) AS TEXT)",
      reads: "CAST(SUM(h.cache_read_tokens) AS TEXT)",
      writes: "CAST(SUM(h.cache_write_tokens) AS TEXT)",
    };
    const rows = await execute({
      fields,
      where: filters.join(" AND "),
      values,
    });
    return rows.map(decode);
  };
  return Object.assign(adapter, { [report]: run });
}
