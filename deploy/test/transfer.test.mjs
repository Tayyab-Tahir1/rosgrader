// rosgrader --server-transfer (old machine) and --server-host (new machine): the app moves through a temporary,
// encrypted draft release; the old copy is removed only after the new machine verified everything.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { CODE_RE, host, makeMove, NODE_URL, OPS_OK, runCli, state, TOKEN, transfer, watchOnce } from "./transfer-sandbox.mjs";

let m;
beforeEach(async () => {
  m = await makeMove();
});
afterEach(() => m.close());

const units = (sb) => readFileSync(path.join(sb.base, "units.state"), "utf8");
const active = (sb, unit) => units(sb).includes(`${unit}=active`);
const names = () => (m.gh.release()?.assets ?? []).map((a) => a.name).sort();
const everything = (sb) =>
  ["update.log", "systemctl.log", "tailscale.log", "systemd-run.log"]
    .map((f) => [path.join(sb.root, "shared", f), path.join(sb.base, f)])
    .flat()
    .filter((f) => existsSync(f))
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");

describe("transfer -> host -> verified -> old copy removed", () => {
  test("the full move keeps the data, the node and the address, then removes the old copy and the release", async () => {
    const t = await transfer(m);
    assert.equal(t.res.code, 0, t.res.out);
    assert.match(t.code, /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){5}$/, "Crockford base32, 6 groups of 5");
    assert.equal(t.res.stdout.match(new RegExp(t.code, "g")).length, 1, "the code is printed exactly once");
    // Old machine: node stopped before the app, nothing runs, and a reboot would not start it.
    const calls = m.a.log("systemctl.log");
    assert.ok(calls.indexOf("disable --now rosgrader-tailscaled") < calls.indexOf("stop rosgrader.target"), calls);
    assert.match(calls, /disable rosgrader\.target/);
    for (const u of ["rosgrader-web", "rosgrader-relay", "rosgrader-checker", "rosgrader-tailscaled"]) assert.ok(!active(m.a, u), u);
    assert.deepEqual(names(), ["part-000.rgx", "transfer.json"]);
    assert.equal(m.gh.releases[0].draft, true);
    assert.match(m.gh.releases[0].tag, /^rosgrader-transfer-[0-9a-f]{12}$/);
    const tr = JSON.parse(m.gh.asset("transfer.json").data.toString());
    assert.equal(tr.tag, "v0.9.0");
    assert.equal(tr.node_stopped, true);
    assert.doesNotMatch(JSON.stringify(tr), /archived-secret-value|grade=42|main\.py/, "transfer.json holds no secrets or data");
    assert.equal(m.gh.asset("part-000.rgx").data.indexOf(Buffer.from("archived-secret-value")), -1, "the archive is encrypted");
    assert.equal(state(m.a).phase, "waiting");
    assert.match(m.a.log("systemd-run.log"), /--unit=rosgrader-transfer-watch .*_watch$/m);
    assert.doesNotMatch(m.a.log("systemd-run.log"), new RegExp(TOKEN), "the token is not on the watcher's command line");

    const h = await host(m, t.code);
    assert.equal(h.code, 0, h.out);
    // New machine: the same release, data and node, serving.
    assert.equal(m.b.current(), "v0.9.0");
    assert.match(m.b.db(), /grade=42/);
    assert.equal(readFileSync(path.join(m.b.root, "shared/data/submissions/7/1/main.py"), "utf8"), "print('hi')\n");
    assert.equal(readFileSync(path.join(m.b.root, "shared/tailscale/tailscaled.state"), "utf8"), "node-identity");
    assert.match(readFileSync(path.join(m.b.base, ".config/rosgrader/env"), "utf8"), /^ROSGRADER_SECRET_KEY=archived-secret-value$/m);
    assert.ok(active(m.b, "rosgrader-tailscaled") && active(m.b, "rosgrader-web"));
    assert.deepEqual(m.gh.keys.map((k) => k.read_only), [true], "a read-only deploy key");
    assert.ok(names().includes("verified.json") && !names().includes("part-000.rgx"), `parts deleted, verified posted: ${names()}`);
    assert.ok(readdirSync(path.join(m.b.root, "shared/backups")).some((f) => f.startsWith("manual-")), "a first backup on the new machine");
    for (const word of ["database", "files", "Moodle", "mail", "public address", "short link"]) assert.match(h.out, new RegExp(`\\[ok\\] ${word}`), word);

    const w = await watchOnce(m);
    assert.equal(w.code, 0, w.out);
    // Old machine: every copy of data, secrets and node identity is gone; what a move back needs stays.
    for (const gone of ["current", "releases", "shared/data", "shared/tailscale", "shared/backups", "shared/transfer"]) assert.ok(!existsSync(path.join(m.a.root, gone)), gone);
    assert.ok(!existsSync(path.join(m.a.base, ".config/rosgrader/env")), "env removed");
    assert.ok(existsSync(path.join(m.a.base, ".config/rosgrader/root")), "the install root record stays");
    assert.match(readFileSync(path.join(m.a.root, "shared/transfer-last"), "utf8"), /tag=v0\.9\.0/);
    assert.match(m.a.log("systemctl.log"), /disable --now rosgrader\.target rosgrader-backup\.timer/);
    assert.equal(m.gh.releases.length, 0, "the temporary release is deleted");
    // The token went only to the GitHub API, never to the storage host, and appears in no log or output.
    assert.ok(m.gh.requests.filter((r) => !r.path.startsWith("/short")).every((r) => r.auth));
    assert.ok(m.gh.blobAuth.every((a) => a === ""), "no Authorization header on the storage redirect");
    for (const text of [t.res.out, h.out, w.out, everything(m.a), everything(m.b)]) assert.ok(!text.includes(TOKEN), "token leaked");
    for (const text of [everything(m.a), everything(m.b), h.out]) assert.ok(!text.includes(t.code), "code leaked");
  });

  test("rosgrader --update and the status show the transfer while it waits", async () => {
    await transfer(m);
    const up = await runCli(m.a, ["--update", "v0.9.0"]);
    assert.notEqual(up.code, 0);
    assert.match(up.out, /server transfer is in progress/);
    const st = await runCli(m.a, ["--server-status"]);
    assert.match(st.out, /handing the app over[\s\S]*phase\s+waiting/);
  });
});

