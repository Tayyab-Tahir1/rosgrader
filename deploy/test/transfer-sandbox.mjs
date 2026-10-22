// Harness for rosgrader --server-transfer / --server-host (deploy/bin/rosgrader-transfer, rosgrader-host): two
// sandboxes (old machine A, new machine B) from sandbox.mjs, a fake GitHub API + uploads server (draft releases,
// assets, deploy keys) that redirects downloads to a second "storage" server, stateful fake systemctl and tailscale,
// per-machine web servers (/healthz with the version, /healthz/ops behind the token file) and a "public internet"
// server that answers for whichever machine runs the node. No network.
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { exe, writeEnv } from "./move-sandbox.mjs";
import { makeSandbox } from "./sandbox.mjs";

export const REPO_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..");
export const BIN = path.join(REPO_DIR, "deploy", "bin");
export const TOKEN = "github_pat_TESTtoken0123456789abcdefghijklmnop";
export const NODE_URL = "https://rosgrader.example.ts.net";
const OWNER_REPO = "Tayyab-Tahir1/rosgrader";

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`)));
const body = (req) =>
  new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });

/** Fake GitHub: releases, assets (uploads on the same server), deploy keys, and a short link. */
export async function fakeGitHub() {
  const gh = { releases: [], keys: [], requests: [], blobAuth: [], nextId: 100, failUploads: 0, keyStatus: 201, corrupt: null };
  const storage = createServer((req, res) => {
    gh.blobAuth.push(req.headers.authorization ?? "");
    const id = Number(req.url.split("/").pop());
    const asset = gh.releases.flatMap((r) => r.assets).find((a) => a.id === id);
    if (!asset) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": "application/octet-stream" });
    res.end(gh.corrupt === asset.name ? Buffer.concat([asset.data.subarray(0, -1), Buffer.from("!")]) : asset.data);
  });
  const storageUrl = await listen(storage);
  const json = (res, code, value) => res.writeHead(code, { "content-type": "application/json" }).end(value === undefined ? "" : JSON.stringify(value));
  const view = (a) => ({ id: a.id, name: a.name, size: a.data.length, state: "uploaded" });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const data = await body(req);
    gh.requests.push({ method: req.method, path: url.pathname, auth: req.headers.authorization === `Bearer ${TOKEN}` });
    if (url.pathname === "/short") return res.writeHead(302, { location: gh.shortTarget ?? `${NODE_URL}/` }).end();
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(res, 401, { message: "Bad credentials" });
    const base = `/repos/${OWNER_REPO}`;
    const p = url.pathname;
    if (p === base && req.method === "GET") return json(res, 200, { full_name: OWNER_REPO, permissions: { push: true } });
    if (p === `${base}/releases` && req.method === "GET") return json(res, 200, gh.releases.map((r) => ({ id: r.id, tag_name: r.tag, draft: true, assets: r.assets.map(view) })));
    if (p === `${base}/releases` && req.method === "POST") {
      const doc = JSON.parse(data.toString());
      const rel = { id: gh.nextId++, tag: doc.tag_name, draft: doc.draft, assets: [] };
      gh.releases.push(rel);
      return json(res, 201, { id: rel.id, tag_name: rel.tag, draft: true });
    }
    let m = p.match(new RegExp(`^${base}/releases/(\\d+)/assets$`));
    if (m) {
      const rel = gh.releases.find((r) => r.id === Number(m[1]));
      if (!rel) return json(res, 404, { message: "Not Found" });
      if (req.method === "GET") return json(res, 200, rel.assets.map(view));
      if (gh.failUploads > 0) {
        gh.failUploads -= 1;
        return json(res, 502, { message: "Bad gateway" });
      }
      const name = url.searchParams.get("name");
      if (rel.assets.some((a) => a.name === name)) return json(res, 422, { message: "already_exists" });
      const asset = { id: gh.nextId++, name, data };
      rel.assets.push(asset);
      return json(res, 201, view(asset));
    }
    m = p.match(new RegExp(`^${base}/releases/(\\d+)$`));
    if (m && req.method === "DELETE") {
      const before = gh.releases.length;
      gh.releases = gh.releases.filter((r) => r.id !== Number(m[1]));
      return json(res, before === gh.releases.length ? 404 : 204);
    }
    m = p.match(new RegExp(`^${base}/releases/assets/(\\d+)$`));
    if (m) {
      const id = Number(m[1]);
      const rel = gh.releases.find((r) => r.assets.some((a) => a.id === id));
      if (!rel) return json(res, 404, { message: "Not Found" });
      if (req.method === "DELETE") {
        rel.assets = rel.assets.filter((a) => a.id !== id);
        return json(res, 204);
      }
      return res.writeHead(302, { location: `${storageUrl}/blob/${id}` }).end();
    }
    if (p === `${base}/keys` && req.method === "POST") {
      gh.keys.push(JSON.parse(data.toString()));
      return json(res, gh.keyStatus, gh.keyStatus === 201 ? { id: 1 } : { message: "nope" });
    }
    return json(res, 404, { message: "Not Found" });
  });
  gh.url = await listen(server);
  gh.release = () => gh.releases[0];
  gh.asset = (name) => gh.releases.flatMap((r) => r.assets).find((a) => a.name === name);
  gh.close = () => {
    server.close();
    storage.close();
  };
  return gh;
}

// Stateful systemctl: units.state holds unit=active|inactive; rosgrader.target means web + relay + checker.
const SYSTEMCTL_HOOK = (base) => `ST="${base}/units.state"
a=("$@"); [ "\${a[0]:-}" = --user ] && a=("\${a[@]:1}")
verb=\${a[0]:-}; a=("\${a[@]:1}")
now=0; [ "\${a[0]:-}" = --now ] && { now=1; a=("\${a[@]:1}"); }
units() { for u in "\${a[@]}"; do case $u in rosgrader.target) echo rosgrader-web rosgrader-relay rosgrader-checker ;; -*) ;; *) echo "$u" ;; esac; done; }
put() { touch "$ST"; { grep -v "^$1=" "$ST" || true; echo "$1=$2"; } > "$ST.tmp"; mv "$ST.tmp" "$ST"; }
case $verb in
  start | restart) for u in $(units); do put "$u" active; done; exit 0 ;;
  stop) for u in $(units); do put "$u" inactive; done; exit 0 ;;
  enable) if [ "$now" = 1 ]; then for u in $(units); do put "$u" active; done; fi; exit 0 ;;
  disable) if [ "$now" = 1 ]; then for u in $(units); do put "$u" inactive; done; fi; exit 0 ;;
  is-active) s=$(sed -n "s/^\${a[0]}=//p" "$ST" 2>/dev/null | tail -n 1); echo "\${s:-inactive}"; [ "$s" = active ]; exit $? ;;
  *) exit 0 ;;
