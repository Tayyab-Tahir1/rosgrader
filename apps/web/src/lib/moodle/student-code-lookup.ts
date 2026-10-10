import { and, eq } from "drizzle-orm";
import { assertStudentAccess } from "@/lib/allocation/access";
import { audit } from "@/lib/audit";
import { AccessDeniedError, type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { students, submissions, tasks } from "@/lib/db/schema";
import type { MoodleAccess } from "./access/connections";
import { serviceAccess } from "./access/service";
import type { MoodleClient } from "./client";
import { assertTaskWritable } from "./course-guard";
import { MoodleAuthError } from "./errors";
import { applyStudentCode, codeFromIdnumber, namedPackageCode } from "./student-code";

export interface FoundStudentCode {
  code: string;
  /** Where it came from: already on the record, the Moodle profile's ID number, or an `ias0220_<code>` file name. */
  from: "record" | "moodle" | "files";
}

export interface StudentCodeLookupOptions {
  /** Moodle refused the service token: the caller marks the connection expired (as the files and analysis do). */
  onMoodleAuthFailure?: (access: MoodleAccess) => void;
  now?: Date;
}

/**
 * S44 "Get from Moodle", for a student with no code on record: the code in their Moodle profile's ID number, and the
 * one in the names of the files they submitted in the course (`ias0220_<code>.zip` only). Stored through the same
 * rules as the course sync (`applyStudentCode`: source priority, never a code another student holds) and audited
 * `student.code_found`. The grader holding the student, or an admin, may ask, while the course is writable. Returns
 * the student's code and where it came from, or says why there is none.
 */
export async function fetchStudentCode(db: Db, actor: Actor, taskId: number, studentId: number, moodle: () => MoodleClient, opts: StudentCodeLookupOptions = {}): Promise<FoundStudentCode> {
  const access = assertStudentAccess(db, actor, taskId, studentId);
  if (access.via === "history") throw new AccessDeniedError("This student is no longer allocated to you");
  const course = assertTaskWritable(db, taskId);
  const student = db.select().from(students).where(eq(students.id, studentId)).get();
  if (!student) throw new DomainError("student_not_found", "Student not found");
  if (student.code) return { code: student.code, from: "record" };

  // the files they handed in, as Moodle listed them at the last sync: one code among them is theirs
  const fileCodes = new Set(
    db
      .select({ files: submissions.files })
      .from(submissions)
      .innerJoin(tasks, eq(tasks.id, submissions.taskId))
      .where(and(eq(submissions.studentId, studentId), eq(tasks.courseId, course.id)))
      .all()
      .flatMap((s) => (s.files ?? []).map((f) => namedPackageCode(f.name)))
      .filter((c): c is string => c !== null),
  );
  const fromFiles = fileCodes.size === 1 ? [...fileCodes][0] : null;

  let fromProfile: string | null = null;
  let moodleNote = "";
  const service = serviceAccess(db, course.id);
  if (!service) moodleNote = " Moodle isn't connected right now, so only the submitted files were checked.";
  else {
    try {
      const users = await moodle().getEnrolledUsers(course.moodleCourseId, service.token);
      fromProfile = codeFromIdnumber(users.find((u) => u.id === student.moodleUserId)?.idnumber);
    } catch (error) {
      if (error instanceof MoodleAuthError) {
        opts.onMoodleAuthFailure?.(service);
        moodleNote = " The Moodle access has expired (an admin reconnects it), so only the submitted files were checked.";
      } else {
        console.error("fetchStudentCode", { taskId, studentId }, error instanceof Error ? error.name : "unknown");
        moodleNote = " Moodle didn't answer, so only the submitted files were checked — try again later.";
      }
    }
  }
  const now = opts.now ?? new Date();
  const found = db.transaction(
    (tx) => {
      const changed = applyStudentCode(tx, studentId, { moodle: fromProfile, package: fromFiles }, { actorId: actor.id, now });
      const after = tx.select({ code: students.code, source: students.codeSource, conflict: students.codeConflict }).from(students).where(eq(students.id, studentId)).get();
      if (changed && after?.code) audit(tx, { actorId: actor.id, action: "student.code_found", target: `student:${studentId}`, meta: { code: after.code, source: after.source, taskId } }, now);
      return after;
    },
    { behavior: "immediate" },
  );
  if (found?.code) return { code: found.code, from: found.source === "package" ? "files" : "moodle" };
  if (found?.conflict && (fromProfile || fromFiles)) {
    throw new DomainError("code_conflict", "The code Moodle gives for this student can't be used (it clashes with another record) — an admin can sort it out under Students. Type it in the Student field meanwhile.");
  }
  throw new DomainError("no_code_in_moodle", `Moodle has no code for this student (no six-digit ID number, no ias0220_<code> file).${moodleNote} Type it in the Student field.`);
}
