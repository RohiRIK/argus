ALTER TABLE `users` ADD `self_reset_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- `email` is now the only address Argus mails: copy it from email-shaped usernames.
UPDATE `users` SET `email` = `username` WHERE `auth_source` = 'local' AND (`email` IS NULL OR `email` = '') AND `username` LIKE '_%@_%._%';
