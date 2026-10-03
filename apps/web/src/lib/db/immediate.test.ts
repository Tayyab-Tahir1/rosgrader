import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "./db";
import { immediateTransactions } from "./immediate";
import { appSettings } from "./schema";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
function twoConnections() {
  const dir = mkdtempSync(path.join(tmpdir(), "rg-imm-"));
  dirs.push(dir);
  const file = path.join(dir, "rosgrader.sqlite");
  const a = openDb(file, { busyTimeoutMs: 2_000 });
  // the "server": another connection that commits writes, failing at once when it cannot get the lock
  const b = new Database(file);
  b.pragma("busy_timeout = 0");
  const write = (key: string) => b.prepare("insert into app_settings (key, value, updated_at) values (?, '1', 1)").run(key);
  return { a, write };
}

describe("immediateTransactions (e2e seed connection)", () => {
  it("a deferred read-then-write transaction fails with 'database is locked' when another connection committed in between, busy_timeout or not", () => {
    const { a, write } = twoConnections();
    expect(() =>
      a.transaction((tx) => {
        tx.select().from(appSettings).all(); // the read starts the snapshot
        write("server.wrote.meanwhile");
        tx.insert(appSettings).values({ key: "seed", value: "1", updatedAt: new Date(1) }).run();
      }),
    ).toThrow(/database is locked/);
  });

  it("an immediate transaction takes the write lock first, so no other connection can commit in between", () => {
    const { a, write } = twoConnections();
    const db = immediateTransactions(a);
    db.transaction((tx) => {
      tx.select().from(appSettings).all();
      expect(() => write("server.tries.meanwhile")).toThrow(/database is locked/); // it waits instead (here: timeout 0)
      tx.insert(appSettings).values({ key: "seed", value: "1", updatedAt: new Date(1) }).run();
    });
    expect(db.get<{ n: number }>(sql`select count(*) n from app_settings where key = 'seed'`)?.n).toBe(1);
    // an explicit behaviour still wins
    expect(() => db.transaction(() => write("deferred.is.fine"), { behavior: "deferred" })).not.toThrow();
  });
});

describe("e2e helpers open the database one way only", () => {
  it("no e2e file opens SQLite directly or calls openDb outside e2eDb() in support/seed.ts", () => {
    const root = path.resolve(__dirname, "../../../e2e");
    const files: string[] = [];
    const walk = (d: string) =>
      readdirSync(d).forEach((n) => {
        const p = path.join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|mts|mjs|js)$/.test(n)) files.push(p);
      });
    walk(root);
    const offenders = files.flatMap((f) => {
      const text = readFileSync(f, "utf8");
      const rel = path.relative(root, f);
      const hits: string[] = [];
      if (/from ["']better-sqlite3["']|require\(["']better-sqlite3["']\)/.test(text)) hits.push(`${rel}: imports better-sqlite3`);
      const opens = text.match(/\bopenDb\(/g)?.length ?? 0;
      if (opens > 0 && !(rel === path.join("support", "seed.ts") && opens === 1)) hits.push(`${rel}: calls openDb`);
      return hits;
    });
    expect(offenders).toEqual([]);
    expect(readFileSync(path.join(root, "support", "seed.ts"), "utf8")).toMatch(/immediateTransactions\(openDb\(/);
  });
});
