import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "systemd");
const unit = (name) => readFileSync(path.join(DIR, name), "utf8");
const SERVICES = ["rosgrader-web.service", "rosgrader-relay.service", "rosgrader-checker.service"];

test("the web unit serves next on 127.0.0.1:7810 from the current release", () => {
  const u = unit("rosgrader-web.service");
  assert.match(u, /^ExecStart=.*next start -p 7810 -H 127\.0\.0\.1$/m);
  assert.match(u, /^WorkingDirectory=%h\/Projects\/rosgrader\/current\/apps\/web$/m);
});

test("no unit can listen beyond loopback", () => {
  for (const f of readdirSync(DIR)) assert.doesNotMatch(unit(f), /0\.0\.0\.0|::\]?|-H\s+(?!127\.0\.0\.1)\S+/, f);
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
    const u = unit(f);
    assert.doesNotMatch(u, /SECRET|PASSWORD|TOKEN|SAFE_MODE/i, f);
  }
});

test("the backup runs rosgrader backup daily at 03:00 and catches up after downtime", () => {
  assert.match(unit("rosgrader-backup.service"), /^ExecStart=%h\/\.local\/bin\/rosgrader backup$/m);
  const t = unit("rosgrader-backup.timer");
  assert.match(t, /^OnCalendar=\*-\*-\* 03:00:00$/m);
  assert.match(t, /^Persistent=true$/m);
});
