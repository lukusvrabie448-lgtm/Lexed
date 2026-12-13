import type { Request, Response } from "express";
import Stripe from "stripe";
import {
  PRO_DAILY_TOKENS,
  PRO_PRICE_USD_CENTS,
  ULTRA_DAILY_TOKENS,
  ULTRA_PRICE_USD_CENTS,
  type PaidPlanTier,
} from "../shared/accessTier";
import type { User } from "../drizzle/schema";
import { isOwnerEmail } from "./_core/owner";
import { sdk } from "./_core/sdk";
import {
  findUserIdByStripeCustomer,
  getUserPlanStatus,
  setUserStripeSubscription,
} from "./db";

let cachedStripe: Stripe | null = null;
let cachedStripeKey: string | null = null;

export function isStripeConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY?.trim());
}

function getStripeClient(): Stripe | null {
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim() || "";
  if (!secretKey) return null;
  if (cachedStripe && cachedStripeKey === secretKey) {
    return cachedStripe;
  }
  cachedStripe = new Stripe(secretKey);
  cachedStripeKey = secretKey;
  return cachedStripe;
}

function resolveRequestOrigin(req: Request): string {
  const configuredAppUrl = process.env.APP_URL?.trim();
  if (configuredAppUrl) {
    try {
      const parsed = new URL(configuredAppUrl);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.origin;
      }
    } catch {
      // fall back to validated request host header
    }
  }

  const forwardedHost = req.headers["x-forwarded-host"];
  const rawHost =
    (Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost)?.split(",")[0]?.trim() ||
    req.headers.host?.trim() ||
    "localhost:3000";
  const safeHost = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(rawHost) ? rawHost : "localhost:3000";
  const isLocal = /^(?:localhost|127\.0\.0\.1)(?::|$)/i.test(safeHost);
  const forwardedProto = req.headers["x-forwarded-proto"];
  const rawProto = (Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto)?.split(",")[0]?.trim();
  const proto = isLocal ? (rawProto === "https" ? "https" : "http") : "https";
  return `${proto}://${safeHost}`;
}

function extractCurrentPeriodEnd(sub: Stripe.Subscription | null | undefined): string | null {
  if (!sub) return null;
  const itemEnd = sub.items?.data?.[0]?.current_period_end;
  const legacyEnd = (sub as unknown as { current_period_end?: number }).current_period_end;
  const seconds = typeof itemEnd === "number" ? itemEnd : typeof legacyEnd === "number" ? legacyEnd : null;
  return seconds ? new Date(seconds * 1000).toISOString() : null;
}

function isStripeSubscriptionActive(status: string | null | undefined): boolean {
  return status === "active" || status === "trialing";
}

function normalizeRequestedTier(rawTier: unknown): PaidPlanTier {
  return rawTier === "ultra" ? "ultra" : "pro";
}

function resolveVerifiedPaidTier(params: {
  metadataTier?: unknown;
  priceId?: string | null;
  unitAmount?: number | null;
}): PaidPlanTier {
  if (params.metadataTier === "ultra") return "ultra";
  if (params.metadataTier === "pro") return "pro";
  const ultraPriceId = process.env.STRIPE_ULTRA_PRICE_ID?.trim();
  if (ultraPriceId && params.priceId === ultraPriceId) return "ultra";
  if (
    typeof params.unitAmount === "number" &&
    params.unitAmount >= ULTRA_PRICE_USD_CENTS
  ) {
    return "ultra";
  }
  return "pro";
}

