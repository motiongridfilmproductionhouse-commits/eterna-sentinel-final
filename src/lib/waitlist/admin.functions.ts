import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { generateReferralCode, requireAdmin, WAITLIST_SOURCES, WAITLIST_STATUSES } from "./shared";

async function getAdminClient() {
  const mod = await import("@/integrations/supabase/client.server");
  return mod.supabaseAdmin;
}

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

async function logAudit(
  supabaseAdmin: Awaited<ReturnType<typeof getAdminClient>>,
  actorId: string,
  memberId: string | null,
  action: string,
  payload: Record<string, unknown> = {},
) {
  const { ip, ua } = clientMeta();
  await supabaseAdmin.from("waitlist_audit_log").insert({
    actor_id: actorId,
    member_id: memberId,
    action,
    payload: payload as never,
    ip_address: ip,
    user_agent: ua,
  });
}

// ================== Stats & Growth ==================

export const getWaitlistStats = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireAdmin(context as never);
    const supabaseAdmin = await getAdminClient();
    const startOfToday = new Date();
    startOfToday.setUTCHours(0, 0, 0, 0);

    const [total, newToday, verified, invited, activated, techcon26] = await Promise.all([
      supabaseAdmin.from("waitlist_members").select("id", { count: "exact", head: true }),
      supabaseAdmin
        .from("waitlist_members")
        .select("id", { count: "exact", head: true })
        .gte("joined_at", startOfToday.toISOString()),
      supabaseAdmin
        .from("waitlist_members")
        .select("id", { count: "exact", head: true })
        .in("status", ["VERIFIED", "PRIORITY_ACCESS", "INVITED", "ONBOARDING", "ACTIVATED"]),
      supabaseAdmin
        .from("waitlist_members")
        .select("id", { count: "exact", head: true })
        .in("status", ["INVITED", "ONBOARDING", "ACTIVATED"]),
      supabaseAdmin
        .from("waitlist_members")
        .select("id", { count: "exact", head: true })
        .eq("status", "ACTIVATED"),
      supabaseAdmin
        .from("waitlist_members")
        .select("id", { count: "exact", head: true })
        .eq("source_event", "TECHCON26"),
    ]);

    const totalCount = total.count ?? 0;
    const activatedCount = activated.count ?? 0;

    return {
      total: totalCount,
      new_today: newToday.count ?? 0,
      verified: verified.count ?? 0,
      invited: invited.count ?? 0,
      activated: activatedCount,
      conversion_rate: totalCount > 0 ? Math.round((activatedCount / totalCount) * 1000) / 10 : 0,
      techcon26: techcon26.count ?? 0,
    };
  });

export const getWaitlistGrowth = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { days?: number }) => d)
  .handler(async ({ data, context }) => {
    await requireAdmin(context as never);
    const supabaseAdmin = await getAdminClient();
    const days = Math.min(Math.max(data.days ?? 30, 1), 90);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    const { data: rows } = await supabaseAdmin
      .from("waitlist_members")
      .select("joined_at")
      .gte("joined_at", since)
      .order("joined_at", { ascending: true });

    const buckets = new Map<string, number>();
    for (const row of rows ?? []) {
      const day = row.joined_at.slice(0, 10);
      buckets.set(day, (buckets.get(day) ?? 0) + 1);
    }
    return Array.from(buckets.entries()).map(([date, count]) => ({ date, count }));
  });

export const getWaitlistSourceBreakdown = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireAdmin(context as never);
    const supabaseAdmin = await getAdminClient();
    const results = await Promise.all(
      WAITLIST_SOURCES.map(async (source) => {
        const { count } = await supabaseAdmin
          .from("waitlist_members")
          .select("id", { count: "exact", head: true })
          .eq("source", source);
        return { source, count: count ?? 0 };
      }),
    );
    const techcon26 = await supabaseAdmin
      .from("waitlist_members")
      .select("id", { count: "exact", head: true })
      .eq("source_event", "TECHCON26");
    return [{ source: "TECHCON26", count: techcon26.count ?? 0 }, ...results];
  });

// ================== List / Detail ==================

export type WaitlistSortBy = "newest" | "oldest" | "number" | "referrals";

