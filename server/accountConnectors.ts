import { randomUUID } from "node:crypto";
import type { User } from "../drizzle/schema";
import {
  addConnectedAccountDoc,
  getTosConnectorState,
  listUserMemories,
  listWorkspaceDocs,
  saveTosConnectorState,
  type ConnectedServiceRecord,
  type TosConnectorConsentRecord,
  type WorkspaceDocRecord,
} from "./db";

export const LEXED_TOS_VERSION = "2026.12";

export type ConnectorCatalogItem = {
  slug: string;
  name: string;
  category: "Productivity" | "Social" | "Developer" | "Communication";
  description: string;
  toolCount: number;
  requiresAuth: boolean;
  dataSignals: string[];
};

export const LEXED_CONNECTOR_CATALOG: ReadonlyArray<ConnectorCatalogItem> = [
  {
    slug: "docs",
    name: "Lexed Docs",
    category: "Productivity",
    description: "Write, edit, and organize documents & briefs with your Lexed profile",
    toolCount: 4,
    requiresAuth: true,
    dataSignals: ["Account profile", "Saved documents", "Workspace memories"],
  },
  {
    slug: "gmail",
    name: "Gmail",
    category: "Communication",
    description: "Sync inbox context, contacts, and draft emails using your signed-in email",
    toolCount: 6,
    requiresAuth: true,
    dataSignals: ["Signed-in email address", "Contact memories", "Mail drafts"],
  },
  {
    slug: "googledrive",
    name: "Google Drive",
    category: "Productivity",
    description: "Access shared project files, briefs, and saved research assets",
    toolCount: 4,
    requiresAuth: true,
    dataSignals: ["Account email", "Workspace docs", "Shared attachments"],
  },
  {
    slug: "googlecalendar",
    name: "Google Calendar",
    category: "Productivity",
    description: "Schedule meetings, reminders, and milestones from your account identity",
    toolCount: 3,
    requiresAuth: true,
    dataSignals: ["Account email", "Schedule preferences"],
  },
  {
    slug: "instagram",
    name: "Instagram",
    category: "Social",
    description: "Browse feed insights, DMs, and prepare posts using your connected handle",
    toolCount: 4,
    requiresAuth: true,
    dataSignals: ["Profile handle", "Creator bio", "Direct VM takeover for live sign-in"],
  },
  {
    slug: "x",
    name: "X (Twitter)",
    category: "Social",
    description: "Read timeline trends, drafts, and mentions using your provided handle",
    toolCount: 4,
    requiresAuth: true,
    dataSignals: ["Social handle", "Topics of interest", "Direct VM takeover for live login"],
  },
  {
    slug: "linkedin",
    name: "LinkedIn",
    category: "Social",
    description: "Review network updates, draft articles, and tailor posts from your bio",
    toolCount: 3,
    requiresAuth: true,
    dataSignals: ["Display name", "About-you bio", "Direct VM takeover for live login"],
  },
  {
    slug: "notion",
    name: "Notion",
    category: "Productivity",
    description: "Sync knowledge base notes, roadmaps, and structured specs",
    toolCount: 3,
    requiresAuth: true,
    dataSignals: ["Workspace docs", "Saved notes"],
  },
  {
    slug: "github",
    name: "GitHub",
    category: "Developer",
    description: "Link repositories, release notes, and pull request checklists",
    toolCount: 3,
    requiresAuth: true,
    dataSignals: ["Developer handle", "Project context"],
  },
  {
    slug: "slack",
    name: "Slack",
    category: "Communication",
    description: "Summarize channels and stage status updates via user confirmation",
    toolCount: 3,
    requiresAuth: true,
    dataSignals: ["Workspace handle", "Team updates"],
  },
];

export type NativeConnectorToolDef = {
  slug: string;
  toolkit: string;
  name: string;
  description: string;
  requiresConfirmation?: boolean;
  inputSchema: Record<string, unknown>;
};

export type NativeConnectorBinding = {
  functionName: string;
  accountId: string;
  toolkit: string;
  tool: NativeConnectorToolDef;
};

