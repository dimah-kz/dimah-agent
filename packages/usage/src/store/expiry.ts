/** Take locks in the same order across workers regardless of locale. */
export function compareIds(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

type Expiring = { id: string; expiresAt: Date };

export function byExpiry(a: Expiring, b: Expiring) {
  return (
    a.expiresAt.getTime() - b.expiresAt.getTime() || compareIds(a.id, b.id)
  );
}
