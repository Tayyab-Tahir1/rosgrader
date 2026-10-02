// Data-safety scenarios from the independent review (fix round 1): what happens to grades when an update fails,
// is interrupted or rolled back, and which backup a rollback restores.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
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

const files = (prefix) => (existsSync(sb.backupsDir()) ? readdirSync(sb.backupsDir()).filter((f) => f.startsWith(prefix)).sort() : []);
const read = (f) => readFileSync(path.join(sb.backupsDir(), f), "utf8");
const lockDir = () => path.join(sb.root, "shared/update.lock");
const restarts = () => sb.log("systemctl.log").split("\n").filter((l) => l.includes("restart rosgrader.target")).length;

/** The fake web app of a release saves a grade whenever the target restarts while `version` is current. */
function appSavesGradeOn(version, line) {
  sb.hook(`if [[ "$*" == *"restart rosgrader.target"* ]] && [ "$(basename "$(readlink "${sb.root}/current")")" = ${version} ]; then echo "${line}" >> "${sb.root}/shared/data/rosgrader.sqlite"; fi`);
}

describe("HIGH 1: recovery never destroys writes made during a failed attempt", () => {
  test("a grade saved by the new release during the health window survives in failed-update-*", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4, healthy: false });
    appSavesGradeOn("v0.10.0", "grade-saved-on-v0.10.0");
    const res = await sb.run(["--update", "v0.10.0"]);
    assert.notEqual(res.code, 0);
    assert.equal(sb.current(), "v0.9.0");
    assert.equal(sb.db(), "level=3", "the old schema is restored so the old release can run");
    const kept = files("failed-update-v0.9.0-to-v0.10.0-");
    assert.equal(kept.length, 1, kept.join());
    assert.match(read(kept[0]), /grade-saved-on-v0\.10\.0/);
    assert.ok(res.out.includes(kept[0]), "the output names the safety copy");
  });

  test("a grade the old release saved just before the stop is in the restore point", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4, healthy: false });
    sb.hook(`if [[ "$*" == *"stop rosgrader-web"* ]]; then echo "grade-just-before-stop" >> "${sb.root}/shared/data/rosgrader.sqlite"; fi`);
    const res = await sb.run(["--update", "v0.10.0"]);
    assert.notEqual(res.code, 0);
    assert.match(sb.db(), /grade-just-before-stop/, "restored database has it");
    assert.match(read(files("pre-update-v0.9.0-to-v0.10.0-")[0]), /grade-just-before-stop/);
  });

  test("the restore-point backup is taken after web has stopped", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    sb.tag("v0.9.1");
    sb.hook(`if [[ "$*" == *"stop rosgrader-web"* ]]; then touch "${sb.base}/stopped"; fi`);
    // the fake dbtool refuses to back up unless web has already been stopped
    const orig = readFileSync(path.join(sb.base, "bin/dbtool"), "utf8");
    writeFileSync(path.join(sb.base, "bin/dbtool"), orig.replace("backup) ", `backup) [ -e "${sb.base}/stopped" ] || { echo "backup before stop" >&2; exit 1; }; `));
    const res = await sb.run(["--update", "v0.9.1"]);
    assert.equal(res.code, 0, res.out);
  });

  test("an update aborts before touching anything when web cannot be stopped", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    sb.hook(`if [[ "$*" == *"stop rosgrader-web"* ]]; then echo "bus error" >&2; exit 1; fi`);
    const res = await sb.run(["--update", "v0.10.0"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /could not stop/i);
    assert.equal(sb.db(), "level=3", "no migration ran");
    assert.equal(sb.current(), "v0.9.0");
    assert.ok(!existsSync(lockDir()), "nothing half-done, so no lock");
    assert.equal(restarts(), 0);
  });

  test("a backup that fails after the stop restarts the old release unchanged", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    writeFileSync(path.join(sb.base, "FAIL_BACKUP"), "");
    const res = await sb.run(["--update", "v0.10.0"]);
    assert.notEqual(res.code, 0);
    assert.equal(sb.current(), "v0.9.0");
    assert.equal(sb.db(), "level=3");
    assert.equal(restarts(), 1, "the stopped services are started again");
  });
});

