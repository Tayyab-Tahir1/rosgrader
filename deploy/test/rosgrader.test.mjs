import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import { makeSandbox } from "./sandbox.mjs";

let sb;
beforeEach(async () => {
  sb = await makeSandbox();
});
afterEach(() => sb.close());

const backups = () => (existsSync(path.join(sb.root, "shared/backups")) ? readdirSync(path.join(sb.root, "shared/backups")).sort() : []);

describe("version parsing and --version", () => {
  test("--version prints the active release, its git sha and the data dir", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: sb.src, encoding: "utf8" }).trim();
    const res = await sb.run(["--version"]);
    assert.equal(res.code, 0, res.out);
    assert.match(res.stdout, /v0\.9\.0/);
    assert.ok(res.stdout.includes(sha), res.stdout);
    assert.ok(res.stdout.includes(path.join(sb.root, "shared/data")), res.stdout);
  });

  test("--version works before the first deploy", async () => {
    const res = await sb.run(["--version"]);
    assert.equal(res.code, 0, res.out);
    assert.match(res.stdout, /not deployed/i);
  });

  test("the default update target is the highest semver tag, not the newest or a pre-release", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0");
    sb.tag("v0.9.5");
    sb.tag("v0.11.0-rc1");
    const res = await sb.run(["--update"]);
    assert.equal(res.code, 0, res.out);
    assert.equal(sb.current(), "v0.10.0");
  });
});

describe("--check", () => {
  test("lists newer tags with their changelog sections and ignores older ones", async () => {
    sb.tag("v0.9.0", { changelog: "- old stuff" });
    sb.deploy("v0.9.0");
    sb.tag("v0.9.1", { changelog: "- fixed the thing" });
    sb.tag("v0.10.0", { changelog: "- brand new feature" });
    const res = await sb.run(["--check"]);
    assert.equal(res.code, 0, res.out);
    assert.match(res.stdout, /v0\.10\.0/);
    assert.match(res.stdout, /v0\.9\.1/);
    assert.match(res.stdout, /fixed the thing/);
    assert.match(res.stdout, /brand new feature/);
    assert.doesNotMatch(res.stdout, /old stuff/);
  });

  test("says so when already on the latest release", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    const res = await sb.run(["--check"]);
    assert.equal(res.code, 0, res.out);
    assert.match(res.stdout, /up to date/i);
  });
});

