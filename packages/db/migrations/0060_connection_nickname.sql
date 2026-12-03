ALTER TABLE `connection_authorizations` ADD `nickname` text;--> statement-breakpoint
-- SQLite cannot add a NOT NULL column without a default; existing connections get their provider and a number, never the account (#726).
ALTER TABLE `connections` ADD `nickname` text NOT NULL DEFAULT '';--> statement-breakpoint
UPDATE `connections` SET `nickname` = (CASE `provider` WHEN 'google-calendar' THEN 'Google Calendar' ELSE upper(substr(`provider`, 1, 1)) || substr(`provider`, 2) END) || ' ' || (SELECT count(*) FROM `connections` AS `c` WHERE `c`.`org_id` = `connections`.`org_id` AND `c`.`provider` = `connections`.`provider` AND `c`.`id` <= `connections`.`id`);
