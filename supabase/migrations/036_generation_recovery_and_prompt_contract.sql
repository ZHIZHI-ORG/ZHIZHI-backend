-- Recover transient generation failures with a bounded 24-hour attempt window.
-- Prompt revisions are provenance, not authorization or stored-content compatibility.
BEGIN;
CREATE OR REPLACE FUNCTION prevent_ready_recommendation_batch_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'ready' THEN
    RAISE EXCEPTION 'READY recommendation batches are immutable'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.profile_id IS DISTINCT FROM OLD.profile_id
     OR NEW.after_batch_id IS DISTINCT FROM OLD.after_batch_id
     OR NEW.effective_date IS DISTINCT FROM OLD.effective_date
     OR NEW.profile_revision_hash IS DISTINCT FROM OLD.profile_revision_hash
     OR NEW.generation_timezone IS DISTINCT FROM OLD.generation_timezone THEN
    RAISE EXCEPTION 'Recommendation batch successor slot is immutable'
      USING ERRCODE = '55000';
  END IF;

  -- Input metadata may change only when a failed/expired attempt is fenced by
  -- a new lease. The slot still remains the same, so a late open cannot create
  -- a second successor; it can only affect a genuinely new AI invocation.
  IF (
    NEW.generation_key IS DISTINCT FROM OLD.generation_key
    OR NEW.profile_updated_at IS DISTINCT FROM OLD.profile_updated_at
    OR NEW.input_hash IS DISTINCT FROM OLD.input_hash
    OR NEW.valid_until IS DISTINCT FROM OLD.valid_until
  )
  AND NOT (
    NEW.status = 'generating'
    AND NEW.lease_epoch = OLD.lease_epoch + 1
    AND (
      OLD.status = 'retry_wait'
      OR (
        OLD.status = 'generating'
        AND OLD.lease_expires_at <= clock_timestamp()
      )
    )
  ) THEN
    RAISE EXCEPTION 'Recommendation input snapshot can change only with a new retry/takeover lease'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status = 'generating'
     AND NEW.status NOT IN ('generating', 'retry_wait', 'ready') THEN
    RAISE EXCEPTION 'Invalid recommendation batch transition: % -> %', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;

  -- A budget wait may postpone the same attempt, without changing its identity,
  -- snapshots, counters or fencing token. All other retry mutations need a lease.
  IF OLD.status = 'retry_wait' AND NEW.status = 'retry_wait'
     AND NEW.next_attempt_at >= OLD.next_attempt_at
     AND (to_jsonb(NEW) - 'next_attempt_at' - 'updated_at') = (to_jsonb(OLD) - 'next_attempt_at' - 'updated_at') THEN
    RETURN NEW;
  END IF;

  IF OLD.status = 'retry_wait' AND NEW.status <> 'generating' THEN
    RAISE EXCEPTION 'Invalid recommendation batch transition: % -> %', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
ALTER TABLE medium_insight_batches ADD COLUMN attempt_window_started_at timestamptz NOT NULL DEFAULT clock_timestamp();
ALTER TABLE medium_insight_batches DROP CONSTRAINT medium_insight_batches_attempt_count_check;
ALTER TABLE medium_insight_batches ADD CONSTRAINT medium_insight_batches_attempt_count_check CHECK (attempt_count BETWEEN 1 AND 9);
UPDATE medium_insight_batches SET status = 'retry_wait', next_attempt_at = clock_timestamp() + interval '15 minutes',
  lease_token = NULL, lease_expires_at = NULL
WHERE status = 'failed' AND last_error_code IN
  ('ATTEMPT_LIMIT','CANDIDATE','DUPLICATE_DOMAIN','DUPLICATE_FACT_REF','FINISH_REASON','GENERATION_INTERNAL','INTERNAL','INVALID_CARD','INVALID_CARDINALITY','INVALID_CONTENT_TYPE','INVALID_DOMAIN','INVALID_FACT_REFS','INVALID_FOLLOW_UPS','INVALID_JSON','INVALID_PARAGRAPHS','INVALID_PREVIEW','INVALID_SCHEMA','INVALID_TEXT','INVALID_TITLE','MISSING_DOMAIN','NETWORK','PROVIDER_RATE_LIMIT','PROVIDER_UNAVAILABLE','RESPONSE_TOO_LARGE','SOURCE_FACT_NOT_USED','TIMEOUT','TIME_FACT_NOT_USED','UNKNOWN_FACT_REF');
ALTER TABLE insight_card_details ADD COLUMN attempt_window_started_at timestamptz NOT NULL DEFAULT clock_timestamp();
ALTER TABLE insight_card_details DROP CONSTRAINT insight_card_details_attempt_count_check;
ALTER TABLE insight_card_details ADD CONSTRAINT insight_card_details_attempt_count_check CHECK (attempt_count BETWEEN 1 AND 9);
UPDATE insight_card_details SET status = 'retry_wait', next_attempt_at = clock_timestamp() + interval '15 minutes',
  lease_token = NULL, lease_expires_at = NULL
WHERE status = 'failed' AND last_error_code IN
  ('ATTEMPT_LIMIT','CANDIDATE','DUPLICATE_DOMAIN','DUPLICATE_FACT_REF','FINISH_REASON','GENERATION_INTERNAL','INTERNAL','INVALID_CARD','INVALID_CARDINALITY','INVALID_CONTENT_TYPE','INVALID_DOMAIN','INVALID_FACT_REFS','INVALID_FOLLOW_UPS','INVALID_JSON','INVALID_PARAGRAPHS','INVALID_PREVIEW','INVALID_SCHEMA','INVALID_TEXT','INVALID_TITLE','MISSING_DOMAIN','NETWORK','PROVIDER_RATE_LIMIT','PROVIDER_UNAVAILABLE','RESPONSE_TOO_LARGE','SOURCE_FACT_NOT_USED','TIMEOUT','TIME_FACT_NOT_USED','UNKNOWN_FACT_REF');
ALTER TABLE insight_card_follow_ups ADD COLUMN attempt_window_started_at timestamptz NOT NULL DEFAULT clock_timestamp();
ALTER TABLE insight_card_follow_ups DROP CONSTRAINT insight_card_follow_ups_attempt_count_check;
ALTER TABLE insight_card_follow_ups ADD CONSTRAINT insight_card_follow_ups_attempt_count_check CHECK (attempt_count BETWEEN 1 AND 9);
UPDATE insight_card_follow_ups SET status = 'retry_wait', next_attempt_at = clock_timestamp() + interval '15 minutes',
  lease_token = NULL, lease_expires_at = NULL
