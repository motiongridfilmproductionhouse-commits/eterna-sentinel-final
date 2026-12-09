import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Client-facing wrappers for the persistent Reputation/Web Scan report
 * (src/lib/scan-report.server.ts). Mirrors src/lib/deepfake/report.functions.ts.
 * Every real scan already auto-generates its report on completion (see
 * persistScanCore); these endpoints back "View Report" / "Scan History" /
 * "Download PDF" and reuse the already-Ready report for a scan_id rather
 * than regenerating it from today's live data.
 */

/** Signed download URL for a scan's report — reuses the Ready report if one exists. */
export const getWebScanReportUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw) =>
    z.object({ scanId: z.string().uuid(), force: z.boolean().optional() }).parse(raw),
  )
  .handler(async ({ data, context }) => {
    const { generateAndStoreWebScanReport } = await import("@/lib/scan-report.server");
    const { getSignedGetUrl } = await import("@/lib/aws/s3.server");
    const { supabase, userId } = context;

    const report = await generateAndStoreWebScanReport(supabase, userId, data.scanId, {
      force: data.force,
    });

    return {
      url: await getSignedGetUrl(report.storageKey, 900),
      fileName: report.fileName,
      generatedAt: report.generatedAt,
      reportId: report.reportId,
      scanId: report.scanId,
      findings: report.findings,
      historyId: report.historyId,
    };
  });

/** Scan history: Ready reports for the current user, most recent first. */
export const listWebScanReports = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw) => z.object({ scanId: z.string().uuid().optional() }).parse(raw))
  .handler(async ({ data, context }) => {
    const { listWebScanReportHistory } = await import("@/lib/scan-report.server");
    return listWebScanReportHistory(context.supabase, context.userId, { scanId: data.scanId });
  });

/** Download an existing report history PDF by id — the frozen artifact, not a live re-render. */
export const downloadWebScanReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw) => z.object({ historyId: z.string().uuid() }).parse(raw))
  .handler(async ({ data, context }) => {
    const { downloadWebScanReportByHistoryId } = await import("@/lib/scan-report.server");
    return downloadWebScanReportByHistoryId(context.supabase, context.userId, data.historyId);
  });
