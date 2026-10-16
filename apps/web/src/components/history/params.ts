import type { PastSort } from "@/lib/history/responses/past-summary";
import { type HistorySource, type HistoryStatus, isHistorySource, isHistoryStatus } from "@/lib/history/status";

/** /queue/history's URL state: scope, task, status and source filters, search, sort and page, parsed from untrusted search params. */

export const HISTORY_PATH = "/queue/history";
const SORTS: readonly PastSort[] = ["date", "grade", "student", "task"];
const MAX_SEARCH = 100;

export interface HistoryParams {
  scope: "mine" | "all";
  taskId: number | undefined;
  status: HistoryStatus | undefined;
  source: HistorySource | undefined;
  search: string;
  sort: PastSort;
  dir: "asc" | "desc";
  page: number;
}

type SearchParams = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const positiveInt = (v: string) => (/^\d{1,9}$/.test(v) && Number(v) > 0 ? Number(v) : undefined);
/** Newest first by date; A→Z and low→high otherwise. */
const defaultDir = (sort: PastSort) => (sort === "date" ? "desc" : "asc");

/** "all" only for admins: the data helper refuses it for anyone else, so a grader's URL never asks for it. */
export function parseHistoryParams(params: SearchParams, { isAdmin }: { isAdmin: boolean }): HistoryParams {
  // the filter form's Sort by choice, "sort:dir", wins over the header links' sort and dir
  const order = first(params.order).split(":");
  const valid = (SORTS as readonly string[]).includes(order[0]) && (order[1] === "asc" || order[1] === "desc");
  const rawSort = valid ? order[0] : first(params.sort);
  const sort = (SORTS as readonly string[]).includes(rawSort) ? (rawSort as PastSort) : "date";
  const dir = valid ? order[1] : first(params.dir);
  const status = first(params.status);
  const source = first(params.source);
  return {
    scope: isAdmin && first(params.scope) === "all" ? "all" : "mine",
    taskId: positiveInt(first(params.task)),
    status: isHistoryStatus(status) ? status : undefined,
    source: isHistorySource(source) ? source : undefined,
    search: first(params.q).trim().slice(0, MAX_SEARCH),
    sort,
    dir: dir === "asc" || dir === "desc" ? dir : defaultDir(sort),
    page: positiveInt(first(params.page)) ?? 1,
  };
}

/** The URL for `p` with `change` applied; any change other than the page starts again at page 1. */
export function historyHref(p: HistoryParams, change: Partial<HistoryParams>): string {
  const next = { ...p, ...change, page: "page" in change ? (change.page ?? 1) : Object.keys(change).length ? 1 : p.page };
  const q = new URLSearchParams();
  if (next.scope === "all") q.set("scope", "all");
  if (next.taskId !== undefined) q.set("task", String(next.taskId));
  if (next.status) q.set("status", next.status);
  if (next.source) q.set("source", next.source);
  if (next.search) q.set("q", next.search);
  if (next.sort !== "date" || next.dir !== "desc") q.set("sort", next.sort);
  if (next.dir !== defaultDir(next.sort)) q.set("dir", next.dir);
  if (next.page > 1) q.set("page", String(next.page));
  const s = q.toString();
  return s ? `${HISTORY_PATH}?${s}` : HISTORY_PATH;
}

/** A column header's link: flips its own column's order, starts any other column at its default order. */
export function sortHref(p: HistoryParams, sort: PastSort): string {
  const dir = p.sort === sort ? (p.dir === "asc" ? "desc" : "asc") : defaultDir(sort);
  return historyHref(p, { sort, dir });
}