WHERE status = 'failed' AND last_error_code IN
  ('ATTEMPT_LIMIT','CANDIDATE','DUPLICATE_DOMAIN','DUPLICATE_FACT_REF','FINISH_REASON','GENERATION_INTERNAL','INTERNAL','INVALID_CARD','INVALID_CARDINALITY','INVALID_CONTENT_TYPE','INVALID_DOMAIN','INVALID_FACT_REFS','INVALID_FOLLOW_UPS','INVALID_JSON','INVALID_PARAGRAPHS','INVALID_PREVIEW','INVALID_SCHEMA','INVALID_TEXT','INVALID_TITLE','MISSING_DOMAIN','NETWORK','PROVIDER_RATE_LIMIT','PROVIDER_UNAVAILABLE','RESPONSE_TOO_LARGE','SOURCE_FACT_NOT_USED','TIMEOUT','TIME_FACT_NOT_USED','UNKNOWN_FACT_REF');
ALTER TABLE recommendation_batches ADD COLUMN attempt_window_started_at timestamptz NOT NULL DEFAULT clock_timestamp();
CREATE OR REPLACE FUNCTION claim_medium_insight_batch_v2(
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
  p_max_attempts INTEGER DEFAULT 9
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
  v_same_version_count INTEGER;
  v_previous_status TEXT;
  v_same_version BOOLEAN;
BEGIN
  IF p_candidate_date IS NULL OR p_source_boundary_at IS NULL OR p_profile_updated_at IS NULL
     OR p_contract_version IS NULL OR p_fact_projection_version IS NULL
     OR p_context_projection_version IS NULL OR p_generator_version IS NULL
     OR p_prompt_version IS NULL OR p_output_schema_version IS NULL THEN
    RAISE EXCEPTION 'medium insight V2 claim requires complete identity' USING ERRCODE = '22023';
  END IF;
  IF p_fact_hash IS NULL OR length(p_fact_hash) <> 64 THEN
    RAISE EXCEPTION 'medium insight fact hash must be sha256' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_fact_snapshot_json) <> 'object'
     OR jsonb_typeof(p_soft_context_snapshot_json) <> 'object'
     OR p_soft_context_snapshot_json->>'version' IS DISTINCT FROM p_context_projection_version THEN
    RAISE EXCEPTION 'medium insight V2 snapshots are invalid' USING ERRCODE = '22023';
  END IF;
  IF p_lease_ttl_seconds NOT BETWEEN 130 AND 300 OR p_max_attempts NOT BETWEEN 1 AND 9 THEN
    RAISE EXCEPTION 'medium insight lease or attempts out of range' USING ERRCODE = '22023';
  END IF;

  SELECT profile.updated_at, profile.is_owner INTO v_profile_updated_at, v_profile_is_owner
  FROM bazi_profiles AS profile
  WHERE profile.id = p_profile_id AND profile.owner_user_id = p_user_id
    AND profile.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND OR v_profile_is_owner IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'medium insight profile is not the owned self profile' USING ERRCODE = '42501';
  END IF;
  IF v_profile_updated_at IS DISTINCT FROM p_profile_updated_at THEN
    RAISE EXCEPTION 'medium insight profile revision changed before claim' USING ERRCODE = '40001';
  END IF;

  SELECT batch.* INTO v_head FROM medium_insight_batches AS batch
  WHERE batch.user_id = p_user_id AND batch.profile_id = p_profile_id AND batch.effective_date <= p_candidate_date
  ORDER BY batch.effective_date DESC, batch.batch_revision DESC LIMIT 1 FOR UPDATE;

  IF v_head.id IS NULL OR p_candidate_date > v_head.effective_date THEN
    v_target_date := p_candidate_date;
    v_revision := 0;
    v_supersedes := NULL;
  ELSE
    v_target_date := v_head.effective_date;
    v_same_version := v_head.contract_version = p_contract_version
      AND v_head.fact_projection_version = p_fact_projection_version
      AND v_head.context_projection_version = p_context_projection_version
      AND v_head.generator_version = p_generator_version
      AND v_head.prompt_version = p_prompt_version
      AND v_head.output_schema_version = p_output_schema_version;
    IF v_same_version AND v_head.fact_hash = p_fact_hash THEN
      v_batch := v_head;
    ELSE
      IF v_same_version THEN
        SELECT COUNT(*) INTO v_same_version_count FROM medium_insight_batches
        WHERE user_id = p_user_id AND profile_id = p_profile_id
          AND effective_date = v_target_date
          AND contract_version = p_contract_version
          AND fact_projection_version = p_fact_projection_version
          AND context_projection_version = p_context_projection_version
          AND generator_version = p_generator_version
          AND prompt_version = p_prompt_version
          AND output_schema_version = p_output_schema_version;
        IF v_same_version_count >= 2 THEN
          RETURN QUERY SELECT 'fact_revision_exhausted'::TEXT, v_head.id, v_head.status,
            v_target_date, p_candidate_date < v_target_date, NULL::UUID, v_head.lease_epoch,
            NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
          RETURN;
        END IF;
      END IF;
      v_revision := v_head.batch_revision + 1;
      v_supersedes := v_head.id;
    END IF;
  END IF;

  IF p_fact_snapshot_json->>'effective_date' IS DISTINCT FROM v_target_date::TEXT THEN
    RAISE EXCEPTION 'medium insight target date changed during claim' USING ERRCODE = '40001';
  END IF;

  IF v_batch.id IS NOT NULL THEN
    IF v_batch.status = 'ready' THEN
      RETURN QUERY SELECT 'ready'::TEXT, v_batch.id, v_batch.status, v_target_date,
        p_candidate_date < v_target_date, NULL::UUID, v_batch.lease_epoch,
        NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;
    IF v_batch.status = 'failed' THEN
      RETURN QUERY SELECT 'failed'::TEXT, v_batch.id, v_batch.status, v_target_date,
        p_candidate_date < v_target_date, NULL::UUID, v_batch.lease_epoch,
        NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;
    IF v_batch.status = 'generating' AND v_batch.lease_expires_at > v_now THEN
      RETURN QUERY SELECT 'join'::TEXT, v_batch.id, v_batch.status, v_target_date,
        p_candidate_date < v_target_date, NULL::UUID, v_batch.lease_epoch,
        v_batch.lease_expires_at, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;
    IF v_batch.status = 'retry_wait' AND v_batch.next_attempt_at > v_now THEN
      RETURN QUERY SELECT 'wait'::TEXT, v_batch.id, v_batch.status, v_target_date,
        p_candidate_date < v_target_date, NULL::UUID, v_batch.lease_epoch,
        NULL::TIMESTAMPTZ, v_batch.next_attempt_at;
      RETURN;
    END IF;
    IF v_batch.attempt_count >= p_max_attempts AND v_batch.attempt_window_started_at + interval '24 hours' > v_now THEN
      UPDATE medium_insight_batches SET status = 'retry_wait', lease_token = NULL, lease_expires_at = NULL,
        next_attempt_at = v_batch.attempt_window_started_at + interval '24 hours', updated_at = v_now WHERE id = v_batch.id;
      RETURN QUERY SELECT 'wait'::TEXT, v_batch.id, 'retry_wait'::TEXT, v_target_date,
        p_candidate_date < v_target_date, NULL::UUID, v_batch.lease_epoch, NULL::TIMESTAMPTZ, v_batch.attempt_window_started_at + interval '24 hours';
      RETURN;
    END IF;
  END IF;

  SELECT COUNT(*) INTO v_active_count FROM medium_insight_batches
  WHERE status = 'generating' AND lease_expires_at > v_now
    AND (v_batch.id IS NULL OR id <> v_batch.id);
  IF v_active_count >= p_max_active_generations THEN
    RETURN QUERY SELECT 'busy'::TEXT, v_batch.id, v_batch.status, v_target_date,
      p_candidate_date < v_target_date, NULL::UUID, COALESCE(v_batch.lease_epoch, 0),
      NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_token := gen_random_uuid();
  IF v_batch.id IS NULL THEN
    v_generation_key := encode(extensions.digest(concat_ws('|', p_user_id::TEXT,
      p_profile_id::TEXT, v_target_date::TEXT, p_fact_hash, p_contract_version,
      p_fact_projection_version, p_context_projection_version, p_generator_version,
      p_prompt_version, p_output_schema_version), 'sha256'), 'hex');
    INSERT INTO medium_insight_batches (
      generation_key, user_id, profile_id, effective_date, batch_revision,
      supersedes_batch_id, generation_timezone, source_boundary_at, profile_updated_at,
      fact_hash, fact_snapshot_json, soft_context_snapshot_json, status, lease_token,
      lease_epoch, lease_expires_at, attempt_count, contract_version,
      fact_projection_version, context_projection_version, generator_version,
      prompt_version, output_schema_version
    ) VALUES (
      v_generation_key, p_user_id, p_profile_id, v_target_date, v_revision,
      v_supersedes, p_generation_timezone, p_source_boundary_at, p_profile_updated_at,
      p_fact_hash, p_fact_snapshot_json, p_soft_context_snapshot_json, 'generating',
      v_token, 1, v_now + make_interval(secs => p_lease_ttl_seconds), 1,
      p_contract_version, p_fact_projection_version, p_context_projection_version, p_generator_version,
      p_prompt_version, p_output_schema_version
    ) RETURNING * INTO v_batch;
    RETURN QUERY SELECT 'owner'::TEXT, v_batch.id, v_batch.status, v_target_date,
      p_candidate_date < v_target_date, v_batch.lease_token, v_batch.lease_epoch,
      v_batch.lease_expires_at, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_previous_status := v_batch.status;
  UPDATE medium_insight_batches AS batch SET
    status = 'generating', lease_token = v_token, lease_epoch = batch.lease_epoch + 1,
    lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
    attempt_count = CASE WHEN v_batch.attempt_window_started_at + interval '24 hours' <= v_now THEN 1 ELSE v_batch.attempt_count + 1 END,
    attempt_window_started_at = CASE WHEN v_batch.attempt_window_started_at + interval '24 hours' <= v_now THEN v_now ELSE v_batch.attempt_window_started_at END, next_attempt_at = NULL,
    last_error_code = NULL, last_error_stage = NULL, updated_at = v_now
  WHERE batch.id = v_batch.id
    AND ((batch.status = 'generating' AND batch.lease_expires_at <= v_now)
      OR (batch.status = 'retry_wait' AND batch.next_attempt_at <= v_now))
  RETURNING batch.* INTO v_batch;
  IF NOT FOUND THEN RAISE EXCEPTION 'medium insight claim state changed' USING ERRCODE = '40001'; END IF;
  RETURN QUERY SELECT CASE WHEN v_previous_status = 'generating' THEN 'owner_takeover' ELSE 'owner' END,
    v_batch.id, v_batch.status, v_target_date, p_candidate_date < v_target_date,
    v_batch.lease_token, v_batch.lease_epoch, v_batch.lease_expires_at, NULL::TIMESTAMPTZ;
