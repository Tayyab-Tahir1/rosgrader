import { and, eq, inArray, sql } from "drizzle-orm";
import { activeUser, assertStudentAccess } from "@/lib/allocation/access";
import { assertRotationConfirmedToView } from "@/lib/allocation/drops";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, AccessDeniedError, DomainError } from "@/lib/auth/types";
import { peerVersionTag } from "@/lib/checker-client/peers";
import { type LineRange, type MatchedRegion, sameFile } from "@/lib/checker-client/regions";
import { parseReport, type SimilarityHit, similarityHits, similarityLevel, type SimilarityLevel } from "@/lib/checker-client/report";
import type { Db } from "@/lib/db/db";
import { allocations, analysisRuns, grades, students, submissions, users } from "@/lib/db/schema";
import { versionHashOf } from "@/lib/moodle/sync";
import { cachedSubmission, currentAnalysis } from "./analysis";
import { taskSettingsOf } from "./settings";
import { cleanEntryPath, listSubmission, readSubmissionEntry, type TreeEntry } from "./submission-view";

type Reader = Pick<Db, "select">;

export interface SimilaritySide {
  studentId: number;
  name: string;
  code: string | null;
  grader: string | null;
  graded: boolean;
}

export interface SimilarityPair {
  a: SimilaritySide;
  b: SimilaritySide;
  score: number;
  level: Exclude<SimilarityLevel, "none">;
  sharedFiles: string[];
}

export interface StudentMatches {
  studentId: number;
  hits: { studentId: number; score: number; sharedFiles: string[] }[];
}

/** Students connected by flagged matches. `id` is the lowest member id, stable while the group keeps that member. */
export interface CopyGroup {
  id: number;
  members: number[];
  maxScore: number;
  sharedFiles: string[];
}

export interface SimilarityGroup extends Omit<CopyGroup, "members"> {
  members: SimilaritySide[];
  level: Exclude<SimilarityLevel, "none">;
  /**
   * Where "Compare all" opens: the member whose own result lists the most others (lowest id on a tie), their strongest
   * matches first (at most three, the compare view's columns), and the most widely shared file.
   */
  anchor: { studentId: number; peers: number[]; file: string | null };
}

/**
 * Copy groups of a task: union-find over the student pairs whose match reaches `flag` (from either side's result).
 * Only groups of two or more are returned, strongest first. Pure — the review workspace and the admin page share it.
 */
export function copyGroups(results: StudentMatches[], flag: number): CopyGroup[] {
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    const p = parent.get(x) ?? x;
    if (p === x) return x;
    const root = find(p);
    parent.set(x, root);
    return root;
  };
  const pairs = new Map<string, { a: number; b: number; score: number; files: Set<string> }>();
  for (const result of results) {
    for (const hit of result.hits) {
      if (hit.studentId === result.studentId || hit.score < flag) continue;
      const [a, b] = result.studentId < hit.studentId ? [result.studentId, hit.studentId] : [hit.studentId, result.studentId];
      const pair = pairs.get(`${a}:${b}`) ?? { a, b, score: 0, files: new Set<string>() };
      pair.score = Math.max(pair.score, hit.score);
      for (const file of hit.sharedFiles) pair.files.add(file);
      pairs.set(`${a}:${b}`, pair);
      parent.set(find(a), find(b));
    }
  }
  const groups = new Map<number, { members: Set<number>; maxScore: number; files: Set<string> }>();
  for (const pair of pairs.values()) {
    const root = find(pair.a);
    const group = groups.get(root) ?? { members: new Set<number>(), maxScore: 0, files: new Set<string>() };
    group.members.add(pair.a).add(pair.b);
    group.maxScore = Math.max(group.maxScore, pair.score);
    pair.files.forEach((f) => group.files.add(f));
    groups.set(root, group);
  }
  return [...groups.values()]
    .map((g) => {
      const members = [...g.members].sort((x, y) => x - y);
      return { id: members[0], members, maxScore: g.maxScore, sharedFiles: [...g.files].sort() };
    })
    .sort((x, y) => y.maxScore - x.maxScore || x.id - y.id);
}

