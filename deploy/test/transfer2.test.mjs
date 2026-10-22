// Server transfer, part 2: CLI wiring, prereqs.sh, the rosgrader-move additions it relies on, --abort and --server-adopt.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { envPath, openRgx, PASS, runTty, writeEnv } from "./move-sandbox.mjs";
import { makeSandbox } from "./sandbox.mjs";
import { BIN, host, makeMove, NODE_URL, REPO_DIR, runCli, state, TOKEN, transfer, watchOnce } from "./transfer-sandbox.mjs";

describe("CLI wiring", () => {
  let sb;
  beforeEach(async () => {
    sb = await makeSandbox();
  });
  afterEach(() => sb.close());

  test("an update installs rosgrader-transfer and rosgrader-host next to rosgrader", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    for (const f of ["rosgrader-transfer-lib", "rosgrader-transfer", "rosgrader-host"]) writeFileSync(path.join(sb.src, "deploy/bin", f), `#!/bin/sh\n# rosgrader-feature: install-root-file\necho ${f}\n`);
    sb.tag("v0.9.1");
    const res = await sb.run(["--update", "v0.9.1"]);
    assert.equal(res.code, 0, res.out);
    for (const f of ["rosgrader-transfer-lib", "rosgrader-transfer", "rosgrader-host"]) {
      assert.match(readFileSync(path.join(sb.binDir, f), "utf8"), new RegExp(`echo ${f}`));
      assert.equal(statSync(path.join(sb.binDir, f)).mode & 0o111, 0o111);
    }
  });

  test("without an installed sibling, rosgrader runs the deployed release's copy (the first update from v1.9 installs none)", async () => {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    const rel = path.join(sb.root, "releases/v0.9.0/deploy/bin");
    writeFileSync(path.join(rel, "rosgrader-transfer"), `#!/bin/sh\necho "release copy $*"\n`);
    chmodSync(path.join(rel, "rosgrader-transfer"), 0o755);
    const lone = path.join(sb.base, "lone");
    mkdirSync(lone);
    copyFileSync(path.join(BIN, "rosgrader"), path.join(lone, "rosgrader"));
    chmodSync(path.join(lone, "rosgrader"), 0o755);
    const res = await new Promise((resolve) =>
      execFile(path.join(lone, "rosgrader"), ["--server-status"], { env: sb.env, encoding: "utf8" }, (e, so, se) => resolve({ code: e ? e.code : 0, out: so + se })),
    );
    assert.equal(res.code, 0, res.out);
    assert.match(res.out, /release copy --server-status/);
  });

  test("--server-host --help on a fresh machine creates no install root", () => {
    const home = mkdtempSync(path.join(tmpdir(), "rg-fresh-"));
    const res = spawnSync(path.join(BIN, "rosgrader"), ["--server-host", "--help"], { env: { ...process.env, HOME: home, ROSGRADER_ROOT: "" }, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /--server-host --verify/);
    assert.ok(!existsSync(path.join(home, "Projects")), "no stray ~/Projects/rosgrader");
  });

  test("--help lists the server transfer commands", async () => {
    const res = await sb.run(["--help"]);
    for (const w of ["--server-transfer", "--server-host"]) assert.ok(res.stdout.includes(w), w);
  });

  test("rosgrader-transfer-lib resolves the install root with the same block as rosgrader", () => {
    const block = (rel) => {
      const text = readFileSync(path.join(REPO_DIR, rel), "utf8");
      return text.slice(text.indexOf("# Install root:"), text.indexOf("\n", text.indexOf("case $ROOT in /*)"))).replace(/\b(rosgrader-transfer-lib|rosgrader):/g, "NAME:");
    };
    assert.equal(block("deploy/bin/rosgrader-transfer-lib"), block("deploy/bin/rosgrader"));
    for (const f of ["rosgrader-transfer", "rosgrader-host"]) assert.match(readFileSync(path.join(BIN, f), "utf8"), /# rosgrader-feature: install-root-file/, f);
  });
});

describe("prereqs.sh", () => {
  const PRE = path.join(REPO_DIR, "deploy/prereqs.sh");
  test("check reports each item; a missing one names what installs it", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rg-pre-"));
    writeFileSync(path.join(dir, "os"), 'ID=ubuntu\nVERSION_ID="22.04"\n');
    const res = spawnSync(PRE, ["check"], {
      env: { ...process.env, RG_OS_RELEASE: path.join(dir, "os"), RG_ROS_DIR: path.join(dir, "none"), RG_APPARMOR_DIR: dir, RG_LOGINCTL: "/usr/bin/false", RG_SYS_PATH: "/usr/bin:/bin" },
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr);
    const rows = Object.fromEntries(res.stdout.trim().split("\n").map((l) => l.split("\t")).map((c) => [c[0], c]));
    assert.deepEqual(Object.keys(rows).sort(), ["base", "chrome", "linger", "node", "os", "python", "ros", "sandbox", "tailscale", "tools"]);
    assert.equal(rows.os[1], "ok");
    assert.deepEqual([rows.ros[1], rows.ros[4]], ["missing", "ros"]);
    assert.deepEqual([rows.linger[1], rows.linger[4]], ["missing", "linger"]);
    assert.equal(rows.sandbox[1], "missing", "no AppArmor profile in the given dir");
  });

  test("install refuses to run without root", () => {
    const res = spawnSync(PRE, ["install", "tools"], { encoding: "utf8" });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /must run as root/);
  });
});

