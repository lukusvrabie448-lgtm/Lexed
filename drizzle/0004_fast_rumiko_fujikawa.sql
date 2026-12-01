CREATE TABLE `github_vault` (
	`id` int AUTO_INCREMENT NOT NULL,
	`ownerUserId` int NOT NULL,
	`encryptedToken` text NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `github_vault_id` PRIMARY KEY(`id`),
	CONSTRAINT `github_vault_owner_unique` UNIQUE(`ownerUserId`)
);