esac`;

const unitActive = (sb, unit) => (existsSync(path.join(sb.base, "units.state")) ? readFileSync(path.join(sb.base, "units.state"), "utf8") : "").includes(`${unit}=active`);
const currentTag = (sb) => {
  try {
    return path.basename(readlinkSync(path.join(sb.root, "current")));
  } catch {
    return "";
  }
};

/** Web server of one machine: /healthz (version of `current`, 503 when web is stopped) and /healthz/ops. */
async function webServer(sb, opsOf) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const tag = currentTag(sb);
    const up = tag && unitActive(sb, "rosgrader-web") && existsSync(path.join(sb.root, "releases", tag, "HEALTHY"));
    if (url.pathname === "/healthz") {
      res.writeHead(up ? 200 : 503, { "content-type": "application/json" });
      return res.end(JSON.stringify(up ? { ok: true, version: tag.slice(1) } : { ok: false }));
    }
    if (url.pathname === "/healthz/ops") {
      const file = path.join(sb.root, "shared/data/tmp/ops-check.token");
      let okToken = false;
      try {
        okToken = (statSync(file).mode & 0o777) === 0o600 && readFileSync(file, "utf8").trim() === req.headers["x-rosgrader-ops"];
        if (okToken) rmSync(file);
      } catch {
        okToken = false;
      }
      if (!okToken || !up) return res.writeHead(404).end("Not Found");
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(opsOf()));
    }
    res.writeHead(404).end();
  });
  return listen(server).then((url) => ({ url, close: () => server.close() }));
}

export const OPS_OK = (sb) => ({
  version: currentTag(sb).slice(1),
  dataDir: path.join(sb.root, "shared/data"),
  baseUrl: NODE_URL,
  moodle: { connections: 1, decryptable: 1, serviceOk: true, live: "ok" },
  mail: { configured: true, verify: "ok" },
  google: { configured: false, readable: false },
  microsoft: { configured: false, redirectUri: `${NODE_URL}/login/microsoft/callback` },
  relay: { ok: true },
  checker: { ok: true, ros: true, buildAvailable: true },
});

const OLD_ENV = (sb) =>
  [
    `DATA_DIR=${path.join(sb.root, "shared/data")}`,
    "ROSGRADER_SECRET_KEY=archived-secret-value",
    `ROSGRADER_BASE_URL=${NODE_URL}`,
    "CHECKER_URL=http://127.0.0.1:7791",
    "CHECKER_PORT=7791",
    "ROSGRADER_RELAY_URL=http://127.0.0.1:7790",
    "",
  ].join("\n");

/** Both machines, the fake GitHub and the "internet". A runs v0.9.0 from its own node; B is a fresh machine. */
export async function makeMove() {
  const gh = await fakeGitHub();
  const a = await makeSandbox({ spaces: false });
  const b = await makeSandbox({ spaces: false });
  const ops = { a: () => OPS_OK(a), b: () => OPS_OK(b) };
  const webA = await webServer(a, () => ops.a());
  const webB = await webServer(b, () => ops.b());
  // The internet reaches whichever machine runs the node (if both did, A would win: the guards must prevent that).
  const pub = createServer((req, res) => {
    const sb = unitActive(a, "rosgrader-tailscaled") ? a : unitActive(b, "rosgrader-tailscaled") ? b : null;
    const tag = sb ? currentTag(sb) : "";
    const up = sb && tag && unitActive(sb, "rosgrader-web");
    if (!up) return res.writeHead(502).end();
    if (req.url === "/healthz") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, version: tag.slice(1) }));
    if (req.url === "/login") return res.writeHead(200).end("login");
    res.writeHead(404).end();
  });
  const pubUrl = await listen(pub);

  for (const [sb, id] of [[a, "machine-a"], [b, "machine-b"]]) {
    const fake = path.join(sb.base, "fakebin");
    sb.hook(SYSTEMCTL_HOOK(sb.base));
    exe(path.join(fake, "tailscale"), `echo "$*" >> "${sb.base}/tailscale.log"
