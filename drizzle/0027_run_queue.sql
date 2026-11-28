CREATE TABLE `run_queue` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`target_id` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`priority` integer DEFAULT 0 NOT NULL,
	`dedupe_key` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 3 NOT NULL,
	`available_at` text NOT NULL,
	`lease_owner` text,
	`lease_expires_at` text,
	`result_id` text,
	`last_error` text,
	`error_code` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`started_at` text,
	`finished_at` text
);
--> statement-breakpoint
CREATE INDEX `idx_run_queue_claim` ON `run_queue` (`status`,`priority`,`available_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_run_queue_dedupe` ON `run_queue` (`dedupe_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_run_queue_active_target` ON `run_queue` (`kind`,`target_id`) WHERE status IN ('queued', 'running');--> statement-breakpoint
CREATE INDEX `idx_run_queue_finished` ON `run_queue` (`finished_at`);--> statement-breakpoint
CREATE TABLE `worker_heartbeats` (
	`id` text PRIMARY KEY NOT NULL,
	`role` text NOT NULL,
	`pid` integer NOT NULL,
	`hostname` text DEFAULT '' NOT NULL,
	`started_at` text NOT NULL,
	`seen_at` text NOT NULL
);
