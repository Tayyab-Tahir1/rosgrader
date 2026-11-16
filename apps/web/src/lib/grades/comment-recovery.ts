import { eq, inArray, isNull, or } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { appSettings, auditLog, grades, rubricVersions } from "@/lib/db/schema";
import { loadScores, scoreKey } from "@/lib/grades/repo";
import { commentHash, feedbackHashOf } from "@/lib/review/state";
import { own, rubricSchema, unitsOf } from "@/lib/rubrics/model";

/** Settings row recording that the one-time recovery below has run. */
export const COMMENTS_RECOVERED_KEY = "grades.comments_recovered";

/**
 * S53: grades made with a sheet whose comment field was never marked "comment to the student" (Task 6.x imported
 * "Comments: reasons for losing points or else") stored no comment, so Moodle got the score without it. `unitsOf` now
 * finds that field; this copies the comment the grader wrote (it is in the answers) into the grade, once, when the
 * database is first opened after the upgrade.
 *
 * An approval stays an approval: the reviewer saw the comment on the sheet, and only the copy for Moodle was missing.
 * So a current approved grade whose approved text was exactly "no comment" is re-hashed with the recovered comment.
 * A grade already in Moodle then shows as an update on the publish page (the comment is not there yet). Returns how
 * many grades got their comment back.
 */
export function recoverStudentComments(db: Db): number {
  if (db.select().from(appSettings).where(eq(appSettings.key, COMMENTS_RECOVERED_KEY)).get()) return 0;
  return db.transaction(
    (tx) => {
      if (tx.select().from(appSettings).where(eq(appSettings.key, COMMENTS_RECOVERED_KEY)).get()) return 0;
      const blank = tx
        .select()
        .from(grades)
        .where(or(isNull(grades.commentStudent), eq(grades.commentStudent, "")))
        .all()
        .filter((g) => g.rubricVersionId !== null);
      const versionIds = [...new Set(blank.map((g) => g.rubricVersionId as number))];
      const commentKey = new Map<number, string>();
      // versions that could not be read (left as they were, and named in the audit entry)
      const unreadable: number[] = [];
      if (versionIds.length > 0) {
        for (const v of tx.select().from(rubricVersions).where(inArray(rubricVersions.id, versionIds)).all()) {
          const parsed = rubricSchema.safeParse(v.content);
          if (!parsed.success) unreadable.push(v.id);
          const unit = parsed.success ? unitsOf(parsed.data).find((u) => u.role === "student_comment") : undefined;
          if (unit) commentKey.set(v.id, unit.key);
        }
      }
      const found = blank.flatMap((g) => {
        const key = commentKey.get(g.rubricVersionId as number);
        const text = key ? own(g.answers, key) : undefined;
        return typeof text === "string" && text.trim() !== "" ? [{ g, text }] : [];
      });
      const scores = found.length > 0 ? loadScores(tx, [...new Set(found.map((f) => f.g.taskId))]) : new Map();
      let reapproved = 0;
      for (const { g, text } of found) {
        const score = g.isCurrent ? scores.get(scoreKey(g.taskId, g.studentId)) : undefined;
        const keepApproval = score !== undefined && g.reviewStatus === "approved" && g.approvedFeedbackHash !== null && g.approvedFeedbackHash === feedbackHashOf(g.commentStudent, score);
        if (keepApproval) reapproved += 1;
        tx.update(grades)
          .set({
            commentStudent: text,
            ...(keepApproval ? { approvedCommentHash: commentHash(text), approvedFeedbackHash: feedbackHashOf(text, score) } : {}),
          })
          .where(eq(grades.id, g.id))
          .run();
      }
      const now = new Date();
      if (found.length > 0 || unreadable.length > 0) {
        tx.insert(auditLog)
          .values({ actorId: null, action: "grades.comments_recovered", target: null, meta: { grades: found.length, approvalsKept: reapproved, versions: [...commentKey.keys()], unreadableVersions: unreadable }, at: now })
          .run();
      }
      tx.insert(appSettings).values({ key: COMMENTS_RECOVERED_KEY, value: "1", updatedAt: now }).run();
      return found.length;
    },
    { behavior: "immediate" },
  );
}
