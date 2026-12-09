/**
 * Reputation / Web Scan report generation (server-only).
 *
 * Mirrors the working src/lib/deepfake/report.server.ts pattern: build a
 * model from the FROZEN per-scan-run observation snapshots (never live
 * scan_hits fields, which can be reclassified after the fact), render the
 * PDF, upload it immutably to S3, and record an append-only history row in
 * generated_reports keyed to the exact scan_id. Every real Reputation/Web
 * Scan execution calls generateAndStoreWebScanReport once it finishes
 * persisting (see persistScanCore, src/lib/scans.functions.ts) — this is
 * not an on-demand-only generator like the copyright module's dead
 * autoGenerateCopyrightReport hook.
 */

import { createHash } from "crypto";
import { putObject, getSignedGetUrl } from "@/lib/aws/s3.server";
import { buildScanReportPdf, type ScanReportInput } from "./scan-report-pdf.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySupabase = any;

export interface GeneratedWebScanReport {
  reportId: string;
  storageKey: string;
  sha256: string;
  bytes: number;
  findings: number;
  generatedAt: string;
  fileName: string;
  scanId: string;
  historyId: string | null;
}

export interface WebScanReportHistoryItem {
  id: string;
  name: string;
  status: string;
  findingsCount: number;
  createdAt: string;
  scanId: string | null;
  storageKey: string | null;
  generatedAt: string | null;
}

const REPORT_KIND = "Reputation Web Scan Report";