export const getWaitlistMembers = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      page?: number;
      pageSize?: number;
      search?: string;
      status?: string;
      source?: string;
      verifiedOnly?: boolean;
      sortBy?: WaitlistSortBy;
    }) => d,
  )
  .handler(async ({ data, context }) => {
    await requireAdmin(context as never);
    const supabaseAdmin = await getAdminClient();
    const page = Math.max(data.page ?? 1, 1);
    const pageSize = Math.min(Math.max(data.pageSize ?? 25, 1), 100);
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    let query = supabaseAdmin
      .from("waitlist_members")
      .select(
        "id, waitlist_number, full_name, email, phone, country_code, source, source_event, joined_at, status, email_verified, phone_verified, referral_count",
        { count: "exact" },
      );

    const search = data.search?.trim();
    if (search) {
      const asNumber = Number(search);
      if (Number.isFinite(asNumber) && search === String(Math.trunc(asNumber))) {
        query = query.eq("waitlist_number", Math.trunc(asNumber));
      } else {
        // Strip characters meaningful to PostgREST's .or() filter grammar
        // (comma separates conditions, parens nest groups) before building
        // the filter string, then escape ILIKE wildcards in what remains.
        const safe = search.replace(/[,()]/g, " ").trim();
        const escaped = safe.replace(/[%_\\]/g, (c) => `\\${c}`);
        if (escaped) {
          query = query.or(
            `full_name.ilike.%${escaped}%,email.ilike.%${escaped}%,phone.ilike.%${escaped}%`,
          );
        }
      }
    }
    if (data.status && (WAITLIST_STATUSES as readonly string[]).includes(data.status)) {
      query = query.eq("status", data.status);
    }
    if (data.source && (WAITLIST_SOURCES as readonly string[]).includes(data.source)) {
      query = query.eq("source", data.source);
    }
    if (data.verifiedOnly) {
      query = query.eq("email_verified", true);
    }

    switch (data.sortBy) {
      case "oldest":
        query = query.order("joined_at", { ascending: true });
        break;
      case "number":
        query = query.order("waitlist_number", { ascending: true });
        break;
      case "referrals":
        query = query.order("referral_count", { ascending: false });
        break;
      default:
        query = query.order("joined_at", { ascending: false });
    }

    const { data: rows, count, error } = await query.range(from, to);
    if (error) throw new Error(error.message);
    return { rows: rows ?? [], total: count ?? 0, page, pageSize };
  });

export const getWaitlistMemberDetail = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    await requireAdmin(context as never);
    const supabaseAdmin = await getAdminClient();

    const { data: member, error } = await supabaseAdmin
      .from("waitlist_members")
      .select("*")
      .eq("id", data.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!member) throw new Error("Not found");

    const [referredBy, auditLog] = await Promise.all([
      member.referred_by_id
        ? supabaseAdmin
            .from("waitlist_members")
            .select("id, full_name, waitlist_number, referral_code")
            .eq("id", member.referred_by_id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      supabaseAdmin
        .from("waitlist_audit_log")
        .select("*")
        .eq("member_id", data.id)
        .order("created_at", { ascending: false }),
    ]);

    return {
      member,
      referred_by: referredBy.data ?? null,
      audit_log: auditLog.data ?? [],
    };
  });

// ================== Actions ==================

type StatusAction = {
  member_id: string;
  notes?: string | null;
};

async function loadMember(
  supabaseAdmin: Awaited<ReturnType<typeof getAdminClient>>,
  memberId: string,
) {
  const { data: member } = await supabaseAdmin
    .from("waitlist_members")
    .select("*")
    .eq("id", memberId)
    .maybeSingle();
  if (!member) throw new Error("Not found");
  return member;
}

export const verifyWaitlistMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: StatusAction) => d)
  .handler(async ({ data, context }) => {
    await requireAdmin(context as never);
    const supabaseAdmin = await getAdminClient();
    await loadMember(supabaseAdmin, data.member_id);
    await supabaseAdmin
      .from("waitlist_members")
      .update({ status: "VERIFIED", email_verified: true })
      .eq("id", data.member_id);
    await logAudit(supabaseAdmin, context.userId, data.member_id, "verified");
    return { ok: true };
  });

