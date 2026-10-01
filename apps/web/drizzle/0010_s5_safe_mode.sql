ALTER TABLE `grades` ADD `is_test` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `grades` ADD `discarded_at` integer;