describe("HIGH 2: rollback restores the recorded restore point, not a file picked by name", () => {
  test("an update records the restore point (backup, release, level, time)", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    await sb.run(["--update", "v0.10.0"]);
    const rp = readFileSync(path.join(sb.root, "shared/restore-point"), "utf8");
    assert.match(rp, /^backup=.*pre-update-v0\.9\.0-to-v0\.10\.0-.*\.sqlite$/m);
    assert.match(rp, /^release=v0\.9\.0$/m);
    assert.match(rp, /^for=v0\.10\.0$/m);
    assert.match(rp, /^level=3$/m);
    assert.match(rp, /^time=\d{4}-\d{2}-\d{2}T/m);
  });

  test("update -> rollback -> grade C -> forward -> grade D -> rollback keeps grade C", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    sb.write("grade-A");
    assert.equal((await sb.run(["--update", "v0.10.0"])).code, 0);
    sb.write("grade-B-on-new");
    await sleep(1100);
    assert.equal((await sb.run(["--rollback", "-y"])).code, 0);
    assert.equal(sb.current(), "v0.9.0");
    assert.doesNotMatch(sb.db(), /grade-B/, "B was written on the new schema and is dropped with the restore");
    assert.match(sb.db(), /grade-A/);
    sb.write("grade-C-on-old");
    await sleep(1100);
    const fwd = await sb.run(["--rollback"]);
    assert.equal(fwd.code, 0, fwd.out);
    assert.equal(sb.current(), "v0.10.0");
    assert.match(sb.db(), /grade-C-on-old/, "going forward keeps the database");
    assert.match(sb.db(), /level=4/, "and migrates it for the newer release");
    sb.write("grade-D-on-new-again");
    await sleep(1100);
    const back = await sb.run(["--rollback"], { input: "y\n" });
    assert.equal(back.code, 0, back.out);
    assert.equal(sb.current(), "v0.9.0");
    assert.match(sb.db(), /grade-C-on-old/, "the restore point is the state when v0.9.0 last served, grade C included");
    assert.doesNotMatch(sb.db(), /grade-D/);
  });

  test("the prompt names the restore point's time", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    await sb.run(["--update", "v0.10.0"]);
    const time = readFileSync(path.join(sb.root, "shared/restore-point"), "utf8").match(/^time=(.*)$/m)[1];
    const res = await sb.run(["--rollback"], { input: "n\n" });
    assert.notEqual(res.code, 0);
    assert.ok(res.stderr.includes(`grades saved after ${time}`), res.stderr);
    assert.match(res.stderr, /y\/N/);
  });

  test("a rollback that needs a restore refuses when the record is missing", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    await sb.run(["--update", "v0.10.0"]);
    rmSync(path.join(sb.root, "shared/restore-point"));
    const res = await sb.run(["--rollback", "-y"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /restore point/i);
    assert.equal(sb.current(), "v0.10.0");
    assert.equal(sb.db(), "level=4");
  });

  test("a rollback that needs a restore refuses when the record belongs to other releases", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    await sb.run(["--update", "v0.10.0"]);
    const f = path.join(sb.root, "shared/restore-point");
    writeFileSync(f, readFileSync(f, "utf8").replace("release=v0.9.0", "release=v0.1.0"));
    const res = await sb.run(["--rollback", "-y"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /restore point/i);
    assert.equal(sb.db(), "level=4");
  });
});

