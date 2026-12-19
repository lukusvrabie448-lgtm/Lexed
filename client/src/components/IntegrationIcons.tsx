import { FileText, Puzzle } from "lucide-react";

export type SuggestedConnectionItem = {
  slug: string;
  name: string;
  description: string;
  toolCount: number;
};

export const SUGGESTED_CONNECTIONS: ReadonlyArray<SuggestedConnectionItem> = [
  {
    slug: "docs",
    name: "Lexed Docs",
    description: "Write, edit, and organize briefs & documents with your profile",
    toolCount: 4,
  },
  {
    slug: "gmail",
    name: "Gmail",
    description: "Draft emails and look up contacts from your account data",
    toolCount: 6,
  },
  {
    slug: "googledrive",
    name: "Google Drive",
    description: "Access shared project files and saved research documents",
    toolCount: 4,
  },
  {
    slug: "instagram",
    name: "Instagram",
    description: "Browse feed insights, DMs, and prepare posts using your handle",
    toolCount: 4,
  },
  {
    slug: "x",
    name: "X (Twitter)",
    description: "Review timeline trends, mentions, and stage drafts",
    toolCount: 4,
  },
  {
    slug: "linkedin",
    name: "LinkedIn",
    description: "Review updates and draft career posts from your bio",
    toolCount: 3,
  },
];

