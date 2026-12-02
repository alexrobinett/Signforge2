ALTER TABLE `connections` ADD `external_id` text;--> statement-breakpoint
ALTER TABLE `connections` ADD `last_event_at` integer;--> statement-breakpoint
CREATE INDEX `connections_external_id` ON `connections` (`provider`,`external_id`);--> statement-breakpoint
ALTER TABLE `data_sources` ADD `leased_until` integer;