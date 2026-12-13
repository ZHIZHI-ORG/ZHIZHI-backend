-- 039_monthly_fortune_reports.sql
-- Monthly Fortune ("流月运书") recoverable lease state machine, <= 3 profile-edit recalculation cap,
-- expired-member fallback to existing READY report, content_renditions 'monthly_fortune' extension,
-- and additive `monthly_fortune_enabled` flag on `get_content_access` (`base_membership_v1`).

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. `monthly_fortune_artifacts` table (NO terminal 'failed' state!)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.monthly_fortune_artifacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  profile_id UUID NOT NULL REFERENCES public.bazi_profiles(id) ON DELETE CASCADE,
  liuyue_key TEXT NOT NULL CHECK (length(btrim(liuyue_key)) BETWEEN 4 AND 32),
  input_hash TEXT NOT NULL CHECK (length(btrim(input_hash)) BETWEEN 16 AND 128),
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
  history_record_id UUID REFERENCES public.history_records(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  ready_at TIMESTAMPTZ,
  CONSTRAINT monthly_fortune_artifacts_unique_identity UNIQUE (user_id, liuyue_key, input_hash),
  CONSTRAINT monthly_fortune_artifacts_status_shape CHECK (
    (status = 'generating' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL AND next_retry_at IS NULL AND report_content IS NULL AND ready_at IS NULL)
    OR (status = 'retry_wait' AND lease_token IS NULL AND lease_expires_at IS NULL AND next_retry_at IS NOT NULL AND report_content IS NULL AND ready_at IS NULL)
    OR (status = 'ready' AND lease_token IS NULL AND lease_expires_at IS NULL AND next_retry_at IS NULL AND report_content IS NOT NULL AND ready_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_monthly_fortune_user_liuyue_ready
  ON public.monthly_fortune_artifacts(user_id, liuyue_key, ready_at DESC)
  WHERE status = 'ready';

CREATE INDEX IF NOT EXISTS idx_monthly_fortune_user_liuyue_created
  ON public.monthly_fortune_artifacts(user_id, liuyue_key, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_monthly_fortune_active_generating
  ON public.monthly_fortune_artifacts(status, lease_expires_at)
  WHERE status = 'generating';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. READY immutability trigger & Row Level Security
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.protect_ready_monthly_fortune_artifact()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.status = 'ready' THEN
    -- Allow attaching or cascading `history_record_id` only while keeping `report_content`,
    -- `facts_snapshot`, `status`, `ready_at`, and all identity columns strictly immutable.
    IF (to_jsonb(NEW) - 'history_record_id' - 'updated_at')
       = (to_jsonb(OLD) - 'history_record_id' - 'updated_at') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'READY monthly fortune artifacts and report_content are immutable'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.profile_id IS DISTINCT FROM OLD.profile_id
     OR NEW.liuyue_key IS DISTINCT FROM OLD.liuyue_key
     OR NEW.input_hash IS DISTINCT FROM OLD.input_hash
     OR NEW.source_locale IS DISTINCT FROM OLD.source_locale THEN
    RAISE EXCEPTION 'Monthly fortune artifact identity is immutable'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status = 'generating'
     AND NEW.status NOT IN ('generating', 'retry_wait', 'ready') THEN
    RAISE EXCEPTION 'Invalid monthly fortune transition: % -> %', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;

  IF OLD.status = 'retry_wait'
     AND NEW.status NOT IN ('generating', 'retry_wait') THEN
    RAISE EXCEPTION 'Invalid monthly fortune transition: % -> %', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_ready_monthly_fortune_artifact_trigger ON public.monthly_fortune_artifacts;
CREATE TRIGGER protect_ready_monthly_fortune_artifact_trigger
  BEFORE UPDATE ON public.monthly_fortune_artifacts
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_ready_monthly_fortune_artifact();

ALTER TABLE public.monthly_fortune_artifacts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS monthly_fortune_artifacts_select_own ON public.monthly_fortune_artifacts;
CREATE POLICY monthly_fortune_artifacts_select_own
  ON public.monthly_fortune_artifacts
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

REVOKE ALL ON TABLE public.monthly_fortune_artifacts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.monthly_fortune_artifacts TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Atomic Claim / Finalize / Retry-Wait / History-Link RPCs
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.claim_monthly_fortune_artifact(
  p_user_id UUID,
  p_profile_id UUID,
  p_liuyue_key TEXT,
  p_input_hash TEXT,
  p_source_locale TEXT DEFAULT 'zh-Hans',
  p_facts_snapshot JSONB DEFAULT NULL,
  p_allow_sandbox BOOLEAN DEFAULT false,
  p_lease_ttl_seconds INTEGER DEFAULT 180,
  p_max_recalculations INTEGER DEFAULT 3,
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
  recalculation_count INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_exact public.monthly_fortune_artifacts%ROWTYPE;
  v_latest_ready public.monthly_fortune_artifacts%ROWTYPE;
  v_active_month_row public.monthly_fortune_artifacts%ROWTYPE;
  v_ready_count INTEGER := 0;
  v_distinct_count INTEGER := 0;
  v_recalc_used INTEGER := 0;
  v_global_active_count INTEGER := 0;
  v_member_until TIMESTAMPTZ;
  v_is_member BOOLEAN := false;
  v_token UUID;
  v_prev_status TEXT;
BEGIN
  IF p_user_id IS NULL
     OR p_profile_id IS NULL
     OR p_liuyue_key IS NULL OR length(btrim(p_liuyue_key)) NOT BETWEEN 4 AND 32
     OR p_input_hash IS NULL OR length(btrim(p_input_hash)) NOT BETWEEN 16 AND 128
     OR p_source_locale IS NULL OR p_source_locale NOT IN ('zh-Hans', 'en')
     OR p_lease_ttl_seconds IS NULL OR p_lease_ttl_seconds NOT BETWEEN 5 AND 300
     OR p_max_recalculations IS NULL OR p_max_recalculations NOT BETWEEN 0 AND 10
     OR p_max_active_generations IS NULL OR p_max_active_generations NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'invalid monthly fortune claim parameters'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
  FROM public.bazi_profiles AS profile
  WHERE profile.id = p_profile_id
    AND profile.owner_user_id = p_user_id
    AND profile.deleted_at IS NULL
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile is not owned by user'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(concat_ws('|', 'monthly-fortune', p_user_id::TEXT, p_liuyue_key), 0)
  );
  v_now := clock_timestamp();

  -- 1. Lock any existing rows for (user_id, liuyue_key) to enforce single-flight and <= 3 recalcs atomically.
  PERFORM 1
  FROM public.monthly_fortune_artifacts AS m
  WHERE m.user_id = p_user_id
    AND m.liuyue_key = p_liuyue_key
  FOR UPDATE;

  -- Count only `ready` and actively leased `generating` rows toward recalculation limits;
  -- transient `retry_wait` failures must never consume a user's monthly recalculation slots.
  SELECT
    COUNT(*) FILTER (
      WHERE (m.status = 'ready' AND m.report_content IS NOT NULL)
         OR (m.status = 'generating' AND m.lease_expires_at > v_now)
    ),
    COUNT(*) FILTER (WHERE m.status = 'ready' AND m.report_content IS NOT NULL)
  INTO v_distinct_count, v_ready_count
  FROM public.monthly_fortune_artifacts AS m
  WHERE m.user_id = p_user_id
    AND m.liuyue_key = p_liuyue_key;

  v_recalc_used := GREATEST(0, v_ready_count - 1);

  SELECT m.*
  INTO v_latest_ready
  FROM public.monthly_fortune_artifacts AS m
  WHERE m.user_id = p_user_id
    AND m.liuyue_key = p_liuyue_key
    AND m.status = 'ready'
    AND m.report_content IS NOT NULL
  ORDER BY m.ready_at DESC NULLS LAST, m.created_at DESC, m.id DESC
  LIMIT 1;

  SELECT m.*
  INTO v_exact
  FROM public.monthly_fortune_artifacts AS m
  WHERE m.user_id = p_user_id
    AND m.liuyue_key = p_liuyue_key
    AND m.input_hash = p_input_hash
  LIMIT 1;

  -- Exact input_hash already READY: always readable regardless of current membership state.
  IF v_exact.id IS NOT NULL AND v_exact.status = 'ready' THEN
    RETURN QUERY SELECT
      'ready'::TEXT,
      v_exact.id,
      v_exact.status,
      NULL::UUID,
      v_exact.lease_epoch,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ,
      v_recalc_used;
    RETURN;
  END IF;

  -- Check membership status.
  v_member_until := public.content_member_until(p_user_id, COALESCE(p_allow_sandbox, false), v_now);
  v_is_member := (v_member_until IS NOT NULL AND v_member_until > v_now);

  IF NOT v_is_member THEN
    -- Expired member with an older READY row for this month can still read it!
    IF v_latest_ready.id IS NOT NULL THEN
      RETURN QUERY SELECT
        'ready_expired_member'::TEXT,
        v_latest_ready.id,
        v_latest_ready.status,
        NULL::UUID,
        v_latest_ready.lease_epoch,
        NULL::TIMESTAMPTZ,
        NULL::TIMESTAMPTZ,
        v_recalc_used;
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
      0;
    RETURN;
  END IF;

  -- Active member: check if another row in this (user_id, liuyue_key) is currently generating.
  SELECT m.*
  INTO v_active_month_row
  FROM public.monthly_fortune_artifacts AS m
  WHERE m.user_id = p_user_id
    AND m.liuyue_key = p_liuyue_key
    AND m.status = 'generating'
    AND m.lease_expires_at > v_now
    AND (v_exact.id IS NULL OR m.id <> v_exact.id)
  ORDER BY m.lease_expires_at DESC
  LIMIT 1;

  IF v_active_month_row.id IS NOT NULL THEN
    RETURN QUERY SELECT
      'join'::TEXT,
      v_active_month_row.id,
      v_active_month_row.status,
      NULL::UUID,
      v_active_month_row.lease_epoch,
      v_active_month_row.lease_expires_at,
      NULL::TIMESTAMPTZ,
      v_recalc_used;
    RETURN;
  END IF;

  -- If `1 + p_max_recalculations` ready/active slots are already used for (user_id, liuyue_key),
  -- cap further non-ready input_hash generations (while never counting failed `retry_wait` rows).
  IF v_latest_ready.id IS NOT NULL
     AND (v_ready_count >= 1 + p_max_recalculations OR v_distinct_count >= 1 + p_max_recalculations) THEN
    RETURN QUERY SELECT
      'ready_capped'::TEXT,
      v_latest_ready.id,
      v_latest_ready.status,
      NULL::UUID,
      v_latest_ready.lease_epoch,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ,
      v_recalc_used;
    RETURN;
  END IF;

  -- Existing non-ready row for exact input_hash (join active lease, wait on backoff, or recover/takeover).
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
        v_recalc_used;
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
        v_recalc_used;
      RETURN;
    END IF;
  END IF;

  -- Global active generation concurrency guard.
  SELECT COUNT(*)
  INTO v_global_active_count
  FROM public.monthly_fortune_artifacts AS m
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
      v_recalc_used;
    RETURN;
  END IF;

  v_token := gen_random_uuid();

  IF v_exact.id IS NULL THEN
    INSERT INTO public.monthly_fortune_artifacts (
      user_id,
      profile_id,
      liuyue_key,
      input_hash,
      source_locale,
      status,
      lease_token,
      lease_epoch,
      attempt_count,
      lease_expires_at,
      facts_snapshot
    ) VALUES (
      p_user_id,
      p_profile_id,
      p_liuyue_key,
      p_input_hash,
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
      v_recalc_used;
    RETURN;
  END IF;

  v_prev_status := v_exact.status;

  UPDATE public.monthly_fortune_artifacts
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
    v_recalc_used;
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_monthly_fortune_artifact(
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

  UPDATE public.monthly_fortune_artifacts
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

CREATE OR REPLACE FUNCTION public.mark_monthly_fortune_retry_wait(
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

  UPDATE public.monthly_fortune_artifacts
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

CREATE OR REPLACE FUNCTION public.link_monthly_fortune_history_record(
  p_artifact_id UUID,
  p_user_id UUID,
  p_history_record_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_artifact_id IS NULL OR p_user_id IS NULL OR p_history_record_id IS NULL THEN
    RETURN FALSE;
  END IF;

  UPDATE public.monthly_fortune_artifacts
  SET history_record_id = p_history_record_id,
      updated_at = clock_timestamp()
  WHERE id = p_artifact_id
    AND user_id = p_user_id
    AND status = 'ready'
    AND history_record_id IS NULL;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION
  public.claim_monthly_fortune_artifact(UUID, UUID, TEXT, TEXT, TEXT, JSONB, BOOLEAN, INTEGER, INTEGER, INTEGER),
  public.finalize_monthly_fortune_artifact(UUID, UUID, UUID, BIGINT, JSONB, JSONB, TEXT, TEXT),
  public.mark_monthly_fortune_retry_wait(UUID, UUID, UUID, BIGINT, INTEGER, TEXT),
  public.link_monthly_fortune_history_record(UUID, UUID, UUID)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.claim_monthly_fortune_artifact(UUID, UUID, TEXT, TEXT, TEXT, JSONB, BOOLEAN, INTEGER, INTEGER, INTEGER),
  public.finalize_monthly_fortune_artifact(UUID, UUID, UUID, BIGINT, JSONB, JSONB, TEXT, TEXT),
  public.mark_monthly_fortune_retry_wait(UUID, UUID, UUID, BIGINT, INTEGER, TEXT),
  public.link_monthly_fortune_history_record(UUID, UUID, UUID)
TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Additive `monthly_fortune_enabled` in `get_content_access` (`base_membership_v1`)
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
-- 5. Extend `content_renditions` (`source_kind`) & `claim_content_rendition` for `'monthly_fortune'`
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
        'monthly_fortune'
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
       'monthly_fortune'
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
