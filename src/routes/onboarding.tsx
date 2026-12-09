import { createFileRoute, redirect } from "@tanstack/react-router";
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { getProgress } from "@/lib/onboarding/progress.functions";
import { linkWaitlistOnAuth } from "@/lib/waitlist/conversion.functions";
import { OnboardingWizard } from "@/components/onboarding/OnboardingWizard";
import { Loader2 } from "lucide-react";

// Demo bypass — same constants as _app.tsx (module-level, tree-shaken in prod when false)
const DEMO_MODE = import.meta.env.VITE_DEMO_MODE === "true";
const DEMO_USER_EMAIL = (import.meta.env.VITE_DEMO_USER_EMAIL ?? "").trim().toLowerCase();

export const Route = createFileRoute("/onboarding")({
  ssr: false,
  head: () => ({ meta: [{ title: "Onboarding — Eterna AI" }] }),
  beforeLoad: async () => {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) throw redirect({ to: "/auth" });

    // Demo bypass: send demo account straight to the dashboard.
    if (DEMO_MODE && DEMO_USER_EMAIL && data.user.email?.toLowerCase() === DEMO_USER_EMAIL) {
      throw redirect({ to: "/" });
    }

    const { data: profile } = await supabase
      .from("client_profiles")
      .select("onboarding_completed")
      .eq("user_id", data.user.id)
      .maybeSingle();
    if (profile?.onboarding_completed)
      throw redirect({ to: "/", search: { onboarding: "complete" } as never });
    return { user: data.user };
  },
  component: OnboardingPage,
});

function OnboardingPage() {
  const fetchProgress = useServerFn(getProgress);
  const q = useQuery({ queryKey: ["onboarding-progress"], queryFn: () => fetchProgress() });

  const linkWaitlist = useServerFn(linkWaitlistOnAuth);
  useEffect(() => {
    // Best-effort: if this account's email matches a pre-existing waitlist
    // lead, mark it as in-progress. Never blocks onboarding on failure.
    linkWaitlist({ data: { target: "ONBOARDING" } }).catch(() => {});
  }, [linkWaitlist]);

  if (q.isLoading) {
    return (
      <div className="fixed inset-0 grid place-items-center bg-[#050A18] text-white/70 text-sm gap-2">
        <div className="flex items-center gap-2">
          <Loader2 className="size-4 animate-spin" /> Loading secure onboarding…
        </div>
      </div>
    );
  }

  return <OnboardingWizard initialProgress={q.data ?? null} />;
}
