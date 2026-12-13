-- 040_synastry.sql
-- Classical BaZi Synastry ("合盘") persistence layer:
-- - `synastry_partner_slots`: anti-abuse 1st-partner-free slot binding & member unlock tracking
-- - `synastry_reports`: 5-section deep report recoverable lease state machine (NO terminal 'failed')
-- - `synastry_monthly_windows`: active solar-term monthly timing recoverable lease cache (NO terminal 'failed')
-- - `synastry_follow_ups`: idempotent relational Q&A memory stream with 1 free lifetime trial & daily member cap
-- - Additive synastry entitlement flags on `get_content_access` (`base_membership_v1`, preserving `039` fields)
-- - `content_renditions` & `claim_content_rendition` extension for `'synastry_report'`, `'synastry_monthly'`, `'synastry_follow_up'`

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. `synastry_partner_slots` table (1st partner free, anti-delete-farming)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.synastry_partner_slots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  partner_profile_id UUID NOT NULL REFERENCES public.bazi_profiles(id) ON DELETE CASCADE,
  slot_index INTEGER NOT NULL CHECK (slot_index >= 1),
  is_free_slot BOOLEAN NOT NULL DEFAULT false,
  first_unlocked_as_member BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT synastry_partner_slots_unique_user_partner UNIQUE (user_id, partner_profile_id),
  CONSTRAINT synastry_partner_slots_unique_user_slot_index UNIQUE (user_id, slot_index),
  CONSTRAINT synastry_partner_slots_free_slot_shape CHECK (
    (is_free_slot = true AND slot_index = 1)
    OR is_free_slot = false
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_synastry_single_free_slot
  ON public.synastry_partner_slots (user_id)
  WHERE is_free_slot = true;

CREATE INDEX IF NOT EXISTS idx_synastry_partner_slots_user_slot
  ON public.synastry_partner_slots (user_id, slot_index ASC);

CREATE OR REPLACE FUNCTION public.protect_synastry_partner_slot_identity()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.partner_profile_id IS DISTINCT FROM OLD.partner_profile_id
     OR NEW.slot_index IS DISTINCT FROM OLD.slot_index
     OR NEW.is_free_slot IS DISTINCT FROM OLD.is_free_slot THEN
    RAISE EXCEPTION 'Synastry partner slot identity and free-slot binding are immutable'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.first_unlocked_as_member = true AND NEW.first_unlocked_as_member = false THEN
    RAISE EXCEPTION 'Synastry partner slot member unlock marker cannot be downgraded'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_synastry_partner_slot_identity_trigger ON public.synastry_partner_slots;
CREATE TRIGGER protect_synastry_partner_slot_identity_trigger
  BEFORE UPDATE ON public.synastry_partner_slots
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_synastry_partner_slot_identity();

ALTER TABLE public.synastry_partner_slots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS synastry_partner_slots_select_own ON public.synastry_partner_slots;
CREATE POLICY synastry_partner_slots_select_own
  ON public.synastry_partner_slots
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

REVOKE ALL ON TABLE public.synastry_partner_slots FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.synastry_partner_slots TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. `synastry_reports` table (NO terminal 'failed' state!)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.synastry_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  self_profile_id UUID NOT NULL REFERENCES public.bazi_profiles(id) ON DELETE CASCADE,
  partner_profile_id UUID NOT NULL REFERENCES public.bazi_profiles(id) ON DELETE CASCADE,
  context TEXT NOT NULL CHECK (context IN ('crush', 'dating', 'marriage', 'business', 'close_friend')),
  input_hash TEXT NOT NULL CHECK (length(btrim(input_hash)) BETWEEN 16 AND 128),
  engine_version TEXT NOT NULL DEFAULT 'synastry_engine_v1' CHECK (length(btrim(engine_version)) BETWEEN 2 AND 64),
  source_locale TEXT NOT NULL DEFAULT 'zh-Hans' CHECK (source_locale IN ('zh-Hans', 'en')),
  status TEXT NOT NULL CHECK (status IN ('generating', 'retry_wait', 'ready')),
  lease_token UUID,
  lease_epoch BIGINT NOT NULL DEFAULT 1 CHECK (lease_epoch >= 1),
  attempt_count INTEGER NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  lease_expires_at TIMESTAMPTZ,
  next_retry_at TIMESTAMPTZ,
  last_error TEXT,
  facts_snapshot JSONB,
  report_content JSONB,
  prompt_version TEXT,
  model_used TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  ready_at TIMESTAMPTZ,
  CONSTRAINT synastry_reports_distinct_profiles CHECK (self_profile_id <> partner_profile_id),
  CONSTRAINT synastry_reports_unique_identity UNIQUE (user_id, self_profile_id, partner_profile_id, context, input_hash),
  CONSTRAINT synastry_reports_status_shape CHECK (
    (status = 'generating' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL AND next_retry_at IS NULL AND report_content IS NULL AND ready_at IS NULL)
    OR (status = 'retry_wait' AND lease_token IS NULL AND lease_expires_at IS NULL AND next_retry_at IS NOT NULL AND report_content IS NULL AND ready_at IS NULL)
    OR (status = 'ready' AND lease_token IS NULL AND lease_expires_at IS NULL AND next_retry_at IS NULL AND report_content IS NOT NULL AND ready_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_synastry_reports_user_pair_ready
  ON public.synastry_reports (user_id, self_profile_id, partner_profile_id, context, ready_at DESC)
  WHERE status = 'ready';

CREATE INDEX IF NOT EXISTS idx_synastry_reports_user_partner_ready
  ON public.synastry_reports (user_id, partner_profile_id, ready_at DESC)
  WHERE status = 'ready';

CREATE INDEX IF NOT EXISTS idx_synastry_reports_user_pair_created
  ON public.synastry_reports (user_id, self_profile_id, partner_profile_id, context, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_synastry_reports_active_generating
  ON public.synastry_reports (status, lease_expires_at)
  WHERE status = 'generating';

CREATE OR REPLACE FUNCTION public.protect_ready_synastry_report()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.status = 'ready' THEN
    RAISE EXCEPTION 'READY synastry reports and report_content are immutable'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.self_profile_id IS DISTINCT FROM OLD.self_profile_id
     OR NEW.partner_profile_id IS DISTINCT FROM OLD.partner_profile_id
     OR NEW.context IS DISTINCT FROM OLD.context
     OR NEW.input_hash IS DISTINCT FROM OLD.input_hash
     OR NEW.engine_version IS DISTINCT FROM OLD.engine_version
     OR NEW.source_locale IS DISTINCT FROM OLD.source_locale THEN
    RAISE EXCEPTION 'Synastry report identity is immutable'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status = 'generating'
     AND NEW.status NOT IN ('generating', 'retry_wait', 'ready') THEN
    RAISE EXCEPTION 'Invalid synastry report transition: % -> %', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;

  IF OLD.status = 'retry_wait'
     AND NEW.status NOT IN ('generating', 'retry_wait') THEN
    RAISE EXCEPTION 'Invalid synastry report transition: % -> %', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_ready_synastry_report_trigger ON public.synastry_reports;
CREATE TRIGGER protect_ready_synastry_report_trigger
  BEFORE UPDATE ON public.synastry_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_ready_synastry_report();

ALTER TABLE public.synastry_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS synastry_reports_select_own ON public.synastry_reports;
CREATE POLICY synastry_reports_select_own
  ON public.synastry_reports
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

REVOKE ALL ON TABLE public.synastry_reports FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.synastry_reports TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. `synastry_monthly_windows` table (NO terminal 'failed' state!)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.synastry_monthly_windows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  self_profile_id UUID NOT NULL REFERENCES public.bazi_profiles(id) ON DELETE CASCADE,
  partner_profile_id UUID NOT NULL REFERENCES public.bazi_profiles(id) ON DELETE CASCADE,
  context TEXT NOT NULL CHECK (context IN ('crush', 'dating', 'marriage', 'business', 'close_friend')),
  liuyue_key TEXT NOT NULL CHECK (length(btrim(liuyue_key)) BETWEEN 4 AND 32),
  input_hash TEXT NOT NULL CHECK (length(btrim(input_hash)) BETWEEN 16 AND 128),
  engine_version TEXT NOT NULL DEFAULT 'synastry_engine_v1' CHECK (length(btrim(engine_version)) BETWEEN 2 AND 64),
  source_locale TEXT NOT NULL DEFAULT 'zh-Hans' CHECK (source_locale IN ('zh-Hans', 'en')),
  status TEXT NOT NULL CHECK (status IN ('generating', 'retry_wait', 'ready')),
  lease_token UUID,
  lease_epoch BIGINT NOT NULL DEFAULT 1 CHECK (lease_epoch >= 1),
  attempt_count INTEGER NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  lease_expires_at TIMESTAMPTZ,
  next_retry_at TIMESTAMPTZ,
  last_error TEXT,
  facts_snapshot JSONB,
  monthly_content JSONB,
  prompt_version TEXT,
  model_used TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  ready_at TIMESTAMPTZ,
  CONSTRAINT synastry_monthly_windows_distinct_profiles CHECK (self_profile_id <> partner_profile_id),
  CONSTRAINT synastry_monthly_windows_unique_identity UNIQUE (user_id, self_profile_id, partner_profile_id, context, liuyue_key, input_hash),
  CONSTRAINT synastry_monthly_windows_status_shape CHECK (
    (status = 'generating' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL AND next_retry_at IS NULL AND monthly_content IS NULL AND ready_at IS NULL)
    OR (status = 'retry_wait' AND lease_token IS NULL AND lease_expires_at IS NULL AND next_retry_at IS NOT NULL AND monthly_content IS NULL AND ready_at IS NULL)
    OR (status = 'ready' AND lease_token IS NULL AND lease_expires_at IS NULL AND next_retry_at IS NULL AND monthly_content IS NOT NULL AND ready_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_synastry_monthly_user_pair_ready
  ON public.synastry_monthly_windows (user_id, self_profile_id, partner_profile_id, context, liuyue_key, ready_at DESC)
  WHERE status = 'ready';

CREATE INDEX IF NOT EXISTS idx_synastry_monthly_user_pair_created
  ON public.synastry_monthly_windows (user_id, self_profile_id, partner_profile_id, context, liuyue_key, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_synastry_monthly_active_generating
  ON public.synastry_monthly_windows (status, lease_expires_at)
  WHERE status = 'generating';

CREATE OR REPLACE FUNCTION public.protect_ready_synastry_monthly_window()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.status = 'ready' THEN
    RAISE EXCEPTION 'READY synastry monthly windows and monthly_content are immutable'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.self_profile_id IS DISTINCT FROM OLD.self_profile_id
     OR NEW.partner_profile_id IS DISTINCT FROM OLD.partner_profile_id
     OR NEW.context IS DISTINCT FROM OLD.context
     OR NEW.liuyue_key IS DISTINCT FROM OLD.liuyue_key
     OR NEW.input_hash IS DISTINCT FROM OLD.input_hash
     OR NEW.engine_version IS DISTINCT FROM OLD.engine_version
     OR NEW.source_locale IS DISTINCT FROM OLD.source_locale THEN
    RAISE EXCEPTION 'Synastry monthly window identity is immutable'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status = 'generating'
     AND NEW.status NOT IN ('generating', 'retry_wait', 'ready') THEN
    RAISE EXCEPTION 'Invalid synastry monthly window transition: % -> %', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;

  IF OLD.status = 'retry_wait'
     AND NEW.status NOT IN ('generating', 'retry_wait') THEN
    RAISE EXCEPTION 'Invalid synastry monthly window transition: % -> %', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_ready_synastry_monthly_window_trigger ON public.synastry_monthly_windows;
CREATE TRIGGER protect_ready_synastry_monthly_window_trigger
  BEFORE UPDATE ON public.synastry_monthly_windows
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_ready_synastry_monthly_window();

ALTER TABLE public.synastry_monthly_windows ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS synastry_monthly_windows_select_own ON public.synastry_monthly_windows;
CREATE POLICY synastry_monthly_windows_select_own
  ON public.synastry_monthly_windows
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

REVOKE ALL ON TABLE public.synastry_monthly_windows FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.synastry_monthly_windows TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. `synastry_follow_ups` table (idempotent Q&A memory, NO terminal 'failed')
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.synastry_follow_ups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  report_id UUID REFERENCES public.synastry_reports(id) ON DELETE SET NULL,
  self_profile_id UUID NOT NULL REFERENCES public.bazi_profiles(id) ON DELETE CASCADE,
  partner_profile_id UUID NOT NULL REFERENCES public.bazi_profiles(id) ON DELETE CASCADE,
  context TEXT NOT NULL CHECK (context IN ('crush', 'dating', 'marriage', 'business', 'close_friend')),
  client_request_id UUID NOT NULL,
  parent_follow_up_id UUID REFERENCES public.synastry_follow_ups(id) ON DELETE SET NULL,
  suggested_index SMALLINT CHECK (suggested_index IS NULL OR suggested_index IN (0, 1)),
  question TEXT NOT NULL CHECK (char_length(btrim(question)) BETWEEN 2 AND 240),
  source_locale TEXT NOT NULL DEFAULT 'zh-Hans' CHECK (source_locale IN ('zh-Hans', 'en')),
  is_free_trial BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL CHECK (status IN ('generating', 'retry_wait', 'ready')),
  lease_token UUID,
  lease_epoch BIGINT NOT NULL DEFAULT 1 CHECK (lease_epoch >= 1),
  attempt_count INTEGER NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  lease_expires_at TIMESTAMPTZ,
  next_retry_at TIMESTAMPTZ,
  last_error TEXT,
  answer_content JSONB,
  prompt_version TEXT,
  model_used TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  ready_at TIMESTAMPTZ,
  CONSTRAINT synastry_follow_ups_distinct_profiles CHECK (self_profile_id <> partner_profile_id),
  CONSTRAINT synastry_follow_ups_unique_client_request UNIQUE (user_id, client_request_id),
  CONSTRAINT synastry_follow_ups_status_shape CHECK (
    (status = 'generating' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL AND next_retry_at IS NULL AND answer_content IS NULL AND ready_at IS NULL)
    OR (status = 'retry_wait' AND lease_token IS NULL AND lease_expires_at IS NULL AND next_retry_at IS NOT NULL AND answer_content IS NULL AND ready_at IS NULL)
    OR (status = 'ready' AND lease_token IS NULL AND lease_expires_at IS NULL AND next_retry_at IS NULL AND answer_content IS NOT NULL AND ready_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_synastry_follow_ups_user_pair_ready
  ON public.synastry_follow_ups (user_id, self_profile_id, partner_profile_id, context, created_at DESC)
  WHERE status = 'ready';

CREATE INDEX IF NOT EXISTS idx_synastry_follow_ups_user_free_trial
  ON public.synastry_follow_ups (user_id, status, lease_expires_at)
  WHERE is_free_trial = true;

CREATE INDEX IF NOT EXISTS idx_synastry_follow_ups_user_created
  ON public.synastry_follow_ups (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_synastry_follow_ups_active_generating
  ON public.synastry_follow_ups (status, lease_expires_at)
  WHERE status = 'generating';

CREATE OR REPLACE FUNCTION public.protect_ready_synastry_follow_up()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.status = 'ready' THEN
    -- Allow FK ON DELETE SET NULL on `report_id` / `parent_follow_up_id` only while
    -- preserving `answer_content`, `question`, `status`, `ready_at`, and all identity columns.
    IF (NEW.report_id IS NULL OR NEW.report_id = OLD.report_id)
       AND (NEW.parent_follow_up_id IS NULL OR NEW.parent_follow_up_id = OLD.parent_follow_up_id)
       AND (to_jsonb(NEW) - 'report_id' - 'parent_follow_up_id' - 'updated_at')
         = (to_jsonb(OLD) - 'report_id' - 'parent_follow_up_id' - 'updated_at') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'READY synastry follow-ups and answer_content are immutable'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.self_profile_id IS DISTINCT FROM OLD.self_profile_id
     OR NEW.partner_profile_id IS DISTINCT FROM OLD.partner_profile_id
     OR NEW.context IS DISTINCT FROM OLD.context
     OR NEW.client_request_id IS DISTINCT FROM OLD.client_request_id
     OR NEW.question IS DISTINCT FROM OLD.question
     OR NEW.source_locale IS DISTINCT FROM OLD.source_locale THEN
    RAISE EXCEPTION 'Synastry follow-up identity is immutable'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status = 'generating'
     AND NEW.status NOT IN ('generating', 'retry_wait', 'ready') THEN
    RAISE EXCEPTION 'Invalid synastry follow-up transition: % -> %', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;

  IF OLD.status = 'retry_wait'
     AND NEW.status NOT IN ('generating', 'retry_wait') THEN
    RAISE EXCEPTION 'Invalid synastry follow-up transition: % -> %', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_ready_synastry_follow_up_trigger ON public.synastry_follow_ups;
CREATE TRIGGER protect_ready_synastry_follow_up_trigger
  BEFORE UPDATE ON public.synastry_follow_ups
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_ready_synastry_follow_up();

ALTER TABLE public.synastry_follow_ups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS synastry_follow_ups_select_own ON public.synastry_follow_ups;
CREATE POLICY synastry_follow_ups_select_own
  ON public.synastry_follow_ups
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

REVOKE ALL ON TABLE public.synastry_follow_ups FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.synastry_follow_ups TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Atomic Partner Slot RPC (`resolve_synastry_partner_slot`)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.resolve_synastry_partner_slot(
  p_user_id UUID,
  p_partner_profile_id UUID,
  p_allow_sandbox BOOLEAN DEFAULT false
)
RETURNS TABLE (
  allowed BOOLEAN,
  slot_index INTEGER,
  is_free_slot BOOLEAN,
  has_existing_ready BOOLEAN,
  gate_reason TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_slot public.synastry_partner_slots%ROWTYPE;
  v_has_free_slot BOOLEAN := false;
  v_max_slot INTEGER := 0;
  v_has_existing_ready BOOLEAN := false;
  v_member_until TIMESTAMPTZ;
  v_is_member BOOLEAN := false;
  v_next_index INTEGER := 1;
BEGIN
  IF p_user_id IS NULL OR p_partner_profile_id IS NULL THEN
    RAISE EXCEPTION 'invalid synastry partner slot parameters'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
  FROM public.bazi_profiles AS profile
  WHERE profile.id = p_partner_profile_id
    AND profile.owner_user_id = p_user_id
    AND profile.is_owner = false
    AND profile.deleted_at IS NULL
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Partner profile is not owned by user or is owner profile'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(concat_ws('|', 'synastry-partner-slot', p_user_id::TEXT), 0)
  );
  v_now := clock_timestamp();

  PERFORM 1
  FROM public.synastry_partner_slots AS s
  WHERE s.user_id = p_user_id
  FOR UPDATE;

  SELECT EXISTS (
    SELECT 1
    FROM public.synastry_reports AS r
    WHERE r.user_id = p_user_id
      AND r.partner_profile_id = p_partner_profile_id
      AND r.status = 'ready'
      AND r.report_content IS NOT NULL
  ) INTO v_has_existing_ready;

  v_member_until := public.content_member_until(p_user_id, COALESCE(p_allow_sandbox, false), v_now);
  v_is_member := COALESCE(v_member_until > v_now, false);

  SELECT s.*
  INTO v_slot
  FROM public.synastry_partner_slots AS s
  WHERE s.user_id = p_user_id
    AND s.partner_profile_id = p_partner_profile_id
  LIMIT 1;

  IF v_slot.id IS NOT NULL THEN
    IF v_slot.is_free_slot OR v_slot.first_unlocked_as_member OR v_is_member OR v_has_existing_ready THEN
      RETURN QUERY SELECT
        true,
        v_slot.slot_index,
        v_slot.is_free_slot,
        v_has_existing_ready,
        NULL::TEXT;
      RETURN;
    END IF;

    RETURN QUERY SELECT
      false,
      v_slot.slot_index,
      v_slot.is_free_slot,
      false,
      'SYNASTRY_SECOND_PARTNER_LOCKED'::TEXT;
    RETURN;
  END IF;

  SELECT
    COALESCE(BOOL_OR(s.is_free_slot), false),
    COALESCE(MAX(s.slot_index), 0)
  INTO v_has_free_slot, v_max_slot
  FROM public.synastry_partner_slots AS s
  WHERE s.user_id = p_user_id;

  IF NOT v_has_free_slot AND v_max_slot = 0 THEN
    INSERT INTO public.synastry_partner_slots (
      user_id,
      partner_profile_id,
      slot_index,
      is_free_slot,
      first_unlocked_as_member
    ) VALUES (
      p_user_id,
      p_partner_profile_id,
      1,
      true,
      v_is_member
    )
    RETURNING * INTO v_slot;

    RETURN QUERY SELECT
      true,
      v_slot.slot_index,
      v_slot.is_free_slot,
      v_has_existing_ready,
      NULL::TEXT;
    RETURN;
  END IF;

  v_next_index := GREATEST(v_max_slot, 1) + 1;

  IF v_is_member THEN
    INSERT INTO public.synastry_partner_slots (
      user_id,
      partner_profile_id,
      slot_index,
      is_free_slot,
      first_unlocked_as_member
    ) VALUES (
      p_user_id,
      p_partner_profile_id,
      v_next_index,
      false,
      true
    )
    RETURNING * INTO v_slot;

    RETURN QUERY SELECT
      true,
      v_slot.slot_index,
      v_slot.is_free_slot,
      v_has_existing_ready,
      NULL::TEXT;
    RETURN;
  END IF;

  IF v_has_existing_ready THEN
    RETURN QUERY SELECT
      true,
      v_next_index,
      false,
      true,
      NULL::TEXT;
    RETURN;
  END IF;

  RETURN QUERY SELECT
    false,
    v_next_index,
    false,
    false,
    'SYNASTRY_SECOND_PARTNER_LOCKED'::TEXT;
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Atomic Synastry Report RPCs (`claim` / `finalize` / `mark_retry_wait`)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.claim_synastry_report(
  p_user_id UUID,
  p_self_profile_id UUID,
  p_partner_profile_id UUID,
  p_context TEXT,
  p_input_hash TEXT,
  p_engine_version TEXT DEFAULT 'synastry_engine_v1',
  p_source_locale TEXT DEFAULT 'zh-Hans',
  p_facts_snapshot JSONB DEFAULT NULL,
  p_allow_sandbox BOOLEAN DEFAULT false,
  p_lease_ttl_seconds INTEGER DEFAULT 180,
  p_max_active_generations INTEGER DEFAULT 30
)
RETURNS TABLE (
  claim_outcome TEXT,
  artifact_id UUID,
  artifact_status TEXT,
  claim_lease_token UUID,
  claim_lease_epoch BIGINT,
  claim_lease_expires_at TIMESTAMPTZ,
  claim_next_retry_at TIMESTAMPTZ,
  slot_index INTEGER,
  is_free_slot BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_exact public.synastry_reports%ROWTYPE;
  v_latest_ready public.synastry_reports%ROWTYPE;
  v_active_pair_row public.synastry_reports%ROWTYPE;
  v_slot_allowed BOOLEAN := false;
  v_slot_index INTEGER := 1;
  v_is_free_slot BOOLEAN := false;
  v_has_existing_ready BOOLEAN := false;
  v_gate_reason TEXT;
  v_member_until TIMESTAMPTZ;
  v_is_member BOOLEAN := false;
  v_global_active_count INTEGER := 0;
  v_token UUID;
  v_prev_status TEXT;
BEGIN
  IF p_user_id IS NULL
     OR p_self_profile_id IS NULL
     OR p_partner_profile_id IS NULL
     OR p_self_profile_id = p_partner_profile_id
     OR p_context IS NULL OR p_context NOT IN ('crush', 'dating', 'marriage', 'business', 'close_friend')
     OR p_input_hash IS NULL OR length(btrim(p_input_hash)) NOT BETWEEN 16 AND 128
     OR p_engine_version IS NULL OR length(btrim(p_engine_version)) NOT BETWEEN 2 AND 64
     OR p_source_locale IS NULL OR p_source_locale NOT IN ('zh-Hans', 'en')
     OR p_lease_ttl_seconds IS NULL OR p_lease_ttl_seconds NOT BETWEEN 5 AND 300
     OR p_max_active_generations IS NULL OR p_max_active_generations NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'invalid synastry report claim parameters'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
  FROM public.bazi_profiles AS profile
  WHERE profile.id = p_self_profile_id
    AND profile.owner_user_id = p_user_id
    AND profile.is_owner = true
    AND profile.deleted_at IS NULL
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Self profile must be the user owner profile'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
  FROM public.bazi_profiles AS profile
  WHERE profile.id = p_partner_profile_id
    AND profile.owner_user_id = p_user_id
    AND profile.is_owner = false
    AND profile.deleted_at IS NULL
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Partner profile is not owned by user or is owner profile'
      USING ERRCODE = '42501';
  END IF;

  -- Deterministic lock order: partner-slot lock first, then pair-context report lock.
  SELECT s.allowed, s.slot_index, s.is_free_slot, s.has_existing_ready, s.gate_reason
  INTO v_slot_allowed, v_slot_index, v_is_free_slot, v_has_existing_ready, v_gate_reason
  FROM public.resolve_synastry_partner_slot(p_user_id, p_partner_profile_id, p_allow_sandbox) AS s;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      concat_ws('|', 'synastry-report', p_user_id::TEXT, p_self_profile_id::TEXT, p_partner_profile_id::TEXT, p_context),
      0
    )
  );
  v_now := clock_timestamp();

  PERFORM 1
  FROM public.synastry_reports AS r
  WHERE r.user_id = p_user_id
    AND r.self_profile_id = p_self_profile_id
    AND r.partner_profile_id = p_partner_profile_id
    AND r.context = p_context
  FOR UPDATE;

  SELECT r.*
  INTO v_exact
  FROM public.synastry_reports AS r
  WHERE r.user_id = p_user_id
    AND r.self_profile_id = p_self_profile_id
    AND r.partner_profile_id = p_partner_profile_id
    AND r.context = p_context
    AND r.input_hash = p_input_hash
  LIMIT 1;

  -- Exact input_hash already READY: always readable regardless of current membership.
  IF v_exact.id IS NOT NULL AND v_exact.status = 'ready' THEN
    RETURN QUERY SELECT
      'ready'::TEXT,
      v_exact.id,
      v_exact.status,
      NULL::UUID,
      v_exact.lease_epoch,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ,
      v_slot_index,
      v_is_free_slot;
    RETURN;
  END IF;

  SELECT r.*
  INTO v_latest_ready
  FROM public.synastry_reports AS r
  WHERE r.user_id = p_user_id
    AND r.self_profile_id = p_self_profile_id
    AND r.partner_profile_id = p_partner_profile_id
    AND r.context = p_context
    AND r.status = 'ready'
    AND r.report_content IS NOT NULL
  ORDER BY r.ready_at DESC NULLS LAST, r.created_at DESC, r.id DESC
  LIMIT 1;

  v_member_until := public.content_member_until(p_user_id, COALESCE(p_allow_sandbox, false), v_now);
  v_is_member := COALESCE(v_member_until > v_now, false);

  -- Non-free partner slot requires active membership to generate a new report.
  IF NOT v_is_free_slot AND NOT v_is_member THEN
    IF v_latest_ready.id IS NOT NULL THEN
      RETURN QUERY SELECT
        'ready_expired_member'::TEXT,
        v_latest_ready.id,
        v_latest_ready.status,
        NULL::UUID,
        v_latest_ready.lease_epoch,
        NULL::TIMESTAMPTZ,
        NULL::TIMESTAMPTZ,
        v_slot_index,
        v_is_free_slot;
      RETURN;
    END IF;

    RETURN QUERY SELECT
      'membership_required'::TEXT,
      NULL::UUID,
      NULL::TEXT,
      NULL::UUID,
      0::BIGINT,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ,
      v_slot_index,
      v_is_free_slot;
    RETURN;
  END IF;

  IF NOT v_slot_allowed THEN
    RETURN QUERY SELECT
      'membership_required'::TEXT,
      NULL::UUID,
      NULL::TEXT,
      NULL::UUID,
      0::BIGINT,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ,
      v_slot_index,
      v_is_free_slot;
    RETURN;
  END IF;

  -- Single-flight: join another in-flight generation for the same pair & context.
  SELECT r.*
  INTO v_active_pair_row
  FROM public.synastry_reports AS r
  WHERE r.user_id = p_user_id
    AND r.self_profile_id = p_self_profile_id
    AND r.partner_profile_id = p_partner_profile_id
    AND r.context = p_context
    AND r.status = 'generating'
    AND r.lease_expires_at > v_now
    AND (v_exact.id IS NULL OR r.id <> v_exact.id)
  ORDER BY r.lease_expires_at DESC
  LIMIT 1;

  IF v_active_pair_row.id IS NOT NULL THEN
    RETURN QUERY SELECT
      'join'::TEXT,
      v_active_pair_row.id,
      v_active_pair_row.status,
      NULL::UUID,
      v_active_pair_row.lease_epoch,
      v_active_pair_row.lease_expires_at,
      NULL::TIMESTAMPTZ,
      v_slot_index,
      v_is_free_slot;
    RETURN;
  END IF;

  IF v_exact.id IS NOT NULL THEN
    IF v_exact.status = 'generating' AND v_exact.lease_expires_at > v_now THEN
      RETURN QUERY SELECT
        'join'::TEXT,
        v_exact.id,
        v_exact.status,
        NULL::UUID,
        v_exact.lease_epoch,
        v_exact.lease_expires_at,
        NULL::TIMESTAMPTZ,
        v_slot_index,
        v_is_free_slot;
      RETURN;
    END IF;

    IF v_exact.status = 'retry_wait' AND v_exact.next_retry_at > v_now THEN
      RETURN QUERY SELECT
        'wait'::TEXT,
        v_exact.id,
        v_exact.status,
        NULL::UUID,
        v_exact.lease_epoch,
        NULL::TIMESTAMPTZ,
        v_exact.next_retry_at,
        v_slot_index,
        v_is_free_slot;
      RETURN;
    END IF;
  END IF;

  SELECT COUNT(*)
  INTO v_global_active_count
  FROM public.synastry_reports AS r
  WHERE r.status = 'generating'
    AND r.lease_expires_at > v_now
    AND (v_exact.id IS NULL OR r.id <> v_exact.id);

  IF v_global_active_count >= p_max_active_generations THEN
    RETURN QUERY SELECT
      'busy'::TEXT,
      CASE WHEN v_exact.id IS NULL THEN NULL::UUID ELSE v_exact.id END,
      CASE WHEN v_exact.id IS NULL THEN NULL::TEXT ELSE v_exact.status END,
      NULL::UUID,
      CASE WHEN v_exact.id IS NULL THEN 0::BIGINT ELSE v_exact.lease_epoch END,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ,
      v_slot_index,
      v_is_free_slot;
    RETURN;
  END IF;

  v_token := gen_random_uuid();

  IF v_exact.id IS NULL THEN
    INSERT INTO public.synastry_reports (
      user_id,
      self_profile_id,
      partner_profile_id,
      context,
      input_hash,
      engine_version,
      source_locale,
      status,
      lease_token,
      lease_epoch,
      attempt_count,
      lease_expires_at,
      facts_snapshot
    ) VALUES (
      p_user_id,
      p_self_profile_id,
      p_partner_profile_id,
      p_context,
      p_input_hash,
      p_engine_version,
      p_source_locale,
      'generating',
      v_token,
      1,
      1,
      v_now + make_interval(secs => p_lease_ttl_seconds),
      p_facts_snapshot
    )
    RETURNING * INTO v_exact;

    RETURN QUERY SELECT
      'owner'::TEXT,
      v_exact.id,
      v_exact.status,
      v_exact.lease_token,
      v_exact.lease_epoch,
      v_exact.lease_expires_at,
      NULL::TIMESTAMPTZ,
      v_slot_index,
      v_is_free_slot;
    RETURN;
  END IF;

  v_prev_status := v_exact.status;

  UPDATE public.synastry_reports
  SET status = 'generating',
      lease_token = v_token,
      lease_epoch = lease_epoch + 1,
      attempt_count = attempt_count + 1,
      lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
      next_retry_at = NULL,
      last_error = NULL,
      facts_snapshot = COALESCE(p_facts_snapshot, facts_snapshot),
      updated_at = v_now
  WHERE id = v_exact.id
  RETURNING * INTO v_exact;

  RETURN QUERY SELECT
    CASE WHEN v_prev_status = 'generating' THEN 'owner_takeover'::TEXT ELSE 'owner'::TEXT END,
    v_exact.id,
    v_exact.status,
    v_exact.lease_token,
    v_exact.lease_epoch,
    v_exact.lease_expires_at,
    NULL::TIMESTAMPTZ,
    v_slot_index,
    v_is_free_slot;
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_synastry_report(
  p_artifact_id UUID,
  p_user_id UUID,
  p_lease_token UUID,
  p_lease_epoch BIGINT,
  p_facts_snapshot JSONB,
  p_report_content JSONB,
  p_prompt_version TEXT,
  p_model_used TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_report_content IS NULL OR jsonb_typeof(p_report_content) <> 'object' THEN
    RETURN FALSE;
  END IF;

  UPDATE public.synastry_reports
  SET status = 'ready',
      lease_token = NULL,
      lease_expires_at = NULL,
      next_retry_at = NULL,
      last_error = NULL,
      facts_snapshot = COALESCE(p_facts_snapshot, facts_snapshot),
      report_content = p_report_content,
      prompt_version = p_prompt_version,
      model_used = p_model_used,
      ready_at = clock_timestamp(),
      updated_at = clock_timestamp()
  WHERE id = p_artifact_id
    AND user_id = p_user_id
    AND status = 'generating'
    AND lease_token = p_lease_token
    AND lease_epoch = p_lease_epoch
    AND lease_expires_at > clock_timestamp();

  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_synastry_report_retry_wait(
  p_artifact_id UUID,
  p_user_id UUID,
  p_lease_token UUID,
  p_lease_epoch BIGINT,
  p_retry_after_seconds INTEGER DEFAULT 30,
  p_last_error TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_retry_after_seconds IS NULL OR p_retry_after_seconds NOT BETWEEN 1 AND 86400 THEN
    RAISE EXCEPTION 'retry_after_seconds must be between 1 and 86400'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.synastry_reports
  SET status = 'retry_wait',
      lease_token = NULL,
      lease_expires_at = NULL,
      next_retry_at = clock_timestamp() + make_interval(secs => p_retry_after_seconds),
      last_error = CASE WHEN p_last_error IS NULL THEN NULL ELSE left(p_last_error, 500) END,
      updated_at = clock_timestamp()
  WHERE id = p_artifact_id
    AND user_id = p_user_id
    AND status = 'generating'
    AND lease_token = p_lease_token
    AND lease_epoch = p_lease_epoch;

  RETURN FOUND;
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. Atomic Synastry Monthly Window RPCs (`claim` / `finalize` / `mark_retry_wait`)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.claim_synastry_monthly_window(
  p_user_id UUID,
  p_self_profile_id UUID,
  p_partner_profile_id UUID,
  p_context TEXT,
  p_liuyue_key TEXT,
  p_input_hash TEXT,
  p_engine_version TEXT DEFAULT 'synastry_engine_v1',
  p_source_locale TEXT DEFAULT 'zh-Hans',
  p_facts_snapshot JSONB DEFAULT NULL,
  p_allow_sandbox BOOLEAN DEFAULT false,
  p_lease_ttl_seconds INTEGER DEFAULT 180,
  p_max_active_generations INTEGER DEFAULT 30
)
RETURNS TABLE (
  claim_outcome TEXT,
  artifact_id UUID,
  artifact_status TEXT,
  claim_lease_token UUID,
  claim_lease_epoch BIGINT,
  claim_lease_expires_at TIMESTAMPTZ,
  claim_next_retry_at TIMESTAMPTZ,
  slot_index INTEGER,
  is_free_slot BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_exact public.synastry_monthly_windows%ROWTYPE;
  v_latest_ready public.synastry_monthly_windows%ROWTYPE;
  v_active_row public.synastry_monthly_windows%ROWTYPE;
  v_slot_allowed BOOLEAN := false;
  v_slot_index INTEGER := 1;
  v_is_free_slot BOOLEAN := false;
  v_has_existing_ready BOOLEAN := false;
  v_gate_reason TEXT;
  v_member_until TIMESTAMPTZ;
  v_is_member BOOLEAN := false;
  v_global_active_count INTEGER := 0;
  v_token UUID;
  v_prev_status TEXT;
BEGIN
  IF p_user_id IS NULL
     OR p_self_profile_id IS NULL
     OR p_partner_profile_id IS NULL
     OR p_self_profile_id = p_partner_profile_id
     OR p_context IS NULL OR p_context NOT IN ('crush', 'dating', 'marriage', 'business', 'close_friend')
     OR p_liuyue_key IS NULL OR length(btrim(p_liuyue_key)) NOT BETWEEN 4 AND 32
     OR p_input_hash IS NULL OR length(btrim(p_input_hash)) NOT BETWEEN 16 AND 128
     OR p_engine_version IS NULL OR length(btrim(p_engine_version)) NOT BETWEEN 2 AND 64
     OR p_source_locale IS NULL OR p_source_locale NOT IN ('zh-Hans', 'en')
     OR p_lease_ttl_seconds IS NULL OR p_lease_ttl_seconds NOT BETWEEN 5 AND 300
     OR p_max_active_generations IS NULL OR p_max_active_generations NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'invalid synastry monthly claim parameters'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
  FROM public.bazi_profiles AS profile
  WHERE profile.id = p_self_profile_id
    AND profile.owner_user_id = p_user_id
    AND profile.is_owner = true
    AND profile.deleted_at IS NULL
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Self profile must be the user owner profile'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
  FROM public.bazi_profiles AS profile
  WHERE profile.id = p_partner_profile_id
    AND profile.owner_user_id = p_user_id
    AND profile.is_owner = false
    AND profile.deleted_at IS NULL
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Partner profile is not owned by user or is owner profile'
      USING ERRCODE = '42501';
  END IF;

  SELECT s.allowed, s.slot_index, s.is_free_slot, s.has_existing_ready, s.gate_reason
  INTO v_slot_allowed, v_slot_index, v_is_free_slot, v_has_existing_ready, v_gate_reason
  FROM public.resolve_synastry_partner_slot(p_user_id, p_partner_profile_id, p_allow_sandbox) AS s;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      concat_ws('|', 'synastry-monthly', p_user_id::TEXT, p_self_profile_id::TEXT, p_partner_profile_id::TEXT, p_context, p_liuyue_key),
      0
    )
  );
  v_now := clock_timestamp();

  PERFORM 1
  FROM public.synastry_monthly_windows AS m
  WHERE m.user_id = p_user_id
    AND m.self_profile_id = p_self_profile_id
    AND m.partner_profile_id = p_partner_profile_id
    AND m.context = p_context
    AND m.liuyue_key = p_liuyue_key
  FOR UPDATE;

  SELECT m.*
  INTO v_exact
  FROM public.synastry_monthly_windows AS m
  WHERE m.user_id = p_user_id
    AND m.self_profile_id = p_self_profile_id
    AND m.partner_profile_id = p_partner_profile_id
    AND m.context = p_context
    AND m.liuyue_key = p_liuyue_key
    AND m.input_hash = p_input_hash
  LIMIT 1;

  IF v_exact.id IS NOT NULL AND v_exact.status = 'ready' THEN
    RETURN QUERY SELECT
      'ready'::TEXT,
      v_exact.id,
      v_exact.status,
      NULL::UUID,
      v_exact.lease_epoch,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ,
      v_slot_index,
      v_is_free_slot;
    RETURN;
  END IF;

  SELECT m.*
  INTO v_latest_ready
  FROM public.synastry_monthly_windows AS m
  WHERE m.user_id = p_user_id
    AND m.self_profile_id = p_self_profile_id
    AND m.partner_profile_id = p_partner_profile_id
    AND m.context = p_context
    AND m.liuyue_key = p_liuyue_key
    AND m.status = 'ready'
    AND m.monthly_content IS NOT NULL
  ORDER BY m.ready_at DESC NULLS LAST, m.created_at DESC, m.id DESC
  LIMIT 1;

  v_member_until := public.content_member_until(p_user_id, COALESCE(p_allow_sandbox, false), v_now);
  v_is_member := COALESCE(v_member_until > v_now, false);

  IF NOT v_is_free_slot AND NOT v_is_member THEN
    IF v_latest_ready.id IS NOT NULL THEN
      RETURN QUERY SELECT
        'ready_expired_member'::TEXT,
        v_latest_ready.id,
        v_latest_ready.status,
        NULL::UUID,
        v_latest_ready.lease_epoch,
        NULL::TIMESTAMPTZ,
        NULL::TIMESTAMPTZ,
        v_slot_index,
        v_is_free_slot;
      RETURN;
    END IF;

    RETURN QUERY SELECT
      'membership_required'::TEXT,
      NULL::UUID,
      NULL::TEXT,
      NULL::UUID,
      0::BIGINT,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ,
      v_slot_index,
      v_is_free_slot;
    RETURN;
  END IF;

  IF NOT v_slot_allowed THEN
    RETURN QUERY SELECT
      'membership_required'::TEXT,
      NULL::UUID,
      NULL::TEXT,
      NULL::UUID,
      0::BIGINT,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ,
      v_slot_index,
      v_is_free_slot;
    RETURN;
  END IF;

  SELECT m.*
  INTO v_active_row
  FROM public.synastry_monthly_windows AS m
  WHERE m.user_id = p_user_id
    AND m.self_profile_id = p_self_profile_id
    AND m.partner_profile_id = p_partner_profile_id
    AND m.context = p_context
    AND m.liuyue_key = p_liuyue_key
    AND m.status = 'generating'
    AND m.lease_expires_at > v_now
    AND (v_exact.id IS NULL OR m.id <> v_exact.id)
  ORDER BY m.lease_expires_at DESC
  LIMIT 1;

  IF v_active_row.id IS NOT NULL THEN
    RETURN QUERY SELECT
      'join'::TEXT,
      v_active_row.id,
      v_active_row.status,
      NULL::UUID,
      v_active_row.lease_epoch,
      v_active_row.lease_expires_at,
      NULL::TIMESTAMPTZ,
      v_slot_index,
      v_is_free_slot;
    RETURN;
  END IF;

  IF v_exact.id IS NOT NULL THEN
    IF v_exact.status = 'generating' AND v_exact.lease_expires_at > v_now THEN
      RETURN QUERY SELECT
        'join'::TEXT,
        v_exact.id,
        v_exact.status,
        NULL::UUID,
        v_exact.lease_epoch,
        v_exact.lease_expires_at,
        NULL::TIMESTAMPTZ,
        v_slot_index,
        v_is_free_slot;
      RETURN;
    END IF;

    IF v_exact.status = 'retry_wait' AND v_exact.next_retry_at > v_now THEN
      RETURN QUERY SELECT
        'wait'::TEXT,
        v_exact.id,
        v_exact.status,
        NULL::UUID,
        v_exact.lease_epoch,
        NULL::TIMESTAMPTZ,
        v_exact.next_retry_at,
        v_slot_index,
        v_is_free_slot;
      RETURN;
    END IF;
  END IF;

  SELECT COUNT(*)
  INTO v_global_active_count
  FROM public.synastry_monthly_windows AS m
  WHERE m.status = 'generating'
    AND m.lease_expires_at > v_now
    AND (v_exact.id IS NULL OR m.id <> v_exact.id);

  IF v_global_active_count >= p_max_active_generations THEN
    RETURN QUERY SELECT
      'busy'::TEXT,
      CASE WHEN v_exact.id IS NULL THEN NULL::UUID ELSE v_exact.id END,
      CASE WHEN v_exact.id IS NULL THEN NULL::TEXT ELSE v_exact.status END,
      NULL::UUID,
      CASE WHEN v_exact.id IS NULL THEN 0::BIGINT ELSE v_exact.lease_epoch END,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ,
      v_slot_index,
      v_is_free_slot;
    RETURN;
  END IF;

  v_token := gen_random_uuid();

  IF v_exact.id IS NULL THEN
    INSERT INTO public.synastry_monthly_windows (
      user_id,
      self_profile_id,
      partner_profile_id,
      context,
      liuyue_key,
      input_hash,
      engine_version,
      source_locale,
      status,
      lease_token,
      lease_epoch,
      attempt_count,
      lease_expires_at,
      facts_snapshot
    ) VALUES (
      p_user_id,
      p_self_profile_id,
      p_partner_profile_id,
      p_context,
      p_liuyue_key,
      p_input_hash,
      p_engine_version,
      p_source_locale,
      'generating',
      v_token,
      1,
      1,
      v_now + make_interval(secs => p_lease_ttl_seconds),
      p_facts_snapshot
    )
    RETURNING * INTO v_exact;

    RETURN QUERY SELECT
      'owner'::TEXT,
      v_exact.id,
      v_exact.status,
      v_exact.lease_token,
      v_exact.lease_epoch,
      v_exact.lease_expires_at,
      NULL::TIMESTAMPTZ,
      v_slot_index,
      v_is_free_slot;
    RETURN;
  END IF;

  v_prev_status := v_exact.status;

  UPDATE public.synastry_monthly_windows
  SET status = 'generating',
      lease_token = v_token,
      lease_epoch = lease_epoch + 1,
      attempt_count = attempt_count + 1,
      lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
      next_retry_at = NULL,
      last_error = NULL,
      facts_snapshot = COALESCE(p_facts_snapshot, facts_snapshot),
      updated_at = v_now
  WHERE id = v_exact.id
  RETURNING * INTO v_exact;

  RETURN QUERY SELECT
    CASE WHEN v_prev_status = 'generating' THEN 'owner_takeover'::TEXT ELSE 'owner'::TEXT END,
    v_exact.id,
    v_exact.status,
    v_exact.lease_token,
    v_exact.lease_epoch,
    v_exact.lease_expires_at,
    NULL::TIMESTAMPTZ,
    v_slot_index,
    v_is_free_slot;
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_synastry_monthly_window(
  p_artifact_id UUID,
  p_user_id UUID,
  p_lease_token UUID,
  p_lease_epoch BIGINT,
  p_facts_snapshot JSONB,
  p_monthly_content JSONB,
  p_prompt_version TEXT,
  p_model_used TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_monthly_content IS NULL OR jsonb_typeof(p_monthly_content) <> 'object' THEN
    RETURN FALSE;
  END IF;

  UPDATE public.synastry_monthly_windows
  SET status = 'ready',
      lease_token = NULL,
      lease_expires_at = NULL,
      next_retry_at = NULL,
      last_error = NULL,
      facts_snapshot = COALESCE(p_facts_snapshot, facts_snapshot),
      monthly_content = p_monthly_content,
      prompt_version = p_prompt_version,
      model_used = p_model_used,
      ready_at = clock_timestamp(),
      updated_at = clock_timestamp()
  WHERE id = p_artifact_id
    AND user_id = p_user_id
    AND status = 'generating'
    AND lease_token = p_lease_token
    AND lease_epoch = p_lease_epoch
    AND lease_expires_at > clock_timestamp();

  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_synastry_monthly_window_retry_wait(
  p_artifact_id UUID,
  p_user_id UUID,
  p_lease_token UUID,
  p_lease_epoch BIGINT,
  p_retry_after_seconds INTEGER DEFAULT 30,
  p_last_error TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_retry_after_seconds IS NULL OR p_retry_after_seconds NOT BETWEEN 1 AND 86400 THEN
    RAISE EXCEPTION 'retry_after_seconds must be between 1 and 86400'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.synastry_monthly_windows
  SET status = 'retry_wait',
      lease_token = NULL,
      lease_expires_at = NULL,
      next_retry_at = clock_timestamp() + make_interval(secs => p_retry_after_seconds),
      last_error = CASE WHEN p_last_error IS NULL THEN NULL ELSE left(p_last_error, 500) END,
      updated_at = clock_timestamp()
  WHERE id = p_artifact_id
    AND user_id = p_user_id
    AND status = 'generating'
    AND lease_token = p_lease_token
    AND lease_epoch = p_lease_epoch;

  RETURN FOUND;
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8. Atomic Synastry Follow-Up RPCs (`claim` / `finalize` / `mark_retry_wait`)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.claim_synastry_follow_up(
  p_user_id UUID,
  p_self_profile_id UUID,
  p_partner_profile_id UUID,
  p_context TEXT,
  p_client_request_id UUID,
  p_question TEXT,
  p_report_id UUID DEFAULT NULL,
  p_parent_follow_up_id UUID DEFAULT NULL,
  p_suggested_index SMALLINT DEFAULT NULL,
  p_source_locale TEXT DEFAULT 'zh-Hans',
  p_allow_sandbox BOOLEAN DEFAULT false,
  p_lease_ttl_seconds INTEGER DEFAULT 150,
  p_free_limit INTEGER DEFAULT 1,
  p_member_daily_limit INTEGER DEFAULT 30,
  p_max_active_generations INTEGER DEFAULT 30
)
RETURNS TABLE (
  claim_outcome TEXT,
  follow_up_id UUID,
  follow_up_status TEXT,
  claim_lease_token UUID,
  claim_lease_epoch BIGINT,
  claim_lease_expires_at TIMESTAMPTZ,
  claim_next_retry_at TIMESTAMPTZ,
  is_free_trial BOOLEAN,
  is_unlimited BOOLEAN,
  free_used INTEGER,
  free_remaining INTEGER,
  gate_reason TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_trimmed_question TEXT;
  v_exact public.synastry_follow_ups%ROWTYPE;
  v_slot_allowed BOOLEAN := false;
  v_slot_index INTEGER := 1;
  v_is_free_slot BOOLEAN := false;
  v_has_existing_ready BOOLEAN := false;
  v_slot_gate_reason TEXT;
  v_member_until TIMESTAMPTZ;
  v_is_member BOOLEAN := false;
  v_free_used INTEGER := 0;
  v_member_today_count INTEGER := 0;
  v_user_active_count INTEGER := 0;
  v_global_active_count INTEGER := 0;
  v_token UUID;
  v_prev_status TEXT;
  v_mark_free_trial BOOLEAN := false;
  v_shanghai_today DATE;
BEGIN
  v_trimmed_question := btrim(COALESCE(p_question, ''));

  IF p_user_id IS NULL
     OR p_self_profile_id IS NULL
     OR p_partner_profile_id IS NULL
     OR p_self_profile_id = p_partner_profile_id
     OR p_client_request_id IS NULL
     OR p_context IS NULL OR p_context NOT IN ('crush', 'dating', 'marriage', 'business', 'close_friend')
     OR char_length(v_trimmed_question) NOT BETWEEN 2 AND 240
     OR (p_suggested_index IS NOT NULL AND p_suggested_index NOT IN (0, 1))
     OR p_source_locale IS NULL OR p_source_locale NOT IN ('zh-Hans', 'en')
     OR p_lease_ttl_seconds IS NULL OR p_lease_ttl_seconds NOT BETWEEN 5 AND 300
     OR p_free_limit IS NULL OR p_free_limit NOT BETWEEN 0 AND 10
     OR p_member_daily_limit IS NULL OR p_member_daily_limit NOT BETWEEN 1 AND 500
     OR p_max_active_generations IS NULL OR p_max_active_generations NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'invalid synastry follow-up claim parameters'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
  FROM public.bazi_profiles AS profile
  WHERE profile.id = p_self_profile_id
    AND profile.owner_user_id = p_user_id
    AND profile.is_owner = true
    AND profile.deleted_at IS NULL
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Self profile must be the user owner profile'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
  FROM public.bazi_profiles AS profile
  WHERE profile.id = p_partner_profile_id
    AND profile.owner_user_id = p_user_id
    AND profile.is_owner = false
    AND profile.deleted_at IS NULL
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Partner profile is not owned by user or is owner profile'
      USING ERRCODE = '42501';
  END IF;

  IF p_report_id IS NOT NULL THEN
    PERFORM 1
    FROM public.synastry_reports AS r
    WHERE r.id = p_report_id
      AND r.user_id = p_user_id
      AND r.self_profile_id = p_self_profile_id
      AND r.partner_profile_id = p_partner_profile_id
      AND r.context = p_context
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Referenced synastry report not found for user and pair'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_parent_follow_up_id IS NOT NULL THEN
    PERFORM 1
    FROM public.synastry_follow_ups AS parent_fu
    WHERE parent_fu.id = p_parent_follow_up_id
      AND parent_fu.user_id = p_user_id
      AND parent_fu.self_profile_id = p_self_profile_id
      AND parent_fu.partner_profile_id = p_partner_profile_id
      AND parent_fu.context = p_context
      AND parent_fu.status = 'ready'
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Parent synastry follow-up not found or not ready'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Deterministic lock order: partner-slot lock first, then user follow-up quota lock.
  SELECT s.allowed, s.slot_index, s.is_free_slot, s.has_existing_ready, s.gate_reason
  INTO v_slot_allowed, v_slot_index, v_is_free_slot, v_has_existing_ready, v_slot_gate_reason
  FROM public.resolve_synastry_partner_slot(p_user_id, p_partner_profile_id, p_allow_sandbox) AS s;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(concat_ws('|', 'synastry-follow-up', p_user_id::TEXT), 0)
  );
  v_now := clock_timestamp();
  v_shanghai_today := (v_now AT TIME ZONE 'Asia/Shanghai')::DATE;

  PERFORM 1
  FROM public.synastry_follow_ups AS f
  WHERE f.user_id = p_user_id
  FOR UPDATE;

  v_member_until := public.content_member_until(p_user_id, COALESCE(p_allow_sandbox, false), v_now);
  v_is_member := COALESCE(v_member_until > v_now, false);

  SELECT f.*
  INTO v_exact
  FROM public.synastry_follow_ups AS f
  WHERE f.user_id = p_user_id
    AND f.client_request_id = p_client_request_id
  LIMIT 1;

  -- Count consumed or actively generating free trials (retry_wait NEVER burns free quota).
  SELECT COUNT(*)
  INTO v_free_used
  FROM public.synastry_follow_ups AS f
  WHERE f.user_id = p_user_id
    AND f.is_free_trial = true
    AND (
      f.status = 'ready'
      OR (f.status = 'generating' AND f.lease_expires_at > v_now)
    )
    AND (v_exact.id IS NULL OR f.id <> v_exact.id);

  -- Exact idempotent request already READY: always return it (even after membership expiry).
  IF v_exact.id IS NOT NULL AND v_exact.status = 'ready' THEN
    IF v_exact.is_free_trial THEN
      v_free_used := v_free_used + 1;
    END IF;
    RETURN QUERY SELECT
      'ready'::TEXT,
      v_exact.id,
      v_exact.status,
      NULL::UUID,
      v_exact.lease_epoch,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ,
      v_exact.is_free_trial,
      v_is_member,
      v_free_used,
      GREATEST(0, p_free_limit - v_free_used),
      NULL::TEXT;
    RETURN;
  END IF;

  -- Exact request currently in flight or waiting on retry backoff.
  IF v_exact.id IS NOT NULL THEN
    IF v_exact.status = 'generating' AND v_exact.lease_expires_at > v_now THEN
      IF v_exact.is_free_trial THEN
        v_free_used := v_free_used + 1;
      END IF;
      RETURN QUERY SELECT
        'join'::TEXT,
        v_exact.id,
        v_exact.status,
        NULL::UUID,
        v_exact.lease_epoch,
        v_exact.lease_expires_at,
        NULL::TIMESTAMPTZ,
        v_exact.is_free_trial,
        v_is_member,
        v_free_used,
        GREATEST(0, p_free_limit - v_free_used),
        NULL::TEXT;
      RETURN;
    END IF;

    IF v_exact.status = 'retry_wait' AND v_exact.next_retry_at > v_now THEN
      RETURN QUERY SELECT
        'wait'::TEXT,
        v_exact.id,
        v_exact.status,
        NULL::UUID,
        v_exact.lease_epoch,
        NULL::TIMESTAMPTZ,
        v_exact.next_retry_at,
        v_exact.is_free_trial,
        v_is_member,
        v_free_used,
        GREATEST(0, p_free_limit - v_free_used),
        NULL::TEXT;
      RETURN;
    END IF;
  END IF;

  -- Check partner slot gate for non-members before allowing new follow-up generation.
  IF NOT v_is_member AND NOT v_is_free_slot THEN
    RETURN QUERY SELECT
      'membership_required'::TEXT,
      NULL::UUID,
      NULL::TEXT,
      NULL::UUID,
      0::BIGINT,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ,
      false,
      false,
      v_free_used,
      GREATEST(0, p_free_limit - v_free_used),
      'SYNASTRY_SECOND_PARTNER_LOCKED'::TEXT;
    RETURN;
  END IF;

  IF NOT v_slot_allowed THEN
    RETURN QUERY SELECT
      'membership_required'::TEXT,
      NULL::UUID,
      NULL::TEXT,
      NULL::UUID,
      0::BIGINT,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ,
      false,
      v_is_member,
      v_free_used,
      GREATEST(0, p_free_limit - v_free_used),
      COALESCE(v_slot_gate_reason, 'SYNASTRY_SECOND_PARTNER_LOCKED')::TEXT;
    RETURN;
  END IF;

  -- Free user quota check (1 lifetime free trial; retry_wait does NOT count).
  IF NOT v_is_member THEN
    IF v_free_used >= p_free_limit THEN
      RETURN QUERY SELECT
        'membership_required'::TEXT,
        NULL::UUID,
        NULL::TEXT,
        NULL::UUID,
        0::BIGINT,
        NULL::TIMESTAMPTZ,
        NULL::TIMESTAMPTZ,
        false,
        false,
        v_free_used,
        0,
        'SYNASTRY_FOLLOW_UP_LIMIT_REACHED'::TEXT;
      RETURN;
    END IF;
    v_mark_free_trial := true;
  ELSE
    -- Member anti-abuse daily cap (30/day on Asia/Shanghai calendar day; retry_wait excluded).
    SELECT COUNT(*)
    INTO v_member_today_count
    FROM public.synastry_follow_ups AS f
    WHERE f.user_id = p_user_id
      AND (f.created_at AT TIME ZONE 'Asia/Shanghai')::DATE = v_shanghai_today
      AND (
        f.status = 'ready'
        OR (f.status = 'generating' AND f.lease_expires_at > v_now)
      )
      AND (v_exact.id IS NULL OR f.id <> v_exact.id);

    IF v_member_today_count >= p_member_daily_limit THEN
      RETURN QUERY SELECT
        'rate_limited'::TEXT,
        NULL::UUID,
        NULL::TEXT,
        NULL::UUID,
        0::BIGINT,
        NULL::TIMESTAMPTZ,
        NULL::TIMESTAMPTZ,
        false,
        true,
        v_free_used,
        GREATEST(0, p_free_limit - v_free_used),
        'SYNASTRY_FOLLOW_UP_DAILY_LIMIT'::TEXT;
      RETURN;
    END IF;
    v_mark_free_trial := false;
  END IF;

  -- Per-user & global active generation concurrency guard.
  SELECT COUNT(*)
  INTO v_user_active_count
  FROM public.synastry_follow_ups AS f
  WHERE f.user_id = p_user_id
    AND f.status = 'generating'
    AND f.lease_expires_at > v_now
    AND (v_exact.id IS NULL OR f.id <> v_exact.id);

  IF v_user_active_count >= 2 THEN
    RETURN QUERY SELECT
      'busy'::TEXT,
      CASE WHEN v_exact.id IS NULL THEN NULL::UUID ELSE v_exact.id END,
      CASE WHEN v_exact.id IS NULL THEN NULL::TEXT ELSE v_exact.status END,
      NULL::UUID,
      CASE WHEN v_exact.id IS NULL THEN 0::BIGINT ELSE v_exact.lease_epoch END,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ,
      v_mark_free_trial,
      v_is_member,
      v_free_used,
      GREATEST(0, p_free_limit - v_free_used),
      NULL::TEXT;
    RETURN;
  END IF;

  SELECT COUNT(*)
  INTO v_global_active_count
  FROM public.synastry_follow_ups AS f
  WHERE f.status = 'generating'
    AND f.lease_expires_at > v_now
    AND (v_exact.id IS NULL OR f.id <> v_exact.id);

  IF v_global_active_count >= p_max_active_generations THEN
    RETURN QUERY SELECT
      'busy'::TEXT,
      CASE WHEN v_exact.id IS NULL THEN NULL::UUID ELSE v_exact.id END,
      CASE WHEN v_exact.id IS NULL THEN NULL::TEXT ELSE v_exact.status END,
      NULL::UUID,
      CASE WHEN v_exact.id IS NULL THEN 0::BIGINT ELSE v_exact.lease_epoch END,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ,
      v_mark_free_trial,
      v_is_member,
      v_free_used,
      GREATEST(0, p_free_limit - v_free_used),
      NULL::TEXT;
    RETURN;
  END IF;

  v_token := gen_random_uuid();

  IF v_exact.id IS NULL THEN
    INSERT INTO public.synastry_follow_ups (
      user_id,
      report_id,
      self_profile_id,
      partner_profile_id,
      context,
      client_request_id,
      parent_follow_up_id,
      suggested_index,
      question,
      source_locale,
      is_free_trial,
      status,
      lease_token,
      lease_epoch,
      attempt_count,
      lease_expires_at
    ) VALUES (
      p_user_id,
      p_report_id,
      p_self_profile_id,
      p_partner_profile_id,
      p_context,
      p_client_request_id,
      p_parent_follow_up_id,
      p_suggested_index,
      v_trimmed_question,
      p_source_locale,
      v_mark_free_trial,
      'generating',
      v_token,
      1,
      1,
      v_now + make_interval(secs => p_lease_ttl_seconds)
    )
    RETURNING * INTO v_exact;

    IF v_exact.is_free_trial THEN
      v_free_used := v_free_used + 1;
    END IF;

    RETURN QUERY SELECT
      'owner'::TEXT,
      v_exact.id,
      v_exact.status,
      v_exact.lease_token,
      v_exact.lease_epoch,
      v_exact.lease_expires_at,
      NULL::TIMESTAMPTZ,
      v_exact.is_free_trial,
      v_is_member,
      v_free_used,
      GREATEST(0, p_free_limit - v_free_used),
      NULL::TEXT;
    RETURN;
  END IF;

  v_prev_status := v_exact.status;

  UPDATE public.synastry_follow_ups
  SET status = 'generating',
      is_free_trial = v_mark_free_trial,
      report_id = COALESCE(p_report_id, report_id),
      lease_token = v_token,
      lease_epoch = lease_epoch + 1,
      attempt_count = attempt_count + 1,
      lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
      next_retry_at = NULL,
      last_error = NULL,
      updated_at = v_now
  WHERE id = v_exact.id
  RETURNING * INTO v_exact;

  IF v_exact.is_free_trial THEN
    v_free_used := v_free_used + 1;
  END IF;

  RETURN QUERY SELECT
    CASE WHEN v_prev_status = 'generating' THEN 'owner_takeover'::TEXT ELSE 'owner'::TEXT END,
    v_exact.id,
    v_exact.status,
    v_exact.lease_token,
    v_exact.lease_epoch,
    v_exact.lease_expires_at,
    NULL::TIMESTAMPTZ,
    v_exact.is_free_trial,
    v_is_member,
    v_free_used,
    GREATEST(0, p_free_limit - v_free_used),
    NULL::TEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_synastry_follow_up(
  p_follow_up_id UUID,
  p_user_id UUID,
  p_lease_token UUID,
  p_lease_epoch BIGINT,
  p_answer_content JSONB,
  p_prompt_version TEXT,
  p_model_used TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_answer_content IS NULL OR jsonb_typeof(p_answer_content) <> 'object' THEN
    RETURN FALSE;
  END IF;

  UPDATE public.synastry_follow_ups
  SET status = 'ready',
      lease_token = NULL,
      lease_expires_at = NULL,
      next_retry_at = NULL,
      last_error = NULL,
      answer_content = p_answer_content,
      prompt_version = p_prompt_version,
      model_used = p_model_used,
      ready_at = clock_timestamp(),
      updated_at = clock_timestamp()
  WHERE id = p_follow_up_id
    AND user_id = p_user_id
    AND status = 'generating'
    AND lease_token = p_lease_token
    AND lease_epoch = p_lease_epoch
    AND lease_expires_at > clock_timestamp();

  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_synastry_follow_up_retry_wait(
  p_follow_up_id UUID,
  p_user_id UUID,
  p_lease_token UUID,
  p_lease_epoch BIGINT,
  p_retry_after_seconds INTEGER DEFAULT 20,
  p_last_error TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_retry_after_seconds IS NULL OR p_retry_after_seconds NOT BETWEEN 1 AND 86400 THEN
    RAISE EXCEPTION 'retry_after_seconds must be between 1 and 86400'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.synastry_follow_ups
  SET status = 'retry_wait',
      lease_token = NULL,
      lease_expires_at = NULL,
      next_retry_at = clock_timestamp() + make_interval(secs => p_retry_after_seconds),
      last_error = CASE WHEN p_last_error IS NULL THEN NULL ELSE left(p_last_error, 500) END,
      updated_at = clock_timestamp()
  WHERE id = p_follow_up_id
    AND user_id = p_user_id
    AND status = 'generating'
    AND lease_token = p_lease_token
    AND lease_epoch = p_lease_epoch;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION
  public.resolve_synastry_partner_slot(UUID, UUID, BOOLEAN),
  public.claim_synastry_report(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, INTEGER, INTEGER),
  public.finalize_synastry_report(UUID, UUID, UUID, BIGINT, JSONB, JSONB, TEXT, TEXT),
  public.mark_synastry_report_retry_wait(UUID, UUID, UUID, BIGINT, INTEGER, TEXT),
  public.claim_synastry_monthly_window(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, INTEGER, INTEGER),
  public.finalize_synastry_monthly_window(UUID, UUID, UUID, BIGINT, JSONB, JSONB, TEXT, TEXT),
  public.mark_synastry_monthly_window_retry_wait(UUID, UUID, UUID, BIGINT, INTEGER, TEXT),
  public.claim_synastry_follow_up(UUID, UUID, UUID, TEXT, UUID, TEXT, UUID, UUID, SMALLINT, TEXT, BOOLEAN, INTEGER, INTEGER, INTEGER, INTEGER),
  public.finalize_synastry_follow_up(UUID, UUID, UUID, BIGINT, JSONB, TEXT, TEXT),
  public.mark_synastry_follow_up_retry_wait(UUID, UUID, UUID, BIGINT, INTEGER, TEXT)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.resolve_synastry_partner_slot(UUID, UUID, BOOLEAN),
  public.claim_synastry_report(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, INTEGER, INTEGER),
  public.finalize_synastry_report(UUID, UUID, UUID, BIGINT, JSONB, JSONB, TEXT, TEXT),
  public.mark_synastry_report_retry_wait(UUID, UUID, UUID, BIGINT, INTEGER, TEXT),
  public.claim_synastry_monthly_window(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, INTEGER, INTEGER),
  public.finalize_synastry_monthly_window(UUID, UUID, UUID, BIGINT, JSONB, JSONB, TEXT, TEXT),
  public.mark_synastry_monthly_window_retry_wait(UUID, UUID, UUID, BIGINT, INTEGER, TEXT),
  public.claim_synastry_follow_up(UUID, UUID, UUID, TEXT, UUID, TEXT, UUID, UUID, SMALLINT, TEXT, BOOLEAN, INTEGER, INTEGER, INTEGER, INTEGER),
  public.finalize_synastry_follow_up(UUID, UUID, UUID, BIGINT, JSONB, TEXT, TEXT),
  public.mark_synastry_follow_up_retry_wait(UUID, UUID, UUID, BIGINT, INTEGER, TEXT)
TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 9. Additive synastry entitlement fields on `get_content_access` (`base_membership_v1`)
--    Strictly preserves all `039_monthly_fortune_reports.sql` fields and semantics.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.get_content_access(
  p_user_id uuid,
  p_allow_sandbox boolean DEFAULT false,
  p_now timestamptz DEFAULT clock_timestamp()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := p_now;
  v_day date := insight_product_day(v_now);
  v_until timestamptz := content_member_until(p_user_id, p_allow_sandbox, v_now);
  v_is_member boolean := COALESCE(v_until > v_now, false);
  v_kind text;
  v_limit integer;
  v_used integer;
  v_reserved integer;
  v_result jsonb;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user required' USING ERRCODE = '22023';
  END IF;

  v_result := jsonb_build_object(
    'user_id', p_user_id,
    'policy_version', 'base_membership_v1',
    'plan', CASE WHEN v_is_member THEN 'member' ELSE 'free' END,
    'checked_at', v_now,
    'member_until', v_until,
    'home_reading_count', CASE WHEN v_is_member THEN 5 ELSE 3 END,
    'home_follow_ups_enabled', v_is_member,
    'monthly_fortune_enabled', v_is_member,
    'synastry_free_partner_limit', 1,
    'synastry_free_follow_up_limit', 1,
    'synastry_unlimited_enabled', v_is_member,
    'product_day', v_day,
    'reset_at', (v_day + 1 + time '10:30') AT TIME ZONE 'Asia/Shanghai'
  );

  FOREACH v_kind IN ARRAY ARRAY['large', 'medium'] LOOP
    v_limit := CASE
      WHEN v_kind = 'large' THEN CASE WHEN v_is_member THEN 5 ELSE 1 END
      ELSE CASE WHEN v_is_member THEN 10 ELSE 2 END
    END;

    WITH canonical AS (
      SELECT DISTINCT ON (source_type, source_batch_id, source_item_id)
        source_type, source_batch_id, source_item_id, quota_day
      FROM insight_card_details
      WHERE user_id = p_user_id
        AND source_type = v_kind
        AND status = 'ready'
        AND ready_at IS NOT NULL
        AND detail_json IS NOT NULL
      ORDER BY source_type, source_batch_id, source_item_id, ready_at, id
    ), reserved AS (
      SELECT DISTINCT pending.source_batch_id, pending.source_item_id
      FROM insight_card_details pending
      WHERE pending.user_id = p_user_id
        AND pending.source_type = v_kind
        AND pending.quota_day = v_day
        AND pending.status = 'generating'
        AND pending.lease_expires_at > v_now
        AND NOT EXISTS (
          SELECT 1 FROM canonical done
          WHERE done.source_type = pending.source_type
            AND done.source_batch_id = pending.source_batch_id
            AND done.source_item_id = pending.source_item_id
        )
    )
    SELECT
      (SELECT count(*) FROM canonical WHERE quota_day = v_day),
      (SELECT count(*) FROM reserved)
    INTO v_used, v_reserved;

    v_result := v_result || jsonb_build_object(
      v_kind,
      jsonb_build_object(
        'limit', v_limit,
        'used', v_used,
        'reserved', v_reserved,
        'remaining', greatest(0, v_limit - v_used - v_reserved)
      )
    );
  END LOOP;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_content_access(uuid, boolean, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_content_access(uuid, boolean, timestamptz) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 10. Extend `content_renditions` (`source_kind`) & `claim_content_rendition`
--     for `'synastry_report'`, `'synastry_monthly'`, `'synastry_follow_up'`
--     while preserving all `038` & `039` source kinds verbatim.
-- ─────────────────────────────────────────────────────────────────────────────

DO $rendition_source_kind$
DECLARE
  v_conname text;
BEGIN
  FOR v_conname IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.content_renditions'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%source_kind%'
  LOOP
    EXECUTE format('ALTER TABLE public.content_renditions DROP CONSTRAINT %I', v_conname);
  END LOOP;

  ALTER TABLE public.content_renditions
    ADD CONSTRAINT content_renditions_source_kind_check CHECK (
      source_kind IN (
        'daily_fortune',
        'medium_batch',
        'recommendation_batch',
        'insight_detail',
        'insight_follow_up',
        'monthly_fortune',
        'synastry_report',
        'synastry_monthly',
        'synastry_follow_up'
      )
    );
END;
$rendition_source_kind$;

CREATE OR REPLACE FUNCTION public.claim_content_rendition(
  p_user_id UUID,
  p_source_kind TEXT,
  p_source_id UUID,
  p_source_locale TEXT,
  p_target_locale TEXT,
  p_lease_ttl_seconds INTEGER DEFAULT 150,
  p_max_attempts INTEGER DEFAULT 9
)
RETURNS TABLE (
  claim_outcome TEXT,
  rendition_id UUID,
  rendition_status TEXT,
  claim_lease_token UUID,
  claim_lease_epoch BIGINT,
  claim_lease_expires_at TIMESTAMPTZ,
  claim_next_attempt_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_parent_locale TEXT;
  v_row public.content_renditions%ROWTYPE;
  v_token UUID;
  v_previous_status TEXT;
  v_user_active_count INTEGER;
BEGIN
  IF p_user_id IS NULL
     OR p_source_id IS NULL
     OR p_source_kind NOT IN (
       'daily_fortune',
       'medium_batch',
       'recommendation_batch',
       'insight_detail',
       'insight_follow_up',
       'monthly_fortune',
       'synastry_report',
       'synastry_monthly',
       'synastry_follow_up'
     )
     OR p_source_locale NOT IN ('zh-Hans', 'en')
     OR p_target_locale NOT IN ('zh-Hans', 'en')
     OR p_source_locale = p_target_locale
     OR p_lease_ttl_seconds IS NULL OR p_lease_ttl_seconds NOT BETWEEN 5 AND 300
     OR p_max_attempts IS NULL OR p_max_attempts NOT BETWEEN 1 AND 9 THEN
    RAISE EXCEPTION 'invalid content rendition claim parameters'
      USING ERRCODE = '22023';
  END IF;

  IF p_source_kind = 'daily_fortune' THEN
    SELECT source_locale INTO v_parent_locale
    FROM public.daily_fortune_artifacts
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND content_json IS NOT NULL
    FOR SHARE;
  ELSIF p_source_kind = 'medium_batch' THEN
    SELECT source_locale INTO v_parent_locale
    FROM public.medium_insight_batches
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND cards_json IS NOT NULL
    FOR SHARE;
  ELSIF p_source_kind = 'recommendation_batch' THEN
    SELECT source_locale INTO v_parent_locale
    FROM public.recommendation_batches
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND cards_json IS NOT NULL
    FOR SHARE;
  ELSIF p_source_kind = 'insight_detail' THEN
    SELECT source_locale INTO v_parent_locale
    FROM public.insight_card_details
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND detail_json IS NOT NULL
    FOR SHARE;
  ELSIF p_source_kind = 'insight_follow_up' THEN
    SELECT source_locale INTO v_parent_locale
    FROM public.insight_card_follow_ups
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND answer_json IS NOT NULL
    FOR SHARE;
  ELSIF p_source_kind = 'monthly_fortune' THEN
    SELECT source_locale INTO v_parent_locale
    FROM public.monthly_fortune_artifacts
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND report_content IS NOT NULL
    FOR SHARE;
  ELSIF p_source_kind = 'synastry_report' THEN
    SELECT source_locale INTO v_parent_locale
    FROM public.synastry_reports
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND report_content IS NOT NULL
    FOR SHARE;
  ELSIF p_source_kind = 'synastry_monthly' THEN
    SELECT source_locale INTO v_parent_locale
    FROM public.synastry_monthly_windows
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND monthly_content IS NOT NULL
    FOR SHARE;
  ELSIF p_source_kind = 'synastry_follow_up' THEN
    SELECT source_locale INTO v_parent_locale
    FROM public.synastry_follow_ups
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND answer_content IS NOT NULL
    FOR SHARE;
  END IF;

  IF v_parent_locale IS NULL THEN
    RAISE EXCEPTION 'owned READY parent content not found for rendition'
      USING ERRCODE = '42501';
  END IF;

  IF v_parent_locale <> p_source_locale THEN
    RAISE EXCEPTION 'parent source_locale mismatch'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(concat_ws('|', 'content-rendition', p_source_kind, p_source_id::TEXT, p_target_locale), 0)
  );
  v_now := clock_timestamp();

  SELECT * INTO v_row
  FROM public.content_renditions
  WHERE source_kind = p_source_kind
    AND source_id = p_source_id
    AND target_locale = p_target_locale
    AND user_id = p_user_id
  FOR UPDATE;

  IF v_row.id IS NOT NULL THEN
    IF v_row.status = 'ready' THEN
      RETURN QUERY SELECT 'ready'::TEXT, v_row.id, v_row.status, NULL::UUID,
        v_row.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;
    IF v_row.status = 'failed' THEN
      RETURN QUERY SELECT 'failed'::TEXT, v_row.id, v_row.status, NULL::UUID,
        v_row.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;
    IF v_row.status = 'generating' AND v_row.lease_expires_at > v_now THEN
      RETURN QUERY SELECT 'join'::TEXT, v_row.id, v_row.status, NULL::UUID,
        v_row.lease_epoch, v_row.lease_expires_at, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;
    IF v_row.status = 'retry_wait' AND v_row.next_attempt_at > v_now THEN
      RETURN QUERY SELECT 'wait'::TEXT, v_row.id, v_row.status, NULL::UUID,
        v_row.lease_epoch, NULL::TIMESTAMPTZ, v_row.next_attempt_at;
      RETURN;
    END IF;
    IF v_row.attempt_count >= p_max_attempts AND v_row.attempt_window_started_at + interval '24 hours' > v_now THEN
      UPDATE public.content_renditions
      SET status = 'retry_wait',
          lease_token = NULL,
          lease_expires_at = NULL,
          next_attempt_at = v_row.attempt_window_started_at + interval '24 hours',
          updated_at = v_now
      WHERE id = v_row.id;
      RETURN QUERY SELECT 'wait'::TEXT, v_row.id, 'retry_wait'::TEXT, NULL::UUID,
        v_row.lease_epoch, NULL::TIMESTAMPTZ, v_row.attempt_window_started_at + interval '24 hours';
      RETURN;
    END IF;
  END IF;

  SELECT COUNT(*) INTO v_user_active_count
  FROM public.content_renditions
  WHERE user_id = p_user_id
    AND source_kind = p_source_kind
    AND status = 'generating'
    AND lease_expires_at > v_now
    AND (v_row.id IS NULL OR id <> v_row.id);

  IF v_user_active_count >= 4 THEN
    RETURN QUERY SELECT 'busy'::TEXT,
      CASE WHEN v_row.id IS NULL THEN NULL::UUID ELSE v_row.id END,
      CASE WHEN v_row.id IS NULL THEN NULL::TEXT ELSE v_row.status END,
      NULL::UUID,
      CASE WHEN v_row.id IS NULL THEN 0::BIGINT ELSE v_row.lease_epoch END,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_token := gen_random_uuid();

  IF v_row.id IS NULL THEN
    INSERT INTO public.content_renditions (
      user_id, source_kind, source_id, source_locale, target_locale,
      status, lease_token, lease_epoch, lease_expires_at, attempt_count
    ) VALUES (
      p_user_id, p_source_kind, p_source_id, p_source_locale, p_target_locale,
      'generating', v_token, 1, v_now + make_interval(secs => p_lease_ttl_seconds), 1
    ) RETURNING * INTO v_row;

    RETURN QUERY SELECT 'owner'::TEXT, v_row.id, v_row.status, v_row.lease_token,
      v_row.lease_epoch, v_row.lease_expires_at, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_previous_status := v_row.status;
  UPDATE public.content_renditions
  SET status = 'generating',
      lease_token = v_token,
      lease_epoch = lease_epoch + 1,
      lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
      attempt_count = CASE
        WHEN v_row.attempt_window_started_at + interval '24 hours' <= v_now THEN 1
        ELSE v_row.attempt_count + 1
      END,
      attempt_window_started_at = CASE
        WHEN v_row.attempt_window_started_at + interval '24 hours' <= v_now THEN v_now
        ELSE v_row.attempt_window_started_at
      END,
      next_attempt_at = NULL,
      last_error_code = NULL,
      updated_at = v_now
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  RETURN QUERY SELECT
    CASE WHEN v_previous_status = 'generating' THEN 'owner_takeover'::TEXT ELSE 'owner'::TEXT END,
    v_row.id, v_row.status, v_row.lease_token, v_row.lease_epoch,
    v_row.lease_expires_at, NULL::TIMESTAMPTZ;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_content_rendition(UUID, TEXT, UUID, TEXT, TEXT, INTEGER, INTEGER)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_content_rendition(UUID, TEXT, UUID, TEXT, TEXT, INTEGER, INTEGER)
TO service_role;

COMMIT;
