import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { normalizeEmail, type SupabaseLike } from "./shared";

async function getAdminClient() {
  const mod = await import("@/integrations/supabase/client.server");
  return mod.supabaseAdmin;
}

/**
 * Best-effort link between an authenticated Eterna user and a pre-existing
 * waitlist_members row with the same email. Additive and idempotent — never
 * throws in a way that would block the caller's own render/redirect logic.
 * `email` and `userId` must come from the caller's OWN verified JWT claims
 * (never client input) — this is what makes it impossible for one account
 * to activate or otherwise touch a waitlist record belonging to someone
 * else's email.
 *
 * Extracted from the createServerFn wrapper below so it's directly
 * unit-testable with a mock client (see conversion.functions.test.ts).
 */
export async function evaluateWaitlistConversion(
  supabaseAdmin: SupabaseLike,
  email: string | undefined | null,
  userId: string,
  target: "ONBOARDING" | "ACTIVATED",
): Promise<{ linked: boolean }> {
  if (typeof email !== "string" || !email) return { linked: false };

  const normalized = normalizeEmail(email);

  const { data: member } = await supabaseAdmin
    .from("waitlist_members")
    .select("id, status")
    .eq("email", normalized)
    .maybeSingle();
  if (!member || member.status === "ACTIVATED") return { linked: false };

  await supabaseAdmin
    .from("waitlist_members")
    .update({
      converted_user_id: userId,
      status: target,
      activated_at: target === "ACTIVATED" ? new Date().toISOString() : undefined,
    })
    .eq("id", member.id);
  return { linked: true };
}

export const linkWaitlistOnAuth = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { target: "ONBOARDING" | "ACTIVATED" }) => d)
  .handler(async ({ data, context }) => {
    const supabaseAdmin = await getAdminClient();
    return evaluateWaitlistConversion(
      supabaseAdmin,
      context.claims.email as string | undefined,
      context.userId,
      data.target,
    );
  });
