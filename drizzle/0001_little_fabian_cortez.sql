CREATE TABLE `conversations` (
    `id` int AUTO_INCREMENT NOT NULL,
    `userId` int NOT NULL,
    `title` varchar(180) NOT NULL,
    `model` varchar(64) NOT NULL,
    `createdAt` timestamp NOT NULL DEFAULT (now()),
    `updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT `conversations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `mcp_servers` (
    `id` int AUTO_INCREMENT NOT NULL,
    `ownerUserId` int NOT NULL,
    `name` varchar(120) NOT NULL,
    `endpoint` varchar(512) NOT NULL,
    `transport` enum('http','sse','local') NOT NULL,
    `enabled` int NOT NULL DEFAULT 0,
    `lastHealth` varchar(32) NOT NULL DEFAULT 'unknown',
    `toolCount` int NOT NULL DEFAULT 0,
    `createdAt` timestamp NOT NULL DEFAULT (now()),
    `updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT `mcp_servers_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `messages` (
    `id` int AUTO_INCREMENT NOT NULL,
    `conversationId` int NOT NULL,
    `role` enum('user','assistant','system') NOT NULL,
    `content` text NOT NULL,
    `model` varchar(64),
    `thinkingMode` varchar(32),
    `createdAt` timestamp NOT NULL DEFAULT (now()),
    CONSTRAINT `messages_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `provider_vault` (
    `id` int AUTO_INCREMENT NOT NULL,
    `ownerUserId` int NOT NULL,
    `provider` varchar(64) NOT NULL,
    `label` varchar(120) NOT NULL,
    `modelAliases` text,
    `secretRef` varchar(180),
    `status` enum('active','inactive','error') NOT NULL DEFAULT 'inactive',
    `createdAt` timestamp NOT NULL DEFAULT (now()),
    `updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT `provider_vault_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `token_balances` (
    `id` int AUTO_INCREMENT NOT NULL,
    `userId` int NOT NULL,
    `balance` int NOT NULL DEFAULT 500,
    `lastResetAt` timestamp NOT NULL DEFAULT (now()),
    `createdAt` timestamp NOT NULL DEFAULT (now()),
    `updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT `token_balances_id` PRIMARY KEY(`id`),
    CONSTRAINT `token_balances_userId_unique` UNIQUE(`userId`)
);

