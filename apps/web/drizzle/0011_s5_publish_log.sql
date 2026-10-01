CREATE TABLE `publish_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`run_id` text NOT NULL,
	`task_id` integer NOT NULL,
	`student_id` integer NOT NULL,
	`grade_id` integer,
	`actor_id` integer NOT NULL,
	`status` text NOT NULL,
	`dry_run` integer DEFAULT false NOT NULL,
	`score` real NOT NULL,
	`feedback` text DEFAULT '' NOT NULL,
	`feedback_hash` text NOT NULL,
	`error` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`student_id`) REFERENCES `students`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`grade_id`) REFERENCES `grades`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `publish_log_task_student_idx` ON `publish_log` (`task_id`,`student_id`);--> statement-breakpoint
CREATE INDEX `publish_log_run_idx` ON `publish_log` (`run_id`);