import { RESPONSES_TAB, SheetsApiError, type SheetsClient, sheetsClientFromEnv, tabRange, WEIGHTS_TAB } from "@/lib/google/sheets";
import { MAX_SHEET_ROWS } from "./parse";
import type { SyncDeps } from "./sync";

/** Columns A…GR (200): a responses sheet has far fewer; anything past that is not read. */
const LAST_COLUMN = "GR";

/** Both tabs of a responses sheet, read-only (safe mode never blocks reads). A sheet without a Numeric tab has no grades. */
export async function readResponseTabs(client: SheetsClient, sheetId: string): Promise<{ responses: unknown[][]; numeric: unknown[][] | null }> {
  const responses = await client.getValues(sheetId, tabRange(RESPONSES_TAB, `A1:${LAST_COLUMN}${MAX_SHEET_ROWS + 1}`));
  let numeric: unknown[][] | null;
  try {
    numeric = await client.getValues(sheetId, tabRange(WEIGHTS_TAB, `A1:${LAST_COLUMN}${MAX_SHEET_ROWS + 3}`));
  } catch (error) {
    // 400 "Unable to parse range": the tab does not exist
    if (error instanceof SheetsApiError && error.status === 400) numeric = null;
    else throw error;
  }
  return { responses, numeric };
}

/** The real reader for "Sync now" and the nightly run; no reader when GOOGLE_SA_JSON is not configured. */
export function syncDepsFromEnv(): SyncDeps {
  if (!process.env.GOOGLE_SA_JSON) return { readTabs: null };
  return { readTabs: async (sheetId) => readResponseTabs(await sheetsClientFromEnv(), sheetId) };
}
