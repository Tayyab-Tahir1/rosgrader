CREATE TABLE `grader_email_links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`email` text NOT NULL,
	`user_id` integer,
	`pending_grader_id` integer,
	`created_by` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`pending_grader_id`) REFERENCES `pending_graders`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `grader_email_links_email_unique` ON `grader_email_links` (`email`);--> statement-breakpoint
CREATE INDEX `grader_email_links_user_idx` ON `grader_email_links` (`user_id`);--> statement-breakpoint
CREATE INDEX `grader_email_links_pending_idx` ON `grader_email_links` (`pending_grader_id`);