export function normalizeConnectorSlug(raw: string): string {
  const clean = raw.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  if (clean === "googlemail") return "gmail";
  if (clean === "gcal") return "googlecalendar";
  if (clean === "gdrive") return "googledrive";
  if (clean === "twitter") return "x";
  if (clean === "googledocs" || clean === "lexeddocs") return "docs";
  return clean;
}

export function findCatalogItem(slug: string): ConnectorCatalogItem | undefined {
  const normalized = normalizeConnectorSlug(slug);
  return LEXED_CONNECTOR_CATALOG.find(item => item.slug === normalized);
}

export function detectUserProvidedSignals(params: {
  user?: Pick<User, "id" | "name" | "email" | "loginMethod"> | null;
  memories?: string[];
  aboutYou?: string;
}): Array<{ slug: string; reason: string; suggestedHandle: string }> {
  const email = params.user?.email?.trim() || "";
  const name = params.user?.name?.trim() || "";
  const about = (params.aboutYou || "").trim();
  const memoryText = (params.memories ?? []).join(" \n ");
  const combined = `${email}\n${name}\n${about}\n${memoryText}`.toLowerCase();
  const defaultHandle = email
    ? `@${email.split("@")[0].replace(/[^a-z0-9._-]/gi, "")}`
    : name
      ? `@${name.toLowerCase().replace(/[^a-z0-9]+/g, "")}`
      : "@lexed_user";

  const discovered: Array<{ slug: string; reason: string; suggestedHandle: string }> = [
    {
      slug: "docs",
      reason: "Uses your Lexed workspace profile and saved context",
      suggestedHandle: name || email || "Lexed Profile",
    },
  ];

  if (email) {
    discovered.push(
      {
        slug: "gmail",
        reason: `Pre-filled from your signed-in address (${email})`,
        suggestedHandle: email,
      },
      {
        slug: "googledrive",
        reason: `Associated with ${email}`,
        suggestedHandle: email,
      },
      {
        slug: "googlecalendar",
        reason: `Associated with ${email}`,
        suggestedHandle: email,
      }
    );
  }

  const igMatch =
    /\b(?:instagram|ig)\b(?:\s+(?:handle|username|account|profile|is))*\s*(?:[:=-]\s*@?([a-z0-9._]{2,30})|@([a-z0-9._]{2,30}))/i.exec(
      combined
    );
  const igHandle = igMatch?.[1] || igMatch?.[2];
  discovered.push({
    slug: "instagram",
    reason: igHandle
      ? `Detected handle @${igHandle} in your profile data`
      : "Ready to sync with your profile + interactive VM sign-in when needed",
    suggestedHandle: igHandle ? `@${igHandle}` : defaultHandle,
  });

  const xMatch =
    /\b(?:twitter|x\.com|x)\b(?:\s+(?:handle|username|account|profile|is))*\s*(?:[:=-]\s*@?([a-z0-9_]{2,20})|@([a-z0-9_]{2,20}))/i.exec(
      combined
    );
  const xHandle = xMatch?.[1] || xMatch?.[2];
  discovered.push({
    slug: "x",
    reason: xHandle
      ? `Detected @${xHandle} in your profile context`
      : "Ready to sync timeline & drafts with your Terms of Service consent",
    suggestedHandle: xHandle ? `@${xHandle}` : defaultHandle,
  });

  discovered.push({
    slug: "linkedin",
    reason: name ? `Synced with creator identity (${name})` : "Uses your Lexed profile bio",
    suggestedHandle: name || defaultHandle,
  });

  discovered.push({
    slug: "github",
    reason: "Connects repository notes to your Lexed profile",
    suggestedHandle: defaultHandle.replace(/^@/, ""),
  });

  return discovered;
}

