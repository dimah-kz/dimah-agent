import { memoryStore, type MemoryLedger } from "./store/ledger";
import { createMemoryLedger as createStore } from "./store/memory-ledger";

export type { MemoryLedger } from "./store/ledger";

/** A process-local test double. Production reservations require a shared database. */
export function createMemoryLedger(): MemoryLedger {
  return { [memoryStore]: createStore() };
}
