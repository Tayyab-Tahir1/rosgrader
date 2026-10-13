import { isCalendarDay } from "@/lib/meetings/dates";
import type { MeetingFilters } from "@/lib/meetings/queries";

type Params = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
const id = (v: string) => (/^\d{1,9}$/.test(v) ? Number(v) : undefined);

/** The All meetings filters from the URL; unknown values are ignored. */
export function parseFilters(params: Params): MeetingFilters {
  const task = one(params.task);
  const attended = one(params.attended);
  const from = one(params.from);
  const to = one(params.to);
  return {
    graderId: id(one(params.grader)),
    task: task === "general" ? "general" : id(task),
    attended: attended === "yes" ? true : attended === "no" ? false : undefined,
    from: isCalendarDay(from) ? from : undefined,
    to: isCalendarDay(to) ? to : undefined,
    q: one(params.q) || undefined,
  };
}

/** The same filters as a query string, for the export link. */
export function filterQuery(f: MeetingFilters): string {
  const q = new URLSearchParams();
  if (f.graderId !== undefined) q.set("grader", String(f.graderId));
  if (f.task !== undefined) q.set("task", String(f.task));
  if (f.attended !== undefined) q.set("attended", f.attended ? "yes" : "no");
  if (f.from) q.set("from", f.from);
  if (f.to) q.set("to", f.to);
  if (f.q) q.set("q", f.q);
  return q.toString();
}
