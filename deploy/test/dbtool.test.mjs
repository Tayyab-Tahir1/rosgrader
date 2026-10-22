import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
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

test("migrate waits for another connection and still switches to WAL (busy_timeout is set before the WAL switch)", async () => {
  const { rel, db } = fresh();
  mkdirSync(path.dirname(db), { recursive: true });
  // a database still in rollback-journal mode, as before the first migrate
  const Database = requireFromWeb("better-sqlite3");
  const setup = new Database(db);
  setup.exec("create table t (x)");
  setup.close();
  // another process holds a read transaction for 1.5 s: switching to WAL needs the exclusive lock it blocks
  const script = `const D = require(${JSON.stringify(requireFromWeb.resolve("better-sqlite3"))}); const d = new D(${JSON.stringify(db)}); d.exec("begin"); d.prepare("select count(*) from t").get(); console.log("held"); setTimeout(() => { d.exec("commit"); process.exit(0); }, 1500);`;
  const holder = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve, reject) => {
    holder.stdout.once("data", resolve);
    holder.once("error", reject);
  });
  const res = await new Promise((resolve) => {
    const child = spawn("node", [TOOL, rel, "migrate", db], { stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    child.stderr.on("data", (c) => (err += c));
    child.once("close", (code) => resolve({ code, err }));
  });
  assert.equal(res.code, 0, res.err);
  assert.deepEqual(tool(rel, "level", db), { code: 0, out: String(JOURNAL_LEVEL), err: "" });
  // without a wait SQLite need not fail: the WAL switch can silently keep the rollback journal
  const check = new Database(db, { readonly: true });
  assert.equal(check.pragma("journal_mode", { simple: true }), "wal");
  check.close();
});

test("inventory lists every table with its row count, read-only, sorted by name", () => {
  const { rel, db } = fresh();
  tool(rel, "migrate", db);
  const Database = requireFromWeb("better-sqlite3");
  const conn = new Database(db);
  conn.exec(`create table "odd ""name""" (x); insert into "odd ""name""" values (1), (2)`);
  conn.close();
  const res = tool(rel, "inventory", db);
  assert.equal(res.code, 0, res.err);
  const lines = res.out.split("\n");
  const names = lines.map((l) => l.split("\t")[0]);
  assert.deepEqual(names, [...names].sort());
  assert.ok(lines.includes('odd "name"\t2'), res.out);
  assert.ok(lines.includes(`__drizzle_migrations\t${JOURNAL_LEVEL}`), res.out);
  assert.ok(names.includes("users") && !names.some((n) => n.startsWith("sqlite_")));
  assert.notEqual(tool(rel, "inventory", `${db}.missing`).code, 0);
  assert.ok(!existsSync(`${db}.missing`), "inventory never creates a database");
});
