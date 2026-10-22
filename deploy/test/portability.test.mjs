// S13: frozen install.sh + units, the tailscaled unit, CLI wiring, backup retention, status lines, the cleanup lock,
// the rehearsal systemctl wrapper and the static link page.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { exe } from "./move-sandbox.mjs";
import { makeSandbox } from "./sandbox.mjs";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const sha = (rel) => createHash("sha256").update(readFileSync(path.join(REPO, rel))).digest("hex");

describe("frozen files (supervisor rule: the existing units stay byte-identical to d35611f; install.sh to S47's ffmpeg warning)", () => {
  const FROZEN = {
    "deploy/install.sh": "339cd8d3bce28049404b6ae68719d45918c21ab89228c2872d42e80a64eb4ab6",
    "deploy/systemd/rosgrader-backup-failed.service": "74eff093417a2d2d551a50a5c3089314120a78acd43ee12e27d1ae4c8fac9bad",
    "deploy/systemd/rosgrader-backup.service": "a9db53fe5dc18a1eec2253b42f868b198f5637643c9368942e37e5bc908452ff",
    "deploy/systemd/rosgrader-backup.timer": "dd61cbe90d1fedd8c67a1e0ec20e621ed175f46f434b8fbb661dd937b631386b",
    "deploy/systemd/rosgrader-checker.service": "df9d5b84a210804b63880acb9f0d54827e66af4757b509eddc05e7da117081ad",
    "deploy/systemd/rosgrader-relay.service": "46ee91206dcd304383aead82d5f0826c5e199853a21c75932211e890c745d4bd",
    "deploy/systemd/rosgrader-web.service": "69ea77e154165959a1826adcca7bf4fcda4d24005b187bdbfb0afb105cea5227",
    "deploy/systemd/rosgrader.target": "8242e3446bbcd383d26e4bb91849be92071b92770c8df1bcd618ab4f413c5da9",
  };
  for (const [file, hash] of Object.entries(FROZEN)) test(file, () => assert.equal(sha(file), hash));
});

