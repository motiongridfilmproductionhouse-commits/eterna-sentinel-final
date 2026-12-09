import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import {
  CONSENT_VERSION,
  WaitlistJoinInput,
  generateReferralCode,
  normalizeEmail,
  normalizePhone,
  safeParseWaitlistJoin,
  formatRoundedCount,
  type SupabaseLike,
} from "./shared";

export type { SupabaseLike };

function clientMeta() {
  const req = getRequest();
  const h = req?.headers;
  const ip =
    h?.get("x-forwarded-for")?.split(",")[0].trim() ||
    h?.get("cf-connecting-ip") ||
    h?.get("x-real-ip") ||
    null;
  const ua = h?.get("user-agent") ?? null;
  return { ip, ua };
}

async function getAdmin() {
  const mod = await import("@/integrations/supabase/client.server");
  return mod.supabaseAdmin;
}

const RATE_LIMIT_MAX_PER_HOUR = 5;
const MIN_FORM_FILL_MS = 1500;

export type JoinWaitlistResult =
  | {
      ok: true;
      already_registered: false;
      waitlist_number: number;
      referral_code: string;
      referral_url: string;
      status: string;
    }
  | { ok: true; already_registered: true }
  | { ok: false; error: string };

// Looks a member up by email OR phone as two separate equality queries
// rather than a single .or() filter string — avoids building a PostgREST
// filter expression out of user-controlled input.
async function findMemberByEmailOrPhone(supabaseAdmin: SupabaseLike, email: string, phone: string) {
  const { data: byEmail } = await supabaseAdmin
    .from("waitlist_members")
    .select("waitlist_number, referral_code, status")
    .eq("email", email)
    .maybeSingle();
  if (byEmail) return byEmail;
  const { data: byPhone } = await supabaseAdmin
    .from("waitlist_members")
    .select("waitlist_number, referral_code, status")
    .eq("phone", phone)
    .maybeSingle();
  return byPhone ?? null;
}

function referralUrlFor(code: string): string {
  return `${process.env.PUBLIC_APP_URL ?? ""}/waitinglist?ref=${code}`;
}

/**
 * The actual join decision logic, independent of the createServerFn/HTTP
 * wrapper — takes an explicit supabase client and pre-extracted request
 * metadata so it can be unit-tested against a mock client (see
 * public.functions.test.ts) without needing to intercept the dynamic
 * `import("@/integrations/supabase/client.server")` the production handler
 * uses. The exported `joinWaitlist` server function is a thin wrapper
 * around this.
 */
export async function evaluateWaitlistJoin(
  supabaseAdmin: SupabaseLike,
  data: WaitlistJoinInput,
  meta: { ip: string | null; ua: string | null },
): Promise<JoinWaitlistResult> {
  // Honeypot + minimum-fill-time bot heuristics — cheap, dependency-free.
  if (data.hp_field) {
    return { ok: false, error: "Submission rejected." };
  }
  if (data.form_rendered_at && Date.now() - data.form_rendered_at < MIN_FORM_FILL_MS) {
    return { ok: false, error: "Submission rejected." };
  }

  const email = normalizeEmail(data.email);
  const normalizedPhone = normalizePhone(data.phone, data.country_code);
  if (!normalizedPhone) {
    return { ok: false, error: "Please enter a valid phone number for the selected country." };
  }

  const { ip, ua } = meta;

  if (ip) {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { count } = await supabaseAdmin
      .from("waitlist_members")
      .select("id", { count: "exact", head: true })
      .eq("ip_address", ip)
      .gte("joined_at", oneHourAgo);
    if ((count ?? 0) >= RATE_LIMIT_MAX_PER_HOUR) {
      return { ok: false, error: "Too many requests. Please try again later." };
    }
  }

  // Never create a duplicate waitlist row for an email already tied to a
  // real, active Eterna account — and never reveal anything else about it.
  const { data: existingAccount } = await supabaseAdmin
    .from("client_profiles")
    .select("id")
    .eq("email", email)
    .maybeSingle();
  if (existingAccount) {
    return { ok: true, already_registered: true };
  }

  // Idempotent re-submit: if this email or phone already has a waitlist
  // row, return its existing confirmation payload instead of erroring.
  const existingMember = await findMemberByEmailOrPhone(
    supabaseAdmin,
    email,
    normalizedPhone.phone,
  );
  if (existingMember) {
    return {
      ok: true,
      already_registered: false,
      waitlist_number: existingMember.waitlist_number,
      referral_code: existingMember.referral_code,
      referral_url: referralUrlFor(existingMember.referral_code),
      status: existingMember.status,
    };
  }

  let referred_by_id: string | null = null;
  if (data.referral_code) {
    const { data: referrer } = await supabaseAdmin
      .from("waitlist_members")
      .select("id, email, phone")
      .eq("referral_code", data.referral_code)
      .maybeSingle();
    if (
      referrer &&
      referrer.email !== email &&
      !(referrer.phone && referrer.phone === normalizedPhone.phone)
    ) {
      referred_by_id = referrer.id;
    }
  }

  const { data: inserted, error } = await supabaseAdmin
    .from("waitlist_members")
    .insert({
      full_name: data.full_name.trim(),
      email,
      phone: normalizedPhone.phone,
      country_code: normalizedPhone.country_code,
      source: "WEBSITE",
      referral_code: generateReferralCode(),
      referred_by_id,
      consent_marketing: true,
      consent_version: CONSENT_VERSION,
      ip_address: ip,
      user_agent: ua,
    })
    .select("waitlist_number, referral_code, status")
    .single();

  if (error) {
    // Unique-constraint race (two near-simultaneous submits) — treat as
    // idempotent success rather than surfacing a raw DB error.
    if (error.code === "23505") {
      const raceRow = await findMemberByEmailOrPhone(supabaseAdmin, email, normalizedPhone.phone);
      if (raceRow) {
        return {
          ok: true,
          already_registered: false,
          waitlist_number: raceRow.waitlist_number,
          referral_code: raceRow.referral_code,
          referral_url: referralUrlFor(raceRow.referral_code),
          status: raceRow.status,
        };
      }
    }
    throw new Error("Unable to join the waitlist right now. Please try again.");
  }

  return {
    ok: true,
    already_registered: false,
    waitlist_number: inserted.waitlist_number,
    referral_code: inserted.referral_code,
    referral_url: referralUrlFor(inserted.referral_code),
    status: inserted.status,
  };
}

export const joinWaitlist = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) => safeParseWaitlistJoin(data))
  .handler(async ({ data: validation }): Promise<JoinWaitlistResult> => {
    if (!validation.ok) {
      return { ok: false, error: "Invalid submission." };
    }
    const supabaseAdmin = await getAdmin();
    return evaluateWaitlistJoin(supabaseAdmin, validation.value, clientMeta());
  });

export const getWaitlistPublicCount = createServerFn({ method: "GET" }).handler(async () => {
  const supabaseAdmin = await getAdmin();
  const { count } = await supabaseAdmin
    .from("waitlist_members")
    .select("id", { count: "exact", head: true });
  const total = count ?? 0;
  return { label: formatRoundedCount(total) };
});
