ALTER TABLE `courses` ADD `reviewer_chosen_at` integer;--> statement-breakpoint
ALTER TABLE `grades` ADD `approved_feedback_hash` text;--> statement-breakpoint
-- Courses that already had a chosen reviewer: they count as chosen when they became admin (so they stay valid).
UPDATE `courses` SET `reviewer_chosen_at` = (SELECT coalesce(u.`admin_since`, u.`created_at`) FROM `users` u WHERE u.`id` = `courses`.`reviewer_user_id`) WHERE `reviewer_user_id` IS NOT NULL;
--> statement-breakpoint
-- N1 for test grades saved before 0014: the real grade of the same student and task they superseded is the latest one
-- created before them (lowest id on ties, so a re-score's history copy never wins over the grade it copied).
UPDATE `grades` SET `superseded_grade_id` = (SELECT r.`id` FROM `grades` r WHERE r.`task_id` = `grades`.`task_id` AND r.`student_id` = `grades`.`student_id` AND r.`is_test` = 0 AND r.`created_at` < `grades`.`created_at` ORDER BY r.`created_at` DESC, r.`id` ASC LIMIT 1) WHERE `is_test` = 1 AND `superseded_grade_id` IS NULL;
--> statement-breakpoint
-- Grades published before the review gate existed were, in effect, approved: keep them publishable. The approved final
-- score and hashes are filled in by `settleLegacyApprovals` (lib/review/legacy.ts) when the database is opened.
UPDATE `grades` SET `review_status` = 'approved', `reviewed_at` = `published_at` WHERE `published_at` IS NOT NULL AND `review_status` = 'submitted';
