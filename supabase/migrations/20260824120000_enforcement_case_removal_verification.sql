-- Phase P0-A, item 3: persist verified removal outcomes.
--
-- VerificationEngine.verifyTarget() (src/lib/enforcement/verification-engine.ts)
-- already runs a real, skeptical re-check of the target URL and already
-- writes its full evidence object into enforcement_cases.verification_details
-- (jsonb) and enforcement_events.metadata on every AUTO_ENFORCEMENT_STATUS_CHECK
-- job (handleStatusCheckJob, src/lib/enforcement/worker.ts) — but there was no
-- typed, queryable "was this actually verified removed" field. This migration
-- adds that, purely additively.
--
-- verification_checked_at is intentionally NOT a new column: the existing
-- last_verification_at column already serves that purpose and is already
-- written on every check.
--
-- Rollback:
--   alter table public.enforcement_cases
--     drop column if exists removal_verified,
--     drop column if exists removed_at,
--     drop column if exists verification_method,
--     drop column if exists verification_http_status;
-- (safe — purely additive, no existing column/row/policy touched)

alter table public.enforcement_cases
  add column if not exists removal_verified boolean,
  add column if not exists removed_at timestamptz,
  add column if not exists verification_method text,
  add column if not exists verification_http_status integer;

-- Non-destructive backfill from the existing `status` column for cases that
-- already reached a terminal state before this migration shipped. Only the
-- new columns are populated; no existing column or row is altered.
update public.enforcement_cases
set removal_verified = true,
    removed_at = coalesce(removed_at, last_verification_at, updated_at),
    verification_method = 'BACKFILL_FROM_STATUS'
where removal_verified is null
  and status = 'SOURCE_REMOVED';

update public.enforcement_cases
set removal_verified = false
where removal_verified is null
  and status = 'STILL_LIVE';
