// rosgrader export / import (deploy/bin/rosgrader-move): one encrypted archive moves the deployment to a new machine.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { envPath, exe, openRgx, PASS, runTty, writeEnv } from "./move-sandbox.mjs";
import { makeSandbox } from "./sandbox.mjs";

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

const twice = `${PASS}\n${PASS}\n`;
const OLD_ENV = [
  "# ROSGrader server environment.",
  "DATA_DIR=/old/home/Projects/rosgrader/shared/data",
  "ROSGRADER_SECRET_KEY=archived-secret-value",
  "ROSGRADER_BASE_URL=https://rosgrader.example.ts.net",
  "CHECKER_URL=http://127.0.0.1:7791",
  "CHECKER_PORT=7791",
  "CHECKER_DATA_ROOT=/old/home/Projects/rosgrader/shared/data",
  "ROSGRADER_RELAY_URL=http://127.0.0.1:7790",
  "",
].join("\n");

/** A deployed v0.9.0 with a grade, submissions, media, a temp dir, a WAL file and tailscale state. */
function populate(sb) {
  sb.tag("v0.9.0");
  sb.deploy("v0.9.0");
  sb.write("grade=42");
  const data = path.join(sb.root, "shared/data");
  mkdirSync(path.join(data, "submissions/7/1"), { recursive: true });
  writeFileSync(path.join(data, "submissions/7/1/main.py"), "print('hi')\n");
  mkdirSync(path.join(data, "media"), { recursive: true });
  writeFileSync(path.join(data, "media/logo.png"), "PNG");
  mkdirSync(path.join(data, "tmp/x.unpack"), { recursive: true });
  writeFileSync(path.join(data, "tmp/x.unpack/junk"), "junk");
  writeFileSync(path.join(data, "rosgrader.sqlite-wal"), "wal");
  mkdirSync(path.join(sb.root, "shared/tailscale"), { recursive: true });
  writeFileSync(path.join(sb.root, "shared/tailscale/tailscaled.state"), "node-identity");
  writeFileSync(path.join(sb.root, "shared/tailscale/tailscaled.sock"), "");
  writeEnv(sb, OLD_ENV);
}