function anchorOf(group: CopyGroup, results: StudentMatches[], flag: number): SimilarityGroup["anchor"] {
  const own = (id: number) =>
    (results.find((r) => r.studentId === id)?.hits ?? [])
      .filter((h) => h.score >= flag && h.studentId !== id && group.members.includes(h.studentId))
      .sort((a, b) => b.score - a.score || a.studentId - b.studentId);
  const best = group.members.map((id) => ({ id, hits: own(id) })).sort((a, b) => b.hits.length - a.hits.length || a.id - b.id)[0];
  return { studentId: best.id, peers: best.hits.slice(0, MAX_COMPARE_PEERS).map((h) => h.studentId), file: best.hits[0]?.sharedFiles[0] ?? group.sharedFiles[0] ?? null };
}

/** `student-<id>` tags of the current version of every submission of the task, as `peerVersionTag` writes them. */
function currentPeerTags(db: Reader, taskId: number): Map<number, string> {
  const rows = db.select().from(submissions).where(eq(submissions.taskId, taskId)).all();
  return new Map(rows.map((s) => [s.studentId, peerVersionTag(s.versionHash ?? versionHashOf(s.files ?? [], s.timemodified))]));
}

/**
 * Hits whose peer has not resubmitted since the analysis. A hit with no recorded peer version (a run from before
 * versions were kept) counts as current. A resubmitted peer's regions and score describe code that is gone.
 */
function freshHits(hits: SimilarityHit[], tags: Map<number, string>): SimilarityHit[] {
  return hits.filter((h) => h.peerVersion === null || tags.get(h.studentId) === h.peerVersion);
}

/** Students of a report whose submission changed after it ran (they need a re-analysis before they can be compared). */
export function stalePeerIds(db: Reader, taskId: number, hits: SimilarityHit[]): Set<number> {
  const fresh = new Set(freshHits(hits, currentPeerTags(db, taskId)).map((h) => h.studentId));
  return new Set(hits.filter((h) => !fresh.has(h.studentId)).map((h) => h.studentId));
}

/** Every submission of the task with the checker result of its current version (nothing for the ones not analysed). */
function taskMatches(db: Reader, taskId: number) {
  const subs = db.select().from(submissions).where(eq(submissions.taskId, taskId)).all();
  // only the newest done run of each submission's current version leaves the database (and is parsed)
  const runs = db
    .select({ run: analysisRuns })
    .from(analysisRuns)
    .innerJoin(submissions, and(eq(analysisRuns.submissionId, submissions.id), eq(analysisRuns.versionHash, submissions.versionHash)))
    .where(
      and(
        eq(submissions.taskId, taskId),
        eq(analysisRuns.status, "done"),
        sql`${analysisRuns.id} = (select max(r2.id) from analysis_runs r2 where r2.submission_id = ${analysisRuns.submissionId} and r2.version_hash = ${analysisRuns.versionHash} and r2.status = 'done')`,
      ),
    )
    .all()
    .map((r) => r.run);
  const runBy = new Map(runs.map((r) => [r.submissionId, r]));
  const tags = currentPeerTags(db, taskId);
  const results: StudentMatches[] = [];
  let analysed = 0;
  for (const sub of subs) {
    const run = runBy.get(sub.id);
    const report = run ? parseReport(run.report) : null;
    if (!report) continue;
    analysed += 1;
    results.push({ studentId: sub.studentId, hits: freshHits(similarityHits(report), tags) });
  }
  return { results, analysed };
}

/**
 * Pairs of students of a task whose latest analysis (current submission version) reports a similarity at or above
 * the task's flag threshold. A pair seen from both sides is listed once with the higher score. Admin only.
 */
