import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "systemd");
const unit = (name) => readFileSync(path.join(DIR, name), "utf8");
/** Directives only: comments and the UnsetEnvironment denylist (which names secrets in order to remove them) dropped. */
const directives = (name) =>
  unit(name)
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("#") && !l.startsWith("UnsetEnvironment="))
    .join("\n");
const SERVICES = ["rosgrader-web.service", "rosgrader-relay.service", "rosgrader-checker.service"];

test("the web unit serves next on 127.0.0.1:7810 from the current release", () => {
  const u = unit("rosgrader-web.service");
  assert.match(u, /^ExecStart=.*next start -p 7810 -H 127\.0\.0\.1$/m);
  assert.match(u, /^WorkingDirectory=%h\/Projects\/rosgrader\/current\/apps\/web$/m);
});

test("no unit can listen beyond loopback", () => {
  for (const f of readdirSync(DIR)) assert.doesNotMatch(directives(f), /0\.0\.0\.0|::\]?|-H\s+(?!127\.0\.0\.1)\S+/, f);
});

test("the three services load the env file, restart on failure, join the target and cap memory", () => {
  for (const f of SERVICES) {
    const u = unit(f);
    assert.match(u, /^EnvironmentFile=%h\/\.config\/rosgrader\/env$/m, f);
    assert.match(u, /^Restart=on-failure$/m, f);
    assert.match(u, /^PartOf=rosgrader\.target$/m, f);
    assert.match(u, /^MemoryMax=\d+[MG]$/m, f);
    assert.match(u, /^WorkingDirectory=%h\/Projects\/rosgrader\/current\//m, f);
  }
});

test("the target wants all three services", () => {
  const t = unit("rosgrader.target");
  for (const f of SERVICES) assert.ok(t.includes(f), f);
});

test("the checker listens on 7791, not the relay's 7790, and keeps its data root under shared/", () => {
  const u = unit("rosgrader-checker.service");
  assert.match(u, /^Environment=CHECKER_PORT=7791$/m);
  assert.match(u, /^Environment=CHECKER_DATA_ROOT=%h\/Projects\/rosgrader\/shared\/data$/m);
  assert.match(unit("rosgrader-relay.service"), /^Environment=RELAY_PORT=7790$/m);
});

test("units carry no secrets and never turn safe mode off", () => {
  for (const f of readdirSync(DIR)) {
    assert.doesNotMatch(directives(f), /SECRET|PASSWORD|TOKEN|SAFE_MODE/i, f);
  }
});

test("the backup runs rosgrader backup --daily at 03:00 and catches up after downtime", () => {
  assert.match(unit("rosgrader-backup.service"), /^ExecStart=%h\/\.local\/bin\/rosgrader backup --daily$/m);
  const t = unit("rosgrader-backup.timer");
  assert.match(t, /^OnCalendar=\*-\*-\* 03:00:00$/m);
  assert.match(t, /^Persistent=true$/m);
});

test("relay and checker do not receive the web app's secrets", () => {
  for (const f of ["rosgrader-relay.service", "rosgrader-checker.service"]) {
    const line = unit(f).match(/^UnsetEnvironment=(.*)$/m)?.[1] ?? "";
    for (const key of ["ROSGRADER_SECRET_KEY", "SMTP_APP_PASSWORD", "SMTP_USER", "GOOGLE_SA_JSON", "ROSGRADER_BOOTSTRAP_ADMIN_EMAIL"]) {
      assert.ok(line.split(/\s+/).includes(key), `${f} must unset ${key}`);
    }
  }
  assert.ok(!/UnsetEnvironment/.test(unit("rosgrader-web.service")));
  assert.ok(!/UnsetEnvironment=.*RELAY_SHARED_SECRET/.test(unit("rosgrader-relay.service")), "the relay needs its shared secret");
});

test("services are private by default, dump no cores and rate-limit restarts", () => {
  for (const f of SERVICES) {
    const u = unit(f);
    assert.match(u, /^UMask=0077$/m, f);
    assert.match(u, /^LimitCORE=0$/m, f);
    assert.match(u, /^StartLimitBurst=\d+$/m, f);
  }
});

test("relay and checker keep user namespaces available (no NoNewPrivileges / syscall filters)", () => {
  for (const f of ["rosgrader-relay.service", "rosgrader-checker.service"]) {
    assert.doesNotMatch(directives(f), /NoNewPrivileges|SystemCallFilter|RestrictAddressFamilies|RestrictNamespaces/, f);
  }
});

test("the checker unit has no PrivateTmp: in a user manager it moves the service into its own user namespace and bwrap then fails with EPERM", () => {
  assert.doesNotMatch(directives("rosgrader-checker.service"), /PrivateTmp|PrivateUsers|ProtectSystem|ProtectHome|RestrictNamespaces/);
});

test("a failing backup leaves a marker that `rosgrader status` shows", () => {
  assert.match(unit("rosgrader-backup.service"), /^OnFailure=rosgrader-backup-failed\.service$/m);
  const failed = unit("rosgrader-backup-failed.service");
  assert.match(failed, /^Type=oneshot$/m);
  assert.match(failed, /ExecStart=.*%h\/Projects\/rosgrader\/shared\/backup-failed/);
});

test("the checker needs none of the relay's or the web app's secrets", () => {
  const line = unit("rosgrader-checker.service").match(/^UnsetEnvironment=(.*)$/m)?.[1] ?? "";
  assert.ok(line.split(/\s+/).includes("RELAY_SHARED_SECRET"));
});

// In a *user* systemd manager, PrivateTmp= / PrivateUsers= / PrivateNetwork= (and the other mount-namespace
// sandboxing options) make systemd create an unprivileged user namespace for the service. Inside it the AppArmor
// restriction on nested user namespaces applies: bubblewrap fails with EPERM (checker), and headless Chrome loses
// its network (net::ERR_INTERNET_DISCONNECTED, so every Uni-ID login failed as moodle_unreachable). Verified on newpc
// with systemd-run: only PrivateTmp=yes made the difference. No rosgrader unit may use them.
test("no rosgrader unit uses a private namespace (PrivateTmp / PrivateUsers / PrivateNetwork and friends)", () => {
  for (const f of readdirSync(DIR)) {
    assert.doesNotMatch(directives(f), /^(PrivateTmp|PrivateUsers|PrivateNetwork|PrivateDevices|PrivateIPC|PrivateMounts|ProtectSystem|ProtectHome|ProtectProc|ReadOnlyPaths|InaccessiblePaths|TemporaryFileSystem|RestrictNamespaces)=/m, f);
  }
});