describe("refusals before anything changes", () => {
  test("a wrong code is refused three times: no claim, nothing installed", async () => {
    await transfer(m);
    const wrong = "AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA";
    const h = await host(m, "", { tty: `${TOKEN}\n${wrong}\nnot a code\n${wrong}\n` });
    assert.notEqual(h.code, 0);
    assert.match(h.out, /wrong code three times/);
    assert.ok(!names().some((n) => n.startsWith("claim-")));
    assert.ok(!existsSync(path.join(m.b.root, "shared")), "nothing installed");
  });

  test("the old machine refuses without its own address, and stops nothing", async () => {
    m.gh.shortTarget = "https://lab.example.ts.net";
    const t = await transfer(m);
    assert.notEqual(t.res.code, 0);
    assert.match(t.res.out, /short link .*points at https:\/\/lab\.example\.ts\.net/);
    assert.ok(active(m.a, "rosgrader-web") && active(m.a, "rosgrader-tailscaled"));
    assert.equal(m.gh.releases.length, 0);
    assert.equal(state(m.a), null);
  });

  test("a part that does not match its sha256 is refused before anything is imported", async () => {
    const t = await transfer(m);
    m.gh.corrupt = "part-000.rgx";
    const h = await host(m, t.code);
    assert.notEqual(h.code, 0);
    assert.match(h.out, /does not match its checksum after 3 downloads/);
    assert.ok(!existsSync(path.join(m.b.root, "current")));
    assert.ok(!existsSync(path.join(m.b.root, "shared/data/rosgrader.sqlite")));
  });
});

