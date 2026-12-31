CREATE TABLE `rate_limits` (
	`key` text NOT NULL,
	`window_start` integer NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`key`, `window_start`)
);
--> statement-breakpoint
CREATE INDEX `rate_limits_window_idx` ON `rate_limits` (`window_start`);--> statement-breakpoint
CREATE TABLE `reviews` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`repo_url` text NOT NULL,
	`owner` text NOT NULL,
	`name` text NOT NULL,
	`sha` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`grades` text,
	`findings` text,
	`llm_summary` text,
	`error` text,
	`created_at` integer NOT NULL,
	`duration_ms` integer,
	`slug` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `reviews_owner_name_sha_uq` ON `reviews` (`owner`,`name`,`sha`);--> statement-breakpoint
CREATE UNIQUE INDEX `reviews_slug_uq` ON `reviews` (`slug`);--> statement-breakpoint
CREATE INDEX `reviews_created_idx` ON `reviews` (`created_at`);