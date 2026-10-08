import { DomainError } from "@/lib/auth/types";
import { isE2eSeamEnabled } from "@/lib/env/e2e-seam";

/**
 * S41: reading a GitHub repository without git — the API's recursive tree (one request) to see what changed, then each
 * text file: from raw.githubusercontent.com for a public repository, or (S42) through the API with a read-only access
 * token for a private one. Only github.com repositories are accepted, so the server can't be pointed at anything else,
 * and the token only ever goes to GitHub.
 */
export interface RepoRef {
  owner: string;
  repo: string;
  /** null: the repository's default branch. */
  branch: string | null;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface ReadDeps {
  fetch?: FetchLike;
  env?: Record<string, string | undefined>;
  /** S42: a GitHub access token for a private repository. */
  token?: string | null;
}

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const BRANCH = /^[A-Za-z0-9_./-]{1,200}$/;

/** `https://github.com/<owner>/<repo>[.git][/tree/<branch>]` → its parts; anything else is refused. */
export function parseGithubUrl(input: string): RepoRef {
  const refuse = () => new DomainError("bad_reference_url", "Use a GitHub repository link like https://github.com/<owner>/<repository>.");
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw refuse();
  }
  if (url.protocol !== "https:" || (url.hostname !== "github.com" && url.hostname !== "www.github.com") || url.port || url.username || url.password) throw refuse();
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 2) throw refuse();
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/, "");
  if (!NAME.test(owner) || !NAME.test(repo) || repo === "." || repo === "..") throw refuse();
  let branch: string | null = null;
  if (parts.length > 2) {
    if (parts[2] !== "tree" || parts.length < 4) throw refuse();
    try {
      branch = decodeURIComponent(parts.slice(3).join("/"));
    } catch {
      throw refuse();
    }
    if (!BRANCH.test(branch) || branch.includes("..")) throw refuse();
  }
  return { owner, repo, branch };
}

/** File kinds the AI can read; configs like `.rviz` are long and say little about a solution. */
const TEXT_FILE = /\.(py|xml|urdf|xacro|launch|yaml|yml|cfg|ini|txt|md|sdf|mjcf|json|cpp|cc|c|h|hpp|sh|toml)$|(^|\/)(CMakeLists\.txt|setup\.py|setup\.cfg|package\.xml)$/i;
export const REFERENCE_LIMITS = { maxFiles: 400, maxFileBytes: 200_000, maxTotalBytes: 5_000_000, timeoutMs: 20_000, deadlineMs: 120_000, parallel: 6 } as const;

export interface RepoSnapshot {
  /** The git tree's id: the same value means the same files. */
  treeSha: string;
  branch: string;
  files: { path: string; size: number; sha: string }[];
  /** Readable files left out because they are too big or past the file-count cap. */
  skipped: number;
}

/** e2e only: a loopback fake GitHub (lib/env/e2e-seam) — any other value, or a production build, reads the real one. */
function loopback(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" && !url.username && !url.password && ["127.0.0.1", "localhost"].includes(url.hostname) ? raw.replace(/\/+$/, "") : null;
  } catch {
    return null;
  }
}

function bases(env: Record<string, string | undefined>) {
  const seam = isE2eSeamEnabled(env);
  return {
    api: (seam && loopback(env.ROSGRADER_GITHUB_API_OVERRIDE)) || "https://api.github.com",
    raw: (seam && loopback(env.ROSGRADER_GITHUB_RAW_OVERRIDE)) || "https://raw.githubusercontent.com",
  };
}

/** GitHub's request headers; the token (S42) goes in only when there is one. */
function headers(accept: string, token: string | null | undefined): Record<string, string> {
  return { accept, "user-agent": "ROSGrader", "x-github-api-version": "2022-11-28", ...(token ? { authorization: `Bearer ${token}` } : {}) };
}

/** A failed GitHub answer, in words an admin can act on. */
function failure(res: Response, token: boolean, what = ""): DomainError {
  const limited = res.status === 429 || res.headers.get("x-ratelimit-remaining") === "0";
  if (res.status === 401) return new DomainError("reference_token_refused", "GitHub refused the access token (wrong, expired or revoked) — save a new one.");
  if (res.status === 404)
    return new DomainError(
      "reference_not_found",
      token ? "GitHub doesn't know this repository or branch, or the access token can't read it." : "GitHub doesn't know this repository or branch. If it is private, save an access token for it.",
    );
  if (res.status === 403 && token && !limited) return new DomainError("reference_token_refused", "The access token isn't allowed to read this repository — it needs read-only access to its Contents.");
  if (res.status === 403 || limited) return new DomainError("reference_rate_limited", "GitHub is limiting requests right now — the next check tries again.");
  return new DomainError("reference_unavailable", `GitHub answered ${res.status}${what} — the next check tries again.`);
}

async function request(fetchImpl: FetchLike, url: string, accept: string, token: string | null | undefined, signal: AbortSignal): Promise<Response> {
  // with a token, never follow a redirect: the token stays with the address it was meant for
  return fetchImpl(url, { headers: headers(accept, token), signal, redirect: token ? "error" : "follow" });
}

