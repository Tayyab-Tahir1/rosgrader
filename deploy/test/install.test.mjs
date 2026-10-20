import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const INSTALL = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "install.sh");
const UNITS = path.join(path.dirname(INSTALL), "systemd");

// The root is a custom one (as on the shared lab machine, ~/ROSGrader) unless `root` says otherwise.
function sandbox({ root = "ROSGrader" } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), "rg-install-"));
  const fake = path.join(home, "systemctl");
  writeFileSync(fake, `#!/usr/bin/env bash\necho "$*" >> "${home}/systemctl.log"\n`);
  chmodSync(fake, 0o755);
  const env = { ...process.env, HOME: home, RG_SYSTEMCTL: fake };
  if (root === null) delete env.ROSGRADER_ROOT;
  else env.ROSGRADER_ROOT = path.join(home, root);
  return { home, env, root: env.ROSGRADER_ROOT ?? path.join(home, "Projects/rosgrader"), envFile: path.join(home, ".config/rosgrader/env"), unitDir: path.join(home, ".config/systemd/user") };
}

function install(sb, ...args) {
  return spawnSync(INSTALL, ["--no-update", ...args], { env: sb.env, encoding: "utf8" });
}

const mode = (file) => (statSync(file).mode & 0o777).toString(8);
const value = (file, key) => (readFileSync(file, "utf8").match(new RegExp(`^${key}=(.*)$`, "m")) ?? [])[1];

test("creates the layout, the env file (0600) with generated secrets, units, CLI and timer", () => {
  const sb = sandbox();
  const res = install(sb, "--admin-email", "admin@example.test");
  assert.equal(res.status, 0, res.stderr + res.stdout);
  for (const d of ["releases", "shared/data", "shared/backups"]) assert.ok(existsSync(path.join(sb.root, d)), d);
  assert.equal(mode(sb.envFile), "600");
  assert.equal(mode(path.dirname(sb.envFile)), "700");
  assert.ok(Buffer.from(value(sb.envFile, "ROSGRADER_SECRET_KEY"), "base64").length === 32, "32 random bytes, base64");
  assert.ok(value(sb.envFile, "RELAY_SHARED_SECRET").length >= 32);
  assert.equal(value(sb.envFile, "ROSGRADER_BOOTSTRAP_ADMIN_EMAIL"), "admin@example.test");
  assert.equal(value(sb.envFile, "ROSGRADER_BASE_URL"), "https://newpc.tail7ead09.ts.net:8443");
  assert.equal(value(sb.envFile, "ROSGRADER_TRUSTED_PROXY_HOPS"), "1");
  assert.equal(value(sb.envFile, "ROSGRADER_LOGIN_MODE"), "relay");
  assert.equal(value(sb.envFile, "RELAY_IDP_ORIGINS"), "https://login.microsoftonline.com,https://login.microsoft.com");
  assert.equal(value(sb.envFile, "CHECKER_URL"), "http://127.0.0.1:7791");
  assert.equal(value(sb.envFile, "CHECKER_PORT"), "7791");
  assert.equal(value(sb.envFile, "CHECKER_SANDBOX_NPROC"), "4096", "RLIMIT_NPROC counts the whole uid, not just the sandbox");
  assert.equal(value(sb.envFile, "DATA_DIR"), path.join(sb.root, "shared/data"));
  assert.equal(value(sb.envFile, "CHECKER_DATA_ROOT"), path.join(sb.root, "shared/data"));
  for (const u of ["rosgrader.target", "rosgrader-web.service", "rosgrader-relay.service", "rosgrader-checker.service", "rosgrader-backup.timer", "rosgrader-backup.service"]) {
    assert.ok(existsSync(path.join(sb.home, ".config/systemd/user", u)), u);
  }
  assert.ok(existsSync(path.join(sb.home, ".local/bin/rosgrader")));
  const calls = readFileSync(path.join(sb.home, "systemctl.log"), "utf8");
  assert.match(calls, /daemon-reload/);
  assert.match(calls, /enable rosgrader\.target/);
  assert.match(calls, /enable --now rosgrader-backup\.timer/);
});

test("safe mode stays forced: ROSGRADER_SAFE_MODE is never set", () => {
  const sb = sandbox();
  install(sb);
  assert.doesNotMatch(readFileSync(sb.envFile, "utf8"), /^ROSGRADER_SAFE_MODE=/m);
});

test("never prints a secret value", () => {
  const sb = sandbox();
  const res = install(sb);
  const secrets = [value(sb.envFile, "ROSGRADER_SECRET_KEY"), value(sb.envFile, "RELAY_SHARED_SECRET")];
  for (const s of secrets) assert.ok(!(res.stdout + res.stderr).includes(s));
});

