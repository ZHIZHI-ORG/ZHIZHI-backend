-- A generated recommendation batch is one complete 30-card deck.
BEGIN;
ALTER TABLE recommendation_batches
  DROP CONSTRAINT recommendation_batch_cards_shape_v3,
  DROP CONSTRAINT recommendation_batch_candidate_pool_shape_v3,
  DROP CONSTRAINT recommendation_batch_pool_consistency_v3;
ALTER TABLE recommendation_batches
  ADD CONSTRAINT recommendation_batch_cards_shape_v4 CHECK (
    cards_json IS NULL OR (
      output_schema_version = 'recommendation_output_v4'
      AND jsonb_typeof(cards_json->'deck_cards') = 'array'
      AND jsonb_array_length(cards_json->'deck_cards') = 30
      AND jsonb_typeof(cards_json->'center_cards') = 'array'
      AND jsonb_array_length(cards_json->'center_cards') = 0
    ) IS TRUE
  ) NOT VALID,
  ADD CONSTRAINT recommendation_batch_pool_shape_v4 CHECK (
    candidate_pool_json IS NULL OR (
      output_schema_version = 'recommendation_output_v4'
      AND candidate_pool_json->>'pool_version' = 'recommendation_pool_v2'
      AND jsonb_typeof(candidate_pool_json->'candidates') = 'array'
      AND jsonb_array_length(candidate_pool_json->'candidates') = 30
    ) IS TRUE
  ) NOT VALID,
  ADD CONSTRAINT recommendation_batch_complete_deck_v4 CHECK (
    status <> 'ready' OR (
      generation_kind = 'ai' AND after_batch_id IS NULL AND pool_source_batch_id IS NULL
      AND cards_json IS NOT NULL AND candidate_pool_json IS NOT NULL
      AND selection_context_json IS NOT NULL AND generation_metrics_json IS NOT NULL
    )
  ) NOT VALID;
-- NOT VALID preserves immutable historical rows; every new/changed row is checked.

