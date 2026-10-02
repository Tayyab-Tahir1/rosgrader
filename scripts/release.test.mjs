import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "release.mjs");

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function commit(cwd, message) {
  writeFileSync(path.join(cwd, "touch.txt"), `${message}\n${Math.random()}`);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", message);
}

/** A throwaway repo shaped like the real one: root + apps/web package.json, a lockfile, main branch, tag v0.9.0. */
function makeRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), "release-test-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.test");
  git(dir, "config", "user.name", "Test");
  mkdirSync(path.join(dir, "apps/web"), { recursive: true });
  writeFileSync(path.join(dir, "package.json"), `${JSON.stringify({ name: "rosgrader", version: "0.9.0" }, null, 2)}\n`);
  writeFileSync(path.join(dir, "apps/web/package.json"), `${JSON.stringify({ name: "rosgrader-web", version: "0.9.0" }, null, 2)}\n`);
  writeFileSync(
    path.join(dir, "apps/web/package-lock.json"),
    `${JSON.stringify({ name: "rosgrader-web", version: "0.9.0", lockfileVersion: 3, packages: { "": { name: "rosgrader-web", version: "0.9.0" } } }, null, 2)}\n`,
  );
  commit(dir, "chore: initial");
  git(dir, "tag", "-a", "v0.9.0", "-m", "v0.9.0");
  commit(dir, "feat(queue): add rotation chip");
  commit(dir, "fix: stop double publish");
  commit(dir, "docs: tweak plan");
  return dir;
}

function run(cwd, ...args) {
  return spawnSync("node", [SCRIPT, ...args], { cwd, encoding: "utf8", env: { ...process.env, RELEASE_DATE: "2026-10-02" } });
}

test("refuses without a release kind", () => {
  const res = run(makeRepo());
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /patch\|minor\|major/);
});

test("refuses a dirty working tree", () => {
  const dir = makeRepo();
  writeFileSync(path.join(dir, "dirty.txt"), "x");
  const res = run(dir, "minor");
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /clean/);
});

test("refuses to release from a branch other than main", () => {
  const dir = makeRepo();
  git(dir, "checkout", "-q", "-b", "feature");
  const res = run(dir, "minor");
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /main/);
});

test("--dry-run prints the changelog section and changes nothing", () => {
  const dir = makeRepo();
  const before = git(dir, "rev-parse", "HEAD");
  const res = run(dir, "--dry-run", "minor");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /v0\.9\.0 → v0\.10\.0/);
  assert.match(res.stdout, /### Features\n\n- \*\*queue:\*\* add rotation chip/);
  assert.match(res.stdout, /### Fixes\n\n- stop double publish/);
  assert.doesNotMatch(res.stdout, /tweak plan/);
  assert.equal(git(dir, "rev-parse", "HEAD"), before);
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.equal(git(dir, "tag", "--list", "v0.10.0"), "");
});

test("a real run bumps all versions, writes the changelog, commits and tags, and prints (not runs) the push", () => {
  const dir = makeRepo();
  const res = run(dir, "minor");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).version, "0.10.0");
  assert.equal(JSON.parse(readFileSync(path.join(dir, "apps/web/package.json"), "utf8")).version, "0.10.0");
  const lock = JSON.parse(readFileSync(path.join(dir, "apps/web/package-lock.json"), "utf8"));
  assert.equal(lock.version, "0.10.0");
  assert.equal(lock.packages[""].version, "0.10.0");
  const changelog = readFileSync(path.join(dir, "CHANGELOG.md"), "utf8");
  assert.match(changelog, /^# Changelog\n\n## v0\.10\.0 — 2026-10-02/);
  assert.equal(git(dir, "log", "-1", "--format=%s"), "chore(release): v0.10.0");
  assert.equal(git(dir, "cat-file", "-t", "v0.10.0"), "tag"); // annotated, not lightweight
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.match(res.stdout, /git push origin main v0\.10\.0/);
});

test("the first release has no previous tag and reads the whole history", () => {
  const dir = makeRepo();
  git(dir, "tag", "-d", "v0.9.0");
  const res = run(dir, "--dry-run", "patch");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /### Features/);
});

test("refuses when the new tag already exists", () => {
  const dir = makeRepo();
  git(dir, "tag", "-a", "v0.10.0", "-m", "x");
  const res = run(dir, "minor");
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /already exists/);
});

test("an explicit version is accepted for the first tagged release", () => {
  const dir = makeRepo();
  const res = run(dir, "--dry-run", "0.12.0");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /v0\.9\.0 → v0\.12\.0/);
});

test("an explicit version must be greater than the current one", () => {
  const res = run(makeRepo(), "0.8.0");
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /greater/);
});

test("--dry-run on a dirty non-main branch still previews, with warnings", () => {
  const dir = makeRepo();
  git(dir, "checkout", "-q", "-b", "feature");
  writeFileSync(path.join(dir, "dirty.txt"), "x");
  const res = run(dir, "--dry-run", "minor");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /warning: .*clean/);
  assert.match(res.stderr, /warning: .*main/);
  assert.match(res.stdout, /### Features/);
});

test("refuses to release a main that differs from origin/main (unpushed or unreviewed commits)", () => {
  const dir = makeRepo();
  const remote = mkdtempSync(path.join(tmpdir(), "release-remote-"));
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(dir, "remote", "add", "origin", remote);
  git(dir, "push", "-q", "origin", "main");
  commit(dir, "feat: local only");
  const res = run(dir, "minor");
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /origin\/main/);
  git(dir, "push", "-q", "origin", "main");
  assert.equal(run(dir, "minor").status, 0);
});

test("a malformed RELEASE_DATE is rejected", () => {
  const res = spawnSync("node", [SCRIPT, "--dry-run", "minor"], { cwd: makeRepo(), encoding: "utf8", env: { ...process.env, RELEASE_DATE: "x\n## injected" } });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /RELEASE_DATE/);
});
