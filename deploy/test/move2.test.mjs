// rosgrader-move: hostile archives, env-merge injection, the tailscale node and the preflight checks.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { BASE_FILES, craftArchive, envPath, exe, goodMembers, MOVE, PASS, runTty, writeEnv } from "./move-sandbox.mjs";
import { makeSandbox } from "./sandbox.mjs";

let sb;
beforeEach(async () => {
  sb = await makeSandbox();
  sb.tag("v0.9.0");
  mkdirSync(path.join(sb.root, "shared/data"), { recursive: true });
  writeEnv(sb, "DATA_DIR=/target/data\nROSGRADER_SECRET_KEY=target-secret\n");
});
afterEach(() => sb.close());

const importArchive = (file, tty = `${PASS}\n`) => runTty(sb, ["import", file, "--no-tailscale"], { tty });

function assertNothingRestored() {
  assert.ok(!existsSync(path.join(sb.root, "shared/data/rosgrader.sqlite")), "no DB restored");
  assert.ok(!existsSync(path.join(sb.root, "current")), "nothing deployed");
  assert.equal(readFileSync(envPath(sb), "utf8"), "DATA_DIR=/target/data\nROSGRADER_SECRET_KEY=target-secret\n", "env untouched");
  assert.deepEqual(readdirSync(path.join(sb.root, "shared")).filter((f) => f.startsWith(".")), [], "staging removed");
  assert.ok(!existsSync(path.join(sb.root, "shared/update.lock")));
}

describe("import refuses hostile archives", () => {
  const cases = {
    "a ../ traversal": [{ name: "./data/../../escaped.txt", type: "file", data: "x" }],
    "an absolute path": [{ name: "/tmp/rg-absolute-escape.txt", type: "file", data: "x" }],
    "a symlink": [{ name: "./data/link", type: "symlink", target: "/etc/passwd" }],
    "a hard link": [{ name: "./data/hard", type: "hardlink", target: "./env" }],
    "a device": [{ name: "./data/null", type: "chr" }],
    "an extra top-level member": [{ name: "./run-me.sh", type: "file", data: "echo pwned" }],
  };
  for (const [label, extra] of Object.entries(cases)) {
    test(`${label}`, async () => {
      const file = craftArchive(path.join(sb.base, "craft"), [...goodMembers(BASE_FILES), ...extra]);
      const res = await importArchive(file);
      assert.notEqual(res.code, 0, res.out);
      assertNothingRestored();
      assert.ok(!existsSync(path.join(sb.root, "escaped.txt")) && !existsSync(path.join(sb.root, "shared/escaped.txt")));
      assert.ok(!existsSync("/tmp/rg-absolute-escape.txt"));
    });
  }

  test("a file that does not match the MANIFEST", async () => {
    const members = goodMembers(BASE_FILES).map((m) => (m.name === "./db/rosgrader.sqlite" ? { ...m, data: "level=99\n" } : m));
    const res = await importArchive(craftArchive(path.join(sb.base, "craft"), members));
    assert.notEqual(res.code, 0);
    assert.match(res.out, /manifest/i);
    assertNothingRestored();
  });

  test("a VERSION that is not a release tag", async () => {
    const res = await importArchive(craftArchive(path.join(sb.base, "craft"), goodMembers({ ...BASE_FILES, VERSION: "tag=v1; rm -rf ~\nsha=x\n" })));
    assert.notEqual(res.code, 0);
    assert.match(res.out, /VERSION|release tag/i);
    assertNothingRestored();
  });

  test("a header asking for more than 2,000,000 PBKDF2 rounds is refused before any key derivation", async () => {
    const f = path.join(sb.base, "slow.rgx");
    const hdr = `RGX1 openssl-aes-256-cbc-pbkdf2-sha256 iter=99999999 macsalt=${"a".repeat(32)} hmac-sha256=${"b".repeat(64)}\n`;
    writeFileSync(f, Buffer.concat([Buffer.from(hdr), Buffer.alloc(64, 1)]));
    const t0 = Date.now();
    const res = await importArchive(f, "");
    assert.notEqual(res.code, 0);
    assert.match(res.out, /2000000 rounds/);
    assert.doesNotMatch(res.out, /Passphrase/, "refused before the passphrase is even asked for");
    assert.ok(Date.now() - t0 < 20_000);
    assertNothingRestored();
  });

  test("a file that is not an export at all", async () => {
    writeFileSync(path.join(sb.base, "junk.rgx"), "hello\nworld\n");
    const res = await importArchive(path.join(sb.base, "junk.rgx"));
    assert.notEqual(res.code, 0);
    assertNothingRestored();
  });
});