function rec(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function severityToSentiment(severity: string | null | undefined): string {
  const s = (severity ?? "").toLowerCase();
  if (s === "critical" || s === "high") return "Negative";
  if (s === "medium") return "Mixed";
  if (s === "low") return "Neutral";
  return "Not classified";
}

/** Builds one ScanReportInput hit row from a frozen scan_hit_observations snapshot. */
function hitFromSnapshot(snapshot: Record<string, unknown>): ScanReportInput["hits"][number] {
  const metrics = rec(snapshot.metrics);
  const sourceMetadata = rec(snapshot.source_metadata);
  const evidenceClassification = rec(snapshot.evidence_classification);
  const source = typeof snapshot.source === "string" ? snapshot.source : "web";
  const url =
    (typeof snapshot.canonical_url === "string" && snapshot.canonical_url) ||
    (typeof snapshot.permalink === "string" && snapshot.permalink) ||
    "";

  return {
    title: typeof snapshot.title === "string" && snapshot.title ? snapshot.title : "Untitled",
    url,
    description: typeof snapshot.description === "string" ? snapshot.description : null,
    platform:
      typeof sourceMetadata.platform === "string" && sourceMetadata.platform
        ? sourceMetadata.platform
        : source,
    source,
    author: typeof snapshot.author === "string" ? snapshot.author : null,
    published: typeof snapshot.published_at === "string" ? snapshot.published_at : null,
    category:
      typeof snapshot.risk_type === "string" && snapshot.risk_type ? snapshot.risk_type : "General",
    contentLabel:
      (typeof evidenceClassification.riskClassification === "string" &&
        evidenceClassification.riskClassification) ||
      (typeof snapshot.classification_tier === "string" && snapshot.classification_tier) ||
      "Automated Finding",
    severity:
      typeof snapshot.severity === "string" && snapshot.severity ? snapshot.severity : "Unknown",
    sentiment: severityToSentiment(snapshot.severity as string | null | undefined),
    threatScore: typeof snapshot.threat_score === "number" ? snapshot.threat_score : 0,
    credibilityScore: typeof metrics.credibilityScore === "number" ? metrics.credibilityScore : 0,
    reachEstimate: typeof snapshot.reach === "number" ? snapshot.reach : 0,
    engagement: typeof snapshot.engagement === "number" ? snapshot.engagement : 0,
    detectionReason:
      typeof evidenceClassification.detectionReason === "string"
        ? evidenceClassification.detectionReason
        : null,
    recommendedAction:
      typeof evidenceClassification.reason === "string" && evidenceClassification.reason
        ? evidenceClassification.reason
        : "Review and verify before any enforcement action",
    discoveredAt: typeof snapshot.published_at === "string" ? snapshot.published_at : null,
    thumbnailUrl: typeof snapshot.thumbnail_url === "string" ? snapshot.thumbnail_url : null,
    videoId: null,
    channelId: typeof sourceMetadata.channelId === "string" ? sourceMetadata.channelId : null,
    channelUrl: null,
    views: typeof metrics.views === "number" ? metrics.views : null,
    likes: typeof metrics.likes === "number" ? metrics.likes : null,
    comments: typeof metrics.comments === "number" ? metrics.comments : null,
    viewsAvailable: typeof metrics.views === "number",
    likesAvailable: typeof metrics.likes === "number",
    commentsAvailable: typeof metrics.comments === "number",
    statisticsCapturedAt: typeof snapshot.published_at === "string" ? snapshot.published_at : null,
    statisticsSource: source === "YouTube" ? "YouTube Data API" : null,
    transcript: null,
    transcriptSource: null,
    transcriptConfidence: null,
    review: {
      reviewStatus: "AUTOMATED_LEAD",
      reviewerName: null,
      reviewerRole: null,
      reviewedAt: null,
      targetPerson: null,
      exactOriginalStatement: null,
      statementLanguage: null,
      verifiedEnglishTranslation: null,
      videoStartTimestamp: null,
      videoEndTimestamp: null,
      speakerIdentity: typeof snapshot.author === "string" ? snapshot.author : null,
      contentContext: null,
      contentPosition: "UNKNOWN",
      statementType: "UNKNOWN",
      allegedViolationTypes: [],
      violationReason: null,
      supportingFacts: null,
      falsityBasis: null,
      victimImpact: null,
      confidenceScore: null,
      legalReviewRequired: true,
      recommendedAction: "Preserve and conduct human review",
      reviewerNotes: null,
      reviewerDeclarationSigned: false,
    },
    scoring: null,
    evidence: {
      fullPageScreenshotPreserved: false,
      originalMediaPreserved: false,
      hashesGenerated: false,
      chainOfCustodyCreated: false,
      translationRequired: false,
      translationVerified: false,
      channelIdentifiersPreserved: Boolean(sourceMetadata.channelId),
      ownershipProofPreserved: false,
    },
  };
}

/** Builds the frozen report model for a scan run from its immutable observations. */
export async function buildWebScanReportModel(
  supabase: AnySupabase,
  userId: string,
  scanId: string,
): Promise<ScanReportInput | null> {
  const { data: scan, error: scanError } = await supabase
    .from("scans")
    .select("*")
    .eq("id", scanId)
    .eq("user_id", userId)
    .maybeSingle();
  if (scanError) throw new Error(scanError.message);
  if (!scan) return null;

  const { data: observations, error: obsError } = await supabase
    .from("scan_hit_observations")
    .select("observation_status, snapshot")
    .eq("scan_id", scanId)
    .eq("user_id", userId);
  if (obsError) throw new Error(obsError.message);

  const rows = (observations ?? []) as Array<{
    observation_status: string;
    snapshot: Record<string, unknown>;
  }>;
  const active = rows.filter((r) => r.observation_status !== "RESOLVED_OR_UNAVAILABLE");
  const resolvedCount = rows.length - active.length;
  const newCount = active.filter((r) => r.observation_status === "NEW").length;
  const changedCount = active.filter((r) => r.observation_status === "CHANGED").length;

  const hits = active.map((r) => hitFromSnapshot(r.snapshot ?? {}));
  const params = rec(scan.params);

  const totals = {
    unique: hits.length,
    critical: hits.filter((h) => h.severity?.toLowerCase() === "critical").length,
    high: hits.filter((h) => h.severity?.toLowerCase() === "high").length,
    negative: hits.filter((h) => h.sentiment === "Negative").length,
    viral: hits.filter((h) => h.threatScore >= 80).length,
    totalReach: hits.reduce((sum, h) => sum + (h.reachEstimate || 0), 0),
  };

  const reputationScore =
    typeof params.reputationScore === "number"
      ? params.reputationScore
      : Math.max(0, 100 - totals.critical * 15 - totals.high * 8);
  const reputationLevel =
    typeof params.reputationLevel === "string" && params.reputationLevel
      ? params.reputationLevel
      : "Not classified";
  const headline =
    typeof params.headline === "string" && params.headline
      ? params.headline
      : `Scan of "${scan.query}": ${newCount} new finding${newCount === 1 ? "" : "s"}, ${changedCount} changed, ${resolvedCount} resolved or no longer available since the previous scan.`;
  const immediateActions = Array.isArray(params.immediateActions)
    ? (params.immediateActions as string[])
    : [];
  const longTerm = Array.isArray(params.longTerm) ? (params.longTerm as string[]) : [];

  return {
    subject: (typeof scan.name === "string" && scan.name) || scan.query,
    period: (typeof scan.period === "string" && scan.period) || "unspecified",
    generatedAt:
      (typeof scan.completed_at === "string" && scan.completed_at) || new Date().toISOString(),
    reputationScore,
    reputationLevel,
    headline,
    exportType: "PRELIMINARY_INTELLIGENCE",
    totals,
    sources: Array.isArray(scan.sources) ? (scan.sources as string[]) : [],
    immediateActions,
    longTerm,
    hits,
  };
}

async function findExistingReport(
  supabase: AnySupabase,
  userId: string,
  scanId: string,
): Promise<GeneratedWebScanReport | null> {
  const { data, error } = await supabase
    .from("generated_reports")
    .select("*")
    .eq("user_id", userId)
    .eq("kind", REPORT_KIND)
    .eq("status", "Ready")
    .eq("scan_id", scanId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !data || !data.storage_key) return null;
  const filters = rec(data.filters);
  return {
    reportId: typeof filters.report_id === "string" ? filters.report_id : data.id,
    storageKey: data.storage_key,
    sha256: typeof filters.sha256 === "string" ? filters.sha256 : "",
    bytes: typeof filters.bytes === "number" ? filters.bytes : 0,
    findings: typeof data.findings_count === "number" ? data.findings_count : 0,
    generatedAt: typeof filters.generated_at === "string" ? filters.generated_at : data.created_at,
    fileName:
      typeof filters.file_name === "string" ? filters.file_name : "eterna-web-scan-report.pdf",
    scanId,
    historyId: data.id,
  };
}

function historyItemFromRow(row: Record<string, unknown>): WebScanReportHistoryItem {
  const filters = rec(row.filters);
  return {
    id: String(row.id),
    name: typeof row.name === "string" ? row.name : REPORT_KIND,
    status: typeof row.status === "string" ? row.status : "Ready",
    findingsCount: typeof row.findings_count === "number" ? row.findings_count : 0,
    createdAt: typeof row.created_at === "string" ? row.created_at : new Date().toISOString(),
    scanId: typeof row.scan_id === "string" ? row.scan_id : null,
    storageKey: typeof row.storage_key === "string" ? row.storage_key : null,
    generatedAt:
      typeof filters.generated_at === "string"
        ? filters.generated_at
        : typeof row.created_at === "string"
          ? row.created_at
          : null,
  };
}

/** List Ready web-scan reports, most recent first (optionally for one scan). */
export async function listWebScanReportHistory(
  supabase: AnySupabase,
  userId: string,
  input: { scanId?: string } = {},
): Promise<WebScanReportHistoryItem[]> {
  let q = supabase
    .from("generated_reports")
    .select("*")
    .eq("user_id", userId)
    .eq("kind", REPORT_KIND)
    .order("created_at", { ascending: false })
    .limit(50);
  if (input.scanId) q = q.eq("scan_id", input.scanId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []).map((row: Record<string, unknown>) => historyItemFromRow(row));
}

async function persistReportHistory(
  supabase: AnySupabase,
  userId: string,
  report: GeneratedWebScanReport,
  subject: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("generated_reports")
    .insert({
      user_id: userId,
      name: `Reputation Web Scan Report — ${subject}`,
      kind: REPORT_KIND,
      status: "Ready",
      findings_count: report.findings,
      scan_id: report.scanId,
      storage_key: report.storageKey,
      filters: {
        scan_id: report.scanId,
        storage_key: report.storageKey,
        file_name: report.fileName,
        sha256: report.sha256,
        bytes: report.bytes,
        report_id: report.reportId,
        generated_at: report.generatedAt,
      },
    })
    .select("id")
    .maybeSingle();

  if (error) {
    console.warn("[web-scan-report] history insert failed:", error.message);
    return null;
  }
  return data?.id ?? null;
}

/**
 * Render and store the report for a scan run; returns download metadata.
 * Reuses an already-Ready report for the same scan_id unless `force` is set
 * — a scan run's report never silently changes once generated.
 */
export async function generateAndStoreWebScanReport(
  supabase: AnySupabase,
  userId: string,
  scanId: string,
  opts: { force?: boolean } = {},
): Promise<GeneratedWebScanReport> {
  if (!opts.force) {
    const existing = await findExistingReport(supabase, userId, scanId);
    if (existing) return existing;
  }

  const model = await buildWebScanReportModel(supabase, userId, scanId);
  if (!model) throw new Error("Scan not found.");

  const out = await buildScanReportPdf(model);
  const slug =
    model.subject
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || "subject";
  const fileName = `eterna-web-scan-report-${slug}.pdf`;
  const storageKey = `clients/${userId}/evidence/reports/web-scan/${scanId}/${Date.now()}-${fileName}`;

  await putObject({ key: storageKey, body: out.bytes, contentType: "application/pdf" });

  const report: GeneratedWebScanReport = {
    reportId: out.reportId,
    storageKey,
    sha256: createHash("sha256").update(out.bytes).digest("hex"),
    bytes: out.bytes.length,
    findings: model.hits.length,
    generatedAt: model.generatedAt,
    fileName,
    scanId,
    historyId: null,
  };

  report.historyId = await persistReportHistory(supabase, userId, report, model.subject);
  return report;
}

/** Signed download URL for an existing history row owned by the user. */
export async function downloadWebScanReportByHistoryId(
  supabase: AnySupabase,
  userId: string,
  historyId: string,
): Promise<{ url: string; fileName: string }> {
  const { data, error } = await supabase
    .from("generated_reports")
    .select("*")
    .eq("id", historyId)
    .eq("user_id", userId)
    .eq("kind", REPORT_KIND)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Report not found.");

  const item = historyItemFromRow(data as Record<string, unknown>);
  if (!item.storageKey) throw new Error("This report has no downloadable PDF yet.");

  const filters = rec(data.filters);
  const fileName =
    typeof filters.file_name === "string" ? filters.file_name : "eterna-web-scan-report.pdf";
  const url = await getSignedGetUrl(item.storageKey, 900);
  return { url, fileName };
}