CREATE OR REPLACE FUNCTION finalize_recommendation_batch_v4(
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
  v_pool_count INTEGER;
  v_pool_unique_count INTEGER;
  v_display_count INTEGER;
  v_display_unique_count INTEGER;
BEGIN
  IF p_output_schema_version IS DISTINCT FROM 'recommendation_output_v4' THEN
    RAISE EXCEPTION 'deck-only finalize requires recommendation_output_v4'
      USING ERRCODE = '22023';
  END IF;

  IF p_generation_metrics_json IS NULL
     OR jsonb_typeof(p_generation_metrics_json) IS DISTINCT FROM 'object'
     OR p_generation_metrics_json ->> 'outcome' IS DISTINCT FROM 'success' THEN
    RAISE EXCEPTION 'generation metrics must describe one successful AI call'
      USING ERRCODE = '22023';
  END IF;

  IF p_selection_context_json IS NULL
     OR jsonb_typeof(p_selection_context_json) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'selection context must be an object'
      USING ERRCODE = '22023';
  END IF;

  IF p_candidate_pool_json IS NULL
     OR jsonb_typeof(p_candidate_pool_json) IS DISTINCT FROM 'object'
     OR p_candidate_pool_json ->> 'pool_version' IS DISTINCT FROM 'recommendation_pool_v2'
     OR jsonb_typeof(p_candidate_pool_json -> 'candidates') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_candidate_pool_json -> 'candidates') <> 30 THEN
    RAISE EXCEPTION 'candidate pool must contain exactly 30 candidates'
      USING ERRCODE = '22023';
  END IF;

  IF p_cards_json IS NULL
     OR jsonb_typeof(p_cards_json) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_cards_json -> 'deck_cards') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_cards_json -> 'deck_cards') <> 30
     OR jsonb_typeof(p_cards_json -> 'center_cards') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_cards_json -> 'center_cards') <> 0 THEN
    RAISE EXCEPTION 'complete display must contain 30 deck cards and no center cards'
      USING ERRCODE = '22023';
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
  INTO
    v_pool_count,
    v_pool_unique_count,
    v_display_count,
    v_display_unique_count;

  IF v_pool_count <> 30
     OR v_pool_unique_count <> 30
     OR v_display_count <> 30
     OR v_display_unique_count <> 30 THEN
    RAISE EXCEPTION 'candidate pool and complete display ids must be unique'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_candidate_pool_json -> 'candidates')
      WITH ORDINALITY AS entry(value, ordinality)
    WHERE jsonb_typeof(entry.value -> 'candidate_id') IS DISTINCT FROM 'string'
       OR entry.value ->> 'candidate_id' IS NULL
       OR length(btrim(entry.value ->> 'candidate_id')) NOT BETWEEN 1 AND 128
       OR entry.value ->> 'candidate_id' IS DISTINCT FROM btrim(entry.value ->> 'candidate_id')
       OR jsonb_typeof(entry.value -> 'pool_position') IS DISTINCT FROM 'number'
       OR entry.value ->> 'pool_position' IS DISTINCT FROM (entry.ordinality - 1)::TEXT
       OR CASE
         WHEN jsonb_typeof(entry.value -> 'referenced_window_keys') IS DISTINCT FROM 'array'
           THEN TRUE
         WHEN jsonb_array_length(entry.value -> 'referenced_window_keys') > 6
           THEN TRUE
         WHEN EXISTS (
           SELECT 1
           FROM jsonb_array_elements(entry.value -> 'referenced_window_keys') AS key(value)
           WHERE jsonb_typeof(key.value) IS DISTINCT FROM 'string'
              OR length(btrim(key.value #>> '{}')) NOT BETWEEN 1 AND 256
              OR key.value #>> '{}' IS DISTINCT FROM btrim(key.value #>> '{}')
         ) THEN TRUE
         WHEN (
           SELECT COUNT(*) <> COUNT(DISTINCT key.value #>> '{}')
           FROM jsonb_array_elements(entry.value -> 'referenced_window_keys') AS key(value)
         ) THEN TRUE
         WHEN jsonb_array_length(entry.value -> 'referenced_window_keys') = 0
           THEN jsonb_typeof(entry.value -> 'primary_time_window_key') IS DISTINCT FROM 'null'
         WHEN jsonb_typeof(entry.value -> 'primary_time_window_key') IS DISTINCT FROM 'string'
           THEN TRUE
         ELSE
           length(btrim(entry.value ->> 'primary_time_window_key')) NOT BETWEEN 1 AND 256
           OR entry.value ->> 'primary_time_window_key'
             IS DISTINCT FROM btrim(entry.value ->> 'primary_time_window_key')
           OR NOT (entry.value -> 'referenced_window_keys')
             ? (entry.value ->> 'primary_time_window_key')
       END
  ) THEN
    RAISE EXCEPTION 'candidate ids, positions, or time-window identities are invalid'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    WITH pool_cards AS (
      SELECT card ->> 'candidate_id' AS candidate_id, card
      FROM jsonb_array_elements(p_candidate_pool_json -> 'candidates') AS card
    ),
    displayed AS (
      SELECT
        (entry.ordinality - 1)::INTEGER AS position,
        entry.value ->> 'candidate_id' AS candidate_id,
        entry.value AS card
      FROM jsonb_array_elements(p_cards_json -> 'deck_cards')
        WITH ORDINALITY AS entry(value, ordinality)
    )
    SELECT 1
    FROM displayed
    LEFT JOIN pool_cards USING (candidate_id)
    WHERE pool_cards.candidate_id IS NULL
       OR (displayed.card - 'surface' - 'position') IS DISTINCT FROM pool_cards.card
       OR jsonb_typeof(displayed.card -> 'surface') IS DISTINCT FROM 'string'
       OR displayed.card ->> 'surface' IS DISTINCT FROM 'deck'
       OR jsonb_typeof(displayed.card -> 'position') IS DISTINCT FROM 'number'
       OR displayed.card ->> 'position' IS DISTINCT FROM displayed.position::TEXT
  ) THEN
    RAISE EXCEPTION 'complete display cards must be exact deck projections of the candidate pool'
      USING ERRCODE = '22023';
  END IF;

  UPDATE recommendation_batches AS batch
  SET
    status = 'ready',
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
  FROM bazi_profiles AS profile
  WHERE batch.id = p_batch_id
    AND batch.user_id = p_user_id
    AND batch.generation_kind = 'ai'
    AND batch.status = 'generating'
    AND batch.lease_token = p_lease_token
    AND batch.lease_epoch = p_lease_epoch
    AND batch.valid_until > clock_timestamp()
    AND profile.id = batch.profile_id
    AND profile.owner_user_id = batch.user_id
    AND profile.deleted_at IS NULL
    AND profile.updated_at = batch.profile_updated_at
  RETURNING batch.id INTO v_updated_id;

  RETURN v_updated_id IS NOT NULL;
END;
$$;


CREATE OR REPLACE FUNCTION claim_insight_card_detail(
  p_user_id UUID, p_source_type TEXT, p_source_batch_id UUID, p_source_item_id TEXT,
  p_generation_key TEXT, p_contract_version TEXT, p_prompt_version TEXT,
  p_output_schema_version TEXT, p_model_identity TEXT,
  p_lease_ttl_seconds INTEGER DEFAULT 150, p_max_attempts INTEGER DEFAULT 3, p_allow_sandbox BOOLEAN DEFAULT false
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
  v_root recommendation_batches%ROWTYPE;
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
     OR (p_source_type = 'medium' AND p_prompt_version <> 'insight_medium_detail_prompt_v6')
     OR (p_source_type = 'large' AND p_prompt_version <> 'insight_large_detail_prompt_v6')
     OR length(p_generation_key) <> 64
     OR length(btrim(p_model_identity)) = 0
     OR p_lease_ttl_seconds NOT BETWEEN 130 AND 300
     OR p_max_attempts NOT BETWEEN 1 AND 3 THEN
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
        AND prompt_version = 'medium_insight_prompt_v13'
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
        AND prompt_version = 'recommendation_prompt_v15'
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
      v_root := v_large;

      IF v_root.input_snapshot_json IS NULL
         OR v_root.input_snapshot_json->>'contract_version' <> 'recommendation_ai_v9'
         OR v_root.input_snapshot_json->>'taxonomy_version' <> 'recommendation_taxonomy_v4'
         OR v_root.user_id <> p_user_id
         OR v_root.profile_id <> v_large.profile_id
         OR v_root.prompt_version <> v_large.prompt_version
         OR v_root.profile_revision_hash <> v_large.profile_revision_hash
         OR v_root.profile_updated_at <> v_large.profile_updated_at
         OR v_root.generation_timezone <> v_large.generation_timezone
         OR v_root.effective_date <> v_large.effective_date THEN
        RAISE EXCEPTION 'large source grounding snapshot not found' USING ERRCODE = '42501';
      END IF;

      v_profile_id := v_large.profile_id;
      v_context := COALESCE(v_root.input_snapshot_json->'reality_context', '{}'::JSONB);
      v_card_refs := v_item#>'{event_hypothesis,fact_refs}';
      v_structure_facts := v_root.input_snapshot_json->'structure_facts';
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
        SELECT fact FROM jsonb_array_elements(v_root.input_snapshot_json->'structure_facts') fact
        WHERE fact->>'ref' = requested.ref
      ) AS resolved ON TRUE;
      IF jsonb_array_length(v_structure_facts) <> 4 THEN
        RAISE EXCEPTION 'large structure references do not resolve uniquely'
          USING ERRCODE = '22023';
      END IF;

      SELECT COALESCE(jsonb_agg(fact), '[]'::JSONB)
      INTO v_storage_facts
      FROM jsonb_array_elements(v_root.input_snapshot_json->'structure_facts') fact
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
        'contract_version', v_root.input_snapshot_json->'contract_version',
        'effective_date', v_root.input_snapshot_json->'effective_date',
        'structure_facts', v_structure_facts || v_storage_facts,
        'fortune_facts', jsonb_build_object(
          'contract_version', v_root.input_snapshot_json#>'{fortune_facts,contract_version}',
          'effective_date', v_root.input_snapshot_json#>'{fortune_facts,effective_date}',
          'natal', jsonb_build_object(
            'day_master', v_root.input_snapshot_json#>'{fortune_facts,natal,day_master}',
            'pillars', COALESCE((SELECT jsonb_agg(pillar)
              FROM jsonb_array_elements(COALESCE(v_root.input_snapshot_json#>'{fortune_facts,natal,pillars}', '[]'::JSONB)) pillar
              WHERE v_card_refs ? ('natal:pillar:' || (pillar->>'position'))), '[]'::JSONB)
          ),
          'mingli_interactions', jsonb_build_object(
            'rule_version', v_root.input_snapshot_json#>'{fortune_facts,mingli_interactions,rule_version}',
            'natal', COALESCE((SELECT jsonb_agg(interaction)
              FROM jsonb_array_elements(COALESCE(v_root.input_snapshot_json#>'{fortune_facts,mingli_interactions,natal}', '[]'::JSONB)) interaction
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
          FROM jsonb_array_elements(COALESCE(v_root.input_snapshot_json->'time_windows', '[]'::JSONB)) window_row
          WHERE window_row->>'window_key' IN (
            SELECT jsonb_array_elements_text(COALESCE(v_item->'referenced_window_keys', '[]'::JSONB))
          )), '[]'::JSONB),
        'available_fact_refs', COALESCE((SELECT jsonb_agg(ref_row)
          FROM jsonb_array_elements(COALESCE(v_root.input_snapshot_json->'available_fact_refs', '[]'::JSONB)) ref_row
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
  IF v_row.attempt_count >= p_max_attempts THEN
    UPDATE insight_card_details SET status = 'failed', lease_token = NULL,
      lease_expires_at = NULL, next_attempt_at = NULL, last_error_code = 'ATTEMPT_LIMIT',
      last_error_stage = 'claim', updated_at = v_now WHERE id = v_row.id RETURNING * INTO v_row;
    RETURN QUERY SELECT 'failed'::TEXT, v_row.id, v_row.status, NULL::UUID,
      v_row.lease_epoch, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ; RETURN;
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
    attempt_count = attempt_count + 1, quota_day = v_quota_day, next_attempt_at = NULL,
    last_error_code = NULL, last_error_stage = NULL, updated_at = v_now
  WHERE id = v_row.id RETURNING * INTO v_row;
  RETURN QUERY SELECT CASE WHEN v_previous_status = 'generating'
      THEN 'owner_takeover' ELSE 'owner' END,
    v_row.id, v_row.status, v_row.lease_token, v_row.lease_epoch,
    v_row.lease_expires_at, NULL::TIMESTAMPTZ;
END;
$$;

REVOKE ALL ON FUNCTION finalize_recommendation_batch_v4(UUID,UUID,UUID,BIGINT,JSONB,JSONB,JSONB,JSONB,JSONB,TEXT,TEXT,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION finalize_recommendation_batch_v4(UUID,UUID,UUID,BIGINT,JSONB,JSONB,JSONB,JSONB,JSONB,TEXT,TEXT,TEXT,TEXT) TO service_role;
DROP FUNCTION finalize_recommendation_batch_v3(UUID,UUID,UUID,BIGINT,JSONB,JSONB,JSONB,JSONB,JSONB,TEXT,TEXT,TEXT,TEXT);
DROP FUNCTION IF EXISTS create_recommendation_pool_continuation_v3(UUID,UUID,UUID,JSONB,JSONB);
DROP FUNCTION IF EXISTS create_recommendation_pool_continuation(UUID,UUID,JSONB,JSONB);
COMMENT ON COLUMN recommendation_batches.candidate_pool_json IS 'The complete 30-card AI output; every card is delivered in the same batch';
COMMIT;