case "\${1:-}" in --socket=*) shift ;; esac
grep -q '^rosgrader-tailscaled=active' "${sb.base}/units.state" 2>/dev/null && on=1 || on=0
case "$1" in
  version) echo 1.80.0 ;;
  status) if [ "$on" = 1 ]; then echo '{"Self":{"Online":true,"DNSName":"rosgrader.example.ts.net."}}'; else exit 1; fi ;;
  funnel) if [ "$on" = 1 ] && [ "\${2:-}" = status ]; then echo "${NODE_URL} (Funnel on)"; fi ;;
  *) ;;
esac`);
    exe(path.join(fake, "systemd-run"), `printf '%s\\n' "$*" >> "${sb.base}/systemd-run.log"`);
    for (const t of ["google-chrome", "bwrap", "ffmpeg", "bsdtar"]) exe(path.join(fake, t), `echo "${t} 1.0"`);
    exe(path.join(fake, "loginctl"), "echo yes");
    // The services' Python must be >= 3.10; on a dev Mac /usr/bin/python3 is older, so the sandbox's system PATH gets
    // the first python3 of the caller's PATH.
    const py = execFileSync("bash", ["-c", "command -v python3"], { encoding: "utf8" }).trim();
    exe(path.join(fake, "python3"), `exec "${py}" "$@"`);
    writeFileSync(path.join(sb.base, "os-release"), 'ID=ubuntu\nVERSION_ID="24.04"\nVERSION_CODENAME=noble\n');
    mkdirSync(path.join(sb.base, "apparmor"), { recursive: true });
    copyFileSync(path.join(REPO_DIR, "deploy/apparmor/rosgrader-bwrap"), path.join(sb.base, "apparmor/rosgrader-bwrap"));
    mkdirSync(path.join(sb.base, "ros"), { recursive: true });
    writeFileSync(path.join(sb.base, "ros/setup.bash"), "");
    Object.assign(sb.env, {
      RG_CONF_DIR: path.join(sb.base, ".config/rosgrader"),
      RG_TAILSCALE: path.join(fake, "tailscale"),
      RG_SYSTEMD_RUN: path.join(fake, "systemd-run"),
      RG_GH_API: gh.url,
      RG_GH_UPLOADS: gh.url,
      RG_NODE_URL: NODE_URL,
      RG_SHORT_URL: `${gh.url}/short`,
      RG_PUBLIC_URL: pubUrl,
      RG_WEB_HEALTH: `${(sb === a ? webA : webB).url}/healthz`,
      RG_MACHINE_ID: id,
      RG_SYS_PATH: `${fake}:/usr/local/bin:/usr/bin:/bin`,
      RG_OS_RELEASE: path.join(sb.base, "os-release"),
      RG_APPARMOR_DIR: path.join(sb.base, "apparmor"),
      RG_ROS_DIR: path.join(sb.base, "ros"),
      RG_LOGINCTL: path.join(fake, "loginctl"),
      RG_POLL: "0.1",
      RG_POLL_FAST: "0.1",
      RG_HOST_WAIT: "0",
      RG_PLAIN: "1",
    });
  }
  // A: deployed, healthy, serving from its own node, with a grade and some files.
  a.tag("v0.9.0");
  a.deploy("v0.9.0");
  a.write("grade=42");
  const data = path.join(a.root, "shared/data");
  mkdirSync(path.join(data, "submissions/7/1"), { recursive: true });
  writeFileSync(path.join(data, "submissions/7/1/main.py"), "print('hi')\n");
  mkdirSync(path.join(a.root, "shared/tailscale"), { recursive: true });
  writeFileSync(path.join(a.root, "shared/tailscale/tailscaled.state"), "node-identity");
  writeEnv(a, OLD_ENV(a));
  writeFileSync(path.join(a.base, ".config/rosgrader/root"), `${a.root}\n`);
  writeFileSync(path.join(a.base, "units.state"), ["rosgrader-web", "rosgrader-relay", "rosgrader-checker", "rosgrader-tailscaled", "rosgrader-backup.timer"].map((u) => `${u}=active`).join("\n") + "\n");
  // B: a fresh machine whose origin carries the same release tag.
  b.tag("v0.9.0");

  return {
    gh,
    a,
    b,
    ops,
    close() {
      gh.close();
      webA.close();
      webB.close();
      pub.close();
      a.close();
      b.close();
    },
  };
}

/** Run a CLI with `tty` lines on fd 3 (RG_TTY_FD=3): the token, the code, typed confirmations. */
export function runCli(sb, args, { tty = "", env: extra = {}, cli = path.join(BIN, "rosgrader") } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cli, args, { env: { ...sb.env, RG_TTY_FD: "3", RG_PASSPHRASE_FD: "", RG_CONFIRM_FD: "", ...extra }, stdio: ["pipe", "pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr, out: stdout + stderr });
    });
    child.stdio[3].on("error", () => {});
    child.stdio[3].end(tty);
    child.stdin.end();
  });
}

export const CODE_RE = /Transfer code:\s+([0-9A-Z]{5}(?:-[0-9A-Z]{5}){5})/;

/** Old machine: transfer (detached); returns the result and the printed code. */
export async function transfer(m, { tty = `${TOKEN}\nTRANSFER\n`, args = [] } = {}) {
  const res = await runCli(m.a, ["--server-transfer", "--detach", ...args], { tty });
  return { res, code: res.stdout.match(CODE_RE)?.[1] ?? "" };
}

/** New machine: host with the token, the code and HOST typed. */
export function host(m, code, { args = [], tty } = {}) {
  return runCli(m.b, ["--server-host", ...args], { tty: tty ?? `${TOKEN}\n${code}\nHOST\n` });
}

/** The old machine's background watcher, one poll. */
export function watchOnce(m) {
  return runCli(m.a, ["_watch", "--once"], { cli: path.join(m.a.root, "shared/transfer/rosgrader-transfer") });
}

export const state = (sb, file = "state") => {
  const f = path.join(sb.root, "shared/transfer", file);
  return existsSync(f) ? Object.fromEntries(readFileSync(f, "utf8").trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])) : null;
};
