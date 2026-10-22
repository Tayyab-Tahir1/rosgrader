// Test harness for deploy/bin/rosgrader: a throwaway ROOT with fake systemctl/build/dbtool, a local git "origin" with
// tagged releases and a loopback health server whose answer depends on the active release. No network, no real units.
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "rosgrader");

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function script(file, body) {
  writeFileSync(file, `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`);
  chmodSync(file, 0o755);
}

const journal = (n) => JSON.stringify({ entries: Array.from({ length: n }, (_, i) => ({ idx: i, tag: `000${i}_m` })) }, null, 2);

/** Create the sandbox. `spaces` puts ROOT under a directory with a space in its name. */
export async function makeSandbox({ spaces = true } = {}) {
  const base = mkdtempSync(path.join(tmpdir(), "rg-cli-"));
  const root = path.join(base, spaces ? "ros grader" : "rosgrader");
  const src = path.join(base, "origin-repo");
  const bin = path.join(base, "bin");
  const unitDir = path.join(base, "units");
  const binDir = path.join(base, "local-bin");
  for (const d of [root, src, bin, unitDir, binDir]) mkdirSync(d, { recursive: true });

  git(src, "init", "-q", "-b", "main");
  git(src, "config", "user.email", "t@example.test");
  git(src, "config", "user.name", "Test");

  // --- fake tools -----------------------------------------------------------------------------------------------
  script(path.join(bin, "systemctl"), `echo "$*" >> "${base}/systemctl.log"
# Tests drop a bash snippet here to simulate what a service does (e.g. save a grade) or to make a call fail.
if [ -f "${base}/systemctl-hook.sh" ]; then source "${base}/systemctl-hook.sh"; fi
if [ -e "${base}/FAIL_RESTART_ONCE" ] && [[ "$*" == *"restart rosgrader.target"* ]]; then rm "${base}/FAIL_RESTART_ONCE"; echo "bus error" >&2; exit 1; fi
case "$*" in *is-active*) echo active;; esac`);
  script(path.join(bin, "journalctl"), `echo "$*" >> "${base}/journalctl.log"`);
  script(path.join(bin, "build"), `# $1 = release dir
if [ -e "$1/BUILD_FAILS" ]; then echo "build failed on purpose" >&2; exit 1; fi
touch "$1/BUILT"`);
  // db "file" is a text file: level=N. migrate sets N to the release journal's entry count.
  script(path.join(bin, "dbtool"), `op="$2"; shift 2
level() { sed -n 's/^level=//p' "$1" 2>/dev/null || echo 0; }
case "$op" in
  level) if [ -f "$1" ]; then level "$1"; else echo 0; fi ;;
  backup) if [ -e "${base}/FAIL_BACKUP" ]; then echo "disk full" >&2; exit 1; fi; cp "$1" "$2" ;;
  inventory) [ -f "$1" ] || { echo "database not found" >&2; exit 1; }; printf 'grades\t%s\n' "$(grep -c . "$1")" ;;
  migrate) n=$(grep -c '"tag"' "$WEBDIR/drizzle/meta/_journal.json")
    # A test can make migrate land on the wrong level (a broken release).
    if [ -f "${base}/MIGRATE_TO" ]; then n=$(cat "${base}/MIGRATE_TO"); fi
    if [ "$(level "$1" || echo 0)" -lt "$n" ]; then
      if [ -f "$1" ]; then sed -i.bak "s/^level=.*/level=$n/" "$1" && rm -f "$1.bak"; else echo "level=$n" > "$1"; fi
    fi
    echo "$n" ;;
  *) echo "unknown op $op" >&2; exit 2 ;;
esac`);
  // dbtool receives <webDir> first; expose it to the fake through WEBDIR.
  const dbtool = path.join(bin, "dbtool-wrapper");
  script(dbtool, `export WEBDIR="$1/apps/web"; exec "${bin}/dbtool" "$1" "\${@:2}"`);

  // --- health server: healthy iff the active release carries a HEALTHY marker ------------------------------------
  const server = createServer((req, res) => {
    let healthy = false;
    try {
      healthy = existsSync(path.join(path.resolve(root, readlinkSync(path.join(root, "current"))), "HEALTHY"));
    } catch {
      healthy = false;
    }
    res.writeHead(healthy ? 200 : 503, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: healthy, status: healthy ? "ok" : "down" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const healthUrl = `http://127.0.0.1:${server.address().port}`;

  const env = {
    ...process.env,
    ROSGRADER_ROOT: root,
    RG_REPO: src,
    RG_SYSTEMCTL: path.join(bin, "systemctl"),
    RG_JOURNALCTL: path.join(bin, "journalctl"),
    RG_BUILD: path.join(bin, "build"),
    RG_DBTOOL: dbtool,
    RG_WEB_HEALTH: `${healthUrl}/healthz`,
    RG_RELAY_HEALTH: `${healthUrl}/healthz`,
    RG_CHECKER_HEALTH: `${healthUrl}/health`,
    RG_HEALTH_TIMEOUT: "3",
    RG_HEALTH_INTERVAL: "0.2",
    RG_UNIT_DIR: unitDir,
    RG_BIN_DIR: binDir,
    HOME: base,
  };

  const sb = {
    base,
    root,
    src,
    unitDir,
    binDir,
    env,
    close: () => server.close(),
    /** Commit and tag a release in the origin repo. */
    tag(version, { migrations = 3, healthy = true, buildFails = false, changelog = "", unit = `unit ${version}`, rootAware = true } = {}) {
      mkdirSync(path.join(src, "apps/web/drizzle/meta"), { recursive: true });
      mkdirSync(path.join(src, "deploy/systemd"), { recursive: true });
      mkdirSync(path.join(src, "deploy/bin"), { recursive: true });
      writeFileSync(path.join(src, "apps/web/drizzle/meta/_journal.json"), journal(migrations));
      writeFileSync(path.join(src, "deploy/systemd/rosgrader-web.service"), `${unit}\n`);
      writeFileSync(path.join(src, "deploy/bin/rosgrader"), `#!/bin/sh\n${rootAware ? "# rosgrader-feature: install-root-file\n" : ""}echo cli ${version}\n`);
      const flag = (name, on) => {
        const f = path.join(src, name);
        if (on) writeFileSync(f, "");
        else if (existsSync(f)) execFileSync("rm", [f]);
      };
      flag("HEALTHY", healthy);
      flag("BUILD_FAILS", buildFails);
      const previous = existsSync(path.join(src, "CHANGELOG.md")) ? readFileSync(path.join(src, "CHANGELOG.md"), "utf8") : "# Changelog\n";
      writeFileSync(path.join(src, "CHANGELOG.md"), previous.replace("# Changelog\n", `# Changelog\n\n## ${version} — 2026-10-02\n\n${changelog || "- change"}\n`));
      git(src, "add", "-A");
      git(src, "commit", "-q", "-m", `chore(release): ${version}`);
      git(src, "tag", "-a", version, "-m", version);
    },
    /** Pretend ${version} is already deployed: a real clone in releases/, `current` pointing at it, a db at `level`. */
    deploy(version, { level } = {}) {
      mkdirSync(path.join(root, "releases"), { recursive: true });
      mkdirSync(path.join(root, "shared/data"), { recursive: true });
      mkdirSync(path.join(root, "shared/backups"), { recursive: true });
      execFileSync("git", ["clone", "-q", "--branch", version, src, path.join(root, "releases", version)]);
      execFileSync("ln", ["-sfn", `releases/${version}`, path.join(root, "current")]);
      const n = level ?? (readFileSync(path.join(root, "releases", version, "apps/web/drizzle/meta/_journal.json"), "utf8").match(/"tag"/g) ?? []).length;
      writeFileSync(path.join(root, "shared/data/rosgrader.sqlite"), `level=${n}\n`);
    },
    /** Append a line to the fake DB, as if the app saved a grade. */
    write: (line) => writeFileSync(path.join(root, "shared/data/rosgrader.sqlite"), `${readFileSync(path.join(root, "shared/data/rosgrader.sqlite"), "utf8").trim()}\n${line}\n`),
    /** Install a bash snippet run by the fake systemctl on every call ($* is the call). */
    hook: (body) => writeFileSync(path.join(base, "systemctl-hook.sh"), `${body}\n`),
    backupsDir: () => path.join(root, "shared/backups"),
    db: () => readFileSync(path.join(root, "shared/data/rosgrader.sqlite"), "utf8").trim(),
    current: () => path.basename(readlinkSync(path.join(root, "current"))),
    previous: () => (existsSync(path.join(root, "previous")) ? path.basename(readlinkSync(path.join(root, "previous"))) : ""),
    log: (name) => (existsSync(path.join(base, name)) ? readFileSync(path.join(base, name), "utf8") : ""),
    /** Run the CLI. `input` is fed to stdin (for y/N prompts). */
    run(args, { input = "", env: extra = {} } = {}) {
      return new Promise((resolve) => {
        const child = execFile(CLI, args, { env: { ...env, ...extra }, encoding: "utf8", timeout: 60_000 }, (error, stdout, stderr) =>
          resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout, stderr, out: stdout + stderr }),
        );
        child.stdin.end(input);
      });
    },
  };
  return sb;
}
