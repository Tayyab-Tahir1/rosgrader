ALTER TABLE `users` ADD `text_size` text DEFAULT 'm' NOT NULL CHECK (`text_size` in ('s', 'm', 'l'));--> statement-breakpoint
ALTER TABLE `users` ADD `code_zoom` integer DEFAULT 100 NOT NULL CHECK (`code_zoom` between 90 and 160);
