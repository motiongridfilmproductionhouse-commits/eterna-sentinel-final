/**
 * TEMPORARY — DEMO_SAFE_MODE (Web Scan only).
 *
 * Caps the expensive volume knobs of the Web Scan pipeline so a full scan
 * finishes inside the hosted request budget (target < 3–4 min) instead of
 * dying at the gateway with a plain-text "Internal server error".
 *
 * What is NOT touched: Brave/discovery routing, OpenAI Research pass 1,
 * YouTube discovery itself, entity verification, risk classification, and
 * ranking. Only workload volume, extraction budget, AI pass-2 gating and
 * response payload size are limited.
 *
 * Remove this module when the durable async scan-job architecture lands.
 */

export const DEMO_SAFE_MODE_ENABLED =
  (process.env["DEMO_SAFE_MODE"] ?? "true").toLowerCase() !== "false";

/**
 * Production safety visibility for DEMO_SAFE_MODE. This intentionally does
 * NOT throw: the caps above exist to keep a scan inside the hosted request
 * timeout budget (see the module doc above) — forcibly disabling it at boot
 * could make large scans fail outright (504/"Internal server error")
 * instead of completing with capped coverage, which would be a worse
 * outcome for customers than the coverage cap itself. Logged loudly instead
 * so a production deploy running capped can never be silent, and surfaced
 * on the admin diagnostics page (src/lib/integration-status.server.ts) so
 * it's visible without reading server logs.
 */
export function logDemoSafeModeStartupWarning(env: NodeJS.ProcessEnv = process.env): void {
  const isProduction =
    env.VERCEL === "1" || env.NODE_ENV === "production" || env.VERCEL_ENV === "production";
  if (isProduction && DEMO_SAFE_MODE_ENABLED) {
    console.error(
      "[demo-safe-mode] DEMO_SAFE_MODE is enabled in a production runtime. " +
        "Web Scan is running with capped volume/extraction/response limits " +
        "(see DEMO_SAFE_CAPS) to stay inside the hosted request timeout budget. " +
        "This trades scan coverage for reliability — set DEMO_SAFE_MODE=false " +
        "only once the durable async scan-job architecture removes the need " +
        "for this budget, or accept the tradeoff explicitly.",
    );
  }
}

export const DEMO_SAFE_CAPS = {
  /** YouTube target results per scan (normally up to 2000). */
  youtubeTarget: 400,
  /** Firecrawl/router results per query (normally up to 10). */
  perQueryLimit: 6,
  /** Page-extraction budget. */
  extraction: { max: 60, concurrency: 8, timeoutMs: 8_000 },
  /** Extraction budget for AI-research URLs only. */
  aiExtraction: { max: 24, concurrency: 8, timeoutMs: 8_000 },
  /** OpenAI research pass-1 query ceiling (normally 30). */
  aiPass1Ceiling: 16,
  /** Findings returned in the first page of the response. */
  responsePageSize: 220,
} as const;

/** Pass 2 only runs in demo mode when pass 1 coverage is genuinely weak. */
export function demoAllowsSecondPass(input: {
  coverageAssessment: string;
  newUrlsFromPass1: number;
  uniqueDomains: number;
}): boolean {
  if (!DEMO_SAFE_MODE_ENABLED) return true;
  return (
    input.coverageAssessment === "SPARSE" || input.newUrlsFromPass1 < 5 || input.uniqueDomains < 8
  );
}

export function demoCap<T>(value: T, capped: T): T {
  return DEMO_SAFE_MODE_ENABLED ? capped : value;
}
