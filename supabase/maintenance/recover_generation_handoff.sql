-- Run after the NEW GENERATION API is promoted and old requests have drained.
-- Release cleanup only, not a periodic job. Preserve READY content, epochs and budgets.
DO $$
DECLARE target_table text; recovered_count integer;
BEGIN
  FOREACH target_table IN ARRAY ARRAY['medium_insight_batches','insight_card_details','insight_card_follow_ups'] LOOP
    EXECUTE format(
      'UPDATE public.%I SET status=''retry_wait'', next_attempt_at=clock_timestamp()+interval ''15 minutes'',
       lease_token=NULL, lease_expires_at=NULL
       WHERE status=''failed'' AND updated_at>=attempt_window_started_at AND last_error_code=ANY($1)',
      target_table
    ) USING ARRAY['ATTEMPT_LIMIT','CANDIDATE','DUPLICATE_DOMAIN','DUPLICATE_FACT_REF','FINISH_REASON','GENERATION_INTERNAL','INTERNAL','INVALID_CARD','INVALID_CARDINALITY','INVALID_CONTENT_TYPE','INVALID_DOMAIN','INVALID_FACT_REFS','INVALID_FOLLOW_UPS','INVALID_JSON','INVALID_PARAGRAPHS','INVALID_PREVIEW','INVALID_SCHEMA','INVALID_TEXT','INVALID_TITLE','MISSING_DOMAIN','NETWORK','PROVIDER_RATE_LIMIT','PROVIDER_UNAVAILABLE','RESPONSE_TOO_LARGE','SOURCE_FACT_NOT_USED','TIMEOUT','TIME_FACT_NOT_USED','UNKNOWN_FACT_REF']::text[];
    GET DIAGNOSTICS recovered_count = ROW_COUNT;
    RAISE NOTICE '%: recovered % handoff failures', target_table, recovered_count;
  END LOOP;
END;
$$;
