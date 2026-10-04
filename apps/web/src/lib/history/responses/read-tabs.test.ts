import { describe, expect, it } from "vitest";
import { type FetchLike, SheetsApiError, SheetsClient } from "@/lib/google/sheets";
import { parseResponsesSheet } from "./parse";
import { readResponseTabs } from "./read-tabs";
import { SYNTHETIC_SUBMISSIONS, syntheticResponsesSheet } from "./testing/fixture";

const SHEET = "1SyntheticResponsesSheetTask1abc";
const auth = { getAccessToken: async () => "synthetic-token" };

function client(routes: (range: string) => Response, titles: string[] = ["Form responses 1", "Numeric"]) {
  const seen: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    if (!url.includes("/values/")) {
      seen.push(`titles ${url.split("?")[1]}`);
      return new Response(JSON.stringify({ sheets: titles.map((title) => ({ properties: { title } })) }));
    }
    const range = decodeURIComponent(url.split("/values/")[1] ?? "");
    seen.push(range);
    return routes(range.split("?")[0]);
  };
  return { client: new SheetsClient(auth, fetchImpl), seen };
}
const ok = (values: unknown[][]) => new Response(JSON.stringify({ range: "x", majorDimension: "ROWS", values }), { headers: { "content-type": "application/json" } });

const NOT_FOUND = () => new Response(JSON.stringify({ error: { message: "Unable to parse range" } }), { status: 400 });
const UNFORMATTED = "?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER";

describe("readResponseTabs (read-only, through the service account)", () => {
  it("finds the tabs by title, reads them unformatted, bounded in rows (one past the parser's cap) and columns", async () => {
    const tabs = syntheticResponsesSheet();
    const { client: c, seen } = client((range) => ok(range.startsWith("'Numeric'") ? tabs.numeric : tabs.responses));
    expect(await readResponseTabs(c, SHEET)).toEqual(tabs);
    expect(seen).toEqual(["titles fields=sheets.properties.title", `'Form responses 1'!A1:GR5002${UNFORMATTED}`, `'Numeric'!A1:GR5003${UNFORMATTED}`]);
  });

  it("accepts the localised responses tab, like the upload; no Numeric tab gives numeric: null without a request", async () => {
    const tabs = syntheticResponsesSheet();
    const { client: c, seen } = client((range) => (range.startsWith("'Réponses") ? ok(tabs.responses) : NOT_FOUND()), ["Réponses au formulaire 1"]);
    expect(await readResponseTabs(c, SHEET)).toEqual({ responses: tabs.responses, numeric: null });
    expect(seen).toHaveLength(2);
  });

  it("a sheet with one row more than the cap is refused by the parser, not silently cut", async () => {
    const tabs = syntheticResponsesSheet([SYNTHETIC_SUBMISSIONS[0]]);
    const many = [tabs.responses[0], ...Array.from({ length: 5001 }, () => tabs.responses[1])];
    const { client: c } = client((range) => ok(range.startsWith("'Numeric'") ? tabs.numeric : many));
    const read = await readResponseTabs(c, SHEET);
    expect(read.responses).toHaveLength(5002);
    expect(() => parseResponsesSheet(read)).toThrow(/more than 5000 rows/);
  });

  it("errors propagate (403)", async () => {
    const fetchDenied: FetchLike = async () => new Response("{}", { status: 403 });
    await expect(readResponseTabs(new SheetsClient(auth, fetchDenied), SHEET)).rejects.toBeInstanceOf(SheetsApiError);
  });
});