async function createSubscriptionCheckoutSession(params: {
  user: User;
  origin: string;
  tier: PaidPlanTier;
}) {
  const stripe = getStripeClient();
  if (!stripe) {
    throw new Error("Stripe billing is not configured yet.");
  }

  const owner = isOwnerEmail(params.user.email);
  const plan = await getUserPlanStatus(params.user.id, owner);

  if (plan.isUltra) {
    return { alreadyPro: true as const, alreadySubscribed: true as const, tier: "ultra" as const, url: null, sessionId: null };
  }
  if (plan.isPro && params.tier === "pro") {
    return { alreadyPro: true as const, alreadySubscribed: true as const, tier: "pro" as const, url: null, sessionId: null };
  }

  const isUltra = params.tier === "ultra";
  const priceId = isUltra
    ? process.env.STRIPE_ULTRA_PRICE_ID?.trim()
    : process.env.STRIPE_PRO_PRICE_ID?.trim();

  const lineItem: Stripe.Checkout.SessionCreateParams.LineItem = priceId
    ? { price: priceId, quantity: 1 }
    : {
        price_data: {
          currency: "usd",
          product_data: {
            name: isUltra ? "Lexed Ultra" : "Lexed Pro",
            description: isUltra
              ? `18,000 daily token refresh (${ULTRA_DAILY_TOKENS.toLocaleString()} tokens/day), all Pro models (Jaer 4.8, Nore 5.1, Nore 5.2), Lexed Code IDE & MCP, and priority throughput.`
              : `Unlocks Jaer 4.8, Nore 5.1, Nore 5.2, Lexed Code multi-agent coding, and ${PRO_DAILY_TOKENS.toLocaleString()} daily token refresh.`,
            tax_code: "txcd_10103001",
          },
          recurring: { interval: "month" },
          unit_amount: isUltra ? ULTRA_PRICE_USD_CENTS : PRO_PRICE_USD_CENTS,
        },
        quantity: 1,
      };

  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: [lineItem],
    allow_promotion_codes: true,
    client_reference_id: String(params.user.id),
    metadata: {
      userId: String(params.user.id),
      openId: params.user.openId,
      tier: params.tier,
    },
    subscription_data: {
      metadata: {
        userId: String(params.user.id),
        openId: params.user.openId,
        tier: params.tier,
      },
    },
    ...(plan.stripeCustomerId
      ? { customer: plan.stripeCustomerId }
      : params.user.email
        ? { customer_email: params.user.email }
        : {}),
    success_url: `${params.origin}/?billing=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${params.origin}/?billing=canceled`,
  });

  if (!session.url) {
    throw new Error("Stripe Checkout did not return a redirect URL.");
  }
  return {
    alreadyPro: false as const,
    alreadySubscribed: false as const,
    tier: params.tier,
    url: session.url,
    sessionId: session.id,
  };
}

export async function handleCreateCheckoutSession(req: Request, res: Response) {
  const user = await sdk.authenticateRequest(req).catch(() => null);
  if (!user) {
    return res.status(401).json({
      code: "SIGN_IN_REQUIRED",
      message: "Sign in with your Lexed account before starting a subscription.",
    });
  }
  if (!isStripeConfigured()) {
    return res.status(503).json({
      code: "STRIPE_NOT_CONFIGURED",
      message:
        "Lexed billing checkout is not configured yet. Add billing credentials in environment secrets to enable checkout.",
    });
  }
  const tier = normalizeRequestedTier(req.body?.tier);
  try {
    const origin = resolveRequestOrigin(req);
    const result = await createSubscriptionCheckoutSession({ user, origin, tier });
    return res.json(result);
  } catch (error) {
    return res.status(502).json({
      message: error instanceof Error ? error.message : "Could not start Lexed checkout.",
    });
  }
}

export async function handleVerifyCheckoutSession(req: Request, res: Response) {
  const user = await sdk.authenticateRequest(req).catch(() => null);
  if (!user) {
    return res.status(401).json({
      code: "SIGN_IN_REQUIRED",
      message: "Sign in to verify your Lexed subscription.",
    });
  }
  const stripe = getStripeClient();
  if (!stripe) {
    return res.status(503).json({
      code: "STRIPE_NOT_CONFIGURED",
      message: "Lexed billing is not configured on this server.",
    });
  }
  const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId.trim() : "";
  if (!sessionId || !/^cs_[a-zA-Z0-9_]+$/.test(sessionId)) {
    return res.status(400).json({ message: "A valid checkout sessionId is required." });
  }

  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ["subscription", "line_items.data.price"],
    });
    const sessionUserId =
      Number(session.metadata?.userId || session.client_reference_id || 0) || null;
    if (sessionUserId !== user.id) {
      return res.status(403).json({
        message: "This checkout session does not belong to the signed-in Lexed account.",
      });
    }

    const sub =
      session.subscription && typeof session.subscription !== "string"
        ? session.subscription
        : null;
    const customerId =
      typeof session.customer === "string"
        ? session.customer
        : session.customer?.id ?? null;
    const subscriptionId =
      typeof session.subscription === "string"
        ? session.subscription
        : session.subscription?.id ?? null;
    const subStatus = sub?.status ?? (session.payment_status === "paid" ? "active" : "incomplete");
    const paid =
      session.payment_status === "paid" ||
      session.status === "complete" ||
      isStripeSubscriptionActive(subStatus);

    if (!paid) {
      return res.status(409).json({
        activated: false,
        status: subStatus,
        message: "Checkout is not paid yet.",
      });
    }

    const linePrice = session.line_items?.data?.[0]?.price ?? sub?.items?.data?.[0]?.price;
    const tier = resolveVerifiedPaidTier({
      metadataTier: session.metadata?.tier ?? sub?.metadata?.tier,
      priceId: typeof linePrice === "string" ? linePrice : linePrice?.id ?? null,
      unitAmount:
        typeof linePrice === "object" && linePrice
          ? linePrice.unit_amount
          : session.amount_total ?? null,
    });

    const plan = await setUserStripeSubscription({
      userId: user.id,
      planTier: tier,
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscriptionId,
      status: subStatus,
      currentPeriodEnd: extractCurrentPeriodEnd(sub),
    });

    return res.json({
      activated: true,
      planTier: plan.planTier,
      status: plan.subscriptionStatus,
    });
  } catch (error) {
    return res.status(502).json({
      message: error instanceof Error ? error.message : "Could not verify Lexed checkout session.",
    });
  }
}

