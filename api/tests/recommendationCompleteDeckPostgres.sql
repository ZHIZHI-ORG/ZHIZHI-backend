-- Runs against the isolated database and source fixtures prepared by the detail smoke.
DO $$
DECLARE
  source recommendation_batches%ROWTYPE;
  batch_id UUID := '32000000-0000-0000-0000-000000000030';
  lease UUID := '42000000-0000-0000-0000-000000000030';
  cards JSONB;
  short_cards JSONB;
  claim RECORD;
  item_number INTEGER;
BEGIN
  SELECT * INTO STRICT source FROM recommendation_batches
  WHERE id = '32000000-0000-0000-0000-000000000001';
  INSERT INTO recommendation_batches(
    id, generation_key, user_id, profile_id, effective_date,
    profile_revision_hash, profile_updated_at, generation_timezone,
    input_hash, valid_until, status, lease_token, lease_expires_at
  ) VALUES (
    batch_id, 'complete-deck-finalize', source.user_id, source.profile_id, source.effective_date,
    repeat('d',64), source.profile_updated_at, source.generation_timezone,
    source.input_hash, source.valid_until, 'generating', lease, clock_timestamp() + interval '150 seconds'
  );
  SELECT jsonb_build_object('deck_cards', jsonb_agg(
    value || jsonb_build_object('position', ordinality-1, 'surface', 'deck') ORDER BY ordinality
  ), 'center_cards', '[]'::JSONB) INTO cards
  FROM jsonb_array_elements(source.candidate_pool_json->'candidates') WITH ORDINALITY;
  SELECT jsonb_build_object('deck_cards', jsonb_agg(value ORDER BY ordinality), 'center_cards', '[]'::JSONB)
  INTO short_cards FROM jsonb_array_elements(cards->'deck_cards') WITH ORDINALITY WHERE ordinality <= 10;

  BEGIN
    PERFORM finalize_recommendation_batch_v4(batch_id, source.user_id, lease, 1,
      source.input_snapshot_json, short_cards, source.candidate_pool_json, '{}', '{"outcome":"success"}',
      source.prompt_version, 'recommendation_output_v4', source.taxonomy_version, source.model_id);
    RAISE EXCEPTION 'retired ten-card delivery was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF NOT finalize_recommendation_batch_v4(batch_id, source.user_id, lease, 1,
      source.input_snapshot_json, cards, source.candidate_pool_json, '{}', '{"outcome":"success"}',
      source.prompt_version, 'recommendation_output_v4', source.taxonomy_version, source.model_id) THEN
    RAISE EXCEPTION 'complete thirty-card finalization failed';
  END IF;
  IF (SELECT jsonb_array_length(cards_json->'deck_cards') FROM recommendation_batches WHERE id=batch_id) <> 30 THEN
    RAISE EXCEPTION 'persistence truncated the deck';
  END IF;
  FOREACH item_number IN ARRAY ARRAY[11,30] LOOP
    SELECT * INTO claim FROM claim_insight_card_detail(
      source.user_id, 'large', batch_id, 'large-card-' || item_number::TEXT,
      md5('complete-deck-' || item_number::TEXT) || md5('complete-deck-' || item_number::TEXT),
      'insight_card_content_v2', 'insight_large_detail_prompt_v6',
      'insight_card_detail_output_v2', source.model_id, 150, 3
    );
    IF claim.claim_outcome <> 'owner' THEN
      RAISE EXCEPTION 'card % cannot open its detail: %', item_number, claim.claim_outcome;
    END IF;
    IF (SELECT source_item_snapshot_json->>'candidate_id' FROM insight_card_details WHERE id=claim.generation_id)
       IS DISTINCT FROM 'large-card-' || item_number::TEXT THEN
      RAISE EXCEPTION 'detail source identity was changed';
    END IF;
    DELETE FROM insight_card_details WHERE id=claim.generation_id;
  END LOOP;
  IF to_regprocedure('create_recommendation_pool_continuation_v3(uuid,uuid,uuid,jsonb,jsonb)') IS NOT NULL
     OR to_regprocedure('create_recommendation_pool_continuation(uuid,uuid,jsonb,jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'retired continuation functions remain callable';
  END IF;
END;
$$;