describe("the old copy stays until a verified new machine serves the address", () => {
  test("a failed check on the new machine (Moodle refused, worked before): no verified signal, old copy untouched", async () => {
    const t = await transfer(m);
    m.ops.b = () => ({ ...OPS_OK(m.b), moodle: { connections: 1, decryptable: 1, serviceOk: true, live: "refused" } });
    const h = await host(m, t.code);
    assert.notEqual(h.code, 0);
    assert.match(h.out, /\[bad\] Moodle\s+refused here, worked on the old machine/);
    assert.match(h.out, /--server-host --verify/);
    assert.ok(!active(m.b, "rosgrader-tailscaled"), "the node did not start: nobody reaches the unverified copy");
    assert.ok(!names().includes("verified.json"));
    assert.equal((await watchOnce(m)).code, 0);
    assert.ok(existsSync(path.join(m.a.root, "shared/data/rosgrader.sqlite")) && existsSync(path.join(m.a.root, "current")));
    // Fixed: --verify finishes the move.
    m.ops.b = () => OPS_OK(m.b);
    const v = await host(m, t.code, { args: ["--verify"], tty: `${TOKEN}\n${t.code}\n` });
    assert.equal(v.code, 0, v.out);
    assert.ok(names().includes("verified.json"));
  });

  test("a forged verified.json (wrong MAC) is ignored", async () => {
    const t = await transfer(m);
    assert.ok(t.code);
    const rel = m.gh.release();
    rel.assets.push({ id: 999, name: "verified.json", data: Buffer.from(JSON.stringify({ kind: "verified", id: state(m.a).id, host: "0123456789abcdef", at: "x", mac: "0".repeat(64) })) });
    const w = await watchOnce(m);
    assert.equal(w.code, 0, w.out);
    assert.equal(state(m.a).phase, "waiting");
    assert.ok(existsSync(path.join(m.a.root, "shared/data/rosgrader.sqlite")));
  });

  test("the watcher does not remove anything while the app runs here again", async () => {
    const t = await transfer(m);
    assert.equal((await host(m, t.code)).code, 0);
    // Someone started the old web again by hand: the guards keep everything.
    const st = path.join(m.a.base, "units.state");
    writeFileSync(st, `${readFileSync(st, "utf8")}rosgrader-web=active\n`);
    const w = await watchOnce(m);
    assert.equal(w.code, 0, w.out);
    assert.ok(existsSync(path.join(m.a.root, "shared/data/rosgrader.sqlite")), "kept");
    assert.match(state(m.a).note, /rosgrader-web is running here/);
  });
});

describe("cancel on the old machine (--server-resume)", () => {
  test("before any machine claimed it: the release is deleted and the app runs here again", async () => {
    await transfer(m);
    const r = await runCli(m.a, ["--server-resume"], { tty: `${TOKEN}\n` });
    assert.equal(r.code, 0, r.out);
    assert.equal(m.gh.releases.length, 0);
    for (const u of ["rosgrader-web", "rosgrader-tailscaled", "rosgrader-backup.timer"]) assert.ok(active(m.a, u), u);
    assert.equal(state(m.a), null);
    assert.match(m.a.log("systemctl.log"), /enable rosgrader\.target/);
  });

  test("after a machine claimed it, CANCEL must be typed", async () => {
    const t = await transfer(m);
    m.ops.b = () => ({ ...OPS_OK(m.b), mail: { configured: true, verify: "auth" } });
    await host(m, t.code); // claims, installs, fails verification
    const no = await runCli(m.a, ["--server-resume"], { tty: `${TOKEN}\nno\n` });
    assert.notEqual(no.code, 0);
    assert.ok(m.gh.releases.length === 1);
    const yes = await runCli(m.a, ["--server-resume"], { tty: `${TOKEN}\nCANCEL\n` });
    assert.equal(yes.code, 0, yes.out);
    assert.ok(active(m.a, "rosgrader-web"));
  });

  test("refused once the new machine has verified", async () => {
    const t = await transfer(m);
    assert.equal((await host(m, t.code)).code, 0);
    const r = await runCli(m.a, ["--server-resume"], { tty: `${TOKEN}\n` });
    assert.notEqual(r.code, 0);
    assert.match(r.out, /has verified the transfer/);
    assert.ok(!active(m.a, "rosgrader-web"));
  });
});

describe("an interrupted upload", () => {
  test("stops with the app still stopped; running the command again uploads everything anew", async () => {
    m.gh.failUploads = 3;
    const first = await transfer(m);
    assert.notEqual(first.res.code, 0);
    assert.match(first.res.out, /failed 3 times/);
    assert.equal(state(m.a).phase, "uploading");
    assert.ok(!active(m.a, "rosgrader-web"), "the app stays stopped: nothing may change after the freeze");
    const again = await transfer(m, { tty: `${TOKEN}\n` });
    assert.equal(again.res.code, 0, again.res.out);
    assert.match(again.res.out, CODE_RE);
    assert.equal(m.gh.releases.length, 1, "the half-uploaded release was replaced");
    assert.deepEqual(names(), ["part-000.rgx", "transfer.json"]);
    assert.equal(state(m.a).phase, "waiting");
  });
});

test("the node URL and GitHub endpoints are validated before anything runs", async () => {
  const bad = await runCli(m.a, ["--server-status"], { env: { RG_GH_API: "http://evil.example" } });
  assert.notEqual(bad.code, 0);
  assert.match(bad.out, /refusing GitHub endpoint/);
  assert.ok(NODE_URL.startsWith("https://"));
});
