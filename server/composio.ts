const API_BASE = "https://backend.composio.dev/api/v3.1";

type ComposioToolkit = { slug: string; name: string; app?: string; toolkit_type?: string; no_auth?: boolean; auth_schemes?: string[]; meta?: { description?: string; logo?: string; tools_count?: number } };
type ComposioAccount = { id: string; toolkit?: { slug?: string }; status?: string; alias?: string | null; created_at?: string };

function apiKey() {
  const key = process.env.COMPOSIO_API_KEY?.trim();
  if (!key) throw new Error("COMPOSIO_API_KEY is not configured on the server.");
  return key;
}

async function composioFetch(path: string, init?: RequestInit) {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { "x-api-key": apiKey(), "content-type": "application/json", ...(init?.headers ?? {}) },
    signal: init?.signal ?? AbortSignal.timeout(30000),
  });
  const data = await response.json().catch(() => ({})) as any;
  if (!response.ok) throw new Error(`Composio request failed (${response.status}): ${data?.error?.message || "provider error"}`);
  return data;
}

export async function listComposioToolkits(search?: string) {
  const query = new URLSearchParams({ limit: "100", sort_by: "alphabetically" });
  if (search?.trim()) query.set("search", search.trim().slice(0, 100));
  const data = await composioFetch(`/toolkits?${query.toString()}`) as { items?: ComposioToolkit[] };
  return (data.items ?? []).map(item => ({
    slug: item.slug,
    name: item.name,
    app: item.app ?? item.name,
    type: item.toolkit_type ?? "api",
    requiresAuth: !item.no_auth,
    description: item.meta?.description ?? "",
    logo: item.meta?.logo ?? "",
    toolCount: item.meta?.tools_count ?? 0,
  }));
}

export async function listComposioAccounts(userId: string) {
  const query = new URLSearchParams({ limit: "100", user_ids: userId, order_by: "updated_at", order_direction: "desc" });
  const data = await composioFetch(`/connected_accounts?${query.toString()}`) as { items?: ComposioAccount[] };
  return (data.items ?? []).map(item => ({
    id: item.id,
    toolkit: item.toolkit?.slug ?? "unknown",
    status: item.status ?? "unknown",
    alias: item.alias ?? null,
    createdAt: item.created_at ?? null,
  }));
}

export async function createComposioConnectLink(userId: string, toolkitSlug: string) {
  const normalizedSlug = toolkitSlug.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,99}$/.test(normalizedSlug)) throw new Error("Invalid Composio toolkit slug.");
  const config = await composioFetch("/auth_configs", {
    method: "POST",
    body: JSON.stringify({ toolkit: { slug: normalizedSlug }, auth_config: { type: "use_composio_managed_auth" } }),
  }) as { auth_config?: { id?: string } };
  const authConfigId = config.auth_config?.id;
  if (!authConfigId) throw new Error("Composio did not return an auth configuration.");
  const link = await composioFetch("/connected_accounts/link", {
    method: "POST",
    body: JSON.stringify({ auth_config_id: authConfigId, user_id: userId }),
  }) as { redirect_url?: string; connected_account_id?: string; expires_at?: string };
  if (!link.redirect_url) throw new Error("Composio did not return a connection URL.");
  return { redirectUrl: link.redirect_url, connectedAccountId: link.connected_account_id ?? null, expiresAt: link.expires_at ?? null };
}

export async function testComposioApiKey(): Promise<{ ok: true; toolkitsCount: number }> {
  const data = await composioFetch("/toolkits?limit=5");
  const count = Array.isArray(data?.items) ? data.items.length : 0;
  return { ok: true, toolkitsCount: count };
}


