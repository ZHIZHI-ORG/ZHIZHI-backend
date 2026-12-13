// Beijing has a fixed UTC+8 offset. The product day starts at 10:30 (02:30 UTC).
export const INSIGHT_TIMEZONE = 'Asia/Shanghai';
const DAY_MS = 86_400_000;
const BOUNDARY_UTC_MS = (2 * 60 + 30) * 60_000;

export function resolveInsightProductDay(now: Date) {
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid product clock');
  const dayStart = Math.floor((now.getTime() - BOUNDARY_UTC_MS) / DAY_MS) * DAY_MS;
  return {
    effectiveDate: new Date(dayStart).toISOString().slice(0, 10),
    nextBoundaryAt: new Date(dayStart + DAY_MS + BOUNDARY_UTC_MS).toISOString(),
  };
}
