-- Phase P0-A, item 2: link generated_reports to the exact scan run it was
-- built from, and to its storage object, with real column typing instead of
-- the JSONB-only `filters` field the existing deepfake/copyright report
-- generators rely on.
--
-- Purely additive: two new nullable columns, no existing column, row, or RLS
-- policy is touched. The backfill below only fills the new columns from data
-- that already exists in `filters` for rows previously written by the
-- deepfake/copyright report generators — it does not alter any existing
-- column or delete/rewrite any row.
--
-- Rollback:
--   alter table public.generated_reports
--     drop column if exists scan_id,
--     drop column if exists storage_key;
-- (safe — nothing read these columns before this migration)

alter table public.generated_reports
  add column if not exists scan_id uuid references public.scans(id) on delete set null,
  add column if not exists storage_key text;

-- Non-destructive backfill from filters JSONB (deepfake/copyright reports
-- already stored these there). Guards the cast so a non-UUID value in an
-- unrelated report's filters JSON can't fail the migration.
update public.generated_reports
set scan_id = (filters ->> 'scan_id')::uuid
where scan_id is null
  and filters ? 'scan_id'
  and (filters ->> 'scan_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

update public.generated_reports
set storage_key = filters ->> 'storage_key'
where storage_key is null
  and filters ? 'storage_key';

create index if not exists idx_generated_reports_scan on public.generated_reports (scan_id);
