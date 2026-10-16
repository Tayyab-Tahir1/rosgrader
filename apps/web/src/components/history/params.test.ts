import { describe, expect, it } from "vitest";
import { historyHref, parseHistoryParams, sortHref } from "./params";

describe("parseHistoryParams", () => {
  it("defaults to my gradings, newest first, page 1", () => {
    expect(parseHistoryParams({}, { isAdmin: true })).toEqual({ scope: "mine", taskId: undefined, status: undefined, source: undefined, search: "", sort: "date", dir: "desc", page: 1 });
  });

  it("reads valid values", () => {
    expect(parseHistoryParams({ scope: "all", task: "7", status: "returned", source: "workbook", q: "  Student 0 ", sort: "grade", dir: "desc", page: "3" }, { isAdmin: true })).toEqual({
      scope: "all",
      taskId: 7,
      status: "returned",
      source: "workbook",
      search: "Student 0",
      sort: "grade",
      dir: "desc",
      page: 3,
    });
  });

  it("never gives a grader the all-graders scope, whatever the URL says", () => {
    expect(parseHistoryParams({ scope: "all" }, { isAdmin: false }).scope).toBe("mine");
  });

  it("falls back on anything unknown, and caps the search", () => {
    expect(parseHistoryParams({ scope: "x", task: "1e3", status: "lost", source: "fax", sort: "evil", dir: "up", page: "-2", q: ["a", "b"] }, { isAdmin: true })).toEqual({
      scope: "mine",
      taskId: undefined,
      status: undefined,
      source: undefined,
      search: "a",
      sort: "date",
      dir: "desc",
      page: 1,
    });
    expect(parseHistoryParams({ q: "x".repeat(500) }, { isAdmin: false }).search).toHaveLength(100);
  });

  it("the Sort by choice (order=sort:dir) wins over sort and dir", () => {
    expect(parseHistoryParams({ order: "grade:desc", sort: "date", dir: "asc" }, { isAdmin: false })).toMatchObject({ sort: "grade", dir: "desc" });
    expect(parseHistoryParams({ order: "evil:up", sort: "task" }, { isAdmin: false })).toMatchObject({ sort: "task", dir: "asc" });
  });

  it("sorts by name or grade ascending unless told otherwise", () => {
    expect(parseHistoryParams({ sort: "student" }, { isAdmin: false }).dir).toBe("asc");
  });
});

describe("historyHref / sortHref", () => {
  const base = parseHistoryParams({ scope: "all", task: "4", q: "ann", sort: "grade", dir: "asc", page: "2" }, { isAdmin: true });

  it("keeps the filters and leaves defaults out of the URL", () => {
    expect(historyHref(base, {})).toBe("/queue/history?scope=all&task=4&q=ann&sort=grade&page=2");
    expect(historyHref(parseHistoryParams({}, { isAdmin: true }), {})).toBe("/queue/history");
    expect(historyHref(base, { status: "approved", source: "app" })).toBe("/queue/history?scope=all&task=4&status=approved&source=app&q=ann&sort=grade");
  });

  it("goes back to page 1 when a filter changes, but not when only the page does", () => {
    expect(historyHref(base, { taskId: undefined })).toBe("/queue/history?scope=all&q=ann&sort=grade");
    expect(historyHref(base, { page: 3 })).toContain("page=3");
  });

  it("a header flips the order of its own column and starts others at their default", () => {
    expect(sortHref(base, "grade")).toBe("/queue/history?scope=all&task=4&q=ann&sort=grade&dir=desc");
    expect(sortHref(base, "date")).toBe("/queue/history?scope=all&task=4&q=ann");
    expect(sortHref(base, "student")).toBe("/queue/history?scope=all&task=4&q=ann&sort=student");
  });
});
