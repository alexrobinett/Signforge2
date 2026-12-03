ALTER TABLE `data_sources` ADD `place_url` text;--> statement-breakpoint
ALTER TABLE `data_sources` ADD `place_for_json` text;--> statement-breakpoint
ALTER TABLE `screens` ADD `place_json` text;--> statement-breakpoint
ALTER TABLE `screens` ADD `desired_place_sources_json` text;--> statement-breakpoint
ALTER TABLE `screens` ADD `previous_place_sources_json` text;