describe("--update", () => {
  test("builds the new release, backs up, migrates, switches current, restarts and passes the health check", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4, unit: "new unit file" });
    const res = await sb.run(["--update", "v0.10.0"]);
    assert.equal(res.code, 0, res.out);
    assert.equal(sb.current(), "v0.10.0");
    assert.equal(sb.previous(), "v0.9.0");
    assert.ok(existsSync(path.join(sb.root, "releases/v0.10.0/BUILT")));
    assert.equal(sb.db(), "level=4");
    assert.ok(backups().some((f) => f.startsWith("pre-update-v0.9.0-to-v0.10.0-")), backups().join());
    const calls = sb.log("systemctl.log");
    assert.match(calls, /stop rosgrader-web/);
    assert.match(calls, /restart rosgrader\.target/);
    assert.ok(calls.indexOf("stop rosgrader-web") < calls.indexOf("restart rosgrader.target"));
    assert.ok(!existsSync(path.join(sb.root, "shared/update.lock")), "lock released");
    assert.match(readFileSync(path.join(sb.root, "shared/update.log"), "utf8"), /v0\.10\.0/);
  });

  test("the backup is taken before web stops, so the old version serves during build and backup", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    sb.tag("v0.9.1");
    // The fake build records whether web had been stopped yet.
    writeFileSync(
      path.join(sb.base, "bin/build"),
      `#!/usr/bin/env bash\nif grep -q "stop" "${sb.base}/systemctl.log" 2>/dev/null; then echo STOPPED_EARLY > "${sb.base}/early"; fi\ntouch "$1/BUILT"\n`,
    );
    const res = await sb.run(["--update", "v0.9.1"]);
    assert.equal(res.code, 0, res.out);
    assert.ok(!existsSync(path.join(sb.base, "early")));
  });

  test("a failed health check switches back, restores the DB because migrations ran, and exits non-zero", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4, healthy: false });
    const res = await sb.run(["--update", "v0.10.0"]);
    assert.notEqual(res.code, 0);
    assert.equal(sb.current(), "v0.9.0");
    assert.equal(sb.db(), "level=3", "pre-update backup restored");
    assert.match(res.out, /rolled back/i);
    assert.match(res.out, /restored/i);
    assert.match(sb.log("systemctl.log"), /restart rosgrader\.target[\s\S]*restart rosgrader\.target/, "target restarted again on the old release");
    assert.ok(!existsSync(path.join(sb.root, "shared/update.lock")), "lock cleared after a successful automatic rollback");
  });

  test("a failed health check without migrations switches back and leaves the DB alone", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    writeFileSync(path.join(sb.root, "shared/data/rosgrader.sqlite"), "level=3\nlive-grade-saved-meanwhile\n");
    sb.tag("v0.9.1", { migrations: 3, healthy: false });
    const res = await sb.run(["--update", "v0.9.1"]);
    assert.notEqual(res.code, 0);
    assert.equal(sb.current(), "v0.9.0");
    assert.match(readFileSync(path.join(sb.root, "shared/data/rosgrader.sqlite"), "utf8"), /live-grade-saved-meanwhile/);
    assert.match(res.out, /no migrations ran|database left as is/i);
  });

  test("a build failure changes nothing and never stops the running version", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    sb.tag("v0.9.1", { buildFails: true });
    const res = await sb.run(["--update", "v0.9.1"]);
    assert.notEqual(res.code, 0);
    assert.equal(sb.current(), "v0.9.0");
    assert.doesNotMatch(sb.log("systemctl.log"), /stop|restart/);
    assert.ok(!existsSync(path.join(sb.root, "releases/v0.9.1")), "half-built release removed");
    assert.ok(!existsSync(path.join(sb.root, "shared/update.lock")));
  });

  test("a leftover lock from an interrupted update refuses a new one and changes nothing", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    sb.tag("v0.9.1");
    mkdirSync(path.join(sb.root, "shared/update.lock"));
    writeFileSync(path.join(sb.root, "shared/update.lock/state"), "pid=999999\ntarget=v0.9.1\nphase=migrating\n");
    const res = await sb.run(["--update", "v0.9.1"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /previous update|half-done|interrupted/i);
    assert.match(res.out, /unlock/);
    assert.equal(sb.current(), "v0.9.0");
    assert.equal(sb.log("systemctl.log"), "");
  });

  test("`unlock` clears a stale lock but refuses while its process is alive", async () => {
    mkdirSync(path.join(sb.root, "shared/update.lock"), { recursive: true });
    writeFileSync(path.join(sb.root, "shared/update.lock/state"), `pid=${process.pid}\n`);
    const alive = await sb.run(["unlock"]);
    assert.notEqual(alive.code, 0);
    writeFileSync(path.join(sb.root, "shared/update.lock/state"), "pid=999999\n");
    const stale = await sb.run(["unlock"]);
    assert.equal(stale.code, 0, stale.out);
    assert.ok(!existsSync(path.join(sb.root, "shared/update.lock")));
  });

  test("refuses a target that is not a vMAJOR.MINOR.PATCH tag, including shell metacharacters", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    for (const bad of ["main", "0.9.1", 'v0.9.1; touch "$HOME/pwned"', "../v0.9.1", "v0.9.1-rc1"]) {
      const res = await sb.run(["--update", bad]);
      assert.notEqual(res.code, 0, bad);
    }
    assert.ok(!existsSync(path.join(sb.base, "pwned")));
  });

  test("refuses an unknown tag and updating to the version already running", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    assert.notEqual((await sb.run(["--update", "v7.7.7"])).code, 0);
    const same = await sb.run(["--update", "v0.9.0"]);
    assert.notEqual(same.code, 0);
    assert.match(same.out, /already/i);
  });

  test("a first deploy has nothing to roll back to and no DB to back up", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    const res = await sb.run(["--update", "v0.9.0"]);
    assert.equal(res.code, 0, res.out);
    assert.equal(sb.current(), "v0.9.0");
    assert.equal(sb.db(), "level=3");
    assert.deepEqual(backups().filter((f) => f.startsWith("pre-update")), []);
  });

  test("a failed first deploy stops the units instead of leaving a broken service running", async () => {
    sb.tag("v0.9.0", { healthy: false });
    const res = await sb.run(["--update", "v0.9.0"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /nothing to roll back/i);
    assert.match(sb.log("systemctl.log"), /stop rosgrader\.target/);
  });

  test("installs the release's unit files and CLI, reloading systemd", async () => {
    sb.tag("v0.9.0", { unit: "old unit" });
    sb.deploy("v0.9.0");
    sb.tag("v0.9.1", { unit: "new unit" });
    const res = await sb.run(["--update", "v0.9.1"]);
    assert.equal(res.code, 0, res.out);
    assert.equal(readFileSync(path.join(sb.unitDir, "rosgrader-web.service"), "utf8").trim(), "new unit");
    assert.match(readFileSync(path.join(sb.binDir, "rosgrader"), "utf8"), /cli v0\.9\.1/);
    assert.match(sb.log("systemctl.log"), /daemon-reload/);
  });
});

