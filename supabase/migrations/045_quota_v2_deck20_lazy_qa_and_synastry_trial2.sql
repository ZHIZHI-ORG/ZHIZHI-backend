-- ============================================================
-- 045_quota_v2_deck20_lazy_qa_and_synastry_trial2.sql
-- M1 Commercialization Quotas, 20-Card Watermark, Lazy Daily Q&A & Synastry Trial-2:
-- 1. Upgrade get_content_access to base_membership_v2 with credits & rolling quotas_v2.
-- 2. Daily Fortune 4-choose-2 unlocks & lazy 10 Q&A tables + RPCs.
-- 3. Large cover batch (20-card v5 + watermark + dwell_ms + claim_recommendation_batch_v2 + finalize_recommendation_batch_v5).
-- 4. Detail & Follow-Up V2 quotas + credits support (free 2/wk & 3/wk; member 60/mo, 80/mo, 12/mo FU).
-- 5. Medium cover batch V3 (free 1/7d 4/mo; member 2/7d 8/mo 24h cooldown + watermark + credits).
-- 6. Monthly Fortune (is_owner=true, current solar month only for quota, 0 free recalc, credits bypass).
-- 7. Synastry: Free lifetime 1x trial_2 + Member 2/mo full_5 + backfill_3_to_5 + 0 free monthly/FU + credits.
-- ============================================================

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Schema additions for funding_source, credit_reservation_id, batch_seq, dwell_ms, synastry trial_2
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.recommendation_batches
  ADD COLUMN IF NOT EXISTS batch_seq INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS funding_source TEXT NOT NULL DEFAULT 'quota'
    CHECK (funding_source IN ('quota', 'credits')),
  ADD COLUMN IF NOT EXISTS credit_reservation_id UUID;

ALTER TABLE public.recommendation_events
  ADD COLUMN IF NOT EXISTS dwell_ms INTEGER CHECK (dwell_ms IS NULL OR dwell_ms >= 0);

CREATE INDEX IF NOT EXISTS idx_recommendation_events_valid_exposure
  ON public.recommendation_events (user_id, batch_id, candidate_id)
  WHERE event_type = 'exposure' AND dwell_ms >= 1500;

-- Drop 30-card v4 constraints and install v4(30) | v5(20) constraints allowing watermark continuation
ALTER TABLE public.recommendation_batches
  DROP CONSTRAINT IF EXISTS recommendation_batch_cards_shape_v4,
  DROP CONSTRAINT IF EXISTS recommendation_batch_pool_shape_v4,
  DROP CONSTRAINT IF EXISTS recommendation_batch_complete_deck_v4;

ALTER TABLE public.recommendation_batches
  ADD CONSTRAINT recommendation_batch_cards_shape_v5 CHECK (
    cards_json IS NULL OR (
      jsonb_typeof(cards_json->'deck_cards') = 'array'
      AND jsonb_typeof(cards_json->'center_cards') = 'array'
      AND jsonb_array_length(cards_json->'center_cards') = 0
      AND (
        (output_schema_version = 'recommendation_output_v4' AND jsonb_array_length(cards_json->'deck_cards') = 30)
        OR (output_schema_version = 'recommendation_output_v5' AND jsonb_array_length(cards_json->'deck_cards') = 20)
      )
    ) IS TRUE
  ) NOT VALID,
  ADD CONSTRAINT recommendation_batch_pool_shape_v5 CHECK (
    candidate_pool_json IS NULL OR (
      candidate_pool_json->>'pool_version' = 'recommendation_pool_v2'
      AND jsonb_typeof(candidate_pool_json->'candidates') = 'array'
      AND (
        (output_schema_version = 'recommendation_output_v4' AND jsonb_array_length(candidate_pool_json->'candidates') = 30)
        OR (output_schema_version = 'recommendation_output_v5' AND jsonb_array_length(candidate_pool_json->'candidates') = 20)
      )
    ) IS TRUE
  ) NOT VALID,
  ADD CONSTRAINT recommendation_batch_complete_deck_v5 CHECK (
    status <> 'ready' OR (
      generation_kind = 'ai' AND pool_source_batch_id IS NULL
      AND cards_json IS NOT NULL AND candidate_pool_json IS NOT NULL
      AND selection_context_json IS NOT NULL AND generation_metrics_json IS NOT NULL
    )
  ) NOT VALID;

CREATE UNIQUE INDEX IF NOT EXISTS idx_recommendation_batches_user_batch_seq
  ON public.recommendation_batches (user_id, profile_id, effective_date, batch_seq)
  WHERE batch_seq > 1;

ALTER TABLE public.medium_insight_batches
  ADD COLUMN IF NOT EXISTS batch_seq INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS funding_source TEXT NOT NULL DEFAULT 'quota'
    CHECK (funding_source IN ('quota', 'credits')),
  ADD COLUMN IF NOT EXISTS credit_reservation_id UUID;

ALTER TABLE public.insight_card_details
  ADD COLUMN IF NOT EXISTS funding_source TEXT NOT NULL DEFAULT 'quota'
    CHECK (funding_source IN ('quota', 'credits')),
  ADD COLUMN IF NOT EXISTS credit_reservation_id UUID;

ALTER TABLE public.insight_card_follow_ups
  ADD COLUMN IF NOT EXISTS funding_source TEXT NOT NULL DEFAULT 'quota'
    CHECK (funding_source IN ('quota', 'credits')),
  ADD COLUMN IF NOT EXISTS credit_reservation_id UUID;

ALTER TABLE public.monthly_fortune_artifacts
  ADD COLUMN IF NOT EXISTS funding_source TEXT NOT NULL DEFAULT 'quota'
    CHECK (funding_source IN ('quota', 'credits')),
  ADD COLUMN IF NOT EXISTS credit_reservation_id UUID;

ALTER TABLE public.synastry_partner_slots
  ADD COLUMN IF NOT EXISTS unlocked_month TEXT,
  ADD COLUMN IF NOT EXISTS unlock_kind TEXT NOT NULL DEFAULT 'member_quota'
    CHECK (unlock_kind IN ('free_trial_2', 'member_quota', 'credits'));

