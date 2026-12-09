-- Eterna Waitlist / Early Access System.
--
-- Fully additive: no existing table, RLS policy, or column is touched.
-- All three tables below have RLS enabled with NO policies granted to
-- `anon` or `authenticated` — every read/write goes through server
-- functions using either the service-role client (public join, public
-- counter, CSV import) or an admin-role-checked path (admin dashboard).
-- This is a deliberate choice: it makes "never expose emails/phones
-- publicly" true by construction, since no client-side Supabase call can
-- reach these rows regardless of what the app code does.

CREATE TABLE IF NOT EXISTS public.waitlist_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  waitlist_number INTEGER GENERATED ALWAYS AS IDENTITY (START WITH 1) UNIQUE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  country_code TEXT DEFAULT '+91',
  source TEXT NOT NULL DEFAULT 'WEBSITE'
    CHECK (source IN ('EVENT', 'WEBSITE', 'REFERRAL', 'CAMPAIGN', 'MANUAL', 'OTHER')),
  source_event TEXT,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status TEXT NOT NULL DEFAULT 'WAITLISTED'
    CHECK (status IN (
      'WAITLISTED', 'VERIFICATION_PENDING', 'VERIFIED', 'PRIORITY_ACCESS',
      'INVITED', 'ONBOARDING', 'ACTIVATED', 'DECLINED', 'BOUNCED'
    )),
  email_verified BOOLEAN NOT NULL DEFAULT false,
  phone_verified BOOLEAN NOT NULL DEFAULT false,
  invited_at TIMESTAMPTZ,
  activated_at TIMESTAMPTZ,
  converted_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  referral_code TEXT NOT NULL,
  referred_by_id UUID REFERENCES public.waitlist_members(id) ON DELETE SET NULL,
  referral_count INTEGER NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  ip_address TEXT,
  user_agent TEXT,
  consent_marketing BOOLEAN NOT NULL DEFAULT false,
  consent_version TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS waitlist_members_email_idx ON public.waitlist_members (email);
CREATE UNIQUE INDEX IF NOT EXISTS waitlist_members_phone_idx ON public.waitlist_members (phone) WHERE phone IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS waitlist_members_referral_code_idx ON public.waitlist_members (referral_code);
CREATE INDEX IF NOT EXISTS waitlist_members_status_idx ON public.waitlist_members (status);
CREATE INDEX IF NOT EXISTS waitlist_members_source_idx ON public.waitlist_members (source);
CREATE INDEX IF NOT EXISTS waitlist_members_joined_at_idx ON public.waitlist_members (joined_at);
CREATE INDEX IF NOT EXISTS waitlist_members_referred_by_idx ON public.waitlist_members (referred_by_id);
CREATE INDEX IF NOT EXISTS waitlist_members_ip_joined_idx ON public.waitlist_members (ip_address, joined_at);

DROP TRIGGER IF EXISTS set_waitlist_members_updated_at ON public.waitlist_members;
CREATE TRIGGER set_waitlist_members_updated_at
  BEFORE UPDATE ON public.waitlist_members
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Keeps referral_count consistent no matter which code path inserts rows
-- (public join, admin manual add, or bulk CSV import) — centralizing this
-- avoids reimplementing the increment in three different places.
CREATE OR REPLACE FUNCTION public.bump_waitlist_referral_count()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.referred_by_id IS NOT NULL THEN
    UPDATE public.waitlist_members
      SET referral_count = referral_count + 1
      WHERE id = NEW.referred_by_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS waitlist_members_referral_count_trg ON public.waitlist_members;
CREATE TRIGGER waitlist_members_referral_count_trg
  AFTER INSERT ON public.waitlist_members
  FOR EACH ROW EXECUTE FUNCTION public.bump_waitlist_referral_count();

ALTER TABLE public.waitlist_members ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.waitlist_members TO service_role;
-- No anon/authenticated grants or policies — access is server-function-only.

CREATE TABLE IF NOT EXISTS public.waitlist_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID REFERENCES public.waitlist_members(id) ON DELETE SET NULL,
  actor_id UUID,
  action TEXT NOT NULL,
  payload JSONB,
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS waitlist_audit_log_member_idx ON public.waitlist_audit_log (member_id);
CREATE INDEX IF NOT EXISTS waitlist_audit_log_created_idx ON public.waitlist_audit_log (created_at);

ALTER TABLE public.waitlist_audit_log ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.waitlist_audit_log TO service_role;

-- status lifecycle: PREVIEWED (counted, nothing written yet) -> IMPORTING
-- (batch runner is actively inserting) -> COMPLETED, or FAILED if a batch
-- call hit an unrecoverable error (still resumable from last_processed_offset
-- via the same batch-runner function — FAILED is not a dead end).
CREATE TABLE IF NOT EXISTS public.waitlist_import_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID NOT NULL,
  filename TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'EVENT',
  source_event TEXT,
  status TEXT NOT NULL DEFAULT 'PREVIEWED'
    CHECK (status IN ('PREVIEWED', 'IMPORTING', 'COMPLETED', 'FAILED')),
  -- Preview-time counts (computed once, frozen).
  total_records INTEGER NOT NULL DEFAULT 0,
  new_records INTEGER NOT NULL DEFAULT 0,
  duplicate_records INTEGER NOT NULL DEFAULT 0,
  invalid_email_records INTEGER NOT NULL DEFAULT 0,
  invalid_phone_records INTEGER NOT NULL DEFAULT 0,
  invalid_records INTEGER NOT NULL DEFAULT 0,
  -- The preview-computed, timestamp-ordered list of rows still to insert
  -- (full_name/email/phone/country_code/joined_at only — no ids). Frozen at
  -- preview time so batch offsets stay meaningful across many calls; never
  -- sent to the browser, only read back server-side by the batch runner.
  new_rows JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- Live progress, updated once per batch call as the import runs.
  processed_records INTEGER NOT NULL DEFAULT 0,
  imported_records INTEGER NOT NULL DEFAULT 0,
  failed_records INTEGER NOT NULL DEFAULT 0,
  last_processed_offset INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at TIMESTAMPTZ
);

ALTER TABLE public.waitlist_import_batches ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.waitlist_import_batches TO service_role;

-- Private bucket for admin CSV uploads. Never public; RLS below restricts
-- storage.objects access under this bucket to admins only.
INSERT INTO storage.buckets (id, name, public)
VALUES ('waitlist-imports', 'waitlist-imports', false)
ON CONFLICT (id) DO NOTHING;

DO $$ BEGIN
  CREATE POLICY "Admins manage waitlist import files" ON storage.objects FOR ALL
    TO authenticated
    USING (bucket_id = 'waitlist-imports' AND public.has_role(auth.uid(), 'admin'))
    WITH CHECK (bucket_id = 'waitlist-imports' AND public.has_role(auth.uid(), 'admin'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ============ VERIFICATION QUERIES (read-only, run after applying) ============
-- SELECT table_name FROM information_schema.tables WHERE table_schema='public'
-- AND table_name IN ('waitlist_members','waitlist_audit_log','waitlist_import_batches');
--
-- Confirm no existing table was touched:
-- SELECT count(*) FROM public.client_profiles;       -- unchanged from before
-- SELECT count(*) FROM public.partner_applications;  -- unchanged from before
