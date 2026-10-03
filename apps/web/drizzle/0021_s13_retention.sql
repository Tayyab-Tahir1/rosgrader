CREATE TABLE `retention_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`trigger` text NOT NULL,
	`actor_id` integer,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`counts` text,
	`bytes_freed` integer DEFAULT 0 NOT NULL,
	`skipped` text,
	`error` text,
	FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `retention_runs_started_idx` ON `retention_runs` (`started_at`);--> statement-breakpoint
ALTER TABLE `courses` ADD `archived_at` integer;--> statement-breakpoint
ALTER TABLE `courses` ADD `ends_at` integer;--> statement-breakpoint
ALTER TABLE `submissions` ADD `files_purged_at` integer;--> statement-breakpoint
UPDATE `courses` SET `archived_at` = (SELECT max(`at`) FROM `audit_log` WHERE `action` = 'course.archive' AND `target` = 'course:' || `courses`.`id`) WHERE `status` = 'archived';--> statement-breakpoint
UPDATE `courses` SET `archived_at` = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) WHERE `status` = 'archived' AND `archived_at` IS NULL;
