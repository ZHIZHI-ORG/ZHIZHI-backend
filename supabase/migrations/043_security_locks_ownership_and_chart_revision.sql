-- ============================================================
-- 043_security_locks_ownership_and_chart_revision.sql
-- M0 Launch Security & Concurrency Hardening:
-- 1. Replace global advisory locks in daily/recommendation claims with per-user locks.
-- 2. Lift recommendation global 24h provider attempt default from 100 to 100000.
-- 3. Enforce profile.is_owner = true in daily, recommendation, and monthly claim RPCs.
-- 4. Add daily cap (free 3/day, member 20/day) to claim_content_rendition.
-- 5. Add bazi_profiles.chart_updated_at tracking natal-only birth changes.
-- ============================================================

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. bazi_profiles.chart_updated_at (natal-only revision timestamp)
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.bazi_profiles
  ADD COLUMN IF NOT EXISTS chart_updated_at TIMESTAMPTZ;

UPDATE public.bazi_profiles
SET chart_updated_at = COALESCE(updated_at, created_at, NOW())
WHERE chart_updated_at IS NULL;

ALTER TABLE public.bazi_profiles
  ALTER COLUMN chart_updated_at SET DEFAULT NOW(),
  ALTER COLUMN chart_updated_at SET NOT NULL;

CREATE OR REPLACE FUNCTION public.maintain_bazi_profile_chart_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.chart_updated_at := COALESCE(NEW.chart_updated_at, NEW.updated_at, NOW());
    RETURN NEW;
  END IF;

  IF NEW.gender IS DISTINCT FROM OLD.gender
     OR NEW.birth_year IS DISTINCT FROM OLD.birth_year
     OR NEW.birth_month IS DISTINCT FROM OLD.birth_month
     OR NEW.birth_day IS DISTINCT FROM OLD.birth_day
     OR NEW.birth_hour IS DISTINCT FROM OLD.birth_hour
     OR NEW.birth_minute IS DISTINCT FROM OLD.birth_minute
     OR NEW.is_lunar IS DISTINCT FROM OLD.is_lunar
     OR NEW.birth_timezone IS DISTINCT FROM OLD.birth_timezone
     OR NEW.birth_latitude IS DISTINCT FROM OLD.birth_latitude
     OR NEW.birth_longitude IS DISTINCT FROM OLD.birth_longitude
     OR NEW.time_basis IS DISTINCT FROM OLD.time_basis
     OR NEW.bazi_year_stem IS DISTINCT FROM OLD.bazi_year_stem
     OR NEW.bazi_year_branch IS DISTINCT FROM OLD.bazi_year_branch
     OR NEW.bazi_month_stem IS DISTINCT FROM OLD.bazi_month_stem
     OR NEW.bazi_month_branch IS DISTINCT FROM OLD.bazi_month_branch
     OR NEW.bazi_day_stem IS DISTINCT FROM OLD.bazi_day_stem
     OR NEW.bazi_day_branch IS DISTINCT FROM OLD.bazi_day_branch
     OR NEW.bazi_hour_stem IS DISTINCT FROM OLD.bazi_hour_stem
     OR NEW.bazi_hour_branch IS DISTINCT FROM OLD.bazi_hour_branch THEN
    NEW.chart_updated_at := NOW();
  ELSE
    NEW.chart_updated_at := OLD.chart_updated_at;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS maintain_bazi_profile_chart_updated_at_trigger ON public.bazi_profiles;