export function similarityPairs(
  db: Reader,
  actor: Actor,
  taskId: number,
): { pairs: SimilarityPair[]; groups: SimilarityGroup[]; analysed: number; thresholds: { flag: number; strong: number } } {
  assertAdmin(db, actor);
  const thresholds = taskSettingsOf(db, taskId).similarity;
  const { results, analysed } = taskMatches(db, taskId);
  const people = new Map(db.select({ id: students.id, name: students.fullName, code: students.code }).from(students).all().map((s) => [s.id, s]));
  const names = new Map(db.select({ id: users.id, name: users.fullName }).from(users).all().map((u) => [u.id, u.name]));
  const allocBy = new Map(db.select().from(allocations).where(eq(allocations.taskId, taskId)).all().map((a) => [a.studentId, a.graderId]));
  const gradeBy = new Map(
    db
      .select()
      .from(grades)
      .where(and(eq(grades.taskId, taskId), eq(grades.isCurrent, true)))
      .all()
      .map((g) => [g.studentId, g.graderId]),
  );
  const side = (studentId: number): SimilaritySide => {
    const graderId = gradeBy.get(studentId) ?? allocBy.get(studentId) ?? null;
    return {
      studentId,
      name: people.get(studentId)?.name ?? `Student #${studentId}`,
      code: people.get(studentId)?.code ?? null,
      grader: graderId === null ? null : (names.get(graderId) ?? null),
      graded: gradeBy.has(studentId),
    };
  };
  const best = new Map<string, SimilarityPair>();
  for (const result of results) {
    for (const hit of result.hits) {
      const level = similarityLevel(hit.score, thresholds);
      if (level === "none" || hit.studentId === result.studentId) continue;
      const [x, y] = result.studentId < hit.studentId ? [result.studentId, hit.studentId] : [hit.studentId, result.studentId];
      const key = `${x}:${y}`;
      const prev = best.get(key);
      if (!prev || hit.score > prev.score) {
        best.set(key, { a: side(x), b: side(y), score: hit.score, level, sharedFiles: [...new Set([...(prev?.sharedFiles ?? []), ...hit.sharedFiles])] });
      }
    }
  }
  const groups = copyGroups(results, thresholds.flag).map((g) => ({
    ...g,
    members: g.members.map(side),
    level: similarityLevel(g.maxScore, thresholds) as Exclude<SimilarityLevel, "none">,
    anchor: anchorOf(g, results, thresholds.flag),
  }));
  return { pairs: [...best.values()].sort((p, q) => q.score - p.score), groups, analysed, thresholds };
}

/** The "Copy group of N" chip of one student in a list. */
export interface CopyBadge {
  /** Students in the whole copy group, the student included. */
  size: number;
  /** The members the viewer may see by name (admins: all; graders: the students that matched this one). */
  members: { name: string; code: string | null }[];
  /** Group members that are not listed (graders only). */
  hidden: number;
  strong: boolean;
}

/**
 * Chips for the queue and the review list: every student in a copy group of the task, keyed by student id. The group
 * is the union-find group (see `copyGroups`); names follow the access rule — a grader learns the names of the students
 * that matched their own student, never of the rest of a chain.
 */
export function copyBadges(db: Reader, actor: Actor, taskId: number): Map<number, CopyBadge> {
  const user = activeUser(db, actor);
  const thresholds = taskSettingsOf(db, taskId).similarity;
  const { results } = taskMatches(db, taskId);
  const groups = copyGroups(results, thresholds.flag);
  const direct = new Map<number, Set<number>>();
  for (const result of results) {
    for (const hit of result.hits) {
      if (hit.studentId === result.studentId || hit.score < thresholds.flag) continue;
      // only what the student's own result lists: that is all the compare view would open for them
      direct.set(result.studentId, (direct.get(result.studentId) ?? new Set()).add(hit.studentId));
    }
  }
  const memberIds = groups.flatMap((g) => g.members);
  const people = new Map(
    (memberIds.length ? db.select({ id: students.id, name: students.fullName, code: students.code }).from(students).where(inArray(students.id, memberIds)).all() : []).map((p) => [p.id, p]),
  );
  const badges = new Map<number, CopyBadge>();
  for (const group of groups) {
    for (const id of group.members) {
      const visible = group.members.filter((m) => m !== id && (user.role === "admin" || direct.get(id)?.has(m)));
      badges.set(id, {
        size: group.members.length,
        members: visible.map((m) => ({ name: people.get(m)?.name ?? `Student #${m}`, code: people.get(m)?.code ?? null })),
        hidden: group.members.length - 1 - visible.length,
        strong: group.maxScore >= thresholds.strong,
      });
    }
  }
  return badges;
}

