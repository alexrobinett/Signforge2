CREATE TABLE `limit_counts` (
	`key` text PRIMARY KEY NOT NULL,
	`count` integer NOT NULL,
	`resets_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `limit_counts_resets_at_idx` ON `limit_counts` (`resets_at`);