import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "@/lib/db/db";
import { sheetGradings } from "@/lib/db/schema";
import { testEnv } from "@/test/helpers";
import { type ParsedResponses, parseResponsesSheet } from "./parse";
import { applyResponses, planResponses, responsesFingerprint, UPLOAD_REF } from "./plan";
import { syntheticResponsesSheet } from "./testing/fixture";
import { responsesWorld } from "./testing/world";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("applying a responses plan takes the write lock first (IMMEDIATE)", () => {
  it("another connection cannot commit between the plan's reads and its writes; the apply itself succeeds", () => {
    testEnv();
    const dir = mkdtempSync(path.join(tmpdir(), "rg-resp-imm-"));
    dirs.push(dir);
    const file = path.join(dir, "rosgrader.sqlite");
    const db = openDb(file, { busyTimeoutMs: 2_000 });
    const w = responsesWorld(db);
    // the "server": a second connection that fails at once when it cannot get the lock
    const other = new Database(file);
    other.pragma("busy_timeout = 0");
    const source = { kind: "upload" as const, ref: UPLOAD_REF };
    const parsed = parseResponsesSheet(syntheticResponsesSheet());
    const fingerprint = responsesFingerprint(planResponses(db, w.admin, w.t1.id, parsed, source));

    // the plan reads `submissions` inside the transaction, after its first reads: the other connection writes then
    let attempted = false;
    let refused = false;
    const trapped: ParsedResponses = { skipped: parsed.skipped, submissions: [] };
    Object.defineProperty(trapped, "submissions", {
      get() {
        if (!attempted) {
          attempted = true;
          try {
            other.prepare("insert into app_settings (key, value, updated_at) values ('server.wrote.meanwhile', '1', 1)").run();
          } catch (error) {
            refused = /database is locked/.test(String(error));
          }
        }
        return parsed.submissions;
      },
    });
    expect(applyResponses(db, w.admin, w.t1.id, trapped, source, { fingerprint }).applied.created).toBe(4);
    expect(attempted && refused).toBe(true);
    expect(db.select().from(sheetGradings).all()).toHaveLength(4);
    other.close();
  });
});
