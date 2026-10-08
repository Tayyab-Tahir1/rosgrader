ALTER TABLE `allocations` ADD `automatic` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `tasks` ADD `auto_evened_at` integer;--> statement-breakpoint
-- students v1.3.0's automatic runs placed (same task and instant as an automatic run) count as automatic, so tasks in
-- flight at the upgrade can be evened out too
UPDATE `allocations` SET `automatic` = 1 WHERE EXISTS (SELECT 1 FROM `distribution_runs` r WHERE r.`task_id` = `allocations`.`task_id` AND r.`automatic` = 1 AND r.`created_at` = `allocations`.`assigned_at`);