describe("--rollback", () => {
  async function twoReleases({ oldLevel, newLevel }) {
    sb.tag("v0.9.0", { migrations: oldLevel });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: newLevel });
    const up = await sb.run(["--update", "v0.10.0"]);
    assert.equal(up.code, 0, up.out);
  }

  test("without a schema change it switches back with no prompt and keeps the DB", async () => {
    await twoReleases({ oldLevel: 3, newLevel: 3 });
    writeFileSync(path.join(sb.root, "shared/data/rosgrader.sqlite"), "level=3\ngrade-saved-on-new\n");
    const res = await sb.run(["--rollback"]);
    assert.equal(res.code, 0, res.out);
    assert.equal(sb.current(), "v0.9.0");
    assert.match(readFileSync(path.join(sb.root, "shared/data/rosgrader.sqlite"), "utf8"), /grade-saved-on-new/);
  });

  test("with a lower migration level it warns about lost grades and does nothing on N", async () => {
    await twoReleases({ oldLevel: 3, newLevel: 4 });
    const res = await sb.run(["--rollback"], { input: "n\n" });
    assert.notEqual(res.code, 0);
    assert.match(res.out, /grades saved since/i);
    assert.match(res.out, /y\/N/);
    assert.equal(sb.current(), "v0.10.0");
    assert.equal(sb.db(), "level=4");
  });

  test("on y it restores the pre-update backup and switches back", async () => {
    await twoReleases({ oldLevel: 3, newLevel: 4 });
    const res = await sb.run(["--rollback"], { input: "y\n" });
    assert.equal(res.code, 0, res.out);
    assert.equal(sb.current(), "v0.9.0");
    assert.equal(sb.db(), "level=3");
    assert.ok(backups().some((f) => f.startsWith("pre-rollback-")), "the DB being replaced is kept first");
  });

  test("refuses when there is no previous release", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    const res = await sb.run(["--rollback"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /no previous release/i);
  });
});

