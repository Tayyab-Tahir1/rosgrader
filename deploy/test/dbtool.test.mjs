import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.join(HERE, "..", "dbtool.cjs");
const WEB = path.join(HERE, "..", "..", "apps", "web");
const JOURNAL_LEVEL = (readFileSync(path.join(WEB, "drizzle/meta/_journal.json"), "utf8").match(/"tag"/g) ?? []).length;
const requireFromWeb = createRequire(path.join(WEB, "package.json"));

/** A release dir whose apps/web is the real one (its node_modules and drizzle/ folder) and a temp database path. */

function release(dir) {
  const rel = path.join(dir, "rel");
  mkdirSync(path.join(rel, "apps"), { recursive: true });
  symlinkSync(WEB, path.join(rel, "apps", "web"), "dir");
  return rel;
}

function tool(rel, ...args) {
  const res = spawnSync("node", [TOOL, rel, ...args], { encoding: "utf8" });
  return { code: res.status, out: res.stdout.trim(), err: res.stderr.trim() };
}

function fresh() {
  const dir = mkdtempSync(path.join(tmpdir(), "rg-dbtool-"));
  return { dir, rel: release(dir), db: path.join(dir, "data", "rosgrader.sqlite") };
}

test("level of a database that does not exist yet is 0", () => {
  const { rel, db } = fresh();
  assert.deepEqual(tool(rel, "level", db), { code: 0, out: "0", err: "" });
});

test("migrate creates the database at the journal's level and is idempotent", () => {
  const { rel, db } = fresh();
  assert.equal(tool(rel, "migrate", db).out, String(JOURNAL_LEVEL));
  assert.ok(existsSync(db));
  assert.equal(tool(rel, "level", db).out, String(JOURNAL_LEVEL));
  assert.equal(tool(rel, "migrate", db).out, String(JOURNAL_LEVEL));
});

test("backup copies committed and WAL-resident rows into a standalone file", () => {
  const { dir, rel, db } = fresh();
  tool(rel, "migrate", db);
  const Database = requireFromWeb("better-sqlite3");
  const live = new Database(db);
  live.pragma("journal_mode = WAL");
  live.prepare("insert into app_settings (key, value, updated_at) values ('probe', 'kept', 1)").run(); // still in the -wal file
  const dest = path.join(dir, "backups", "copy.sqlite");
  const res = tool(rel, "backup", db, dest);
  live.close();
  assert.equal(res.code, 0, res.err);
  assert.ok(!existsSync(`${dest}-wal`), "the backup is a single file");
  const copy = new Database(dest, { readonly: true });
  assert.equal(copy.prepare("select value from app_settings where key = 'probe'").get().value, "kept");
  copy.close();
});

test("backup refuses to overwrite an existing file and to read a missing database", () => {
  const { dir, rel, db } = fresh();
  tool(rel, "migrate", db);
  const dest = path.join(dir, "copy.sqlite");
  assert.equal(tool(rel, "backup", db, dest).code, 0);
  assert.notEqual(tool(rel, "backup", db, dest).code, 0);
  assert.notEqual(tool(rel, "backup", path.join(dir, "nope.sqlite"), path.join(dir, "x.sqlite")).code, 0);
});

test("unknown operations and missing arguments fail with usage", () => {
  const { rel } = fresh();
  assert.notEqual(tool(rel, "explode").code, 0);
  assert.notEqual(tool(rel, "level").code, 0);
});
