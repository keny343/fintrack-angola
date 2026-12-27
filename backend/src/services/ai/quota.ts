/**
 * One daily ceiling for every model call (narration and chat), so a refresh
 * loop and a conversation cannot each spend the full budget.
 */

const callsToday = new Map<string, number>();

export function aiDailyLimit(): number {
  const configured = Number(process.env.AI_DAILY_LIMIT || 40);
  return Number.isFinite(configured) && configured > 0 ? configured : 40;
}

/** Reserves one call. Returns false when this user is already at the ceiling. */
export function reserveAiCall(userId: number): boolean {
  const key = `${userId}:${new Date().toISOString().slice(0, 10)}`;
  const used = callsToday.get(key) ?? 0;
  if (used >= aiDailyLimit()) return false;
  callsToday.set(key, used + 1);
  return true;
}

export function resetAiQuota(): void {
  callsToday.clear();
}