test("is idempotent: a second run keeps existing secrets and edits the user made", () => {
  const sb = sandbox();
  install(sb);
  writeFileSync(sb.envFile, `${readFileSync(sb.envFile, "utf8")}SMTP_USER=noreply@example.test\n`);
  const before = readFileSync(sb.envFile, "utf8");
  const res = install(sb);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(readFileSync(sb.envFile, "utf8"), before);
  assert.equal(mode(sb.envFile), "600");
});

test("a later run fills in only the keys that are missing", () => {
  const sb = sandbox();
  install(sb);
  const secret = value(sb.envFile, "ROSGRADER_SECRET_KEY");
  writeFileSync(sb.envFile, readFileSync(sb.envFile, "utf8").replace(/^CHECKER_PORT=.*\n/m, ""));
  install(sb);
  assert.equal(value(sb.envFile, "CHECKER_PORT"), "7791");
  assert.equal(value(sb.envFile, "ROSGRADER_SECRET_KEY"), secret);
});

test("keeps a RELAY_IDP_ORIGINS the operator changed", () => {
  const sb = sandbox();
  install(sb);
  writeFileSync(sb.envFile, readFileSync(sb.envFile, "utf8").replace(/^RELAY_IDP_ORIGINS=.*$/m, "RELAY_IDP_ORIGINS=https://login.microsoftonline.com,https://adfs.example.test"));
  install(sb);
  assert.equal(value(sb.envFile, "RELAY_IDP_ORIGINS"), "https://login.microsoftonline.com,https://adfs.example.test");
});

test("creates the deploy key and ssh alias once, and prints only the public key", () => {
  const sb = sandbox();
  const res = install(sb);
  const key = path.join(sb.home, ".ssh/rosgrader_deploy");
  assert.ok(existsSync(key) && existsSync(`${key}.pub`));
  assert.equal(mode(key), "600");
  assert.ok(res.stdout.includes(readFileSync(`${key}.pub`, "utf8").trim()));
  assert.ok(!res.stdout.includes("PRIVATE KEY"));
  const fingerprint = execFileSync("ssh-keygen", ["-lf", key], { encoding: "utf8" });
  install(sb);
  assert.equal(execFileSync("ssh-keygen", ["-lf", key], { encoding: "utf8" }), fingerprint, "key not regenerated");
  const config = readFileSync(path.join(sb.home, ".ssh/config"), "utf8");
  assert.equal(config.match(/^Host github-rosgrader$/gm).length, 1);
  assert.match(config, /IdentityFile .*rosgrader_deploy/);
  assert.match(config, /IdentitiesOnly yes/);
});

test("does not touch other ssh config entries", () => {
  const sb = sandbox();
  execFileSync("mkdir", ["-p", path.join(sb.home, ".ssh")]);
  writeFileSync(path.join(sb.home, ".ssh/config"), "Host other\n  HostName example.test\n");
  install(sb);
  assert.match(readFileSync(path.join(sb.home, ".ssh/config"), "utf8"), /^Host other\n {2}HostName example\.test\n/);
});

test("rejects an unknown option", () => {
  const sb = sandbox();
  assert.notEqual(install(sb, "--bogus").status, 0);
});

test("rejects an admin email that is not a plain address (it is written into a sed expression)", () => {
  const sb = sandbox();
  for (const bad of ["a|b@x.test", "x&y@x.test", "no-at-sign", "a@b.test;rm -rf"]) {
    assert.notEqual(install(sb, "--admin-email", bad).status, 0, bad);
  }
  assert.ok(!existsSync(sb.envFile));
});

test("pins GitHub's published ed25519 host key and refuses unknown hosts", () => {
  const sb = sandbox();
  install(sb);
  const hosts = path.join(sb.home, ".ssh/known_hosts");
  const fingerprint = execFileSync("ssh-keygen", ["-lf", hosts], { encoding: "utf8" });
  assert.match(fingerprint, /SHA256:\+DiY3wvvV6TuJJhbpZisF\/zLDA0zPMSvHdkr4UvCOqU github\.com \(ED25519\)/);
  assert.match(readFileSync(path.join(sb.home, ".ssh/config"), "utf8"), /StrictHostKeyChecking yes/);
  install(sb);
  assert.equal(readFileSync(hosts, "utf8").match(/^github\.com ssh-ed25519 /gm).length, 1, "pinned once");
});