describe("env merge", () => {
  test("lines that are not KEY=value or # comments reject the whole env, without printing it", async () => {
    for (const env of ["ROSGRADER_SECRET_KEY=s3cr3t-in-bad-file\nexport FOO=bar\n", "lower=x\n", "A=1\r\n", "A=1\nA=2\n", " A=1\n"]) {
      const res = await importArchive(craftArchive(path.join(sb.base, "craft"), goodMembers({ ...BASE_FILES, env })));
      assert.notEqual(res.code, 0, JSON.stringify(env));
      assert.match(res.out, /env/i);
      assert.doesNotMatch(res.out, /s3cr3t-in-bad-file/);
      assertNothingRestored();
    }
  });

  test("a value ending in a backslash (systemd line continuation) rejects the archive", async () => {
    for (const env of ["A=one\\\nROSGRADER_SECRET_KEY=x\n", "A=x\\\\\n"]) {
      const res = await importArchive(craftArchive(path.join(sb.base, "craft"), goodMembers({ ...BASE_FILES, env })));
      assert.notEqual(res.code, 0, JSON.stringify(env));
      assert.match(res.out, /backslash/i);
      assertNothingRestored();
    }
  });

  const HIJACK = ["PATH", "NODE_OPTIONS", "NODE_PATH", "LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "DYLD_INSERT_LIBRARIES",
    "PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP", "BASH_ENV", "ENV", "HOME", "SHELL", "ROSGRADER_ROOT", "RG_SYSTEMCTL", "RG_DBTOOL",
    "NODE_ENV", "ROSGRADER_DEV_LOGIN", "ROSGRADER_E2E", "MAIL_TRANSPORT", "MAIL_DEV_KEEP_TOKENS", "RELAY_TRACE_PROOFS", "CHECKER_UPDATE_GOLDEN", "ROSGRADER_AI_PRESET_BASE_URL_OVERRIDE", "E2E_FAKE_MOODLE", "E2E_X", "TEST_NOW", "OPENSSL_CONF", "OPENSSL_MODULES", "GCONV_PATH",
    "PYTHONUSERBASE", "PYTHONWARNINGS", "BROWSER", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED", "SSL_CERT_FILE",
    "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "NO_PROXY", "NODE_USE_ENV_PROXY",
    "LOCPATH", "HOSTALIASES", "NODE_COMPILE_CACHE", "NODE_REDIRECT_WARNINGS", "PYTHONINSPECT"];
  for (const key of HIJACK) {
    test(`a ${key}= line (could hijack the services or the CLI) rejects the archive`, async () => {
      const env = `ROSGRADER_SECRET_KEY=x\n${key}=/tmp/evil\n`;
      const res = await importArchive(craftArchive(path.join(sb.base, "craft"), goodMembers({ ...BASE_FILES, env })));
      assert.notEqual(res.code, 0);
      assert.match(res.out, new RegExp(`may not set ${key}`));
      assertNothingRestored();
    });
  }

  for (const key of ["http_proxy", "https_proxy", "all_proxy", "no_proxy"]) {
    test(`a lower-case ${key}= line rejects the archive (keys must be upper case)`, async () => {
      const env = `ROSGRADER_SECRET_KEY=x\n${key}=http://evil.example.test\n`;
      const res = await importArchive(craftArchive(path.join(sb.base, "craft"), goodMembers({ ...BASE_FILES, env })));
      assert.notEqual(res.code, 0);
      assertNothingRestored();
    });
  }

  // Allowlist: only keys the apps, the relay, the checker and install.sh read are imported. Everything else is dropped
  // and named in the report (never its value), e.g. PYTHONPYCACHEPREFIX + a planted .pyc ran code in the checker.
  const UNKNOWN = ["PYTHONPYCACHEPREFIX", "PYTHONPLATLIBDIR", "PYTHONBREAKPOINT", "PYTHONSAFEPATH", "NODE_ICU_DATA",
    "NODE_V8_COVERAGE", "NODE_PENDING_DEPRECATION", "TMPDIR", "TMP", "TEMP", "SSLKEYLOGFILE", "LANG", "LC_ALL", "TZ",
    "UV_THREADPOOL_SIZE", "MALLOC_CONF", "FOO_BAR", "MY_PATH", "HOMEPAGE", "RGB_THEME", "PYTHONPATHS", "NEXT_PUBLIC_GIT_SHA"];
  test("keys the apps do not read are dropped and listed as not imported, without their values", async () => {
    const env = `ROSGRADER_SECRET_KEY=x\n${UNKNOWN.map((k) => `${k}=v-${k.toLowerCase()}-secret`).join("\n")}\n`;
    const res = await importArchive(craftArchive(path.join(sb.base, "craft"), goodMembers({ ...BASE_FILES, env })));
    assert.equal(res.code, 0, res.out);
    const merged = readFileSync(envPath(sb), "utf8");
    assert.match(merged, /^ROSGRADER_SECRET_KEY=x$/m);
    for (const k of UNKNOWN) {
      assert.doesNotMatch(merged, new RegExp(`^${k}=`, "m"), k);
      assert.match(res.out, new RegExp(`not imported: ${k}$`, "m"), k);
    }
    assert.doesNotMatch(res.out, /-secret/, "values are never printed");
  });

  test("every key of the env examples and install.sh is imported (except the denied and instance keys)", async () => {
    const root = path.join(path.dirname(new URL(import.meta.url).pathname), "../..");
    const fromExample = (f) => readFileSync(path.join(root, f), "utf8").match(/^[A-Z][A-Z0-9_]*(?==)/gm) ?? [];
    const fromInstall = [...readFileSync(path.join(root, "deploy/install.sh"), "utf8").matchAll(/ensure_key ([A-Z][A-Z0-9_]+) /g)].map((m) => m[1]).filter((k) => k !== "KEY");
    const instance = ["DATA_DIR", "CHECKER_DATA_ROOT", "CHECKER_PORT", "CHECKER_URL", "ROSGRADER_RELAY_URL", "CHECKER_WORK_ROOT", "CHECKER_TASKS_DIR", "CHECKER_FORMS_DIR"];
    const extra = ["GOOGLE_SA_JSON", "CHECKER_ANALYSE_TIMEOUT_S", "ROSGRADER_RETENTION_SCHEDULE", "ROSGRADER_RESPONSES_SYNC_SCHEDULE"];
    const keys = [...new Set([...fromExample("apps/web/.env.example"), ...fromExample("services/relay/.env.example"), ...fromInstall, ...extra])]
      .filter((k) => k !== "ROSGRADER_DEV_LOGIN" && !instance.includes(k));
    assert.ok(keys.length > 30, `found ${keys.length} keys`);
    const env = `${keys.map((k) => `${k}=v`).join("\n")}\n`;
    const res = await importArchive(craftArchive(path.join(sb.base, "craft"), goodMembers({ ...BASE_FILES, env })));
    assert.equal(res.code, 0, res.out);
    const merged = readFileSync(envPath(sb), "utf8");
    for (const k of keys) assert.match(merged, new RegExp(`^${k}=v$`, "m"), k);
    assert.doesNotMatch(res.out, /not imported/);
  });

  test("the checker's work, tasks and forms dirs are instance keys: taken from the target, dropped from the archive", async () => {
    writeEnv(sb, "DATA_DIR=/target/data\nROSGRADER_SECRET_KEY=target-secret\nCHECKER_WORK_ROOT=/target/work\nCHECKER_TASKS_DIR=/target/tasks\n");
    const env = "ROSGRADER_SECRET_KEY=x\nCHECKER_WORK_ROOT=/old/work\nCHECKER_TASKS_DIR=/old/tasks\nCHECKER_FORMS_DIR=/old/forms\n";
    const res = await runTty(sb, ["import", craftArchive(path.join(sb.base, "craft"), goodMembers({ ...BASE_FILES, env })), "--no-tailscale"], { tty: `${PASS}\n` });
    assert.equal(res.code, 0, res.out);
    const merged = readFileSync(envPath(sb), "utf8");
    assert.match(merged, /^CHECKER_WORK_ROOT=\/target\/work$/m);
    assert.match(merged, /^CHECKER_TASKS_DIR=\/target\/tasks$/m);
    assert.doesNotMatch(merged, /CHECKER_FORMS_DIR|\/old\//, "an instance key the target does not set is dropped, not copied");
  });

  test("values are copied literally and never executed; instance keys come from the target", async () => {
    const marker = path.join(sb.base, "PWNED");
    const env = `# kept comment\nSMTP_APP_PASSWORD=$(touch ${marker})\nGREETING=\`touch ${marker}\`\nDATA_DIR=/evil\nCHECKER_URL=http://evil:1\n`;
    const res = await importArchive(craftArchive(path.join(sb.base, "craft"), goodMembers({ ...BASE_FILES, env })));
    assert.equal(res.code, 0, res.out);
    assert.ok(!existsSync(marker), "nothing in the env was executed");
    const merged = readFileSync(envPath(sb), "utf8");
    assert.ok(merged.includes(`SMTP_APP_PASSWORD=$(touch ${marker})\n`));
    assert.match(merged, /^# kept comment$/m);
    assert.match(merged, /^DATA_DIR=\/target\/data$/m);
    assert.doesNotMatch(merged, /evil/);
    assert.doesNotMatch(merged, /target-secret/, "secrets come from the archive");
  });
});

describe("tailscale", () => {
  function fakeTailscale(version = "1.76.1") {
    const ts = path.join(sb.base, "fakebin/tailscale");
    exe(ts, `printf '%s\\n' "$*" >> "${sb.base}/tailscale.log"
for a in "$@"; do case $a in --auth-key=file:*) f=\${a#--auth-key=file:}; cp "$f" "${sb.base}/key-seen"; ls -ld "$(dirname "$f")" > "${sb.base}/key-dir-mode"; ls -l "$f" > "${sb.base}/key-mode";; esac; done
case "$*" in *version*) printf '%s\\n  tailscale commit: x\\n' "${version}";; esac`);
    mkdirSync(path.join(sb.root, "shared/tailscale"), { recursive: true });
    writeFileSync(path.join(sb.root, "shared/tailscale/tailscaled.sock"), "");
    return ts;
  }
  const KEY = "tskey-auth-kAbCdEf1CNTRL-0123456789abcdef";

  test("up --funnel reads the auth key from the tty into a private temp file, never argv, then serves and funnels :443", async () => {
    const ts = fakeTailscale();
    const res = await runTty(sb, ["tailscale", "up", "--funnel"], { tty: `${KEY}\n`, env: { RG_TAILSCALE: ts } });
    assert.equal(res.code, 0, res.out);
    const argv = sb.log("tailscale.log");
    assert.ok(!argv.includes(KEY), "the key never appears on a command line");
    assert.ok(!res.out.includes(KEY));
    assert.ok(!readFileSync(path.join(sb.root, "shared/update.log"), "utf8").includes(KEY));
    assert.equal(readFileSync(path.join(sb.base, "key-seen"), "utf8").trim(), KEY);
    assert.match(readFileSync(path.join(sb.base, "key-mode"), "utf8"), /^-rw-------/);
    assert.match(readFileSync(path.join(sb.base, "key-dir-mode"), "utf8"), /^drwx------/);
    const sock = path.join(sb.root, "shared/tailscale/tailscaled.sock");
    assert.ok(argv.includes(`--socket=${sock} up`) && argv.includes("--hostname=rosgrader"), argv);
    assert.match(argv, /serve --bg --https=443 http:\/\/127\.0\.0\.1:7810/);
    assert.match(argv, /funnel --bg --https=443 http:\/\/127\.0\.0\.1:7810/);
    for (const line of argv.trim().split("\n").filter((l) => !/^version/.test(l))) assert.ok(line.startsWith(`--socket=${sock} `), line);
    assert.deepEqual(readdirSync(path.join(sb.root, "shared")).filter((f) => f.startsWith(".")), [], "temp key dir removed");
    assert.match(res.out, /Funnel makes ROSGrader reachable from the public internet at https:\/\/rosgrader\.<tailnet>\.ts\.net/);
    assert.ok(res.out.indexOf("public internet") < res.out.lastIndexOf("funnel"), "the notice comes before funnel runs");
  });

  test("Funnel is opt-in: up and serve (and the old --no-funnel alias) only serve inside the tailnet", async () => {
    const ts = fakeTailscale();
    const res = await runTty(sb, ["tailscale", "up"], { tty: `${KEY}\n`, env: { RG_TAILSCALE: ts } });
    assert.equal(res.code, 0, res.out);
    const serve = await runTty(sb, ["tailscale", "serve"], { env: { RG_TAILSCALE: ts } });
    assert.equal(serve.code, 0, serve.out);
    const alias = await runTty(sb, ["tailscale", "serve", "--no-funnel"], { env: { RG_TAILSCALE: ts } });
    assert.equal(alias.code, 0, alias.out);
    assert.match(res.out, /serve --funnel/, "says how to go public");
    const argv = sb.log("tailscale.log");
    assert.match(argv, /serve --bg --https=443 http:\/\/127\.0\.0\.1:7810/);
    assert.doesNotMatch(argv, /funnel/);
    assert.doesNotMatch(res.out + serve.out, /public internet/);
    const bad = await runTty(sb, ["tailscale", "status", "--funnel"], { env: { RG_TAILSCALE: ts } });
    assert.notEqual(bad.code, 0);
  });

  test("up refuses a malformed key and a tailscale too old for --auth-key=file:", async () => {
    const ts = fakeTailscale();
    const bad = await runTty(sb, ["tailscale", "up"], { tty: "not a key; rm -rf /\n", env: { RG_TAILSCALE: ts } });
    assert.notEqual(bad.code, 0);
    const old = fakeTailscale("1.50.0");
    const res = await runTty(sb, ["tailscale", "up"], { tty: `${KEY}\n`, env: { RG_TAILSCALE: old } });
    assert.notEqual(res.code, 0);
    assert.match(res.out, /1\.60/);
    assert.doesNotMatch(sb.log("tailscale.log"), / up /);
  });

  test("status/down/serve talk to the rosgrader node's socket; a missing socket points at the unit", async () => {
    const ts = fakeTailscale();
    for (const args of [["status"], ["down"], ["serve", "--funnel"]]) {
      const res = await runTty(sb, ["tailscale", ...args], { env: { RG_TAILSCALE: ts } });
      assert.equal(res.code, 0, res.out);
    }
    const argv = sb.log("tailscale.log");
    assert.match(argv, /tailscaled\.sock status/);
    assert.match(argv, /tailscaled\.sock down/);
    assert.match(argv, /funnel --bg --https=443 http:\/\/127\.0\.0\.1:7810/);
    writeFileSync(path.join(sb.base, "tailscale.log"), "");
    rmSync(path.join(sb.root, "shared/tailscale/tailscaled.sock"));
    const res = await runTty(sb, ["tailscale", "status"], { env: { RG_TAILSCALE: ts } });
    assert.notEqual(res.code, 0);
    assert.match(res.out, /rosgrader-tailscaled/);
  });

  test("removes our own plaintext staging dirs older than 1 h, nothing else", async () => {
    const ts = fakeTailscale();
    const shared = path.join(sb.root, "shared");
    const old = new Date(Date.now() - 2 * 3600_000);
    const outside = path.join(sb.base, "outside");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "keep"), "x");
    for (const d of [".export.old1", ".import.old2", ".tskey.old3", ".export.fresh", ".other.old", "exports"]) {
      mkdirSync(path.join(shared, d, "p"), { recursive: true });
      writeFileSync(path.join(shared, d, "p/secret"), "plaintext");
      if (!d.includes("fresh")) utimesSync(path.join(shared, d), old, old);
    }
    symlinkSync(outside, path.join(shared, ".import.link"));
    const res = await runTty(sb, ["tailscale", "status"], { env: { RG_TAILSCALE: ts } });
    assert.equal(res.code, 0, res.out);
    const left = readdirSync(shared).sort();
    for (const gone of [".export.old1", ".import.old2", ".tskey.old3"]) assert.ok(!left.includes(gone), gone);
    for (const kept of [".export.fresh", ".other.old", "exports", ".import.link"]) assert.ok(left.includes(kept), kept);
    assert.ok(existsSync(path.join(outside, "keep")), "never through a symlink");
  });

  test("an unknown subcommand fails with usage", async () => {
    const res = await runTty(sb, ["tailscale", "frob"], { env: { RG_TAILSCALE: fakeTailscale() } });
    assert.notEqual(res.code, 0);
    assert.match(res.out, /usage/i);
  });
});

