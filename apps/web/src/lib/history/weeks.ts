/**
 * Grading activity per week (S46): Monday-to-Sunday weeks on the course's clock (Europe/Tallinn), so a grading saved
 * at 01:30 on a Monday in Tallinn counts in that Monday's week whatever the server's time zone.
 */

const DAY_MS = 86_400_000;
const PARTS = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "numeric", year: "numeric", timeZone: "Europe/Tallinn" });
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** At most this many weeks are charted: the latest ones. */
export const MAX_WEEKS = 20;

export interface WeekCount {
  /** The week's Monday as "YYYY-MM-DD" (Tallinn calendar). */
  week: string;
  /** "7 Sep" */
  label: string;
  count: number;
}

/** The Tallinn calendar day of `date` as a UTC-midnight timestamp (day arithmetic only, no wall-clock time). */
function tallinnDay(date: Date): number {
  const p = Object.fromEntries(PARTS.formatToParts(date).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day));
}

const iso = (day: number) => new Date(day).toISOString().slice(0, 10);
const label = (day: number) => {
  const d = new Date(day);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
};

/** The Monday (Tallinn calendar) of the week `date` falls in, as "YYYY-MM-DD". */
export function tallinnWeek(date: Date): string {
  const day = tallinnDay(date);
  const sinceMonday = (new Date(day).getUTCDay() + 6) % 7;
  return iso(day - sinceMonday * DAY_MS);
}

/**
 * Gradings per week from the first week with one to the last, empty weeks included (a gap in activity is data), the
 * latest `MAX_WEEKS` only. `truncated` says whether earlier weeks were left out.
 */
export function weeklyCounts(dates: readonly Date[]): { weeks: WeekCount[]; truncated: boolean } {
  if (dates.length === 0) return { weeks: [], truncated: false };
  const counts = new Map<string, number>();
  for (const d of dates) {
    const w = tallinnWeek(d);
    counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  const keys = [...counts.keys()].sort();
  const last = Date.parse(`${keys[keys.length - 1]}T00:00:00Z`);
  const first = Math.max(Date.parse(`${keys[0]}T00:00:00Z`), last - (MAX_WEEKS - 1) * 7 * DAY_MS);
  const weeks: WeekCount[] = [];
  for (let day = first; day <= last; day += 7 * DAY_MS) weeks.push({ week: iso(day), label: label(day), count: counts.get(iso(day)) ?? 0 });
  return { weeks, truncated: Date.parse(`${keys[0]}T00:00:00Z`) < first };
}
