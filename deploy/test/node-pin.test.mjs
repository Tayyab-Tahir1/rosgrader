// node/npm in `rosgrader --update` come from the system PATH, never from an nvm Node first on the caller's PATH (S23).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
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
    const builds = sb.log("build-node.log").length;
    const res = await sb.run(["--update", "v1.1.0"], { env });
    assert.notEqual(res.code, 0);
    assert.match(res.out, /Node 1\.2\.3/);
    assert.ok(res.out.includes(`Node ${systemNode()}`), res.out);
    assert.match(res.out, /RG_NODE_CHANGE=1/);
    assert.equal(sb.current(), "v1.0.0");
    assert.equal(sb.log("build-node.log").length, builds, "check_node runs before the build hook");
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
    assert.doesNotMatch(res.out, /No such file/);
    assert.equal(recorded("v1.1.0"), systemNode());
  });

  test("a .rg-node that is not a version is ignored, not refused (and never printed)", async () => {
    sb.tag("v1.0.0");
    assert.equal((await sb.run(["--update", "v1.0.0"], { env })).code, 0);
    writeFileSync(path.join(sb.root, "releases/v1.0.0/.rg-node"), "1.2.3\u001b[31m-evil\n");
    sb.tag("v1.1.0");
    const res = await sb.run(["--update", "v1.1.0"], { env });
    assert.equal(res.code, 0, res.out);
    assert.doesNotMatch(res.out, /evil|\u001b/);
  });
});

describe("--update checks the system build tools before building", () => {
  // RG_SYS_PATH stands in for /usr/local/bin:/usr/bin:/bin; /usr/bin:/bin stay for the hooks' bash and coreutils.
  const sysWith = (tools) => {
    const dir = path.join(sb.base, "sys");
    mkdirSync(dir, { recursive: true });
    for (const [name, target] of Object.entries(tools)) {
      if (target.startsWith("/")) symlinkSync(target, path.join(dir, name));
      else {
        writeFileSync(path.join(dir, name), `#!/bin/sh\n${target}\n`);
        chmodSync(path.join(dir, name), 0o755);
      }
    }
    return `${dir}:/usr/bin:/bin`;
  };
  const which = (tool) => execFileSync("sh", ["-c", `command -v ${tool}`], { env: { PATH: SYSTEM }, encoding: "utf8" }).trim();

  test("no npm next to the system Node: refused, nothing built", async () => {
    sb.tag("v1.0.0");
    const res = await sb.run(["--update", "v1.0.0"], { env: { ...env, RG_SYS_PATH: sysWith({ node: which("node") }) } });
    assert.notEqual(res.code, 0);
    assert.match(res.out, /no npm/);
    assert.equal(sb.log("build-node.log"), "");
  });

  test("a python3 without venv / ensurepip: refused with the package to install, nothing built", async () => {
    sb.tag("v1.0.0");
    const RG_SYS_PATH = sysWith({ node: which("node"), npm: which("npm"), python3: "exit 1" });
    const res = await sb.run(["--update", "v1.0.0"], { env: { ...env, RG_SYS_PATH } });
    assert.notEqual(res.code, 0);
    assert.match(res.out, /python3-venv/);
    assert.equal(sb.log("build-node.log"), "");
  });
});
