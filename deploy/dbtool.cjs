#!/usr/bin/env node
// Database helper for the `rosgrader` updater. Uses the release's own better-sqlite3 and drizzle migrations, so it
// always matches the schema that release expects.
//   node dbtool.cjs <release-dir> level   <db>          prints the number of applied migrations (0 if none)
//   node dbtool.cjs <release-dir> migrate <db>          applies pending migrations, prints the new level
//   node dbtool.cjs <release-dir> backup  <db> <dest>   consistent single-file copy (WAL included); never overwrites
//   node dbtool.cjs <release-dir> inventory <db>        read-only: "<table>\t<rows>" for every table, sorted by name
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");

function usage(message) {
  process.stderr.write(`dbtool: ${message}\nusage: dbtool.cjs <release-dir> level|migrate|inventory <db> | backup <db> <dest>\n`);
  process.exit(2);
}

const [releaseDir, op, dbPath, dest] = process.argv.slice(2);
if (!releaseDir || !op || !dbPath) usage("missing arguments");

const webDir = path.join(path.resolve(releaseDir), "apps", "web");
const requireWeb = createRequire(path.join(webDir, "package.json"));
const Database = requireWeb("better-sqlite3");

function level(file) {
  if (!fs.existsSync(file)) return 0;
  const db = new Database(file, { readonly: true });
  try {
    const table = db.prepare("select name from sqlite_master where type = 'table' and name = '__drizzle_migrations'").get();
    return table ? db.prepare("select count(*) as n from __drizzle_migrations").get().n : 0;
  } finally {
    db.close();
  }
}

function migrate(file) {
  const { drizzle } = requireWeb("drizzle-orm/better-sqlite3");
  const { migrate: run } = requireWeb("drizzle-orm/better-sqlite3/migrator");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  try {
    // Same pragmas, in the same order, as the app's openDb, so the migrations run under the same rules: busy_timeout
    // first, so the WAL switch waits for another connection (better-sqlite3 also defaults to 5 s; this says so).
    db.pragma("busy_timeout = 5000");
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    run(drizzle(db), { migrationsFolder: path.join(webDir, "drizzle") });
  } finally {
    db.close();
  }
}

async function backup(file, target) {
  if (!target) usage("backup needs a destination");
  if (!fs.existsSync(file)) throw new Error(`database not found: ${file}`);
  if (fs.existsSync(target)) throw new Error(`refusing to overwrite ${target}`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    await db.backup(target);
  } finally {
    db.close();
  }
}

// S48: what a server transfer must bring across unchanged (rosgrader --server-transfer / --server-host compare it).
function inventory(file) {
  if (!fs.existsSync(file)) throw new Error(`database not found: ${file}`);
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const tables = db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name").all();
    return tables.map(({ name }) => `${name}\t${db.prepare(`select count(*) as n from "${name.replace(/"/g, '""')}"`).get().n}\n`).join("");
  } finally {
    db.close();
  }
}

async function main() {
  if (op === "level") {
    process.stdout.write(`${level(dbPath)}\n`);
  } else if (op === "migrate") {
    migrate(dbPath);
    process.stdout.write(`${level(dbPath)}\n`);
  } else if (op === "backup") {
    await backup(dbPath, dest);
  } else if (op === "inventory") {
    process.stdout.write(inventory(dbPath));
  } else {
    usage(`unknown operation '${op}'`);
  }
}

main().catch((error) => {
  process.stderr.write(`dbtool: ${error.message}\n`);
  process.exit(1);
});