END;
$$;

CREATE OR REPLACE FUNCTION claim_insight_card_detail(
  p_user_id UUID, p_source_type TEXT, p_source_batch_id UUID, p_source_item_id TEXT,
  p_generation_key TEXT, p_contract_version TEXT, p_prompt_version TEXT,
  p_output_schema_version TEXT, p_model_identity TEXT,
  p_lease_ttl_seconds INTEGER DEFAULT 150, p_max_attempts INTEGER DEFAULT 9, p_allow_sandbox BOOLEAN DEFAULT false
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
  v_daily_count INTEGER;
  v_active_count INTEGER;
  v_access JSONB;
BEGIN
  IF p_user_id IS NULL OR p_source_type NOT IN ('medium', 'large') OR p_source_batch_id IS NULL OR p_source_item_id IS NULL THEN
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
  IF p_source_type NOT IN ('medium', 'large')
     OR p_contract_version <> 'insight_card_content_v2'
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

      v_profile_id := v_medium.profile_id;
      v_context := v_medium.soft_context_snapshot_json;
      v_card_refs := v_item->'fact_refs';
      IF jsonb_typeof(v_medium.fact_snapshot_json->'facts') <> 'array'
         OR jsonb_typeof(v_card_refs) <> 'array'
         OR jsonb_array_length(v_card_refs) NOT BETWEEN 1 AND 4
         OR EXISTS (
           SELECT 1 FROM jsonb_array_elements(v_card_refs) AS card_ref(value)
           WHERE jsonb_typeof(card_ref.value) <> 'string'
             OR length(btrim(card_ref.value #>> '{}')) = 0
         )
         OR (SELECT COUNT(*) FROM jsonb_array_elements_text(v_card_refs))
            <> (SELECT COUNT(DISTINCT ref)
                FROM jsonb_array_elements_text(v_card_refs) AS refs(ref)) THEN
        RAISE EXCEPTION 'medium source card has invalid hard fact references'
          USING ERRCODE = '22023';
      END IF;

      v_structure_refs := '[]'::JSONB;
      FOREACH v_structure_source IN ARRAY ARRAY[
        'month_command', 'day_master_capacity', 'pattern_candidates', 'yongshen_basis'
      ]::TEXT[] LOOP
        SELECT COUNT(*),
          COUNT(*) FILTER (
            WHERE jsonb_typeof(fact->'ref') = 'string'
              AND length(btrim(fact->>'ref')) BETWEEN 1 AND 256
          ),
          MIN(fact->>'ref')
        INTO v_structure_count, v_valid_structure_count, v_structure_ref
        FROM jsonb_array_elements(v_medium.fact_snapshot_json->'facts') fact
        WHERE fact->>'source' = v_structure_source;
        IF v_structure_count <> 1 OR v_valid_structure_count <> 1
           OR v_structure_refs ? v_structure_ref THEN
          RAISE EXCEPTION 'medium structural foundation is missing or duplicated'
            USING ERRCODE = '22023';
        END IF;
        v_structure_refs := v_structure_refs || jsonb_build_array(v_structure_ref);
      END LOOP;

      v_refs := v_structure_refs;
      FOR v_ref IN
        SELECT card_ref.ref
        FROM jsonb_array_elements_text(v_card_refs) WITH ORDINALITY AS card_ref(ref, position)
        ORDER BY card_ref.position
      LOOP
        IF NOT v_refs ? v_ref THEN
          v_refs := v_refs || jsonb_build_array(v_ref);
        END IF;
      END LOOP;

      SELECT jsonb_set(
        v_medium.fact_snapshot_json,
        '{facts}',
        COALESCE(jsonb_agg(resolved.fact ORDER BY requested.position), '[]'::JSONB)
      ) INTO v_selected
      FROM jsonb_array_elements_text(v_refs) WITH ORDINALITY AS requested(ref, position)
      JOIN LATERAL (
        SELECT fact
        FROM jsonb_array_elements(v_medium.fact_snapshot_json->'facts') fact
        WHERE fact->>'ref' = requested.ref
      ) AS resolved ON TRUE;
      IF jsonb_array_length(v_selected->'facts') <> jsonb_array_length(v_refs)
         OR (SELECT COUNT(DISTINCT fact->>'ref')
             FROM jsonb_array_elements(v_selected->'facts') fact)
            <> jsonb_array_length(v_refs) THEN
        RAISE EXCEPTION 'medium detail facts do not resolve uniquely'
          USING ERRCODE = '22023';
      END IF;
    ELSE
      SELECT * INTO v_large FROM recommendation_batches
      WHERE id = p_source_batch_id AND user_id = p_user_id AND status = 'ready'
        AND output_schema_version = 'recommendation_output_v4'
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

      IF v_large.generation_kind <> 'ai' THEN
        RAISE EXCEPTION 'large source must be a complete generated deck' USING ERRCODE = '42501';
      END IF;

      IF v_large.input_snapshot_json IS NULL
         OR v_large.input_snapshot_json->>'contract_version' <> 'recommendation_ai_v9'
         OR v_large.input_snapshot_json->>'taxonomy_version' <> 'recommendation_taxonomy_v4'
         THEN
        RAISE EXCEPTION 'large source grounding snapshot not found' USING ERRCODE = '42501';
      END IF;

      v_profile_id := v_large.profile_id;
      v_context := COALESCE(v_large.input_snapshot_json->'reality_context', '{}'::JSONB);
      v_card_refs := v_item#>'{event_hypothesis,fact_refs}';
      v_structure_facts := v_large.input_snapshot_json->'structure_facts';
      IF jsonb_typeof(v_item->'question') <> 'string' OR length(btrim(v_item->>'question')) = 0
         OR jsonb_typeof(v_item->'preview') <> 'string' OR length(btrim(v_item->>'preview')) = 0
         OR jsonb_typeof(v_item->'body') <> 'string' OR length(btrim(v_item->>'body')) = 0
         OR jsonb_typeof(v_card_refs) <> 'array'
         OR jsonb_array_length(v_card_refs) NOT BETWEEN 1 AND 6
         OR NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements_text(v_card_refs) AS refs(ref)
           WHERE refs.ref LIKE 'time:%'
         )
         OR (SELECT COUNT(*) FROM jsonb_array_elements_text(v_card_refs))
            <> (SELECT COUNT(DISTINCT ref)
                FROM jsonb_array_elements_text(v_card_refs) AS refs(ref)) THEN
        RAISE EXCEPTION 'large source card is incomplete or lacks time facts'
          USING ERRCODE = '22023';
      END IF;
      IF jsonb_typeof(v_structure_facts) <> 'array' THEN
        RAISE EXCEPTION 'large structure foundation is missing' USING ERRCODE = '22023';
      END IF;

      v_structure_refs := '[]'::JSONB;
      FOREACH v_structure_source IN ARRAY ARRAY[
        'month_command', 'day_master_capacity', 'pattern_candidates', 'yongshen_basis'
      ]::TEXT[] LOOP
        SELECT COUNT(*),
          COUNT(*) FILTER (
            WHERE jsonb_typeof(fact->'ref') = 'string'
              AND length(btrim(fact->>'ref')) BETWEEN 1 AND 256
          ),
          MIN(fact->>'ref')
        INTO v_structure_count, v_valid_structure_count, v_structure_ref
        FROM jsonb_array_elements(v_structure_facts) fact
        WHERE fact->>'source' = v_structure_source;
        IF v_structure_count <> 1 OR v_valid_structure_count <> 1
           OR v_structure_refs ? v_structure_ref THEN
          RAISE EXCEPTION 'large structural foundation is missing or duplicated'
            USING ERRCODE = '22023';
        END IF;
        v_structure_refs := v_structure_refs || jsonb_build_array(v_structure_ref);
      END LOOP;

      v_refs := v_structure_refs;
      FOR v_ref IN
        SELECT card_ref.ref
        FROM jsonb_array_elements_text(v_card_refs) WITH ORDINALITY AS card_ref(ref, position)
        ORDER BY card_ref.position
      LOOP
        IF NOT v_refs ? v_ref THEN
          v_refs := v_refs || jsonb_build_array(v_ref);
        END IF;
      END LOOP;

      SELECT jsonb_agg(resolved.fact ORDER BY requested.position)
      INTO v_structure_facts
      FROM jsonb_array_elements_text(v_structure_refs) WITH ORDINALITY AS requested(ref, position)
      JOIN LATERAL (
        SELECT fact FROM jsonb_array_elements(v_large.input_snapshot_json->'structure_facts') fact
        WHERE fact->>'ref' = requested.ref
      ) AS resolved ON TRUE;
      IF jsonb_array_length(v_structure_facts) <> 4 THEN
        RAISE EXCEPTION 'large structure references do not resolve uniquely'
          USING ERRCODE = '22023';
      END IF;

      SELECT COALESCE(jsonb_agg(fact), '[]'::JSONB)
      INTO v_storage_facts
      FROM jsonb_array_elements(v_large.input_snapshot_json->'structure_facts') fact
      WHERE fact->>'source' = 'storage_event';

      FOR v_structure_ref IN
        SELECT fact->>'ref'
        FROM jsonb_array_elements(v_storage_facts) fact
        ORDER BY fact->>'ref'
      LOOP
        IF v_structure_ref IS NULL OR length(btrim(v_structure_ref)) = 0
           OR v_refs ? v_structure_ref THEN
          RAISE EXCEPTION 'large storage fact references are invalid'
            USING ERRCODE = '22023';
        END IF;
        v_refs := v_refs || jsonb_build_array(v_structure_ref);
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
          CASE WHEN v_card_refs ? ('time:' || (window_row->>'window_key') || ':timing')
            THEN window_row ELSE window_row - 'timing' END,
          '{interactions}',
          COALESCE((SELECT jsonb_agg(interaction)
            FROM jsonb_array_elements(COALESCE(window_row->'interactions', '[]'::JSONB)) interaction
            WHERE v_card_refs ? ('time:' || (window_row->>'window_key') || ':interaction:' || (interaction->>'id'))
          ), '[]'::JSONB)
        ))
          FROM jsonb_array_elements(COALESCE(v_large.input_snapshot_json->'time_windows', '[]'::JSONB)) window_row
          WHERE window_row->>'window_key' IN (
            SELECT jsonb_array_elements_text(COALESCE(v_item->'referenced_window_keys', '[]'::JSONB))
          )), '[]'::JSONB),
        'available_fact_refs', COALESCE((SELECT jsonb_agg(ref_row)
          FROM jsonb_array_elements(COALESCE(v_large.input_snapshot_json->'available_fact_refs', '[]'::JSONB)) ref_row
          WHERE ref_row->>'ref' IN (SELECT jsonb_array_elements_text(v_card_refs))), '[]'::JSONB)
      );

      IF jsonb_array_length(v_selected->'available_fact_refs') <> jsonb_array_length(v_card_refs)
         OR (SELECT COUNT(DISTINCT ref_row->>'ref')
             FROM jsonb_array_elements(v_selected->'available_fact_refs') ref_row)
            <> jsonb_array_length(v_card_refs) THEN
        RAISE EXCEPTION 'large source card refs do not resolve uniquely'
          USING ERRCODE = '22023';
      END IF;

      FOR v_ref IN SELECT jsonb_array_elements_text(v_card_refs) LOOP
        IF v_ref = 'natal:day_master' THEN
          IF v_selected#>'{fortune_facts,natal,day_master}' IS NULL
             OR v_selected#>'{fortune_facts,natal,day_master}' = 'null'::JSONB THEN
            RAISE EXCEPTION 'large source day-master fact is missing' USING ERRCODE = '22023';
          END IF;
        ELSIF 1 = (
          SELECT COUNT(*) FROM jsonb_array_elements(v_selected#>'{fortune_facts,natal,pillars}') pillar
          WHERE v_ref = 'natal:pillar:' || (pillar->>'position')
        ) THEN NULL;
        ELSIF 1 = (
          SELECT COUNT(*) FROM jsonb_array_elements(v_selected#>'{fortune_facts,mingli_interactions,natal}') interaction
          WHERE v_ref = 'natal:interaction:' || (interaction->>'id')
        ) THEN NULL;
        ELSIF 1 = (
          SELECT COUNT(*) FROM jsonb_array_elements(v_selected->'structure_facts') fact
          WHERE fact->>'source' = 'storage_event' AND fact->>'ref' = v_ref
        ) THEN NULL;
        ELSIF 1 = (
          SELECT COUNT(*) FROM jsonb_array_elements(v_selected->'time_windows') window_row
          WHERE v_ref = 'time:' || (window_row->>'window_key') || ':timing'
            AND jsonb_typeof(window_row->'timing') = 'object'
        ) THEN NULL;
        ELSIF 1 = (
          SELECT COUNT(*) FROM jsonb_array_elements(v_selected->'time_windows') window_row,
            jsonb_array_elements(COALESCE(window_row->'interactions', '[]'::JSONB)) interaction
          WHERE v_ref = 'time:' || (window_row->>'window_key') || ':interaction:' || (interaction->>'id')
        ) THEN NULL;
        ELSE
          RAISE EXCEPTION 'large source fact ref has no selected entity' USING ERRCODE = '22023';
        END IF;
      END LOOP;
    END IF;

    IF jsonb_typeof(v_refs) <> 'array' OR jsonb_array_length(v_refs) = 0
       OR jsonb_array_length(v_refs) > 16
       OR octet_length(v_selected::TEXT) > 196608 THEN
      RAISE EXCEPTION 'selected insight facts are invalid or exceed byte ceiling'
        USING ERRCODE = '22023';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('|', 'insight-detail-active', p_user_id::TEXT), 0));
    -- Eligibility, lease duration and charged day share the post-lock acceptance instant.
    v_now := clock_timestamp();
    v_access := get_content_access(p_user_id, p_allow_sandbox, v_now);
    v_quota_day := (v_access->>'product_day')::date;
    PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('|', 'insight-detail-quota', p_user_id::TEXT, p_source_type, v_quota_day::TEXT), 0));
    IF (v_access #>> ARRAY[p_source_type, 'remaining'])::integer <= 0 THEN
      RAISE EXCEPTION 'insight detail daily limit reached' USING ERRCODE = 'P4291';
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
      grounding_context_snapshot_json, fact_refs_json,
      status, lease_token, lease_epoch, lease_expires_at, attempt_count,
      contract_version, prompt_version, output_schema_version, model_id
    ) VALUES (
      p_generation_key, p_user_id, v_profile_id, p_source_type, p_source_batch_id,
      p_source_item_id, v_quota_day, v_item, v_selected, v_context, v_refs,
      'generating', v_token, 1, v_now + make_interval(secs => p_lease_ttl_seconds), 1,
      p_contract_version, p_prompt_version, p_output_schema_version, p_model_identity
    ) RETURNING * INTO v_row;
    RETURN QUERY SELECT 'owner'::TEXT, v_row.id, v_row.status, v_row.lease_token,
      v_row.lease_epoch, v_row.lease_expires_at, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_row.status = 'ready' THEN
    RETURN QUERY SELECT 'ready'::TEXT, v_row.id, v_row.status, NULL::UUID,
      v_row.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ; RETURN;
  END IF;
  IF v_row.status = 'failed' THEN
    RETURN QUERY SELECT 'failed'::TEXT, v_row.id, v_row.status, NULL::UUID,
      v_row.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ; RETURN;
  END IF;
  IF v_row.status = 'generating' AND v_row.lease_expires_at > v_now THEN
    RETURN QUERY SELECT 'join'::TEXT, v_row.id, v_row.status, NULL::UUID,
      v_row.lease_epoch, v_row.lease_expires_at, NULL::TIMESTAMPTZ; RETURN;
  END IF;
  IF v_row.status = 'retry_wait' AND v_row.next_attempt_at > v_now THEN
    RETURN QUERY SELECT 'wait'::TEXT, v_row.id, v_row.status, NULL::UUID,
      v_row.lease_epoch, NULL::TIMESTAMPTZ, v_row.next_attempt_at; RETURN;
  END IF;
  IF v_row.attempt_count >= p_max_attempts AND v_row.attempt_window_started_at + interval '24 hours' > v_now THEN
      UPDATE insight_card_details SET status = 'retry_wait', lease_token = NULL, lease_expires_at = NULL,
        next_attempt_at = v_row.attempt_window_started_at + interval '24 hours', updated_at = v_now WHERE id = v_row.id;
      RETURN QUERY SELECT 'wait'::TEXT, v_row.id, 'retry_wait'::TEXT, NULL::UUID,
      v_row.lease_epoch, NULL::TIMESTAMPTZ, v_row.attempt_window_started_at + interval '24 hours';
      RETURN;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('|', 'insight-detail-active', p_user_id::TEXT), 0));
    -- Eligibility, lease duration and charged day share the post-lock acceptance instant.
    v_now := clock_timestamp();
    v_access := get_content_access(p_user_id, p_allow_sandbox, v_now);
    v_quota_day := (v_access->>'product_day')::date;
    PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('|', 'insight-detail-quota', p_user_id::TEXT, p_source_type, v_quota_day::TEXT), 0));
    IF (v_access #>> ARRAY[p_source_type, 'remaining'])::integer <= 0 THEN
      RAISE EXCEPTION 'insight detail daily limit reached' USING ERRCODE = 'P4291';
    END IF;
    SELECT count(*) INTO v_active_count FROM insight_card_details
    WHERE user_id = p_user_id AND status = 'generating' AND lease_expires_at > clock_timestamp();
    IF v_active_count >= 2 THEN
      RAISE EXCEPTION 'insight detail active limit reached' USING ERRCODE = 'P4292';
    END IF;

  v_previous_status := v_row.status;
  v_token := gen_random_uuid();
  UPDATE insight_card_details SET status = 'generating', lease_token = v_token,
    lease_epoch = lease_epoch + 1,
    lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
    attempt_count = CASE WHEN v_row.attempt_window_started_at + interval '24 hours' <= v_now THEN 1 ELSE v_row.attempt_count + 1 END,
    attempt_window_started_at = CASE WHEN v_row.attempt_window_started_at + interval '24 hours' <= v_now THEN v_now ELSE v_row.attempt_window_started_at END, quota_day = v_quota_day, next_attempt_at = NULL,
    last_error_code = NULL, last_error_stage = NULL, updated_at = v_now
  WHERE id = v_row.id RETURNING * INTO v_row;
  RETURN QUERY SELECT CASE WHEN v_previous_status = 'generating'
      THEN 'owner_takeover' ELSE 'owner' END,
    v_row.id, v_row.status, v_row.lease_token, v_row.lease_epoch,
    v_row.lease_expires_at, NULL::TIMESTAMPTZ;
END;
$$;

CREATE OR REPLACE FUNCTION claim_insight_card_follow_up(
  p_user_id UUID, p_detail_id UUID, p_parent_follow_up_id UUID,
  p_client_request_id UUID, p_normalized_question_hash TEXT, p_question TEXT,
  p_generation_key TEXT, p_contract_version TEXT, p_prompt_version TEXT,
  p_output_schema_version TEXT, p_model_identity TEXT,
  p_lease_ttl_seconds INTEGER DEFAULT 150,
  p_max_attempts INTEGER DEFAULT 9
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
  v_daily_count INTEGER;
BEGIN
  IF length(p_generation_key) <> 64 OR length(p_normalized_question_hash) <> 64
     OR length(btrim(p_model_identity)) = 0
     OR length(btrim(p_question)) = 0 OR p_lease_ttl_seconds NOT BETWEEN 130 AND 300
     OR p_max_attempts NOT BETWEEN 1 AND 9 THEN
    RAISE EXCEPTION 'invalid insight follow-up claim' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('|', p_user_id::TEXT, p_client_request_id::TEXT), 0));
  SELECT * INTO v_row FROM insight_card_follow_ups
  WHERE user_id = p_user_id AND client_request_id = p_client_request_id FOR UPDATE;
  IF v_row.id IS NOT NULL THEN
    IF v_row.detail_id <> p_detail_id
       OR v_row.parent_follow_up_id IS DISTINCT FROM p_parent_follow_up_id
       OR v_row.normalized_question_hash <> p_normalized_question_hash THEN
      RAISE EXCEPTION 'client_request_id payload conflict' USING ERRCODE = '23505';
    END IF;
  ELSE
    SELECT * INTO v_detail FROM insight_card_details
    WHERE id = p_detail_id AND user_id = p_user_id AND status = 'ready' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'owned ready detail not found' USING ERRCODE = '42501'; END IF;
    IF p_parent_follow_up_id IS NOT NULL THEN
      SELECT * INTO v_parent FROM insight_card_follow_ups
      WHERE id = p_parent_follow_up_id AND user_id = p_user_id
        AND detail_id = p_detail_id AND status = 'ready' FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'ready parent follow-up not found' USING ERRCODE = '42501'; END IF;
    END IF;
    -- Cost protection uses one server-controlled product day: Asia/Hong_Kong
    -- with the existing 23:00 boundary. Source timezones are client supplied
    -- and therefore cannot define a hard per-user quota.
    v_quota_day := ((v_now AT TIME ZONE 'Asia/Hong_Kong') + interval '1 hour')::DATE;
    PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('|',
      'insight-follow-up-quota', p_user_id::TEXT, v_quota_day::TEXT), 0));
    SELECT COUNT(*) INTO v_daily_count FROM insight_card_follow_ups
    WHERE user_id = p_user_id AND quota_day = v_quota_day;
    IF v_daily_count >= 20 THEN
      RAISE EXCEPTION 'insight follow-up daily limit reached' USING ERRCODE = 'P4290';
    END IF;
    v_token := gen_random_uuid();
    INSERT INTO insight_card_follow_ups (
      generation_key, user_id, detail_id, parent_follow_up_id, client_request_id,
      quota_day, normalized_question_hash, question, status, lease_token, lease_epoch,
      lease_expires_at, attempt_count, contract_version, prompt_version,
      output_schema_version, model_id
    ) VALUES (
      p_generation_key, p_user_id, p_detail_id, p_parent_follow_up_id,
      p_client_request_id, v_quota_day, p_normalized_question_hash, p_question, 'generating',
      v_token, 1, v_now + make_interval(secs => p_lease_ttl_seconds), 1,
      p_contract_version, p_prompt_version, p_output_schema_version, p_model_identity
    ) RETURNING * INTO v_row;
    RETURN QUERY SELECT 'owner'::TEXT, v_row.id, v_row.status, v_row.lease_token,
      v_row.lease_epoch, v_row.lease_expires_at, NULL::TIMESTAMPTZ; RETURN;
  END IF;

  IF v_row.status = 'ready' THEN
    RETURN QUERY SELECT 'ready'::TEXT, v_row.id, v_row.status, NULL::UUID,
      v_row.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ; RETURN;
  END IF;
  IF v_row.status = 'failed' THEN
    RETURN QUERY SELECT 'failed'::TEXT, v_row.id, v_row.status, NULL::UUID,
      v_row.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ; RETURN;
  END IF;
  IF v_row.status = 'generating' AND v_row.lease_expires_at > v_now THEN
    RETURN QUERY SELECT 'join'::TEXT, v_row.id, v_row.status, NULL::UUID,
      v_row.lease_epoch, v_row.lease_expires_at, NULL::TIMESTAMPTZ; RETURN;
  END IF;
  IF v_row.status = 'retry_wait' AND v_row.next_attempt_at > v_now THEN
    RETURN QUERY SELECT 'wait'::TEXT, v_row.id, v_row.status, NULL::UUID,
      v_row.lease_epoch, NULL::TIMESTAMPTZ, v_row.next_attempt_at; RETURN;
  END IF;
  IF v_row.attempt_count >= p_max_attempts AND v_row.attempt_window_started_at + interval '24 hours' > v_now THEN
      UPDATE insight_card_follow_ups SET status = 'retry_wait', lease_token = NULL, lease_expires_at = NULL,
        next_attempt_at = v_row.attempt_window_started_at + interval '24 hours', updated_at = v_now WHERE id = v_row.id;
      RETURN QUERY SELECT 'wait'::TEXT, v_row.id, 'retry_wait'::TEXT, NULL::UUID,
      v_row.lease_epoch, NULL::TIMESTAMPTZ, v_row.attempt_window_started_at + interval '24 hours';
      RETURN;
    END IF;
  v_previous_status := v_row.status;
  v_token := gen_random_uuid();
  UPDATE insight_card_follow_ups SET status = 'generating', lease_token = v_token,
    lease_epoch = lease_epoch + 1, lease_expires_at = v_now + make_interval(secs => p_lease_ttl_seconds),
    attempt_count = CASE WHEN v_row.attempt_window_started_at + interval '24 hours' <= v_now THEN 1 ELSE v_row.attempt_count + 1 END,
    attempt_window_started_at = CASE WHEN v_row.attempt_window_started_at + interval '24 hours' <= v_now THEN v_now ELSE v_row.attempt_window_started_at END, next_attempt_at = NULL, last_error_code = NULL,
    last_error_stage = NULL, updated_at = v_now WHERE id = v_row.id RETURNING * INTO v_row;
  RETURN QUERY SELECT CASE WHEN v_previous_status = 'generating' THEN 'owner_takeover' ELSE 'owner' END,
    v_row.id, v_row.status, v_row.lease_token, v_row.lease_epoch,
    v_row.lease_expires_at, NULL::TIMESTAMPTZ;
