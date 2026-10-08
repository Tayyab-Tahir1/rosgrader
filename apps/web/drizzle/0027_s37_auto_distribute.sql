ALTER TABLE `courses` ADD `auto_distribute` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `distribution_runs` ADD `automatic` integer DEFAULT false NOT NULL;