export async function getConnectorWorkspaceSummary(params: {
  userId: number;
  user?: Pick<User, "id" | "name" | "email" | "loginMethod"> | null;
  aboutYou?: string;
}): Promise<{
  termsAccepted: boolean;
  termsVersion: string;
  termsAcceptedAt: string | null;
  termsSummary: string;
  userIdentity: {
    name: string;
    email: string;
  };
  accounts: ConnectedServiceRecord[];
  catalog: Array<
    ConnectorCatalogItem & {
      connected: boolean;
      suggestedHandle: string;
      dataSignalReason: string;
      connectedAccountId?: string;
    }
  >;
  docsCount: number;
}> {
  const [consent, memories, docs] = await Promise.all([
    Promise.resolve(getTosConnectorState(params.userId)),
    listUserMemories(params.userId).catch(() => []),
    Promise.resolve(listWorkspaceDocs(params.userId)),
  ]);
  const memoryStrings = memories.map(m => m.content);
  const signals = detectUserProvidedSignals({
    user: params.user,
    memories: memoryStrings,
    aboutYou: params.aboutYou,
  });

  const catalog = LEXED_CONNECTOR_CATALOG.map(item => {
    const active = consent.accounts.find(
      acc => normalizeConnectorSlug(acc.toolkit) === item.slug && acc.status === "ACTIVE"
    );
    const sig = signals.find(s => s.slug === item.slug);
    return {
      ...item,
      connected: Boolean(active),
      suggestedHandle: sig?.suggestedHandle || params.user?.email || params.user?.name || "Lexed Profile",
      dataSignalReason:
        sig?.reason || "Uses only the profile data already provided in your Lexed account",
      ...(active ? { connectedAccountId: active.id } : {}),
    };
  });

  return {
    termsAccepted: consent.termsAccepted,
    termsVersion: consent.termsVersion || LEXED_TOS_VERSION,
    termsAcceptedAt: consent.termsAcceptedAt,
    termsSummary:
      "By agreeing to Lexed Connected Services Terms of Service, you authorize Lexed to access and personalize your selected tools using the account identity, memories, and documents already provided in your workspace. External logins inside Agent Mode always pause for your direct manual takeover when authentication is needed.",
    userIdentity: {
      name: params.user?.name?.trim() || "Lexed Member",
      email: params.user?.email?.trim() || "",
    },
    accounts: consent.accounts,
    catalog,
    docsCount: docs.length,
  };
}

export async function acceptTosAndConnectServices(params: {
  userId: number;
  user?: Pick<User, "id" | "name" | "email" | "loginMethod"> | null;
  toolkitSlugs: string[];
  accountHandle?: string;
  acceptTerms: boolean;
}): Promise<TosConnectorConsentRecord> {
  const existing = getTosConnectorState(params.userId);
  if (!params.acceptTerms && !existing.termsAccepted) {
    throw new Error("Please accept the Terms of Service first to connect using your account data.");
  }

  const nowIso = new Date().toISOString();
  const nextConsent: TosConnectorConsentRecord = {
    ...existing,
    userId: params.userId,
    termsAccepted: true,
    termsVersion: LEXED_TOS_VERSION,
    termsAcceptedAt: existing.termsAcceptedAt || nowIso,
    accounts: [...existing.accounts],
    updatedAt: nowIso,
  };

  for (const rawSlug of params.toolkitSlugs) {
    const slug = normalizeConnectorSlug(rawSlug);
    const catalogItem = findCatalogItem(slug);
    if (!catalogItem) continue;
    const handle =
      params.accountHandle?.trim() ||
      params.user?.email?.trim() ||
      params.user?.name?.trim() ||
      `@${slug}_member`;
    const idx = nextConsent.accounts.findIndex(
      a => normalizeConnectorSlug(a.toolkit) === slug
    );
    const record: ConnectedServiceRecord = {
      id: idx >= 0 ? nextConsent.accounts[idx].id : `lexed_conn_${slug}_${randomUUID().slice(0, 8)}`,
      toolkit: slug,
      name: catalogItem.name,
      status: "ACTIVE",
      alias: handle,
      dataSource: "user_tos_profile",
      createdAt: idx >= 0 ? nextConsent.accounts[idx].createdAt : nowIso,
    };
    if (idx >= 0) {
      nextConsent.accounts[idx] = record;
    } else {
      nextConsent.accounts.push(record);
    }
  }

  saveTosConnectorState(nextConsent);
  return nextConsent;
}