export async function handleCreateBillingPortalSession(req: Request, res: Response) {
  const user = await sdk.authenticateRequest(req).catch(() => null);
  if (!user) {
    return res.status(401).json({ message: "Sign in to manage billing." });
  }
  const stripe = getStripeClient();
  if (!stripe) {
    return res.status(503).json({
      code: "STRIPE_NOT_CONFIGURED",
      message: "Lexed billing is not configured on this server.",
    });
  }
  const plan = await getUserPlanStatus(user.id, isOwnerEmail(user.email));
  if (!plan.stripeCustomerId) {
    return res.status(400).json({
      message: "No active Lexed billing profile found for this account yet.",
    });
  }
  try {
    const portal = await stripe.billingPortal.sessions.create({
      customer: plan.stripeCustomerId,
      return_url: `${resolveRequestOrigin(req)}/`,
    });
    return res.json({ url: portal.url });
  } catch (error) {
    return res.status(502).json({
      message: error instanceof Error ? error.message : "Could not open Lexed billing portal.",
    });
  }
}

export async function handleStripeWebhook(req: Request, res: Response) {
  const stripe = getStripeClient();
  const rawWebhookSecrets = process.env.STRIPE_WEBHOOK_SECRET?.trim() || "";
  const webhookSecrets = rawWebhookSecrets
    .split(",")
    .map(item => item.trim())
    .filter(Boolean);
  if (!stripe || webhookSecrets.length === 0) {
    return res.status(503).json({ message: "Stripe webhook secret is not configured." });
  }

  const signature = req.headers["stripe-signature"];
  if (typeof signature !== "string" || !signature) {
    return res.status(400).json({ message: "Missing Stripe signature header." });
  }

  if (!Buffer.isBuffer(req.body)) {
    return res.status(400).json({ message: "Webhook payload must be a raw buffer." });
  }

  let event: Stripe.Event | null = null;
  let lastError: unknown = null;
  for (const secret of webhookSecrets) {
    try {
      event = stripe.webhooks.constructEvent(req.body, signature, secret);
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!event) {
    return res.status(400).json({
      message: `Webhook signature verification failed: ${lastError instanceof Error ? lastError.message : "invalid signature"}`,
    });
  }

  try {
    if (event.type === "checkout.session.completed") {
      const session = event.data.object as Stripe.Checkout.Session;
      const customerId =
        typeof session.customer === "string"
          ? session.customer
          : session.customer?.id ?? null;
      const subscriptionId =
        typeof session.subscription === "string"
          ? session.subscription
          : session.subscription?.id ?? null;
      const userId =
        Number(session.metadata?.userId || session.client_reference_id || 0) ||
        (customerId ? findUserIdByStripeCustomer(customerId) : null);

      const tier = resolveVerifiedPaidTier({
        metadataTier: session.metadata?.tier,
        unitAmount: session.amount_total ?? null,
      });

      if (userId && (session.payment_status === "paid" || session.mode === "subscription")) {
        await setUserStripeSubscription({
          userId,
          planTier: tier,
          stripeCustomerId: customerId,
          stripeSubscriptionId: subscriptionId,
          status: "active",
        });
      }
    } else if (
      event.type === "customer.subscription.updated" ||
      event.type === "customer.subscription.deleted"
    ) {
      const subscription = event.data.object as Stripe.Subscription;
      const customerId =
        typeof subscription.customer === "string"
          ? subscription.customer
          : subscription.customer?.id ?? null;
      const userId =
        Number(subscription.metadata?.userId || 0) ||
        (customerId ? findUserIdByStripeCustomer(customerId) : null);
      if (userId) {
        const active =
          event.type !== "customer.subscription.deleted" &&
          isStripeSubscriptionActive(subscription.status);
        const subPrice = subscription.items?.data?.[0]?.price;
        const tier = resolveVerifiedPaidTier({
          metadataTier: subscription.metadata?.tier,
          priceId: typeof subPrice === "string" ? subPrice : subPrice?.id ?? null,
          unitAmount:
            typeof subPrice === "object" && subPrice
              ? subPrice.unit_amount
              : null,
        });
        await setUserStripeSubscription({
          userId,
          planTier: active ? tier : "free",
          stripeCustomerId: customerId,
          stripeSubscriptionId: subscription.id,
          status: subscription.status,
          currentPeriodEnd: extractCurrentPeriodEnd(subscription),
        });
      }
    }
    return res.json({ received: true });
  } catch (error) {
    return res.status(500).json({
      message: error instanceof Error ? error.message : "Webhook processing error.",
    });
  }
}
