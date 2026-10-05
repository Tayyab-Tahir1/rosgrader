const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const PARTS = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "Europe/Tallinn",
});

/** Course-local timestamp, e.g. "30 Sep 2026, 13:05" (stable across ICU versions). */
export function formatDateTime(date: Date | null | undefined): string {
  if (!date) return "—";
  const p = Object.fromEntries(PARTS.formatToParts(date).map((x) => [x.type, x.value]));
  return `${Number(p.day)} ${MONTHS[Number(p.month) - 1]} ${p.year}, ${p.hour}:${p.minute}`;
}

const DAY_PARTS = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "numeric", year: "numeric", timeZone: "Europe/Tallinn" });

function tallinnYmd(date: Date): { y: number; m: number; d: number } {
  const p = Object.fromEntries(DAY_PARTS.formatToParts(date).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day) };
}

/** Course-local calendar date, e.g. "25 Oct 2026". */
export function formatTallinnDate(date: Date): string {
  const { y, m, d } = tallinnYmd(date);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** The Tallinn calendar date as an `<input type="date">` value, "2026-10-25". */
export function tallinnDateInputValue(date: Date): string {
  const { y, m, d } = tallinnYmd(date);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Milliseconds Tallinn wall time is ahead of UTC at instant `at`. */
function tallinnOffsetMs(at: number): number {
  const p = Object.fromEntries(PARTS.formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  const wall = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
  return wall - Math.floor(at / 60_000) * 60_000;
}

/** The UTC instant of Tallinn midnight starting that calendar day (DST-safe: midnight itself never falls in a gap). */
function tallinnMidnight(y: number, m: number, d: number): number {
  const wall = Date.UTC(y, m - 1, d);
  const guess = wall - tallinnOffsetMs(wall);
  return wall - tallinnOffsetMs(guess);
}

/** "2026-10-25" → the last millisecond of that day in Tallinn; null for a malformed or impossible date. */
export function parseTallinnDateEnd(ymd: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return null;
  const [y, m, d] = match.slice(1).map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
  return new Date(tallinnMidnight(y, m, d + 1) - 1);
}
