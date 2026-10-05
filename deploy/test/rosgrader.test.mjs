import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync, utimesSync, writeFileSync } from "node:fs";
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

describe("systemd start limits", () => {
  test("every deliberate restart first clears failed/start-limit state of the three units", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.9.1", { migrations: 3 });
    const res = await sb.run(["--update", "v0.9.1"]);
    assert.equal(res.code, 0, res.out);
    const calls = sb.log("systemctl.log").split("\n").filter(Boolean);
    const restart = calls.findIndex((c) => c.includes("restart rosgrader.target"));
    assert.ok(restart > 0);
    assert.match(calls[restart - 1], /reset-failed rosgrader-web rosgrader-relay rosgrader-checker/);
  });

  test("rollback also clears start-limit state before restarting", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.9.1", { migrations: 3 });
    await sb.run(["--update", "v0.9.1"]);
    writeFileSync(path.join(sb.base, "systemctl.log"), "");
    const res = await sb.run(["--rollback"]);
    assert.equal(res.code, 0, res.out);
    const calls = sb.log("systemctl.log").split("\n").filter(Boolean);
    const restart = calls.findIndex((c) => c.includes("restart rosgrader.target"));
    assert.match(calls[restart - 1], /reset-failed/);
  });
});

describe("failures after the point of no return", () => {
  test("a failing systemctl restart still rolls back to the previous release and restores the DB", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    writeFileSync(path.join(sb.base, "FAIL_RESTART_ONCE"), "");
    const res = await sb.run(["--update", "v0.10.0"]);
    assert.notEqual(res.code, 0);
    assert.equal(sb.current(), "v0.9.0");
    assert.equal(sb.db(), "level=3");
    assert.match(res.out, /rolled back/i);
    assert.ok(!existsSync(path.join(sb.root, "shared/update.lock")));
  });

  test("an interrupt (SIGTERM) while switching rolls back instead of leaving the site down", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.tag("v0.10.0", { migrations: 4 });
    // The fake systemctl hangs on `restart`, so the update is mid-switch when it is terminated.
    writeFileSync(
      path.join(sb.base, "bin/systemctl"),
      `#!/usr/bin/env bash\necho "$*" >> "${sb.base}/systemctl.log"\nif [[ "$*" == *"restart"* && ! -e "${sb.base}/SEEN" ]]; then touch "${sb.base}/SEEN"; sleep 3; fi\ncase "$*" in *is-active*) echo active;; esac\n`,
    );
    const { spawn } = await import("node:child_process");
    const child = spawn(path.join(path.dirname(new URL(import.meta.url).pathname), "..", "bin", "rosgrader"), ["--update", "v0.10.0"], { env: sb.env });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    for (let i = 0; i < 100 && !existsSync(path.join(sb.base, "SEEN")); i++) await new Promise((r) => setTimeout(r, 100));
    child.kill("SIGTERM");
    await new Promise((resolve) => child.on("close", resolve));
    assert.equal(sb.current(), "v0.9.0", out);
    assert.equal(sb.db(), "level=3", out);
    assert.match(out, /interrupted/i);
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
    assert.match(res.out, /grades saved after/i);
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

  test("a failed pre-rollback backup changes nothing and leaves no lock", async () => {
    await twoReleases({ oldLevel: 3, newLevel: 3 });
    writeFileSync(path.join(sb.base, "FAIL_BACKUP"), "");
    const res = await sb.run(["--rollback"]);
    assert.notEqual(res.code, 0);
    assert.equal(sb.current(), "v0.10.0");
    assert.ok(!existsSync(path.join(sb.root, "shared/update.lock")));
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
  test("`backup --daily` writes a timestamped copy of the DB", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    const res = await sb.run(["backup", "--daily"]);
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
    const res = await sb.run(["backup", "--daily"]);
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

describe("hardening", () => {
  test("a tag that was moved on origin is refused instead of silently re-deployed", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    sb.tag("v0.9.1");
    assert.equal((await sb.run(["--check"])).code, 0);
    execFileSync("git", ["tag", "-d", "v0.9.1"], { cwd: sb.src });
    writeFileSync(path.join(sb.src, "moved.txt"), "retagged");
    execFileSync("git", ["add", "-A"], { cwd: sb.src });
    execFileSync("git", ["-c", "user.email=t@e.test", "-c", "user.name=T", "commit", "-q", "-m", "evil"], { cwd: sb.src });
    execFileSync("git", ["tag", "-a", "v0.9.1", "-m", "moved"], { cwd: sb.src });
    const res = await sb.run(["--check"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /cannot fetch tags/i);
  });

  test("the data directories and backups are private (umask 077)", async () => {
    sb.tag("v0.9.0");
    const res = await sb.run(["--update", "v0.9.0"], {});
    assert.equal(res.code, 0, res.out);
    const mode = (p) => (statSync(p).mode & 0o777).toString(8);
    assert.equal(mode(path.join(sb.root, "shared")), "700");
    assert.equal(mode(path.join(sb.root, "shared/update.log")), "600");
  });

  test("credentials embedded in the repo URL never reach the terminal or update.log", async () => {
    const res = await sb.run(["--check"], { env: { RG_REPO: "https://user:s3cr3tpw@127.0.0.1:1/x.git" } });
    assert.notEqual(res.code, 0);
    assert.doesNotMatch(res.out, /s3cr3tpw/);
    assert.doesNotMatch(readFileSync(path.join(sb.root, "shared/update.log"), "utf8"), /s3cr3tpw/);
  });

  test("control characters in a changelog are not printed raw by --check", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    sb.tag("v0.9.1", { changelog: "- ok \u001b[2J\u001b]0;pwned\u0007 done" });
    const res = await sb.run(["--check"]);
    assert.equal(res.code, 0, res.out);
    assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f]/.test(res.stdout.replace(/\n/g, "")), "no control characters");
    assert.match(res.stdout, /ok .* done/);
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

describe("custom install root", () => {
  let plain;
  beforeEach(async () => {
    plain = await makeSandbox({ spaces: false });
  });
  afterEach(() => plain.close());

  test("writes the root into the release's unit files and leaves unrelated units as they are", async () => {
    plain.tag("v0.9.0", { unit: "WorkingDirectory=%h/Projects/rosgrader/current/apps/web" });
    const res = await plain.run(["--update", "v0.9.0"]);
    assert.equal(res.code, 0, res.out);
    assert.equal(readFileSync(path.join(plain.unitDir, "rosgrader-web.service"), "utf8"), `WorkingDirectory=${plain.root}/current/apps/web\n`);
    assert.equal((statSync(path.join(plain.unitDir, "rosgrader-web.service")).mode & 0o777).toString(8), "644");
    assert.deepEqual(readdirSync(plain.unitDir).filter((f) => f.startsWith(".")), [], "no temp files left");
    // Same release again: the rendered unit is unchanged, so no second daemon-reload.
    const reloads = () => (plain.log("systemctl.log").match(/daemon-reload/g) ?? []).length;
    const before = reloads();
    plain.tag("v0.9.1", { unit: "WorkingDirectory=%h/Projects/rosgrader/current/apps/web" });
    assert.equal((await plain.run(["--update", "v0.9.1"])).code, 0);
    assert.equal(reloads(), before);
  });

  test("finds the root install.sh recorded when ROSGRADER_ROOT is not set", async () => {
    plain.tag("v0.9.0");
    plain.deploy("v0.9.0");
    mkdirSync(path.join(plain.base, ".config/rosgrader"), { recursive: true });
    writeFileSync(path.join(plain.base, ".config/rosgrader/root"), `${plain.root}\n`);
    const res = await plain.run(["backup"], { env: { ROSGRADER_ROOT: "" } });
    assert.equal(res.code, 0, res.out);
    assert.equal(readdirSync(path.join(plain.root, "shared/backups")).filter((f) => f.startsWith("manual-")).length, 1);
  });

  test("keeps its own CLI when a release's CLI does not know the install root (an import of an older archive)", async () => {
    plain.tag("v0.9.0", { rootAware: false });
    const res = await plain.run(["--update", "v0.9.0"]);
    assert.equal(res.code, 0, res.out);
    assert.match(res.out, /kept the installed rosgrader: the one in v0\.9\.0 does not know the install root/);
    assert.ok(!existsSync(path.join(plain.binDir, "rosgrader")), "the old CLI was not installed");
    plain.tag("v0.9.1");
    assert.equal((await plain.run(["--update", "v0.9.1"])).code, 0);
    assert.match(readFileSync(path.join(plain.binDir, "rosgrader"), "utf8"), /cli v0\.9\.1/, "a root-aware CLI is installed");
  });

  test("refuses a recorded root that is not a plain path (CRLF, a space) before doing anything", async () => {
    mkdirSync(path.join(plain.base, ".config/rosgrader"), { recursive: true });
    for (const bad of [`${plain.root}\r\n`, `${plain.base}/ros grader\n`, "\n"]) {
      writeFileSync(path.join(plain.base, ".config/rosgrader/root"), bad);
      const res = await plain.run(["status"], { env: { ROSGRADER_ROOT: "" } });
      assert.equal(res.code, 2, JSON.stringify(bad));
      assert.match(res.out, /does not hold a plain absolute path/);
    }
  });

  test("a root without a trailing newline is read", async () => {
    plain.tag("v0.9.0");
    plain.deploy("v0.9.0");
    mkdirSync(path.join(plain.base, ".config/rosgrader"), { recursive: true });
    writeFileSync(path.join(plain.base, ".config/rosgrader/root"), plain.root);
    const res = await plain.run(["backup"], { env: { ROSGRADER_ROOT: "" } });
    assert.equal(res.code, 0, res.out);
  });

  test("refuses a relative root", async () => {
    const res = await plain.run(["status"], { env: { ROSGRADER_ROOT: "relative/root" } });
    assert.equal(res.code, 2);
    assert.match(res.out, /the install root must be an absolute path/);
  });
});

describe("units a root cannot hold", () => {
  test("an update whose units name the root is refused before anything stops (root with a space)", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    sb.tag("v0.9.1", { unit: "WorkingDirectory=%h/Projects/rosgrader/current/apps/web" });
    const res = await sb.run(["--update", "v0.9.1"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /unit files of v0\.9\.1 cannot be written for .*nothing was changed/);
    assert.doesNotMatch(sb.log("systemctl.log"), /stop/);
    assert.match(readlinkSync(path.join(sb.root, "current")), /v0\.9\.0$/);
  });
});