/**
 * A shared file of a flagged peer, for the review's side-by-side view. Only reachable when the viewer may open
 * `studentId` and that student's current analysis lists the peer at or above the flag threshold with this file
 * among the shared ones — graders never browse other students' submissions freely.
 */
export async function peerSharedFile(
  db: Reader,
  dataDir: string,
  actor: Actor,
  taskId: number,
  studentId: number,
  peerStudentId: number,
  fileName: string,
): Promise<{ entryPath: string; text: string; peer: { name: string; code: string | null } }> {
  assertRotationConfirmedToView(db, assertStudentAccess(db, actor, taskId, studentId), taskId, studentId);
  const current = currentAnalysis(db, taskId, studentId);
  if (current.state !== "done") throw new DomainError("not_analysed", "Open the student first");
  const flag = taskSettingsOf(db, taskId).similarity.flag;
  const hit = similarityHits(current.report).find((h) => h.studentId === peerStudentId && h.score >= flag);
  if (!hit || !hitCovers(hit, fileName)) throw new AccessDeniedError("That file is not part of a flagged similarity");
  if (stalePeerIds(db, taskId, [hit]).size > 0) throw new DomainError("peer_stale", "Peer resubmitted — re-analyse to compare");
  const peerFiles = await cachedSubmission(db, dataDir, taskId, peerStudentId);
  if (!peerFiles) throw new DomainError("peer_not_cached", "The other submission is no longer cached");
  const tree = await listSubmission(peerFiles);
  // the peer files the hit names for this file (most matched tokens first); a report without regions names it by plain name
  const named = [...tokensByPeerFile(hit.regions.filter((r) => sameFile(r.file, fileName))).entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([f]) => f);
  const entry = (hit.regions.length > 0 ? named : [fileName]).map((f) => findText(tree, f)).find(Boolean);
  if (!entry) throw new DomainError("entry_not_found", "The shared file was not found in the other submission");
  const { bytes } = await readSubmissionEntry(peerFiles, entry.path);
  const person = db.select({ name: students.fullName, code: students.code }).from(students).where(eq(students.id, peerStudentId)).get();
  return { entryPath: entry.path, text: new TextDecoder().decode(bytes), peer: { name: person?.name ?? `Student #${peerStudentId}`, code: person?.code ?? null } };
}

const inFlight = new Map<number, Promise<unknown>>();

/** A queued comparison whose request was cancelled (the client left) before its turn came. */
export class JobAbortedError extends Error {
  constructor() {
    super("The request was cancelled");
  }
}

/** A comparison that did not finish within its time limit. */
export class JobTimeoutError extends Error {
  constructor() {
    super("The comparison took too long — try again");
  }
}

/** One comparison may take this long; after it the user's queue moves on. */
export const COMPARE_JOB_TIMEOUT_MS = 30_000;

