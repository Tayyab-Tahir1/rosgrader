CREATE TABLE `sheet_gradings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`student_id` integer NOT NULL,
	`grader_user_id` integer,
	`pending_grader_id` integer,
	`grader_label` text NOT NULL,
	`graded_at` integer NOT NULL,
	`grade` real,
	`answers` text NOT NULL,
	`comment_student` text,
	`comment_teachers` text,
	`source` text NOT NULL,
	`source_ref` text NOT NULL,
	`row_key` text NOT NULL,
	`imported_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`student_id`) REFERENCES `students`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`grader_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`pending_grader_id`) REFERENCES `pending_graders`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sheet_gradings_task_row_unique` ON `sheet_gradings` (`task_id`,`row_key`);--> statement-breakpoint
CREATE INDEX `sheet_gradings_student_idx` ON `sheet_gradings` (`student_id`);--> statement-breakpoint
CREATE INDEX `sheet_gradings_grader_idx` ON `sheet_gradings` (`grader_user_id`);--> statement-breakpoint
CREATE INDEX `sheet_gradings_pending_idx` ON `sheet_gradings` (`pending_grader_id`);--> statement-breakpoint
CREATE TABLE `sheet_syncs` (
	`task_id` integer PRIMARY KEY NOT NULL,
	`last_run_at` integer NOT NULL,
	`last_success_at` integer,
	`ok` integer NOT NULL,
	`error` text,
	`counts` text,
	`unmatched` text,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action
);
