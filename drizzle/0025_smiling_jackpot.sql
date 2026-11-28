CREATE TABLE `agent_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`automation_type` text NOT NULL,
	`params` text DEFAULT '{}' NOT NULL,
	`reason` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`policy_id` text,
	`decided_by` text,
	`decided_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `agent_runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_agent_proposals_status` ON `agent_proposals` (`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `agent_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`trigger` text DEFAULT 'manual' NOT NULL,
	`triggered_by` text,
	`status` text NOT NULL,
	`provider` text,
	`model` text,
	`summary` text,
	`findings` text DEFAULT '[]' NOT NULL,
	`steps` text DEFAULT '[]' NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`error_message` text,
	`email_sent` integer DEFAULT false NOT NULL,
	`started_at` text NOT NULL,
	`ended_at` text,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_agent_runs_agent_started` ON `agent_runs` (`agent_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `idx_agent_runs_started` ON `agent_runs` (`started_at`);--> statement-breakpoint
CREATE TABLE `agents` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`template_id` text,
	`instructions` text NOT NULL,
	`tools` text DEFAULT '[]' NOT NULL,
	`report_ids` text DEFAULT '[]' NOT NULL,
	`max_steps` integer DEFAULT 12 NOT NULL,
	`schedule_type` text DEFAULT 'manual' NOT NULL,
	`schedule_preset` text,
	`cron_expression` text,
	`recipients` text DEFAULT '[]' NOT NULL,
	`recipient_group_ids` text DEFAULT '[]' NOT NULL,
	`notify_on` text DEFAULT 'findings_only' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_by` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