describe("rosgrader-move additions", () => {
  let a;
  let b;
  beforeEach(async () => {
    a = await makeSandbox();
    b = await makeSandbox();
  });
  afterEach(() => {
    a.close();
    b.close();
  });

  function populate(sb) {
    sb.tag("v0.9.0");
    sb.deploy("v0.9.0");
    writeEnv(sb, "ROSGRADER_SECRET_KEY=s\nGOOGLE_SA_JSON=/old/home/.config/rosgrader/google-sa.json\n");
    writeFileSync(path.join(sb.base, ".config/rosgrader/google-sa.json"), '{"client_email":"x"}');
  }

  test("export --frozen refuses while web runs, and never stops or starts it", async () => {
    populate(a);
    const out = path.join(a.base, "f.rgx");
    const inv = path.join(a.base, "INVENTORY");
    writeFileSync(inv, "table.grades=2\n");
    const live = await runTty(a, ["export", "--frozen", "--inventory", inv, "--out", out], { tty: `${PASS}\n${PASS}\n` });
    assert.notEqual(live.code, 0);
    assert.match(live.out, /--frozen: rosgrader-web is still running/);
    a.hook('case "$*" in *is-active*) echo inactive; exit 3 ;; esac');
    const res = await runTty(a, ["export", "--frozen", "--inventory", inv, "--out", out], { tty: `${PASS}\n${PASS}\n` });
    assert.equal(res.code, 0, res.out);
    assert.doesNotMatch(a.log("systemctl.log"), /(stop|start) rosgrader-web/);
    const tar = path.join(a.base, "x.tar");
    writeFileSync(tar, openRgx(out));
    const names = execFileSync("tar", ["-tf", tar], { encoding: "utf8" });
    assert.match(names, /\.\/INVENTORY/);
    assert.match(names, /\.\/conf\/google-sa\.json/);
  });

  test("import restores the Google key, points GOOGLE_SA_JSON at it and keeps MANIFEST and INVENTORY", async () => {
    populate(a);
    a.hook('case "$*" in *is-active*) echo inactive; exit 3 ;; esac');
    const inv = path.join(a.base, "INVENTORY");
    writeFileSync(inv, "table.grades=2\n");
    const out = path.join(a.base, "f.rgx");
    assert.equal((await runTty(a, ["export", "--frozen", "--inventory", inv, "--out", out], { tty: `${PASS}\n${PASS}\n` })).code, 0);
    b.tag("v0.9.0");
    mkdirSync(path.join(b.root, "shared/data"), { recursive: true });
    writeEnv(b, "DATA_DIR=/new/data\n");
    const keep = path.join(b.base, "keep");
    mkdirSync(keep);
    const res = await runTty(b, ["import", out, "--no-tailscale", "--keep-manifest", keep], { tty: `${PASS}\n` });
    assert.equal(res.code, 0, res.out);
    const key = path.join(b.base, ".config/rosgrader/google-sa.json");
    assert.equal(readFileSync(key, "utf8"), '{"client_email":"x"}');
    assert.equal(statSync(key).mode & 0o777, 0o600);
    assert.match(readFileSync(envPath(b), "utf8"), new RegExp(`^GOOGLE_SA_JSON=${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"));
    assert.equal(readFileSync(path.join(keep, "INVENTORY"), "utf8"), "table.grades=2\n");
    assert.match(readFileSync(path.join(keep, "MANIFEST"), "utf8"), /\.\/db\/rosgrader\.sqlite/);
  });
});

describe("--server-host --abort and --server-adopt", () => {
  let m;
  beforeEach(async () => {
    m = await makeMove();
  });
  afterEach(() => m.close());

  test("--abort tells the old machine, which then resumes; REMOVE clears this machine", async () => {
    const t = await transfer(m);
    m.ops.b = () => ({ ...m.ops.a(), dataDir: "/elsewhere" });
    assert.notEqual((await host(m, t.code)).code, 0);
    const ab = await host(m, t.code, { args: ["--abort"], tty: `${TOKEN}\n${t.code}\nREMOVE\n` });
    assert.equal(ab.code, 0, ab.out);
    assert.ok(m.gh.releases[0].assets.some((x) => /^aborted-[0-9a-f]{16}\.json$/.test(x.name)), "a per-machine abort signal");
    assert.ok(!existsSync(path.join(m.b.root, "shared/data")) && !existsSync(path.join(m.b.root, "current")));
    await watchOnce(m);
    assert.equal(state(m.a).phase, "aborted");
    const r = await runCli(m.a, ["--server-resume"], { tty: `${TOKEN}\n` });
    assert.equal(r.code, 0, r.out);
    assert.match(readFileSync(path.join(m.a.base, "units.state"), "utf8"), /rosgrader-web=active/);
  });

  test("--server-adopt switches the address to the node and --undo switches back", async () => {
    const units = path.join(m.a.base, "units.state");
    writeFileSync(units, readFileSync(units, "utf8").replace("rosgrader-tailscaled=active", "rosgrader-tailscaled=inactive"));
    writeEnv(m.a, readFileSync(envPath(m.a), "utf8").replace(`ROSGRADER_BASE_URL=${NODE_URL}`, "ROSGRADER_BASE_URL=https://lab.example.ts.net"));
    const res = await runCli(m.a, ["--server-adopt"], { tty: "READY\n", env: { RG_ADOPT_WAIT: "0" } });
    assert.equal(res.code, 0, res.out);
    assert.match(readFileSync(envPath(m.a), "utf8"), new RegExp(`^ROSGRADER_BASE_URL=${NODE_URL}$`, "m"));
    assert.match(readFileSync(units, "utf8"), /rosgrader-tailscaled=active/);
    assert.match(res.out, /short link\s+.* -> https:\/\/rosgrader\.example\.ts\.net/);
    assert.equal(statSync(envPath(m.a)).mode & 0o777, 0o600);
    const undo = await runCli(m.a, ["--server-adopt", "--undo"]);
    assert.equal(undo.code, 0, undo.out);
    assert.match(readFileSync(envPath(m.a), "utf8"), /^ROSGRADER_BASE_URL=https:\/\/lab\.example\.ts\.net$/m);
    assert.match(readFileSync(units, "utf8"), /rosgrader-tailscaled=inactive/);
  });
});

describe("recovery paths", () => {
  let m;
  beforeEach(async () => {
    m = await makeMove();
  });
  afterEach(() => m.close());

  test("--server-resume --force brings the old copy back when the verified new machine is gone for good", async () => {
    const t = await transfer(m);
    assert.equal((await host(m, t.code)).code, 0);
    const units = path.join(m.b.base, "units.state");
    writeFileSync(units, readFileSync(units, "utf8").replace(/=active/g, "=inactive")); // the new machine died
    const plain = await runCli(m.a, ["--server-resume"], { tty: `${TOKEN}\n` });
    assert.notEqual(plain.code, 0);
    assert.match(plain.out, /--server-resume --force/);
    const forced = await runCli(m.a, ["--server-resume", "--force"], { tty: `${TOKEN}\nRESUME\n` });
    assert.equal(forced.code, 0, forced.out);
    assert.match(readFileSync(path.join(m.a.base, "units.state"), "utf8"), /rosgrader-web=active/);
    assert.equal(state(m.a), null);
  });

  test("--server-resume --force is refused while the new machine still answers", async () => {
    const t = await transfer(m);
    assert.equal((await host(m, t.code)).code, 0);
    const r = await runCli(m.a, ["--server-resume", "--force"], { tty: `${TOKEN}\nRESUME\n` });
    assert.notEqual(r.code, 0);
    assert.match(r.out, /still answers from the new machine/);
  });

  test("running --server-transfer again after a finished upload keeps that upload and its code", async () => {
    const t = await transfer(m);
    const f = path.join(m.a.root, "shared/transfer/state");
    writeFileSync(f, readFileSync(f, "utf8").replace("phase=waiting", "phase=uploaded"));
    const id = m.gh.release().id;
    const again = await runCli(m.a, ["--server-transfer", "--detach"], { tty: `${TOKEN}\n` });
    assert.equal(again.code, 0, again.out);
    assert.equal(m.gh.release().id, id, "same release");
    assert.doesNotMatch(again.out, /Transfer code:/);
    assert.equal(state(m.a).phase, "waiting");
    assert.equal((await host(m, t.code)).code, 0, "the first code still works");
  });

  test("an installed rosgrader --server-host without a checkout fetches the newest release and runs its copy", async () => {
    const lone = path.join(m.b.base, "installed-bin");
    mkdirSync(lone);
    for (const f of ["rosgrader-host", "rosgrader-transfer-lib"]) copyFileSync(path.join(BIN, f), path.join(lone, f));
    writeFileSync(path.join(m.b.src, "deploy/bin/rosgrader-host"), '#!/bin/sh\necho "bootstrapped copy: $*"\n');
    chmodSync(path.join(m.b.src, "deploy/bin/rosgrader-host"), 0o755);
    execFileSync("git", ["-C", m.b.src, "add", "-A"]);
    execFileSync("git", ["-C", m.b.src, "commit", "-qm", "host"]);
    execFileSync("git", ["-C", m.b.src, "tag", "-a", "v0.9.1", "-m", "v0.9.1"]);
    const res = await runCli(m.b, ["--server-host"], { cli: path.join(lone, "rosgrader-host"), env: { RG_REPO: m.b.src } });
    assert.equal(res.code, 0, res.out);
    assert.match(res.out, /bootstrapped copy: --server-host/);
    assert.ok(existsSync(path.join(m.b.root, ".bootstrap/v0.9.1")));
  });
});