describe("install root", () => {
  test("install.sh, rosgrader and rosgrader-move resolve the root with the same block", () => {
    const block = (rel) => {
      const text = readFileSync(path.join(REPO, rel), "utf8");
      const start = text.indexOf("# Install root:");
      const end = text.indexOf("\n", text.indexOf("case $ROOT in /*)"));
      assert.ok(start >= 0 && end > start, rel);
      return text.slice(start, end).replace(/\b(install\.sh|rosgrader-move|rosgrader):/g, "NAME:");
    };
    const cli = block("deploy/bin/rosgrader");
    assert.match(cli, /# rosgrader-feature: install-root-file/);
    assert.equal(block("deploy/bin/rosgrader-move"), cli);
    assert.equal(block("deploy/install.sh"), cli);
  });
});

describe("rosgrader-tailscaled.service", () => {
  const u = readFileSync(path.join(REPO, "deploy/systemd/rosgrader-tailscaled.service"), "utf8");
  test("runs a userspace tailscaled with its state and socket under shared/tailscale", () => {
    const exec = u.match(/^ExecStart=(.*)$/m)?.[1] ?? "";
    assert.match(exec, /tailscaled /);
    assert.match(exec, /--tun=userspace-networking/);
    assert.match(exec, /--statedir=%h\/Projects\/rosgrader\/shared\/tailscale(\s|$)/);
    assert.match(exec, /--socket=%h\/Projects\/rosgrader\/shared\/tailscale\/tailscaled\.sock(\s|$)/);
    assert.match(exec, /--port=0(\s|$)/);
    assert.doesNotMatch(u, /auth-?key|tskey/i, "no auth key on the command line or in the unit");
  });
  test("survives app restarts and updates: not part of rosgrader.target, started with the user manager", () => {
    assert.doesNotMatch(u, /PartOf=/);
    assert.match(u, /^WantedBy=default\.target$/m);
    assert.match(u, /^Restart=on-failure$/m);
    assert.doesNotMatch(readFileSync(path.join(REPO, "deploy/systemd/rosgrader.target"), "utf8"), /tailscaled/);
  });
});

let sb;
beforeEach(async () => {
  sb = await makeSandbox();
});
afterEach(() => sb.close());
const B = () => path.join(sb.root, "shared/backups");

describe("CLI wiring", () => {
  test("--help lists export, import and tailscale", async () => {
    const res = await sb.run(["--help"]);
    for (const w of ["export", "import", "tailscale"]) assert.ok(res.stdout.includes(w), w);
  });

  test("finds rosgrader-move when started with a bare name (bash rosgrader, found on PATH through a symlink)", async () => {
    const dir = path.join(sb.base, "pathdir");
    mkdirSync(dir, { recursive: true });
    symlinkSync(path.join(REPO, "deploy/bin/rosgrader"), path.join(dir, "rosgrader"));
    const res = await new Promise((resolve) =>
      execFile("bash", ["rosgrader", "tailscale", "frob"], { cwd: sb.base, env: { ...sb.env, PATH: `${dir}:${process.env.PATH}` }, encoding: "utf8" }, (e, so, se) =>
        resolve({ code: e ? e.code : 0, out: so + se }),
      ),
    );
    assert.equal(res.code, 2, res.out);
    assert.doesNotMatch(res.out, /not installed next to/);
    assert.match(res.out, /Usage: rosgrader export\|import\|tailscale/);
  });

  test("an update installs rosgrader-move next to rosgrader", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    writeFileSync(path.join(sb.src, "deploy/bin/rosgrader-move"), "#!/bin/sh\n# rosgrader-feature: install-root-file\necho move v0.9.1\n");
    sb.tag("v0.9.1");
    const res = await sb.run(["--update", "v0.9.1"]);
    assert.equal(res.code, 0, res.out);
    const move = path.join(sb.binDir, "rosgrader-move");
    assert.match(readFileSync(move, "utf8"), /move v0\.9\.1/);
    assert.equal(statSync(move).mode & 0o111, 0o111);
    assert.match(readFileSync(path.join(sb.binDir, "rosgrader"), "utf8"), /cli v0\.9\.1/);
    assert.deepEqual(readdirSync(sb.binDir).filter((f) => f.endsWith(".new")), []);
  });
});

