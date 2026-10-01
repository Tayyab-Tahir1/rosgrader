ALTER TABLE `grade_adjustments` ADD `is_test` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `score_overrides` ADD `is_test` integer DEFAULT false NOT NULL;