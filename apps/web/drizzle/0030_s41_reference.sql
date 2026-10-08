CREATE TABLE `reference_files` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`course_id` integer NOT NULL,
	`path` text NOT NULL,
	`text` text NOT NULL,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `reference_files_course_path_unique` ON `reference_files` (`course_id`,`path`);--> statement-breakpoint
CREATE TABLE `reference_sources` (
	`course_id` integer PRIMARY KEY NOT NULL,
	`url` text NOT NULL,
	`tree_sha` text,
	`fetched_at` integer,
	`checked_at` integer,
	`error` text,
	`failed_at` integer,
	`file_count` integer DEFAULT 0 NOT NULL,
	`skipped` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `tasks` ADD `reference_paths` text;--> statement-breakpoint
ALTER TABLE `ai_runs` ADD `version` text DEFAULT '' NOT NULL;