describe("backup retention (prune_backups)", () => {
  const touch = (name) => {
    if (name.endsWith(".files")) {
      mkdirSync(path.join(B(), name), { recursive: true });
      writeFileSync(path.join(B(), name, "rosgrader.sqlite"), "x");
    } else writeFileSync(path.join(B(), name), "x");
  };
  const ts = (day, h = 0) => `202609${String(day).padStart(2, "0")}-${String(h).padStart(2, "0")}0000`;

  test("keeps 14 daily, the newest 5 pre-update/pre-rollback/failed-update by timestamp, every manual-*", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    for (let d = 1; d <= 20; d++) touch(`daily-${ts(d, 3)}.sqlite`);
    for (let d = 1; d <= 12; d++) touch(`manual-${ts(d, 9)}.sqlite`);
    const events = [
      `pre-update-v0.8.0-to-v0.8.1-${ts(1)}.sqlite`,
      `failed-update-v0.8.1-to-v0.8.2-${ts(2)}.sqlite.files`,
      `pre-rollback-v0.8.2-to-v0.8.1-${ts(3)}.sqlite`,
      `pre-update-none-to-v0.8.1-${ts(4)}.sqlite`,
      `failed-update-none-to-v0.8.3-${ts(5)}.sqlite`,
      `pre-update-v0.8.1-to-v0.8.3-${ts(6)}.sqlite`,
      `pre-rollback-v0.8.3-to-v0.8.1-${ts(7)}.sqlite`,
      `pre-update-v0.8.1-to-v0.9.0-${ts(8)}.sqlite`,
    ];
    events.forEach(touch);
    touch("notes.txt");
    touch("pre-update-garbage.sqlite");
    const res = await sb.run(["backup", "--daily"]);
    assert.equal(res.code, 0, res.out);
    const files = readdirSync(B());
    assert.equal(files.filter((f) => f.startsWith("daily-")).length, 14);
    assert.ok(!files.includes(`daily-${ts(7, 3)}.sqlite`) && files.includes(`daily-${ts(8, 3)}.sqlite`), "20 old + today: days 1-7 go");
    assert.equal(files.filter((f) => f.startsWith("manual-")).length, 12);
    assert.deepEqual(events.filter((e) => files.includes(e)), events.slice(3), "newest 5 by timestamp, any prefix");
    assert.ok(!existsSync(path.join(B(), events[1])), "a failed-update .files dir is removed as one entry");
    assert.ok(files.includes("notes.txt") && files.includes("pre-update-garbage.sqlite"), "unknown names are never touched");
  });

  test("never deletes the restore point's backup, even when it is the oldest", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    const names = [1, 2, 3, 4, 5, 6, 7].map((d) => `pre-update-v0.8.${d}-to-v0.8.${d + 1}-${ts(d)}.sqlite`);
    names.forEach(touch);
    for (let d = 1; d <= 16; d++) touch(`daily-${ts(d, 3)}.sqlite`);
    writeFileSync(path.join(sb.root, "shared/restore-point"), `backup=${path.join(B(), names[0])}\nrelease=v0.8.1\nfor=v0.8.2\nlevel=1\ntime=x\n`);
    const res = await sb.run(["backup", "--daily"]);
    assert.equal(res.code, 0, res.out);
    const files = readdirSync(B());
    assert.ok(files.includes(names[0]), "restore point kept");
    assert.deepEqual(names.filter((n) => files.includes(n)), [names[0], ...names.slice(2)]);
  });

  test("X.sqlite and its X.sqlite.files fallback count as one event and go together", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    const ev = [1, 2, 3, 4, 5, 6].map((d) => `failed-update-v0.8.${d}-to-v0.8.${d + 1}-${ts(d)}.sqlite`);
    ev.forEach(touch);
    touch(`${ev[5]}.files`);
    touch(`${ev[0]}.files`);
    const res = await sb.run(["backup", "--daily"]);
    assert.equal(res.code, 0, res.out);
    const files = readdirSync(B());
    assert.deepEqual(ev.filter((e) => files.includes(e)), ev.slice(1), "6 events (7 entries): only the oldest event goes");
    assert.ok(files.includes(`${ev[5]}.files`), "the newest event's .files stays with it");
    assert.ok(!files.includes(`${ev[0]}.files`), "the oldest event's .files goes with it");
  });

  test("the restore point's .files fallback is protected too", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    const ev = [1, 2, 3, 4, 5, 6, 7].map((d) => `pre-update-v0.8.${d}-to-v0.8.${d + 1}-${ts(d)}.sqlite`);
    ev.forEach(touch);
    touch(`${ev[0]}.files`);
    writeFileSync(path.join(sb.root, "shared/restore-point"), `backup=${path.join(B(), ev[0])}\nrelease=v0.8.1\nfor=v0.8.2\nlevel=1\ntime=x\n`);
    const res = await sb.run(["backup", "--daily"]);
    assert.equal(res.code, 0, res.out);
    const files = readdirSync(B());
    assert.ok(files.includes(ev[0]) && files.includes(`${ev[0]}.files`), "both forms of the restore point kept");
    assert.deepEqual(ev.filter((e) => files.includes(e)), [ev[0], ...ev.slice(2)]);
  });

  test("runs after a successful update too", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    for (let d = 1; d <= 9; d++) touch(`pre-update-v0.7.${d}-to-v0.8.0-${ts(d)}.sqlite`);
    sb.tag("v0.9.1");
    const res = await sb.run(["--update", "v0.9.1"]);
    assert.equal(res.code, 0, res.out);
    const ev = readdirSync(B()).filter((f) => f.startsWith("pre-update-"));
    assert.equal(ev.length, 5);
    assert.ok(ev.some((f) => f.startsWith("pre-update-v0.9.0-to-v0.9.1-")), "the new restore point is kept");
  });
});

