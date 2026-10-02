// Fix round 2: the three root causes behind the re-verification findings.
//   R1 the lock must advance (healthy update => no lock; successful restore => migrated=0)
//   R2 the restore-point record is written only once the switch/restore it describes has succeeded
//   R3 `current` goes back to the old release only after the database restore has succeeded
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeSandbox } from "./sandbox.mjs";

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "rosgrader");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let sb;
beforeEach(async () => {
  sb = await makeSandbox();
});
afterEach(() => sb.close());

const lockDir = () => path.join(sb.root, "shared/update.lock");
const lockState = () => (existsSync(path.join(lockDir(), "state")) ? readFileSync(path.join(lockDir(), "state"), "utf8") : "");
const rpFile = () => path.join(sb.root, "shared/restore-point");
const rp = () => (existsSync(rpFile()) ? readFileSync(rpFile(), "utf8") : "");
const backups = (prefix = "") => readdirSync(sb.backupsDir()).filter((f) => f.startsWith(prefix)).sort();
const restarts = () => sb.log("systemctl.log").split("\n").filter((l) => l.includes("restart rosgrader.target")).length;
const wrapper = (name, body) => {
  const f = path.join(sb.base, "bin", name);
  writeFileSync(f, `#!/usr/bin/env bash\nexport WEBDIR="$1/apps/web"\n${body}\nexec "${path.join(sb.base, "bin", "dbtool")}" "$1" "\${@:2}"\n`);
  chmodSync(f, 0o755);
  return f;
};

async function deployChain(versions) {
  for (const v of versions) assert.equal((await sb.run(["--update", v])).code, 0, v);
}

describe("HIGH K: a healthy update never leaves its lock", () => {
  test("a prune failure after a healthy update is a warning; no lock, nightly backups work, recover has nothing to undo", async () => {
    sb.tag("v0.8.0", { migrations: 2 });
    sb.deploy("v0.8.0");
    for (const [v, m] of [["v0.9.0", 3], ["v0.9.1", 3], ["v0.10.0", 4]]) sb.tag(v, { migrations: m });
    await deployChain(["v0.9.0", "v0.9.1"]);
    const stuck = path.join(sb.root, "releases/v0.8.0/stuck");
    mkdirSync(stuck);
    writeFileSync(path.join(stuck, "f"), "x");
    chmodSync(stuck, 0o500); // rm -rf of this release fails
    try {
      const up = await sb.run(["--update", "v0.10.0"]);
      assert.equal(up.code, 0, up.out);
      assert.equal(sb.current(), "v0.10.0");
      assert.match(up.out, /updated to v0\.10\.0/);
      assert.ok(!existsSync(lockDir()), "the lock is cleared when the update is done");
      sb.write("days-of-grades-on-v0.10.0");
      assert.equal((await sb.run(["backup", "--daily"])).code, 0, "nightly backups are not blocked");
      const rec = await sb.run(["recover"]);
      assert.notEqual(rec.code, 0, "no lock, nothing to recover");
      assert.equal(sb.current(), "v0.10.0");
      assert.match(sb.db(), /days-of-grades-on-v0\.10\.0/);
    } finally {
      chmodSync(stuck, 0o700);
    }
  });

  test("SIGHUP while pruning after a healthy update leaves no lock", async () => {
    sb.tag("v0.8.0", { migrations: 2 });
    sb.deploy("v0.8.0");
    for (const [v, m] of [["v0.9.0", 3], ["v0.9.1", 3], ["v0.10.0", 4]]) sb.tag(v, { migrations: m });
    await deployChain(["v0.9.0", "v0.9.1"]);
    const shim = path.join(sb.base, "shim");
    mkdirSync(shim);
    writeFileSync(path.join(shim, "rm"), `#!/bin/bash\nfor a in "$@"; do [[ "$a" == */releases/v0.8.0 ]] && { touch "${sb.base}/PRUNING"; sleep 3; }; done\nexec /bin/rm "$@"\n`);
    chmodSync(path.join(shim, "rm"), 0o755);
    const child = spawn(CLI, ["--update", "v0.10.0"], { env: { ...sb.env, PATH: `${shim}:${process.env.PATH}` } });
    for (let i = 0; i < 200 && !existsSync(path.join(sb.base, "PRUNING")); i++) await sleep(50);
    child.kill("SIGHUP");
    await new Promise((r) => child.on("close", r));
    assert.equal(sb.current(), "v0.10.0");
    assert.ok(!existsSync(lockDir()), lockState());
    assert.equal((await sb.run(["backup", "--daily"])).code, 0);
  });

  test("recover refuses to undo a finished update: current is the target and everything is healthy", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    assert.equal((await sb.run(["--update", "v0.10.0"])).code, 0);
    sb.write("grades-on-v0.10.0");
    // a lock left by an old crash after the update had already succeeded
    mkdirSync(lockDir());
    writeFileSync(path.join(lockDir(), "state"), "pid=999999\nkind=update\ntarget=v0.10.0\nprevious=v0.9.0\noldprevious=\nphase=health-check\nbackup=\nmigrated=1\n");
    const rec = await sb.run(["recover"]);
    assert.equal(rec.code, 0, rec.out);
    assert.match(rec.out, /update finished|nothing to recover/i);
    assert.equal(sb.current(), "v0.10.0");
    assert.match(sb.db(), /grades-on-v0\.10\.0/);
    assert.ok(!existsSync(lockDir()));
  });
});

