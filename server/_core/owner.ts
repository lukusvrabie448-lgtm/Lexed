const DEFAULT_OWNER_EMAIL = "lukusvrabie356@gmail.com";

export function getOwnerEmail(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.LEXED_OWNER_EMAIL?.trim().toLowerCase();
  return configured || DEFAULT_OWNER_EMAIL;
}

export function isOwnerEmail(
  email?: string | null,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const owner = getOwnerEmail(env);
  return Boolean(owner && email && email.trim().toLowerCase() === owner);
}
