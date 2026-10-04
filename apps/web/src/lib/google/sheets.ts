import { z } from "zod";
import { SafeModeBlocked } from "@/lib/safety/guard";
import { defaultSafetyProbe, type SafetyProbe } from "@/lib/safety/runtime";
import { weightsFromRows, type WeightMap } from "./weights";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SheetsAuth {
  getAccessToken(): Promise<string>;
}

export class SheetsApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "SheetsApiError";
  }
}

const SHEET_ID = /^[A-Za-z0-9_-]{10,}$/;
const SHEETS_ROOT = "https://sheets.googleapis.com/v4/spreadsheets";
export const RESPONSES_TAB = "Form responses 1";
export const WEIGHTS_TAB = "Numeric";

const valuesSchema = z.looseObject({ values: z.array(z.array(z.unknown())).optional().default([]) });
const titlesSchema = z.looseObject({
  sheets: z.array(z.looseObject({ properties: z.looseObject({ title: z.string() }) })).optional().default([]),
});
const appendSchema = z.looseObject({
  updates: z.looseObject({ updatedRange: z.string(), updatedRows: z.number().optional() }),
});

/** A1 range for a tab, quoting the tab name (`'` doubled). */
export function tabRange(tab: string, cells: string): string {
  return `'${tab.replace(/'/g, "''")}'!${cells}`;
}

export class SheetsClient {
  private readonly doFetch: FetchLike;
  private readonly safety: SafetyProbe;
  constructor(
    private readonly auth: SheetsAuth,
    fetchImpl?: FetchLike,
    safety?: SafetyProbe,
  ) {
    this.doFetch = fetchImpl ?? ((i, init) => fetch(i, init));
    this.safety = safety ?? defaultSafetyProbe;
  }

  /** Every write goes through this: in safe mode only a sandbox spreadsheet (a copy) may be written. */
  private assertWritable(sheetId: string): void {
    const safety = this.safety();
    if (!safety.safe || safety.sandboxSheets.has(sheetId)) return;
    throw new SafeModeBlocked("sheet_write", sheetId, "Safe mode is on — the Google Sheet was not changed. Only spreadsheets listed in ROSGRADER_SAFE_SHEET_IDS receive rows while safe mode is on.");
  }

  private async request<S extends z.ZodType>(
    sheetId: string,
    suffix: string,
    init: RequestInit,
    schema: S,
  ): Promise<z.output<S>> {
    if (!SHEET_ID.test(sheetId)) throw new SheetsApiError(400, "Invalid spreadsheet id");
    const token = await this.auth.getAccessToken();
    const res = await this.doFetch(`${SHEETS_ROOT}/${sheetId}${suffix}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...init.headers },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      const hint =
        res.status === 403
          ? " — share the spreadsheet with the service account's email as Editor"
          : res.status === 404
            ? " — spreadsheet or tab not found"
            : "";
      throw new SheetsApiError(res.status, `Google Sheets request failed with HTTP ${res.status}${hint}`);
    }
    const parsed = schema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) throw new SheetsApiError(502, `Unexpected Sheets payload: ${parsed.error.issues[0]?.message}`);
    return parsed.data;
  }

  /**
   * A range's values. `unformatted`: numbers as numbers and dates as serial numbers (days since 1899-12-30), the same
   * wall clock an .xlsx download stores — instead of the text the sheet's locale shows.
   */
  async getValues(sheetId: string, range: string, opts: { unformatted?: boolean } = {}): Promise<unknown[][]> {
    const query = opts.unformatted ? "?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER" : "";
    const data = await this.request(sheetId, `/values/${encodeURIComponent(range)}${query}`, { method: "GET" }, valuesSchema);
    return data.values;
  }

  /** The spreadsheet's tab titles, in order. */
  async getTabTitles(sheetId: string): Promise<string[]> {
    const data = await this.request(sheetId, "?fields=sheets.properties.title", { method: "GET" }, titlesSchema);
    return data.sheets.map((t) => t.properties.title);
  }

  /** Append one row (USER_ENTERED so dates and numbers behave like form submissions). Never retried: a retry could duplicate the row. */
  async appendValues(sheetId: string, tab: string, row: string[]): Promise<{ sheetRow: number }> {
    this.assertWritable(sheetId);
    const range = encodeURIComponent(tabRange(tab, "A1"));
    const data = await this.request(
      sheetId,
      `/values/${range}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      { method: "POST", body: JSON.stringify({ majorDimension: "ROWS", values: [row] }) },
      appendSchema,
    );
    const match = /!(?:[A-Z]+)(\d+)/.exec(data.updates.updatedRange);
    if (!match) throw new SheetsApiError(502, "Sheets did not report the appended row");
    return { sheetRow: Number(match[1]) };
  }
}

/** Header row (row 1) of a tab, as strings. */
export async function readHeader(client: SheetsClient, sheetId: string, tab: string = RESPONSES_TAB): Promise<string[]> {
  const rows = await client.getValues(sheetId, tabRange(tab, "1:1"));
  return (rows[0] ?? []).map((c) => String(c ?? ""));
}

export function appendRow(
  client: SheetsClient,
  sheetId: string,
  tab: string,
  row: string[],
): Promise<{ sheetRow: number }> {
  return client.appendValues(sheetId, tab, row);
}

/** Per-column weights from the `Numeric` tab (row 1 headers, row 2 "Weights"). */
export async function readWeights(client: SheetsClient, sheetId: string, tab: string = WEIGHTS_TAB): Promise<WeightMap> {
  return weightsFromRows(await client.getValues(sheetId, tabRange(tab, "1:2")));
}

/** Service-account auth from the JSON key file named by `GOOGLE_SA_JSON`. Loaded lazily. */
export async function serviceAccountAuth(keyFile: string | undefined = process.env.GOOGLE_SA_JSON): Promise<SheetsAuth> {
  if (!keyFile) throw new SheetsApiError(500, "GOOGLE_SA_JSON is not configured");
  const { JWT } = await import("google-auth-library");
  const client = new JWT({ keyFile, scopes: ["https://www.googleapis.com/auth/spreadsheets"] });
  return {
    async getAccessToken() {
      const { token } = await client.getAccessToken();
      if (!token) throw new SheetsApiError(401, "Could not obtain a Google access token");
      return token;
    },
  };
}

export async function sheetsClientFromEnv(fetchImpl?: FetchLike): Promise<SheetsClient> {
  return new SheetsClient(await serviceAccountAuth(), fetchImpl);
}
