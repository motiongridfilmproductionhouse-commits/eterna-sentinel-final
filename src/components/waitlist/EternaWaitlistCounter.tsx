import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { getWaitlistPublicCount } from "@/lib/waitlist/public.functions";

/**
 * Public, PII-free social-proof counter. Always renders a rounded figure
 * ("13.5K+") — the exact count is only ever shown in the admin dashboard.
 */
export function EternaWaitlistCounter({ className }: { className?: string }) {
  const fetchCount = useServerFn(getWaitlistPublicCount);
  const { data } = useQuery({
    queryKey: ["waitlist-public-count"],
    queryFn: () => fetchCount(),
    staleTime: 60_000,
  });

  return <span className={className}>{data?.label ?? "13K+"}</span>;
}