describe("MEDIUM C: recover run twice does not restore twice", () => {
  test("after a restore the lock says migrated=0 / restored, so a later recover only restarts and keeps new grades", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4, healthy: false });
    rmSync(path.join(sb.root, "releases/v0.9.0/HEALTHY")); // the old release is unhealthy too (e.g. relay down)
    const up = await sb.run(["--update", "v0.10.0"]);
    assert.notEqual(up.code, 0);
    assert.equal(sb.current(), "v0.9.0");
    assert.equal(sb.db(), "level=3");
    assert.ok(existsSync(lockDir()), "its health check failed too, so the lock stays");
    assert.match(lockState(), /^migrated=0$/m);
    assert.match(lockState(), /^phase=restored$/m);
    sb.write("grade-saved-on-v0.9.0-after-recovery");
    writeFileSync(path.join(sb.root, "releases/v0.9.0/HEALTHY"), "");
    const rec = await sb.run(["recover"]);
    assert.equal(rec.code, 0, rec.out);
    assert.match(sb.db(), /grade-saved-on-v0\.9\.0-after-recovery/, "the grade saved after the first recovery is still in the live DB");
    assert.ok(!existsSync(lockDir()));
    assert.equal(backups("failed-update-").length, 1, "no second safety copy of an already restored database");
  });
});

describe("MEDIUM F/H: current never points at the old release while the database is newer", () => {
  test("RESTORE FAILED keeps current on the target, services stopped and the lock", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4, healthy: false });
    const unreadable = wrapper("dbtool-unreadable", `if [ "$2" = backup ] && [[ "$4" == *pre-update* ]]; then "${path.join(sb.base, "bin", "dbtool")}" "$@"; chmod 000 "$4"; exit 0; fi`);
    const res = await sb.run(["--update", "v0.10.0"], { env: { RG_DBTOOL: unreadable } });
    assert.notEqual(res.code, 0);
    assert.match(res.out, /restore failed/i);
    assert.equal(sb.current(), "v0.10.0", "boot must not start the old release on a migrated database");
    assert.equal(sb.db(), "level=4");
    assert.ok(existsSync(lockDir()));
    assert.equal(restarts(), 1);
  });

  test("a save of the live DB that fails (disk full) aborts with current on the target; recover works after freeing space", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4, healthy: false });
    const flag = path.join(sb.base, "DISKFULL");
    const full = wrapper(
      "dbtool-full",
      `if [ "$2" = backup ] && [[ "$4" == *failed-update* ]] && [ -e "${flag}" ]; then : > "$4"; chmod 500 "$(dirname "$4")"; echo SQLITE_FULL >&2; exit 1; fi`,
    );
    sb.hook(`if [[ "$*" == *"restart rosgrader.target"* ]] && [ "$(basename "$(readlink "${sb.root}/current")")" = v0.10.0 ]; then touch "${flag}"; echo grade-on-new >> "${sb.root}/shared/data/rosgrader.sqlite"; fi`);
    const res = await sb.run(["--update", "v0.10.0"], { env: { RG_DBTOOL: full } });
    try {
      assert.notEqual(res.code, 0);
      assert.match(res.out, /restore aborted/i);
      assert.equal(sb.current(), "v0.10.0");
      assert.match(sb.db(), /grade-on-new/, "the live database was not overwritten");
      assert.ok(existsSync(lockDir()));
    } finally {
      chmodSync(sb.backupsDir(), 0o700);
    }
    sb.hook("");
    const rec = await sb.run(["recover"]);
    assert.equal(rec.code, 0, rec.out);
    assert.equal(sb.current(), "v0.9.0");
    assert.equal(sb.db(), "level=3");
    const copies = backups("failed-update-").filter((f) => !f.endsWith(".files"));
    assert.ok(copies.some((f) => /grade-on-new/.test(readFileSync(path.join(sb.backupsDir(), f), "utf8"))), "the grade is in a safety copy");
  });
});

