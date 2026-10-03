import { describe, expect, it } from "vitest";
import { type FetchLike, SheetsApiError, SheetsClient } from "@/lib/google/sheets";
import { readResponseTabs } from "./read-tabs";
import { syntheticResponsesSheet } from "./testing/fixture";

const SHEET = "1SyntheticResponsesSheetTask1abc";
const auth = { getAccessToken: async () => "synthetic-token" };

function client(routes: (range: string) => Response) {
  const seen: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    const range = decodeURIComponent(url.split("/values/")[1] ?? "");
    seen.push(range);
    return routes(range);
  };
  return { client: new SheetsClient(auth, fetchImpl), seen };
}
const ok = (values: unknown[][]) => new Response(JSON.stringify({ range: "x", majorDimension: "ROWS", values }), { headers: { "content-type": "application/json" } });

describe("readResponseTabs (read-only, through the service account)", () => {
  it("reads both tabs, bounded in rows and columns", async () => {
    const tabs = syntheticResponsesSheet();
    const { client: c, seen } = client((range) => ok(range.startsWith("'Numeric'") ? tabs.numeric : tabs.responses));
    expect(await readResponseTabs(c, SHEET)).toEqual(tabs);
    expect(seen).toEqual(["'Form responses 1'!A1:GR5001", "'Numeric'!A1:GR5003"]);
  });

  it("a sheet without a Numeric tab gives numeric: null; other errors propagate", async () => {
    const tabs = syntheticResponsesSheet();
    const missing = client((range) => (range.startsWith("'Numeric'") ? new Response(JSON.stringify({ error: { message: "Unable to parse range" } }), { status: 400 }) : ok(tabs.responses)));
    expect((await readResponseTabs(missing.client, SHEET)).numeric).toBeNull();
    const denied = client(() => new Response(JSON.stringify({ error: { message: "The caller does not have permission" } }), { status: 403 }));
    await expect(readResponseTabs(denied.client, SHEET)).rejects.toBeInstanceOf(SheetsApiError);
  });
});