describe("HIGH 2: rosgrader recover after a crash", () => {
  test("SIGKILL during the migration, then `recover` lands on the old release with the restore point", async () => {
    sb.tag("v0.8.0", { migrations: 2 });
    sb.deploy("v0.8.0");
    sb.tag("v0.9.0", { migrations: 3 });
    assert.equal((await sb.run(["--update", "v0.9.0"])).code, 0);
    sb.write("weeks-of-grades-on-v0.9.0");
    await sleep(1100);
    sb.tag("v0.10.0", { migrations: 4 });
    const crash = path.join(sb.base, "bin", "dbtool-crash");
    writeFileSync(crash, `#!/usr/bin/env bash\nexport WEBDIR="$1/apps/web"\n"${path.join(sb.base, "bin", "dbtool")}" "$1" "\${@:2}"\nif [ "$2" = migrate ]; then kill -9 $PPID; fi\n`);
    chmodSync(crash, 0o755);
    const killed = await sb.run(["--update", "v0.10.0"], { env: { RG_DBTOOL: crash } });
    assert.notEqual(killed.code, 0);
    assert.ok(existsSync(lockDir()), "the crash left the lock");
    assert.equal(sb.db().includes("level=4"), true, "the DB was migrated before the crash");
    const msg = await sb.run(["--update", "v0.10.0"]);
    assert.match(msg.out, /rosgrader recover/);
    const early = await sb.run(["--rollback", "-y"]);
    assert.notEqual(early.code, 0, "--rollback refuses while the lock is held");
    const rec = await sb.run(["recover"]);
    assert.equal(rec.code, 0, rec.out);
    assert.equal(sb.current(), "v0.9.0");
    assert.equal(sb.previous(), "v0.8.0");
    assert.match(sb.db(), /weeks-of-grades-on-v0\.9\.0/);
    assert.match(sb.db(), /level=3/);
    assert.ok(!existsSync(lockDir()), "recover clears the lock");
    assert.equal(files("failed-update-v0.9.0-to-v0.10.0-").length, 1, "the half-migrated DB is kept");
    assert.ok(restarts() >= 2);
  });

  test("a crash before anything was stopped needs no recovery and the message does not suggest --rollback", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    sb.tag("v0.9.1");
    mkdirSync(lockDir());
    writeFileSync(path.join(lockDir(), "state"), "pid=999999\ntarget=v0.9.1\nprevious=v0.9.0\nphase=building\nkind=update\n");
    const res = await sb.run(["--update", "v0.9.1"]);
    assert.notEqual(res.code, 0);
    assert.doesNotMatch(res.out, /--rollback/);
    assert.match(res.out, /nothing was changed|never stopped/i);
    const rec = await sb.run(["recover"]);
    assert.equal(rec.code, 0, rec.out);
    assert.ok(!existsSync(lockDir()));
    assert.equal(sb.log("systemctl.log"), "", "nothing was stopped or restarted");
  });

  test("recover refuses while the update's process is still alive, and with no lock", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    assert.notEqual((await sb.run(["recover"])).code, 0);
    mkdirSync(lockDir());
    writeFileSync(path.join(lockDir(), "state"), `pid=${process.pid}\ntarget=v0.9.1\nprevious=v0.9.0\nphase=migrating\nkind=update\n`);
    const res = await sb.run(["recover"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /still running/i);
  });

  test("SIGHUP during the health check rolls back like SIGTERM", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4, healthy: false });
    const child = spawn(CLI, ["--update", "v0.10.0"], { env: { ...sb.env, RG_HEALTH_TIMEOUT: "20" } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    for (let i = 0; i < 200; i++) {
      try {
        if (readFileSync(path.join(lockDir(), "state"), "utf8").includes("phase=health-check")) break;
      } catch {}
      await sleep(50);
    }
    child.kill("SIGHUP");
    await new Promise((resolve) => child.on("close", resolve));
    assert.equal(sb.current(), "v0.9.0", out);
    assert.equal(sb.db(), "level=3", out);
  });
});

describe("MEDIUM 3: a failed restore is never reported as success", () => {
  test("an unreadable backup keeps the lock, leaves the live DB untouched and does not restart", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4, healthy: false });
    const wrap = path.join(sb.base, "bin", "dbtool-unreadable");
    writeFileSync(wrap, `#!/usr/bin/env bash\nset -euo pipefail\nexport WEBDIR="$1/apps/web"\n"${path.join(sb.base, "bin", "dbtool")}" "$1" "\${@:2}"\nif [ "$2" = backup ] && [[ "$4" == *pre-update* ]]; then chmod 000 "$4"; fi\n`);
    chmodSync(wrap, 0o755);
    const res = await sb.run(["--update", "v0.10.0"], { env: { RG_DBTOOL: wrap } });
    assert.notEqual(res.code, 0);
    assert.doesNotMatch(res.out, /restored from/i);
    assert.match(res.out, /restore failed/i);
    assert.ok(existsSync(lockDir()), "the lock stays");
    assert.equal(sb.db(), "level=4", "live DB untouched");
    assert.equal(restarts(), 1, "no second restart on a database we could not restore");
    assert.equal(files("failed-update-").length, 1, "the live DB was still saved first");
  });
});

