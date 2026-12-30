import type { RateLimitStore, RateLimitWindow } from "./index";

export const counterTable = "dimah_agent_rate_limit";
export const counterKey = "dimah_agent_rate_limit_pk";

class Blocked extends Error {
  readonly until: number;
  constructor(until: number) {
    super("Rate limit exceeded.");
    this.until = until;
  }
}

/** Each conditional increment returns null on success or the blocking reset time. */
export function counterStore<Tx>(
  transaction: (run: (tx: Tx) => Promise<void>) => Promise<void>,
  increment: (tx: Tx, window: RateLimitWindow) => Promise<number | null>,
): RateLimitStore {
  return {
    async consume(windows) {
      try {
        await transaction(async (tx) => {
          let blocked = 0;
          for (const window of windows) {
            const end = await increment(tx, window);
            if (end === null) continue;
            if (!Number.isSafeInteger(end) || end < window.resetAt)
              throw new Error("Invalid rate counter.");
            blocked = Math.max(blocked, end);
          }
          // Check every window for the retry delay, then roll back all writes.
          if (blocked) throw new Blocked(blocked);
        });
        return null;
      } catch (error) {
        if (error instanceof Blocked) return error.until;
        throw error;
      }
    },
  };
}
