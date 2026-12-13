CREATE TABLE `user_memories` (
    `id` int AUTO_INCREMENT NOT NULL,
    `userId` int NOT NULL,
    `content` text NOT NULL,
    `createdAt` timestamp NOT NULL DEFAULT (now()),
    `updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT `user_memories_id` PRIMARY KEY(`id`)
);

