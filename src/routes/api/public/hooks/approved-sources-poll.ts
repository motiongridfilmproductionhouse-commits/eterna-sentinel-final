/**
 * Scheduled poll worker endpoint for Approved YouTube Sources — pg_cron/Vercel
 * cron hits this periodically. Iterates approved_youtube_sources of kind
 * 'channel' whose next_poll_at has elapsed and runs pollApprovedChannelSource
 * for each. Auth: shared bearer secret, same pattern as channel-watch-poll.
 */
import { createFileRoute } from "@tanstack/react-router";
import { timingSafeEqual } from "node:crypto";

export const Route = createFileRoute("/api/public/hooks/approved-sources-poll")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const secret = process.env.APPROVED_SOURCES_POLL_SECRET;
        if (!secret) return new Response("Not configured", { status: 500 });
        const auth = request.headers.get("authorization") ?? "";
        const token = auth.replace(/^Bearer\s+/i, "");
        const a = Buffer.from(token);
        const b = Buffer.from(secret);
        if (a.length !== b.length || !timingSafeEqual(a, b)) {
          return new Response("Unauthorized", { status: 401 });
        }
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { pollApprovedChannelSource } =
          await import("@/lib/protection/sources/poll-approved-source.server");
        const nowIso = new Date().toISOString();
        const { data: due } = await supabaseAdmin
          .from("approved_youtube_sources")
          .select("id")
          .eq("source_kind", "channel")
          .eq("status", "active")
          .or(`next_poll_at.is.null,next_poll_at.lte.${nowIso}`)
          .limit(25);
        const results: Array<{ id: string; ok: boolean; error?: string }> = [];
        for (const s of due ?? []) {
          try {
            await pollApprovedChannelSource(supabaseAdmin, s.id);
            results.push({ id: s.id, ok: true });
          } catch (err) {
            results.push({ id: s.id, ok: false, error: (err as Error).message });
          }
        }
        return Response.json({ processed: results.length, results });
      },
    },
  },
});