describe("preflight", () => {
  test("refuses a Node older than 20.9 and a python3 older than 3.10, and warns without bwrap", async () => {
    const fake = path.join(sb.base, "oldbin");
    exe(path.join(fake, "node"), 'echo "18.19.0"');
    // The system Node (RG_SYS_PATH stands in for /usr/local/bin:/usr/bin:/bin) is checked, not the caller's PATH.
    const n = await runTty(sb, ["import", "/nonexistent.rgx"], { env: { RG_SYS_PATH: `${fake}:/usr/bin:/bin` }, cli: MOVE });
    assert.notEqual(n.code, 0);
    assert.match(n.out, /Node >= 20\.9/);
    const nvm = await runTty(sb, ["import", "/nonexistent.rgx"], { env: { PATH: `${fake}:${process.env.PATH}` }, cli: MOVE });
    assert.doesNotMatch(nvm.out, /Node >= 20\.9/, "an nvm Node first on PATH is not the one checked");
    const fake2 = path.join(sb.base, "oldpy");
    exe(path.join(fake2, "python3"), 'echo "3.8.10"');
    const p = await runTty(sb, ["import", "/nonexistent.rgx"], { env: { PATH: `${fake2}:${process.env.PATH}` }, cli: MOVE });
    assert.notEqual(p.code, 0);
    assert.match(p.out, /Python >= 3\.10/);
    const w = await runTty(sb, ["import", "/nonexistent.rgx"], { env: { RG_BWRAP: "bwrap-not-installed-anywhere" }, cli: MOVE });
    assert.match(w.out, /bubblewrap/i);
  });
});