async function getJson(fetchImpl: FetchLike, url: string, token: string | null | undefined): Promise<unknown> {
  const res = await request(fetchImpl, url, "application/vnd.github+json", token, AbortSignal.timeout(REFERENCE_LIMITS.timeoutMs));
  if (!res.ok) throw failure(res, Boolean(token));
  return res.json();
}

/** The repository's current tree: one request (two without a branch in the link). */
export async function readTree(ref: RepoRef, deps: ReadDeps = {}): Promise<RepoSnapshot> {
  const fetchImpl = deps.fetch ?? fetch;
  const { api } = bases(deps.env ?? process.env);
  const repoPath = `${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;
  let branch = ref.branch;
  if (!branch) {
    const info = (await getJson(fetchImpl, `${api}/repos/${repoPath}`, deps.token)) as { default_branch?: unknown };
    if (typeof info.default_branch !== "string" || !BRANCH.test(info.default_branch)) throw new DomainError("reference_unavailable", "GitHub didn't say which branch to read.");
    branch = info.default_branch;
  }
  const tree = (await getJson(fetchImpl, `${api}/repos/${repoPath}/git/trees/${encodeURIComponent(branch)}?recursive=1`, deps.token)) as { sha?: unknown; tree?: unknown; truncated?: unknown };
  if (typeof tree.sha !== "string" || !Array.isArray(tree.tree)) throw new DomainError("reference_unavailable", "GitHub's answer wasn't a file list.");
  // a partial list would silently drop task folders; a repository this big is not a solutions repository
  if (tree.truncated === true) throw new DomainError("reference_too_big", "The repository is too big for GitHub to list in one go — link a smaller repository or one branch of it.");
  const files: RepoSnapshot["files"] = [];
  let skipped = 0;
  for (const entry of tree.tree as { path?: unknown; type?: unknown; size?: unknown; sha?: unknown }[]) {
    if (entry.type !== "blob" || typeof entry.path !== "string" || typeof entry.sha !== "string" || !/^[0-9a-f]{40,64}$/.test(entry.sha) || !TEXT_FILE.test(entry.path) || entry.path.split("/").some((p) => p.startsWith("."))) continue;
    const size = typeof entry.size === "number" ? entry.size : 0;
    if (size > REFERENCE_LIMITS.maxFileBytes || files.length >= REFERENCE_LIMITS.maxFiles) skipped += 1;
    else files.push({ path: entry.path, size, sha: entry.sha });
  }
  return { treeSha: tree.sha, branch, files, skipped };
}

/**
 * Each listed file's text, within the total size cap, a few at a time and under one overall deadline. Returns the
 * files and how many more were left out by the caps.
 */
export async function readFiles(ref: RepoRef, snapshot: RepoSnapshot, deps: ReadDeps = {}): Promise<{ files: { path: string; text: string }[]; skipped: number }> {
  const fetchImpl = deps.fetch ?? fetch;
  const { api, raw } = bases(deps.env ?? process.env);
  const repoPath = `${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;
  // a private repository's files come through the API by their id (S42); a public one's from the raw host
  const fileUrl = deps.token
    ? (f: RepoSnapshot["files"][number]) => `${api}/repos/${repoPath}/git/blobs/${f.sha}`
    : (f: RepoSnapshot["files"][number]) => `${raw}/${repoPath}/${encodeURIComponent(snapshot.branch)}/${f.path.split("/").map(encodeURIComponent).join("/")}`;
  const deadline = AbortSignal.timeout(REFERENCE_LIMITS.deadlineMs);
  // the tree's sizes decide what fits, so the result doesn't depend on which download finishes first
  const wanted: RepoSnapshot["files"] = [];
  let planned = 0;
  for (const f of snapshot.files) {
    if (planned + f.size > REFERENCE_LIMITS.maxTotalBytes) break;
    planned += f.size;
    wanted.push(f);
  }
  const texts: (string | null)[] = new Array(wanted.length).fill(null);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < wanted.length) {
      const index = next++;
      const f = wanted[index];
      const res = await request(fetchImpl, fileUrl(f), "application/vnd.github.raw+json", deps.token, AbortSignal.any([deadline, AbortSignal.timeout(REFERENCE_LIMITS.timeoutMs)]));
      if (!res.ok) throw failure(res, Boolean(deps.token), ` for ${f.path}`);
      const length = Number(res.headers.get("content-length"));
      if (Number.isFinite(length) && length > REFERENCE_LIMITS.maxFileBytes) {
        await res.body?.cancel();
        continue;
      }
      texts[index] = (await res.text()).slice(0, REFERENCE_LIMITS.maxFileBytes);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(REFERENCE_LIMITS.parallel, wanted.length) }, () =>
      worker().catch((error: unknown) => {
        failed = true;
        throw error;
      }),
    ),
  );
  const files = wanted.flatMap((f, i) => {
    const text = texts[i];
    return text === null ? [] : [{ path: f.path, text }];
  });
  return { files, skipped: snapshot.skipped + (snapshot.files.length - files.length) };
}
