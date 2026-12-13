-- Base membership uses existing READY details as permanent per-source receipts.
BEGIN;
-- History contains the private full daily artifact; only the projecting API may expose it.
REVOKE ALL PRIVILEGES ON TABLE public.history_records FROM PUBLIC, anon, authenticated;
DO $history_columns$
DECLARE columns_sql text;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO columns_sql
  FROM pg_attribute WHERE attrelid = 'public.history_records'::regclass AND attnum > 0 AND NOT attisdropped;
  EXECUTE format('REVOKE ALL PRIVILEGES (%s) ON TABLE public.history_records FROM PUBLIC, anon, authenticated', columns_sql);
END;
$history_columns$;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.history_records TO service_role;
LOCK TABLE insight_card_details IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE insight_card_details DROP CONSTRAINT insight_detail_quota_shape;
ALTER TABLE insight_card_details DISABLE TRIGGER protect_ready_insight_detail_trigger;
UPDATE insight_card_details SET quota_day = ((created_at AT TIME ZONE 'Asia/Shanghai') - interval '10 hours 30 minutes')::date;
ALTER TABLE insight_card_details ENABLE TRIGGER protect_ready_insight_detail_trigger;
ALTER TABLE insight_card_details ADD CONSTRAINT insight_detail_quota_shape CHECK (quota_day IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_insight_detail_type_day ON insight_card_details(user_id, source_type, quota_day);

CREATE OR REPLACE FUNCTION insight_product_day(p_now timestamptz DEFAULT clock_timestamp())
RETURNS date LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT ((p_now AT TIME ZONE 'Asia/Shanghai') - interval '10 hours 30 minutes')::date;
$$;

CREATE OR REPLACE FUNCTION content_member_until(p_user_id uuid, p_allow_sandbox boolean DEFAULT false, p_now timestamptz DEFAULT clock_timestamp())
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN m.status IN ('grace_period', 'billing_retry') AND m.grace_period_expires_at > p_now
      THEN greatest(m.grace_period_expires_at, m.expires_at)
    WHEN m.status IN ('active', 'grace_period', 'billing_retry') AND m.expires_at > p_now THEN m.expires_at
    ELSE NULL END
  FROM commerce_memberships m JOIN commerce_transactions t ON t.transaction_id = m.transaction_id AND t.user_id = m.user_id
  WHERE m.user_id = p_user_id AND m.revoked_at IS NULL AND m.status <> 'revoked'
    AND m.product_id IN ('com.zhizhi.membership.monthly', 'com.zhizhi.membership.yearly')
    AND m.expires_at IS NOT NULL
    AND (m.environment = 'Production' OR (p_allow_sandbox AND m.environment IN ('Sandbox', 'Xcode', 'LocalTesting')))
    AND (t.verification_source LIKE 'apple_server_library:%' OR t.verification_source LIKE 'apple_server_notification:%'
      OR (p_allow_sandbox AND m.environment IN ('Xcode', 'LocalTesting') AND t.verification_source = 'decoded_jws_unverified'));
$$;

CREATE OR REPLACE FUNCTION get_content_access(p_user_id uuid, p_allow_sandbox boolean DEFAULT false, p_now timestamptz DEFAULT clock_timestamp())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_now timestamptz := p_now;
  v_day date := insight_product_day(v_now);
  v_until timestamptz := content_member_until(p_user_id, p_allow_sandbox, v_now);
  v_kind text; v_limit integer; v_used integer; v_reserved integer;
  v_result jsonb;
BEGIN
  IF p_user_id IS NULL THEN RAISE EXCEPTION 'user required' USING ERRCODE = '22023'; END IF;
  v_result := jsonb_build_object('user_id', p_user_id, 'policy_version', 'base_membership_v1',
    'plan', CASE WHEN v_until > v_now THEN 'member' ELSE 'free' END,
    'checked_at', v_now, 'member_until', v_until,
    'home_reading_count', CASE WHEN v_until > v_now THEN 5 ELSE 3 END,
    'home_follow_ups_enabled', COALESCE(v_until > v_now, false),
    'product_day', v_day, 'reset_at', (v_day + 1 + time '10:30') AT TIME ZONE 'Asia/Shanghai');
  FOREACH v_kind IN ARRAY ARRAY['large', 'medium'] LOOP
    v_limit := CASE WHEN v_kind = 'large' THEN CASE WHEN v_until > v_now THEN 5 ELSE 1 END
      ELSE CASE WHEN v_until > v_now THEN 10 ELSE 2 END END;
    -- Canonicalize across ALL dates before filtering the charged product day.
    WITH canonical AS (
      SELECT DISTINCT ON (source_type, source_batch_id, source_item_id) source_type, source_batch_id, source_item_id, quota_day
      FROM insight_card_details WHERE user_id = p_user_id AND source_type = v_kind
        AND status = 'ready' AND ready_at IS NOT NULL AND detail_json IS NOT NULL
      ORDER BY source_type, source_batch_id, source_item_id, ready_at, id
    ), reserved AS (
      SELECT DISTINCT pending.source_batch_id, pending.source_item_id
      FROM insight_card_details pending
      WHERE pending.user_id = p_user_id AND pending.source_type = v_kind AND pending.quota_day = v_day
        AND pending.status = 'generating' AND pending.lease_expires_at > v_now
        AND NOT EXISTS (SELECT 1 FROM canonical done
          WHERE done.source_type = pending.source_type AND done.source_batch_id = pending.source_batch_id
            AND done.source_item_id = pending.source_item_id)
    ) SELECT (SELECT count(*) FROM canonical WHERE quota_day = v_day), (SELECT count(*) FROM reserved)
      INTO v_used, v_reserved;
    v_result := v_result || jsonb_build_object(v_kind, jsonb_build_object(
      'limit', v_limit, 'used', v_used, 'reserved', v_reserved, 'remaining', greatest(0, v_limit - v_used - v_reserved)));
  END LOOP;
  RETURN v_result;
END;
$$;

DROP FUNCTION claim_insight_card_detail(uuid,text,uuid,text,text,text,text,text,text,integer,integer);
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
        AND output_schema_version = 'recommendation_output_v3'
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

      IF v_large.generation_kind = 'ai' THEN
        v_root := v_large;
      ELSIF v_large.generation_kind = 'pool' THEN
        SELECT * INTO v_root FROM recommendation_batches
        WHERE id = v_large.pool_source_batch_id AND user_id = p_user_id
          AND profile_id = v_large.profile_id AND status = 'ready'
          AND generation_kind = 'ai'
          AND prompt_version = 'recommendation_prompt_v15'
          AND output_schema_version = 'recommendation_output_v3'
          AND taxonomy_version = 'recommendation_taxonomy_v4';
      ELSE
        RAISE EXCEPTION 'large source generation kind is unsupported' USING ERRCODE = '42501';
      END IF;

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

CREATE OR REPLACE FUNCTION finalize_insight_card_detail(
  p_detail_id UUID, p_user_id UUID, p_lease_token UUID, p_lease_epoch BIGINT,
  p_detail_content_json JSONB, p_model_id TEXT, p_generation_metrics_json JSONB
)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_row insight_card_details%ROWTYPE;
  v_ref TEXT;
  v_original_refs JSONB;
BEGIN
  IF jsonb_typeof(p_detail_content_json) <> 'object'
     OR jsonb_typeof(p_detail_content_json->'title') <> 'string'
     OR jsonb_typeof(p_detail_content_json->'preview') <> 'string'
     OR jsonb_typeof(p_detail_content_json->'body') <> 'string'
     OR jsonb_typeof(p_detail_content_json->'fact_refs') <> 'array'
     OR jsonb_array_length(p_detail_content_json->'fact_refs') NOT BETWEEN 1 AND 12
     OR jsonb_typeof(p_detail_content_json->'suggested_follow_ups') <> 'array'
     OR jsonb_array_length(p_detail_content_json->'suggested_follow_ups') <> 2
     OR jsonb_typeof(p_detail_content_json->'follow_ups') <> 'array'
     OR jsonb_array_length(p_detail_content_json->'follow_ups') <> 0 THEN
    RETURN FALSE;
  END IF;

  SELECT * INTO v_row FROM insight_card_details
  WHERE id = p_detail_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND OR v_row.contract_version <> 'insight_card_content_v2'
     OR v_row.output_schema_version <> 'insight_card_detail_output_v2'
     OR v_row.model_id IS DISTINCT FROM p_model_id THEN
    RETURN FALSE;
  END IF;

  -- claim takes its detail row before this same user lock. Keep that order.
  -- Hold admission until READY commits, even if the original lease expires meanwhile.
  PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('|',
    'insight-detail-active', p_user_id::TEXT), 0));

  IF p_detail_content_json->>'title' <> (CASE WHEN v_row.source_type = 'large'
      THEN v_row.source_item_snapshot_json->>'question'
      ELSE v_row.source_item_snapshot_json->>'title' END)
     OR p_detail_content_json->>'preview' <> v_row.source_item_snapshot_json->>'preview' THEN
    RETURN FALSE;
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_detail_content_json->'suggested_follow_ups') item
    WHERE jsonb_typeof(item) <> 'string'
      OR char_length(btrim(item #>> '{}')) NOT BETWEEN 6 AND 60
  ) OR (SELECT COUNT(*) FROM jsonb_array_elements_text(p_detail_content_json->'suggested_follow_ups'))
      <> (SELECT COUNT(DISTINCT question)
          FROM jsonb_array_elements_text(p_detail_content_json->'suggested_follow_ups')
            AS questions(question)) THEN
    RETURN FALSE;
  END IF;

  IF (SELECT COUNT(*) FROM jsonb_array_elements_text(p_detail_content_json->'fact_refs'))
      <> (SELECT COUNT(DISTINCT ref)
          FROM jsonb_array_elements_text(p_detail_content_json->'fact_refs') AS refs(ref)) THEN
    RETURN FALSE;
  END IF;
  FOR v_ref IN SELECT jsonb_array_elements_text(p_detail_content_json->'fact_refs') LOOP
    IF NOT v_row.fact_refs_json ? v_ref THEN RETURN FALSE; END IF;
  END LOOP;

  v_original_refs := CASE WHEN v_row.source_type = 'large'
    THEN v_row.source_item_snapshot_json#>'{event_hypothesis,fact_refs}'
    ELSE v_row.source_item_snapshot_json->'fact_refs' END;
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements_text(p_detail_content_json->'fact_refs') used(ref)
    WHERE v_original_refs ? used.ref
  ) THEN RETURN FALSE; END IF;
  IF v_row.source_type = 'large' AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements_text(p_detail_content_json->'fact_refs') used(ref)
    WHERE used.ref LIKE 'time:%'
  ) THEN RETURN FALSE; END IF;

  UPDATE insight_card_details SET status = 'ready', lease_token = NULL,
    lease_expires_at = NULL, next_attempt_at = NULL,
    detail_json = jsonb_build_object(
      'detail_id', id, 'source_type', source_type,
      'source_batch_id', source_batch_id, 'source_item_id', source_item_id
    ) || p_detail_content_json,
    model_id = p_model_id, generation_metrics_json = p_generation_metrics_json,
    provider_attempt_count = provider_attempt_count
      + COALESCE((p_generation_metrics_json->>'provider_calls')::INTEGER, 0),
    provider_input_bytes = provider_input_bytes
      + COALESCE((p_generation_metrics_json->>'input_bytes')::BIGINT, 0),
    provider_prompt_tokens = provider_prompt_tokens
      + COALESCE((p_generation_metrics_json->>'prompt_tokens')::BIGINT, 0),
    provider_billed_output_tokens = provider_billed_output_tokens
      + COALESCE((p_generation_metrics_json->>'billed_output_tokens')::BIGINT, 0),
    ready_at = clock_timestamp(), updated_at = clock_timestamp()
  WHERE id = p_detail_id AND user_id = p_user_id AND status = 'generating'
    AND lease_token = p_lease_token AND lease_epoch = p_lease_epoch
    AND lease_expires_at > clock_timestamp();
  RETURN FOUND;
