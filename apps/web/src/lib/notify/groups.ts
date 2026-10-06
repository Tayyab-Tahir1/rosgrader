import { tallinnDateInputValue } from "@/lib/format";

export interface PeriodGroup<T> {
  key: string;
  label: string;
  items: T[];
  unread: number;
  /** Shown open at first: the last 7 days, and any older group that still holds something unread. */
  open: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTH = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/** Whole Tallinn calendar days from `ymd` to `todayYmd` (both "2026-10-06"). */
function daysBetween(ymd: string, todayYmd: string): number {
  const at = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
  return Math.round((at(todayYmd) - at(ymd)) / DAY_MS);
}

function periodOf(createdAt: Date, todayYmd: string): { key: string; label: string; recent: boolean } {
  const ymd = tallinnDateInputValue(createdAt);
  const days = daysBetween(ymd, todayYmd);
  if (days <= 0) return { key: "today", label: "Today", recent: true };
  if (days === 1) return { key: "yesterday", label: "Yesterday", recent: true };
  if (days < 7) return { key: "week", label: "Earlier this week", recent: true };
  const month = ymd.slice(0, 7);
  return { key: month, label: MONTH.format(new Date(`${month}-01T00:00:00Z`)), recent: false };
}

/**
 * Notifications (newest first) in Tallinn-time periods: Today, Yesterday, Earlier this week, then one group per month.
 * The input order is kept inside each group, and the groups come newest first.
 */
export function groupByPeriod<T extends { createdAt: Date; readAt: Date | null }>(items: readonly T[], now: Date = new Date()): PeriodGroup<T>[] {
  const todayYmd = tallinnDateInputValue(now);
  const groups = new Map<string, PeriodGroup<T> & { recent: boolean }>();
  for (const item of items) {
    const p = periodOf(item.createdAt, todayYmd);
    const g = groups.get(p.key) ?? { key: p.key, label: p.label, items: [], unread: 0, open: false, recent: p.recent };
    groups.set(p.key, { ...g, items: [...g.items, item], unread: g.unread + (item.readAt ? 0 : 1) });
  }
  return [...groups.values()].map(({ recent, ...g }) => ({ ...g, open: recent || g.unread > 0 }));
}
