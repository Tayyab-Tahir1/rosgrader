// Helpers for deploy/bin/rosgrader-move tests: run the CLI with a pipe on fd 3 standing in for the tty (passphrase and
// typed confirmations), and build .rgx archives independently of the CLI (the documented format) so tests can feed
// crafted or hostile archives to `import`. No network.
import { execFileSync, spawn } from "node:child_process";
import { createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin");
export const ROSGRADER = path.join(BIN, "rosgrader");
export const MOVE = path.join(BIN, "rosgrader-move");
export const PASS = "correct horse battery staple";
const ITER = 600000;

/** Run `cli args` with `tty` written to fd 3 (RG_PASSPHRASE_FD=3, RG_CONFIRM_FD=3). */
export function runTty(sb, args, { tty = "", env: extra = {}, cli = ROSGRADER, input = "" } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cli, args, {
      env: { ...sb.env, RG_CONF_DIR: path.join(sb.base, ".config/rosgrader"), RG_PASSPHRASE_FD: "3", RG_CONFIRM_FD: "3", ...extra },
      stdio: ["pipe", "pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), 90_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr, out: stdout + stderr });
    });
    child.stdio[3].on("error", () => {});
    child.stdio[3].end(tty);
    child.stdin.end(input);
  });
}

export function writeEnv(sb, body) {
  const dir = path.join(sb.base, ".config/rosgrader");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "env"), body);
  chmodSync(path.join(dir, "env"), 0o600);
  return path.join(dir, "env");
}

export const envPath = (sb) => path.join(sb.base, ".config/rosgrader/env");

export function exe(file, body) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(file, 0o755);
}

/** Encrypt `tarFile` into the RGX1 openssl format: header line + `openssl enc` output; HMAC over the ciphertext. */
export function sealTar(tarFile, outFile, pass = PASS) {
  const ct = execFileSync("openssl", ["enc", "-aes-256-cbc", "-pbkdf2", "-iter", String(ITER), "-salt", "-pass", `pass:${pass}`, "-in", tarFile]);
  const salt = randomBytes(16);
  const key = pbkdf2Sync(pass, salt, ITER, 32, "sha256");
  const mac = createHmac("sha256", key).update(ct).digest("hex");
  const header = `RGX1 openssl-aes-256-cbc-pbkdf2-sha256 iter=${ITER} macsalt=${salt.toString("hex")} hmac-sha256=${mac}\n`;
  writeFileSync(outFile, Buffer.concat([Buffer.from(header), ct]));
  return outFile;
}

/** Decrypt an RGX1 file back to a tar buffer (test-side check of the format). */
export function openRgx(file, pass = PASS) {
  const buf = readFileSync(file);
  const nl = buf.indexOf(0x0a);
  const header = buf.subarray(0, nl).toString();
  const m = header.match(/^RGX1 openssl-aes-256-cbc-pbkdf2-sha256 iter=(\d+) macsalt=([0-9a-f]{32}) hmac-sha256=([0-9a-f]{64})$/);
  if (!m) throw new Error(`bad header: ${header}`);
  const ct = buf.subarray(nl + 1);
  const mac = createHmac("sha256", pbkdf2Sync(pass, Buffer.from(m[2], "hex"), Number(m[1]), 32, "sha256")).update(ct).digest("hex");
  if (mac !== m[3]) throw new Error("mac mismatch");
  return execFileSync("openssl", ["enc", "-d", "-aes-256-cbc", "-pbkdf2", "-iter", m[1], "-pass", `pass:${pass}`], { input: ct });
}

/**
 * Build a tar with python's tarfile (members the shell tools would refuse to create) and seal it.
 * `members`: [{ name, type: "file"|"dir"|"symlink"|"hardlink"|"chr", data?, target? }].
 */
export function craftArchive(dir, members, pass = PASS) {
  mkdirSync(dir, { recursive: true });
  const tar = path.join(dir, "crafted.tar");
  const py = `
import io, json, sys, tarfile
members = json.loads(sys.argv[2])
with tarfile.open(sys.argv[1], "w", format=tarfile.PAX_FORMAT) as t:
    for m in members:
        ti = tarfile.TarInfo(m["name"])
        ti.mode = 0o600
        data = None
        if m["type"] == "file":
            data = m.get("data", "").encode()
            ti.size = len(data)
        elif m["type"] == "dir":
            ti.type = tarfile.DIRTYPE; ti.mode = 0o700
        elif m["type"] == "symlink":
            ti.type = tarfile.SYMTYPE; ti.linkname = m["target"]
        elif m["type"] == "hardlink":
            ti.type = tarfile.LNKTYPE; ti.linkname = m["target"]
        elif m["type"] == "chr":
            ti.type = tarfile.CHRTYPE; ti.devmajor = 1; ti.devminor = 3
        t.addfile(ti, io.BytesIO(data) if data is not None else None)
`;
  execFileSync("python3", ["-c", py, tar, JSON.stringify(members)]);
  return sealTar(tar, path.join(dir, "crafted.rgx"), pass);
}

/** sha256 MANIFEST lines in the CLI's format ("<hex>  ./path"), sorted, for crafted archives. */
export function manifestFor(files) {
  return Object.keys(files)
    .sort()
    .map((name) => `${execFileSync("shasum", ["-a", "256"], { input: files[name] }).toString().split(" ")[0]}  ./${name}`)
    .join("\n")
    .concat("\n");
}

/** A well-formed archive (valid manifest) with the given files plus optional extra hostile members. */
export function goodMembers(files) {
  const dirs = new Set();
  for (const name of Object.keys(files)) {
    const parts = name.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  return [
    { name: ".", type: "dir" },
    ...[...dirs].sort().map((d) => ({ name: `./${d}`, type: "dir" })),
    ...Object.entries(files).map(([name, data]) => ({ name: `./${name}`, type: "file", data })),
    { name: "./MANIFEST", type: "file", data: manifestFor(files) },
  ];
}

export const BASE_FILES = {
  VERSION: "tag=v0.9.0\nsha=abc1234\n",
  env: "ROSGRADER_SECRET_KEY=archived-secret\n",
  "db/rosgrader.sqlite": "level=3\n",
  "data/submissions/1/a.txt": "hello\n",
};
