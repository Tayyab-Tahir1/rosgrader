CREATE TABLE `grader_link_suggestions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`email` text NOT NULL,
	`rows` integer NOT NULL,
	`created_at` integer NOT NULL,
	`resolved_at` integer,
	`resolution` text,
	`resolved_by` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`resolved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `grader_link_suggestions_user_idx` ON `grader_link_suggestions` (`user_id`);--> statement-breakpoint
ALTER TABLE `users` ADD `email_vouched` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- every account before 0025 was matched by its email (v0.14): keep that; new accounts are set at sign-up
UPDATE `users` SET `email_vouched` = 1;