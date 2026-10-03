import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { type Actor, AccessDeniedError, DomainError } from "@/lib/auth/types";
import { type Db, dataDir as defaultDataDir } from "@/lib/db/db";
import { allocations, courses, students, submissions, tasks, users } from "@/lib/db/schema";
import { adoptLegacyNames, markNamesCurrent } from "@/lib/files/legacy-names";
import { isInside, submissionDir, uniqueSafeNames } from "@/lib/files/paths";
import { DEFAULT_MAX_FILE_BYTES, type MoodleClient } from "./client";
import { MoodleTransportError } from "./errors";
import { versionHashOf } from "./sync";

export interface FetchedFile {
  name: string;
  path: string;
  /** Size on disk after the download (verified against the size Moodle declared). */
  size: number;
}

export interface FetchedSubmission {
  /** Directory the checker should analyse. */
  dir: string;
  versionHash: string;
  files: FetchedFile[];
}

export interface FetchFilesDeps {
  db: Db;
  moodle: MoodleClient;
  dataDir?: string;
  maxFileBytes?: number;
}

/** Admin, or the grader the student is allocated to for this task. The actor is re-read from the DB. */
function assertMayRead(db: Db, actor: Actor, taskId: number, studentId: number): void {
  const user = db.select().from(users).where(eq(users.id, actor.id)).get();
  if (!user || !user.active) throw new AccessDeniedError();
  if (user.role === "admin") return;
  const allocated = db
    .select({ id: allocations.id })
    .from(allocations)
    .where(and(eq(allocations.taskId, taskId), eq(allocations.studentId, studentId), eq(allocations.graderId, user.id)))
    .get();
  if (!allocated) throw new AccessDeniedError("This student is not allocated to you");
}

/**
 * Download a submission's files into `${DATA_DIR}/submissions/<taskId>/<studentMoodleId>/<version>/`
 * — called only when a grader opens the student. Files already present with the declared size are reused.
 *
 * Authorisation: an active admin, or the grader allocated to that student (S4 wires the UI around this).
 * Archived courses are read-only: a complete cache is served, but nothing new is downloaded.
 */
export async function fetchSubmissionFiles(
  deps: FetchFilesDeps,
  actor: Actor,
  submissionId: number,
  token: string,
): Promise<FetchedSubmission> {
  const row = deps.db
    .select({ sub: submissions, moodleUserId: students.moodleUserId, courseStatus: courses.status, courseName: courses.name })
    .from(submissions)
    .innerJoin(students, eq(students.id, submissions.studentId))
    .innerJoin(tasks, eq(tasks.id, submissions.taskId))
    .leftJoin(courses, eq(courses.id, tasks.courseId))
    .where(eq(submissions.id, submissionId))
    .get();
  if (!row) throw new DomainError("submission_not_found", "Submission not found");
  assertMayRead(deps.db, actor, row.sub.taskId, row.sub.studentId);
  if (row.moodleUserId === null) throw new DomainError("student_without_moodle_id", "Student has no Moodle id");

  const files = row.sub.files ?? [];
  const versionHash = row.sub.versionHash ?? versionHashOf(files, row.sub.timemodified);
  const root = deps.dataDir ?? defaultDataDir();
  const dir = submissionDir(root, row.sub.taskId, row.moodleUserId, versionHash);
  await adoptLegacyNames(dir, files);
  const names = uniqueSafeNames(files.map((f) => f.name));
  const dest = (i: number) => path.join(dir, names[i]);

  const cached = await Promise.all(files.map(async (f, i) => (await stat(dest(i)).catch(() => null))?.size === f.size));
  const complete = cached.every(Boolean);
  if (!complete && row.courseStatus === "archived") {
    throw new DomainError("course_archived", `Course "${row.courseName}" is archived and read-only; files were not cached`);
  }

  await mkdir(dir, { recursive: true });
  await markNamesCurrent(dir, files);
  const out: FetchedFile[] = [];
  for (const [i, file] of files.entries()) {
    const target = dest(i);
    if (!isInside(dir, target)) throw new DomainError("unsafe_path", "Refusing to write outside the cache");
    if (!cached[i]) {
      if (!file.url) throw new DomainError("file_without_url", `File ${file.name} has no download URL`);
      await deps.moodle.downloadFile(file.url, token, target, deps.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES);
      const onDisk = (await stat(target).catch(() => null))?.size;
      if (onDisk !== file.size) {
        await rm(target, { force: true });
        throw new MoodleTransportError(
          `Downloaded size of ${file.name} (${onDisk ?? "missing"}) does not match the ${file.size} bytes Moodle declared`,
        );
      }
    }
    out.push({ name: names[i], path: target, size: (await stat(target)).size });
  }
  return { dir, versionHash, files: out };
}