describe("MEDIUM A: a failed update does not overwrite the restore point of the last good one", () => {
  test("--rollback to v0.9.0 still works after a failed v0.10 -> v0.11", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    assert.equal((await sb.run(["--update", "v0.10.0"])).code, 0);
    sb.write("grade-on-v0.10.0");
    await sleep(1100);
    const before = rp();
    sb.tag("v0.11.0", { migrations: 5, healthy: false });
    assert.notEqual((await sb.run(["--update", "v0.11.0"])).code, 0);
    assert.equal(sb.current(), "v0.10.0");
    assert.equal(rp(), before, "the record still describes v0.9.0 -> v0.10.0");
    const rb = await sb.run(["--rollback", "-y"]);
    assert.equal(rb.code, 0, rb.out);
    assert.equal(sb.current(), "v0.9.0");
    assert.equal(sb.db(), "level=3");
  });

  test("the record of a successful update is written with the time of its backup, once the update succeeded", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    assert.equal((await sb.run(["--update", "v0.10.0"])).code, 0);
    assert.match(rp(), /^release=v0\.9\.0$/m);
    assert.match(rp(), /^for=v0\.10\.0$/m);
  });
});

describe("MEDIUM B: a failed rollback restore can be retried", () => {
  test("the record is rewritten only after restore and switch succeed", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    assert.equal((await sb.run(["--update", "v0.10.0"])).code, 0);
    const pre = backups("pre-update-")[0];
    const record = rp();
    chmodSync(path.join(sb.backupsDir(), pre), 0o000);
    const r1 = await sb.run(["--rollback", "-y"]);
    assert.notEqual(r1.code, 0);
    assert.match(r1.out, /restore failed/i);
    assert.equal(rp(), record, "a failed restore leaves the record that points at the usable backup");
    assert.equal(sb.current(), "v0.10.0");
    chmodSync(path.join(sb.backupsDir(), pre), 0o600);
    assert.equal((await sb.run(["unlock"])).code, 0);
    const r2 = await sb.run(["--rollback", "-y"]);
    assert.equal(r2.code, 0, r2.out);
    assert.equal(sb.current(), "v0.9.0");
    assert.equal(sb.db(), "level=3");
  });
});

describe("MEDIUM E: recover does not touch the database when the services cannot be stopped", () => {
  test("a failed `stop rosgrader.target` aborts the recovery", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4, healthy: false });
    sb.hook(`if [[ "$*" == "--user stop rosgrader.target" ]]; then echo "Job failed (timeout)" >&2; exit 1; fi`);
    const res = await sb.run(["--update", "v0.10.0"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /could not stop/i);
    assert.equal(sb.db(), "level=4", "the database was not replaced while services may still be running");
    assert.equal(sb.current(), "v0.10.0");
    assert.equal(backups("failed-update-").length, 0);
    assert.ok(existsSync(lockDir()));
  });
});

