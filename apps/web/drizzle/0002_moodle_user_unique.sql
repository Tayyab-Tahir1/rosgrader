DROP INDEX `users_moodle_user_id_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `users_moodle_user_id_unique` ON `users` (`moodle_user_id`);