CREATE TRIGGER maintain_bazi_profile_chart_updated_at_trigger
  BEFORE INSERT OR UPDATE ON public.bazi_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.maintain_bazi_profile_chart_updated_at();

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Daily Fortune claim: per-user lock + is_owner = true
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.claim_daily_fortune_artifact(
  p_generation_key TEXT,
  p_user_id UUID,
  p_profile_id UUID,
  p_effective_date DATE,
  p_profile_revision_hash TEXT,
  p_profile_updated_at TIMESTAMPTZ,
  p_generation_timezone TEXT,
  p_lease_ttl_seconds INTEGER,
  p_max_active_generations INTEGER,
  p_source_locale TEXT
)
RETURNS TABLE (
  claim_outcome TEXT,
  artifact_id UUID,
  artifact_status TEXT,
  claim_lease_token UUID,
  claim_lease_epoch BIGINT,
  claim_lease_expires_at TIMESTAMPTZ,
  claim_next_attempt_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_artifact daily_fortune_artifacts%ROWTYPE;
  v_active_count INTEGER;
  v_user_active_count INTEGER;
  v_new_token UUID;
  v_previous_status TEXT;
  v_profile_updated_at TIMESTAMPTZ;
BEGIN
  IF p_source_locale IS NULL OR p_source_locale NOT IN ('zh-Hans', 'en') THEN
    RAISE EXCEPTION 'source_locale must be zh-Hans or en' USING ERRCODE = '22023';
  END IF;
  IF p_generation_key IS NULL OR length(btrim(p_generation_key)) NOT BETWEEN 1 AND 256 THEN
    RAISE EXCEPTION 'generation_key is required' USING ERRCODE = '22023';
  END IF;
  IF p_profile_revision_hash IS NULL OR length(btrim(p_profile_revision_hash)) NOT BETWEEN 1 AND 256 THEN
    RAISE EXCEPTION 'profile_revision_hash is required' USING ERRCODE = '22023';
  END IF;
  IF p_profile_updated_at IS NULL THEN
    RAISE EXCEPTION 'profile_updated_at is required' USING ERRCODE = '22023';
  END IF;
  IF p_generation_timezone IS NULL OR length(btrim(p_generation_timezone)) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'generation_timezone is required' USING ERRCODE = '22023';
  END IF;
  IF p_lease_ttl_seconds IS NULL OR p_lease_ttl_seconds < 5 OR p_lease_ttl_seconds > 300 THEN
    RAISE EXCEPTION 'lease_ttl_seconds must be between 5 and 300' USING ERRCODE = '22023';
  END IF;
  IF p_max_active_generations IS NULL OR p_max_active_generations < 1 OR p_max_active_generations > 10000 THEN
    RAISE EXCEPTION 'max_active_generations must be between 1 and 10000' USING ERRCODE = '22023';
  END IF;

  SELECT profile.updated_at
  INTO v_profile_updated_at
  FROM bazi_profiles AS profile
  WHERE profile.id = p_profile_id
    AND profile.owner_user_id = p_user_id
    AND profile.is_owner = true
    AND profile.deleted_at IS NULL
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile is not the owned self profile'
      USING ERRCODE = '42501';
  END IF;

  IF v_profile_updated_at IS NULL OR v_profile_updated_at <> p_profile_updated_at THEN
    RAISE EXCEPTION 'Profile revision changed before daily fortune claim'
      USING ERRCODE = '40001';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(concat_ws('|', 'daily-fortune-claim', p_user_id::TEXT, p_profile_id::TEXT, p_effective_date::TEXT), 0)
  );
  v_now := clock_timestamp();

  SELECT artifact.*
  INTO v_artifact
  FROM daily_fortune_artifacts AS artifact
  WHERE artifact.generation_key = p_generation_key
  FOR UPDATE;

  IF FOUND AND (
    v_artifact.user_id <> p_user_id
    OR v_artifact.profile_id <> p_profile_id
    OR v_artifact.effective_date <> p_effective_date
    OR v_artifact.profile_revision_hash <> p_profile_revision_hash
  ) THEN
    RAISE EXCEPTION 'generation_key belongs to a different identity' USING ERRCODE = '23505';
  END IF;

  IF NOT FOUND THEN
    SELECT artifact.*
    INTO v_artifact
    FROM daily_fortune_artifacts AS artifact
    WHERE artifact.user_id = p_user_id
      AND artifact.profile_id = p_profile_id
      AND artifact.effective_date = p_effective_date
      AND artifact.profile_revision_hash = p_profile_revision_hash
    FOR UPDATE;
  END IF;

  IF FOUND AND v_artifact.generation_key <> p_generation_key THEN
    RAISE EXCEPTION 'Daily fortune identity metadata is inconsistent' USING ERRCODE = '23505';
  END IF;

  IF FOUND AND v_artifact.status = 'ready' THEN
    RETURN QUERY SELECT 'ready'::TEXT, v_artifact.id, v_artifact.status, NULL::UUID,
      v_artifact.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF FOUND AND v_artifact.status = 'generating' AND v_artifact.lease_expires_at > v_now THEN
    RETURN QUERY SELECT 'join'::TEXT, v_artifact.id, v_artifact.status, NULL::UUID,
      v_artifact.lease_epoch, v_artifact.lease_expires_at, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF FOUND AND v_artifact.status = 'retry_wait' AND v_artifact.next_attempt_at > v_now THEN
    RETURN QUERY SELECT 'wait'::TEXT, v_artifact.id, v_artifact.status, NULL::UUID,
      v_artifact.lease_epoch, NULL::TIMESTAMPTZ, v_artifact.next_attempt_at;
    RETURN;
  END IF;

  SELECT COUNT(*) INTO v_user_active_count
  FROM daily_fortune_artifacts AS artifact
  WHERE artifact.user_id = p_user_id
    AND artifact.status = 'generating'
    AND artifact.lease_expires_at > v_now
    AND (v_artifact.id IS NULL OR artifact.id <> v_artifact.id);

  IF v_user_active_count > 0 THEN
    RETURN QUERY SELECT 'busy'::TEXT,
      CASE WHEN v_artifact.id IS NULL THEN NULL::UUID ELSE v_artifact.id END,
      CASE WHEN v_artifact.id IS NULL THEN NULL::TEXT ELSE v_artifact.status END,
      NULL::UUID,
      CASE WHEN v_artifact.id IS NULL THEN 0::BIGINT ELSE v_artifact.lease_epoch END,
      NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  SELECT COUNT(*) INTO v_active_count
  FROM daily_fortune_artifacts AS artifact
  WHERE artifact.status = 'generating'
    AND artifact.lease_expires_at > v_now
    AND (v_artifact.id IS NULL OR artifact.id <> v_artifact.id);

  IF v_active_count >= p_max_active_generations THEN
    RETURN QUERY SELECT 'busy'::TEXT,
      CASE WHEN v_artifact.id IS NULL THEN NULL::UUID ELSE v_artifact.id END,
      CASE WHEN v_artifact.id IS NULL THEN NULL::TEXT ELSE v_artifact.status END,
      NULL::UUID,
      CASE WHEN v_artifact.id IS NULL THEN 0::BIGINT ELSE v_artifact.lease_epoch END,
      NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_new_token := gen_random_uuid();

  IF v_artifact.id IS NULL THEN
    INSERT INTO daily_fortune_artifacts (
      generation_key, user_id, profile_id, effective_date,
      profile_revision_hash, profile_updated_at, generation_timezone, source_locale,
      status, lease_token, lease_epoch, lease_expires_at, attempt_count
    ) VALUES (
      p_generation_key, p_user_id, p_profile_id, p_effective_date,
      p_profile_revision_hash, p_profile_updated_at, p_generation_timezone, p_source_locale,
      'generating', v_new_token, 1, v_now + make_interval(secs => p_lease_ttl_seconds), 1
    ) RETURNING * INTO v_artifact;

    RETURN QUERY SELECT 'owner'::TEXT, v_artifact.id, v_artifact.status,
      v_artifact.lease_token, v_artifact.lease_epoch, v_artifact.lease_expires_at, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_previous_status := v_artifact.status;

  UPDATE daily_fortune_artifacts AS artifact
  SET generation_timezone = p_generation_timezone,
      status = 'generating',
      lease_token = v_new_token,
      lease_epoch = artifact.lease_epoch + 1,
      lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
      attempt_count = artifact.attempt_count + 1,
      next_attempt_at = NULL
  WHERE artifact.id = v_artifact.id
    AND (
      (artifact.status = 'generating' AND artifact.lease_expires_at <= v_now)
      OR (artifact.status = 'retry_wait' AND artifact.next_attempt_at <= v_now)
    )
  RETURNING artifact.* INTO v_artifact;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'daily fortune claim state changed unexpectedly' USING ERRCODE = '40001';
  END IF;

  RETURN QUERY SELECT
    CASE WHEN v_previous_status = 'generating' THEN 'owner_takeover'::TEXT ELSE 'owner'::TEXT END,
    v_artifact.id, v_artifact.status, v_artifact.lease_token, v_artifact.lease_epoch,
    v_artifact.lease_expires_at, NULL::TIMESTAMPTZ;
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Recommendation claim: per-user lock + is_owner = true + lifted global cap
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.claim_recommendation_batch(
  p_generation_key TEXT,
  p_user_id UUID,
  p_profile_id UUID,
  p_after_batch_id UUID,
  p_effective_date DATE,
  p_profile_revision_hash TEXT,
  p_profile_updated_at TIMESTAMPTZ,
  p_generation_timezone TEXT,
  p_input_hash TEXT,
  p_valid_until TIMESTAMPTZ,
  p_lease_ttl_seconds INTEGER,
  p_max_active_generations INTEGER,
  p_max_new_batches_per_24h INTEGER,
  p_max_attempts_per_batch INTEGER,
  p_max_provider_attempts_global_per_24h INTEGER,
  p_source_locale TEXT
)
RETURNS TABLE (
  claim_outcome TEXT,
  batch_id UUID,
  batch_status TEXT,
  claim_lease_token UUID,
  claim_lease_epoch BIGINT,
  claim_lease_expires_at TIMESTAMPTZ,
  claim_next_attempt_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_batch recommendation_batches%ROWTYPE;
  v_key_batch recommendation_batches%ROWTYPE;
  v_active_count INTEGER;
  v_user_active_count INTEGER;
  v_user_new_batch_count INTEGER;
  v_global_provider_attempt_count BIGINT;
  v_profile_updated_at TIMESTAMPTZ;
  v_new_token UUID;
  v_previous_status TEXT;
BEGIN
  IF p_source_locale IS NULL OR p_source_locale NOT IN ('zh-Hans', 'en') THEN
    RAISE EXCEPTION 'source_locale must be zh-Hans or en' USING ERRCODE = '22023';
  END IF;
  IF p_generation_key IS NULL OR length(btrim(p_generation_key)) NOT BETWEEN 1 AND 256 THEN
    RAISE EXCEPTION 'generation_key is required' USING ERRCODE = '22023';
  END IF;
  IF p_profile_revision_hash IS NULL OR length(btrim(p_profile_revision_hash)) NOT BETWEEN 1 AND 256 THEN
    RAISE EXCEPTION 'profile_revision_hash is required' USING ERRCODE = '22023';
  END IF;
  IF p_profile_updated_at IS NULL THEN
    RAISE EXCEPTION 'profile_updated_at is required' USING ERRCODE = '22023';
  END IF;
  IF p_generation_timezone IS NULL OR length(btrim(p_generation_timezone)) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'generation_timezone is required' USING ERRCODE = '22023';
  END IF;
  IF p_input_hash IS NULL OR length(btrim(p_input_hash)) NOT BETWEEN 1 AND 256 THEN
    RAISE EXCEPTION 'input_hash is required' USING ERRCODE = '22023';
  END IF;
  IF p_effective_date IS NULL OR p_valid_until IS NULL THEN
    RAISE EXCEPTION 'effective_date and valid_until are required' USING ERRCODE = '22023';
  END IF;
  IF p_lease_ttl_seconds IS NULL OR p_lease_ttl_seconds < 130 OR p_lease_ttl_seconds > 300 THEN
    RAISE EXCEPTION 'lease_ttl_seconds must be between 130 and 300' USING ERRCODE = '22023';
  END IF;
  IF p_max_active_generations IS NULL OR p_max_active_generations < 1 OR p_max_active_generations > 10000 THEN
    RAISE EXCEPTION 'max_active_generations must be between 1 and 10000' USING ERRCODE = '22023';
  END IF;
  IF p_max_new_batches_per_24h IS NULL OR p_max_new_batches_per_24h < 1 OR p_max_new_batches_per_24h > 50 THEN
    RAISE EXCEPTION 'max_new_batches_per_24h must be between 1 and 50' USING ERRCODE = '22023';
  END IF;
  IF p_max_attempts_per_batch IS NULL OR p_max_attempts_per_batch < 1 OR p_max_attempts_per_batch > 10 THEN
    RAISE EXCEPTION 'max_attempts_per_batch must be between 1 and 10' USING ERRCODE = '22023';
  END IF;
  IF p_max_provider_attempts_global_per_24h IS NULL OR p_max_provider_attempts_global_per_24h < 1 OR p_max_provider_attempts_global_per_24h > 1000000 THEN
    RAISE EXCEPTION 'max_provider_attempts_global_per_24h must be between 1 and 1000000' USING ERRCODE = '22023';
  END IF;

  SELECT profile.updated_at
  INTO v_profile_updated_at
  FROM bazi_profiles AS profile
  WHERE profile.id = p_profile_id
    AND profile.owner_user_id = p_user_id
    AND profile.is_owner = true
    AND profile.deleted_at IS NULL
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile is not the owned self profile'
      USING ERRCODE = '42501';
  END IF;

  IF v_profile_updated_at IS NULL OR v_profile_updated_at <> p_profile_updated_at THEN
    RAISE EXCEPTION 'Profile revision changed before recommendation claim'
      USING ERRCODE = '40001';
  END IF;

  IF p_after_batch_id IS NOT NULL THEN
    PERFORM 1
    FROM recommendation_batches AS prior
    WHERE prior.id = p_after_batch_id
      AND prior.user_id = p_user_id
      AND prior.profile_id = p_profile_id
      AND prior.status = 'ready'
      AND prior.profile_revision_hash = p_profile_revision_hash
      AND prior.generation_timezone = p_generation_timezone
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Previous recommendation batch is not an owned READY batch'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(concat_ws('|', 'recommendation-claim', p_user_id::TEXT, p_profile_id::TEXT), 0)
  );
  v_now := clock_timestamp();

  IF p_valid_until <= v_now THEN
    RAISE EXCEPTION 'valid_until must be in the future when claiming a recommendation batch'
      USING ERRCODE = '22023';
  END IF;

  SELECT batch.* INTO v_key_batch
  FROM recommendation_batches AS batch
  WHERE batch.generation_key = p_generation_key
  FOR UPDATE;

  IF FOUND AND (
    v_key_batch.user_id <> p_user_id
    OR v_key_batch.profile_id <> p_profile_id
    OR v_key_batch.effective_date <> p_effective_date
    OR v_key_batch.profile_revision_hash <> p_profile_revision_hash
    OR v_key_batch.generation_timezone <> p_generation_timezone
    OR v_key_batch.after_batch_id IS DISTINCT FROM p_after_batch_id
  ) THEN
    RAISE EXCEPTION 'generation_key belongs to a different recommendation batch identity'
      USING ERRCODE = '23505';
  END IF;

  IF FOUND THEN
    v_batch := v_key_batch;
  ELSE
    SELECT batch.* INTO v_batch
    FROM recommendation_batches AS batch
    WHERE batch.user_id = p_user_id
      AND batch.profile_id = p_profile_id
      AND batch.effective_date = p_effective_date
      AND batch.profile_revision_hash = p_profile_revision_hash
      AND batch.generation_timezone = p_generation_timezone
      AND batch.after_batch_id IS NOT DISTINCT FROM p_after_batch_id
    FOR UPDATE;
  END IF;

  IF v_batch.id IS NOT NULL AND v_batch.status = 'ready' THEN
    RETURN QUERY SELECT 'ready'::TEXT, v_batch.id, v_batch.status, NULL::UUID,
      v_batch.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_batch.id IS NOT NULL AND v_batch.status = 'generating' AND v_batch.lease_expires_at > v_now THEN
    RETURN QUERY SELECT 'join'::TEXT, v_batch.id, v_batch.status, NULL::UUID,
      v_batch.lease_epoch, v_batch.lease_expires_at, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_batch.id IS NOT NULL AND v_batch.status = 'retry_wait' AND v_batch.next_attempt_at > v_now THEN
    RETURN QUERY SELECT 'wait'::TEXT, v_batch.id, v_batch.status, NULL::UUID,
      v_batch.lease_epoch, NULL::TIMESTAMPTZ, v_batch.next_attempt_at;
    RETURN;
  END IF;

  IF v_batch.id IS NOT NULL AND v_batch.attempt_count >= p_max_attempts_per_batch
     AND v_batch.attempt_window_started_at + interval '24 hours' > v_now THEN
    UPDATE recommendation_batches SET status = 'retry_wait', lease_token = NULL, lease_expires_at = NULL,
      next_attempt_at = v_batch.attempt_window_started_at + interval '24 hours' WHERE id = v_batch.id;
    RETURN QUERY SELECT 'wait'::TEXT, v_batch.id, 'retry_wait'::TEXT, NULL::UUID,
      v_batch.lease_epoch, NULL::TIMESTAMPTZ, v_batch.attempt_window_started_at + interval '24 hours';
    RETURN;
  END IF;

  SELECT COUNT(*) INTO v_global_provider_attempt_count
  FROM recommendation_provider_attempts AS attempt
  WHERE attempt.attempted_at > v_now - INTERVAL '24 hours';

  IF v_global_provider_attempt_count >= p_max_provider_attempts_global_per_24h THEN
    RETURN QUERY SELECT 'global_limit'::TEXT,
      CASE WHEN v_batch.id IS NULL THEN NULL::UUID ELSE v_batch.id END,
      CASE WHEN v_batch.id IS NULL THEN NULL::TEXT ELSE v_batch.status END,
      NULL::UUID,
      CASE WHEN v_batch.id IS NULL THEN 0::BIGINT ELSE v_batch.lease_epoch END,
      NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_batch.id IS NULL THEN
    SELECT COUNT(*) INTO v_user_new_batch_count
    FROM recommendation_batches AS batch
    WHERE batch.user_id = p_user_id
      AND batch.created_at > v_now - INTERVAL '24 hours';

    IF v_user_new_batch_count >= p_max_new_batches_per_24h THEN
      RETURN QUERY SELECT 'daily_limit'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID,
        0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;
  END IF;

  SELECT COUNT(*) INTO v_user_active_count
  FROM recommendation_batches AS batch
  WHERE batch.user_id = p_user_id
    AND batch.status = 'generating'
    AND batch.lease_expires_at > v_now
    AND (v_batch.id IS NULL OR batch.id <> v_batch.id);

  IF v_user_active_count > 0 THEN
    RETURN QUERY SELECT 'busy'::TEXT,
      CASE WHEN v_batch.id IS NULL THEN NULL::UUID ELSE v_batch.id END,
      CASE WHEN v_batch.id IS NULL THEN NULL::TEXT ELSE v_batch.status END,
      NULL::UUID,
      CASE WHEN v_batch.id IS NULL THEN 0::BIGINT ELSE v_batch.lease_epoch END,
      NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  SELECT COUNT(*) INTO v_active_count
  FROM recommendation_batches AS batch
  WHERE batch.status = 'generating'
    AND batch.lease_expires_at > v_now
    AND (v_batch.id IS NULL OR batch.id <> v_batch.id);

  IF v_active_count >= p_max_active_generations THEN
    RETURN QUERY SELECT 'busy'::TEXT,
      CASE WHEN v_batch.id IS NULL THEN NULL::UUID ELSE v_batch.id END,
      CASE WHEN v_batch.id IS NULL THEN NULL::TEXT ELSE v_batch.status END,
      NULL::UUID,
      CASE WHEN v_batch.id IS NULL THEN 0::BIGINT ELSE v_batch.lease_epoch END,
      NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_new_token := gen_random_uuid();

  IF v_batch.id IS NULL THEN
    INSERT INTO recommendation_batches (
      generation_key, user_id, profile_id, after_batch_id, effective_date,
      profile_revision_hash, profile_updated_at, generation_timezone, input_hash,
      valid_until, source_locale, status, lease_token, lease_epoch, lease_expires_at, attempt_count
    ) VALUES (
      p_generation_key, p_user_id, p_profile_id, p_after_batch_id, p_effective_date,
      p_profile_revision_hash, p_profile_updated_at, p_generation_timezone, p_input_hash,
      p_valid_until, p_source_locale, 'generating', v_new_token, 1,
      v_now + make_interval(secs => p_lease_ttl_seconds), 1
    ) RETURNING * INTO v_batch;

    INSERT INTO recommendation_provider_attempts (attempted_at) VALUES (v_now);

    RETURN QUERY SELECT 'owner'::TEXT, v_batch.id, v_batch.status,
      v_batch.lease_token, v_batch.lease_epoch, v_batch.lease_expires_at, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_previous_status := v_batch.status;

  UPDATE recommendation_batches AS batch
  SET generation_key = p_generation_key,
      profile_updated_at = p_profile_updated_at,
      generation_timezone = p_generation_timezone,
      input_hash = p_input_hash,
      valid_until = p_valid_until,
      status = 'generating',
      lease_token = v_new_token,
      lease_epoch = batch.lease_epoch + 1,
      lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
      attempt_count = CASE WHEN v_batch.attempt_window_started_at + interval '24 hours' <= v_now THEN 1 ELSE batch.attempt_count + 1 END,
      attempt_window_started_at = CASE WHEN v_batch.attempt_window_started_at + interval '24 hours' <= v_now THEN v_now ELSE v_batch.attempt_window_started_at END,
      next_attempt_at = NULL
  WHERE batch.id = v_batch.id
    AND (
      (batch.status = 'generating' AND batch.lease_expires_at <= v_now)
      OR (batch.status = 'retry_wait' AND batch.next_attempt_at <= v_now)
    )
  RETURNING batch.* INTO v_batch;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'recommendation batch claim state changed unexpectedly' USING ERRCODE = '40001';
  END IF;

  INSERT INTO recommendation_provider_attempts (attempted_at) VALUES (v_now);

  RETURN QUERY SELECT
    CASE WHEN v_previous_status = 'generating' THEN 'owner_takeover'::TEXT ELSE 'owner'::TEXT END,
    v_batch.id, v_batch.status, v_batch.lease_token, v_batch.lease_epoch,
    v_batch.lease_expires_at, NULL::TIMESTAMPTZ;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_recommendation_batch(
  p_generation_key TEXT,
  p_user_id UUID,
  p_profile_id UUID,
  p_after_batch_id UUID,
  p_effective_date DATE,
  p_profile_revision_hash TEXT,
  p_profile_updated_at TIMESTAMPTZ,
  p_generation_timezone TEXT,
  p_input_hash TEXT,
  p_valid_until TIMESTAMPTZ,
  p_lease_ttl_seconds INTEGER DEFAULT 150,
  p_max_active_generations INTEGER DEFAULT 20,
  p_max_new_batches_per_24h INTEGER DEFAULT 6,
  p_max_attempts_per_batch INTEGER DEFAULT 9,
  p_max_provider_attempts_global_per_24h INTEGER DEFAULT 100000
)
RETURNS TABLE (
  claim_outcome TEXT,
  batch_id UUID,
  batch_status TEXT,
  claim_lease_token UUID,
  claim_lease_epoch BIGINT,
  claim_lease_expires_at TIMESTAMPTZ,
  claim_next_attempt_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN QUERY SELECT * FROM public.claim_recommendation_batch(
    p_generation_key, p_user_id, p_profile_id, p_after_batch_id,
    p_effective_date, p_profile_revision_hash, p_profile_updated_at,
    p_generation_timezone, p_input_hash, p_valid_until,
    p_lease_ttl_seconds, p_max_active_generations, p_max_new_batches_per_24h,
    p_max_attempts_per_batch, p_max_provider_attempts_global_per_24h, 'zh-Hans'::TEXT
  );
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Content rendition daily cap (Free 3/day, Member 20/day)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.claim_content_rendition(
  p_user_id UUID,
  p_source_kind TEXT,
  p_source_id UUID,
  p_source_locale TEXT,
  p_target_locale TEXT,
  p_lease_ttl_seconds INTEGER,
  p_max_attempts INTEGER,
  p_allow_sandbox BOOLEAN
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
  v_member_until TIMESTAMPTZ;
  v_is_member BOOLEAN := false;
  v_daily_limit INTEGER := 3;
  v_today_count INTEGER := 0;
  v_shanghai_today DATE;
BEGIN
  IF p_user_id IS NULL
     OR p_source_id IS NULL
     OR p_source_kind NOT IN (
       'daily_fortune', 'medium_batch', 'recommendation_batch',
       'insight_detail', 'insight_follow_up', 'monthly_fortune',
       'synastry_report', 'synastry_monthly', 'synastry_follow_up'
     )
     OR p_source_locale NOT IN ('zh-Hans', 'en')
     OR p_target_locale NOT IN ('zh-Hans', 'en')
     OR p_source_locale = p_target_locale
     OR p_lease_ttl_seconds IS NULL OR p_lease_ttl_seconds NOT BETWEEN 5 AND 300
     OR p_max_attempts IS NULL OR p_max_attempts NOT BETWEEN 1 AND 9 THEN
    RAISE EXCEPTION 'invalid content rendition claim parameters' USING ERRCODE = '22023';
  END IF;

  IF p_source_kind = 'daily_fortune' THEN
    SELECT source_locale INTO v_parent_locale FROM public.daily_fortune_artifacts
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND content_json IS NOT NULL FOR SHARE;
  ELSIF p_source_kind = 'medium_batch' THEN
    SELECT source_locale INTO v_parent_locale FROM public.medium_insight_batches
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND cards_json IS NOT NULL FOR SHARE;
  ELSIF p_source_kind = 'recommendation_batch' THEN
    SELECT source_locale INTO v_parent_locale FROM public.recommendation_batches
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND cards_json IS NOT NULL FOR SHARE;
  ELSIF p_source_kind = 'insight_detail' THEN
    SELECT source_locale INTO v_parent_locale FROM public.insight_card_details
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND detail_json IS NOT NULL FOR SHARE;
  ELSIF p_source_kind = 'insight_follow_up' THEN
    SELECT source_locale INTO v_parent_locale FROM public.insight_card_follow_ups
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND answer_json IS NOT NULL FOR SHARE;
  ELSIF p_source_kind = 'monthly_fortune' THEN
    SELECT source_locale INTO v_parent_locale FROM public.monthly_fortune_artifacts
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND report_content IS NOT NULL FOR SHARE;
  ELSIF p_source_kind = 'synastry_report' THEN
    SELECT source_locale INTO v_parent_locale FROM public.synastry_reports
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND report_content IS NOT NULL FOR SHARE;
  ELSIF p_source_kind = 'synastry_monthly' THEN
    SELECT source_locale INTO v_parent_locale FROM public.synastry_monthly_windows
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND monthly_content IS NOT NULL FOR SHARE;
  ELSIF p_source_kind = 'synastry_follow_up' THEN
    SELECT source_locale INTO v_parent_locale FROM public.synastry_follow_ups
    WHERE id = p_source_id AND user_id = p_user_id AND status = 'ready' AND answer_content IS NOT NULL FOR SHARE;
  END IF;

  IF v_parent_locale IS NULL THEN
    RAISE EXCEPTION 'owned READY parent content not found for rendition' USING ERRCODE = '42501';
  END IF;
  IF v_parent_locale <> p_source_locale THEN
    RAISE EXCEPTION 'parent source_locale mismatch' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(concat_ws('|', 'content-rendition-user', p_user_id::TEXT), 0)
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
      SET status = 'retry_wait', lease_token = NULL, lease_expires_at = NULL,
          next_attempt_at = v_row.attempt_window_started_at + interval '24 hours', updated_at = v_now
      WHERE id = v_row.id;
      RETURN QUERY SELECT 'wait'::TEXT, v_row.id, 'retry_wait'::TEXT, NULL::UUID,
        v_row.lease_epoch, NULL::TIMESTAMPTZ, v_row.attempt_window_started_at + interval '24 hours';
      RETURN;
    END IF;
  END IF;

  -- Daily bilingual rendition cap (only checked when minting a new rendition row)
  IF v_row.id IS NULL THEN
    v_member_until := public.content_member_until(p_user_id, COALESCE(p_allow_sandbox, false), v_now);
    v_is_member := COALESCE(v_member_until > v_now, false);
    v_daily_limit := CASE WHEN v_is_member THEN 20 ELSE 3 END;
    v_shanghai_today := (v_now AT TIME ZONE 'Asia/Shanghai')::DATE;

    SELECT COUNT(*) INTO v_today_count
    FROM public.content_renditions
    WHERE user_id = p_user_id
      AND (created_at AT TIME ZONE 'Asia/Shanghai')::DATE = v_shanghai_today
      AND (status = 'ready' OR (status = 'generating' AND lease_expires_at > v_now));

    IF v_today_count >= v_daily_limit THEN
      RETURN QUERY SELECT 'daily_limit'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID,
        0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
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
      NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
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

-- Backward-compatible 7-arg wrapper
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
BEGIN
  RETURN QUERY SELECT * FROM public.claim_content_rendition(
    p_user_id, p_source_kind, p_source_id, p_source_locale, p_target_locale,
    p_lease_ttl_seconds, p_max_attempts, false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_content_rendition(UUID, TEXT, UUID, TEXT, TEXT, INTEGER, INTEGER, BOOLEAN)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_content_rendition(UUID, TEXT, UUID, TEXT, TEXT, INTEGER, INTEGER, BOOLEAN)
  TO service_role;

REVOKE ALL ON FUNCTION public.claim_content_rendition(UUID, TEXT, UUID, TEXT, TEXT, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_content_rendition(UUID, TEXT, UUID, TEXT, TEXT, INTEGER, INTEGER)
  TO service_role;

COMMIT;
