import { toast } from "sonner";
import {
  describeFirebaseAuthError,
  signInWithFirebaseProvider,
  signInWithGooglePopup,
  type OAuthProviderName,
} from "@/lib/firebase";

export { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";

export const OPEN_LOGIN_EVENT = "lexed:open-login";

export const startLogin = (provider?: OAuthProviderName) => {
  if (!provider && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(OPEN_LOGIN_EVENT));
    return;
  }
  if (provider === "google") {
    void signInWithGooglePopup().catch(error => {
      const code = String((error as { code?: string } | null)?.code || "");
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        return;
      }
      const detail = describeFirebaseAuthError(error, "google");
      toast.error(detail.message);
    });
    return;
  }
  const chosen = provider ?? "email";
  void signInWithFirebaseProvider(chosen).catch(error => {
    const detail = describeFirebaseAuthError(error, chosen);
    toast.error(detail.message);
    console.warn(`[Auth] ${chosen} sign-in notice:`, detail.code);
  });
};

