-- Phase P0-A, item 1: immutable per-scan-run observation membership.
--
-- Problem: scan_hits.scan_id gets overwritten to the most recent scan to
-- rediscover a hit (see persistScanCore's upsert in src/lib/scans.functions.ts),
-- so it cannot answer "what did scan run X actually see" once a hit is
-- rediscovered by a later scan. Every existing FK into finding data
-- (evidence_item_reviews.scan_hit_id, evidence_objects.scan_hit_id,
-- enforcement_requests.scan_hit_id, case_findings.scan_hit_id,
-- enforcement_cases.scan_hit_id, etc.) keys off the stable scan_hits.id PK,
-- never scan_hits.scan_id, so this table is purely additive and does not
-- require touching any existing FK, column, or row.
--
-- This table is the authoritative, append-only record of per-scan-run
-- membership and classification (NEW / PREVIOUSLY_KNOWN / CHANGED /
-- RESOLVED_OR_UNAVAILABLE), independent of what scan_hits.scan_id currently
-- says. `snapshot` freezes the report-relevant fields as of the scan that
-- produced the observation, so a later reclassification of the underlying
-- scan_hits row can never silently alter what an already-generated report
-- shows.
--
-- Rollback: drop table if exists public.scan_hit_observations;
-- (safe — nothing outside this migration and its accompanying application
-- code references this table)

create table if not exists public.scan_hit_observations (
  id uuid primary key default gen_random_uuid(),
  scan_id uuid not null references public.scans(id) on delete cascade,
  scan_hit_id uuid not null references public.scan_hits(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  observation_status text not null check (
    observation_status in ('NEW', 'PREVIOUSLY_KNOWN', 'CHANGED', 'RESOLVED_OR_UNAVAILABLE')
  ),
  snapshot jsonb not null default '{}',
  created_at timestamptz not null default now(),
  unique (scan_id, scan_hit_id)
);

create index if not exists idx_scan_hit_observations_scan
  on public.scan_hit_observations (scan_id);

create index if not exists idx_scan_hit_observations_hit
  on public.scan_hit_observations (scan_hit_id, created_at desc);

create index if not exists idx_scan_hit_observations_user
  on public.scan_hit_observations (user_id, created_at desc);

alter table public.scan_hit_observations enable row level security;

create policy "own scan hit observations select"
  on public.scan_hit_observations
  for select
  using (auth.uid() = user_id);

create policy "own scan hit observations insert"
  on public.scan_hit_observations
  for insert
  with check (auth.uid() = user_id);

-- Intentionally no update/delete policy: append-only, matching the existing
-- evidence_chain_of_custody precedent
-- (20260722170000_evidence_review_and_custody.sql). Only the service role
-- (which bypasses RLS) can write via persistScanCore; corrections happen by
-- inserting a new observation row, never by mutating a past one.
