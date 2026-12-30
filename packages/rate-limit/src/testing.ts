import type { RateLimitStore } from "./index";

/** Test double for one process. Production workers need shared counters. */
export function createMemoryRateLimitStore(): RateLimitStore {
  const rows = new Map<string, { resetAt: number; used: number }>();
  return {
    async consume(windows) {
      let blocked = 0;
      const pending = windows.map(({ key, limit, windowMs, resetAt }) => {
        const id = JSON.stringify([key, windowMs]);
        const row = rows.get(id);
        const used = row?.resetAt === resetAt ? row.used : 0;
        if (row && (row.resetAt > resetAt || used >= limit))
          blocked = Math.max(blocked, row.resetAt);
        return { id, resetAt, used: used + 1 };
      });
      if (blocked) return blocked;
      for (const { id, resetAt, used } of pending)
        rows.set(id, { resetAt, used });
      return null;
    },
  };
}
