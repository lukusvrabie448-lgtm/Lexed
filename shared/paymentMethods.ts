export const MAX_SAVED_PAYMENT_METHODS = 2;

export const CARD_BRANDS = [
  "visa",
  "mastercard",
  "amex",
  "discover",
  "diners",
  "jcb",
  "unionpay",
  "card",
] as const;

export type PaymentMethodBrand = (typeof CARD_BRANDS)[number];
export type PaymentMethodSource =
  | "manual"
  | "stripe_setup"
  | "stripe_subscription";
export type PaymentMethodStatus = "active" | "inactive";

/**
 * Safe, non-sensitive display metadata for a saved payment card.
 * Security invariant: CVC/CVV and full card numbers are strictly excluded and
 * must never be stored in any database, cache, log, or client storage.
 */
export interface SavedPaymentMethodSummary {
  id: string;
  brand: PaymentMethodBrand;
  last4: string;
  expMonth: number;
  expYear: number;
  holderName: string;
  isDefault: boolean;
  status: PaymentMethodStatus;
  source: PaymentMethodSource;
  stripePaymentMethodId: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface SanitizedCardInput {
  brand: PaymentMethodBrand;
  last4: string;
  expMonth: number;
  expYear: number;
  holderName: string;
}

export function normalizeCardBrand(raw: unknown): PaymentMethodBrand {
  if (typeof raw !== "string") return "card";
  const cleaned = raw.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (cleaned === "visa") return "visa";
  if (cleaned === "mastercard" || cleaned === "mc") return "mastercard";
  if (cleaned === "amex" || cleaned === "americanexpress") return "amex";
  if (cleaned === "discover") return "discover";
  if (cleaned === "diners" || cleaned === "dinersclub") return "diners";
  if (cleaned === "jcb") return "jcb";
  if (cleaned === "unionpay") return "unionpay";
  return "card";
}

export function formatCardBrandLabel(brand: PaymentMethodBrand): string {
  switch (brand) {
    case "visa":
      return "Visa";
    case "mastercard":
      return "Mastercard";
    case "amex":
      return "Amex";
    case "discover":
      return "Discover";
    case "diners":
      return "Diners Club";
    case "jcb":
      return "JCB";
    case "unionpay":
      return "UnionPay";
    default:
      return "Card";
  }
}

export function stripNonDigits(raw: string): string {
  return raw.replace(/\D+/g, "");
}

export function detectCardBrandFromNumber(rawNumber: string): PaymentMethodBrand {
  const digits = stripNonDigits(rawNumber);
  if (!digits) return "card";
  if (/^4/.test(digits)) return "visa";
  if (/^(?:5[1-5]|222[1-9]|22[3-9]\d|2[3-6]\d{2}|27[01]\d|2720)/.test(digits)) {
    return "mastercard";
  }
  if (/^3[47]/.test(digits)) return "amex";
  if (/^(?:6011|65|64[4-9])/.test(digits)) return "discover";
  if (/^(?:30[0-5]|36|38|39)/.test(digits)) return "diners";
  if (/^35(?:2[89]|[3-8]\d)/.test(digits)) return "jcb";
  if (/^62/.test(digits)) return "unionpay";
  return "card";
}

export function formatCardNumberDisplay(rawNumber: string): string {
  const digits = stripNonDigits(rawNumber).slice(0, 19);
  const brand = detectCardBrandFromNumber(digits);
  if (brand === "amex") {
    const p1 = digits.slice(0, 4);
    const p2 = digits.slice(4, 10);
    const p3 = digits.slice(10, 15);
    return [p1, p2, p3].filter(Boolean).join(" ");
  }
  return digits.replace(/(\d{4})(?=\d)/g, "$1 ").trim();
}

export function passesLuhnCheck(rawNumber: string): boolean {
  const digits = stripNonDigits(rawNumber);
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let doubleDigit = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = Number(digits[i]);
    if (!Number.isInteger(n)) return false;
    if (doubleDigit) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    doubleDigit = !doubleDigit;
  }
  return sum % 10 === 0;
}

export function parseExpiryInput(
  rawExpiry: string
): { expMonth: number; expYear: number } | null {
  const cleaned = rawExpiry.replace(/\s+/g, "");
  const match = cleaned.match(/^(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!match) return null;
  const expMonth = Number(match[1]);
  let expYear = Number(match[2]);
  if (!Number.isInteger(expMonth) || expMonth < 1 || expMonth > 12) {
    return null;
  }
  if (match[2].length === 2) {
    expYear += 2000;
  }
  if (!Number.isInteger(expYear) || expYear < 2020 || expYear > 2100) {
    return null;
  }
  return { expMonth, expYear };
}

export function formatExpiryDisplay(expMonth: number, expYear: number): string {
  const mm = String(expMonth).padStart(2, "0");
  const yy = String(expYear).slice(-2);
  return `${mm}/${yy}`;
}

export function isCardExpired(
  expMonth: number,
  expYear: number,
  now: Date = new Date()
): boolean {
  const currentYear = now.getUTCFullYear();
  const currentMonth = now.getUTCMonth() + 1;
  if (expYear < currentYear) return true;
  if (expYear === currentYear && expMonth < currentMonth) return true;
  return false;
}

export function isPaymentMethodUsable(
  card: Pick<SavedPaymentMethodSummary, "status" | "expMonth" | "expYear">,
  now: Date = new Date()
): boolean {
  return (
    card.status === "active" &&
    !isCardExpired(card.expMonth, card.expYear, now)
  );
}

/**
 * Green check indicator rule: shown on a saved card as long as it is active,
 * usable (unexpired), or the active main payment method.
 */
export function shouldShowPaymentMethodCheck(
  card: Pick<
    SavedPaymentMethodSummary,
    "status" | "expMonth" | "expYear" | "isDefault"
  >,
  now: Date = new Date()
): boolean {
  if (card.status !== "active") return false;
  return !isCardExpired(card.expMonth, card.expYear, now) || card.isDefault;
}

/**
 * Extracts strictly safe card metadata for persistence.
 * Never reads or returns CVC/CVV or full card numbers.
 */
export function sanitizeCardSubmissionToSafeMetadata(
  input: {
    holderName: string;
    cardNumber: string;
    expiry: string;
  },
  now: Date = new Date()
): { ok: true; data: SanitizedCardInput } | { ok: false; error: string } {
  const holderName = input.holderName.trim().slice(0, 100);
  if (holderName.length < 2) {
    return { ok: false, error: "Enter the cardholder name." };
  }

  const digits = stripNonDigits(input.cardNumber);
  if (!passesLuhnCheck(digits)) {
    return { ok: false, error: "Enter a valid card number." };
  }

  const parsedExpiry = parseExpiryInput(input.expiry);
  if (!parsedExpiry) {
    return { ok: false, error: "Enter a valid expiration date (MM/YY)." };
  }
  if (isCardExpired(parsedExpiry.expMonth, parsedExpiry.expYear, now)) {
    return { ok: false, error: "This card has already expired." };
  }

  return {
    ok: true,
    data: {
      brand: detectCardBrandFromNumber(digits),
      last4: digits.slice(-4),
      expMonth: parsedExpiry.expMonth,
      expYear: parsedExpiry.expYear,
      holderName,
    },
  };
}
