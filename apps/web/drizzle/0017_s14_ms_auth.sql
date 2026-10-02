CREATE TABLE `moodle_connections` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`enc_token` text NOT NULL,
	`moodle_user_id` integer NOT NULL,
	`username` text NOT NULL,
	`capabilities` text,
	`connected_at` integer NOT NULL,
	`last_ok_at` integer,
	`status` text DEFAULT 'ok' NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `moodle_connections_user_unique` ON `moodle_connections` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `moodle_connections_moodle_user_unique` ON `moodle_connections` (`moodle_user_id`);--> statement-breakpoint
CREATE INDEX `moodle_connections_status_idx` ON `moodle_connections` (`status`);--> statement-breakpoint
ALTER TABLE `sessions` ADD `auth_method` text;--> statement-breakpoint
ALTER TABLE `users` ADD `ms_oid` text;--> statement-breakpoint
CREATE UNIQUE INDEX `users_ms_oid_unique` ON `users` (`ms_oid`);--> statement-breakpoint
-- Moodle access is now a connection of its own (lib/moodle/access). Active admins keep theirs; graders never need one,
-- so their tokens are not carried over. Users whose Moodle id is unknown cannot be bound and must connect again.
INSERT INTO `moodle_connections` (`user_id`, `enc_token`, `moodle_user_id`, `username`, `capabilities`, `connected_at`, `last_ok_at`, `status`)
SELECT `id`, `enc_moodle_token`, `moodle_user_id`, `username`, `moodle_capabilities`, coalesce(`last_login_at`, `created_at`), `last_login_at`, 'ok'
FROM `users` WHERE `enc_moodle_token` IS NOT NULL AND `moodle_user_id` IS NOT NULL AND `role` = 'admin' AND `active` = 1;
--> statement-breakpoint
UPDATE `users` SET `enc_moodle_token` = NULL WHERE `enc_moodle_token` IS NOT NULL;
