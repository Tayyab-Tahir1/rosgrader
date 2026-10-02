#!/usr/bin/env node
// Make a release from the repo root:  npm run release -- [--dry-run] patch|minor|major|X.Y.Z
// Bumps the versions, generates the CHANGELOG.md section from conventional commits since the last tag, commits
// `chore(release): vX.Y.Z` and creates the annotated tag. It prints the push command and never pushes.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { bumpVersion, groupCommits, prependSection, renderSection } from "./release-lib.mjs";

const ROOT = process.cwd();
const VERSION_FILES = ["package.json", "apps/web/package.json"];
const LOCK_FILE = "apps/web/package-lock.json";

function fail(message) {
  process.stderr.write(`release: ${message}\n`);
  process.exit(1);
}

function git(...args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function readJson(file) {
  return JSON.parse(readFileSync(path.join(ROOT, file), "utf8"));
}

function writeJson(file, value) {
  writeFileSync(path.join(ROOT, file), `${JSON.stringify(value, null, 2)}\n`);
}

function lastTag() {
  try {
    return git("describe", "--tags", "--abbrev=0", "--match", "v*");
  } catch {
    return "";
  }
}

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const kind = args.find((a) => !a.startsWith("--"));
if (!kind) fail("usage: npm run release -- [--dry-run] patch|minor|major|X.Y.Z");

/** A failed precondition stops a real release; a dry run only warns so it can be previewed anywhere. */
function require(ok, message) {
  if (ok) return;
  if (!dryRun) fail(message);
  process.stderr.write(`release: warning: ${message}\n`);
}

require(!git("status", "--porcelain"), "the working tree must be clean (commit or stash first)");
require(git("rev-parse", "--abbrev-ref", "HEAD") === "main", "releases are made from the main branch");

function remoteMain() {
  try {
    return git("rev-parse", "--verify", "-q", "origin/main");
  } catch {
    return "";
  }
}

const upstream = remoteMain();
require(!upstream || upstream === git("rev-parse", "HEAD"), "local main differs from origin/main (push or pull first, so only reviewed commits are tagged)");

const current = readJson("package.json").version;
let next;
try {
  next = bumpVersion(current, kind);
} catch (error) {
  fail(error.message);
}
const tag = `v${next}`;
if (git("tag", "--list", tag)) fail(`tag ${tag} already exists`);

const previous = lastTag();
const range = previous ? `${previous}..HEAD` : "HEAD";
const subjects = git("log", range, "--no-merges", "--format=%s").split("\n").filter(Boolean);
const date = process.env.RELEASE_DATE || new Date().toISOString().slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail("RELEASE_DATE must look like 2026-10-02");
const section = renderSection(next, date, groupCommits(subjects));

process.stdout.write(`${dryRun ? "[dry run] " : ""}v${current} → ${tag} (commits since ${previous || "the beginning"})\n\n${section}\n`);
if (dryRun) process.exit(0);

for (const file of VERSION_FILES) writeJson(file, { ...readJson(file), version: next });
if (existsSync(path.join(ROOT, LOCK_FILE))) {
  const lock = readJson(LOCK_FILE);
  const root = lock.packages?.[""];
  writeJson(LOCK_FILE, { ...lock, version: next, ...(root ? { packages: { ...lock.packages, "": { ...root, version: next } } } : {}) });
}
const changelogPath = path.join(ROOT, "CHANGELOG.md");
writeFileSync(changelogPath, prependSection(existsSync(changelogPath) ? readFileSync(changelogPath, "utf8") : "", section));

git("add", "CHANGELOG.md", ...VERSION_FILES, ...(existsSync(path.join(ROOT, LOCK_FILE)) ? [LOCK_FILE] : []));
git("commit", "-q", "-m", `chore(release): ${tag}`);
git("tag", "-a", tag, "-m", tag);
process.stdout.write(`Created commit and tag ${tag}. Nothing was pushed. When ready:\n\n  git push origin main ${tag}\n`);
