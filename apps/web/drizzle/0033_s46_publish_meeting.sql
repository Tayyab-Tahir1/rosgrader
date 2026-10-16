ALTER TABLE `courses` ADD `publish_requires_meeting` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `courses` ADD `publish_min_meeting_score` integer;