END;
$$;


REVOKE ALL ON FUNCTION insight_product_day(timestamptz), content_member_until(uuid,boolean,timestamptz), get_content_access(uuid,boolean,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION insight_product_day(timestamptz), content_member_until(uuid,boolean,timestamptz), get_content_access(uuid,boolean,timestamptz) TO service_role;
REVOKE ALL ON FUNCTION claim_insight_card_detail(uuid,text,uuid,text,text,text,text,text,text,integer,integer,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_insight_card_detail(uuid,text,uuid,text,text,text,text,text,text,integer,integer,boolean) TO service_role;
REVOKE ALL ON FUNCTION finalize_insight_card_detail(uuid,uuid,uuid,bigint,jsonb,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION finalize_insight_card_detail(uuid,uuid,uuid,bigint,jsonb,text,jsonb) TO service_role;
-- The former moving-timezone watermark can otherwise pin a pre-cutover future day.
DO $product_day$
DECLARE definition text;
  old_filter text := 'WHERE batch.user_id = p_user_id AND batch.profile_id = p_profile_id';
BEGIN
  SELECT pg_get_functiondef('public.claim_medium_insight_batch_v2(uuid,uuid,date,timestamptz,text,jsonb,jsonb,text,timestamptz,text,text,text,text,text,text,integer,integer,integer)'::regprocedure)
    INTO definition;
  IF (length(definition)-length(replace(definition,old_filter,'')))/length(old_filter) <> 1 THEN
    RAISE EXCEPTION 'Unexpected medium batch head query';
  END IF;
  EXECUTE replace(definition,old_filter,old_filter || ' AND batch.effective_date <= p_candidate_date');
END;
$product_day$;
COMMIT;
