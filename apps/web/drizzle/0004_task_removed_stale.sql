ALTER TABLE `submissions` ADD `stale` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `tasks` ADD `removed_at` integer;