import { type SheetsClient, sheetsClientFromEnv, tabRange } from "@/lib/google/sheets";
import { MAX_SHEET_ROWS, pickResponseTabs, ResponsesSheetError } from "./parse";
import type { SyncDeps } from "./sync";

/** Columns A…GR (200): a responses sheet has far fewer; anything past that is not read. */
const LAST_COLUMN = "GR";

/**
 * Both tabs of a responses sheet, read-only (safe mode never blocks reads): the tabs are found by title with the same
 * rule as the upload (localised names too), values come unformatted (dates as serial numbers, like the .xlsx), and one
 * row more than the parser allows is read so that its row limit refuses an oversized sheet instead of cutting it.
 */
export async function readResponseTabs(client: SheetsClient, sheetId: string): Promise<{ responses: unknown[][]; numeric: unknown[][] | null }> {
  const tabs = pickResponseTabs(await client.getTabTitles(sheetId));
  if (!tabs.responses) throw new ResponsesSheetError("The sheet has no responses tab.");
  const responses = await client.getValues(sheetId, tabRange(tabs.responses, `A1:${LAST_COLUMN}${MAX_SHEET_ROWS + 2}`), { unformatted: true });
  // the Numeric tab has a Weights row too
  const numeric = tabs.numeric ? await client.getValues(sheetId, tabRange(tabs.numeric, `A1:${LAST_COLUMN}${MAX_SHEET_ROWS + 3}`), { unformatted: true }) : null;
  return { responses, numeric };
}

/** The real reader for "Sync now" and the nightly run; no reader when GOOGLE_SA_JSON is not configured. */
export function syncDepsFromEnv(): SyncDeps {
  if (!process.env.GOOGLE_SA_JSON) return { readTabs: null };
  return { readTabs: async (sheetId) => readResponseTabs(await sheetsClientFromEnv(), sheetId) };
}
