-- ============================================================
-- 046_fix_synastry_claim_report_ambiguity.sql
-- Fix PL/pgSQL OUT parameter vs table column ambiguity ("slot_index" / "is_free_slot")
-- in public.claim_synastry_report (15-arg V2 function).
-- ============================================================

BEGIN;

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
#variable_conflict use_column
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

  SELECT * INTO v_existing_full FROM public.synastry_reports sr
  WHERE sr.user_id = p_user_id AND sr.self_profile_id = p_self_profile_id
    AND sr.partner_profile_id = p_partner_profile_id AND sr.context = p_context
    AND sr.input_hash = p_input_hash AND sr.section_mode = 'full_5' AND sr.status = 'ready'
  LIMIT 1;
  IF FOUND THEN
    SELECT COALESCE(s.slot_index, 1), COALESCE(s.is_free_slot, false) INTO v_slot_index, v_is_free_slot
    FROM public.synastry_partner_slots s WHERE s.user_id = p_user_id AND s.partner_profile_id = p_partner_profile_id;
    RETURN QUERY SELECT 'ready'::TEXT, v_existing_full.id, v_existing_full.status, NULL::UUID,
      v_existing_full.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, COALESCE(v_slot_index, 1), COALESCE(v_is_free_slot, false);
    RETURN;
  END IF;

  SELECT * INTO v_exact FROM public.synastry_reports sr
  WHERE sr.user_id = p_user_id AND sr.self_profile_id = p_self_profile_id
    AND sr.partner_profile_id = p_partner_profile_id AND sr.context = p_context
    AND sr.input_hash = p_input_hash AND sr.section_mode = p_section_mode
  FOR UPDATE;

  SELECT * INTO v_slot FROM public.synastry_partner_slots s
  WHERE s.user_id = p_user_id AND s.partner_profile_id = p_partner_profile_id FOR UPDATE;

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

  IF p_section_mode = 'trial_2' THEN
    SELECT * INTO v_trial FROM public.user_synastry_trial_claims tc WHERE tc.user_id = p_user_id FOR UPDATE;
    IF FOUND AND (v_trial.partner_profile_id <> p_partner_profile_id OR v_trial.context <> p_context) THEN
      RETURN QUERY SELECT 'trial_exhausted'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID, 0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, 1, false;
      RETURN;
    END IF;

    IF v_slot.id IS NULL THEN
      SELECT COALESCE(MAX(s.slot_index), 0) INTO v_max_slot FROM public.synastry_partner_slots s WHERE s.user_id = p_user_id;
      INSERT INTO public.synastry_partner_slots (user_id, partner_profile_id, slot_index, is_free_slot, first_unlocked_as_member, unlocked_month, unlock_kind)
      VALUES (p_user_id, p_partner_profile_id, v_max_slot + 1, (v_max_slot = 0), false, NULL, 'free_trial_2')
      RETURNING * INTO v_slot;
    END IF;
    v_slot_index := v_slot.slot_index;
    v_is_free_slot := true;
  ELSE
    IF p_funding_source = 'credits' THEN
      IF v_slot.id IS NULL THEN
        SELECT COALESCE(MAX(s.slot_index), 0) INTO v_max_slot FROM public.synastry_partner_slots s WHERE s.user_id = p_user_id;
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

      IF v_slot.id IS NOT NULL AND v_slot.unlock_kind IN ('member_quota', 'credits') THEN
        NULL;
      ELSE
        SELECT COUNT(*) INTO v_member_month_count
        FROM public.synastry_partner_slots s
        WHERE s.user_id = p_user_id AND s.unlock_kind = 'member_quota' AND s.unlocked_month = v_current_month;

        IF v_member_month_count >= 2 THEN
          RETURN QUERY SELECT 'monthly_partner_limit'::TEXT, NULL::UUID, NULL::TEXT, NULL::UUID, 0::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, COALESCE(v_slot.slot_index, 1), false;
          RETURN;
        END IF;

        IF v_slot.id IS NULL THEN
          SELECT COALESCE(MAX(s.slot_index), 0) INTO v_max_slot FROM public.synastry_partner_slots s WHERE s.user_id = p_user_id;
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

  SELECT COUNT(*) INTO v_global_active_count FROM public.synastry_reports sr
  WHERE sr.status = 'generating' AND sr.lease_expires_at > v_now AND (v_exact.id IS NULL OR sr.id <> v_exact.id);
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

REVOKE ALL ON FUNCTION public.claim_synastry_report(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, INTEGER, INTEGER, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_synastry_report(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, INTEGER, INTEGER, TEXT, TEXT, UUID, UUID)
  TO service_role;

COMMIT;
