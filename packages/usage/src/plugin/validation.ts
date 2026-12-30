import { isUsageId } from "../schema/identifiers";
import { assertCredits, MAX_OPEN_HOLDS, usageError } from "../store/credits";
import { tokenFields } from "../store/history";
import type { RecoveryInput, UsageMetadata, UsageQuote } from "../store/ledger";

export function validateTokens(tokens: Omit<RecoveryInput, "id" | "credits">) {
  for (const field of tokenFields) {
    const value = tokens[field];
    if (value !== undefined) assertCredits(value, field);
  }
}

/** Snapshot validated values before the ledger awaits any store operation. */
export function validateQuote(quote: UsageQuote): UsageQuote {
  const hold = assertCredits(quote?.hold, "hold");
  if (hold === 0) {
    throw usageError("QUOTE_INVALID", "hold must be greater than zero.");
  }
  if (!Array.isArray(quote.budgets) || quote.budgets.length === 0) {
    throw usageError("QUOTE_INVALID", "A turn needs at least one budget.");
  }
  const seen = new Set<string>();
  const budgets = [];
  for (const budget of quote.budgets) {
    const id = budget?.id;
    if (!isUsageId(id)) {
      throw usageError("QUOTE_INVALID", "A valid budget id is required.");
    }
    if (seen.has(id)) {
      throw usageError("QUOTE_INVALID", "Budget ids must be unique.");
    }
    seen.add(id);
    const maxOpenHolds = budget.maxOpenHolds;
    if (
      maxOpenHolds !== undefined &&
      (!Number.isInteger(maxOpenHolds) ||
        maxOpenHolds < 1 ||
        maxOpenHolds > MAX_OPEN_HOLDS)
    ) {
      throw usageError(
        "QUOTE_INVALID",
        `maxOpenHolds must be an integer between 1 and ${MAX_OPEN_HOLDS}.`,
      );
    }
    budgets.push({
      id,
      limit: assertCredits(budget.limit, "limit"),
      ...(maxOpenHolds !== undefined && { maxOpenHolds }),
    });
  }
  const pricingVersion = quote.pricingVersion;
  if (pricingVersion !== undefined && !isUsageId(pricingVersion)) {
    throw usageError("QUOTE_INVALID", "Invalid pricing version.");
  }
  return {
    hold,
    budgets,
    pricingVersion,
    metadata: validateMetadata(quote.metadata),
  };
}

function validateMetadata(
  value: UsageMetadata | undefined,
): UsageMetadata | undefined {
  if (value === undefined) return;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    throw usageError("QUOTE_INVALID", "Metadata must be a string record.");
  }
  const entries = Object.entries(value);
  if (
    entries.length > 16 ||
    entries.some(([key, item]) => !isUsageId(key) || !isUsageId(item))
  ) {
    throw usageError(
      "QUOTE_INVALID",
      "Metadata accepts up to 16 short string pairs.",
    );
  }
  const metadata = Object.fromEntries(entries);
  if (Buffer.byteLength(JSON.stringify(metadata)) > 2048) {
    throw usageError("QUOTE_INVALID", "Metadata exceeds 2048 bytes.");
  }
  return metadata;
}
