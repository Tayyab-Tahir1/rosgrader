// Pure helpers for scripts/release.mjs: version bumps and changelog generation from conventional commits.

const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SUBJECT_RE = /^([a-z]+)(?:\(([^)]+)\))?(!)?: (.+)$/;

/** Commit types that reach the changelog, in display order. docs / test / chore / ci are omitted. */
const GROUPS = [
  ["feat", "Features"],
  ["fix", "Fixes"],
  ["perf", "Performance"],
  ["refactor", "Refactoring"],
];

function compareVersions(a, b) {
  const [pa, pb] = [a, b].map((v) => v.split(".").map(Number));
  return pa.reduce((acc, n, i) => acc || n - pb[i], 0);
}

export function bumpVersion(version, kind) {
  const match = VERSION_RE.exec(version);
  if (!match) throw new Error(`Not a MAJOR.MINOR.PATCH version: "${version}"`);
  const [major, minor, patch] = match.slice(1).map(Number);
  if (VERSION_RE.test(kind)) {
    if (compareVersions(kind, version) <= 0) throw new Error(`Explicit version ${kind} must be greater than ${version}`);
    return kind;
  }
  if (kind === "major") return `${major + 1}.0.0`;
  if (kind === "minor") return `${major}.${minor + 1}.0`;
  if (kind === "patch") return `${major}.${minor}.${patch + 1}`;
  throw new Error(`Release kind must be patch|minor|major or X.Y.Z, got "${kind}"`);
}

export function parseSubject(subject) {
  const match = SUBJECT_RE.exec(subject.trim());
  if (!match) return null;
  return { type: match[1], scope: match[2] ?? "", breaking: match[3] === "!", description: match[4] };
}

function describe({ scope, description }) {
  return scope ? `**${scope}:** ${description}` : description;
}

export function groupCommits(subjects) {
  const parsed = subjects.map(parseSubject).filter(Boolean);
  const groups = [];
  const breaking = parsed.filter((c) => c.breaking && GROUPS.some(([type]) => type === c.type));
  if (breaking.length) groups.push({ title: "Breaking changes", items: breaking.map((c) => c.description) });
  for (const [type, title] of GROUPS) {
    const items = parsed.filter((c) => c.type === type && !c.breaking).map(describe);
    if (items.length) groups.push({ title, items });
  }
  return groups;
}

export function renderSection(version, date, groups) {
  const head = `## v${version} — ${date}\n\n`;
  if (!groups.length) return `${head}No user-facing changes.\n`;
  return head + groups.map((g) => `### ${g.title}\n\n${g.items.map((i) => `- ${i}`).join("\n")}\n`).join("\n");
}

const TITLE = "# Changelog\n\n";

export function prependSection(existing, section) {
  const body = existing.startsWith("# Changelog") ? existing.replace(/^# Changelog\s*/, "") : existing;
  return `${TITLE}${section}${body ? `\n${body.replace(/^\s+/, "")}` : ""}`;
}
