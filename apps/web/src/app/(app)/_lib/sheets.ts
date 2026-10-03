import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import { isE2eSeamEnabled } from "@/lib/env/e2e-seam";
import { sheetsClientFromEnv } from "@/lib/google/sheets";
import { type SheetsPort, sheetsPort } from "@/lib/grades/sheet-append";

const globalFake = globalThis as unknown as { rosgraderFakeSheet?: { rows: string[][] } };

/**
 * The responses-sheet port: Google Sheets through the service account, or — in the hermetic e2e run only
 * (E2E_FAKE_SHEETS=1 with isE2eSeamEnabled: never in production) — an in-memory sheet with the synthetic Task 2 header.
 */
export async function responsesSheet(): Promise<SheetsPort> {
  if (isE2eSeamEnabled() && process.env.E2E_FAKE_SHEETS === "1") {
    const header = (JSON.parse(readFileSync(path.resolve(/*turbopackIgnore: true*/ process.cwd(), "../../fixtures/google/task-2-header.json"), "utf8")) as { values: string[][] }).values[0];
    globalFake.rosgraderFakeSheet ??= { rows: [] };
    const sheet = globalFake.rosgraderFakeSheet;
    return {
      header: async () => header,
      rows: async () => [header, ...sheet.rows],
      append: async (_id, row) => {
        sheet.rows.push(row);
        return { sheetRow: sheet.rows.length + 1 };
      },
    };
  }
  return sheetsPort(await sheetsClientFromEnv());
}
