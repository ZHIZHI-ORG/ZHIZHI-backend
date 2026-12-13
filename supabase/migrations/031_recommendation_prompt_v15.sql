-- Keep the detail source gate aligned with the current recommendation prompt.
-- No table, content, ownership, quota, or fact-validation changes.
BEGIN;
DO $migration$
DECLARE
  v_definition TEXT;
  v_old TEXT := 'recommendation_prompt_v14';
  v_new TEXT := 'recommendation_prompt_v15';
  v_count INTEGER;
BEGIN
  SELECT pg_get_functiondef(
    'public.claim_insight_card_detail(uuid,text,uuid,text,text,text,text,text,text,integer,integer)'::regprocedure
  ) INTO v_definition;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / length(v_old);
  IF v_count = 0 AND position(v_new IN v_definition) > 0 THEN
    RETURN;
  END IF;
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'Expected exactly two recommendation Prompt V14 source gates, found %', v_count;
  END IF;
  EXECUTE replace(v_definition, v_old, v_new);
END;
$migration$;
COMMIT;