export function formatToolkitLabel(slug: string): string {
  const clean = slug.trim().toLowerCase();
  const known: Record<string, string> = {
    docs: "Lexed Docs",
    lexeddocs: "Lexed Docs",
    googledocs: "Lexed Docs",
    gmail: "Gmail",
    googlecalendar: "Google Calendar",
    googledrive: "Google Drive",
    googlesheets: "Google Sheets",
    instagram: "Instagram",
    x: "X (Twitter)",
    twitter: "X (Twitter)",
    linkedin: "LinkedIn",
    github: "GitHub",
    slack: "Slack",
    notion: "Notion",
    linear: "Linear",
    figma: "Figma",
    discord: "Discord",
    dropbox: "Dropbox",
    jira: "Jira",
    hubspot: "HubSpot",
    stripe: "Stripe",
  };
  if (known[clean]) return known[clean];
  return clean
    .split(/[-_]+/)
    .filter(Boolean)
    .map(part => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join(" ");
}

export function IntegrationIcon({
  slug,
  logo,
  name,
  size = 20,
}: {
  slug: string;
  logo?: string;
  name?: string;
  size?: number;
}) {
  const key = slug.trim().toLowerCase().replace(/[^a-z0-9]/g, "");

  if (key === "docs" || key === "lexeddocs") {
    return <FileText size={Math.max(15, size - 2)} aria-hidden="true" />;
  }

  if (key === "instagram" || key === "ig") {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <defs>
          <linearGradient id="lexed-ig-grad" x1="0%" y1="100%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#F58529" />
            <stop offset="50%" stopColor="#DD2A7B" />
            <stop offset="100%" stopColor="#515BD4" />
          </linearGradient>
        </defs>
        <rect x="3" y="3" width="18" height="18" rx="5" fill="url(#lexed-ig-grad)" />
        <circle cx="12" cy="12" r="4.1" fill="none" stroke="#FFFFFF" strokeWidth="1.8" />
        <circle cx="17.2" cy="6.8" r="1.15" fill="#FFFFFF" />
      </svg>
    );
  }

  if (key === "x" || key === "twitter") {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="#111111" stroke="rgba(255,255,255,0.22)" />
        <path
          fill="#FFFFFF"
          d="M16.95 6h2.15l-4.7 5.37L19.92 18h-4.33l-3.39-4.43L8.32 18H6.17l5.02-5.74L5.89 6h4.44l3.06 4.05L16.95 6Zm-.75 10.69h1.19L9.66 7.24H8.38l7.82 9.45Z"
        />
      </svg>
    );
  }

  if (key === "linkedin") {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="4" fill="#0A66C2" />
        <circle cx="8" cy="8.2" r="1.25" fill="#FFFFFF" />
        <rect x="6.9" y="10.6" width="2.2" height="6.9" rx="0.5" fill="#FFFFFF" />
        <path
          fill="#FFFFFF"
          d="M11.1 10.6h2.1v.95c.4-.63 1.13-1.15 2.2-1.15 1.78 0 2.7 1.12 2.7 3.05v4.05h-2.2v-3.55c0-.95-.35-1.52-1.12-1.52-.82 0-1.48.58-1.48 1.62v3.45h-2.2v-6.9Z"
        />
      </svg>
    );
  }

  if (key === "gmail" || key === "googlemail") {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <path
          fill="#EA4335"
          d="M20 18h-2V9.25L12 13.75 6 9.25V18H4V6h1.2L12 11.1 18.8 6H20v12z"
        />
        <path fill="#4285F4" d="M4 6h2v12H4z" />
        <path fill="#34A853" d="M18 6h2v12h-2z" />
        <path fill="#FBBC05" d="M18 6l-6 4.5V13.75L18 9.25z" />
        <path fill="#C5221F" d="M6 6l6 4.5v3.25L6 9.25z" />
      </svg>
    );
  }

  if (key === "googlecalendar" || key === "gcal") {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <rect x="3" y="4" width="18" height="17" rx="3" fill="#FFFFFF" />
        <path d="M3 7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v2H3V7z" fill="#4285F4" />
        <path d="M15 21h3a3 3 0 0 0 3-3v-3h-6v6z" fill="#34A853" />
        <path d="M3 15v3a3 3 0 0 0 3 3h3v-6H3z" fill="#FBBC05" />
        <text
          x="12"
          y="16.5"
          textAnchor="middle"
          fill="#1F2937"
          fontSize="8.5"
          fontWeight="700"
          fontFamily="system-ui, sans-serif"
        >
          31
        </text>
      </svg>
    );
  }

  if (key === "googledrive" || key === "gdrive") {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <polygon points="8.5,4 15.5,4 21,13.5 14,13.5" fill="#FBBC05" />
        <polygon points="8.5,4 12,10 6.5,19.5 3,13.5" fill="#34A853" />
        <polygon points="6.5,19.5 9.8,13.5 21,13.5 17.5,19.5" fill="#4285F4" />
      </svg>
    );
  }

  if (key === "googlesheets" || key === "gsheets") {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <rect x="4" y="3" width="16" height="18" rx="2.5" fill="#34A853" />
        <rect x="7" y="9" width="10" height="8" rx="1" fill="#FFFFFF" opacity="0.92" />
        <line x1="12" y1="9" x2="12" y2="17" stroke="#34A853" strokeWidth="1.4" />
        <line x1="7" y1="13" x2="17" y2="13" stroke="#34A853" strokeWidth="1.4" />
      </svg>
    );
  }

  if (key === "googledocs" || key === "gdocs") {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <rect x="4" y="3" width="16" height="18" rx="2.5" fill="#4285F4" />
        <rect x="7.5" y="8" width="9" height="1.6" rx="0.8" fill="#FFFFFF" />
        <rect x="7.5" y="11.5" width="9" height="1.6" rx="0.8" fill="#FFFFFF" />
        <rect x="7.5" y="15" width="6" height="1.6" rx="0.8" fill="#FFFFFF" />
      </svg>
    );
  }

  if (key === "github") {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <path
          fill="#FFFFFF"
          fillRule="evenodd"
          clipRule="evenodd"
          d="M12 2C6.48 2 2 6.58 2 12.23c0 4.52 2.87 8.35 6.84 9.7.5.1.68-.22.68-.49 0-.24-.01-1.04-.01-1.89-2.78.62-3.37-1.2-3.37-1.2-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.63.07-.63 1 .08 1.53 1.06 1.53 1.06.9 1.57 2.36 1.12 2.94.86.09-.66.35-1.12.64-1.38-2.22-.26-4.56-1.14-4.56-5.06 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.72 0 0 .84-.27 2.75 1.05A9.4 9.4 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.32 2.75-1.05 2.75-1.05.55 1.42.2 2.46.1 2.72.64.72 1.03 1.63 1.03 2.75 0 3.93-2.34 4.8-4.57 5.05.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.22 10.22 0 0 0 22 12.23C22 6.58 17.52 2 12 2z"
        />
      </svg>
    );
  }

  if (key === "slack") {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <path fill="#E01E5A" d="M6.5 14.5a2 2 0 1 1-2-2h2v2zm1 0a2 2 0 1 1 4 0v5a2 2 0 1 1-4 0v-5z" />
        <path fill="#36C5F0" d="M9.5 6.5a2 2 0 1 1 2-2v2h-2zm0 1a2 2 0 1 1 0 4h-5a2 2 0 1 1 0-4h5z" />
        <path fill="#2EB67D" d="M17.5 9.5a2 2 0 1 1 2 2h-2v-2zm-1 0a2 2 0 1 1-4 0v-5a2 2 0 1 1 4 0v5z" />
        <path fill="#ECB22E" d="M14.5 17.5a2 2 0 1 1-2 2v-2h2zm0-1a2 2 0 1 1 0-4h5a2 2 0 1 1 0 4h-5z" />
      </svg>
    );
  }

  if (key === "notion") {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <rect x="3.5" y="3.5" width="17" height="17" rx="3" fill="#FFFFFF" />
        <path
          fill="#111111"
          d="M7.8 8.2v7.6h1.7v-4.9l4.2 4.9h1.8V8.2h-1.7v4.7L9.6 8.2H7.8z"
        />
      </svg>
    );
  }

  if (key === "linear") {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <circle cx="12" cy="12" r="9" fill="#5E6AD2" />
        <path d="M5.5 13.5l5 5M4.5 10l9.5 9.5M6.8 6.8l10.4 10.4" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }

  if (key === "discord") {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <path
          fill="#5865F2"
          d="M19.3 6.2A15.8 15.8 0 0 0 15.4 5l-.2.4a11 11 0 0 1 3.3 1.6 13 13 0 0 0-13 0A11 11 0 0 1 8.8 5.4L8.6 5a15.8 15.8 0 0 0-3.9 1.2C2.3 9.8 1.6 13.3 2 16.7a15.9 15.9 0 0 0 4.8 2.4l1-1.6a10 10 0 0 1-1.6-.8l.4-.3a11.3 11.3 0 0 0 10.8 0l.4.3a10 10 0 0 1-1.6.8l1 1.6a15.9 15.9 0 0 0 4.8-2.4c.5-4-.8-7.5-2.7-10.5zM9.2 14.5c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8 1.6.8 1.6 1.8-.7 1.8-1.6 1.8zm5.6 0c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8 1.6.8 1.6 1.8-.7 1.8-1.6 1.8z"
        />
      </svg>
    );
  }

  if (logo && /^https?:\/\//i.test(logo)) {
    return <img src={logo} alt={name ? `${name} icon` : ""} />;
  }

  return <Puzzle size={Math.max(15, size - 2)} />;
}
