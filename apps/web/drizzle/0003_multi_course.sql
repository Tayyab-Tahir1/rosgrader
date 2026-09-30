CREATE TABLE `course_students` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`course_id` integer NOT NULL,
	`student_id` integer NOT NULL,
	`enrolled_at` integer NOT NULL,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`student_id`) REFERENCES `students`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `course_students_unique` ON `course_students` (`course_id`,`student_id`);--> statement-breakpoint
CREATE INDEX `course_students_student_idx` ON `course_students` (`student_id`);--> statement-breakpoint
CREATE TABLE `courses` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`moodle_course_id` integer NOT NULL,
	`name` text NOT NULL,
	`term` text,
	`status` text DEFAULT 'active' NOT NULL,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`last_synced_at` integer,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `courses_moodle_course_id_unique` ON `courses` (`moodle_course_id`);--> statement-breakpoint
CREATE TABLE `grading_marks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`student_id` integer NOT NULL,
	`done` integer DEFAULT false NOT NULL,
	`comments` text,
	`source` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`student_id`) REFERENCES `students`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `grading_marks_task_student_unique` ON `grading_marks` (`task_id`,`student_id`);--> statement-breakpoint
DROP INDEX `tasks_slug_unique`;--> statement-breakpoint
ALTER TABLE `tasks` ADD `course_id` integer REFERENCES courses(id);--> statement-breakpoint
ALTER TABLE `tasks` ADD `synced_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `tasks_course_slug_unique` ON `tasks` (`course_id`,`slug`);--> statement-breakpoint
CREATE INDEX `tasks_course_idx` ON `tasks` (`course_id`);--> statement-breakpoint
ALTER TABLE `students` ADD `first_name` text;--> statement-breakpoint
ALTER TABLE `students` ADD `last_name` text;--> statement-breakpoint
ALTER TABLE `students` ADD `code_conflict` text;