describe("migration level check", () => {
  test("an update whose migrate lands on a level other than the release's rolls back and restores the DB", async () => {
    sb.tag("v0.9.0", { migrations: 3 });
    sb.deploy("v0.9.0");
    sb.write("grade=before-update");
    const before = sb.db();
    sb.tag("v0.10.0", { migrations: 4 });
    writeFileSync(path.join(sb.base, "MIGRATE_TO"), "5");
    const res = await sb.run(["--update", "v0.10.0"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /database level 5 after migrating, but v0\.10\.0 expects 4/);
    assert.equal(sb.current(), "v0.9.0");
    assert.equal(sb.db(), before, "the pre-update backup is restored");
    assert.ok(readdirSync(B()).some((f) => f.startsWith("failed-update-v0.9.0-to-v0.10.0-")), "the wrong-level DB is kept");
    assert.ok(!existsSync(path.join(sb.root, "shared/update.lock")));
  });
});

describe("the web app's cleanup lock", () => {
  const cleanupLock = (pid) => {
    mkdirSync(path.join(sb.root, "shared/cleanup.lock"), { recursive: true });
    writeFileSync(path.join(sb.root, "shared/cleanup.lock/state"), `pid=${pid}\n`);
  };

  test("an update is refused while a live cleanup holds it, and leaves no update lock", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    sb.tag("v0.9.1");
    cleanupLock(process.pid);
    const res = await sb.run(["--update", "v0.9.1"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /the daily cleanup is running \(pid \d+\); try again in a minute/);
    assert.ok(!existsSync(path.join(sb.root, "shared/update.lock")));
    assert.equal(sb.current(), "v0.9.0");
  });

  test("a stale cleanup lock (dead pid) does not block and is left for the app to clear", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    sb.tag("v0.9.1");
    cleanupLock(999999);
    const res = await sb.run(["--update", "v0.9.1"]);
    assert.equal(res.code, 0, res.out);
    assert.ok(existsSync(path.join(sb.root, "shared/cleanup.lock")));
  });

  describe("pid reuse: state carries start= (field 22 of /proc/<pid>/stat)", () => {
    const proc = () => path.join(sb.base, "proc");
    const fakeStat = (start, comm = "node (cleanup) worker)") => {
      mkdirSync(path.join(proc(), String(process.pid)), { recursive: true });
      const rest = Array.from({ length: 18 }, (_, i) => i + 4).join(" ");
      writeFileSync(path.join(proc(), String(process.pid), "stat"), `${process.pid} (${comm}) S ${rest} ${start} 5000 6000\n`);
    };
    const lockWithStart = (start) => {
      mkdirSync(path.join(sb.root, "shared/cleanup.lock"), { recursive: true });
      writeFileSync(path.join(sb.root, "shared/cleanup.lock/state"), `pid=${process.pid}\nstart=${start}\n`);
    };
    test("matching start time: live, even with spaces and parentheses in comm", async () => {
      sb.tag("v0.9.0");
      sb.deploy("v0.9.0");
      lockWithStart(123456);
      fakeStat(123456);
      const res = await sb.run(["backup", "--daily"], { env: { RG_PROC_ROOT: proc() } });
      assert.notEqual(res.code, 0);
      assert.match(res.out, /daily cleanup is running/);
    });
    test("different start time: the pid was reused, so the lock is stale", async () => {
      sb.tag("v0.9.0");
      sb.deploy("v0.9.0");
      lockWithStart(123456);
      fakeStat(654321);
      const res = await sb.run(["backup", "--daily"], { env: { RG_PROC_ROOT: proc() } });
      assert.equal(res.code, 0, res.out);
    });
    test("no /proc entry: falls back to kill -0", async () => {
      sb.tag("v0.9.0");
      sb.deploy("v0.9.0");
      lockWithStart(123456);
      mkdirSync(proc(), { recursive: true });
      const res = await sb.run(["backup", "--daily"], { env: { RG_PROC_ROOT: proc() } });
      assert.notEqual(res.code, 0);
      assert.match(res.out, /daily cleanup is running/);
    });
  });

  test("backup --daily is refused while a live cleanup runs", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    cleanupLock(process.pid);
    const res = await sb.run(["backup", "--daily"]);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /daily cleanup is running/);
  });
});

