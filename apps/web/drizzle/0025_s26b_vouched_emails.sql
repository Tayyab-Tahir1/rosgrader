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
-- vouched: a Microsoft account, or one whose used invite was bound (admin-typed) to its email; new accounts are set at sign-up
UPDATE `users` SET `email_vouched` = 1 WHERE `ms_oid` IS NOT NULL OR EXISTS (SELECT 1 FROM `invites` WHERE `invites`.`used_by` = `users`.`id` AND `invites`.`bound_email` IS NOT NULL AND lower(trim(`invites`.`bound_email`)) = lower(trim(`users`.`email`)));