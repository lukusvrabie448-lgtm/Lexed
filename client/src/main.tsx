import { trpc } from "@/lib/trpc";
import {
  AUTH_CHANGED_EVENT,
  exchangeFirebaseSession,
  getAuthHeaders,
  subscribeToIdToken,
  wasSessionCookieSyncedRecently,
} from "@/lib/firebase";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink } from "@trpc/client";
import { createRoot } from "react-dom/client";
import superjson from "superjson";
import App from "./App";
import "./index.css";

const queryClient = new QueryClient();

if (typeof window !== "undefined") {
  window.addEventListener(AUTH_CHANGED_EVENT, () => {
    void queryClient.invalidateQueries();
  });
}

let lastObservedFirebaseUid: string | null = null;
subscribeToIdToken(user => {
  const nextUid = user?.uid ?? null;
  if (user) {
    lastObservedFirebaseUid = nextUid;
    if (wasSessionCookieSyncedRecently(user.uid)) {
      void queryClient.invalidateQueries();
      return;
    }
    void exchangeFirebaseSession(user)
      .catch(() => undefined)
      .finally(() => {
        void queryClient.invalidateQueries();
      });
  } else if (lastObservedFirebaseUid !== null) {
    lastObservedFirebaseUid = null;
    void queryClient.invalidateQueries();
  }
});

queryClient.getQueryCache().subscribe(event => {
  if (event.type === "updated" && event.action.type === "error") {
    console.error("[API Query Error]", event.query.state.error);
  }
});

queryClient.getMutationCache().subscribe(event => {
  if (event.type === "updated" && event.action.type === "error") {
    console.error("[API Mutation Error]", event.mutation.state.error);
  }
});

const REFRESH_RETRY_DELAYS_MS = [350, 700, 1100, 1600, 2200, 2800];

async function sleepWithAbort(ms: number, signal?: AbortSignal | null) {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
  }
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function waitForServerReady(signal?: AbortSignal | null) {
  try {
    const res = await globalThis.fetch("/api/health", {
      credentials: "include",
      cache: "no-store",
      signal: signal ?? undefined,
    });
    const ct = res.headers.get("content-type")?.toLowerCase() || "";
    if (res.ok && ct.includes("application/json")) return true;
  } catch {
    // Health endpoint still restarting
  }
  return false;
}

const trpcClient = trpc.createClient({
  links: [
    httpBatchLink({
      url: "/api/trpc",
      transformer: superjson,
      async headers() {
        return getAuthHeaders();
      },
      async fetch(input, init) {
        const doFetch = () =>
          globalThis.fetch(input instanceof Request ? input.clone() : input, {
            ...(init ?? {}),
            credentials: "include",
          });

        const isTransientHtmlOrGateway = async (res: Response) => {
          const ct = res.headers.get("content-type")?.toLowerCase() || "";
          if (ct.includes("application/json")) return false;
          if (ct.includes("text/html")) return true;
          try {
            const text = (await res.clone().text()).trimStart();
            if (text.startsWith("<")) return true;
            if (
              (res.status === 502 || res.status === 503 || res.status === 504) &&
              !text.startsWith("{") &&
              !text.startsWith("[")
            ) {
              return true;
            }
          } catch {
            return res.status === 502 || res.status === 503 || res.status === 504;
          }
          return false;
        };

        for (let attempt = 0; attempt <= REFRESH_RETRY_DELAYS_MS.length; attempt += 1) {
          try {
            const response = await doFetch();
            if (!(await isTransientHtmlOrGateway(response))) {
              return response;
            }
          } catch (err) {
            if (
              init?.signal?.aborted ||
              (err instanceof Error && err.name === "AbortError")
            ) {
              throw err;
            }
          }

          if (attempt < REFRESH_RETRY_DELAYS_MS.length) {
            await sleepWithAbort(REFRESH_RETRY_DELAYS_MS[attempt], init?.signal);
            const ready = await waitForServerReady(init?.signal);
            if (!ready && attempt + 1 < REFRESH_RETRY_DELAYS_MS.length) {
              await sleepWithAbort(350, init?.signal);
            }
          }
        }

        const urlText =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        let isBatch = urlText.includes("batch=1");
        let batchCount = 1;
        try {
          const urlObj = new URL(urlText, window.location.origin);
          isBatch = urlObj.searchParams.get("batch") === "1";
          if (isBatch) {
            const procs = urlObj.pathname
              .replace(/^.*\/api\/trpc\//, "")
              .split(",")
              .filter(Boolean);
            batchCount = Math.max(1, procs.length);
          }
        } catch {
          // Keep defaults
        }

        const errBody = {
          error: {
            json: {
              message:
                "Lexed server is temporarily unreachable. Please try again in a moment.",
              code: -32603,
              data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 503 },
            },
          },
        };
        return new Response(
          JSON.stringify(
            isBatch
              ? Array.from({ length: batchCount }, () => errBody)
              : errBody
          ),
          {
            status: 503,
            headers: { "content-type": "application/json" },
          }
        );
      },
    }),
  ],
});

createRoot(document.getElementById("root")!).render(
  <trpc.Provider client={trpcClient} queryClient={queryClient}>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </trpc.Provider>
);