END;
$$;

CREATE OR REPLACE FUNCTION claim_recommendation_batch(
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
  p_max_provider_attempts_global_per_24h INTEGER DEFAULT 100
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
  IF p_generation_key IS NULL
     OR length(btrim(p_generation_key)) NOT BETWEEN 1 AND 256 THEN
    RAISE EXCEPTION 'generation_key is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_profile_revision_hash IS NULL
     OR length(btrim(p_profile_revision_hash)) NOT BETWEEN 1 AND 256 THEN
    RAISE EXCEPTION 'profile_revision_hash is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_profile_updated_at IS NULL THEN
    RAISE EXCEPTION 'profile_updated_at is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_generation_timezone IS NULL
     OR length(btrim(p_generation_timezone)) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'generation_timezone is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_input_hash IS NULL
     OR length(btrim(p_input_hash)) NOT BETWEEN 1 AND 256 THEN
    RAISE EXCEPTION 'input_hash is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_effective_date IS NULL OR p_valid_until IS NULL THEN
    RAISE EXCEPTION 'effective_date and valid_until are required'
      USING ERRCODE = '22023';
  END IF;

  IF p_lease_ttl_seconds IS NULL
     OR p_lease_ttl_seconds < 130
     OR p_lease_ttl_seconds > 300 THEN
    RAISE EXCEPTION 'lease_ttl_seconds must be between 130 and 300'
      USING ERRCODE = '22023';
  END IF;

  IF p_max_active_generations IS NULL
     OR p_max_active_generations < 1
     OR p_max_active_generations > 10000 THEN
    RAISE EXCEPTION 'max_active_generations must be between 1 and 10000'
      USING ERRCODE = '22023';
  END IF;

  IF p_max_new_batches_per_24h IS NULL
     OR p_max_new_batches_per_24h < 1
     OR p_max_new_batches_per_24h > 50 THEN
    RAISE EXCEPTION 'max_new_batches_per_24h must be between 1 and 50'
      USING ERRCODE = '22023';
  END IF;

  IF p_max_attempts_per_batch IS NULL
     OR p_max_attempts_per_batch < 1
     OR p_max_attempts_per_batch > 10 THEN
    RAISE EXCEPTION 'max_attempts_per_batch must be between 1 and 10'
      USING ERRCODE = '22023';
  END IF;

  IF p_max_provider_attempts_global_per_24h IS NULL
     OR p_max_provider_attempts_global_per_24h < 1
     OR p_max_provider_attempts_global_per_24h > 1000000 THEN
    RAISE EXCEPTION 'max_provider_attempts_global_per_24h must be between 1 and 1000000'
      USING ERRCODE = '22023';
  END IF;

  SELECT profile.updated_at
  INTO v_profile_updated_at
  FROM bazi_profiles AS profile
  WHERE profile.id = p_profile_id
    AND profile.owner_user_id = p_user_id
    AND profile.deleted_at IS NULL
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile is not owned by user'
      USING ERRCODE = '42501';
  END IF;

  IF v_profile_updated_at IS NULL
     OR v_profile_updated_at <> p_profile_updated_at THEN
    RAISE EXCEPTION 'Profile revision changed before recommendation claim'
      USING ERRCODE = '40001';
  END IF;

  IF p_after_batch_id IS NOT NULL THEN
    -- A successor must remain in the same still-live local recommendation day.
    -- Without this check, an old READY batch could be used after its expiry to
    -- create a second chain alongside today's root batch.
    PERFORM 1
    FROM recommendation_batches AS prior
    WHERE prior.id = p_after_batch_id
      AND prior.user_id = p_user_id
      AND prior.profile_id = p_profile_id
      AND prior.status = 'ready'
      AND prior.effective_date = p_effective_date
      AND prior.profile_revision_hash = p_profile_revision_hash
      AND prior.generation_timezone = p_generation_timezone
      AND prior.valid_until > clock_timestamp()
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Previous recommendation batch is not an owned READY batch'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Short transaction-wide serialization protects capacity and the successor
  -- slot across concurrent serverless workers. It does not cover the AI call.
  PERFORM pg_advisory_xact_lock(72451020260803::BIGINT);
  v_now := clock_timestamp();

  IF p_valid_until <= v_now THEN
    RAISE EXCEPTION 'valid_until must be in the future when claiming a recommendation batch'
      USING ERRCODE = '22023';
  END IF;

  SELECT batch.*
  INTO v_key_batch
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
    -- Deliberately look up by successor slot rather than input_hash. If a user
    -- opens a card after prefetch starts, the newer behavior snapshot must join
    -- this existing slot instead of producing another "next" batch.
    SELECT batch.*
    INTO v_batch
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
    RETURN QUERY SELECT
      'ready'::TEXT,
      v_batch.id,
      v_batch.status,
      NULL::UUID,
      v_batch.lease_epoch,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_batch.id IS NOT NULL
     AND v_batch.status = 'generating'
     AND v_batch.lease_expires_at > v_now THEN
    RETURN QUERY SELECT
      'join'::TEXT,
      v_batch.id,
      v_batch.status,
      NULL::UUID,
      v_batch.lease_epoch,
      v_batch.lease_expires_at,
      NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_batch.id IS NOT NULL
     AND v_batch.status = 'retry_wait'
     AND v_batch.next_attempt_at > v_now THEN
    RETURN QUERY SELECT
      'wait'::TEXT,
      v_batch.id,
      v_batch.status,
      NULL::UUID,
      v_batch.lease_epoch,
      NULL::TIMESTAMPTZ,
      v_batch.next_attempt_at;
    RETURN;
  END IF;

  -- A failed profile-fence must not let a caller repeatedly re-run the exact
  -- same slot forever. Facts revisions create a new slot (and use the 24-hour
  -- new-batch budget); harmless metadata edits stay in this slot and get only
  -- this bounded number of provider attempts.
  IF v_batch.id IS NOT NULL AND v_batch.attempt_count >= p_max_attempts_per_batch
     AND v_batch.attempt_window_started_at + interval '24 hours' > v_now THEN
    UPDATE recommendation_batches SET status = 'retry_wait', lease_token = NULL, lease_expires_at = NULL,
      next_attempt_at = v_batch.attempt_window_started_at + interval '24 hours' WHERE id = v_batch.id;
    RETURN QUERY SELECT 'wait'::TEXT, v_batch.id, 'retry_wait'::TEXT, NULL::UUID,
      v_batch.lease_epoch, NULL::TIMESTAMPTZ, v_batch.attempt_window_started_at + interval '24 hours';
    RETURN;
  END IF;

  -- The global advisory lock above makes this one project-wide spending gate
  -- atomic. The append-only ledger is deliberately detached from user/profile
  -- FKs, so account deletion cannot erase already reserved provider cost.
  SELECT COUNT(*)
  INTO v_global_provider_attempt_count
  FROM recommendation_provider_attempts AS attempt
  WHERE attempt.attempted_at > v_now - INTERVAL '24 hours';

  IF v_global_provider_attempt_count >= p_max_provider_attempts_global_per_24h THEN
    RETURN QUERY SELECT
      'global_limit'::TEXT,
      CASE WHEN v_batch.id IS NULL THEN NULL::UUID ELSE v_batch.id END,
      CASE WHEN v_batch.id IS NULL THEN NULL::TEXT ELSE v_batch.status END,
      NULL::UUID,
      CASE WHEN v_batch.id IS NULL THEN 0::BIGINT ELSE v_batch.lease_epoch END,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  -- This is a product-cost guard, not a semantic recommendation rule. It
  -- counts only genuinely new batch rows across all profiles and timezones;
  -- joining or retrying an existing slot remains available.
  IF v_batch.id IS NULL THEN
    SELECT COUNT(*)
    INTO v_user_new_batch_count
    FROM recommendation_batches AS batch
    WHERE batch.user_id = p_user_id
      AND batch.created_at > v_now - INTERVAL '24 hours';

    IF v_user_new_batch_count >= p_max_new_batches_per_24h THEN
      RETURN QUERY SELECT
        'daily_limit'::TEXT,
        NULL::UUID,
        NULL::TEXT,
        NULL::UUID,
        0::BIGINT,
        NULL::TIMESTAMPTZ,
        NULL::TIMESTAMPTZ;
      RETURN;
    END IF;
  END IF;

  SELECT COUNT(*)
  INTO v_user_active_count
  FROM recommendation_batches AS batch
  WHERE batch.user_id = p_user_id
    AND batch.status = 'generating'
    AND batch.lease_expires_at > v_now
    AND (v_batch.id IS NULL OR batch.id <> v_batch.id);

  IF v_user_active_count > 0 THEN
    RETURN QUERY SELECT
      'busy'::TEXT,
      CASE WHEN v_batch.id IS NULL THEN NULL::UUID ELSE v_batch.id END,
      CASE WHEN v_batch.id IS NULL THEN NULL::TEXT ELSE v_batch.status END,
      NULL::UUID,
      CASE WHEN v_batch.id IS NULL THEN 0::BIGINT ELSE v_batch.lease_epoch END,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  SELECT COUNT(*)
  INTO v_active_count
  FROM recommendation_batches AS batch
  WHERE batch.status = 'generating'
    AND batch.lease_expires_at > v_now
    AND (v_batch.id IS NULL OR batch.id <> v_batch.id);

  IF v_active_count >= p_max_active_generations THEN
    RETURN QUERY SELECT
      'busy'::TEXT,
      CASE WHEN v_batch.id IS NULL THEN NULL::UUID ELSE v_batch.id END,
      CASE WHEN v_batch.id IS NULL THEN NULL::TEXT ELSE v_batch.status END,
      NULL::UUID,
      CASE WHEN v_batch.id IS NULL THEN 0::BIGINT ELSE v_batch.lease_epoch END,
      NULL::TIMESTAMPTZ,
      NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_new_token := gen_random_uuid();

  IF v_batch.id IS NULL THEN
    INSERT INTO recommendation_batches (
      generation_key,
      user_id,
      profile_id,
      after_batch_id,
      effective_date,
      profile_revision_hash,
      profile_updated_at,
      generation_timezone,
      input_hash,
      valid_until,
      status,
      lease_token,
      lease_epoch,
      lease_expires_at,
      attempt_count
    )
    VALUES (
      p_generation_key,
      p_user_id,
      p_profile_id,
      p_after_batch_id,
      p_effective_date,
      p_profile_revision_hash,
      p_profile_updated_at,
      p_generation_timezone,
      p_input_hash,
      p_valid_until,
      'generating',
      v_new_token,
      1,
      v_now + make_interval(secs => p_lease_ttl_seconds),
      1
    )
    RETURNING * INTO v_batch;

    INSERT INTO recommendation_provider_attempts (attempted_at)
    VALUES (v_now);

    RETURN QUERY SELECT
      'owner'::TEXT,
      v_batch.id,
      v_batch.status,
      v_batch.lease_token,
      v_batch.lease_epoch,
      v_batch.lease_expires_at,
      NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_previous_status := v_batch.status;

  UPDATE recommendation_batches AS batch
  SET
    generation_key = p_generation_key,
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
      (
        batch.status = 'generating'
        AND batch.lease_expires_at <= v_now
      )
      OR
      (
        batch.status = 'retry_wait'
        AND batch.next_attempt_at <= v_now
      )
    )
  RETURNING batch.* INTO v_batch;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'recommendation batch claim state changed unexpectedly'
      USING ERRCODE = '40001';
  END IF;

  INSERT INTO recommendation_provider_attempts (attempted_at)
  VALUES (v_now);

  RETURN QUERY SELECT
    CASE
      WHEN v_previous_status = 'generating' THEN 'owner_takeover'::TEXT
      ELSE 'owner'::TEXT
    END,
    v_batch.id,
    v_batch.status,
    v_batch.lease_token,
    v_batch.lease_epoch,
    v_batch.lease_expires_at,
    NULL::TIMESTAMPTZ;
END;
$$;

COMMIT;