describe("LOW D: recover keeps a release that `previous` points at", () => {
  test("a failed re-deploy of the rolled-back-from release leaves it on disk, so --rollback still works", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    assert.equal((await sb.run(["--update", "v0.10.0"])).code, 0);
    assert.equal((await sb.run(["--rollback", "-y"])).code, 0);
    assert.equal(sb.previous(), "v0.10.0");
    sb.hook(`if [[ "$*" == *"restart rosgrader.target"* ]] && [ "$(basename "$(readlink "${sb.root}/current")")" = v0.10.0 ]; then exit 1; fi`);
    const up = await sb.run(["--update", "v0.10.0"]);
    assert.notEqual(up.code, 0);
    assert.equal(sb.current(), "v0.9.0");
    assert.equal(sb.previous(), "v0.10.0");
    assert.ok(existsSync(path.join(sb.root, "releases/v0.10.0")), "the release previous points at is not deleted");
    sb.hook("");
    const rb = await sb.run(["--rollback", "-y"]);
    assert.equal(rb.code, 0, rb.out);
    assert.equal(sb.current(), "v0.10.0");
  });

  test("legit moves still work: hotfix on the rolled-back line, same version refused, forward again", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    assert.equal((await sb.run(["--update", "v0.10.0"])).code, 0);
    assert.equal((await sb.run(["--rollback", "-y"])).code, 0);
    sb.tag("v0.9.1", { migrations: 3 });
    assert.equal((await sb.run(["--update", "v0.9.1"])).code, 0);
    assert.equal(sb.current(), "v0.9.1");
    const same = await sb.run(["--update", "v0.9.1"]);
    assert.notEqual(same.code, 0);
    assert.match(same.out, /already/);
    assert.equal((await sb.run(["--update", "v0.10.0"])).code, 0);
    assert.equal(sb.current(), "v0.10.0");
    assert.match(sb.db(), /level=4/);
  });
});

describe("LOW: unreadable database level and malformed records", () => {
  test("--update refuses when the database level cannot be read, instead of assuming 0", async () => {
    sb.tag("v0.9.0", { migrations: 5 });
    sb.deploy("v0.9.0");
    sb.tag("v0.9.1", { migrations: 3 });
    const broken = wrapper("dbtool-nolevel", `if [ "$2" = level ]; then echo "SQLITE_CORRUPT" >&2; exit 1; fi`);
    const res = await sb.run(["--update", "v0.9.1"], { env: { RG_DBTOOL: broken } });
    assert.notEqual(res.code, 0);
    assert.match(res.out, /cannot read the database level/i);
    assert.equal(sb.current(), "v0.9.0");
    assert.ok(!existsSync(path.join(sb.root, "releases/v0.9.1/BUILT")), "refused before building");
    assert.ok(!existsSync(lockDir()));
  });

  test("--rollback refuses a restore-point record whose level is not a number", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    assert.equal((await sb.run(["--update", "v0.10.0"])).code, 0);
    writeFileSync(rpFile(), rp().replace(/^level=.*$/m, "level=abc"));
    const res = await sb.run(["--rollback", "-y"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /restore point/i);
    assert.equal(sb.current(), "v0.10.0");
    assert.equal(sb.db(), "level=4");
  });

  test("a forward rollback whose migration fails puts the old state back, and reports when that restore fails too", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    assert.equal((await sb.run(["--update", "v0.10.0"])).code, 0);
    assert.equal((await sb.run(["--rollback", "-y"])).code, 0);
    const bad = wrapper(
      "dbtool-badmigrate",
      `if [ "$2" = migrate ]; then echo "migration exploded" >&2; exit 1; fi
if [ "$2" = backup ] && [[ "$4" == *pre-rollback* ]]; then "${path.join(sb.base, "bin", "dbtool")}" "$@"; chmod 000 "$4"; exit 0; fi`,
    );
    const res = await sb.run(["--rollback"], { env: { RG_DBTOOL: bad } });
    assert.notEqual(res.code, 0);
    assert.match(res.out, /restore failed/i);
    assert.ok(existsSync(lockDir()), "the lock stays when the way back failed");
  });
});

describe("LOW: backup health counts only the daily backups", () => {
  test("a fresh manual backup does not hide a stale nightly one", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    const { utimesSync } = await import("node:fs");
    const old = path.join(sb.backupsDir(), "daily-20260801-030000.sqlite");
    writeFileSync(old, "x");
    const longAgo = new Date(Date.now() - 40 * 3600 * 1000);
    utimesSync(old, longAgo, longAgo);
    assert.equal((await sb.run(["backup"])).code, 0); // manual
    assert.match((await sb.run(["status"])).stdout, /WARNING.*older than 36 hours/i);
  });
});
