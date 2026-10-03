// node/npm in `rosgrader --update` come from the system PATH, never from an nvm Node first on the caller's PATH (S23).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { makeSandbox } from "./sandbox.mjs";

const SYSTEM = "/usr/local/bin:/usr/bin:/bin";
const systemNode = () => execFileSync("node", ["-p", "process.versions.node"], { env: { PATH: SYSTEM }, encoding: "utf8" }).trim();

let sb;
let nvm;
let env;
beforeEach(async () => {
  sb = await makeSandbox();
  // An nvm-style Node first on PATH that reports another major and leaves a trace whenever it runs.
  nvm = path.join(sb.base, ".nvm/versions/node/v1.2.3/bin");
  mkdirSync(nvm, { recursive: true });
  for (const tool of ["node", "npm"]) {
    writeFileSync(path.join(nvm, tool), `#!/bin/sh\necho "${tool} $*" >> "${sb.base}/nvm-ran.log"\necho 1.2.3\n`);
    chmodSync(path.join(nvm, tool), 0o755);
  }
  // The build and dbtool hooks report which node they would run.
  const spy = (name, real) => {
    const f = path.join(sb.base, `spy-${name}`);
    writeFileSync(f, `#!/bin/sh\necho "$(command -v node)" >> "${sb.base}/${name}-node.log"\nexec "${real}" "$@"\n`);
    chmodSync(f, 0o755);
    return f;
  };
  env = { PATH: `${nvm}:${process.env.PATH}`, RG_BUILD: spy("build", sb.env.RG_BUILD), RG_DBTOOL: spy("dbtool", sb.env.RG_DBTOOL) };
});
afterEach(() => sb.close());

const ranNvm = () => sb.log("nvm-ran.log");
const recorded = (v) => readFileSync(path.join(sb.root, "releases", v, ".rg-node"), "utf8").trim();

describe("--update with an nvm Node first on PATH", () => {
  test("build and dbtool run the system Node, and the release records its version", async () => {
    sb.tag("v1.0.0");
    const res = await sb.run(["--update", "v1.0.0"], { env });
    assert.equal(res.code, 0, res.out);
    assert.equal(ranNvm(), "");
    for (const name of ["build", "dbtool"]) {
      const seen = sb.log(`${name}-node.log`).trim().split("\n");
      assert.ok(seen.length > 0 && seen.every((p) => SYSTEM.split(":").includes(path.dirname(p))), `${name}: ${seen}`);
    }
    assert.equal(recorded("v1.0.0"), systemNode());
  });

  test("refuses before building when the running release was built with another Node major", async () => {
    sb.tag("v1.0.0");
    assert.equal((await sb.run(["--update", "v1.0.0"], { env })).code, 0);
    writeFileSync(path.join(sb.root, "releases/v1.0.0/.rg-node"), "1.2.3\n");
    sb.tag("v1.1.0");
    const calls = sb.log("systemctl.log").length;
    const res = await sb.run(["--update", "v1.1.0"], { env });
    assert.notEqual(res.code, 0);
    assert.match(res.out, /Node 1\.2\.3/);
    assert.ok(res.out.includes(`Node ${systemNode()}`), res.out);
    assert.match(res.out, /RG_NODE_CHANGE=1/);
    assert.equal(sb.current(), "v1.0.0");
    assert.ok(!existsSync(path.join(sb.root, "releases/v1.1.0/BUILT")), "nothing was built");
    assert.ok(!existsSync(path.join(sb.root, "releases/v1.1.0")), "the partial checkout is removed");
    assert.doesNotMatch(sb.log("systemctl.log").slice(calls), /stop|restart/, "the running release is not stopped");
    assert.equal(ranNvm(), "");
  });

  test("RG_NODE_CHANGE=1 accepts the new major on purpose and records it", async () => {
    sb.tag("v1.0.0");
    assert.equal((await sb.run(["--update", "v1.0.0"], { env })).code, 0);
    writeFileSync(path.join(sb.root, "releases/v1.0.0/.rg-node"), "1.2.3\n");
    sb.tag("v1.1.0");
    const res = await sb.run(["--update", "v1.1.0"], { env: { ...env, RG_NODE_CHANGE: "1" } });
    assert.equal(res.code, 0, res.out);
    assert.equal(sb.current(), "v1.1.0");
    assert.equal(recorded("v1.1.0"), systemNode());
  });

  test("a release deployed before versions were recorded does not block the update", async () => {
    sb.tag("v1.0.0");
    sb.deploy("v1.0.0");
    sb.tag("v1.1.0");
    const res = await sb.run(["--update", "v1.1.0"], { env });
    assert.equal(res.code, 0, res.out);
    assert.equal(recorded("v1.1.0"), systemNode());
  });
});
