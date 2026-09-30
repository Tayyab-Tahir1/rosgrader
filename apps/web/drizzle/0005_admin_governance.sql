CREATE TABLE `admin_removal_proposals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`target_id` integer NOT NULL,
	`proposer_id` integer NOT NULL,
	`action` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`closed_at` integer,
	FOREIGN KEY (`target_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`proposer_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `admin_removal_proposals_open_target_unique` ON `admin_removal_proposals` (`target_id`) WHERE "admin_removal_proposals"."status" = 'open';--> statement-breakpoint
CREATE INDEX `admin_removal_proposals_status_idx` ON `admin_removal_proposals` (`status`);--> statement-breakpoint
CREATE TABLE `admin_removal_votes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`proposal_id` integer NOT NULL,
	`voter_id` integer NOT NULL,
	`vote` text NOT NULL,
	`at` integer NOT NULL,
	FOREIGN KEY (`proposal_id`) REFERENCES `admin_removal_proposals`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`voter_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `admin_removal_votes_voter_unique` ON `admin_removal_votes` (`proposal_id`,`voter_id`);--> statement-breakpoint
CREATE TABLE `app_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_by` integer,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `users` ADD `admin_since` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `moodle_capabilities` text;--> statement-breakpoint
-- Existing admins count as admins since their account was created (seniority for admin governance).
UPDATE `users` SET `admin_since` = `created_at` WHERE `role` = 'admin';