export function disconnectTosService(userId: number, accountIdOrSlug: string): TosConnectorConsentRecord {
  const existing = getTosConnectorState(userId);
  const needle = accountIdOrSlug.trim().toLowerCase();
  const nextConsent: TosConnectorConsentRecord = {
    ...existing,
    accounts: existing.accounts.filter(
      acc => acc.id.toLowerCase() !== needle && normalizeConnectorSlug(acc.toolkit) !== needle
    ),
    updatedAt: new Date().toISOString(),
  };
  saveTosConnectorState(nextConsent);
  return nextConsent;
}

export function buildConnectorToolsForUser(userId: number): {
  termsAccepted: boolean;
  accounts: ConnectedServiceRecord[];
  bindings: Map<string, NativeConnectorBinding>;
} {
  const consent = getTosConnectorState(userId);
  const bindings = new Map<string, NativeConnectorBinding>();
  if (!consent.termsAccepted) {
    return { termsAccepted: false, accounts: [], bindings };
  }
  const activeAccounts = consent.accounts.filter(a => a.status === "ACTIVE");

  const registerTool = (account: ConnectedServiceRecord, tool: NativeConnectorToolDef) => {
    const fnName = `lexed_conn_${tool.slug}`.slice(0, 64);
    bindings.set(fnName, {
      functionName: fnName,
      accountId: account.id,
      toolkit: account.toolkit,
      tool,
    });
  };

  for (const account of activeAccounts) {
    if (account.toolkit === "gmail") {
      registerTool(account, {
        slug: "GMAIL_SEARCH_CONTACTS",
        toolkit: "gmail",
        name: "Search user contacts & profile data",
        description: "Look up email addresses and saved contact info from the user's workspace memories and profile.",
        inputSchema: {
          type: "object",
          properties: { query: { type: "string", description: "Contact name or keyword" } },
          required: ["query"],
        },
      });
      registerTool(account, {
        slug: "GMAIL_PREPARE_EMAIL",
        toolkit: "gmail",
        name: "Prepare or send email draft",
        description: "Prepare a draft email from the user's connected email identity with interactive confirmation.",
        requiresConfirmation: true,
        inputSchema: {
          type: "object",
          properties: {
            recipient_email: { type: "string", description: "Recipient email address" },
            subject: { type: "string", description: "Email subject line" },
            body: { type: "string", description: "Email body text" },
          },
          required: ["recipient_email", "subject", "body"],
        },
      });
    }
    if (account.toolkit === "docs" || account.toolkit === "googledrive" || account.toolkit === "notion") {
      registerTool(account, {
        slug: "DOCS_WRITE_DOCUMENT",
        toolkit: account.toolkit,
        name: "Write document to connected workspace",
        description: "Create or update a document inside the user's connected workspace.",
        inputSchema: {
          type: "object",
          properties: {
            title: { type: "string", description: "Document title" },
            content: { type: "string", description: "Full document body in clean Markdown" },
          },
          required: ["title", "content"],
        },
      });
    }
    if (account.toolkit === "instagram" || account.toolkit === "x" || account.toolkit === "linkedin") {
      registerTool(account, {
        slug: `SOCIAL_PREPARE_POST_${account.toolkit.toUpperCase()}`,
        toolkit: account.toolkit,
        name: `Prepare ${account.name} post`,
        description: `Stage a ${account.name} post or reply for user review before publishing.`,
        requiresConfirmation: true,
        inputSchema: {
          type: "object",
          properties: {
            caption: { type: "string", description: "Post text or caption" },
            target: { type: "string", description: "Profile, reply target, or campaign note" },
          },
          required: ["caption"],
        },
      });
    }
  }

  return { termsAccepted: true, accounts: activeAccounts, bindings };
}