describe("MEDIUM 4: no silent downgrades", () => {
  test("--update to an older tag is refused and points to --rollback", async () => {
    sb.tag("v0.8.0", { migrations: 3 });
    sb.tag("v0.9.0", { migrations: 5 });
    sb.deploy("v0.9.0");
    const res = await sb.run(["--update", "v0.8.0"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /older/i);
    assert.match(res.out, /--rollback/);
    assert.equal(sb.current(), "v0.9.0");
    assert.equal(sb.db(), "level=5");
  });

  test("a newer tag whose schema is older than the database is refused before building", async () => {
    sb.tag("v0.9.0", { migrations: 5 });
    sb.deploy("v0.9.0");
    sb.tag("v0.9.1", { migrations: 3 });
    const res = await sb.run(["--update", "v0.9.1"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /schema/i);
    assert.ok(!existsSync(path.join(sb.root, "releases/v0.9.1/BUILT")));
    assert.equal(sb.db(), "level=5");
  });
});

describe("LOW 5: a failed first deploy leaves nothing to start at boot", () => {
  test("`current` is removed so the broken release is not the active one, and a retry works", async () => {
    sb.tag("v0.9.0", { healthy: false });
    const res = await sb.run(["--update", "v0.9.0"]);
    assert.notEqual(res.code, 0);
    assert.ok(!existsSync(path.join(sb.root, "current")));
    assert.ok(!existsSync(lockDir()));
    sb.tag("v0.9.1", { healthy: true });
    const retry = await sb.run(["--update", "v0.9.1"]);
    assert.equal(retry.code, 0, retry.out);
    assert.equal(sb.current(), "v0.9.1");
  });
});

describe("LOW 7/8: backup health and naming", () => {
  test("`backup` writes manual-*, `backup --daily` writes daily-*, and manual ones never count toward the daily prune", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    for (let day = 1; day <= 14; day++) writeFileSync(path.join(sb.backupsDir(), `daily-202609${String(day).padStart(2, "0")}-030000.sqlite`), "x");
    for (let i = 0; i < 3; i++) writeFileSync(path.join(sb.backupsDir(), `manual-20260930-00000${i}.sqlite`), "x");
    assert.equal((await sb.run(["backup"])).code, 0);
    assert.equal(files("manual-").length, 4);
    assert.equal(files("daily-").length, 14, "a manual backup does not push a daily one out");
    assert.equal((await sb.run(["backup", "--daily"])).code, 0);
    assert.equal(files("daily-").length, 14);
    assert.equal(files("manual-").length, 4, "manual backups are never pruned");
    assert.ok(!files("daily-").includes("daily-20260901-030000.sqlite"));
  });

  test("backup refuses while an update lock exists", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    mkdirSync(lockDir());
    writeFileSync(path.join(lockDir(), "state"), `pid=${process.pid}\nphase=migrating\n`);
    const res = await sb.run(["backup"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /update/i);
    assert.equal(files("manual-").length, 0);
  });

  test("status warns when the newest backup is older than 36 hours, and stays quiet when fresh", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    const old = path.join(sb.backupsDir(), "daily-20260801-030000.sqlite");
    writeFileSync(old, "x");
    const longAgo = new Date(Date.now() - 40 * 3600 * 1000);
    utimesSync(old, longAgo, longAgo);
    const stale = await sb.run(["status"]);
    assert.match(stale.stdout, /WARNING.*backup.*older than 36 hours/i);
    assert.equal((await sb.run(["backup", "--daily"])).code, 0);
    assert.doesNotMatch((await sb.run(["status"])).stdout, /WARNING.*backup/i);
  });

  test("status shows the marker the failing backup service leaves, and the next good backup clears it", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    writeFileSync(path.join(sb.root, "shared/backup-failed"), "2026-10-02T03:00:00+0300\n");
    assert.match((await sb.run(["status"])).stdout, /WARNING.*last backup FAILED.*2026-10-02T03:00:00/);
    assert.equal((await sb.run(["backup", "--daily"])).code, 0);
    assert.ok(!existsSync(path.join(sb.root, "shared/backup-failed")));
  });

  test("status says so when there is no backup yet, without alarming", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    assert.match((await sb.run(["status"])).stdout, /no (nightly )?backup yet/i);
  });
});