describe("backup and pruning", () => {
  test("`backup` writes a timestamped copy of the DB", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    const res = await sb.run(["backup"]);
    assert.equal(res.code, 0, res.out);
    const made = backups().filter((f) => f.startsWith("daily-"));
    assert.equal(made.length, 1);
    assert.equal(readFileSync(path.join(sb.root, "shared/backups", made[0]), "utf8").trim(), "level=3");
  });

  test("keeps the newest 14 daily backups and every pre-update backup", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    const dir = path.join(sb.root, "shared/backups");
    for (let day = 1; day <= 20; day++) {
      const f = path.join(dir, `daily-202609${String(day).padStart(2, "0")}-030000.sqlite`);
      writeFileSync(f, "x");
      utimesSync(f, new Date(2026, 8, day), new Date(2026, 8, day));
    }
    writeFileSync(path.join(dir, "pre-update-v0.8.0-to-v0.9.0-20260901-000000.sqlite"), "x");
    const res = await sb.run(["backup"]);
    assert.equal(res.code, 0, res.out);
    const files = backups();
    assert.equal(files.filter((f) => f.startsWith("daily-")).length, 14);
    assert.ok(!files.includes("daily-20260901-030000.sqlite"), "oldest dailies pruned");
    assert.ok(files.includes("pre-update-v0.8.0-to-v0.9.0-20260901-000000.sqlite"), "pre-update backups are never pruned");
  });

  test("an update keeps the last 3 releases, always including current and previous", async () => {
    for (const v of ["v0.9.0", "v0.9.1", "v0.9.2", "v0.9.3", "v0.9.4"]) sb.tag(v);
    sb.deploy("v0.9.0");
    for (const v of ["v0.9.1", "v0.9.2", "v0.9.3", "v0.9.4"]) {
      const res = await sb.run(["--update", v]);
      assert.equal(res.code, 0, res.out);
    }
    const kept = readdirSync(path.join(sb.root, "releases")).sort();
    assert.deepEqual(kept, ["v0.9.2", "v0.9.3", "v0.9.4"]);
    assert.equal(sb.previous(), "v0.9.3");
  });
});

describe("status, logs, help", () => {
  test("status shows version, unit states, health and disk use", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    const res = await sb.run(["status"]);
    assert.equal(res.code, 0, res.out);
    for (const word of [/v0\.9\.0/, /rosgrader-web/, /rosgrader-relay/, /rosgrader-checker/, /health/i, /disk/i]) assert.match(res.stdout, word);
    assert.match(res.stdout, /active/);
  });

  test("status exits non-zero when a health endpoint is down", async () => {
    sb.tag("v0.9.0", { healthy: false });
    sb.deploy("v0.9.0");
    const res = await sb.run(["status"]);
    assert.notEqual(res.code, 0);
  });

  test("logs passes the unit and extra flags to journalctl", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    const res = await sb.run(["logs", "relay", "-n", "5"]);
    assert.equal(res.code, 0, res.out);
    const call = sb.log("journalctl.log");
    assert.match(call, /--user/);
    assert.match(call, /-u rosgrader-relay/);
    assert.doesNotMatch(call, /rosgrader-web/);
    assert.match(call, /-n 5/);
  });

  test("logs rejects an unknown service name", async () => {
    const res = await sb.run(["logs", "sshd"]);
    assert.notEqual(res.code, 0);
  });

  test("--help lists every command; unknown commands fail with usage", async () => {
    const help = await sb.run(["--help"]);
    assert.equal(help.code, 0);
    for (const word of ["--version", "--check", "--update", "--rollback", "status", "logs", "backup", "unlock"]) assert.ok(help.stdout.includes(word), word);
    const bad = await sb.run(["frobnicate"]);
    assert.notEqual(bad.code, 0);
    assert.match(bad.out, /usage/i);
  });
});

describe("logging", () => {
  test("every run is appended to shared/update.log, and the env file is never read or printed", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    mkdirSync(path.join(sb.base, ".config/rosgrader"), { recursive: true });
    writeFileSync(path.join(sb.base, ".config/rosgrader/env"), "ROSGRADER_SECRET_KEY=SUPERSECRETVALUE\n");
    const res = await sb.run(["status"]);
    assert.doesNotMatch(res.out, /SUPERSECRETVALUE/);
    const log = readFileSync(path.join(sb.root, "shared/update.log"), "utf8");
    assert.match(log, /status/);
    assert.doesNotMatch(log, /SUPERSECRETVALUE/);
  });
});

after(() => {});
