/**
 * The error catalog as data, shared by the `ErrorCodeTable` component and by
 * the Markdown twin of a page. Keep this file free of JSX and of the `@/`
 * alias.
 */
import { RATE_LIMIT_ERROR_STATUS } from "@dimah-agent/rate-limit";
import { SERVER_ERROR_STATUS, type ServerErrorCode } from "@dimah-agent/server";
import { USAGE_ERROR_STATUS, type UsageErrorCode } from "@dimah-agent/usage";

type ErrorCode =
  ServerErrorCode | UsageErrorCode | keyof typeof RATE_LIMIT_ERROR_STATUS;

const STATUS = {
  ...SERVER_ERROR_STATUS,
  ...USAGE_ERROR_STATUS,
  ...RATE_LIMIT_ERROR_STATUS,
};

/**
 * When each code is raised. Typed against the catalogs, so adding or
 * removing a code fails `check-types` until this list follows.
 */
export const WHEN = {
  SUBJECT_REQUIRED:
    "The caller has no session or the subject ID is missing or invalid.",
  AGENT_UNKNOWN: "The agent name is invalid or missing from `agents`.",
  AGENT_FORBIDDEN: "The agent's `authorize` callback denied this turn.",
  ROUTE_NOT_FOUND: "No route matches the request path.",
  MESSAGE_ID_REQUIRED:
    "The user message ID or job `idempotencyKey` is missing or invalid.",
  OPERATION_ID_REQUIRED:
    "The operation ID is invalid or a regeneration lacks both `operationId` and `messageId`.",
  CONTINUATION_FORBIDDEN:
    "A tool step is incomplete or its approval or result could not be verified.",
  INVALID_BODY: "The JSON, trigger, message list, or query is invalid.",
  REQUEST_TOO_LARGE: "The request exceeds `maxRequestBodySize`.",
  UNSUPPORTED_MEDIA_TYPE: "The request needs `Content-Type: application/json`.",
  METHOD_NOT_ALLOWED: "The route does not accept this HTTP method.",
  STREAM_NOT_RESUMABLE: "The client requested `resume-stream`.",
  PROVIDER_ERROR:
    "The model call failed or the job received invalid structured output.",
  TURN_TIMEOUT: "The deadline for a turn elapsed.",
  TURN_ABORTED: "The caller cancelled the turn.",
  CONFIGURATION_ERROR:
    "Check the model, context resolver, authorization, message and step preparation, and tool policy.",
  SETTLEMENT_FAILED: "A settlement hook failed after generation.",
  RESULT_SAVE_FAILED:
    "The job's onResult callback failed. Check the original attempt before retrying.",
  RATE_LIMITED:
    "A request window is full. Wait for Retry-After before trying again.",
  RATE_LIMIT_STORE_UNAVAILABLE:
    "The rate limit store could not check the request.",
  INTERNAL_ERROR: "An unexpected error occurred while processing the request.",
  QUOTA_EXCEEDED: "A budget cannot cover the full hold.",
  TOO_MANY_OPEN_HOLDS:
    "A budget has reached its limit on pending and liable holds. Retry when a hold closes.",
  TURN_IN_PROGRESS:
    "Another attempt is open for this operation or source message.",
  TURN_SETTLED: "The ledger already settled this operation.",
  STORE_UNAVAILABLE:
    "The ledger operation failed or the schema version differs.",
  QUOTE_INVALID:
    "Check the quote, metadata, pricing version, token counts, and return value of `toCredits`.",
  FORBIDDEN: "`canReadBudget` denied this budget read.",
} satisfies Record<ErrorCode, string>;

export type ErrorCodeTableProps = {
  /**
   * Only codes from the selected package. Omit for every code.
   */
  raisedBy?: "server" | "usage" | "rate-limit";
};

export function catalogEntries(raisedBy: ErrorCodeTableProps["raisedBy"]) {
  const codes = Object.keys(STATUS) as ErrorCode[];
  return codes
    .filter((code) => {
      if (raisedBy === "server") return code in SERVER_ERROR_STATUS;
      if (raisedBy === "rate-limit") return code in RATE_LIMIT_ERROR_STATUS;
      if (raisedBy === "usage") return code in USAGE_ERROR_STATUS;
      return true;
    })
    .map((code) => ({ code, status: STATUS[code] }));
}

/**
 * The same table as Markdown, for the `.md` twin of a page and
 * `llms-full.txt`, where the component does not render.
 */
export function errorCodeTableMarkdown(
  raisedBy?: ErrorCodeTableProps["raisedBy"],
): string {
  const rows = catalogEntries(raisedBy).map((entry) => {
    const when = WHEN[entry.code].replaceAll("|", "\\|");
    return `| \`${entry.code}\` | ${entry.status} | ${when} |`;
  });
  return ["| Code | HTTP | When |", "| --- | --- | --- |", ...rows].join("\n");
}