export const markWaitlistPriority = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: StatusAction & { priority?: number }) => d)
  .handler(async ({ data, context }) => {
    await requireAdmin(context as never);
    const supabaseAdmin = await getAdminClient();
    await loadMember(supabaseAdmin, data.member_id);
    await supabaseAdmin
      .from("waitlist_members")
      .update({ status: "PRIORITY_ACCESS", priority: data.priority ?? 10 })
      .eq("id", data.member_id);
    await logAudit(supabaseAdmin, context.userId, data.member_id, "marked_priority", {
      priority: data.priority ?? 10,
    });
    return { ok: true };
  });

export const sendWaitlistInvite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: StatusAction) => d)
  .handler(async ({ data, context }) => {
    await requireAdmin(context as never);
    const supabaseAdmin = await getAdminClient();
    const member = await loadMember(supabaseAdmin, data.member_id);
    const now = new Date().toISOString();
    await supabaseAdmin
      .from("waitlist_members")
      .update({ status: "INVITED", invited_at: now })
      .eq("id", data.member_id);
    const invite_url = `${process.env.PUBLIC_APP_URL ?? ""}/auth?invited=${member.referral_code}`;
    await logAudit(supabaseAdmin, context.userId, data.member_id, "invited", { invite_url });
    // NOTE: no outbound email is dispatched here — there is no general
    // transactional email transport in this codebase today (the only email
    // sender is the enforcement takedown-notice transport, which has its
    // own kill-switches and isn't appropriate for marketing invites). The
    // admin is expected to share `invite_url` manually until a proper
    // transactional email integration is added.
    return { ok: true, invite_url };
  });

export const beginWaitlistOnboarding = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: StatusAction) => d)
  .handler(async ({ data, context }) => {
    await requireAdmin(context as never);
    const supabaseAdmin = await getAdminClient();
    await loadMember(supabaseAdmin, data.member_id);
    await supabaseAdmin
      .from("waitlist_members")
      .update({ status: "ONBOARDING" })
      .eq("id", data.member_id);
    await logAudit(supabaseAdmin, context.userId, data.member_id, "onboarding_started");
    return { ok: true };
  });

export const markWaitlistActivated = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: StatusAction) => d)
  .handler(async ({ data, context }) => {
    await requireAdmin(context as never);
    const supabaseAdmin = await getAdminClient();
    await loadMember(supabaseAdmin, data.member_id);
    await supabaseAdmin
      .from("waitlist_members")
      .update({ status: "ACTIVATED", activated_at: new Date().toISOString() })
      .eq("id", data.member_id);
    await logAudit(supabaseAdmin, context.userId, data.member_id, "marked_activated");
    return { ok: true };
  });

export const disableWaitlistMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: StatusAction) => d)
  .handler(async ({ data, context }) => {
    await requireAdmin(context as never);
    if (!data.notes?.trim()) throw new Error("A reason is required to disable a member.");
    const supabaseAdmin = await getAdminClient();
    await loadMember(supabaseAdmin, data.member_id);
    await supabaseAdmin
      .from("waitlist_members")
      .update({ status: "DECLINED" })
      .eq("id", data.member_id);
    await logAudit(supabaseAdmin, context.userId, data.member_id, "disabled", {
      reason: data.notes,
    });
    return { ok: true };
  });

export const addWaitlistNote = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: StatusAction) => d)
  .handler(async ({ data, context }) => {
    await requireAdmin(context as never);
    if (!data.notes?.trim()) throw new Error("Note text is required.");
    const supabaseAdmin = await getAdminClient();
    const member = await loadMember(supabaseAdmin, data.member_id);
    const combined = member.notes ? `${member.notes}\n\n${data.notes.trim()}` : data.notes.trim();
    await supabaseAdmin
      .from("waitlist_members")
      .update({ notes: combined })
      .eq("id", data.member_id);
    await logAudit(supabaseAdmin, context.userId, data.member_id, "note_added", {
      note: data.notes,
    });
    return { ok: true };
  });

// Kept for admin manual-add use cases (e.g. adding a lead by hand).
export function newReferralCode() {
  return generateReferralCode();
}
