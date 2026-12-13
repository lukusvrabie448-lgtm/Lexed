import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import { ONE_YEAR_MS } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { ENV } from "./_core/env";
import { getGuestUsesUsed } from "./db";

export const GUEST_COOKIE_NAME = "lexed_guest";

function parseCookieHeader(cookieHeader: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!cookieHeader) return map;
  for (const segment of cookieHeader.split(";")) {
    const idx = segment.indexOf("=");
    if (idx <= 0) continue;
    const key = segment.slice(0, idx).trim();
    const rawVal = segment.slice(idx + 1).trim();
    try {
      map.set(key, decodeURIComponent(rawVal));
    } catch {
      map.set(key, rawVal);
    }
  }
  return map;
}

function signGuestId(guestId: string): string {
  return createHmac("sha256", ENV.cookieSecret)
    .update(`lexed-guest:${guestId}`)
    .digest("hex")
    .slice(0, 32);
}

function verifySignedGuestCookie(raw: string | undefined): string | null {
  if (!raw) return null;
  const dot = raw.indexOf(".");
  if (dot <= 2) return null;
  const guestId = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  if (!/^g_[a-f0-9]{24}$/.test(guestId) || !/^[a-f0-9]{32}$/.test(sig)) {
    return null;
  }
  const expected = signGuestId(guestId);
  try {
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return guestId;
  } catch {
    return null;
  }
}

export function deriveAnonymousFallbackKey(req: Request): string {
  const forwarded = req.headers["x-forwarded-for"];
  const ip =
    (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim() ||
    req.ip ||
    req.socket?.remoteAddress ||
    "local";
  const ua = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : "ua";
  const digest = createHash("sha256")
    .update(`${ip}|${ua}`)
    .digest("hex")
    .slice(0, 24);
  return `anon_${digest}`;
}

export function peekGuestKey(req: Request): {
  guestKey: string;
  hasValidCookie: boolean;
} {
  const cookies = parseCookieHeader(req.headers.cookie);
  const cookieGuestId = verifySignedGuestCookie(cookies.get(GUEST_COOKIE_NAME));
  if (cookieGuestId) {
    return { guestKey: cookieGuestId, hasValidCookie: true };
  }
  return {
    guestKey: deriveAnonymousFallbackKey(req),
    hasValidCookie: false,
  };
}

export async function resolveOrIssueGuestKey(
  req: Request,
  res?: Response,
  options?: { issueCookie?: boolean }
): Promise<string> {
  const peeked = peekGuestKey(req);
  if (peeked.hasValidCookie) {
    return peeked.guestKey;
  }
  if (!options?.issueCookie || !res || res.headersSent) {
    return peeked.guestKey;
  }
  const anonUsed = await getGuestUsesUsed(peeked.guestKey);
  if (anonUsed > 0) {
    return peeked.guestKey;
  }
  const guestId = `g_${randomBytes(12).toString("hex")}`;
  const signedValue = `${guestId}.${signGuestId(guestId)}`;
  res.cookie(GUEST_COOKIE_NAME, signedValue, {
    ...getSessionCookieOptions(req),
    maxAge: ONE_YEAR_MS,
  });
  return guestId;
}