test("re-running on a deployed host exits 0, says so, runs no update and never overwrites units or the CLI", () => {
  const sb = sandbox();
  install(sb);
  execFileSync("mkdir", ["-p", path.join(sb.root, "releases/v0.9.0")]);
  execFileSync("ln", ["-sfn", "releases/v0.9.0", path.join(sb.root, "current")]);
  const unitFile = path.join(sb.home, ".config/systemd/user/rosgrader-web.service");
  const cli = path.join(sb.home, ".local/bin/rosgrader");
  writeFileSync(unitFile, "newer unit from a later release\n");
  writeFileSync(cli, "#!/bin/sh\necho newer cli\n");
  chmodSync(cli, 0o755);
  writeFileSync(sb.envFile, readFileSync(sb.envFile, "utf8").replace(/^CHECKER_SANDBOX_NPROC=.*\n/m, ""));
  const res = spawnSync(INSTALL, [], { env: sb.env, encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.match(res.stdout, /already installed, v0\.9\.0 running/);
  assert.equal(readFileSync(unitFile, "utf8"), "newer unit from a later release\n");
  assert.match(readFileSync(cli, "utf8"), /newer cli/);
  assert.equal(value(sb.envFile, "CHECKER_SANDBOX_NPROC"), "4096", "but missing env keys are still filled in");
});

test("only warns when bsdtar (libarchive-tools) is missing, and never runs apt", () => {
  const sb = sandbox();
  const res = spawnSync(INSTALL, ["--no-update"], { env: { ...sb.env, RG_BSDTAR: path.join(sb.home, "no-such-bsdtar") }, encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.match(res.stderr, /WARNING: bsdtar is not installed.*sudo apt install libarchive-tools/);
  assert.doesNotMatch(readFileSync(INSTALL, "utf8"), /^\s*(sudo\s+)?apt(-get)?\s+install/m);
  const ok = install(sb);
  assert.doesNotMatch(ok.stderr, /bsdtar/, "no warning when bsdtar is there");
});

test("only warns when ffmpeg is missing, and never runs apt", () => {
  const sb = sandbox();
  const res = spawnSync(INSTALL, ["--no-update"], { env: { ...sb.env, RG_FFMPEG: path.join(sb.home, "no-such-ffmpeg") }, encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.match(res.stderr, /WARNING: ffmpeg is not installed.*sudo apt install ffmpeg/);
});

test("a custom root is written into the units as an absolute path and recorded for the CLIs", () => {
  const sb = sandbox();
  const res = install(sb);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const checker = readFileSync(path.join(sb.unitDir, "rosgrader-checker.service"), "utf8");
  assert.match(checker, new RegExp(`^WorkingDirectory=${sb.root}/current/services/checker$`, "m"));
  assert.match(checker, new RegExp(`^Environment=CHECKER_DATA_ROOT=${sb.root}/shared/data$`, "m"));
  assert.match(checker, new RegExp(`^ExecStart=${sb.root}/current/services/checker/\\.venv/bin/python -m checker$`, "m"));
  assert.match(checker, /^EnvironmentFile=%h\/\.config\/rosgrader\/env$/m, "the config dir stays where it is");
  for (const u of readdirSync(UNITS)) {
    const text = readFileSync(path.join(sb.unitDir, u), "utf8");
    assert.doesNotMatch(text, /Projects\/rosgrader/, u);
    assert.equal(mode(path.join(sb.unitDir, u)), "644", u);
  }
  assert.deepEqual(readdirSync(sb.unitDir).filter((f) => f.endsWith(".new")), [], "no temp files left");
  const recorded = path.join(sb.home, ".config/rosgrader/root");
  assert.equal(readFileSync(recorded, "utf8"), `${sb.root}\n`);
  assert.equal(mode(recorded), "600");
  // A later run without ROSGRADER_ROOT (e.g. the user re-running install.sh) keeps using the recorded root.
  const { ROSGRADER_ROOT: _unused, ...rest } = sb.env;
  const again = spawnSync(INSTALL, ["--no-update"], { env: rest, encoding: "utf8" });
  assert.equal(again.status, 0, again.stderr + again.stdout);
  assert.ok(!existsSync(path.join(sb.home, "Projects")), "nothing created under ~/Projects");
  assert.equal(value(sb.envFile, "DATA_DIR"), path.join(sb.root, "shared/data"));
});

test("refuses a custom root a unit line cannot hold (a space), before creating anything", () => {
  const sb = sandbox({ root: "ros grader" });
  const res = install(sb);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /ROSGRADER_ROOT may contain only letters, digits and \. _ \/ @ \+ - \(no spaces\)/);
  assert.ok(!existsSync(sb.root));
  assert.ok(!existsSync(path.join(sb.home, ".config")));
});

test("the default root installs the units byte for byte and records no root", () => {
  const sb = sandbox({ root: null });
  const res = install(sb);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.ok(existsSync(path.join(sb.root, "releases")));
  for (const u of readdirSync(UNITS)) {
    assert.equal(readFileSync(path.join(sb.unitDir, u), "utf8"), readFileSync(path.join(UNITS, u), "utf8"), u);
  }
  assert.ok(!existsSync(path.join(sb.home, ".config/rosgrader/root")));
});
