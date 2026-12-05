CREATE TABLE `template_submissions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`actor_kind` text NOT NULL,
	`actor_id` text NOT NULL,
	`client_id` text,
	`sources_json` text,
	`status` text DEFAULT 'building' NOT NULL,
	`problems_json` text,
	`template_version_id` text,
	`cost_json` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `template_submissions_org_id_uq` ON `template_submissions` (`org_id`,`id`);--> statement-breakpoint
CREATE INDEX `template_submissions_org_created_idx` ON `template_submissions` (`org_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `template_submissions_building_idx` ON `template_submissions` (`created_at`) WHERE status = 'building';