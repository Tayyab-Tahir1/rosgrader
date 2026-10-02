ALTER TABLE `courses` ADD `reviewer_user_id` integer REFERENCES users(id);--> statement-breakpoint
ALTER TABLE `grades` ADD `review_status` text DEFAULT 'submitted' NOT NULL;--> statement-breakpoint
ALTER TABLE `grades` ADD `reviewed_by` integer REFERENCES users(id);--> statement-breakpoint
ALTER TABLE `grades` ADD `reviewed_at` integer;--> statement-breakpoint
ALTER TABLE `grades` ADD `review_note` text;--> statement-breakpoint
ALTER TABLE `grades` ADD `approved_final` real;--> statement-breakpoint
ALTER TABLE `grades` ADD `approved_comment_hash` text;--> statement-breakpoint
ALTER TABLE `grades` ADD `edited_by` integer REFERENCES users(id);