describe("status", () => {
  test("shows the tailscaled node (not a failure when down) and the last cleanup run", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    sb.hook('case "$*" in *"is-active rosgrader-tailscaled"*) echo inactive; exit 3;; esac');
    writeFileSync(
      path.join(sb.root, "shared/data/retention-last.json"),
      JSON.stringify({ finishedAt: "2026-10-03T04:00:12.000Z", bytesFreed: 5 * 1024 * 1024, ok: true }),
    );
    const res = await sb.run(["status"]);
    assert.equal(res.code, 0, res.out);
    assert.match(res.stdout, /rosgrader-tailscaled\s+inactive/);
    assert.match(res.stdout, /^cleanup: last run 2026-10-03T04:00:12\.000Z, freed 5\.0 MiB$/m);
  });

  test("says when cleanup has not run yet, and shows a skipped or failed run", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    let res = await sb.run(["status"]);
    assert.match(res.stdout, /^cleanup: no run yet \(daily at 04:00, in the web app\)$/m);
    writeFileSync(
      path.join(sb.root, "shared/data/retention-last.json"),
      '{"finishedAt":"2026-10-03T04:00:00.000Z","bytesFreed":0,"ok":false,"skipped":"update in progress\\u001b[31m"}',
    );
    res = await sb.run(["status"]);
    assert.match(res.stdout, /^cleanup: last run 2026-10-03T04:00:00\.000Z, freed 0 B.*skipped: update in progress/m);
    assert.match(res.stdout, /FAILED/);
    assert.ok(!res.stdout.includes("\u001b"), "no control characters from the file");
  });
});

