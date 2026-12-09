import { parsePhoneNumberFromString } from "libphonenumber-js";
import { z } from "zod";
import { COUNTRY_CODES, getIsoForCountryCode, isSupportedCountryCode } from "./country-codes";

export const CONSENT_VERSION = "waitlist-v1";

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email: string): boolean {
  return EMAIL_RE.test(email) && email.length <= 200;
}

export type NormalizedPhone = { phone: string; country_code: string };

/**
 * Validates and normalizes a phone number against the caller's EXPLICITLY
 * SELECTED country code — never guesses a different one. Uses
 * libphonenumber-js's region-aware parsing so local trunk-prefix
 * conventions (e.g. a leading 0 in UAE domestic dialing) are handled
 * correctly rather than by hand-rolled digit-count heuristics: "0501234567"
 * and "501234567" both selected with +971 normalize to the same value, so
 * they dedupe against each other.
 *
 * Returns null (reject) rather than reinterpreting the input under a
 * different country when it doesn't validate against the selected one —
 * e.g. pasting a full "+1 555 0100" while "+971 UAE" is selected is
 * rejected, not silently accepted as a US number.
 */
export function normalizePhone(
  raw: string | null | undefined,
  countryCode: string,
): NormalizedPhone | null {
  if (!raw) return null;
  const iso = getIsoForCountryCode(countryCode);
  if (!iso) return null;

  const cleaned = raw.trim();
  if (!cleaned) return null;

  let parsed;
  try {
    parsed = parsePhoneNumberFromString(cleaned, iso as never);
  } catch {
    return null;
  }
  if (!parsed || !parsed.isValid()) return null;
  // Guards against an input like "+1 555 0100" being accepted while a
  // different country (e.g. +971) is selected in the dropdown.
  if (parsed.country !== iso) return null;

  return { phone: parsed.nationalNumber, country_code: countryCode };
}

// Uses the Web Crypto API (globalThis.crypto — standard in browsers and
// available globally in Node without any import) rather than Node's
// "crypto" module. This is a deliberate isomorphism requirement, not just
// style: TanStack Start's .inputValidator() runs in the browser too (for
// early feedback before the RPC call), and joinWaitlist's validator lives
// in the same module graph as this function. Node's `crypto` module gets
// externalized to a throwing stub in a browser bundle — production's
// Rollup build tree-shakes the then-unreachable code away, but Vite's dev
// server does not, so a Node-only import here previously crashed the
// /waitinglist dev-mode client the moment the module loaded (confirmed via
// the built production bundle having zero crypto references, vs. the dev
// server reproducing "crypto has been externalized for browser
// compatibility" on every load). Web Crypto has no such split.
export function generateReferralCode(): string {
  const bytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `ETR${hex.toUpperCase()}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SupabaseLike = any;

export type AdminCtx = {
  supabase: { rpc: (n: string, a: unknown) => Promise<{ data: unknown }> };
  userId: string;
};

/**
 * The single admin-authorization gate for every waitlist admin/import
 * server function — throws unless the caller's own verified user id
 * (from requireSupabaseAuth's JWT-derived context, never client input) has
 * the 'admin' role via the existing has_role() RPC. This is the actual
 * security boundary; the client-side AdminGuard component is UI-only.
 */
export async function requireAdmin(ctx: AdminCtx): Promise<void> {
  const { data } = await ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: "admin" });
  if (!data) throw new Error("Forbidden");
}

export const WaitlistJoinSchema = z.object({
  full_name: z.string().trim().min(2).max(200),
  email: z.string().trim().min(3).max(200).refine(isValidEmail, "Invalid email address"),
  phone: z.string().trim().min(4).max(30),
  country_code: z.string().trim().refine(isSupportedCountryCode, "Unsupported country code"),
  consent_marketing: z.literal(true),
  referral_code: z
    .string()
    .trim()
    .max(20)
    .optional()
    .nullable()
    .transform((v) => (v ? v.toUpperCase() : null)),
  // Anti-bot signals — both optional so the form still degrades gracefully.
  hp_field: z.string().optional().default(""),
  form_rendered_at: z.number().optional(),
});

export type WaitlistJoinInput = z.infer<typeof WaitlistJoinSchema>;

/**
 * Safe-parses untrusted input and returns a discriminated result instead of
 * throwing — callers must never let a raw ZodError reach an external caller
 * (it leaks internal schema shape). Use in a createServerFn's
 * .inputValidator() in place of a bare .parse() call.
 */
export function safeParseWaitlistJoin(
  raw: unknown,
): { ok: true; value: WaitlistJoinInput } | { ok: false } {
  const result = WaitlistJoinSchema.safeParse(raw);
  return result.success ? { ok: true, value: result.data } : { ok: false };
}

export { COUNTRY_CODES };

export const WAITLIST_STATUSES = [
  "WAITLISTED",
  "VERIFICATION_PENDING",
  "VERIFIED",
  "PRIORITY_ACCESS",
  "INVITED",
  "ONBOARDING",
  "ACTIVATED",
  "DECLINED",
  "BOUNCED",
] as const;
export type WaitlistStatus = (typeof WAITLIST_STATUSES)[number];

export const WAITLIST_SOURCES = [
  "EVENT",
  "WEBSITE",
  "REFERRAL",
  "CAMPAIGN",
  "MANUAL",
  "OTHER",
] as const;
export type WaitlistSource = (typeof WAITLIST_SOURCES)[number];

export const WAITLIST_IMPORT_BATCH_STATUSES = [
  "PREVIEWED",
  "IMPORTING",
  "COMPLETED",
  "FAILED",
] as const;
export type WaitlistImportBatchStatus = (typeof WAITLIST_IMPORT_BATCH_STATUSES)[number];

export function formatRoundedCount(count: number): string {
  if (count < 1000) return `${Math.floor(count / 10) * 10}+`;
  const thousands = Math.floor(count / 100) / 10;
  return `${thousands.toFixed(1)}K+`;
}
