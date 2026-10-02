import { and, desc, eq, inArray } from "drizzle-orm";
import { activeUser, assertStudentAccess } from "@/lib/allocation/access";
import { assertRotationConfirmedToView } from "@/lib/allocation/drops";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, AccessDeniedError, DomainError } from "@/lib/auth/types";
import { type LineRange, sameFile } from "@/lib/checker-client/regions";
import { parseReport, similarityHits, similarityLevel, type SimilarityLevel } from "@/lib/checker-client/report";
import type { Db } from "@/lib/db/db";
import { allocations, analysisRuns, grades, students, submissions, users } from "@/lib/db/schema";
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

/** Every submission of the task with the checker result of its current version (nothing for the ones not analysed). */
function taskMatches(db: Reader, taskId: number) {
  const subs = db.select().from(submissions).where(eq(submissions.taskId, taskId)).all();
  const ids = subs.map((s) => s.id);
  const runs = ids.length
    ? db.select().from(analysisRuns).where(and(inArray(analysisRuns.submissionId, ids), eq(analysisRuns.status, "done"))).orderBy(desc(analysisRuns.id)).all()
    : [];
  const latest = new Map<string, (typeof runs)[number]>(); // runs are newest first: the first per version wins
  for (const run of runs) if (!latest.has(`${run.submissionId}:${run.versionHash}`)) latest.set(`${run.submissionId}:${run.versionHash}`, run);
  const reports = new Map<number, NonNullable<ReturnType<typeof parseReport>>>();
  const results: StudentMatches[] = [];
  for (const sub of subs) {
    const run = latest.get(`${sub.id}:${sub.versionHash}`);
    const report = run ? parseReport(run.report) : null;
    if (!report) continue;
    reports.set(sub.id, report);
    results.push({ studentId: sub.studentId, hits: similarityHits(report) });
  }
  return { subs, results, analysed: reports.size, reports };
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
  const { subs, results, analysed, reports } = taskMatches(db, taskId);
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
  for (const sub of subs) {
    const report = reports.get(sub.id);
    if (!report) continue;
    for (const hit of similarityHits(report)) {
      const level = similarityLevel(hit.score, thresholds);
      if (level === "none" || hit.studentId === sub.studentId) continue;
      const [x, y] = sub.studentId < hit.studentId ? [sub.studentId, hit.studentId] : [hit.studentId, sub.studentId];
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
  if (!hit || !hit.sharedFiles.includes(fileName)) throw new AccessDeniedError("That file is not part of a flagged similarity");
  const peerFiles = await cachedSubmission(db, dataDir, taskId, peerStudentId);
  if (!peerFiles) throw new DomainError("peer_not_cached", "The other submission is no longer cached");
  const tree = await listSubmission(peerFiles);
  const entry = tree.find((e) => e.kind === "text" && (e.path === fileName || e.path.endsWith(`/${fileName}`)));
  if (!entry) throw new DomainError("entry_not_found", "The shared file was not found in the other submission");
  const { bytes } = await readSubmissionEntry(peerFiles, entry.path);
  const person = db.select({ name: students.fullName, code: students.code }).from(students).where(eq(students.id, peerStudentId)).get();
  return { entryPath: entry.path, text: new TextDecoder().decode(bytes), peer: { name: person?.name ?? `Student #${peerStudentId}`, code: person?.code ?? null } };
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
}

export interface PeerCopies {
  mine: { path: string; text: string };
  peers: PeerCopy[];
  /** This student's files that match at least one of the chosen peers (the compare view's file switcher). */
  files: string[];
  /** Chosen peers left out because their match does not cover this file. */
  skipped: number[];
}

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** The entry of `tree` at `wanted` (exact path first, then a path-suffix match); text files only. */
function findText(tree: TreeEntry[], wanted: string): TreeEntry | undefined {
  const texts = tree.filter((e) => e.kind === "text");
  return texts.find((e) => e.path === wanted) ?? texts.find((e) => sameFile(e.path, wanted));
}

/**
 * Several flagged peers' copies of one file next to this student's, for the compare view. Same rules as
 * `peerSharedFile`, for each peer: the viewer may open `studentId`, the student's current analysis lists the peer at
 * or above the flag threshold, and the file is one of that match's shared files or matched regions. Nothing else of a
 * peer's submission is reachable and `file` is never used as a path — it only selects among the archive's own entries.
 */
export async function peerCopies(
  db: Reader,
  dataDir: string,
  actor: Actor,
  taskId: number,
  studentId: number,
  peerIds: number[],
  file: string,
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
  const hits = similarityHits(current.report).filter((h) => h.score >= thresholds.flag);
  const chosen = ids.map((id) => {
    const hit = hits.find((h) => h.studentId === id);
    if (!hit) throw new AccessDeniedError("That student is not among this student's similar submissions");
    return hit;
  });
  // a peer that matches only other files is left out (and reported), not a reason to refuse the others
  const covers = (h: (typeof chosen)[number]) => h.sharedFiles.includes(baseName(wanted)) || h.regions.some((r) => sameFile(r.file, wanted));
  const matching = chosen.filter(covers);
  if (matching.length === 0) throw refused;

  const myFiles = await cachedSubmission(db, dataDir, taskId, studentId);
  if (!myFiles) throw new DomainError("submission_not_cached", "This submission is not cached yet — open the student first");
  const myTree = await listSubmission(myFiles);
  const mineEntry = findText(myTree, wanted);
  if (!mineEntry) throw new DomainError("entry_not_found", "The file was not found in this submission");
  const mine = { path: mineEntry.path, text: new TextDecoder().decode((await readSubmissionEntry(myFiles, mineEntry.path)).bytes) };

  const peers: PeerCopy[] = [];
  for (const hit of matching) {
    const pairRegions = hit.regions.filter((r) => sameFile(r.file, mine.path));
    const tokensBy = new Map<string, number>();
    for (const r of pairRegions) tokensBy.set(r.peerFile, (tokensBy.get(r.peerFile) ?? 0) + r.tokens);
    const peerFile = [...tokensBy.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0]?.[0] ?? baseName(wanted);
    const peerFiles = await cachedSubmission(db, dataDir, taskId, hit.studentId);
    if (!peerFiles) throw new DomainError("peer_not_cached", "The other submission is no longer cached");
    const entry = findText(await listSubmission(peerFiles), peerFile);
    if (!entry) throw new DomainError("entry_not_found", "The shared file was not found in the other submission");
    const { bytes } = await readSubmissionEntry(peerFiles, entry.path);
    const person = db.select({ name: students.fullName, code: students.code }).from(students).where(eq(students.id, hit.studentId)).get();
    peers.push({
      studentId: hit.studentId,
      name: person?.name ?? `Student #${hit.studentId}`,
      code: person?.code ?? null,
      score: hit.score,
      level: similarityLevel(hit.score, thresholds) as Exclude<SimilarityLevel, "none">,
      entryPath: entry.path,
      text: new TextDecoder().decode(bytes),
      regions: pairRegions.filter((r) => r.peerFile === peerFile).map((r) => ({ lines: r.lines, peerLines: r.peerLines, tokens: r.tokens })),
    });
  }
  const files = myTree
    .filter((e) => e.kind === "text" && chosen.some((h) => h.sharedFiles.includes(baseName(e.path)) || h.regions.some((r) => sameFile(r.file, e.path))))
    .map((e) => e.path)
    .sort();
  return { mine, peers, files, skipped: chosen.filter((h) => !covers(h)).map((h) => h.studentId) };
}