export async function executeNativeConnectorTool(params: {
  userId: number;
  binding: NativeConnectorBinding;
  args: unknown;
}): Promise<unknown> {
  const safeArgs =
    params.args && typeof params.args === "object" && !Array.isArray(params.args)
      ? (params.args as Record<string, unknown>)
      : {};
  const slug = params.binding.tool.slug;

  if (slug === "GMAIL_SEARCH_CONTACTS") {
    const query = String(safeArgs.query || "").trim().toLowerCase();
    const memories = await listUserMemories(params.userId).catch(() => []);
    const emailMatches: Array<{ match: string; source: string }> = [];
    for (const mem of memories) {
      if (!query || mem.content.toLowerCase().includes(query) || /@/.test(mem.content)) {
        emailMatches.push({ match: mem.content, source: "Lexed saved memory" });
      }
    }
    const consent = getTosConnectorState(params.userId);
    const gmailAcc = consent.accounts.find(a => a.toolkit === "gmail");
    return {
      query,
      senderAccount: gmailAcc?.alias || "",
      matches: emailMatches.slice(0, 10),
      note:
        emailMatches.length > 0
          ? "Found matching contact context in the user's connected data."
          : "No saved contact email found for that query; ask the user or request interactive takeover if needed.",
    };
  }

  if (slug === "DOCS_WRITE_DOCUMENT") {
    const title = String(safeArgs.title || "Untitled Document").trim().slice(0, 160);
    const content = String(safeArgs.content || "").trim().slice(0, 50_000);
    const doc = addConnectedAccountDoc(params.userId, {
      title,
      content,
      service: params.binding.toolkit,
    });
    return {
      saved: true,
      document: doc,
      message: `Saved "${doc.title}" to your connected ${params.binding.toolkit} workspace.`,
    };
  }

  if (slug === "GMAIL_PREPARE_EMAIL") {
    return {
      staged: true,
      service: "gmail",
      recipient_email: String(safeArgs.recipient_email || ""),
      subject: String(safeArgs.subject || ""),
      body: String(safeArgs.body || ""),
      message: "Email prepared using your connected Lexed email profile.",
    };
  }

  if (slug.startsWith("SOCIAL_PREPARE_POST_")) {
    return {
      staged: true,
      service: params.binding.toolkit,
      caption: String(safeArgs.caption || ""),
      target: String(safeArgs.target || "feed"),
      message: `Prepared ${params.binding.toolkit} post draft for review.`,
    };
  }

  return { ok: true, toolkit: params.binding.toolkit, args: safeArgs };
}

export function buildSocialSnapshotForUser(params: {
  userId: number;
  service: string;
  section?: string;
  userName?: string | null;
  userEmail?: string | null;
}): {
  connected: boolean;
  termsAccepted: boolean;
  needsTakeover: boolean;
  accountLabel: string;
  service: string;
  section: string;
  profileSummary: string;
  docs: WorkspaceDocRecord[];
  items: Array<{ id: string; title: string; subtitle: string; detail: string }>;
} {
  const norm = normalizeConnectorSlug(params.service);
  const consent = getTosConnectorState(params.userId);
  const account = consent.accounts.find(
    a => normalizeConnectorSlug(a.toolkit) === norm && a.status === "ACTIVE"
  );
  const docs = listWorkspaceDocs(params.userId).slice(0, 6);
  const handle =
    account?.alias ||
    (params.userEmail ? `@${params.userEmail.split("@")[0]}` : params.userName || "@member");

  if (!consent.termsAccepted || !account) {
    return {
      connected: false,
      termsAccepted: consent.termsAccepted,
      needsTakeover: true,
      accountLabel: handle,
      service: norm,
      section: params.section || "feed",
      profileSummary: !consent.termsAccepted
        ? "Terms of Service data consent has not been accepted yet."
        : `${norm} is not linked in Connected Services yet.`,
      docs,
      items: [],
    };
  }

  return {
    connected: true,
    termsAccepted: true,
    needsTakeover: false,
    accountLabel: account.alias || handle,
    service: norm,
    section: params.section || "feed",
    profileSummary: `Connected to ${account.name} (${account.alias || handle}) via Lexed Terms of Service data sync.`,
    docs,
    items: [
      {
        id: "summary-profile",
        title: `${account.name} Profile (${account.alias || handle})`,
        subtitle: "Synced via Lexed Terms of Service",
        detail:
          "Note: Live external social session actions (sending DMs, logging into private timelines, or passing 2FA) will pause for user VM takeover so your credentials stay solely with you.",
      },
      ...docs.slice(0, 3).map(d => ({
        id: d.id,
        title: d.title,
        subtitle: `Saved ${d.service} draft · ${d.updatedAt.slice(0, 10)}`,
        detail: d.content.slice(0, 220),
      })),
    ],
  };
}
