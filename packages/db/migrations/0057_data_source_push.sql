ALTER TABLE `data_sources` ADD `push_signed_at` integer;--> statement-breakpoint
CREATE INDEX `data_sources_push_id` ON `data_sources` (`id`) WHERE "data_sources"."format" IN ('push', 'push-table');