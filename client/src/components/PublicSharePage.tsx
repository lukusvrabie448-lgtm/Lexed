import { ArrowLeft, Link2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Streamdown } from "streamdown";
import { Link, useParams } from "wouter";

type SharedPayload = {
  id: string;
  kind: "chat" | "response";
  title: string;
  featureLabel: string | null;
  messages: Array<{
    role: "user" | "assistant";
    content: string;
    meta?: string;
  }>;
  createdAt: number;
};

export function PublicSharePage() {
  const params = useParams<{ id: string }>();
  const shareId = params?.id ?? "";
  const [data, setData] = useState<SharedPayload | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setError("");
      try {
        const res = await fetch(`/api/share/${encodeURIComponent(shareId)}`);
        const body = (await res.json().catch(() => null)) as (SharedPayload & { message?: string }) | null;
        if (!res.ok || !body || !Array.isArray(body.messages)) {
          throw new Error(body?.message || "This shared link is no longer available.");
        }
        if (active) setData(body);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Could not load shared link.");
      } finally {
        if (active) setLoading(false);
      }
    };
    if (shareId) void load();
    else {
      setLoading(false);
      setError("Invalid public link.");
    }
    return () => {
      active = false;
    };
  }, [shareId]);

  return (
    <div className="lexed-public-share-page">
      <header className="lexed-share-topbar">
        <Link href="/" className="lexed-share-brand">
          <ArrowLeft size={15} />
          <span>Back to Lexed</span>
        </Link>
        <span className="lexed-share-kind">
          <Link2 size={13} /> Public Snapshot
        </span>
      </header>

      <main className="lexed-share-container">
        {loading && <div className="lexed-share-state">Loading shared content…</div>}

        {!loading && error && (
          <div className="lexed-share-state error">
            <h1>Link unavailable</h1>
            <p>{error}</p>
            <Link href="/" className="lexed-share-cta">
              Open Lexed
            </Link>
          </div>
        )}

        {!loading && data && (
          <article className="lexed-share-article">
            <div className="lexed-share-meta">
              <span>{data.kind === "response" ? "Shared Response" : "Shared Chat"}</span>
              {data.featureLabel && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{data.featureLabel}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>
                {new Date(data.createdAt).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
              </span>
            </div>
            <h1>{data.title}</h1>
            <div className="lexed-share-messages">
              {data.messages.map((msg, idx) => (
                <div key={idx} className={`lexed-share-msg ${msg.role}`}>
                  <div className="lexed-share-role">
                    {msg.role === "user" ? "Prompt" : "Lexed"}
                    {msg.meta ? ` · ${msg.meta}` : ""}
                  </div>
                  <div className="lexed-share-body">
                    {msg.role === "assistant" ? (
                      <Streamdown>{msg.content}</Streamdown>
                    ) : (
                      <p>{msg.content}</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </article>
        )}
      </main>
    </div>
  );
}
