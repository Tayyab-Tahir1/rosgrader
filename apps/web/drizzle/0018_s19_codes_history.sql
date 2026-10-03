CREATE TABLE `external_grades` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`student_id` integer NOT NULL,
	`source` text NOT NULL,
	`grade` real,
	`grader_label` text,
	`graded_at` integer,
	`imported_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`student_id`) REFERENCES `students`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `external_grades_task_student_source_unique` ON `external_grades` (`task_id`,`student_id`,`source`);--> statement-breakpoint
CREATE TABLE `pending_allocations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`student_id` integer NOT NULL,
	`pending_grader_id` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`student_id`) REFERENCES `students`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`pending_grader_id`) REFERENCES `pending_graders`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pending_allocations_task_student_unique` ON `pending_allocations` (`task_id`,`student_id`);--> statement-breakpoint
CREATE INDEX `pending_allocations_grader_idx` ON `pending_allocations` (`pending_grader_id`);--> statement-breakpoint
CREATE TABLE `pending_graders` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`course_id` integer NOT NULL,
	`excel_name` text NOT NULL,
	`name_key` text NOT NULL,
	`created_at` integer NOT NULL,
	`claimed_by` integer,
	`claimed_at` integer,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`claimed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pending_graders_course_name_unique` ON `pending_graders` (`course_id`,`name_key`);--> statement-breakpoint
ALTER TABLE `grading_marks` ADD `hw_submitted` integer;--> statement-breakpoint
ALTER TABLE `grading_marks` ADD `overview_done` integer;--> statement-breakpoint
ALTER TABLE `invites` ADD `pending_grader_id` integer REFERENCES pending_graders(id);