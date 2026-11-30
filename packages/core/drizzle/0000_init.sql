CREATE TABLE `activity_log` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`actor_type` text,
	`actor_id` text,
	`action` text,
	`status` text,
	`summary` text,
	`metadata_json` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `activity_log_workspace_created_idx` ON `activity_log` (`workspace_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `alerts` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`type` text,
	`severity` text,
	`channel` text,
	`kpi_key` text,
	`title` text,
	`explanation` text,
	`observed_value` real,
	`expected_value` real,
	`date_range_start` text,
	`date_range_end` text,
	`status` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `api_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text,
	`key_prefix` text,
	`key_hash` text,
	`scopes_json` text,
	`last_used_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `campaigns` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`source_id` text NOT NULL,
	`channel` text,
	`external_id` text,
	`name` text,
	`status` text,
	`is_demo` integer DEFAULT 0 NOT NULL,
	`first_seen_at` text,
	`last_seen_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_id`) REFERENCES `data_sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `daily_metrics` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`source_id` text NOT NULL,
	`batch_id` text NOT NULL,
	`campaign_id` text,
	`channel` text,
	`metric_date` text,
	`metric_name` text,
	`metric_value` real,
	`unit` text,
	`metric_class` text,
	`is_demo` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_id`) REFERENCES `data_sources`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`batch_id`) REFERENCES `import_batches`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `daily_metrics_workspace_date_idx` ON `daily_metrics` (`workspace_id`,`metric_date`);--> statement-breakpoint
CREATE INDEX `daily_metrics_workspace_metric_date_idx` ON `daily_metrics` (`workspace_id`,`metric_name`,`metric_date`);--> statement-breakpoint
CREATE TABLE `data_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`channel` text NOT NULL,
	`source_type` text NOT NULL,
	`label` text,
	`status` text,
	`last_synced_at` text,
	`encrypted_credentials` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `goals` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`channel` text,
	`kpi_key` text,
	`operator` text,
	`target_value` real,
	`period` text,
	`active` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `import_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`source_id` text NOT NULL,
	`filename` text,
	`row_count` integer,
	`date_min` text,
	`date_max` text,
	`checksum_sha256` text,
	`imported_by` text,
	`imported_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_id`) REFERENCES `data_sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `job_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`job_name` text,
	`workspace_id` text,
	`lock_key` text NOT NULL,
	`status` text,
	`attempt` integer,
	`next_retry_at` text,
	`error_message` text,
	`started_at` text,
	`finished_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `job_runs_lock_key_unique` ON `job_runs` (`lock_key`);--> statement-breakpoint
CREATE TABLE `recommendations` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`title` text,
	`rationale` text,
	`action_type` text,
	`expected_impact_score` real,
	`evidence_json` text,
	`status` text,
	`decided_by` text,
	`decided_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `reports` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`title` text,
	`period_start` text,
	`period_end` text,
	`snapshot_json` text,
	`ai_summary` text,
	`pdf_path` text,
	`share_token_hash` text,
	`share_expires_at` text,
	`created_by` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`name` text,
	`password_hash` text,
	`role` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`);--> statement-breakpoint
CREATE TABLE `webhook_subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`url` text,
	`secret_encrypted` text,
	`events_json` text,
	`active` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `workspace_members` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`is_demo` integer DEFAULT 0 NOT NULL,
	`currency` text DEFAULT 'USD' NOT NULL,
	`timezone` text DEFAULT 'UTC' NOT NULL,
	`monthly_budget_cents` integer,
	`brand_logo_url` text,
	`brand_primary_hex` text,
	`brand_accent_hex` text,
	`ai_data_consent` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspaces_slug_unique` ON `workspaces` (`slug`);--> statement-breakpoint
CREATE TRIGGER `trg_daily_metrics_demo_isolation`
BEFORE INSERT ON `daily_metrics`
FOR EACH ROW
WHEN NEW.`is_demo` <> (SELECT `is_demo` FROM `workspaces` WHERE `id` = NEW.`workspace_id`)
BEGIN
  SELECT RAISE(ABORT, 'demo/real isolation violation: row is_demo does not match workspace is_demo');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_daily_metrics_demo_isolation_update`
BEFORE UPDATE OF `is_demo` ON `daily_metrics`
FOR EACH ROW
WHEN NEW.`is_demo` <> (SELECT `is_demo` FROM `workspaces` WHERE `id` = NEW.`workspace_id`)
BEGIN
  SELECT RAISE(ABORT, 'demo/real isolation violation: row is_demo does not match workspace is_demo');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_campaigns_demo_isolation`
BEFORE INSERT ON `campaigns`
FOR EACH ROW
WHEN NEW.`is_demo` <> (SELECT `is_demo` FROM `workspaces` WHERE `id` = NEW.`workspace_id`)
BEGIN
  SELECT RAISE(ABORT, 'demo/real isolation violation: row is_demo does not match workspace is_demo');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_campaigns_demo_isolation_update`
BEFORE UPDATE OF `is_demo` ON `campaigns`
FOR EACH ROW
WHEN NEW.`is_demo` <> (SELECT `is_demo` FROM `workspaces` WHERE `id` = NEW.`workspace_id`)
BEGIN
  SELECT RAISE(ABORT, 'demo/real isolation violation: row is_demo does not match workspace is_demo');
END;
