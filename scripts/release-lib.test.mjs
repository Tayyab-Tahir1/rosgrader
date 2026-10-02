import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bumpVersion,
  groupCommits,
  parseSubject,
  prependSection,
  renderSection,
} from "./release-lib.mjs";

test("bumpVersion bumps patch, minor and major and resets lower parts", () => {
  assert.equal(bumpVersion("0.9.3", "patch"), "0.9.4");
  assert.equal(bumpVersion("0.9.3", "minor"), "0.10.0");
  assert.equal(bumpVersion("0.9.3", "major"), "1.0.0");
});

test("bumpVersion accepts an explicit greater version and rejects a lower or equal one", () => {
  assert.equal(bumpVersion("0.1.0", "0.9.0"), "0.9.0");
  assert.throws(() => bumpVersion("0.9.0", "0.9.0"), /greater/);
  assert.throws(() => bumpVersion("0.9.0", "0.8.5"), /greater/);
});

test("bumpVersion rejects unknown kinds and malformed versions", () => {
  assert.throws(() => bumpVersion("0.9.3", "huge"), /patch\|minor\|major/);
  assert.throws(() => bumpVersion("0.9", "patch"), /version/);
  assert.throws(() => bumpVersion("v0.9.3", "patch"), /version/);
});

test("parseSubject reads type, scope, breaking marker and description", () => {
  assert.deepEqual(parseSubject("feat(queue): add rotation chip"), {
    type: "feat",
    scope: "queue",
    breaking: false,
    description: "add rotation chip",
  });
  assert.deepEqual(parseSubject("fix!: drop legacy token"), {
    type: "fix",
    scope: "",
    breaking: true,
    description: "drop legacy token",
  });
  assert.equal(parseSubject("Merge pull request #8 from x/y"), null);
  assert.equal(parseSubject("just words"), null);
});

test("groupCommits groups feat/fix/perf/refactor and omits docs/test/chore", () => {
  const groups = groupCommits([
    "feat(queue): add rotation chip",
    "fix: stop double publish",
    "docs: update plan",
    "test: more coverage",
    "chore(release): v0.9.0",
    "perf: cache roster",
    "refactor(db): split schema",
    "feat: second feature",
    "Merge S9 (#8)",
  ]);
  assert.deepEqual(
    groups.map((g) => [g.title, g.items]),
    [
      ["Features", ["**queue:** add rotation chip", "second feature"]],
      ["Fixes", ["stop double publish"]],
      ["Performance", ["cache roster"]],
      ["Refactoring", ["**db:** split schema"]],
    ],
  );
});

test("groupCommits flags breaking changes in a leading group", () => {
  const groups = groupCommits(["feat!: new token format", "fix: small"]);
  assert.equal(groups[0].title, "Breaking changes");
  assert.deepEqual(groups[0].items, ["new token format"]);
});

test("renderSection writes a dated heading and only non-empty groups", () => {
  const md = renderSection("0.10.0", "2026-10-02", [{ title: "Fixes", items: ["a", "b"] }]);
  assert.equal(md, "## v0.10.0 — 2026-10-02\n\n### Fixes\n\n- a\n- b\n");
});

test("renderSection with nothing user-facing says so", () => {
  assert.match(renderSection("0.9.1", "2026-10-02", []), /No user-facing changes\./);
});

test("prependSection puts the newest release first, below the title", () => {
  const existing = "# Changelog\n\n## v0.9.0 — 2026-10-01\n\n### Fixes\n\n- old\n";
  const out = prependSection(existing, "## v0.9.1 — 2026-10-02\n\n### Fixes\n\n- new\n");
  assert.ok(out.startsWith("# Changelog\n\n## v0.9.1"));
  assert.ok(out.indexOf("v0.9.1") < out.indexOf("v0.9.0"));
});

test("prependSection creates the title when the file is empty", () => {
  const out = prependSection("", "## v0.9.0 — 2026-10-01\n\n- x\n");
  assert.ok(out.startsWith("# Changelog\n\n## v0.9.0"));
});