const listTar = (buf, dir) => {
  const f = path.join(dir, "check.tar");
  writeFileSync(f, buf);
  return execFileSync("tar", ["-tf", f], { encoding: "utf8" }).split("\n").filter(Boolean).map((n) => n.replace(/^\.\//, ""));
};

describe("export", () => {
  test("writes one encrypted 0600 archive with db, data, env, tailscale state, VERSION and MANIFEST", async () => {
    populate(a);
    const out = path.join(a.base, "move.rgx");
    const res = await runTty(a, ["export", "--out", out], { tty: twice });
    assert.equal(res.code, 0, res.out);
    assert.equal(statSync(out).mode & 0o777, 0o600);
    const raw = readFileSync(out);
    assert.match(raw.subarray(0, 5).toString(), /^RGX1 /);
    assert.equal(raw.indexOf(Buffer.from("archived-secret-value")), -1, "the env must not be readable in the archive");
    assert.equal(raw.indexOf(Buffer.from("ustar")), -1, "the payload is not a plain tar");
    const names = listTar(openRgx(out), a.base);
    for (const n of ["VERSION", "MANIFEST", "env", "db/rosgrader.sqlite", "data/submissions/7/1/main.py", "data/media/logo.png", "tailscale/tailscaled.state"]) {
      assert.ok(names.includes(n), `${n} in ${names}`);
    }
    for (const n of names) {
      assert.ok(!n.startsWith("data/tmp"), `data/tmp excluded: ${n}`);
      assert.ok(!/rosgrader\.sqlite/.test(n) || n === "db/rosgrader.sqlite", `live db files excluded: ${n}`);
      assert.ok(!n.endsWith(".sock"), "the tailscaled socket is excluded");
    }
    assert.ok(res.stdout.includes(out), "prints the path");
    assert.doesNotMatch(res.out, new RegExp(PASS));
    assert.doesNotMatch(readFileSync(path.join(a.root, "shared/update.log"), "utf8"), new RegExp(PASS));
    assert.doesNotMatch(a.log("systemctl.log"), new RegExp(PASS));
    const calls = a.log("systemctl.log");
    assert.match(calls, /stop rosgrader-web[\s\S]*start rosgrader-web/);
    assert.ok(!existsSync(path.join(a.root, "shared/update.lock")), "lock released");
    assert.deepEqual(readdirSync(path.join(a.root, "shared")).filter((f) => f.startsWith(".")), [], "staging removed");
  });

  test("the default output goes to shared/exports/rosgrader-<version>-<stamp>.rgx", async () => {
    populate(a);
    const res = await runTty(a, ["export"], { tty: twice });
    assert.equal(res.code, 0, res.out);
    const files = readdirSync(path.join(a.root, "shared/exports"));
    assert.equal(files.length, 1);
    assert.match(files[0], /^rosgrader-v0\.9\.0-\d{8}-\d{6}\.rgx$/);
  });

  test("a short or mismatched passphrase is refused before web is stopped", async () => {
    populate(a);
    for (const tty of ["short\nshort\n", `${PASS}\n${PASS}x\n`]) {
      const res = await runTty(a, ["export", "--out", path.join(a.base, "x.rgx")], { tty });
      assert.notEqual(res.code, 0);
      assert.ok(!existsSync(path.join(a.base, "x.rgx")));
    }
    assert.doesNotMatch(a.log("systemctl.log"), /stop/);
  });

  test("a failure while copying still restarts web, writes nothing and releases the lock", async () => {
    populate(a);
    writeFileSync(path.join(a.base, "FAIL_BACKUP"), "");
    const res = await runTty(a, ["export", "--out", path.join(a.base, "x.rgx")], { tty: twice });
    assert.notEqual(res.code, 0);
    assert.match(a.log("systemctl.log"), /stop rosgrader-web[\s\S]*start rosgrader-web/);
    assert.ok(!existsSync(path.join(a.base, "x.rgx")));
    assert.ok(!existsSync(path.join(a.root, "shared/update.lock")));
    assert.deepEqual(readdirSync(path.join(a.root, "shared")).filter((f) => f.startsWith(".")), []);
  });

  test("is refused while an update lock exists", async () => {
    populate(a);
    mkdirSync(path.join(a.root, "shared/update.lock"));
    const res = await runTty(a, ["export", "--out", path.join(a.base, "x.rgx")], { tty: twice });
    assert.notEqual(res.code, 0);
    assert.match(res.out, /in progress|lock/i);
    assert.doesNotMatch(a.log("systemctl.log"), /stop/);
    assert.ok(existsSync(path.join(a.root, "shared/update.lock")), "someone else's lock is left alone");
  });

  test("is refused while the daily cleanup runs; a stale cleanup lock does not block", async () => {
    populate(a);
    const cl = path.join(a.root, "shared/cleanup.lock");
    mkdirSync(cl);
    writeFileSync(path.join(cl, "state"), `pid=${process.pid}\n`);
    const res = await runTty(a, ["export", "--out", path.join(a.base, "x.rgx")], { tty: twice });
    assert.notEqual(res.code, 0);
    assert.match(res.out, /daily cleanup is running \(pid \d+\)/);
    assert.ok(!existsSync(path.join(a.root, "shared/update.lock")), "our own lock is removed again");
    writeFileSync(path.join(cl, "state"), "pid=999999\n");
    const ok = await runTty(a, ["export", "--out", path.join(a.base, "y.rgx")], { tty: twice });
    assert.equal(ok.code, 0, ok.out);
    assert.ok(existsSync(cl), "a stale cleanup lock is not deleted by the CLI");
  });

  test("sweeps stale staging dirs left by a crashed export or import", async () => {
    populate(a);
    const old = new Date(Date.now() - 2 * 3600_000);
    for (const d of [".export.crashed", ".import.crashed"]) {
      mkdirSync(path.join(a.root, "shared", d, "p"), { recursive: true });
      writeFileSync(path.join(a.root, "shared", d, "p/env"), "SECRET=plaintext");
      utimesSync(path.join(a.root, "shared", d), old, old);
    }
    const res = await runTty(a, ["export", "--out", path.join(a.base, "x.rgx")], { tty: twice });
    assert.equal(res.code, 0, res.out);
    assert.deepEqual(readdirSync(path.join(a.root, "shared")).filter((f) => f.startsWith(".")), []);
  });

  test("a cleanup lock whose pid was reused by another process (start time differs) does not block", async () => {
    populate(a);
    const cl = path.join(a.root, "shared/cleanup.lock");
    mkdirSync(cl);
    writeFileSync(path.join(cl, "state"), `pid=${process.pid}\nstart=4242\n`);
    const proc = path.join(a.base, "proc");
    mkdirSync(path.join(proc, String(process.pid)), { recursive: true });
    const stat = (start) => `${process.pid} (node) x) S ${Array.from({ length: 18 }, (_, i) => i + 4).join(" ")} ${start} 99 100\n`;
    writeFileSync(path.join(proc, String(process.pid), "stat"), stat(4242));
    const live = await runTty(a, ["export", "--out", path.join(a.base, "x.rgx")], { tty: twice, env: { RG_PROC_ROOT: proc } });
    assert.notEqual(live.code, 0);
    assert.match(live.out, /daily cleanup is running/);
    writeFileSync(path.join(proc, String(process.pid), "stat"), stat(777));
    const reused = await runTty(a, ["export", "--out", path.join(a.base, "y.rgx")], { tty: twice, env: { RG_PROC_ROOT: proc } });
    assert.equal(reused.code, 0, reused.out);
  });

  test("refuses an --out that exists or is a symlink", async () => {
    populate(a);
    writeFileSync(path.join(a.base, "exists.rgx"), "x");
    symlinkSync(path.join(a.base, "elsewhere"), path.join(a.base, "link.rgx"));
    for (const f of ["exists.rgx", "link.rgx"]) {
      const res = await runTty(a, ["export", "--out", path.join(a.base, f)], { tty: twice });
      assert.notEqual(res.code, 0, f);
    }
    assert.ok(!existsSync(path.join(a.base, "elsewhere")));
  });

  test("uses age -p when age is installed and no passphrase fd is given", async () => {
    populate(a);
    const age = path.join(a.base, "fakebin/age");
    exe(age, `echo "$*" >> "${a.base}/age.log"
out=""; while [ $# -gt 0 ]; do case $1 in -o) out=$2; shift 2;; *) shift;; esac; done
{ printf 'age-encryption.org/v1\\n'; cat; } > "$out"`);
    const out = path.join(a.base, "age.rgx");
    const res = await runTty(a, ["export", "--out", out], { env: { RG_PASSPHRASE_FD: "", RG_AGE: age } });
    assert.equal(res.code, 0, res.out);
    assert.match(a.log("age.log"), /-p/);
    assert.match(readFileSync(out).subarray(0, 21).toString(), /^age-encryption\.org\/v1/);
    assert.equal(statSync(out).mode & 0o777, 0o600);
  });
});

describe("import", () => {
  /** B: install.sh --no-update state: an env with B's own instance keys, empty data dir, the same tag on its origin. */
  function freshTarget() {
    b.tag("v0.9.0");
    mkdirSync(path.join(b.root, "shared/data"), { recursive: true });
    writeEnv(
      b,
      [
        "DATA_DIR=/new/home/rosgrader/shared/data",
        "ROSGRADER_SECRET_KEY=fresh-generated-on-target",
        "CHECKER_URL=http://127.0.0.1:7891",
        "CHECKER_PORT=7891",
        "CHECKER_DATA_ROOT=/new/home/rosgrader/shared/data",
        "ROSGRADER_RELAY_URL=http://127.0.0.1:7890",
        "",
      ].join("\n"),
    );
  }

  async function exported() {
    populate(a);
    const out = path.join(a.base, "move.rgx");
    const res = await runTty(a, ["export", "--out", out], { tty: twice });
    assert.equal(res.code, 0, res.out);
    return out;
  }

  test("round trip: same DB, data, version and node state; instance keys from the target, secrets from the archive", async () => {
    const file = await exported();
    freshTarget();
    const res = await runTty(b, ["import", file], { tty: `${PASS}\nMOVED\n` });
    assert.equal(res.code, 0, res.out);
    assert.equal(b.current(), "v0.9.0");
    assert.equal(b.db(), a.db());
    assert.equal(readFileSync(path.join(b.root, "shared/data/submissions/7/1/main.py"), "utf8"), "print('hi')\n");
    assert.equal(readFileSync(path.join(b.root, "shared/data/media/logo.png"), "utf8"), "PNG");
    assert.ok(!existsSync(path.join(b.root, "shared/data/tmp")));
    assert.equal(readFileSync(path.join(b.root, "shared/tailscale/tailscaled.state"), "utf8"), "node-identity");
    const env = readFileSync(envPath(b), "utf8");
    assert.equal(statSync(envPath(b)).mode & 0o777, 0o600);
    assert.match(env, /^ROSGRADER_SECRET_KEY=archived-secret-value$/m);
    assert.doesNotMatch(env, /fresh-generated-on-target/);
    assert.match(env, /^ROSGRADER_BASE_URL=https:\/\/rosgrader\.example\.ts\.net$/m);
    assert.match(env, /^DATA_DIR=\/new\/home\/rosgrader\/shared\/data$/m);
    assert.match(env, /^CHECKER_PORT=7891$/m);
    assert.match(env, /^CHECKER_URL=http:\/\/127\.0\.0\.1:7891$/m);
    assert.match(env, /^ROSGRADER_RELAY_URL=http:\/\/127\.0\.0\.1:7890$/m);
    assert.doesNotMatch(env, /\/old\/home|7791|7790/);
    assert.equal(env.match(/^DATA_DIR=/gm).length, 1);
    assert.doesNotMatch(res.out, /archived-secret-value|fresh-generated/);
    assert.doesNotMatch(res.out, new RegExp(PASS));
    assert.match(res.out, /version: v0\.9\.0/, "prints the status at the end");
    assert.ok(!existsSync(path.join(b.root, "shared/update.lock")));
    assert.deepEqual(readdirSync(path.join(b.root, "shared")).filter((f) => f.startsWith(".")), [], "staging removed");
  });

  test("refuses a target that already has data; --force needs REPLACE typed, then keeps the old data aside", async () => {
    const file = await exported();
    freshTarget();
    writeFileSync(path.join(b.root, "shared/data/old-upload.bin"), "old");
    const plain = await runTty(b, ["import", file], { tty: `${PASS}\nMOVED\n` });
    assert.notEqual(plain.code, 0);
    assert.match(plain.out, /already has data|--force/i);
    const noReplace = await runTty(b, ["import", file, "--force"], { tty: `nope\n${PASS}\nMOVED\n` });
    assert.notEqual(noReplace.code, 0);
    assert.ok(existsSync(path.join(b.root, "shared/data/old-upload.bin")), "nothing touched");
    const forced = await runTty(b, ["import", file, "--force"], { tty: `REPLACE\n${PASS}\nMOVED\n` });
    assert.equal(forced.code, 0, forced.out);
    assert.equal(b.db(), a.db());
    assert.ok(!existsSync(path.join(b.root, "shared/data/old-upload.bin")));
    const aside = readdirSync(path.join(b.root, "shared")).filter((f) => f.startsWith("replaced-"));
    assert.equal(aside.length, 1);
    assert.ok(existsSync(path.join(b.root, "shared", aside[0], "data/old-upload.bin")));
    assert.match(readFileSync(path.join(b.root, "shared", aside[0], "env"), "utf8"), /fresh-generated-on-target/, "the replaced env is kept too");
    assert.equal(statSync(path.join(b.root, "shared", aside[0], "env")).mode & 0o777, 0o600);
  });

  test("--force refuses before changing anything while the target's node is running (its socket exists)", async () => {
    const file = await exported();
    freshTarget();
    b.deploy("v0.9.0");
    b.write("grade=on-target");
    const ts = path.join(b.root, "shared/tailscale");
    mkdirSync(ts, { recursive: true });
    writeFileSync(path.join(ts, "tailscaled.state"), "target-node");
    // A real (stale) unix socket, as a running tailscaled leaves; bound relative to dodge the 104-byte path limit.
    execFileSync("python3", ["-c", "import socket; s=socket.socket(socket.AF_UNIX); s.bind('tailscaled.sock'); s.close()"], { cwd: ts });
    const before = b.db();
    const res = await runTty(b, ["import", file, "--force"], { tty: `REPLACE\n${PASS}\nMOVED\n` });
    assert.notEqual(res.code, 0);
    assert.match(res.out, /rosgrader-tailscaled is running/);
    assert.equal(b.current(), "v0.9.0", "current untouched");
    assert.equal(b.db(), before, "database untouched");
    assert.equal(readFileSync(path.join(ts, "tailscaled.state"), "utf8"), "target-node");
    assert.match(readFileSync(envPath(b), "utf8"), /fresh-generated-on-target/);
    assert.deepEqual(readdirSync(path.join(b.root, "shared")).filter((f) => f.startsWith("replaced-") || f.startsWith(".")), []);
    assert.doesNotMatch(b.log("systemctl.log"), /stop/);
    assert.ok(!existsSync(path.join(b.root, "shared/update.lock")));
  });

  test("without --force, an existing node state refuses the import before anything is written", async () => {
    const file = await exported();
    freshTarget();
    mkdirSync(path.join(b.root, "shared/tailscale"), { recursive: true });
    writeFileSync(path.join(b.root, "shared/tailscale/tailscaled.state"), "target-node");
    const res = await runTty(b, ["import", file], { tty: `${PASS}\nMOVED\n` });
    assert.notEqual(res.code, 0);
    assert.match(res.out, /already holds a node state/);
    assert.ok(!existsSync(path.join(b.root, "shared/data/rosgrader.sqlite")));
    assert.match(readFileSync(envPath(b), "utf8"), /fresh-generated-on-target/, "env untouched");
    assert.equal(readFileSync(path.join(b.root, "shared/tailscale/tailscaled.state"), "utf8"), "target-node");
  });

  test("--force over a deployed target replaces it and redeploys the archive's release", async () => {
    const file = await exported();
    freshTarget();
    b.deploy("v0.9.0");
    b.write("grade=on-target");
    const res = await runTty(b, ["import", file, "--force"], { tty: `REPLACE\n${PASS}\nMOVED\n` });
    assert.equal(res.code, 0, res.out);
    assert.equal(b.db(), a.db());
    assert.match(b.log("systemctl.log"), /stop rosgrader\.target/);
  });

  test("a wrong passphrase or a flipped byte is refused before anything is decrypted or restored", async () => {
    const file = await exported();
    freshTarget();
    const wrong = await runTty(b, ["import", file], { tty: "wrong passphrase!!\nMOVED\n" });
    assert.notEqual(wrong.code, 0);
    assert.match(wrong.out, /wrong passphrase|changed/i);
    const buf = readFileSync(file);
    buf[buf.length - 40] ^= 0x01;
    const bad = path.join(b.base, "tampered.rgx");
    writeFileSync(bad, buf);
    const tampered = await runTty(b, ["import", bad], { tty: `${PASS}\nMOVED\n` });
    assert.notEqual(tampered.code, 0);
    assert.match(tampered.out, /wrong passphrase|changed/i);
    assert.ok(!existsSync(path.join(b.root, "shared/data/rosgrader.sqlite")));
    assert.ok(!existsSync(path.join(b.root, "current")));
    assert.match(readFileSync(envPath(b), "utf8"), /fresh-generated-on-target/, "env untouched");
    assert.deepEqual(readdirSync(path.join(b.root, "shared")).filter((f) => f.startsWith(".")), []);
  });

  test("the node state is only restored after MOVED is typed, and --force cannot skip that", async () => {
    const file = await exported();
    freshTarget();
    const no = await runTty(b, ["import", file], { tty: `${PASS}\nyes\n` });
    assert.notEqual(no.code, 0);
    assert.match(no.out, /MOVED/);
    assert.ok(!existsSync(path.join(b.root, "shared/data/rosgrader.sqlite")), "nothing restored");
    const forced = await runTty(b, ["import", file, "--force"], { tty: `${PASS}\n\n` });
    assert.notEqual(forced.code, 0);
    assert.ok(!existsSync(path.join(b.root, "shared/tailscale/tailscaled.state")));
  });

  test("--no-tailscale skips the node state (rehearsal) and does not ask for MOVED", async () => {
    const file = await exported();
    freshTarget();
    const res = await runTty(b, ["import", file, "--no-tailscale"], { tty: `${PASS}\n` });
    assert.equal(res.code, 0, res.out);
    assert.ok(!existsSync(path.join(b.root, "shared/tailscale/tailscaled.state")));
    assert.equal(b.db(), a.db());
  });

  test("refuses when the target has no env file yet (install.sh --no-update first)", async () => {
    const file = await exported();
    b.tag("v0.9.0");
    const res = await runTty(b, ["import", file], { tty: `${PASS}\nMOVED\n` });
    assert.notEqual(res.code, 0);
    assert.match(res.out, /install\.sh --no-update/);
  });

  test("the update's exit code is propagated when the release is unhealthy", async () => {
    const file = await exported();
    b.tag("v0.9.0", { healthy: false });
    mkdirSync(path.join(b.root, "shared/data"), { recursive: true });
    writeEnv(b, "DATA_DIR=/x\n");
    const res = await runTty(b, ["import", file, "--no-tailscale"], { tty: `${PASS}\n` });
    assert.notEqual(res.code, 0);
  });
});
