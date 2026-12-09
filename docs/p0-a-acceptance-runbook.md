# Phase P0-A — Deployment & Acceptance Runbook

Run this against staging first. Nothing here should be run against production
until staging passes. All three migrations are additive-only with rollback
instructions in their own file headers.

## 0. Pre-flight

```bash
git log --oneline -5
git status
```
Confirm you're on the branch with this session's P0-A changes and no
surprise uncommitted files from elsewhere.

## 1. Apply migrations, in order

```
supabase/migrations/20260824100000_scan_hit_observations.sql
supabase/migrations/20260824110000_generated_reports_scan_link.sql
supabase/migrations/20260824120000_enforcement_case_removal_verification.sql
```

Apply via your normal deploy pipeline (`supabase db push`, or however this
project promotes migrations). After applying, sanity-check in the DB:

```sql
select count(*) from scan_hit_observations; -- should succeed, 0 rows on a fresh apply
select column_name from information_schema.columns
  where table_name = 'generated_reports' and column_name in ('scan_id','storage_key');
select column_name from information_schema.columns
  where table_name = 'enforcement_cases'
  and column_name in ('removal_verified','removed_at','verification_method','verification_http_status');
```
All three checks should return rows/columns with no errors.

## 2. Regenerate real Supabase types

`src/integrations/supabase/types.ts` was hand-edited by me to keep local
`tsc` green — it is **not authoritative**. Replace it:

```bash
supabase gen types typescript --project-id <your-project-ref> > src/integrations/supabase/types.ts
```

Then re-run:
```bash
npx tsc --noEmit -p tsconfig.json
```
Should be clean (aside from the pre-existing unrelated `vitest` error in
`src/lib/reputation/evidence-classifier.test.ts`, not part of this work).

## 3. Item 1 — immutable scan-run history

1. Run a real Reputation/Web Scan for one test account (**Scan Run A**).
2. Query: `select scan_id, observation_status, count(*) from scan_hit_observations where scan_id = '<A>' group by 1,2;` — expect rows, mostly `NEW` on a first-ever scan for that query.
3. Re-run the same scan/query for the same account (**Scan Run B**) — no new URLs, same content.
4. Confirm:
   - `select observation_status, count(*) from scan_hit_observations where scan_id = '<B>' group by 1;` → mostly `PREVIOUSLY_KNOWN`.
   - `select * from scan_hit_observations where scan_id = '<A>';` returns **the exact same rows as step 2** — Scan A must not have changed.
5. Now change one thing that would affect classification (e.g. re-scan after a finding's severity would plausibly differ, or simulate by editing test data) and confirm at least one `CHANGED` row appears in Scan B's observations.
6. Drop one URL from the query results between scans (or pick a query where a prior finding won't recur) and confirm a `RESOLVED_OR_UNAVAILABLE` row appears in Scan B for that hit, scoped to Scan B's `scan_id`.
7. In the UI: `/threat-radar`, select Scan A from the dropdown — confirm it still lists its original hits, not today's live state.

## 4. Item 2 — persistent report

1. Immediately after a scan completes (step 3.1), check:
   ```sql
   select id, kind, status, scan_id, storage_key, findings_count from generated_reports
   where kind = 'Reputation Web Scan Report' order by created_at desc limit 5;
   ```
   Expect a `Ready` row with `scan_id` matching the scan and a non-null `storage_key` — created automatically, no button pressed.
2. In `/scan`, after a scan completes, click **View Report** — should open a PDF (not a client-side re-render — it's the same S3 object every time).
3. Click it twice — confirm the server log / `generateAndStoreWebScanReport` does **not** re-render (it should reuse the existing `Ready` row for that `scan_id`).
4. In `/reports`, confirm the new report row shows a working **Download** button (not the old dead `pdf_url` link).

## 5. Item 3 — removal verification persistence

This depends on having a real `enforcement_cases` row that's already `SUBMITTED` with pending `AUTO_ENFORCEMENT_STATUS_CHECK` jobs (created automatically 6h/24h/72h/7d after submission — see `worker.ts`'s `handleSubmissionJob`). Options:
- Wait for a real one to come due naturally, or
- Manually insert a due `AUTO_ENFORCEMENT_STATUS_CHECK` job against a real (non-fabricated) case's `id` with `scheduled_at` in the past, then trigger `/api/public/hooks/enforcement-worker` once (with the correct bearer secret).

Verify:
```sql
select id, target_url, status, removal_verified, removed_at, verification_method, verification_http_status, last_verification_at
from enforcement_cases where id = '<case_id>';
```
- If the target URL is genuinely gone (404/410): `removal_verified = true`, `removed_at` set.
- If the target URL returns 401/403, or the request fails outright: `removal_verified` must **not** become `true`. Point a test case at a URL you know returns 403 (or is unreachable) to prove this directly.
- Run the check twice on an already-removed case: `removed_at` must not change between runs (first-confirmation timestamp only).

## 6. Item 4 — text-only identity can't auto-enforce

Find or create (via real discovery, not fabricated) a deepfake finding where the subject's full name appears in two text fields (e.g. title + URL) but no face match occurred. Confirm:
```sql
select finding_classification, takedown_recommended from deepfake_findings where id = '<finding_id>';
```
Expect `finding_classification = 'PROBABLE_DEEPFAKE'` and `takedown_recommended = false` — even though the same finding would previously have been `VERIFIED_DEEPFAKE`/`true`. Confirm no `enforcement_cases` row was created from it via the auto-enforcement path.

## 7. Item 5 — face-filter

No new observable UI signal here — this fixed a latent bug in `scan-pipeline.server.ts`/`manual-evidence.server.ts` where "couldn't check" was silently counted as "matched." Confirming it requires either the unit test (`npx tsx --test src/lib/deepfake/face-filter.test.ts` — should already pass) or watching a real Deepfake Intelligence scan where an image fails to load/compare and confirming it lands in a `needs_review`/error path rather than being silently treated as a positive match in `hiveCandidates`.

## 8. Item 6 — fabricated evidence removed

```bash
grep -rn "sarayu-demo\|SarayuDemoScanSequence\|sarayu-supplied-report" src
```
Should return nothing. Confirm `/deepfake-intel` and any PDF-download routes no longer reference the deleted files (build succeeding already proves this, but worth a manual click-through).

## 9. Item 7 — demo-safe-mode visibility

Visit `/admin/diagnostics` as an admin — confirm the new "Web Scan — Demo Safe Mode" card renders and correctly reflects your actual `DEMO_SAFE_MODE` env var. If it shows **"On in production"**, that's the thing to make an explicit call on (leave it — accepting the coverage/reliability tradeoff — or set `DEMO_SAFE_MODE=false` once you're ready to risk longer-running scans against the hosted timeout).

## 10. Regression

```bash
npm run test:protection-orchestration
npm run test:auto-enforcement
npm run test:evidence
npx eslint src/lib/scans.functions.ts src/lib/scan-report.server.ts src/lib/scan-report.functions.ts \
  src/lib/enforcement/worker.ts src/lib/deepfake/target-identity.ts src/lib/deepfake/face-filter.server.ts \
  src/routes/_app.scan.tsx src/routes/_app.reports.tsx src/routes/_app.threat-radar.tsx src/routes/_app.admin.diagnostics.tsx
```

Report back whatever fails or looks wrong at any step — I'll fix from there rather than guessing.