function withTimeout<T>(job: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = new AbortController();
    const timer = setTimeout(() => {
      stop.abort(new JobTimeoutError());
      reject(new JobTimeoutError());
    }, ms);
    job(stop.signal).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Runs `job` after the user's previous job has finished (success or not): reading several archives in memory is
 * expensive, so one user never has more than one comparison being built at a time. A job whose request was aborted
 * while it waited is skipped (`JobAbortedError`), and a job that runs past `timeoutMs` is given up on
 * (`JobTimeoutError`) so a hung one cannot hold up the user's later requests; the signal handed to the job is aborted
 * then, so a job that checks it between its reads stops early.
 */
export function serialPerUser<T>(userId: number, job: (signal: AbortSignal) => Promise<T>, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
  const { signal, timeoutMs = COMPARE_JOB_TIMEOUT_MS } = opts;
  const run = (inFlight.get(userId) ?? Promise.resolve()).catch(() => undefined).then(() => {
    if (signal?.aborted) throw new JobAbortedError();
    return withTimeout(job, timeoutMs);
  });
  const tail = run.catch(() => undefined);
  inFlight.set(userId, tail);
  void tail.then(() => inFlight.get(userId) === tail && inFlight.delete(userId));
  return run;
}

/** The compare view has this student plus at most this many peers (2–4 columns). */
export const MAX_COMPARE_PEERS = 3;

export interface PeerCopy {
  studentId: number;
  name: string;
  code: string | null;
  score: number;
  level: Exclude<SimilarityLevel, "none">;
  entryPath: string;
  text: string;
  /** Matched ranges of this pair: `lines` in this student's file, `peerLines` in the peer's. */
  regions: { lines: LineRange; peerLines: LineRange; tokens: number }[];
  /** The peer's files that match this file (entry paths): the ones the viewer may switch between. */
  options: string[];
}

export interface PeerCopies {
  mine: { path: string; text: string };
  peers: PeerCopy[];
  /** This student's files that match at least one of the chosen peers (the compare view's file switcher). */
  files: string[];
  /** Chosen peers left out because their match does not cover this file (or their listed file is gone). */
  skipped: number[];
}

export interface PeerCopiesOptions {
  /** A line of this student's file: each peer opens the file whose matched region covers it. */
  line?: number;
  /** Peer id → the peer file to open, one of the offered `options`. */
  peerFiles?: Record<number, string>;
  /** Aborted when the comparison is given up on: the archive reads stop. */
  signal?: AbortSignal;
}

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/**
 * Does the hit name `file` (a path of this student's, or a bare name)? By its regions when it has any; only a report
 * without regions (before checker 0.2.0) names files by the plain `shared_files` base name.
 */
function hitCovers(hit: SimilarityHit, file: string): boolean {
  return hit.regions.length > 0 ? hit.regions.some((r) => sameFile(r.file, file)) : hit.sharedFiles.includes(baseName(file));
}

/** The entry of `tree` at `wanted` (exact path first, then a path-suffix match); text files only. */
function findText(tree: TreeEntry[], wanted: string): TreeEntry | undefined {
  const texts = tree.filter((e) => e.kind === "text");
  return texts.find((e) => e.path === wanted) ?? texts.find((e) => sameFile(e.path, wanted));
}

/** Total matched tokens per peer file (checker path) among `regions`. */
function tokensByPeerFile(regions: MatchedRegion[]): Map<string, number> {
  const tokens = new Map<string, number>();
  for (const r of regions) tokens.set(r.peerFile, (tokens.get(r.peerFile) ?? 0) + r.tokens);
  return tokens;
}

/**
 * Several flagged peers' copies of one file next to this student's, for the compare view. Same rules as
 * `peerSharedFile`, for each peer: the viewer may open `studentId`, the student's current analysis lists the peer at
 * or above the flag threshold (and the peer has not resubmitted since), and the file is one of that match's shared
 * files or matched regions. A peer file is served only if the hit names it — as a shared file, or as the `peer_file`
 * of a region — never because it merely has the same base name. `file` is never used as a path: it selects among the
 * archives' own entries.
 */
export async function peerCopies(
  db: Reader,
  dataDir: string,
  actor: Actor,
  taskId: number,
  studentId: number,
  peerIds: number[],
  file: string,
  options: PeerCopiesOptions = {},
): Promise<PeerCopies> {
  assertRotationConfirmedToView(db, assertStudentAccess(db, actor, taskId, studentId), taskId, studentId);
  const ids = [...new Set(peerIds)];
  if (ids.length === 0) throw new DomainError("no_peers", "Choose at least one student to compare");
  if (ids.length > MAX_COMPARE_PEERS) throw new DomainError("too_many_peers", `Compare at most ${MAX_COMPARE_PEERS} students at a time`);
  const current = currentAnalysis(db, taskId, studentId);
  if (current.state !== "done") throw new DomainError("not_analysed", "Open the student first");
  const wanted = cleanEntryPath(file);
  const refused = new AccessDeniedError("That file is not part of a flagged similarity");
  if (wanted === null) throw refused;
  const thresholds = taskSettingsOf(db, taskId).similarity;
  const all = similarityHits(current.report).filter((h) => h.score >= thresholds.flag);
  const chosen = ids.map((id) => {
    const hit = all.find((h) => h.studentId === id);
    if (!hit) throw new AccessDeniedError("That student is not among this student's similar submissions");
    return hit;
  });
  const stale = stalePeerIds(db, taskId, chosen);
  if (stale.size > 0) throw new DomainError("peer_stale", "Peer resubmitted — re-analyse to compare");
  // a peer that matches only other files is left out (and reported), not a reason to refuse the others
  const covers = (h: SimilarityHit) => hitCovers(h, wanted);
  const matching = chosen.filter(covers);
  if (matching.length === 0) throw refused;

  options.signal?.throwIfAborted();
  const myFiles = await cachedSubmission(db, dataDir, taskId, studentId);
  if (!myFiles) throw new DomainError("submission_not_cached", "This submission is not cached yet — open the student first");
  const myTree = await listSubmission(myFiles);
  // the entry some region names (exactly), else the first entry called `wanted`
  const regionFiles = matching.flatMap((h) => h.regions.map((r) => r.file)).filter((f) => sameFile(f, wanted));
  const mineEntry =
    myTree.find((e) => e.kind === "text" && regionFiles.includes(e.path)) ?? findText(myTree, wanted);
  if (!mineEntry) throw new DomainError("entry_not_found", "The file was not found in this submission");
  const mine = { path: mineEntry.path, text: new TextDecoder().decode((await readSubmissionEntry(myFiles, mineEntry.path)).bytes) };

  const peers: PeerCopy[] = [];
  const left: number[] = chosen.filter((h) => !covers(h)).map((h) => h.studentId);
  for (const hit of matching) {
    options.signal?.throwIfAborted();
    const pairRegions = hit.regions.filter((r) => r.file === mine.path || sameFile(r.file, mine.path));
    const peerFiles = await cachedSubmission(db, dataDir, taskId, hit.studentId);
    if (!peerFiles) throw new DomainError("peer_not_cached", "The other submission is no longer cached");
    const peerTree = await listSubmission(peerFiles);
    // the peer files this hit names for this file: its regions' peer files; only a report without regions (before 0.2.0)
    // falls back to the peer's file of the same plain name
    const named = [...tokensByPeerFile(pairRegions).entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([f]) => f);
    const candidates = named.length > 0 || hit.regions.length > 0 ? named : hit.sharedFiles.includes(baseName(mine.path)) ? [baseName(mine.path)] : [];
    const entries = candidates.map((c) => ({ checkerPath: c, entry: findText(peerTree, c) })).filter((x): x is { checkerPath: string; entry: TreeEntry } => Boolean(x.entry));
    let pick = entries[0];
    const asked = options.peerFiles?.[hit.studentId];
    if (asked !== undefined) {
      const wantedPeer = cleanEntryPath(asked);
      pick = entries.find((x) => x.entry.path === wantedPeer) as (typeof entries)[number];
      if (!pick) throw refused;
    } else if (options.line !== undefined) {
      const line = options.line;
      const covering = pairRegions.filter((r) => line >= r.lines[0] && line <= r.lines[1]);
      const byLine = [...tokensByPeerFile(covering).entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
      pick = entries.find((x) => x.checkerPath === byLine) ?? pick;
    }
    if (!pick) {
      left.push(hit.studentId);
      continue;
    }
    const { bytes } = await readSubmissionEntry(peerFiles, pick.entry.path);
    const person = db.select({ name: students.fullName, code: students.code }).from(students).where(eq(students.id, hit.studentId)).get();
    peers.push({
      studentId: hit.studentId,
      name: person?.name ?? `Student #${hit.studentId}`,
      code: person?.code ?? null,
      score: hit.score,
      level: similarityLevel(hit.score, thresholds) as Exclude<SimilarityLevel, "none">,
      entryPath: pick.entry.path,
      text: new TextDecoder().decode(bytes),
      regions: pairRegions.filter((r) => r.peerFile === pick.checkerPath).map((r) => ({ lines: r.lines, peerLines: r.peerLines, tokens: r.tokens })),
      options: [...new Set(entries.map((x) => x.entry.path))].sort(),
    });
  }
  const files = myTree
    .filter((e) => e.kind === "text" && chosen.some((h) => hitCovers(h, e.path)))
    .map((e) => e.path)
    .sort();
  return { mine, peers, files, skipped: left };
}
