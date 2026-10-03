import { and, desc, eq, isNull } from "drizzle-orm";
import { sha256 } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { appSettings, grades, publishLog } from "@/lib/db/schema";
import { loadScores, scoreKey } from "@/lib/grades/repo";
import { buildFeedback } from "@/lib/publish/feedback";
import { commentHash, feedbackHashOf } from "./state";

/** Settings row recording that the one-time settle below has run. */
export const LEGACY_SETTLED_KEY = "review.legacy_settled";

/**
 * Migration 0016 marks every grade with `published_at` as `approved` (it went out, so it was in effect approved) but SQL
 * cannot say *what* was approved. This settles them once, when the database is first opened after the upgrade, from the
 * evidence — the last successful publish — and never from the current score:
 * - no sent (`status = 'sent'`, not a dry run) `publish_log` row for the task and student → the grade goes back to `submitted`;
 * - otherwise `approvedFinal` is the score that was sent, and the approved-text hash is set only when the grade is current,
 *   its current final score equals that score and its text (with or without the adjustment reasons) is exactly what was
 *   sent. Anything else — an adjustment added after the publish, a comment edited since, a published grade that is not
 *   current right now (it may come back with Go live) — leaves the hash empty, so the grade reads "changed after
 *   approval" and goes to the reviewer instead of being silently approved.
 * It runs exactly once (completion is recorded in `app_settings`), covers non-current rows too, and so never depends on
 * when the app happens to restart. Returns how many grades kept an approval.
 */
export function settleLegacyApprovals(db: Db): number {
  // already settled (every open after the first): a plain read, so opening the database takes no write lock
  if (db.select().from(appSettings).where(eq(appSettings.key, LEGACY_SETTLED_KEY)).get()) return 0;
  return db.transaction(
    (tx) => {
      if (tx.select().from(appSettings).where(eq(appSettings.key, LEGACY_SETTLED_KEY)).get()) return 0;
      const migrated = tx
        .select()
        .from(grades)
        .where(and(eq(grades.reviewStatus, "approved"), isNull(grades.approvedFinal)))
        .all();
      const scores = migrated.length > 0 ? loadScores(tx, [...new Set(migrated.map((g) => g.taskId))]) : new Map();
      let kept = 0;
      for (const g of migrated) {
        const sent = tx
          .select()
          .from(publishLog)
          .where(and(eq(publishLog.taskId, g.taskId), eq(publishLog.studentId, g.studentId), eq(publishLog.status, "sent"), eq(publishLog.dryRun, false)))
          .orderBy(desc(publishLog.id))
          .get();
        if (!sent) {
          tx.update(grades).set({ reviewStatus: "submitted", reviewedAt: null }).where(eq(grades.id, g.id)).run();
          continue;
        }
        const score = g.isCurrent ? scores.get(scoreKey(g.taskId, g.studentId)) : undefined;
        const unchanged =
          score !== undefined &&
          score.final !== null &&
          Math.abs(score.final - sent.score) < 1e-9 &&
          [true, false].some((withAdjustments) => sha256(buildFeedback({ comment: g.commentStudent, adjustments: score.adjustments, override: score.override }, withAdjustments)) === sent.feedbackHash);
        tx.update(grades)
          .set({ approvedFinal: sent.score, approvedCommentHash: commentHash(g.commentStudent), approvedFeedbackHash: unchanged && score ? feedbackHashOf(g.commentStudent, score) : null })
          .where(eq(grades.id, g.id))
          .run();
        kept += 1;
      }
      tx.insert(appSettings).values({ key: LEGACY_SETTLED_KEY, value: "1", updatedAt: new Date() }).run();
      return kept;
    },
    { behavior: "immediate" },
  );
}