ALTER TABLE public.synastry_reports
  ADD COLUMN IF NOT EXISTS section_mode TEXT NOT NULL DEFAULT 'full_5'
    CHECK (section_mode IN ('trial_2', 'full_5')),
  ADD COLUMN IF NOT EXISTS trial_source_report_id UUID REFERENCES public.synastry_reports(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS funding_source TEXT NOT NULL DEFAULT 'quota'
    CHECK (funding_source IN ('quota', 'credits')),
  ADD COLUMN IF NOT EXISTS credit_reservation_id UUID;

ALTER TABLE public.synastry_reports
  DROP CONSTRAINT IF EXISTS synastry_reports_unique_identity;

ALTER TABLE public.synastry_reports
  ADD CONSTRAINT synastry_reports_unique_identity_v2
    UNIQUE (user_id, self_profile_id, partner_profile_id, context, input_hash, section_mode);

ALTER TABLE public.synastry_follow_ups
  ADD COLUMN IF NOT EXISTS funding_source TEXT NOT NULL DEFAULT 'quota'
    CHECK (funding_source IN ('quota', 'credits')),
  ADD COLUMN IF NOT EXISTS credit_reservation_id UUID;

CREATE TABLE IF NOT EXISTS public.user_synastry_trial_claims (
  user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  partner_profile_id UUID NOT NULL REFERENCES public.bazi_profiles(id) ON DELETE CASCADE,
  context TEXT NOT NULL CHECK (context IN ('crush', 'dating', 'marriage', 'business', 'close_friend')),
  report_id UUID REFERENCES public.synastry_reports(id) ON DELETE SET NULL,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.user_synastry_trial_claims ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_synastry_trial_claims_select_own ON public.user_synastry_trial_claims;
CREATE POLICY user_synastry_trial_claims_select_own
  ON public.user_synastry_trial_claims FOR SELECT TO authenticated USING (auth.uid() = user_id);
REVOKE ALL ON TABLE public.user_synastry_trial_claims FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_synastry_trial_claims TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Daily Fortune 4-choose-2 Scene Unlocks & Lazy 10 Q&A Tables + RPCs
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.daily_fortune_scene_unlocks (
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  artifact_id UUID NOT NULL REFERENCES public.daily_fortune_artifacts(id) ON DELETE CASCADE,
  item_key TEXT NOT NULL CHECK (item_key ~ '^(career|wealth|love|health):[01]$'),
  unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, artifact_id, item_key)
);

ALTER TABLE public.daily_fortune_scene_unlocks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS daily_fortune_scene_unlocks_select_own ON public.daily_fortune_scene_unlocks;
CREATE POLICY daily_fortune_scene_unlocks_select_own
  ON public.daily_fortune_scene_unlocks FOR SELECT TO authenticated USING (auth.uid() = user_id);
REVOKE ALL ON TABLE public.daily_fortune_scene_unlocks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.daily_fortune_scene_unlocks TO service_role;

CREATE OR REPLACE FUNCTION public.unlock_daily_fortune_scene(
  p_user_id UUID,
  p_artifact_id UUID,
  p_item_key TEXT,
  p_allow_sandbox BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_member_until TIMESTAMPTZ;
  v_is_member BOOLEAN := false;
  v_existing TEXT[];
BEGIN
  IF p_user_id IS NULL OR p_artifact_id IS NULL
     OR p_item_key IS NULL
     OR p_item_key !~ '^(career|wealth|love|health):[01]$' THEN
    RAISE EXCEPTION 'INVALID_SCENE_UNLOCK' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
  FROM public.daily_fortune_artifacts
  WHERE id = p_artifact_id AND user_id = p_user_id AND status = 'ready'
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'DAILY_FORTUNE_ARTIFACT_NOT_FOUND' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(concat_ws('|', 'daily-scene-unlock', p_user_id::TEXT, p_artifact_id::TEXT), 0)
  );

  v_member_until := public.content_member_until(p_user_id, COALESCE(p_allow_sandbox, false), v_now);
  v_is_member := COALESCE(v_member_until > v_now, false);

  SELECT COALESCE(array_agg(item_key ORDER BY unlocked_at ASC), ARRAY[]::TEXT[])
  INTO v_existing
  FROM public.daily_fortune_scene_unlocks
  WHERE user_id = p_user_id AND artifact_id = p_artifact_id;

  IF p_item_key = ANY(v_existing) THEN
    RETURN jsonb_build_object(
      'unlocked', true,
      'already_unlocked', true,
      'unlocked_items', to_jsonb(v_existing),
      'limit', CASE WHEN v_is_member THEN 4 ELSE 2 END
    );
  END IF;

  IF NOT v_is_member AND COALESCE(array_length(v_existing, 1), 0) >= 2 THEN
    RETURN jsonb_build_object(
      'unlocked', false,
      'already_unlocked', false,
      'reason', 'FREE_SCENE_LIMIT_REACHED',
      'unlocked_items', to_jsonb(v_existing),
      'limit', 2
    );
  END IF;

  INSERT INTO public.daily_fortune_scene_unlocks (user_id, artifact_id, item_key)
  VALUES (p_user_id, p_artifact_id, p_item_key)
  ON CONFLICT DO NOTHING;

  SELECT COALESCE(array_agg(item_key ORDER BY unlocked_at ASC), ARRAY[]::TEXT[])
  INTO v_existing
  FROM public.daily_fortune_scene_unlocks
  WHERE user_id = p_user_id AND artifact_id = p_artifact_id;

  RETURN jsonb_build_object(
    'unlocked', true,
    'already_unlocked', false,
    'unlocked_items', to_jsonb(v_existing),
    'limit', CASE WHEN v_is_member THEN 4 ELSE 2 END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.unlock_daily_fortune_scene(UUID, UUID, TEXT, BOOLEAN)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unlock_daily_fortune_scene(UUID, UUID, TEXT, BOOLEAN)
  TO service_role;

CREATE TABLE IF NOT EXISTS public.daily_fortune_qa_answers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  artifact_id UUID NOT NULL REFERENCES public.daily_fortune_artifacts(id) ON DELETE CASCADE,
  section_key TEXT NOT NULL CHECK (section_key = 'overall' OR section_key ~ '^(career|wealth|love|health):[01]$'),
  question_index SMALLINT NOT NULL CHECK (question_index IN (0, 1)),
  question_text TEXT NOT NULL,
  source_locale TEXT NOT NULL DEFAULT 'zh-Hans' CHECK (source_locale IN ('zh-Hans', 'en')),
  status TEXT NOT NULL CHECK (status IN ('generating', 'retry_wait', 'ready')),
  answer_text TEXT,
  model_used TEXT,
  lease_token UUID,
  lease_epoch BIGINT NOT NULL DEFAULT 1,
  lease_expires_at TIMESTAMPTZ,
  next_attempt_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  ready_at TIMESTAMPTZ,
  UNIQUE (artifact_id, section_key, question_index)
);

ALTER TABLE public.daily_fortune_qa_answers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS daily_fortune_qa_answers_select_own ON public.daily_fortune_qa_answers;
CREATE POLICY daily_fortune_qa_answers_select_own
  ON public.daily_fortune_qa_answers FOR SELECT TO authenticated USING (auth.uid() = user_id);
REVOKE ALL ON TABLE public.daily_fortune_qa_answers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.daily_fortune_qa_answers TO service_role;

CREATE OR REPLACE FUNCTION public.claim_daily_fortune_qa(
  p_user_id UUID,
  p_artifact_id UUID,
  p_section_key TEXT,
  p_question_index SMALLINT,
  p_question_text TEXT,
  p_source_locale TEXT DEFAULT 'zh-Hans',
  p_allow_sandbox BOOLEAN DEFAULT false,
  p_lease_ttl_seconds INTEGER DEFAULT 90
)
RETURNS TABLE (
  claim_outcome TEXT,
  qa_id UUID,
  qa_status TEXT,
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
  v_now TIMESTAMPTZ := clock_timestamp();
  v_row public.daily_fortune_qa_answers%ROWTYPE;
  v_member_until TIMESTAMPTZ;
  v_is_member BOOLEAN := false;
  v_token UUID;
BEGIN
  IF p_user_id IS NULL OR p_artifact_id IS NULL
     OR NOT (p_section_key = 'overall' OR p_section_key ~ '^(career|wealth|love|health):[01]$')
     OR p_question_index NOT IN (0, 1)
     OR p_source_locale NOT IN ('zh-Hans', 'en') THEN
    RAISE EXCEPTION 'INVALID_DAILY_QA_CLAIM' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.daily_fortune_artifacts
  WHERE id = p_artifact_id AND user_id = p_user_id AND status = 'ready' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DAILY_FORTUNE_ARTIFACT_NOT_FOUND' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(concat_ws('|', 'daily-qa', p_artifact_id::TEXT, p_section_key, p_question_index::TEXT), 0)
  );
  v_now := clock_timestamp();

  SELECT * INTO v_row FROM public.daily_fortune_qa_answers
  WHERE artifact_id = p_artifact_id AND section_key = p_section_key AND question_index = p_question_index
  FOR UPDATE;

  IF FOUND AND v_row.status = 'ready' THEN
    RETURN QUERY SELECT 'ready'::TEXT, v_row.id, v_row.status, NULL::UUID, v_row.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_member_until := public.content_member_until(p_user_id, COALESCE(p_allow_sandbox, false), v_now);
  v_is_member := COALESCE(v_member_until > v_now, false);
  IF NOT v_is_member THEN
    RETURN QUERY SELECT 'membership_required'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID, 0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_row.id IS NOT NULL THEN
    IF v_row.status = 'generating' AND v_row.lease_expires_at > v_now THEN
      RETURN QUERY SELECT 'join'::TEXT, v_row.id, v_row.status, NULL::UUID, v_row.lease_epoch, v_row.lease_expires_at, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;
    IF v_row.status = 'retry_wait' AND v_row.next_attempt_at > v_now THEN
      RETURN QUERY SELECT 'wait'::TEXT, v_row.id, v_row.status, NULL::UUID, v_row.lease_epoch, NULL::TIMESTAMPTZ, v_row.next_attempt_at;
      RETURN;
    END IF;

    v_token := gen_random_uuid();
    UPDATE public.daily_fortune_qa_answers
    SET status = 'generating', lease_token = v_token, lease_epoch = lease_epoch + 1,
        lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
        next_attempt_at = NULL, last_error = NULL, updated_at = v_now
    WHERE id = v_row.id RETURNING * INTO v_row;

    RETURN QUERY SELECT 'owner'::TEXT, v_row.id, v_row.status, v_row.lease_token, v_row.lease_epoch, v_row.lease_expires_at, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_token := gen_random_uuid();
  INSERT INTO public.daily_fortune_qa_answers (
    user_id, artifact_id, section_key, question_index, question_text, source_locale,
    status, lease_token, lease_epoch, lease_expires_at
  ) VALUES (
    p_user_id, p_artifact_id, p_section_key, p_question_index, p_question_text, p_source_locale,
    'generating', v_token, 1, v_now + make_interval(secs => p_lease_ttl_seconds)
  ) RETURNING * INTO v_row;

  RETURN QUERY SELECT 'owner'::TEXT, v_row.id, v_row.status, v_row.lease_token, v_row.lease_epoch, v_row.lease_expires_at, NULL::TIMESTAMPTZ;
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_daily_fortune_qa(
  p_qa_id UUID,
  p_user_id UUID,
  p_lease_token UUID,
  p_lease_epoch BIGINT,
  p_answer_text TEXT,
  p_model_used TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_answer_text IS NULL OR length(btrim(p_answer_text)) = 0 THEN
    RETURN FALSE;
  END IF;

  UPDATE public.daily_fortune_qa_answers
  SET status = 'ready',
      answer_text = p_answer_text,
      model_used = p_model_used,
      lease_token = NULL,
      lease_expires_at = NULL,
      next_attempt_at = NULL,
      last_error = NULL,
      ready_at = clock_timestamp(),
      updated_at = clock_timestamp()
  WHERE id = p_qa_id
    AND user_id = p_user_id
    AND status = 'generating'
    AND lease_token = p_lease_token
    AND lease_epoch = p_lease_epoch
    AND lease_expires_at > clock_timestamp();
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_daily_fortune_qa_retry_wait(
  p_qa_id UUID,
  p_user_id UUID,
  p_lease_token UUID,
  p_lease_epoch BIGINT,
  p_retry_after_seconds INTEGER DEFAULT 10,
  p_last_error TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.daily_fortune_qa_answers
  SET status = 'retry_wait',
      lease_token = NULL,
      lease_expires_at = NULL,
      next_attempt_at = clock_timestamp() + make_interval(secs => GREATEST(1, LEAST(COALESCE(p_retry_after_seconds, 10), 3600))),
      last_error = CASE WHEN p_last_error IS NULL THEN NULL ELSE left(p_last_error, 500) END,
      updated_at = clock_timestamp()
  WHERE id = p_qa_id
    AND user_id = p_user_id
    AND status = 'generating'
    AND lease_token = p_lease_token
    AND lease_epoch = p_lease_epoch;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_daily_fortune_qa(UUID, UUID, TEXT, SMALLINT, TEXT, TEXT, BOOLEAN, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_daily_fortune_qa(UUID, UUID, TEXT, SMALLINT, TEXT, TEXT, BOOLEAN, INTEGER)
  TO service_role;

REVOKE ALL ON FUNCTION public.finalize_daily_fortune_qa(UUID, UUID, UUID, BIGINT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_daily_fortune_qa(UUID, UUID, UUID, BIGINT, TEXT, TEXT)
  TO service_role;

REVOKE ALL ON FUNCTION public.mark_daily_fortune_qa_retry_wait(UUID, UUID, UUID, BIGINT, INTEGER, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_daily_fortune_qa_retry_wait(UUID, UUID, UUID, BIGINT, INTEGER, TEXT)
  TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Upgrade public.get_content_access -> base_membership_v2
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.get_content_access(
  p_user_id UUID,
  p_allow_sandbox BOOLEAN DEFAULT false,
  p_now TIMESTAMPTZ DEFAULT clock_timestamp()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := p_now;
  v_day DATE := insight_product_day(v_now);
  v_until TIMESTAMPTZ := content_member_until(p_user_id, p_allow_sandbox, v_now);
  v_is_member BOOLEAN := COALESCE(v_until > v_now, false);
  v_shanghai_today DATE := (v_now AT TIME ZONE 'Asia/Shanghai')::DATE;
  v_current_month TEXT := to_char(v_now AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM');

  v_balance INTEGER := 0;
  v_reserved_bal INTEGER := 0;
  v_refund_debt INTEGER := 0;

  v_kind TEXT;
  v_window_interval INTERVAL;
  v_limit INTEGER;
  v_used INTEGER;
  v_reserved INTEGER;
  v_large_summary JSONB;
  v_medium_summary JSONB;

  v_large_batch_today INTEGER := 0;
  v_large_batch_3d INTEGER := 0;
  v_large_batch_30d INTEGER := 0;
  v_medium_batch_7d INTEGER := 0;
  v_medium_batch_30d INTEGER := 0;
  v_large_fu_30d INTEGER := 0;
  v_synastry_fu_30d INTEGER := 0;
  v_synastry_partners_month INTEGER := 0;
  v_synastry_trial_used INTEGER := 0;
  v_rendition_today INTEGER := 0;
  v_friend_profiles_count INTEGER := 0;
  v_result JSONB;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user required' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(balance, 0), COALESCE(reserved_balance, 0)
  INTO v_balance, v_reserved_bal
  FROM public.commerce_points_balances
  WHERE user_id = p_user_id;

  SELECT COALESCE(points_owed, 0)
  INTO v_refund_debt
  FROM public.commerce_points_refund_debts
  WHERE user_id = p_user_id;

  -- Rolling window detail quotas (exclude credits-funded details)
  FOREACH v_kind IN ARRAY ARRAY['large', 'medium'] LOOP
    v_window_interval := CASE WHEN v_is_member THEN INTERVAL '30 days' ELSE INTERVAL '7 days' END;
    v_limit := CASE
      WHEN v_kind = 'large' THEN CASE WHEN v_is_member THEN 60 ELSE 2 END
      ELSE CASE WHEN v_is_member THEN 80 ELSE 3 END
    END;

    WITH canonical AS (
      SELECT DISTINCT ON (source_type, source_batch_id, source_item_id)
        source_type, source_batch_id, source_item_id, ready_at, funding_source
      FROM public.insight_card_details
      WHERE user_id = p_user_id
        AND source_type = v_kind
        AND status = 'ready'
        AND ready_at IS NOT NULL
        AND detail_json IS NOT NULL
      ORDER BY source_type, source_batch_id, source_item_id, ready_at, id
    ), reserved AS (
      SELECT DISTINCT pending.source_batch_id, pending.source_item_id
      FROM public.insight_card_details pending
      WHERE pending.user_id = p_user_id
        AND pending.source_type = v_kind
        AND pending.funding_source = 'quota'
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
      (SELECT count(*) FROM canonical WHERE funding_source = 'quota' AND ready_at > v_now - v_window_interval),
      (SELECT count(*) FROM reserved)
    INTO v_used, v_reserved;

    IF v_kind = 'large' THEN
      v_large_summary := jsonb_build_object(
        'limit', v_limit,
        'used', v_used,
        'reserved', v_reserved,
        'remaining', GREATEST(0, v_limit - v_used - v_reserved),
        'window', CASE WHEN v_is_member THEN '30d' ELSE '7d' END
      );
    ELSE
      v_medium_summary := jsonb_build_object(
        'limit', v_limit,
        'used', v_used,
        'reserved', v_reserved,
        'remaining', GREATEST(0, v_limit - v_used - v_reserved),
        'window', CASE WHEN v_is_member THEN '30d' ELSE '7d' END
      );
    END IF;
  END LOOP;

  -- Cover batch counters (exclude credits-funded batches)
  SELECT
    COUNT(*) FILTER (WHERE effective_date = v_day),
    COUNT(*) FILTER (WHERE created_at > v_now - INTERVAL '3 days'),
    COUNT(*) FILTER (WHERE created_at > v_now - INTERVAL '30 days')
  INTO v_large_batch_today, v_large_batch_3d, v_large_batch_30d
  FROM public.recommendation_batches
  WHERE user_id = p_user_id
    AND funding_source = 'quota'
    AND (status = 'ready' OR (status = 'generating' AND lease_expires_at > v_now));

  SELECT
    COUNT(*) FILTER (WHERE created_at > v_now - INTERVAL '7 days'),
    COUNT(*) FILTER (WHERE created_at > v_now - INTERVAL '30 days')
  INTO v_medium_batch_7d, v_medium_batch_30d
  FROM public.medium_insight_batches
  WHERE user_id = p_user_id
    AND funding_source = 'quota'
    AND (status = 'ready' OR (status = 'generating' AND lease_expires_at > v_now));

  SELECT COUNT(*) INTO v_large_fu_30d
  FROM public.insight_card_follow_ups
  WHERE user_id = p_user_id
    AND funding_source = 'quota'
    AND created_at > v_now - INTERVAL '30 days'
    AND (status = 'ready' OR (status = 'generating' AND lease_expires_at > v_now));

  SELECT COUNT(*) INTO v_synastry_fu_30d
  FROM public.synastry_follow_ups
  WHERE user_id = p_user_id
    AND funding_source = 'quota'
    AND created_at > v_now - INTERVAL '30 days'
    AND (status = 'ready' OR (status = 'generating' AND lease_expires_at > v_now));

  SELECT COUNT(*) INTO v_synastry_partners_month
  FROM public.synastry_partner_slots
  WHERE user_id = p_user_id
    AND unlock_kind = 'member_quota'
    AND unlocked_month = v_current_month;

  SELECT COUNT(*) INTO v_synastry_trial_used
  FROM public.user_synastry_trial_claims
  WHERE user_id = p_user_id;

  SELECT COUNT(*) INTO v_rendition_today
  FROM public.content_renditions
  WHERE user_id = p_user_id
    AND (created_at AT TIME ZONE 'Asia/Shanghai')::DATE = v_shanghai_today
    AND (status = 'ready' OR (status = 'generating' AND lease_expires_at > v_now));

  SELECT COUNT(*) INTO v_friend_profiles_count
  FROM public.bazi_profiles
  WHERE owner_user_id = p_user_id
    AND is_owner = false
    AND deleted_at IS NULL;

  v_result := jsonb_build_object(
    'user_id', p_user_id,
    'policy_version', 'base_membership_v2',
    'plan', CASE WHEN v_is_member THEN 'member' ELSE 'free' END,
    'checked_at', v_now,
    'member_until', v_until,
    'home_reading_count', CASE WHEN v_is_member THEN 5 ELSE 3 END,
    'home_follow_ups_enabled', v_is_member,
    'monthly_fortune_enabled', v_is_member,
    'synastry_free_partner_limit', 1,
    'synastry_free_follow_up_limit', 0,
    'synastry_unlimited_enabled', false,
    'product_day', v_day,
    'reset_at', (v_day + 1 + time '10:30') AT TIME ZONE 'Asia/Shanghai',
    'large', v_large_summary,
    'medium', v_medium_summary,
    'credits', jsonb_build_object(
      'balance', COALESCE(v_balance, 0),
      'reserved_balance', COALESCE(v_reserved_bal, 0),
      'available_balance', GREATEST(0, COALESCE(v_balance, 0) - COALESCE(v_reserved_bal, 0)),
      'refund_debt', COALESCE(v_refund_debt, 0),
      'member_discount_rate', CASE WHEN v_is_member THEN 0.85 ELSE 1.0 END
    ),
    'quotas_v2', jsonb_build_object(
      'large_cover_batch', jsonb_build_object(
        'used_today', v_large_batch_today,
        'used_3d', v_large_batch_3d,
        'used_30d', v_large_batch_30d,
        'daily_limit', CASE WHEN v_is_member THEN 2 ELSE 1 END,
        'monthly_limit', CASE WHEN v_is_member THEN 20 ELSE 6 END,
        'remaining_30d', GREATEST(0, (CASE WHEN v_is_member THEN 20 ELSE 6 END) - v_large_batch_30d)
      ),
      'medium_cover_batch', jsonb_build_object(
        'used_7d', v_medium_batch_7d,
        'used_30d', v_medium_batch_30d,
        'weekly_limit', CASE WHEN v_is_member THEN 2 ELSE 1 END,
        'monthly_limit', CASE WHEN v_is_member THEN 8 ELSE 4 END,
        'remaining_30d', GREATEST(0, (CASE WHEN v_is_member THEN 8 ELSE 4 END) - v_medium_batch_30d)
      ),
      'large_detail', v_large_summary,
      'medium_detail', v_medium_summary,
      'large_follow_up', jsonb_build_object(
        'limit', CASE WHEN v_is_member THEN 12 ELSE 0 END,
        'used', v_large_fu_30d,
        'remaining', GREATEST(0, (CASE WHEN v_is_member THEN 12 ELSE 0 END) - v_large_fu_30d),
        'window', '30d'
      ),
      'monthly_fortune', jsonb_build_object(
        'current_month_included', v_is_member,
        'free_recalculations', 0
      ),
      'synastry_partner', jsonb_build_object(
        'free_trial_2_used', v_synastry_trial_used,
        'free_trial_2_limit', 1,
        'member_monthly_used', v_synastry_partners_month,
        'member_monthly_limit', CASE WHEN v_is_member THEN 2 ELSE 0 END,
        'member_monthly_remaining', GREATEST(0, (CASE WHEN v_is_member THEN 2 ELSE 0 END) - v_synastry_partners_month)
      ),
      'synastry_follow_up', jsonb_build_object(
        'limit', CASE WHEN v_is_member THEN 10 ELSE 0 END,
        'used', v_synastry_fu_30d,
        'remaining', GREATEST(0, (CASE WHEN v_is_member THEN 10 ELSE 0 END) - v_synastry_fu_30d),
        'window', '30d'
      ),
      'bilingual_rendition', jsonb_build_object(
        'limit', CASE WHEN v_is_member THEN 20 ELSE 3 END,
        'used', v_rendition_today,
        'remaining', GREATEST(0, (CASE WHEN v_is_member THEN 20 ELSE 3 END) - v_rendition_today),
        'window', '1d'
      ),
      'friend_profiles', jsonb_build_object(
        'limit', CASE WHEN v_is_member THEN 30 ELSE 3 END,
        'used', v_friend_profiles_count,
        'remaining', GREATEST(0, (CASE WHEN v_is_member THEN 30 ELSE 3 END) - v_friend_profiles_count)
      )
    )
  );

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_content_access(UUID, BOOLEAN, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_content_access(UUID, BOOLEAN, TIMESTAMPTZ) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Large Cover Batch V5 Finalizer & Quota-Aware Claim V2
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.finalize_recommendation_batch_v5(
  p_batch_id UUID,
  p_user_id UUID,
  p_lease_token UUID,
  p_lease_epoch BIGINT,
  p_input_snapshot_json JSONB,
  p_cards_json JSONB,
  p_candidate_pool_json JSONB,
  p_selection_context_json JSONB,
  p_generation_metrics_json JSONB,
  p_prompt_version TEXT,
  p_output_schema_version TEXT,
  p_taxonomy_version TEXT,
  p_model_id TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_updated_id UUID;
  v_expected_count INTEGER;
  v_pool_count INTEGER;
  v_pool_unique_count INTEGER;
  v_display_count INTEGER;
  v_display_unique_count INTEGER;
BEGIN
  IF p_output_schema_version = 'recommendation_output_v5' THEN
    v_expected_count := 20;
  ELSIF p_output_schema_version = 'recommendation_output_v4' THEN
    v_expected_count := 30;
  ELSE
    RAISE EXCEPTION 'finalize requires recommendation_output_v5 or recommendation_output_v4'
      USING ERRCODE = '22023';
  END IF;

  IF p_generation_metrics_json IS NULL
     OR jsonb_typeof(p_generation_metrics_json) IS DISTINCT FROM 'object'
     OR p_generation_metrics_json ->> 'outcome' IS DISTINCT FROM 'success' THEN
    RAISE EXCEPTION 'generation metrics must describe one successful AI call' USING ERRCODE = '22023';
  END IF;

  IF p_selection_context_json IS NULL OR jsonb_typeof(p_selection_context_json) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'selection context must be an object' USING ERRCODE = '22023';
  END IF;

  IF p_candidate_pool_json IS NULL
     OR jsonb_typeof(p_candidate_pool_json) IS DISTINCT FROM 'object'
     OR p_candidate_pool_json ->> 'pool_version' IS DISTINCT FROM 'recommendation_pool_v2'
     OR jsonb_typeof(p_candidate_pool_json -> 'candidates') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_candidate_pool_json -> 'candidates') <> v_expected_count THEN
    RAISE EXCEPTION 'candidate pool must contain exactly % candidates', v_expected_count USING ERRCODE = '22023';
  END IF;

  IF p_cards_json IS NULL
     OR jsonb_typeof(p_cards_json) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_cards_json -> 'deck_cards') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_cards_json -> 'deck_cards') <> v_expected_count
     OR jsonb_typeof(p_cards_json -> 'center_cards') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_cards_json -> 'center_cards') <> 0 THEN
    RAISE EXCEPTION 'complete display must contain % deck cards and no center cards', v_expected_count USING ERRCODE = '22023';
  END IF;

  WITH pool_cards AS (
    SELECT card ->> 'candidate_id' AS candidate_id
    FROM jsonb_array_elements(p_candidate_pool_json -> 'candidates') AS card
  ),
  displayed AS (
    SELECT card ->> 'candidate_id' AS candidate_id
    FROM jsonb_array_elements(p_cards_json -> 'deck_cards') AS card
  )
  SELECT
    (SELECT COUNT(*) FROM pool_cards),
    (SELECT COUNT(DISTINCT candidate_id) FROM pool_cards),
    (SELECT COUNT(*) FROM displayed),
    (SELECT COUNT(DISTINCT candidate_id) FROM displayed)
  INTO v_pool_count, v_pool_unique_count, v_display_count, v_display_unique_count;

  IF v_pool_count <> v_expected_count OR v_pool_unique_count <> v_expected_count
     OR v_display_count <> v_expected_count OR v_display_unique_count <> v_expected_count THEN
    RAISE EXCEPTION 'candidate pool and display ids must be unique' USING ERRCODE = '22023';
  END IF;

  UPDATE public.recommendation_batches AS batch
  SET status = 'ready',
      lease_token = NULL,
      lease_expires_at = NULL,
      next_attempt_at = NULL,
      input_snapshot_json = p_input_snapshot_json,
      cards_json = p_cards_json,
      candidate_pool_json = p_candidate_pool_json,
      selection_context_json = p_selection_context_json,
      generation_metrics_json = p_generation_metrics_json,
      prompt_version = p_prompt_version,
      output_schema_version = p_output_schema_version,
      taxonomy_version = p_taxonomy_version,
      model_id = p_model_id,
      ready_at = clock_timestamp()
  FROM public.bazi_profiles AS profile
  WHERE batch.id = p_batch_id
    AND batch.user_id = p_user_id
    AND batch.generation_kind = 'ai'
    AND batch.status = 'generating'
    AND batch.lease_token = p_lease_token
    AND batch.lease_epoch = p_lease_epoch
    AND batch.valid_until > clock_timestamp()
    AND profile.id = batch.profile_id
    AND profile.owner_user_id = batch.user_id
    AND profile.is_owner = true
    AND profile.deleted_at IS NULL
    AND profile.updated_at = batch.profile_updated_at
  RETURNING batch.id INTO v_updated_id;

  RETURN v_updated_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_recommendation_batch_v5(UUID,UUID,UUID,BIGINT,JSONB,JSONB,JSONB,JSONB,JSONB,TEXT,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_recommendation_batch_v5(UUID,UUID,UUID,BIGINT,JSONB,JSONB,JSONB,JSONB,JSONB,TEXT,TEXT,TEXT,TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.claim_recommendation_batch_v2(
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
  p_max_attempts_per_batch INTEGER DEFAULT 9,
  p_max_provider_attempts_global_per_24h INTEGER DEFAULT 100000,
  p_source_locale TEXT DEFAULT 'zh-Hans',
  p_batch_seq INTEGER DEFAULT 1,
  p_trigger_reason TEXT DEFAULT 'initial',
  p_funding_source TEXT DEFAULT 'quota',
  p_credit_reservation_id UUID DEFAULT NULL,
  p_allow_sandbox BOOLEAN DEFAULT false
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
  v_profile_updated_at TIMESTAMPTZ;
  v_member_until TIMESTAMPTZ;
  v_is_member BOOLEAN := false;
  v_count_today INTEGER := 0;
  v_count_3d INTEGER := 0;
  v_count_30d INTEGER := 0;
  v_last_batch_created TIMESTAMPTZ;
  v_user_active_count INTEGER;
  v_active_count INTEGER;
  v_global_attempts BIGINT;
  v_new_token UUID;
  v_previous_status TEXT;
BEGIN
  IF p_source_locale NOT IN ('zh-Hans', 'en')
     OR p_funding_source NOT IN ('quota', 'credits')
     OR p_batch_seq IS NULL OR p_batch_seq < 1 THEN
    RAISE EXCEPTION 'invalid recommendation v2 claim parameters' USING ERRCODE = '22023';
  END IF;

  SELECT profile.updated_at INTO v_profile_updated_at
  FROM public.bazi_profiles AS profile
  WHERE profile.id = p_profile_id
    AND profile.owner_user_id = p_user_id
    AND profile.is_owner = true
    AND profile.deleted_at IS NULL
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile is not the owned self profile' USING ERRCODE = '42501';
  END IF;
  IF v_profile_updated_at IS DISTINCT FROM p_profile_updated_at THEN
    RAISE EXCEPTION 'Profile revision changed before recommendation claim' USING ERRCODE = '40001';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(concat_ws('|', 'recommendation-claim', p_user_id::TEXT, p_profile_id::TEXT), 0)
  );
  v_now := clock_timestamp();

  -- Match by generation_key or logical (user, profile, effective_date, revision, tz, batch_seq, after_batch_id)
  SELECT * INTO v_batch FROM public.recommendation_batches
  WHERE generation_key = p_generation_key FOR UPDATE;

  IF NOT FOUND THEN
    SELECT * INTO v_batch FROM public.recommendation_batches
    WHERE user_id = p_user_id
      AND profile_id = p_profile_id
      AND effective_date = p_effective_date
      AND profile_revision_hash = p_profile_revision_hash
      AND generation_timezone = p_generation_timezone
      AND batch_seq = p_batch_seq
      AND after_batch_id IS NOT DISTINCT FROM p_after_batch_id
    FOR UPDATE;
  END IF;

  IF v_batch.id IS NOT NULL THEN
    IF v_batch.status = 'ready' THEN
      RETURN QUERY SELECT 'ready'::TEXT, v_batch.id, v_batch.status, NULL::UUID, v_batch.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;
    IF v_batch.status = 'generating' AND v_batch.lease_expires_at > v_now THEN
      RETURN QUERY SELECT 'join'::TEXT, v_batch.id, v_batch.status, NULL::UUID, v_batch.lease_epoch, v_batch.lease_expires_at, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;
    IF v_batch.status = 'retry_wait' AND v_batch.next_attempt_at > v_now THEN
      RETURN QUERY SELECT 'wait'::TEXT, v_batch.id, v_batch.status, NULL::UUID, v_batch.lease_epoch, NULL::TIMESTAMPTZ, v_batch.next_attempt_at;
      RETURN;
    END IF;
  END IF;

  -- Enforce quota rules only when minting a new quota-funded batch
  IF v_batch.id IS NULL AND p_funding_source = 'quota' THEN
    v_member_until := public.content_member_until(p_user_id, COALESCE(p_allow_sandbox, false), v_now);
    v_is_member := COALESCE(v_member_until > v_now, false);

    IF NOT v_is_member AND p_trigger_reason = 'watermark' THEN
      RETURN QUERY SELECT 'membership_required'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID, 0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;

    SELECT
      COUNT(*) FILTER (WHERE effective_date = p_effective_date),
      COUNT(*) FILTER (WHERE created_at > v_now - INTERVAL '3 days'),
      COUNT(*) FILTER (WHERE created_at > v_now - INTERVAL '30 days'),
      MAX(created_at)
    INTO v_count_today, v_count_3d, v_count_30d, v_last_batch_created
    FROM public.recommendation_batches
    WHERE user_id = p_user_id
      AND funding_source = 'quota'
      AND (status = 'ready' OR (status = 'generating' AND lease_expires_at > v_now));

    IF v_is_member THEN
      IF v_count_today >= 2 OR v_count_30d >= 20 THEN
        RETURN QUERY SELECT 'quota_exhausted'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID, 0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
        RETURN;
      END IF;
      IF p_after_batch_id IS NOT NULL AND v_last_batch_created IS NOT NULL AND v_last_batch_created > v_now - INTERVAL '10 minutes' THEN
        RETURN QUERY SELECT 'cooldown'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID, 0::BIGINT, NULL::TIMESTAMPTZ, v_last_batch_created + INTERVAL '10 minutes';
        RETURN;
      END IF;
    ELSE
      IF v_count_3d >= 1 OR v_count_30d >= 6 THEN
        RETURN QUERY SELECT 'quota_exhausted'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID, 0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
        RETURN;
      END IF;
    END IF;
  END IF;

  SELECT COUNT(*) INTO v_global_attempts
  FROM public.recommendation_provider_attempts
  WHERE attempted_at > v_now - INTERVAL '24 hours';
  IF v_global_attempts >= p_max_provider_attempts_global_per_24h THEN
    RETURN QUERY SELECT 'global_limit'::TEXT, v_batch.id, v_batch.status, NULL::UUID, COALESCE(v_batch.lease_epoch, 0), NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  SELECT COUNT(*) INTO v_user_active_count
  FROM public.recommendation_batches
  WHERE user_id = p_user_id AND status = 'generating' AND lease_expires_at > v_now
    AND (v_batch.id IS NULL OR id <> v_batch.id);
  IF v_user_active_count > 0 THEN
    RETURN QUERY SELECT 'busy'::TEXT, v_batch.id, v_batch.status, NULL::UUID, COALESCE(v_batch.lease_epoch, 0), NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  SELECT COUNT(*) INTO v_active_count
  FROM public.recommendation_batches
  WHERE status = 'generating' AND lease_expires_at > v_now
    AND (v_batch.id IS NULL OR id <> v_batch.id);
  IF v_active_count >= p_max_active_generations THEN
    RETURN QUERY SELECT 'busy'::TEXT, v_batch.id, v_batch.status, NULL::UUID, COALESCE(v_batch.lease_epoch, 0), NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_new_token := gen_random_uuid();

  IF v_batch.id IS NULL THEN
    INSERT INTO public.recommendation_batches (
      generation_key, user_id, profile_id, after_batch_id, effective_date,
      profile_revision_hash, profile_updated_at, generation_timezone, input_hash,
      valid_until, source_locale, batch_seq, funding_source, credit_reservation_id,
      status, lease_token, lease_epoch, lease_expires_at, attempt_count
    ) VALUES (
      p_generation_key, p_user_id, p_profile_id, p_after_batch_id, p_effective_date,
      p_profile_revision_hash, p_profile_updated_at, p_generation_timezone, p_input_hash,
      p_valid_until, p_source_locale, p_batch_seq, p_funding_source, p_credit_reservation_id,
      'generating', v_new_token, 1, v_now + make_interval(secs => p_lease_ttl_seconds), 1
    ) RETURNING * INTO v_batch;

    INSERT INTO public.recommendation_provider_attempts (attempted_at) VALUES (v_now);

    RETURN QUERY SELECT 'owner'::TEXT, v_batch.id, v_batch.status,
      v_batch.lease_token, v_batch.lease_epoch, v_batch.lease_expires_at, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_previous_status := v_batch.status;
  UPDATE public.recommendation_batches
  SET generation_key = p_generation_key,
      profile_updated_at = p_profile_updated_at,
      input_hash = p_input_hash,
      valid_until = p_valid_until,
      funding_source = p_funding_source,
      credit_reservation_id = COALESCE(p_credit_reservation_id, credit_reservation_id),
      status = 'generating',
      lease_token = v_new_token,
      lease_epoch = lease_epoch + 1,
      lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
      attempt_count = CASE WHEN attempt_window_started_at + INTERVAL '24 hours' <= v_now THEN 1 ELSE attempt_count + 1 END,
      attempt_window_started_at = CASE WHEN attempt_window_started_at + INTERVAL '24 hours' <= v_now THEN v_now ELSE attempt_window_started_at END,
      next_attempt_at = NULL
  WHERE id = v_batch.id
    AND ((status = 'generating' AND lease_expires_at <= v_now) OR (status = 'retry_wait' AND next_attempt_at <= v_now))
  RETURNING * INTO v_batch;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'recommendation batch claim state changed unexpectedly' USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.recommendation_provider_attempts (attempted_at) VALUES (v_now);

  RETURN QUERY SELECT
    CASE WHEN v_previous_status = 'generating' THEN 'owner_takeover'::TEXT ELSE 'owner'::TEXT END,
    v_batch.id, v_batch.status, v_batch.lease_token, v_batch.lease_epoch, v_batch.lease_expires_at, NULL::TIMESTAMPTZ;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_recommendation_batch_v2(
  TEXT, UUID, UUID, UUID, DATE, TEXT, TIMESTAMPTZ, TEXT, TEXT, TIMESTAMPTZ,
  INTEGER, INTEGER, INTEGER, INTEGER, TEXT, INTEGER, TEXT, TEXT, UUID, BOOLEAN
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_recommendation_batch_v2(
  TEXT, UUID, UUID, UUID, DATE, TEXT, TIMESTAMPTZ, TEXT, TEXT, TIMESTAMPTZ,
  INTEGER, INTEGER, INTEGER, INTEGER, TEXT, INTEGER, TEXT, TEXT, UUID, BOOLEAN
) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Insight Detail & Follow-Up Claims (accept v4|v5 decks, rolling quotas, credits)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.claim_insight_card_detail(
  p_user_id UUID, p_source_type TEXT, p_source_batch_id UUID, p_source_item_id TEXT,
  p_generation_key TEXT, p_contract_version TEXT, p_prompt_version TEXT,
  p_output_schema_version TEXT, p_model_identity TEXT,
  p_lease_ttl_seconds INTEGER, p_max_attempts INTEGER, p_allow_sandbox BOOLEAN,
  p_source_locale TEXT,
  p_funding_source TEXT,
  p_credit_reservation_id UUID
)
RETURNS TABLE (
  claim_outcome TEXT, generation_id UUID, generation_status TEXT,
  claim_lease_token UUID, claim_lease_epoch BIGINT,
  claim_lease_expires_at TIMESTAMPTZ, claim_next_attempt_at TIMESTAMPTZ
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_row insight_card_details%ROWTYPE;
  v_medium medium_insight_batches%ROWTYPE;
  v_large recommendation_batches%ROWTYPE;
  v_item JSONB;
  v_rendition_item JSONB;
  v_selected JSONB;
  v_context JSONB;
  v_refs JSONB;
  v_card_refs JSONB;
  v_structure_refs JSONB;
  v_structure_facts JSONB;
  v_storage_facts JSONB;
  v_ref TEXT;
  v_structure_source TEXT;
  v_structure_ref TEXT;
  v_structure_count INTEGER;
  v_valid_structure_count INTEGER;
  v_profile_id UUID;
  v_token UUID;
  v_previous_status TEXT;
  v_quota_day DATE;
  v_active_count INTEGER;
  v_access JSONB;
BEGIN
  IF p_user_id IS NULL OR p_source_type NOT IN ('medium', 'large') OR p_source_batch_id IS NULL OR p_source_item_id IS NULL
     OR p_source_locale IS NULL OR p_source_locale NOT IN ('zh-Hans', 'en')
     OR p_funding_source NOT IN ('quota', 'credits') THEN
    RAISE EXCEPTION 'invalid source identity' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('|', 'detail-source', p_user_id, p_source_type, p_source_batch_id, p_source_item_id), 0));
  v_now := clock_timestamp();
  SELECT * INTO v_row FROM insight_card_details
  WHERE user_id = p_user_id AND source_type = p_source_type AND source_batch_id = p_source_batch_id AND source_item_id = p_source_item_id
    AND status = 'ready' AND ready_at IS NOT NULL AND detail_json IS NOT NULL
    AND contract_version = 'insight_card_content_v2' AND output_schema_version = 'insight_card_detail_output_v2'
  ORDER BY ready_at, id LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    RETURN QUERY SELECT 'ready'::TEXT, v_row.id, v_row.status, NULL::UUID,
      v_row.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ; RETURN;
  END IF;

  SELECT * INTO v_row FROM insight_card_details
  WHERE user_id = p_user_id AND source_type = p_source_type AND source_batch_id = p_source_batch_id AND source_item_id = p_source_item_id
    AND (generation_key = p_generation_key OR (status = 'generating' AND lease_expires_at > v_now))
  ORDER BY (status = 'generating' AND lease_expires_at > v_now) DESC, created_at, id LIMIT 1 FOR UPDATE;

  IF p_contract_version <> 'insight_card_content_v2'
     OR p_output_schema_version <> 'insight_card_detail_output_v2'
     OR length(p_generation_key) <> 64
     OR length(btrim(p_model_identity)) = 0
     OR p_lease_ttl_seconds NOT BETWEEN 130 AND 300
     OR p_max_attempts NOT BETWEEN 1 AND 9 THEN
    RAISE EXCEPTION 'invalid insight detail V2 claim' USING ERRCODE = '22023';
  END IF;

  IF v_row.id IS NULL THEN
    IF p_source_type = 'medium' THEN
      SELECT * INTO v_medium FROM medium_insight_batches
      WHERE id = p_source_batch_id AND user_id = p_user_id AND status = 'ready'
        AND contract_version = 'medium_insight_v2'
        AND fact_projection_version = 'medium_fact_snapshot_v3'
        AND context_projection_version = 'medium_context_snapshot_v2'
        AND generator_version = 'medium_generator_v6'
        AND output_schema_version = 'medium_insight_output_v2'
        AND fact_snapshot_json->>'version' = 'medium_fact_snapshot_v3'
        AND soft_context_snapshot_json->>'version' = 'medium_context_snapshot_v2';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'owned medium V2 source batch not found' USING ERRCODE = '42501';
      END IF;

      SELECT card || jsonb_build_object('domain', domain_row->>'domain') INTO v_item
      FROM jsonb_array_elements(v_medium.cards_json->'domains') domain_row,
        jsonb_array_elements(domain_row->'cards') card
      WHERE card->>'content_id' = p_source_item_id LIMIT 1;
      IF v_item IS NULL OR COALESCE(v_item->>'domain', '') NOT IN ('career', 'wealth', 'love', 'health', 'overall') THEN
        RAISE EXCEPTION 'medium source item not found' USING ERRCODE = '42501';
      END IF;

      IF v_medium.source_locale <> p_source_locale THEN
        SELECT card INTO v_rendition_item
        FROM public.content_renditions AS rendition,
          jsonb_array_elements(COALESCE(rendition.payload_json->'domains', '[]'::JSONB)) AS domain_row,
          jsonb_array_elements(COALESCE(domain_row->'cards', '[]'::JSONB)) AS card
        WHERE rendition.user_id = p_user_id AND rendition.source_kind = 'medium_batch'
          AND rendition.source_id = p_source_batch_id AND rendition.target_locale = p_source_locale
          AND rendition.status = 'ready' AND card->>'content_id' = p_source_item_id LIMIT 1;
        IF v_rendition_item IS NOT NULL AND jsonb_typeof(v_rendition_item->'title') = 'string'
           AND jsonb_typeof(v_rendition_item->'preview') = 'string' THEN
          v_item := v_item || jsonb_build_object('title', v_rendition_item->'title', 'preview', v_rendition_item->'preview');
        END IF;
      END IF;

      v_profile_id := v_medium.profile_id;
      v_context := v_medium.soft_context_snapshot_json;
      v_card_refs := v_item->'fact_refs';

      v_structure_refs := '[]'::JSONB;
      FOREACH v_structure_source IN ARRAY ARRAY['month_command', 'day_master_capacity', 'pattern_candidates', 'yongshen_basis']::TEXT[] LOOP
        SELECT COUNT(*), COUNT(*) FILTER (WHERE jsonb_typeof(fact->'ref') = 'string' AND length(btrim(fact->>'ref')) BETWEEN 1 AND 256), MIN(fact->>'ref')
        INTO v_structure_count, v_valid_structure_count, v_structure_ref
        FROM jsonb_array_elements(v_medium.fact_snapshot_json->'facts') fact
        WHERE fact->>'source' = v_structure_source;
        IF v_structure_count <> 1 OR v_valid_structure_count <> 1 OR v_structure_refs ? v_structure_ref THEN
          RAISE EXCEPTION 'medium structural foundation is missing or duplicated' USING ERRCODE = '22023';
        END IF;
        v_structure_refs := v_structure_refs || jsonb_build_array(v_structure_ref);
      END LOOP;

      v_refs := v_structure_refs;
      FOR v_ref IN SELECT card_ref.ref FROM jsonb_array_elements_text(v_card_refs) WITH ORDINALITY AS card_ref(ref, position) ORDER BY card_ref.position LOOP
        IF NOT v_refs ? v_ref THEN v_refs := v_refs || jsonb_build_array(v_ref); END IF;
      END LOOP;

      SELECT jsonb_set(v_medium.fact_snapshot_json, '{facts}', COALESCE(jsonb_agg(resolved.fact ORDER BY requested.position), '[]'::JSONB))
      INTO v_selected
      FROM jsonb_array_elements_text(v_refs) WITH ORDINALITY AS requested(ref, position)
      JOIN LATERAL (
        SELECT fact FROM jsonb_array_elements(v_medium.fact_snapshot_json->'facts') fact WHERE fact->>'ref' = requested.ref
      ) AS resolved ON TRUE;
    ELSE
      SELECT * INTO v_large FROM recommendation_batches
      WHERE id = p_source_batch_id AND user_id = p_user_id AND status = 'ready'
        AND output_schema_version IN ('recommendation_output_v4', 'recommendation_output_v5')
        AND taxonomy_version = 'recommendation_taxonomy_v4';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'owned large V2 source batch not found' USING ERRCODE = '42501';
      END IF;

      SELECT card INTO v_item FROM (
        SELECT value AS card FROM jsonb_array_elements(COALESCE(v_large.cards_json->'deck_cards', '[]'::JSONB))
        UNION ALL
        SELECT value AS card FROM jsonb_array_elements(COALESCE(v_large.cards_json->'center_cards', '[]'::JSONB))
      ) cards WHERE card->>'candidate_id' = p_source_item_id LIMIT 1;
      IF v_item IS NULL OR COALESCE(v_item#>>'{content_profile,domain}', '') NOT IN ('overall', 'career', 'wealth', 'love', 'health') THEN
        RAISE EXCEPTION 'large source item not found' USING ERRCODE = '42501';
      END IF;

      IF v_large.source_locale <> p_source_locale THEN
        SELECT card INTO v_rendition_item
        FROM public.content_renditions AS rendition,
          jsonb_array_elements(COALESCE(rendition.payload_json->'deck_cards', '[]'::JSONB)) AS card
        WHERE rendition.user_id = p_user_id AND rendition.source_kind = 'recommendation_batch'
          AND rendition.source_id = p_source_batch_id AND rendition.target_locale = p_source_locale
          AND rendition.status = 'ready' AND card->>'candidate_id' = p_source_item_id LIMIT 1;
        IF v_rendition_item IS NOT NULL AND jsonb_typeof(v_rendition_item->'question') = 'string'
           AND jsonb_typeof(v_rendition_item->'preview') = 'string' AND jsonb_typeof(v_rendition_item->'body') = 'string' THEN
          v_item := v_item || jsonb_build_object(
            'question', v_rendition_item->'question', 'preview', v_rendition_item->'preview', 'body', v_rendition_item->'body'
          );
        END IF;
      END IF;

      IF v_large.generation_kind <> 'ai' OR v_large.input_snapshot_json IS NULL THEN
        RAISE EXCEPTION 'large source grounding snapshot not found' USING ERRCODE = '42501';
      END IF;

      v_profile_id := v_large.profile_id;
      v_context := COALESCE(v_large.input_snapshot_json->'reality_context', '{}'::JSONB);
      v_card_refs := v_item#>'{event_hypothesis,fact_refs}';
      v_structure_facts := v_large.input_snapshot_json->'structure_facts';

      v_structure_refs := '[]'::JSONB;
      FOREACH v_structure_source IN ARRAY ARRAY['month_command', 'day_master_capacity', 'pattern_candidates', 'yongshen_basis']::TEXT[] LOOP
        SELECT COUNT(*), COUNT(*) FILTER (WHERE jsonb_typeof(fact->'ref') = 'string' AND length(btrim(fact->>'ref')) BETWEEN 1 AND 256), MIN(fact->>'ref')
        INTO v_structure_count, v_valid_structure_count, v_structure_ref
        FROM jsonb_array_elements(v_structure_facts) fact
        WHERE fact->>'source' = v_structure_source;
        IF v_structure_count <> 1 OR v_valid_structure_count <> 1 OR v_structure_refs ? v_structure_ref THEN
          RAISE EXCEPTION 'large structural foundation is missing or duplicated' USING ERRCODE = '22023';
        END IF;
        v_structure_refs := v_structure_refs || jsonb_build_array(v_structure_ref);
      END LOOP;

      v_refs := v_structure_refs;
      FOR v_ref IN SELECT card_ref.ref FROM jsonb_array_elements_text(v_card_refs) WITH ORDINALITY AS card_ref(ref, position) ORDER BY card_ref.position LOOP
        IF NOT v_refs ? v_ref THEN v_refs := v_refs || jsonb_build_array(v_ref); END IF;
      END LOOP;

      SELECT jsonb_agg(resolved.fact ORDER BY requested.position) INTO v_structure_facts
      FROM jsonb_array_elements_text(v_structure_refs) WITH ORDINALITY AS requested(ref, position)
      JOIN LATERAL (
        SELECT fact FROM jsonb_array_elements(v_large.input_snapshot_json->'structure_facts') fact WHERE fact->>'ref' = requested.ref
      ) AS resolved ON TRUE;

      SELECT COALESCE(jsonb_agg(fact), '[]'::JSONB) INTO v_storage_facts
      FROM jsonb_array_elements(v_large.input_snapshot_json->'structure_facts') fact
      WHERE fact->>'source' = 'storage_event';

      FOR v_structure_ref IN SELECT fact->>'ref' FROM jsonb_array_elements(v_storage_facts) fact ORDER BY fact->>'ref' LOOP
        IF v_structure_ref IS NOT NULL AND NOT v_refs ? v_structure_ref THEN
          v_refs := v_refs || jsonb_build_array(v_structure_ref);
        END IF;
      END LOOP;

      v_selected := jsonb_build_object(
        'contract_version', v_large.input_snapshot_json->'contract_version',
        'effective_date', v_large.input_snapshot_json->'effective_date',
        'structure_facts', v_structure_facts || v_storage_facts,
        'fortune_facts', jsonb_build_object(
          'contract_version', v_large.input_snapshot_json#>'{fortune_facts,contract_version}',
          'effective_date', v_large.input_snapshot_json#>'{fortune_facts,effective_date}',
          'natal', jsonb_build_object(
            'day_master', v_large.input_snapshot_json#>'{fortune_facts,natal,day_master}',
            'pillars', COALESCE((SELECT jsonb_agg(pillar)
              FROM jsonb_array_elements(COALESCE(v_large.input_snapshot_json#>'{fortune_facts,natal,pillars}', '[]'::JSONB)) pillar
              WHERE v_card_refs ? ('natal:pillar:' || (pillar->>'position'))), '[]'::JSONB)
          ),
          'mingli_interactions', jsonb_build_object(
            'rule_version', v_large.input_snapshot_json#>'{fortune_facts,mingli_interactions,rule_version}',
            'natal', COALESCE((SELECT jsonb_agg(interaction)
              FROM jsonb_array_elements(COALESCE(v_large.input_snapshot_json#>'{fortune_facts,mingli_interactions,natal}', '[]'::JSONB)) interaction
              WHERE v_card_refs ? ('natal:interaction:' || (interaction->>'id'))), '[]'::JSONB)
          )
        ),
        'time_windows', COALESCE((SELECT jsonb_agg(jsonb_set(
          CASE WHEN v_card_refs ? ('time:' || (window_row->>'window_key') || ':timing') THEN window_row ELSE window_row - 'timing' END,
          '{interactions}',
          COALESCE((SELECT jsonb_agg(interaction)
            FROM jsonb_array_elements(COALESCE(window_row->'interactions', '[]'::JSONB)) interaction
            WHERE v_card_refs ? ('time:' || (window_row->>'window_key') || ':interaction:' || (interaction->>'id'))
          ), '[]'::JSONB)
        ))
          FROM jsonb_array_elements(COALESCE(v_large.input_snapshot_json->'time_windows', '[]'::JSONB)) window_row
          WHERE window_row->>'window_key' IN (SELECT jsonb_array_elements_text(COALESCE(v_item->'referenced_window_keys', '[]'::JSONB)))
        ), '[]'::JSONB),
        'available_fact_refs', COALESCE((SELECT jsonb_agg(ref_row)
          FROM jsonb_array_elements(COALESCE(v_large.input_snapshot_json->'available_fact_refs', '[]'::JSONB)) ref_row
          WHERE ref_row->>'ref' IN (SELECT jsonb_array_elements_text(v_card_refs))), '[]'::JSONB)
      );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('|', 'insight-detail-active', p_user_id::TEXT), 0));
    v_now := clock_timestamp();
    v_access := get_content_access(p_user_id, p_allow_sandbox, v_now);
    v_quota_day := (v_access->>'product_day')::date;
    IF p_funding_source = 'quota' AND (v_access #>> ARRAY[p_source_type, 'remaining'])::integer <= 0 THEN
      RAISE EXCEPTION 'insight detail quota limit reached' USING ERRCODE = 'P4291';
    END IF;
    SELECT count(*) INTO v_active_count FROM insight_card_details
    WHERE user_id = p_user_id AND status = 'generating' AND lease_expires_at > clock_timestamp();
    IF v_active_count >= 2 THEN
      RAISE EXCEPTION 'insight detail active limit reached' USING ERRCODE = 'P4292';
    END IF;

    v_token := gen_random_uuid();
    INSERT INTO insight_card_details (
      generation_key, user_id, profile_id, source_type, source_batch_id,
      source_item_id, quota_day, source_item_snapshot_json, selected_fact_snapshot_json,
      grounding_context_snapshot_json, fact_refs_json, source_locale,
      funding_source, credit_reservation_id,
      status, lease_token, lease_epoch, lease_expires_at, attempt_count,
      contract_version, prompt_version, output_schema_version, model_id
    ) VALUES (
      p_generation_key, p_user_id, v_profile_id, p_source_type, p_source_batch_id,
      p_source_item_id, v_quota_day, v_item, v_selected, v_context, v_refs, p_source_locale,
      p_funding_source, p_credit_reservation_id,
      'generating', v_token, 1, v_now + make_interval(secs => p_lease_ttl_seconds), 1,
      p_contract_version, p_prompt_version, p_output_schema_version, p_model_identity
    ) RETURNING * INTO v_row;
    RETURN QUERY SELECT 'owner'::TEXT, v_row.id, v_row.status, v_row.lease_token,
      v_row.lease_epoch, v_row.lease_expires_at, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_row.status = 'ready' THEN
    RETURN QUERY SELECT 'ready'::TEXT, v_row.id, v_row.status, NULL::UUID, v_row.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ; RETURN;
  END IF;
  IF v_row.status = 'failed' THEN
    RETURN QUERY SELECT 'failed'::TEXT, v_row.id, v_row.status, NULL::UUID, v_row.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ; RETURN;
  END IF;
  IF v_row.status = 'generating' AND v_row.lease_expires_at > v_now THEN
    RETURN QUERY SELECT 'join'::TEXT, v_row.id, v_row.status, NULL::UUID, v_row.lease_epoch, v_row.lease_expires_at, NULL::TIMESTAMPTZ; RETURN;
  END IF;
  IF v_row.status = 'retry_wait' AND v_row.next_attempt_at > v_now THEN
    RETURN QUERY SELECT 'wait'::TEXT, v_row.id, v_row.status, NULL::UUID, v_row.lease_epoch, NULL::TIMESTAMPTZ, v_row.next_attempt_at; RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('|', 'insight-detail-active', p_user_id::TEXT), 0));
  v_now := clock_timestamp();
  v_access := get_content_access(p_user_id, p_allow_sandbox, v_now);
  v_quota_day := (v_access->>'product_day')::date;
  IF p_funding_source = 'quota' AND (v_access #>> ARRAY[p_source_type, 'remaining'])::integer <= 0 THEN
    RAISE EXCEPTION 'insight detail quota limit reached' USING ERRCODE = 'P4291';
  END IF;

  v_previous_status := v_row.status;
  v_token := gen_random_uuid();
  UPDATE insight_card_details SET status = 'generating', lease_token = v_token,
    lease_epoch = lease_epoch + 1,
    lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
    funding_source = p_funding_source,
    credit_reservation_id = COALESCE(p_credit_reservation_id, credit_reservation_id),
    attempt_count = CASE WHEN v_row.attempt_window_started_at + interval '24 hours' <= v_now THEN 1 ELSE v_row.attempt_count + 1 END,
    attempt_window_started_at = CASE WHEN v_row.attempt_window_started_at + interval '24 hours' <= v_now THEN v_now ELSE v_row.attempt_window_started_at END,
    quota_day = v_quota_day, next_attempt_at = NULL, last_error_code = NULL, last_error_stage = NULL, updated_at = v_now
  WHERE id = v_row.id RETURNING * INTO v_row;
  RETURN QUERY SELECT CASE WHEN v_previous_status = 'generating' THEN 'owner_takeover' ELSE 'owner' END,
    v_row.id, v_row.status, v_row.lease_token, v_row.lease_epoch, v_row.lease_expires_at, NULL::TIMESTAMPTZ;
END;
$$;

-- Compatibility 13-arg wrapper
CREATE OR REPLACE FUNCTION public.claim_insight_card_detail(
  p_user_id UUID, p_source_type TEXT, p_source_batch_id UUID, p_source_item_id TEXT,
  p_generation_key TEXT, p_contract_version TEXT, p_prompt_version TEXT,
  p_output_schema_version TEXT, p_model_identity TEXT,
  p_lease_ttl_seconds INTEGER, p_max_attempts INTEGER, p_allow_sandbox BOOLEAN,
  p_source_locale TEXT
)
RETURNS TABLE (
  claim_outcome TEXT, generation_id UUID, generation_status TEXT,
  claim_lease_token UUID, claim_lease_epoch BIGINT,
  claim_lease_expires_at TIMESTAMPTZ, claim_next_attempt_at TIMESTAMPTZ
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
BEGIN
  RETURN QUERY SELECT * FROM public.claim_insight_card_detail(
    p_user_id, p_source_type, p_source_batch_id, p_source_item_id,
    p_generation_key, p_contract_version, p_prompt_version,
    p_output_schema_version, p_model_identity, p_lease_ttl_seconds,
    p_max_attempts, p_allow_sandbox, p_source_locale, 'quota'::TEXT, NULL::UUID
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_insight_card_detail(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, BOOLEAN, TEXT, TEXT, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_insight_card_detail(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, BOOLEAN, TEXT, TEXT, UUID)
  TO service_role;

-- Follow-Up Claim (member-only 12/30d for quota; credits bypass for all users)
CREATE OR REPLACE FUNCTION public.claim_insight_card_follow_up(
  p_user_id UUID, p_detail_id UUID, p_parent_follow_up_id UUID,
  p_client_request_id UUID, p_normalized_question_hash TEXT, p_question TEXT,
  p_generation_key TEXT, p_contract_version TEXT, p_prompt_version TEXT,
  p_output_schema_version TEXT, p_model_identity TEXT,
  p_lease_ttl_seconds INTEGER,
  p_max_attempts INTEGER,
  p_source_locale TEXT,
  p_allow_sandbox BOOLEAN,
  p_funding_source TEXT,
  p_credit_reservation_id UUID
)
RETURNS TABLE (
  claim_outcome TEXT, generation_id UUID, generation_status TEXT,
  claim_lease_token UUID, claim_lease_epoch BIGINT,
  claim_lease_expires_at TIMESTAMPTZ, claim_next_attempt_at TIMESTAMPTZ
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_detail insight_card_details%ROWTYPE;
  v_parent insight_card_follow_ups%ROWTYPE;
  v_row insight_card_follow_ups%ROWTYPE;
  v_token UUID;
  v_previous_status TEXT;
  v_quota_day DATE;
  v_member_until TIMESTAMPTZ;
  v_is_member BOOLEAN := false;
  v_monthly_count INTEGER;
BEGIN
  IF p_source_locale NOT IN ('zh-Hans', 'en')
     OR p_funding_source NOT IN ('quota', 'credits')
     OR length(p_generation_key) <> 64 OR length(p_normalized_question_hash) <> 64
     OR length(btrim(p_model_identity)) = 0 OR length(btrim(p_question)) = 0
     OR p_lease_ttl_seconds NOT BETWEEN 130 AND 300 OR p_max_attempts NOT BETWEEN 1 AND 9 THEN
    RAISE EXCEPTION 'invalid insight follow-up claim' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('|', p_user_id::TEXT, p_client_request_id::TEXT), 0));
  PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws(
    '|', 'follow-up-logical', p_user_id::TEXT, p_detail_id::TEXT,
    COALESCE(p_parent_follow_up_id::TEXT, 'root'), p_normalized_question_hash
  ), 0));
  v_now := clock_timestamp();

  SELECT * INTO v_row FROM insight_card_follow_ups
  WHERE user_id = p_user_id AND client_request_id = p_client_request_id FOR UPDATE;

  IF v_row.id IS NOT NULL THEN
    IF v_row.detail_id <> p_detail_id
       OR v_row.parent_follow_up_id IS DISTINCT FROM p_parent_follow_up_id
       OR v_row.normalized_question_hash <> p_normalized_question_hash THEN
      RAISE EXCEPTION 'client_request_id payload conflict' USING ERRCODE = '23505';
    END IF;
  ELSE
    SELECT * INTO v_row FROM insight_card_follow_ups
    WHERE user_id = p_user_id AND detail_id = p_detail_id
      AND parent_follow_up_id IS NOT DISTINCT FROM p_parent_follow_up_id
      AND normalized_question_hash = p_normalized_question_hash
    ORDER BY (status = 'ready') DESC, created_at ASC, id ASC LIMIT 1 FOR UPDATE;
  END IF;

  IF v_row.id IS NULL THEN
    SELECT * INTO v_detail FROM insight_card_details
    WHERE id = p_detail_id AND user_id = p_user_id AND status = 'ready' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'owned ready detail not found' USING ERRCODE = '42501'; END IF;
    IF p_parent_follow_up_id IS NOT NULL THEN
      SELECT * INTO v_parent FROM insight_card_follow_ups
      WHERE id = p_parent_follow_up_id AND user_id = p_user_id AND detail_id = p_detail_id AND status = 'ready' FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'ready parent follow-up not found' USING ERRCODE = '42501'; END IF;
    END IF;

    v_quota_day := ((v_now AT TIME ZONE 'Asia/Hong_Kong') + interval '1 hour')::DATE;
    IF p_funding_source = 'quota' THEN
      v_member_until := public.content_member_until(p_user_id, COALESCE(p_allow_sandbox, false), v_now);
      v_is_member := COALESCE(v_member_until > v_now, false);
      IF NOT v_is_member THEN
        RAISE EXCEPTION 'insight follow-up requires membership or credits' USING ERRCODE = 'P4031';
      END IF;
      SELECT COUNT(*) INTO v_monthly_count FROM insight_card_follow_ups
      WHERE user_id = p_user_id
        AND funding_source = 'quota'
        AND created_at > v_now - INTERVAL '30 days'
        AND (status = 'ready' OR (status = 'generating' AND lease_expires_at > v_now));
      IF v_monthly_count >= 12 THEN
        RAISE EXCEPTION 'insight follow-up monthly limit reached' USING ERRCODE = 'P4290';
      END IF;
    END IF;

    v_token := gen_random_uuid();
    INSERT INTO insight_card_follow_ups (
      generation_key, user_id, detail_id, parent_follow_up_id, client_request_id,
      quota_day, normalized_question_hash, question, source_locale,
      funding_source, credit_reservation_id,
      status, lease_token, lease_epoch, lease_expires_at, attempt_count,
      contract_version, prompt_version, output_schema_version, model_id
    ) VALUES (
      p_generation_key, p_user_id, p_detail_id, p_parent_follow_up_id, p_client_request_id,
      v_quota_day, p_normalized_question_hash, p_question, p_source_locale,
      p_funding_source, p_credit_reservation_id,
      'generating', v_token, 1, v_now + make_interval(secs => p_lease_ttl_seconds), 1,
      p_contract_version, p_prompt_version, p_output_schema_version, p_model_identity
    ) RETURNING * INTO v_row;
    RETURN QUERY SELECT 'owner'::TEXT, v_row.id, v_row.status, v_row.lease_token,
      v_row.lease_epoch, v_row.lease_expires_at, NULL::TIMESTAMPTZ; RETURN;
  END IF;

  IF v_row.status = 'ready' THEN
    RETURN QUERY SELECT 'ready'::TEXT, v_row.id, v_row.status, NULL::UUID, v_row.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ; RETURN;
  END IF;
  IF v_row.status = 'failed' THEN
    RETURN QUERY SELECT 'failed'::TEXT, v_row.id, v_row.status, NULL::UUID, v_row.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ; RETURN;
  END IF;
  IF v_row.status = 'generating' AND v_row.lease_expires_at > v_now THEN
    RETURN QUERY SELECT 'join'::TEXT, v_row.id, v_row.status, NULL::UUID, v_row.lease_epoch, v_row.lease_expires_at, NULL::TIMESTAMPTZ; RETURN;
  END IF;
  IF v_row.status = 'retry_wait' AND v_row.next_attempt_at > v_now THEN
    RETURN QUERY SELECT 'wait'::TEXT, v_row.id, v_row.status, NULL::UUID, v_row.lease_epoch, NULL::TIMESTAMPTZ, v_row.next_attempt_at; RETURN;
  END IF;

  v_previous_status := v_row.status;
  v_token := gen_random_uuid();
  UPDATE insight_card_follow_ups SET status = 'generating', lease_token = v_token,
    lease_epoch = lease_epoch + 1, lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
    funding_source = p_funding_source,
    credit_reservation_id = COALESCE(p_credit_reservation_id, credit_reservation_id),
    attempt_count = CASE WHEN v_row.attempt_window_started_at + interval '24 hours' <= v_now THEN 1 ELSE v_row.attempt_count + 1 END,
    attempt_window_started_at = CASE WHEN v_row.attempt_window_started_at + interval '24 hours' <= v_now THEN v_now ELSE v_row.attempt_window_started_at END,
    next_attempt_at = NULL, last_error_code = NULL, last_error_stage = NULL, updated_at = v_now
  WHERE id = v_row.id RETURNING * INTO v_row;
  RETURN QUERY SELECT CASE WHEN v_previous_status = 'generating' THEN 'owner_takeover' ELSE 'owner' END,
    v_row.id, v_row.status, v_row.lease_token, v_row.lease_epoch, v_row.lease_expires_at, NULL::TIMESTAMPTZ;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_insight_card_follow_up(
  p_user_id UUID, p_detail_id UUID, p_parent_follow_up_id UUID,
  p_client_request_id UUID, p_normalized_question_hash TEXT, p_question TEXT,
  p_generation_key TEXT, p_contract_version TEXT, p_prompt_version TEXT,
  p_output_schema_version TEXT, p_model_identity TEXT,
  p_lease_ttl_seconds INTEGER,
  p_max_attempts INTEGER,
  p_source_locale TEXT
)
RETURNS TABLE (
  claim_outcome TEXT, generation_id UUID, generation_status TEXT,
  claim_lease_token UUID, claim_lease_epoch BIGINT,
  claim_lease_expires_at TIMESTAMPTZ, claim_next_attempt_at TIMESTAMPTZ
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
BEGIN
  RETURN QUERY SELECT * FROM public.claim_insight_card_follow_up(
    p_user_id, p_detail_id, p_parent_follow_up_id, p_client_request_id,
    p_normalized_question_hash, p_question, p_generation_key, p_contract_version,
    p_prompt_version, p_output_schema_version, p_model_identity,
    p_lease_ttl_seconds, p_max_attempts, p_source_locale, false, 'quota'::TEXT, NULL::UUID
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_insight_card_follow_up(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, TEXT, BOOLEAN, TEXT, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_insight_card_follow_up(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, TEXT, BOOLEAN, TEXT, UUID)
  TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Medium Cover Batch V3 (Cooldown + Rolling Weekly/Monthly Cap + Watermark + Credits)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.claim_medium_insight_batch_v3(
  p_user_id UUID,
  p_profile_id UUID,
  p_candidate_date DATE,
  p_profile_updated_at TIMESTAMPTZ,
  p_fact_hash TEXT,
  p_fact_snapshot_json JSONB,
  p_soft_context_snapshot_json JSONB,
  p_generation_timezone TEXT,
  p_source_boundary_at TIMESTAMPTZ,
  p_contract_version TEXT,
  p_fact_projection_version TEXT,
  p_context_projection_version TEXT,
  p_generator_version TEXT,
  p_prompt_version TEXT,
  p_output_schema_version TEXT,
  p_lease_ttl_seconds INTEGER DEFAULT 150,
  p_max_active_generations INTEGER DEFAULT 20,
  p_max_attempts INTEGER DEFAULT 9,
  p_source_locale TEXT DEFAULT 'zh-Hans',
  p_batch_seq INTEGER DEFAULT 1,
  p_trigger_reason TEXT DEFAULT 'initial',
  p_funding_source TEXT DEFAULT 'quota',
  p_credit_reservation_id UUID DEFAULT NULL,
  p_allow_sandbox BOOLEAN DEFAULT false
)
RETURNS TABLE (
  claim_outcome TEXT,
  batch_id UUID,
  batch_status TEXT,
  target_effective_date DATE,
  timezone_change_pending BOOLEAN,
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
  v_profile_updated_at TIMESTAMPTZ;
  v_profile_is_owner BOOLEAN;
  v_head medium_insight_batches%ROWTYPE;
  v_batch medium_insight_batches%ROWTYPE;
  v_target_date DATE;
  v_revision INTEGER;
  v_supersedes UUID;
  v_generation_key TEXT;
  v_token UUID;
  v_active_count INTEGER;
  v_previous_status TEXT;
  v_member_until TIMESTAMPTZ;
  v_is_member BOOLEAN := false;
  v_count_7d INTEGER := 0;
  v_count_30d INTEGER := 0;
  v_last_created TIMESTAMPTZ;
BEGIN
  IF p_source_locale NOT IN ('zh-Hans', 'en') OR p_funding_source NOT IN ('quota', 'credits') THEN
    RAISE EXCEPTION 'invalid medium insight v3 claim parameters' USING ERRCODE = '22023';
  END IF;

  SELECT profile.updated_at, profile.is_owner INTO v_profile_updated_at, v_profile_is_owner
  FROM public.bazi_profiles AS profile
  WHERE profile.id = p_profile_id AND profile.owner_user_id = p_user_id AND profile.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND OR v_profile_is_owner IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'medium insight profile is not the owned self profile' USING ERRCODE = '42501';
  END IF;
  IF v_profile_updated_at IS DISTINCT FROM p_profile_updated_at THEN
    RAISE EXCEPTION 'medium insight profile revision changed before claim' USING ERRCODE = '40001';
  END IF;

  SELECT batch.* INTO v_head FROM public.medium_insight_batches AS batch
  WHERE batch.user_id = p_user_id AND batch.profile_id = p_profile_id AND batch.effective_date <= p_candidate_date
  ORDER BY batch.effective_date DESC, batch.batch_revision DESC LIMIT 1 FOR UPDATE;

  IF p_trigger_reason = 'initial' AND v_head.id IS NOT NULL AND v_head.fact_hash = p_fact_hash
     AND v_head.status IN ('ready', 'generating', 'retry_wait') THEN
    -- Reuse existing batch if within cooldown / same fact hash on initial load
    v_batch := v_head;
    v_target_date := v_head.effective_date;
  ELSIF v_head.id IS NULL OR p_candidate_date > v_head.effective_date THEN
    v_target_date := p_candidate_date;
    v_revision := 0;
    v_supersedes := NULL;
  ELSE
    v_target_date := v_head.effective_date;
    v_revision := v_head.batch_revision + 1;
    v_supersedes := v_head.id;
  END IF;

  IF v_batch.id IS NOT NULL THEN
    IF v_batch.status = 'ready' THEN
      RETURN QUERY SELECT 'ready'::TEXT, v_batch.id, v_batch.status, v_target_date,
        p_candidate_date < v_target_date, NULL::UUID, v_batch.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;
    IF v_batch.status = 'generating' AND v_batch.lease_expires_at > v_now THEN
      RETURN QUERY SELECT 'join'::TEXT, v_batch.id, v_batch.status, v_target_date,
        p_candidate_date < v_target_date, NULL::UUID, v_batch.lease_epoch, v_batch.lease_expires_at, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;
    IF v_batch.status = 'retry_wait' AND v_batch.next_attempt_at > v_now THEN
      RETURN QUERY SELECT 'wait'::TEXT, v_batch.id, v_batch.status, v_target_date,
        p_candidate_date < v_target_date, NULL::UUID, v_batch.lease_epoch, NULL::TIMESTAMPTZ, v_batch.next_attempt_at;
      RETURN;
    END IF;
  END IF;

  -- Enforce rolling weekly/monthly quota & 24h cooldown when minting a new quota-funded batch
  IF v_batch.id IS NULL AND p_funding_source = 'quota' THEN
    v_member_until := public.content_member_until(p_user_id, COALESCE(p_allow_sandbox, false), v_now);
    v_is_member := COALESCE(v_member_until > v_now, false);

    IF NOT v_is_member AND p_trigger_reason = 'watermark' THEN
      RETURN QUERY SELECT 'membership_required'::TEXT, NULL::UUID, NULL::TEXT, v_target_date,
        false, NULL::UUID, 0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;

    SELECT
      COUNT(*) FILTER (WHERE created_at > v_now - INTERVAL '7 days'),
      COUNT(*) FILTER (WHERE created_at > v_now - INTERVAL '30 days'),
      MAX(created_at)
    INTO v_count_7d, v_count_30d, v_last_created
    FROM public.medium_insight_batches
    WHERE user_id = p_user_id
      AND funding_source = 'quota'
      AND (status = 'ready' OR (status = 'generating' AND lease_expires_at > v_now));

    IF v_is_member THEN
      IF v_count_7d >= 2 OR v_count_30d >= 8 THEN
        RETURN QUERY SELECT 'quota_exhausted'::TEXT, v_head.id, v_head.status, v_target_date,
          false, NULL::UUID, COALESCE(v_head.lease_epoch, 0), NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
        RETURN;
      END IF;
      IF v_last_created IS NOT NULL AND v_last_created > v_now - INTERVAL '24 hours' THEN
        RETURN QUERY SELECT 'cooldown'::TEXT, v_head.id, v_head.status, v_target_date,
          false, NULL::UUID, COALESCE(v_head.lease_epoch, 0), NULL::TIMESTAMPTZ, v_last_created + INTERVAL '24 hours';
        RETURN;
      END IF;
    ELSE
      IF v_count_7d >= 1 OR v_count_30d >= 4 THEN
        RETURN QUERY SELECT 'quota_exhausted'::TEXT, v_head.id, v_head.status, v_target_date,
          false, NULL::UUID, COALESCE(v_head.lease_epoch, 0), NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
        RETURN;
      END IF;
    END IF;
  END IF;

  SELECT COUNT(*) INTO v_active_count FROM public.medium_insight_batches
  WHERE status = 'generating' AND lease_expires_at > v_now AND (v_batch.id IS NULL OR id <> v_batch.id);
  IF v_active_count >= p_max_active_generations THEN
    RETURN QUERY SELECT 'busy'::TEXT, v_batch.id, v_batch.status, v_target_date,
      false, NULL::UUID, COALESCE(v_batch.lease_epoch, 0), NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_token := gen_random_uuid();
  IF v_batch.id IS NULL THEN
    v_generation_key := encode(extensions.digest(concat_ws('|', p_user_id::TEXT,
      p_profile_id::TEXT, v_target_date::TEXT, v_revision::TEXT, p_fact_hash, p_contract_version,
      p_fact_projection_version, p_context_projection_version, p_generator_version,
      p_prompt_version, p_output_schema_version, p_batch_seq::TEXT), 'sha256'), 'hex');
    INSERT INTO public.medium_insight_batches (
      generation_key, user_id, profile_id, effective_date, batch_revision,
      supersedes_batch_id, generation_timezone, source_boundary_at, profile_updated_at,
      fact_hash, fact_snapshot_json, soft_context_snapshot_json, source_locale,
      batch_seq, funding_source, credit_reservation_id,
      status, lease_token, lease_epoch, lease_expires_at, attempt_count, contract_version,
      fact_projection_version, context_projection_version, generator_version,
      prompt_version, output_schema_version
    ) VALUES (
      v_generation_key, p_user_id, p_profile_id, v_target_date, v_revision,
      v_supersedes, p_generation_timezone, p_source_boundary_at, p_profile_updated_at,
      p_fact_hash, p_fact_snapshot_json, p_soft_context_snapshot_json, p_source_locale,
      p_batch_seq, p_funding_source, p_credit_reservation_id,
      'generating', v_token, 1, v_now + make_interval(secs => p_lease_ttl_seconds), 1,
      p_contract_version, p_fact_projection_version, p_context_projection_version, p_generator_version,
      p_prompt_version, p_output_schema_version
    ) RETURNING * INTO v_batch;
    RETURN QUERY SELECT 'owner'::TEXT, v_batch.id, v_batch.status, v_target_date,
      p_candidate_date < v_target_date, v_batch.lease_token, v_batch.lease_epoch, v_batch.lease_expires_at, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_previous_status := v_batch.status;
  UPDATE public.medium_insight_batches
  SET status = 'generating', lease_token = v_token, lease_epoch = lease_epoch + 1,
      lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
      funding_source = p_funding_source,
      credit_reservation_id = COALESCE(p_credit_reservation_id, credit_reservation_id),
      attempt_count = CASE WHEN attempt_window_started_at + interval '24 hours' <= v_now THEN 1 ELSE attempt_count + 1 END,
      attempt_window_started_at = CASE WHEN attempt_window_started_at + interval '24 hours' <= v_now THEN v_now ELSE attempt_window_started_at END,
      next_attempt_at = NULL, last_error_code = NULL, last_error_stage = NULL, updated_at = v_now
  WHERE id = v_batch.id
    AND ((status = 'generating' AND lease_expires_at <= v_now) OR (status = 'retry_wait' AND next_attempt_at <= v_now))
  RETURNING * INTO v_batch;

  IF NOT FOUND THEN RAISE EXCEPTION 'medium insight claim state changed' USING ERRCODE = '40001'; END IF;
  RETURN QUERY SELECT CASE WHEN v_previous_status = 'generating' THEN 'owner_takeover' ELSE 'owner' END,
    v_batch.id, v_batch.status, v_target_date, p_candidate_date < v_target_date,
    v_batch.lease_token, v_batch.lease_epoch, v_batch.lease_expires_at, NULL::TIMESTAMPTZ;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_medium_insight_batch_v3(
  UUID, UUID, DATE, TIMESTAMPTZ, TEXT, JSONB, JSONB, TEXT, TIMESTAMPTZ,
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, INTEGER, TEXT, INTEGER, TEXT, TEXT, UUID, BOOLEAN
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_medium_insight_batch_v3(
  UUID, UUID, DATE, TIMESTAMPTZ, TEXT, JSONB, JSONB, TEXT, TIMESTAMPTZ,
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, INTEGER, TEXT, INTEGER, TEXT, TEXT, UUID, BOOLEAN
) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. Monthly Fortune Claim: is_owner=true, current solar month only, 0 free recalc, credits bypass
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.claim_monthly_fortune_artifact(
  p_user_id UUID,
  p_profile_id UUID,
  p_liuyue_key TEXT,
  p_input_hash TEXT,
  p_source_locale TEXT,
  p_facts_snapshot JSONB,
  p_allow_sandbox BOOLEAN,
  p_lease_ttl_seconds INTEGER,
  p_max_recalculations INTEGER,
  p_max_active_generations INTEGER,
  p_current_liuyue_key TEXT,
  p_funding_source TEXT,
  p_credit_reservation_id UUID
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
  IF p_user_id IS NULL OR p_profile_id IS NULL
     OR p_liuyue_key IS NULL OR length(btrim(p_liuyue_key)) NOT BETWEEN 4 AND 32
     OR p_input_hash IS NULL OR length(btrim(p_input_hash)) NOT BETWEEN 16 AND 128
     OR p_source_locale NOT IN ('zh-Hans', 'en')
     OR p_funding_source NOT IN ('quota', 'credits')
     OR p_lease_ttl_seconds NOT BETWEEN 5 AND 300
     OR p_max_recalculations NOT BETWEEN 0 AND 10
     OR p_max_active_generations NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'invalid monthly fortune claim parameters' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.bazi_profiles AS profile
  WHERE profile.id = p_profile_id
    AND profile.owner_user_id = p_user_id
    AND profile.is_owner = true
    AND profile.deleted_at IS NULL
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile is not the owned self profile' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(concat_ws('|', 'monthly-fortune', p_user_id::TEXT, p_liuyue_key), 0)
  );
  v_now := clock_timestamp();

  PERFORM 1 FROM public.monthly_fortune_artifacts AS m
  WHERE m.user_id = p_user_id AND m.liuyue_key = p_liuyue_key FOR UPDATE;

  SELECT
    COUNT(*) FILTER (WHERE (m.status = 'ready' AND m.report_content IS NOT NULL) OR (m.status = 'generating' AND m.lease_expires_at > v_now)),
    COUNT(*) FILTER (WHERE m.status = 'ready' AND m.report_content IS NOT NULL)
  INTO v_distinct_count, v_ready_count
  FROM public.monthly_fortune_artifacts AS m
  WHERE m.user_id = p_user_id AND m.liuyue_key = p_liuyue_key;

  v_recalc_used := GREATEST(0, v_ready_count - 1);

  SELECT m.* INTO v_latest_ready FROM public.monthly_fortune_artifacts AS m
  WHERE m.user_id = p_user_id AND m.liuyue_key = p_liuyue_key
    AND m.status = 'ready' AND m.report_content IS NOT NULL
  ORDER BY m.ready_at DESC NULLS LAST, m.created_at DESC, m.id DESC LIMIT 1;

  SELECT m.* INTO v_exact FROM public.monthly_fortune_artifacts AS m
  WHERE m.user_id = p_user_id AND m.liuyue_key = p_liuyue_key AND m.input_hash = p_input_hash LIMIT 1;

  IF v_exact.id IS NOT NULL AND v_exact.status = 'ready' THEN
    RETURN QUERY SELECT 'ready'::TEXT, v_exact.id, v_exact.status, NULL::UUID, v_exact.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, v_recalc_used;
    RETURN;
  END IF;

  IF p_funding_source = 'quota' THEN
    v_member_until := public.content_member_until(p_user_id, COALESCE(p_allow_sandbox, false), v_now);
    v_is_member := COALESCE(v_member_until > v_now, false);

    IF NOT v_is_member THEN
      IF v_latest_ready.id IS NOT NULL THEN
        RETURN QUERY SELECT 'ready_expired_member'::TEXT, v_latest_ready.id, v_latest_ready.status,
          NULL::UUID, v_latest_ready.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, v_recalc_used;
        RETURN;
      END IF;
      RETURN QUERY SELECT 'membership_required'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID, 0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, 0;
      RETURN;
    END IF;

    -- Historical / non-current solar months require credits (unless already generated)
    IF p_current_liuyue_key IS NOT NULL AND p_liuyue_key <> p_current_liuyue_key THEN
      IF v_latest_ready.id IS NOT NULL THEN
        RETURN QUERY SELECT 'ready_capped'::TEXT, v_latest_ready.id, v_latest_ready.status,
          NULL::UUID, v_latest_ready.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, v_recalc_used;
        RETURN;
      END IF;
      RETURN QUERY SELECT 'credits_required_past_month'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID, 0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, 0;
      RETURN;
    END IF;

    IF v_latest_ready.id IS NOT NULL
       AND (v_ready_count >= 1 + p_max_recalculations OR v_distinct_count >= 1 + p_max_recalculations) THEN
      RETURN QUERY SELECT 'ready_capped'::TEXT, v_latest_ready.id, v_latest_ready.status,
        NULL::UUID, v_latest_ready.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, v_recalc_used;
      RETURN;
    END IF;
  END IF;

  SELECT m.* INTO v_active_month_row FROM public.monthly_fortune_artifacts AS m
  WHERE m.user_id = p_user_id AND m.liuyue_key = p_liuyue_key
    AND m.status = 'generating' AND m.lease_expires_at > v_now
    AND (v_exact.id IS NULL OR m.id <> v_exact.id)
  ORDER BY m.lease_expires_at DESC LIMIT 1;

  IF v_active_month_row.id IS NOT NULL THEN
    RETURN QUERY SELECT 'join'::TEXT, v_active_month_row.id, v_active_month_row.status,
      NULL::UUID, v_active_month_row.lease_epoch, v_active_month_row.lease_expires_at, NULL::TIMESTAMPTZ, v_recalc_used;
    RETURN;
  END IF;

  IF v_exact.id IS NOT NULL THEN
    IF v_exact.status = 'generating' AND v_exact.lease_expires_at > v_now THEN
      RETURN QUERY SELECT 'join'::TEXT, v_exact.id, v_exact.status, NULL::UUID, v_exact.lease_epoch, v_exact.lease_expires_at, NULL::TIMESTAMPTZ, v_recalc_used;
      RETURN;
    END IF;
    IF v_exact.status = 'retry_wait' AND v_exact.next_retry_at > v_now THEN
      RETURN QUERY SELECT 'wait'::TEXT, v_exact.id, v_exact.status, NULL::UUID, v_exact.lease_epoch, NULL::TIMESTAMPTZ, v_exact.next_retry_at, v_recalc_used;
      RETURN;
    END IF;
  END IF;

  SELECT COUNT(*) INTO v_global_active_count FROM public.monthly_fortune_artifacts AS m
  WHERE m.status = 'generating' AND m.lease_expires_at > v_now AND (v_exact.id IS NULL OR m.id <> v_exact.id);
  IF v_global_active_count >= p_max_active_generations THEN
    RETURN QUERY SELECT 'busy'::TEXT, v_exact.id, v_exact.status, NULL::UUID, COALESCE(v_exact.lease_epoch, 0), NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, v_recalc_used;
    RETURN;
  END IF;

  v_token := gen_random_uuid();
  IF v_exact.id IS NULL THEN
    INSERT INTO public.monthly_fortune_artifacts (
      user_id, profile_id, liuyue_key, input_hash, source_locale,
      funding_source, credit_reservation_id,
      status, lease_token, lease_epoch, attempt_count, lease_expires_at, facts_snapshot
    ) VALUES (
      p_user_id, p_profile_id, p_liuyue_key, p_input_hash, p_source_locale,
      p_funding_source, p_credit_reservation_id,
      'generating', v_token, 1, 1, v_now + make_interval(secs => p_lease_ttl_seconds), p_facts_snapshot
    ) RETURNING * INTO v_exact;

    RETURN QUERY SELECT 'owner'::TEXT, v_exact.id, v_exact.status, v_exact.lease_token,
      v_exact.lease_epoch, v_exact.lease_expires_at, NULL::TIMESTAMPTZ, v_recalc_used;
    RETURN;
  END IF;

  v_prev_status := v_exact.status;
  UPDATE public.monthly_fortune_artifacts
  SET status = 'generating', lease_token = v_token, lease_epoch = lease_epoch + 1,
      attempt_count = attempt_count + 1, lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
      funding_source = p_funding_source,
      credit_reservation_id = COALESCE(p_credit_reservation_id, credit_reservation_id),
      next_retry_at = NULL, last_error = NULL,
      facts_snapshot = COALESCE(p_facts_snapshot, facts_snapshot), updated_at = v_now
  WHERE id = v_exact.id RETURNING * INTO v_exact;

  RETURN QUERY SELECT CASE WHEN v_prev_status = 'generating' THEN 'owner_takeover'::TEXT ELSE 'owner'::TEXT END,
    v_exact.id, v_exact.status, v_exact.lease_token, v_exact.lease_epoch, v_exact.lease_expires_at, NULL::TIMESTAMPTZ, v_recalc_used;
END;
$$;

-- Backward-compatible 10-arg wrapper (defaults to 0 free recalcs)
CREATE OR REPLACE FUNCTION public.claim_monthly_fortune_artifact(
  p_user_id UUID,
  p_profile_id UUID,
  p_liuyue_key TEXT,
  p_input_hash TEXT,
  p_source_locale TEXT DEFAULT 'zh-Hans',
  p_facts_snapshot JSONB DEFAULT NULL,
  p_allow_sandbox BOOLEAN DEFAULT false,
  p_lease_ttl_seconds INTEGER DEFAULT 180,
  p_max_recalculations INTEGER DEFAULT 0,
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
BEGIN
  RETURN QUERY SELECT * FROM public.claim_monthly_fortune_artifact(
    p_user_id, p_profile_id, p_liuyue_key, p_input_hash, p_source_locale,
    p_facts_snapshot, p_allow_sandbox, p_lease_ttl_seconds, p_max_recalculations,
    p_max_active_generations, NULL::TEXT, 'quota'::TEXT, NULL::UUID
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_monthly_fortune_artifact(UUID, UUID, TEXT, TEXT, TEXT, JSONB, BOOLEAN, INTEGER, INTEGER, INTEGER, TEXT, TEXT, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_monthly_fortune_artifact(UUID, UUID, TEXT, TEXT, TEXT, JSONB, BOOLEAN, INTEGER, INTEGER, INTEGER, TEXT, TEXT, UUID)
  TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8. Synastry V2 Claim RPCs: Free trial_2, Member 2/mo full_5, Backfill, 0 free monthly/FU, Credits
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.claim_synastry_report(
  p_user_id UUID,
  p_self_profile_id UUID,
  p_partner_profile_id UUID,
  p_context TEXT,
  p_input_hash TEXT,
  p_engine_version TEXT,
  p_source_locale TEXT,
  p_facts_snapshot JSONB,
  p_allow_sandbox BOOLEAN,
  p_lease_ttl_seconds INTEGER,
  p_max_active_generations INTEGER,
  p_section_mode TEXT,
  p_funding_source TEXT,
  p_credit_reservation_id UUID,
  p_trial_source_report_id UUID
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
  v_current_month TEXT;
  v_exact public.synastry_reports%ROWTYPE;
  v_existing_full public.synastry_reports%ROWTYPE;
  v_slot public.synastry_partner_slots%ROWTYPE;
  v_trial public.user_synastry_trial_claims%ROWTYPE;
  v_slot_index INTEGER := 1;
  v_is_free_slot BOOLEAN := false;
  v_member_until TIMESTAMPTZ;
  v_is_member BOOLEAN := false;
  v_member_month_count INTEGER := 0;
  v_max_slot INTEGER := 0;
  v_global_active_count INTEGER := 0;
  v_token UUID;
  v_prev_status TEXT;
BEGIN
  IF p_user_id IS NULL OR p_self_profile_id IS NULL OR p_partner_profile_id IS NULL
     OR p_self_profile_id = p_partner_profile_id
     OR p_context NOT IN ('crush', 'dating', 'marriage', 'business', 'close_friend')
     OR p_section_mode NOT IN ('trial_2', 'full_5')
     OR p_funding_source NOT IN ('quota', 'credits')
     OR p_source_locale NOT IN ('zh-Hans', 'en') THEN
    RAISE EXCEPTION 'invalid synastry report v2 claim parameters' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.bazi_profiles
  WHERE id = p_self_profile_id AND owner_user_id = p_user_id AND is_owner = true AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Self profile must be the user owner profile' USING ERRCODE = '42501'; END IF;

  PERFORM 1 FROM public.bazi_profiles
  WHERE id = p_partner_profile_id AND owner_user_id = p_user_id AND is_owner = false AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Partner profile is not owned by user or is owner profile' USING ERRCODE = '42501'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('|', 'synastry-partner-slot', p_user_id::TEXT), 0));
  v_now := clock_timestamp();
  v_current_month := to_char(v_now AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM');

  -- If a full_5 READY report already exists for this exact identity, return it immediately!
  SELECT * INTO v_existing_full FROM public.synastry_reports
  WHERE user_id = p_user_id AND self_profile_id = p_self_profile_id
    AND partner_profile_id = p_partner_profile_id AND context = p_context
    AND input_hash = p_input_hash AND section_mode = 'full_5' AND status = 'ready'
  LIMIT 1;
  IF FOUND THEN
    SELECT COALESCE(slot_index, 1), COALESCE(is_free_slot, false) INTO v_slot_index, v_is_free_slot
    FROM public.synastry_partner_slots WHERE user_id = p_user_id AND partner_profile_id = p_partner_profile_id;
    RETURN QUERY SELECT 'ready'::TEXT, v_existing_full.id, v_existing_full.status, NULL::UUID,
      v_existing_full.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, COALESCE(v_slot_index, 1), COALESCE(v_is_free_slot, false);
    RETURN;
  END IF;

  SELECT * INTO v_exact FROM public.synastry_reports
  WHERE user_id = p_user_id AND self_profile_id = p_self_profile_id
    AND partner_profile_id = p_partner_profile_id AND context = p_context
    AND input_hash = p_input_hash AND section_mode = p_section_mode
  FOR UPDATE;

  SELECT * INTO v_slot FROM public.synastry_partner_slots
  WHERE user_id = p_user_id AND partner_profile_id = p_partner_profile_id FOR UPDATE;

  IF v_exact.id IS NOT NULL THEN
    v_slot_index := COALESCE(v_slot.slot_index, 1);
    v_is_free_slot := COALESCE(v_slot.is_free_slot, p_section_mode = 'trial_2');
    IF v_exact.status = 'ready' THEN
      RETURN QUERY SELECT 'ready'::TEXT, v_exact.id, v_exact.status, NULL::UUID, v_exact.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, v_slot_index, v_is_free_slot;
      RETURN;
    END IF;
    IF v_exact.status = 'generating' AND v_exact.lease_expires_at > v_now THEN
      RETURN QUERY SELECT 'join'::TEXT, v_exact.id, v_exact.status, NULL::UUID, v_exact.lease_epoch, v_exact.lease_expires_at, NULL::TIMESTAMPTZ, v_slot_index, v_is_free_slot;
      RETURN;
    END IF;
    IF v_exact.status = 'retry_wait' AND v_exact.next_retry_at > v_now THEN
      RETURN QUERY SELECT 'wait'::TEXT, v_exact.id, v_exact.status, NULL::UUID, v_exact.lease_epoch, NULL::TIMESTAMPTZ, v_exact.next_retry_at, v_slot_index, v_is_free_slot;
      RETURN;
    END IF;
  END IF;

  v_member_until := public.content_member_until(p_user_id, COALESCE(p_allow_sandbox, false), v_now);
  v_is_member := COALESCE(v_member_until > v_now, false);

  -- Authorization & slot allocation
  IF p_section_mode = 'trial_2' THEN
    SELECT * INTO v_trial FROM public.user_synastry_trial_claims WHERE user_id = p_user_id FOR UPDATE;
    IF FOUND AND (v_trial.partner_profile_id <> p_partner_profile_id OR v_trial.context <> p_context) THEN
      RETURN QUERY SELECT 'trial_exhausted'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID, 0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, 1, false;
      RETURN;
    END IF;

    IF v_slot.id IS NULL THEN
      SELECT COALESCE(MAX(slot_index), 0) INTO v_max_slot FROM public.synastry_partner_slots WHERE user_id = p_user_id;
      INSERT INTO public.synastry_partner_slots (user_id, partner_profile_id, slot_index, is_free_slot, first_unlocked_as_member, unlocked_month, unlock_kind)
      VALUES (p_user_id, p_partner_profile_id, v_max_slot + 1, (v_max_slot = 0), false, NULL, 'free_trial_2')
      RETURNING * INTO v_slot;
    END IF;
    v_slot_index := v_slot.slot_index;
    v_is_free_slot := true;
  ELSE
    -- full_5 mode: either credits, already full-unlocked partner slot, or member monthly 2/mo quota
    IF p_funding_source = 'credits' THEN
      IF v_slot.id IS NULL THEN
        SELECT COALESCE(MAX(slot_index), 0) INTO v_max_slot FROM public.synastry_partner_slots WHERE user_id = p_user_id;
        INSERT INTO public.synastry_partner_slots (user_id, partner_profile_id, slot_index, is_free_slot, first_unlocked_as_member, unlocked_month, unlock_kind)
        VALUES (p_user_id, p_partner_profile_id, v_max_slot + 1, false, v_is_member, v_current_month, 'credits')
        RETURNING * INTO v_slot;
      ELSIF v_slot.unlock_kind = 'free_trial_2' THEN
        UPDATE public.synastry_partner_slots
        SET unlock_kind = 'credits', unlocked_month = v_current_month, first_unlocked_as_member = (first_unlocked_as_member OR v_is_member), updated_at = v_now
        WHERE id = v_slot.id RETURNING * INTO v_slot;
      END IF;
    ELSE
      IF NOT v_is_member THEN
        RETURN QUERY SELECT 'membership_required'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID, 0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, COALESCE(v_slot.slot_index, 1), false;
        RETURN;
      END IF;

      -- Already full-unlocked partner? Free to reread / switch context!
      IF v_slot.id IS NOT NULL AND v_slot.unlock_kind IN ('member_quota', 'credits') THEN
        NULL;
      ELSE
        SELECT COUNT(*) INTO v_member_month_count
        FROM public.synastry_partner_slots
        WHERE user_id = p_user_id AND unlock_kind = 'member_quota' AND unlocked_month = v_current_month;

        IF v_member_month_count >= 2 THEN
          RETURN QUERY SELECT 'monthly_partner_limit'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID, 0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, COALESCE(v_slot.slot_index, 1), false;
          RETURN;
        END IF;

        IF v_slot.id IS NULL THEN
          SELECT COALESCE(MAX(slot_index), 0) INTO v_max_slot FROM public.synastry_partner_slots WHERE user_id = p_user_id;
          INSERT INTO public.synastry_partner_slots (user_id, partner_profile_id, slot_index, is_free_slot, first_unlocked_as_member, unlocked_month, unlock_kind)
          VALUES (p_user_id, p_partner_profile_id, v_max_slot + 1, false, true, v_current_month, 'member_quota')
          RETURNING * INTO v_slot;
        ELSE
          UPDATE public.synastry_partner_slots
          SET unlock_kind = 'member_quota', unlocked_month = v_current_month, first_unlocked_as_member = true, updated_at = v_now
          WHERE id = v_slot.id RETURNING * INTO v_slot;
        END IF;
      END IF;
    END IF;
    v_slot_index := v_slot.slot_index;
    v_is_free_slot := v_slot.is_free_slot;
  END IF;

  SELECT COUNT(*) INTO v_global_active_count FROM public.synastry_reports
  WHERE status = 'generating' AND lease_expires_at > v_now AND (v_exact.id IS NULL OR id <> v_exact.id);
  IF v_global_active_count >= p_max_active_generations THEN
    RETURN QUERY SELECT 'busy'::TEXT, v_exact.id, v_exact.status, NULL::UUID, COALESCE(v_exact.lease_epoch, 0), NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, v_slot_index, v_is_free_slot;
    RETURN;
  END IF;

  v_token := gen_random_uuid();
  IF v_exact.id IS NULL THEN
    INSERT INTO public.synastry_reports (
      user_id, self_profile_id, partner_profile_id, context, input_hash,
      engine_version, source_locale, section_mode, trial_source_report_id,
      funding_source, credit_reservation_id,
      status, lease_token, lease_epoch, attempt_count, lease_expires_at, facts_snapshot
    ) VALUES (
      p_user_id, p_self_profile_id, p_partner_profile_id, p_context, p_input_hash,
      p_engine_version, p_source_locale, p_section_mode, p_trial_source_report_id,
      p_funding_source, p_credit_reservation_id,
      'generating', v_token, 1, 1, v_now + make_interval(secs => p_lease_ttl_seconds), p_facts_snapshot
    ) RETURNING * INTO v_exact;

    IF p_section_mode = 'trial_2' THEN
      INSERT INTO public.user_synastry_trial_claims (user_id, partner_profile_id, context, report_id)
      VALUES (p_user_id, p_partner_profile_id, p_context, v_exact.id)
      ON CONFLICT (user_id) DO UPDATE SET report_id = COALESCE(user_synastry_trial_claims.report_id, EXCLUDED.report_id);
    END IF;

    RETURN QUERY SELECT 'owner'::TEXT, v_exact.id, v_exact.status, v_exact.lease_token,
      v_exact.lease_epoch, v_exact.lease_expires_at, NULL::TIMESTAMPTZ, v_slot_index, v_is_free_slot;
    RETURN;
  END IF;

  v_prev_status := v_exact.status;
  UPDATE public.synastry_reports
  SET status = 'generating', lease_token = v_token, lease_epoch = lease_epoch + 1,
      attempt_count = attempt_count + 1, lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
      funding_source = p_funding_source,
      credit_reservation_id = COALESCE(p_credit_reservation_id, credit_reservation_id),
      next_retry_at = NULL, last_error = NULL,
      facts_snapshot = COALESCE(p_facts_snapshot, facts_snapshot), updated_at = v_now
  WHERE id = v_exact.id RETURNING * INTO v_exact;

  RETURN QUERY SELECT CASE WHEN v_prev_status = 'generating' THEN 'owner_takeover'::TEXT ELSE 'owner'::TEXT END,
    v_exact.id, v_exact.status, v_exact.lease_token, v_exact.lease_epoch, v_exact.lease_expires_at, NULL::TIMESTAMPTZ, v_slot_index, v_is_free_slot;
END;
$$;

-- Backward-compatible 11-arg wrapper
CREATE OR REPLACE FUNCTION public.claim_synastry_report(
  p_user_id UUID, p_self_profile_id UUID, p_partner_profile_id UUID, p_context TEXT,
  p_input_hash TEXT, p_engine_version TEXT DEFAULT 'synastry_engine_v1',
  p_source_locale TEXT DEFAULT 'zh-Hans', p_facts_snapshot JSONB DEFAULT NULL,
  p_allow_sandbox BOOLEAN DEFAULT false, p_lease_ttl_seconds INTEGER DEFAULT 180,
  p_max_active_generations INTEGER DEFAULT 30
)
RETURNS TABLE (
  claim_outcome TEXT, artifact_id UUID, artifact_status TEXT,
  claim_lease_token UUID, claim_lease_epoch BIGINT,
  claim_lease_expires_at TIMESTAMPTZ, claim_next_retry_at TIMESTAMPTZ,
  slot_index INTEGER, is_free_slot BOOLEAN
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
BEGIN
  RETURN QUERY SELECT * FROM public.claim_synastry_report(
    p_user_id, p_self_profile_id, p_partner_profile_id, p_context, p_input_hash,
    p_engine_version, p_source_locale, p_facts_snapshot, p_allow_sandbox,
    p_lease_ttl_seconds, p_max_active_generations, 'full_5'::TEXT, 'quota'::TEXT, NULL::UUID, NULL::UUID
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_synastry_report(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, INTEGER, INTEGER, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_synastry_report(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, INTEGER, INTEGER, TEXT, TEXT, UUID, UUID)
  TO service_role;

-- Synastry monthly window: 0 free monthly windows (members only on full-unlocked partner)
CREATE OR REPLACE FUNCTION public.claim_synastry_monthly_window(
  p_user_id UUID, p_self_profile_id UUID, p_partner_profile_id UUID, p_context TEXT,
  p_liuyue_key TEXT, p_input_hash TEXT, p_engine_version TEXT DEFAULT 'synastry_engine_v1',
  p_source_locale TEXT DEFAULT 'zh-Hans', p_facts_snapshot JSONB DEFAULT NULL,
  p_allow_sandbox BOOLEAN DEFAULT false, p_lease_ttl_seconds INTEGER DEFAULT 180,
  p_max_active_generations INTEGER DEFAULT 30
)
RETURNS TABLE (
  claim_outcome TEXT, artifact_id UUID, artifact_status TEXT,
  claim_lease_token UUID, claim_lease_epoch BIGINT,
  claim_lease_expires_at TIMESTAMPTZ, claim_next_retry_at TIMESTAMPTZ,
  slot_index INTEGER, is_free_slot BOOLEAN
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_exact public.synastry_monthly_windows%ROWTYPE;
  v_slot public.synastry_partner_slots%ROWTYPE;
  v_member_until TIMESTAMPTZ;
  v_is_member BOOLEAN := false;
  v_global_active_count INTEGER := 0;
  v_token UUID;
  v_prev_status TEXT;
BEGIN
  PERFORM 1 FROM public.bazi_profiles WHERE id = p_self_profile_id AND owner_user_id = p_user_id AND is_owner = true AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Self profile must be the user owner profile' USING ERRCODE = '42501'; END IF;

  PERFORM 1 FROM public.bazi_profiles WHERE id = p_partner_profile_id AND owner_user_id = p_user_id AND is_owner = false AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Partner profile is not owned by user or is owner profile' USING ERRCODE = '42501'; END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(concat_ws('|', 'synastry-monthly', p_user_id::TEXT, p_self_profile_id::TEXT, p_partner_profile_id::TEXT, p_context, p_liuyue_key), 0)
  );
  v_now := clock_timestamp();

  SELECT * INTO v_slot FROM public.synastry_partner_slots WHERE user_id = p_user_id AND partner_profile_id = p_partner_profile_id;
  SELECT * INTO v_exact FROM public.synastry_monthly_windows
  WHERE user_id = p_user_id AND self_profile_id = p_self_profile_id AND partner_profile_id = p_partner_profile_id
    AND context = p_context AND liuyue_key = p_liuyue_key AND input_hash = p_input_hash
  FOR UPDATE;

  IF v_exact.id IS NOT NULL AND v_exact.status = 'ready' THEN
    RETURN QUERY SELECT 'ready'::TEXT, v_exact.id, v_exact.status, NULL::UUID, v_exact.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, COALESCE(v_slot.slot_index, 1), COALESCE(v_slot.is_free_slot, false);
    RETURN;
  END IF;

  v_member_until := public.content_member_until(p_user_id, COALESCE(p_allow_sandbox, false), v_now);
  v_is_member := COALESCE(v_member_until > v_now, false);

  IF NOT v_is_member OR v_slot.id IS NULL OR v_slot.unlock_kind = 'free_trial_2' THEN
    RETURN QUERY SELECT 'membership_required'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID, 0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, COALESCE(v_slot.slot_index, 1), COALESCE(v_slot.is_free_slot, false);
    RETURN;
  END IF;

  IF v_exact.id IS NOT NULL THEN
    IF v_exact.status = 'generating' AND v_exact.lease_expires_at > v_now THEN
      RETURN QUERY SELECT 'join'::TEXT, v_exact.id, v_exact.status, NULL::UUID, v_exact.lease_epoch, v_exact.lease_expires_at, NULL::TIMESTAMPTZ, v_slot.slot_index, v_slot.is_free_slot;
      RETURN;
    END IF;
    IF v_exact.status = 'retry_wait' AND v_exact.next_retry_at > v_now THEN
      RETURN QUERY SELECT 'wait'::TEXT, v_exact.id, v_exact.status, NULL::UUID, v_exact.lease_epoch, NULL::TIMESTAMPTZ, v_exact.next_retry_at, v_slot.slot_index, v_slot.is_free_slot;
      RETURN;
    END IF;
  END IF;

  SELECT COUNT(*) INTO v_global_active_count FROM public.synastry_monthly_windows
  WHERE status = 'generating' AND lease_expires_at > v_now AND (v_exact.id IS NULL OR id <> v_exact.id);
  IF v_global_active_count >= p_max_active_generations THEN
    RETURN QUERY SELECT 'busy'::TEXT, v_exact.id, v_exact.status, NULL::UUID, COALESCE(v_exact.lease_epoch, 0), NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, v_slot.slot_index, v_slot.is_free_slot;
    RETURN;
  END IF;

  v_token := gen_random_uuid();
  IF v_exact.id IS NULL THEN
    INSERT INTO public.synastry_monthly_windows (
      user_id, self_profile_id, partner_profile_id, context, liuyue_key, input_hash,
      engine_version, source_locale, status, lease_token, lease_epoch, attempt_count, lease_expires_at, facts_snapshot
    ) VALUES (
      p_user_id, p_self_profile_id, p_partner_profile_id, p_context, p_liuyue_key, p_input_hash,
      p_engine_version, p_source_locale, 'generating', v_token, 1, 1, v_now + make_interval(secs => p_lease_ttl_seconds), p_facts_snapshot
    ) RETURNING * INTO v_exact;
    RETURN QUERY SELECT 'owner'::TEXT, v_exact.id, v_exact.status, v_exact.lease_token, v_exact.lease_epoch, v_exact.lease_expires_at, NULL::TIMESTAMPTZ, v_slot.slot_index, v_slot.is_free_slot;
    RETURN;
  END IF;

  v_prev_status := v_exact.status;
  UPDATE public.synastry_monthly_windows
  SET status = 'generating', lease_token = v_token, lease_epoch = lease_epoch + 1,
      attempt_count = attempt_count + 1, lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
      next_retry_at = NULL, last_error = NULL, facts_snapshot = COALESCE(p_facts_snapshot, facts_snapshot), updated_at = v_now
  WHERE id = v_exact.id RETURNING * INTO v_exact;
  RETURN QUERY SELECT CASE WHEN v_prev_status = 'generating' THEN 'owner_takeover'::TEXT ELSE 'owner'::TEXT END,
    v_exact.id, v_exact.status, v_exact.lease_token, v_exact.lease_epoch, v_exact.lease_expires_at, NULL::TIMESTAMPTZ, v_slot.slot_index, v_slot.is_free_slot;
END;
$$;

-- Synastry follow-up: 0 free, member 10/30d, credits bypass
CREATE OR REPLACE FUNCTION public.claim_synastry_follow_up(
  p_user_id UUID, p_self_profile_id UUID, p_partner_profile_id UUID, p_context TEXT,
  p_client_request_id UUID, p_question TEXT, p_report_id UUID,
  p_parent_follow_up_id UUID, p_suggested_index SMALLINT, p_source_locale TEXT,
  p_allow_sandbox BOOLEAN, p_lease_ttl_seconds INTEGER,
  p_free_limit INTEGER, p_member_monthly_limit INTEGER, p_max_active_generations INTEGER,
  p_funding_source TEXT, p_credit_reservation_id UUID
)
RETURNS TABLE (
  claim_outcome TEXT, follow_up_id UUID, follow_up_status TEXT,
  claim_lease_token UUID, claim_lease_epoch BIGINT,
  claim_lease_expires_at TIMESTAMPTZ, claim_next_retry_at TIMESTAMPTZ,
  is_free_trial BOOLEAN, is_unlimited BOOLEAN,
  free_used INTEGER, free_remaining INTEGER, gate_reason TEXT
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_trimmed_question TEXT := btrim(COALESCE(p_question, ''));
  v_exact public.synastry_follow_ups%ROWTYPE;
  v_member_until TIMESTAMPTZ;
  v_is_member BOOLEAN := false;
  v_member_30d_count INTEGER := 0;
  v_user_active_count INTEGER := 0;
  v_global_active_count INTEGER := 0;
  v_token UUID;
  v_prev_status TEXT;
BEGIN
  IF p_user_id IS NULL OR p_self_profile_id IS NULL OR p_partner_profile_id IS NULL
     OR p_self_profile_id = p_partner_profile_id OR p_client_request_id IS NULL
     OR p_context NOT IN ('crush', 'dating', 'marriage', 'business', 'close_friend')
     OR char_length(v_trimmed_question) NOT BETWEEN 2 AND 240
     OR p_funding_source NOT IN ('quota', 'credits') THEN
    RAISE EXCEPTION 'invalid synastry follow-up claim parameters' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.bazi_profiles WHERE id = p_self_profile_id AND owner_user_id = p_user_id AND is_owner = true AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Self profile must be the user owner profile' USING ERRCODE = '42501'; END IF;
  PERFORM 1 FROM public.bazi_profiles WHERE id = p_partner_profile_id AND owner_user_id = p_user_id AND is_owner = false AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Partner profile is not owned by user or is owner profile' USING ERRCODE = '42501'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('|', 'synastry-follow-up', p_user_id::TEXT), 0));
  v_now := clock_timestamp();
  v_member_until := public.content_member_until(p_user_id, COALESCE(p_allow_sandbox, false), v_now);
  v_is_member := COALESCE(v_member_until > v_now, false);

  SELECT * INTO v_exact FROM public.synastry_follow_ups
  WHERE user_id = p_user_id AND client_request_id = p_client_request_id FOR UPDATE;

  IF v_exact.id IS NOT NULL THEN
    IF v_exact.status = 'ready' THEN
      RETURN QUERY SELECT 'ready'::TEXT, v_exact.id, v_exact.status, NULL::UUID, v_exact.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, false, v_is_member, 0, 0, NULL::TEXT;
      RETURN;
    END IF;
    IF v_exact.status = 'generating' AND v_exact.lease_expires_at > v_now THEN
      RETURN QUERY SELECT 'join'::TEXT, v_exact.id, v_exact.status, NULL::UUID, v_exact.lease_epoch, v_exact.lease_expires_at, NULL::TIMESTAMPTZ, false, v_is_member, 0, 0, NULL::TEXT;
      RETURN;
    END IF;
    IF v_exact.status = 'retry_wait' AND v_exact.next_retry_at > v_now THEN
      RETURN QUERY SELECT 'wait'::TEXT, v_exact.id, v_exact.status, NULL::UUID, v_exact.lease_epoch, NULL::TIMESTAMPTZ, v_exact.next_retry_at, false, v_is_member, 0, 0, NULL::TEXT;
      RETURN;
    END IF;
  END IF;

  IF p_funding_source = 'quota' THEN
    IF NOT v_is_member THEN
      RETURN QUERY SELECT 'membership_required'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID, 0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, false, false, 0, 0, 'SYNASTRY_FOLLOW_UP_LIMIT_REACHED'::TEXT;
      RETURN;
    END IF;

    SELECT COUNT(*) INTO v_member_30d_count FROM public.synastry_follow_ups
    WHERE user_id = p_user_id
      AND funding_source = 'quota'
      AND created_at > v_now - INTERVAL '30 days'
      AND (status = 'ready' OR (status = 'generating' AND lease_expires_at > v_now))
      AND (v_exact.id IS NULL OR id <> v_exact.id);

    IF v_member_30d_count >= p_member_monthly_limit THEN
      RETURN QUERY SELECT 'rate_limited'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID, 0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, false, true, 0, 0, 'SYNASTRY_FOLLOW_UP_MONTHLY_LIMIT'::TEXT;
      RETURN;
    END IF;
  END IF;

  SELECT COUNT(*) INTO v_user_active_count FROM public.synastry_follow_ups
  WHERE user_id = p_user_id AND status = 'generating' AND lease_expires_at > v_now AND (v_exact.id IS NULL OR id <> v_exact.id);
  IF v_user_active_count >= 2 THEN
    RETURN QUERY SELECT 'busy'::TEXT, v_exact.id, v_exact.status, NULL::UUID, COALESCE(v_exact.lease_epoch, 0), NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, false, v_is_member, 0, 0, NULL::TEXT;
    RETURN;
  END IF;

  SELECT COUNT(*) INTO v_global_active_count FROM public.synastry_follow_ups
  WHERE status = 'generating' AND lease_expires_at > v_now AND (v_exact.id IS NULL OR id <> v_exact.id);
  IF v_global_active_count >= p_max_active_generations THEN
    RETURN QUERY SELECT 'busy'::TEXT, v_exact.id, v_exact.status, NULL::UUID, COALESCE(v_exact.lease_epoch, 0), NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, false, v_is_member, 0, 0, NULL::TEXT;
    RETURN;
  END IF;

  v_token := gen_random_uuid();
  IF v_exact.id IS NULL THEN
    INSERT INTO public.synastry_follow_ups (
      user_id, report_id, self_profile_id, partner_profile_id, context, client_request_id,
      parent_follow_up_id, suggested_index, question, source_locale, is_free_trial,
      funding_source, credit_reservation_id,
      status, lease_token, lease_epoch, attempt_count, lease_expires_at
    ) VALUES (
      p_user_id, p_report_id, p_self_profile_id, p_partner_profile_id, p_context, p_client_request_id,
      p_parent_follow_up_id, p_suggested_index, v_trimmed_question, p_source_locale, false,
      p_funding_source, p_credit_reservation_id,
      'generating', v_token, 1, 1, v_now + make_interval(secs => p_lease_ttl_seconds)
    ) RETURNING * INTO v_exact;
    RETURN QUERY SELECT 'owner'::TEXT, v_exact.id, v_exact.status, v_exact.lease_token, v_exact.lease_epoch, v_exact.lease_expires_at, NULL::TIMESTAMPTZ, false, v_is_member, 0, 0, NULL::TEXT;
    RETURN;
  END IF;

  v_prev_status := v_exact.status;
  UPDATE public.synastry_follow_ups
  SET status = 'generating', report_id = COALESCE(p_report_id, report_id),
      funding_source = p_funding_source, credit_reservation_id = COALESCE(p_credit_reservation_id, credit_reservation_id),
      lease_token = v_token, lease_epoch = lease_epoch + 1, attempt_count = attempt_count + 1,
      lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds), next_retry_at = NULL, last_error = NULL, updated_at = v_now
  WHERE id = v_exact.id RETURNING * INTO v_exact;
  RETURN QUERY SELECT CASE WHEN v_prev_status = 'generating' THEN 'owner_takeover'::TEXT ELSE 'owner'::TEXT END,
    v_exact.id, v_exact.status, v_exact.lease_token, v_exact.lease_epoch, v_exact.lease_expires_at, NULL::TIMESTAMPTZ, false, v_is_member, 0, 0, NULL::TEXT;
END;
$$;

-- Backward-compatible 15-arg wrapper (defaults to 0 free, 10/30d member)
CREATE OR REPLACE FUNCTION public.claim_synastry_follow_up(
  p_user_id UUID, p_self_profile_id UUID, p_partner_profile_id UUID, p_context TEXT,
  p_client_request_id UUID, p_question TEXT, p_report_id UUID DEFAULT NULL,
  p_parent_follow_up_id UUID DEFAULT NULL, p_suggested_index SMALLINT DEFAULT NULL,
  p_source_locale TEXT DEFAULT 'zh-Hans', p_allow_sandbox BOOLEAN DEFAULT false,
  p_lease_ttl_seconds INTEGER DEFAULT 150, p_free_limit INTEGER DEFAULT 0,
  p_member_daily_limit INTEGER DEFAULT 10, p_max_active_generations INTEGER DEFAULT 30
)
RETURNS TABLE (
  claim_outcome TEXT, follow_up_id UUID, follow_up_status TEXT,
  claim_lease_token UUID, claim_lease_epoch BIGINT,
  claim_lease_expires_at TIMESTAMPTZ, claim_next_retry_at TIMESTAMPTZ,
  is_free_trial BOOLEAN, is_unlimited BOOLEAN,
  free_used INTEGER, free_remaining INTEGER, gate_reason TEXT
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
BEGIN
  RETURN QUERY SELECT * FROM public.claim_synastry_follow_up(
    p_user_id, p_self_profile_id, p_partner_profile_id, p_context, p_client_request_id,
    p_question, p_report_id, p_parent_follow_up_id, p_suggested_index, p_source_locale,
    p_allow_sandbox, p_lease_ttl_seconds, p_free_limit, p_member_daily_limit,
    p_max_active_generations, 'quota'::TEXT, NULL::UUID
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_synastry_follow_up(UUID, UUID, UUID, TEXT, UUID, TEXT, UUID, UUID, SMALLINT, TEXT, BOOLEAN, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_synastry_follow_up(UUID, UUID, UUID, TEXT, UUID, TEXT, UUID, UUID, SMALLINT, TEXT, BOOLEAN, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, UUID)
  TO service_role;

COMMIT;
