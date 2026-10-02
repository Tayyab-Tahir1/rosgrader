DROP INDEX `score_overrides_active_unique`;--> statement-breakpoint
ALTER TABLE `score_overrides` ADD `is_tombstone` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `score_overrides_active_unique` ON `score_overrides` (`task_id`,`student_id`,`is_test`) WHERE "score_overrides"."cleared_at" is null;--> statement-breakpoint
ALTER TABLE `grade_adjustments` ADD `tombstone_of` integer;--> statement-breakpoint
ALTER TABLE `grades` ADD `superseded_grade_id` integer REFERENCES grades(id);