describe("rehearsal systemctl wrapper", () => {
  const WRAP = path.join(REPO, "deploy/rehearsal/systemctl-rgmove");
  function run(args, extra = {}) {
    const bin = path.join(sb.base, "fake");
    exe(path.join(bin, "systemd-run"), `printf '%s\\n' "$*" >> "${sb.base}/systemd-run.log"`);
    exe(path.join(bin, "systemctl"), `printf '%s\\n' "$*" >> "${sb.base}/real-systemctl.log"; case "$*" in *is-active*) echo active;; esac`);
    const env = {
      PATH: process.env.PATH,
      HOME: sb.base,
      ROSGRADER_ROOT: path.join(sb.base, "rosgrader-move-test/root"),
      RG_CONF_DIR: path.join(sb.base, "rosgrader-move-test/config"),
      RG_SYSTEMD_RUN: path.join(bin, "systemd-run"),
      RG_REAL_SYSTEMCTL: path.join(bin, "systemctl"),
      ...extra,
    };
    return new Promise((resolve) =>
      execFile(WRAP, args, { env, encoding: "utf8" }, (e, stdout, stderr) => resolve({ code: e ? e.code : 0, out: stdout + stderr })),
    );
  }

  test("maps rosgrader units onto transient rgmove-* units with the rehearsal's env file and ports", async () => {
    const conf = path.join(sb.base, "rosgrader-move-test/config");
    mkdirSync(conf, { recursive: true });
    writeFileSync(path.join(conf, "env"), "DATA_DIR=/r/data\nSMTP_USER=a@b.c\nSMTP_APP_PASSWORD=mail-secret\nROSGRADER_SECRET_KEY=k\n");
    const res = await run(["--user", "restart", "rosgrader.target"]);
    assert.equal(res.code, 0, res.out);
    const runs = sb.log("systemd-run.log");
    const env = path.join(conf, "env.rehearsal");
    assert.equal(readFileSync(env, "utf8"), "DATA_DIR=/r/data\nROSGRADER_SECRET_KEY=k\n", "no mail credentials in the rehearsal");
    assert.equal(statSync(env).mode & 0o777, 0o600);
    assert.doesNotMatch(res.out, /mail-secret/);
    for (const [u, port] of [["web", "-p 7910"], ["relay", "RELAY_PORT=7890"], ["checker", "CHECKER_PORT=7891"]]) {
      const line = runs.split("\n").find((l) => l.includes(`--unit=rgmove-${u} `)) ?? "";
      assert.ok(line, `rgmove-${u} started: ${runs}`);
      assert.ok(line.includes(`--property=EnvironmentFile=${env}`), line);
      assert.ok(line.includes(port), line);
      assert.ok(line.includes("--user"), line);
    }
    const all = runs + sb.log("real-systemctl.log");
    assert.doesNotMatch(all, /(^|[\s=])rosgrader(-web|-relay|-checker|-tailscaled|-backup|\.target)/m, "never touches the live units");
  });

  test("stop / is-active / reset-failed map to rgmove-*; enable and daemon-reload are no-ops", async () => {
    assert.equal((await run(["--user", "stop", "rosgrader-web"])).code, 0);
    const active = await run(["--user", "is-active", "rosgrader-relay"]);
    assert.match(active.out, /active/);
    assert.equal((await run(["--user", "reset-failed", "rosgrader-web", "rosgrader-relay", "rosgrader-checker"])).code, 0);
    assert.equal((await run(["--user", "enable", "--now", "rosgrader-backup.timer"])).code, 0);
    assert.equal((await run(["--user", "daemon-reload"])).code, 0);
    const calls = sb.log("real-systemctl.log");
    assert.match(calls, /--user stop rgmove-web/);
    assert.match(calls, /--user is-active rgmove-relay/);
    assert.doesNotMatch(calls, /rosgrader|enable|daemon-reload/);
  });

  test("refuses to run against the live root or with an unknown verb", async () => {
    const live = await run(["--user", "restart", "rosgrader.target"], { ROSGRADER_ROOT: path.join(sb.base, "Projects/rosgrader") });
    assert.notEqual(live.code, 0);
    const unset = await run(["--user", "restart", "rosgrader.target"], { ROSGRADER_ROOT: "" });
    assert.notEqual(unset.code, 0);
    const verb = await run(["--user", "mask", "rosgrader-web"]);
    assert.notEqual(verb.code, 0);
    assert.equal(sb.log("systemd-run.log"), "");
  });

  test("refuses the live root install.sh recorded (an install outside ~/Projects/rosgrader)", async () => {
    const recorded = path.join(sb.base, "ROSGrader");
    mkdirSync(path.join(sb.base, ".config/rosgrader"), { recursive: true });
    writeFileSync(path.join(sb.base, ".config/rosgrader/root"), `${recorded}\n`);
    for (const root of [recorded, `${recorded}/`, path.join(recorded, "sub")]) {
      const res = await run(["--user", "restart", "rosgrader.target"], { ROSGRADER_ROOT: root });
      assert.notEqual(res.code, 0, root);
      assert.match(res.out, /refusing the live root/);
    }
    assert.equal(sb.log("systemd-run.log"), "");
  });
});

describe("link page", () => {
  const html = readFileSync(path.join(REPO, "link-page/index.html"), "utf8");
  test("the APP_URL constant, the meta refresh and the visible link are the same https URL", () => {
    const constant = html.match(/const APP_URL = "([^"]+)";/)?.[1];
    const meta = html.match(/<meta http-equiv="refresh" content="0;\s*url=([^"]+)"/)?.[1];
    const links = [...html.matchAll(/<a [^>]*href="(https:[^"]+)"/g)].map((m) => m[1]).filter((u) => !u.includes("github.com"));
    assert.equal(constant, "https://rosgrader.tail7ead09.ts.net/");
    assert.equal(meta, constant);
    assert.ok(links.length >= 1 && links.every((l) => l === constant), links.join());
    assert.match(html, /location\.replace\(APP_URL\)/);
  });
  test("is self-contained, carries the logo and the maker credit, and an install hint", () => {
    assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+rel="stylesheet"|@import/);
    assert.match(html, /<svg[^>]*viewBox="0 0 32 32"/);
    assert.match(html, /Designed &amp; built by <strong>Tayyab Tahir<\/strong>/);
    assert.match(html, /[Ii]nstall/);
  });
});
