import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const INSTALL = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "install.sh");

function sandbox() {
  const home = mkdtempSync(path.join(tmpdir(), "rg-install-"));
  const fake = path.join(home, "systemctl");
  writeFileSync(fake, `#!/usr/bin/env bash\necho "$*" >> "${home}/systemctl.log"\n`);
  chmodSync(fake, 0o755);
  const env = { ...process.env, HOME: home, RG_SYSTEMCTL: fake, ROSGRADER_ROOT: path.join(home, "Projects", "ros grader") };
  return { home, env, root: env.ROSGRADER_ROOT, envFile: path.join(home, ".config/rosgrader/env") };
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
