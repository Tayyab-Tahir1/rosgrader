CREATE TABLE `ai_usage` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`provider` text NOT NULL,
	`model` text,
	`kind` text NOT NULL,
	`prompt_tokens` integer DEFAULT 0 NOT NULL,
	`completion_tokens` integer DEFAULT 0 NOT NULL,
	`ok` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ai_usage_user_idx` ON `ai_usage` (`user_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `ai_keys` ADD `base_url` text;--> statement-breakpoint
ALTER TABLE `ai_keys` ADD `model` text;--> statement-breakpoint
CREATE UNIQUE INDEX `ai_keys_user_provider_unique` ON `ai_keys` (`user_id`,`provider`);