CREATE TABLE `allocation_drops` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`student_id` integer NOT NULL,
	`grader_id` integer NOT NULL,
	`reason` text,
	`dropped_at` integer NOT NULL,
	`resolved_at` integer,
	`resolved_by` integer,
	`resolved_to` integer,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`student_id`) REFERENCES `students`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`grader_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`resolved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`resolved_to`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `allocation_drops_task_idx` ON `allocation_drops` (`task_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `allocation_drops_open_unique` ON `allocation_drops` (`task_id`,`student_id`) WHERE "allocation_drops"."resolved_at" is null;--> statement-breakpoint
CREATE TABLE `distribution_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`kind` text NOT NULL,
	`counts` text NOT NULL,
	`extra_grader_ids` text NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `distribution_runs_task_idx` ON `distribution_runs` (`task_id`);--> statement-breakpoint
CREATE TABLE `grade_adjustments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`student_id` integer NOT NULL,
	`kind` text NOT NULL,
	`points` real NOT NULL,
	`reason` text NOT NULL,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`removed_at` integer,
	`removed_by` integer,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`student_id`) REFERENCES `students`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`removed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `grade_adjustments_task_student_idx` ON `grade_adjustments` (`task_id`,`student_id`);--> statement-breakpoint
CREATE TABLE `grade_drafts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`student_id` integer NOT NULL,
	`grader_id` integer NOT NULL,
	`answers` text NOT NULL,
	`comment_student` text,
	`comment_teachers` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`student_id`) REFERENCES `students`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`grader_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `grade_drafts_unique` ON `grade_drafts` (`task_id`,`student_id`,`grader_id`);--> statement-breakpoint
CREATE TABLE `score_overrides` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`student_id` integer NOT NULL,
	`value` real NOT NULL,
	`reason` text NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer NOT NULL,
	`cleared_at` integer,
	`cleared_by` integer,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`student_id`) REFERENCES `students`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cleared_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `score_overrides_active_unique` ON `score_overrides` (`task_id`,`student_id`) WHERE "score_overrides"."cleared_at" is null;--> statement-breakpoint
CREATE TABLE `task_settings` (
	`task_id` integer PRIMARY KEY NOT NULL,
	`late_penalty` text,
	`allow_negative` integer DEFAULT false NOT NULL,
	`similarity_flag` real DEFAULT 0.5 NOT NULL,
	`similarity_strong` real DEFAULT 0.8 NOT NULL,
	`append_to_sheet` integer DEFAULT false NOT NULL,
	`updated_by` integer,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `allocations` ADD `opened_at` integer;--> statement-breakpoint
ALTER TABLE `grades` ADD `auto_answers` text;--> statement-breakpoint
ALTER TABLE `grades` ADD `analysis_run_id` integer REFERENCES analysis_runs(id);--> statement-breakpoint
ALTER TABLE `grades` ADD `sheet_status` text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE `grades` ADD `sheet_error` text;--> statement-breakpoint
ALTER TABLE `grades` ADD `sheet_attempts` integer DEFAULT 0 NOT NULL;