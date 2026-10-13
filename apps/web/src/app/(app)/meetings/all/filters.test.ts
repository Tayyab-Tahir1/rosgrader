import { describe, expect, it } from "vitest";
import { filterQuery, parseFilters } from "./filters";

describe("All meetings filters", () => {
  it("reads known values and drops the rest, and round-trips to the export link", () => {
    const f = parseFilters({ grader: "4", task: "general", attended: "no", from: "2026-10-01", to: "2026-02-30", q: " ann ", extra: "x" });
    expect(f).toEqual({ graderId: 4, task: "general", attended: false, from: "2026-10-01", to: undefined, q: "ann" });
    expect(filterQuery(f)).toBe("grader=4&task=general&attended=no&from=2026-10-01&q=ann");
    expect(parseFilters({ grader: "x", task: "12", attended: "maybe" })).toEqual({ graderId: undefined, task: 12, attended: undefined, from: undefined, to: undefined, q: undefined });
  });
});
