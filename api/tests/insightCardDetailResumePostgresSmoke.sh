#!/usr/bin/env bash

set -euo pipefail

backend_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
initdb_bin="${INITDB_BIN:-/opt/homebrew/bin/initdb}"
pg_ctl_bin="${PG_CTL_BIN:-/opt/homebrew/bin/pg_ctl}"
psql_bin="${PSQL_BIN:-/opt/homebrew/bin/psql}"
pg_smoke_port="${INSIGHT_PG_SMOKE_PORT:-55447}"
pg_smoke_root="$(mktemp -d "${TMPDIR:-/tmp}/zhizhi-insight-pg-smoke.XXXXXX")"
pg_smoke_data="$pg_smoke_root/data"
pg_smoke_socket="$pg_smoke_root/socket"

for pg_binary in "$initdb_bin" "$pg_ctl_bin" "$psql_bin"; do
  if [[ ! -x "$pg_binary" ]]; then
    echo "PostgreSQL binary is unavailable: $pg_binary" >&2
    exit 1
  fi
done

mkdir -p "$pg_smoke_socket"

cleanup_pg_smoke() {
  "$pg_ctl_bin" -D "$pg_smoke_data" -m fast stop >/dev/null 2>&1 || true
  if [[ "$(basename "$pg_smoke_root")" == zhizhi-insight-pg-smoke.* ]]; then
    rm -rf -- "$pg_smoke_root"
  fi
}
trap cleanup_pg_smoke EXIT

"$initdb_bin" -D "$pg_smoke_data" --auth=trust --no-locale --encoding=UTF8 >/dev/null
"$pg_ctl_bin" -D "$pg_smoke_data" \
  -o "-F -p $pg_smoke_port -k $pg_smoke_socket" \
  -l "$pg_smoke_root/postgres.log" start >/dev/null

pg_smoke_psql=(
  "$psql_bin" -X -h "$pg_smoke_socket" -p "$pg_smoke_port"
  -d postgres -v ON_ERROR_STOP=1
)

"${pg_smoke_psql[@]}" -q -c "
  CREATE SCHEMA auth;
  CREATE SCHEMA extensions;
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE authenticated NOLOGIN;
  CREATE ROLE service_role NOLOGIN;
  CREATE TABLE auth.users (id UUID PRIMARY KEY, email TEXT);
  CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE
    AS 'SELECT NULLIF(current_setting(''request.jwt.claim.sub'', true), '''')::UUID';
  CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
"

"${pg_smoke_psql[@]}" -q -f "$backend_dir/supabase/schema.sql" >/dev/null
for migration_file in "$backend_dir"/supabase/migrations/*.sql; do
  if [[ "$(basename "$migration_file")" == "032_base_membership_access.sql" ]]; then
    "${pg_smoke_psql[@]}" -q <<'SQL'
INSERT INTO auth.users(id,email) VALUES('09000000-0000-0000-0000-000000000001','legacy-quota@example.com');
INSERT INTO users(id,email) VALUES('09000000-0000-0000-0000-000000000001','legacy-quota@example.com');
INSERT INTO bazi_profiles(id,owner_user_id,is_owner,name,gender,birth_year,birth_month,birth_day)
VALUES('09000000-0000-0000-0000-000000000001','09000000-0000-0000-0000-000000000001',true,'legacy','unknown',1990,1,1);
INSERT INTO insight_card_details(generation_key,user_id,profile_id,source_type,source_batch_id,source_item_id,quota_day,
 source_item_snapshot_json,selected_fact_snapshot_json,grounding_context_snapshot_json,fact_refs_json,
 status,detail_json,generation_metrics_json,ready_at,contract_version,prompt_version,output_schema_version,model_id)
VALUES(repeat('l',64),'09000000-0000-0000-0000-000000000001','09000000-0000-0000-0000-000000000001',
 'large','09000000-0000-0000-0000-000000000001','legacy',null,'{}','{}','{}','["F1"]',
 'ready','{"body":"legacy immutable text"}','{}',now(),'insight_card_content_v1','legacy','legacy','legacy');
-- Reproduce hosted-project table grants AND residual column grants before migration.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.history_records TO PUBLIC, anon, authenticated;
GRANT SELECT (payload), UPDATE (payload) ON TABLE public.history_records TO PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA auth TO authenticated;
ALTER ROLE service_role BYPASSRLS;
INSERT INTO history_records(id,user_id,type,title,payload)
VALUES('08000000-0000-0000-0000-000000000001','09000000-0000-0000-0000-000000000001',
 'daily_fortune','private artifact', '{"source_type":"daily_fortune_v2","synthetic_members_only":"full-five-and-ten-answers"}');
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','09000000-0000-0000-0000-000000000001',true);
DO $$ BEGIN
 IF (SELECT payload->>'synthetic_members_only' FROM history_records WHERE id='08000000-0000-0000-0000-000000000001') <> 'full-five-and-ten-answers' THEN
   RAISE EXCEPTION 'pre-migration direct history grant fixture did not reproduce the bypass'; END IF;
 UPDATE history_records SET payload=payload||'{"grant_probe":true}'::jsonb WHERE id='08000000-0000-0000-0000-000000000001';
END $$;
COMMIT;
SQL
  fi
  if [[ "$(basename "$migration_file")" == "036_generation_recovery_and_prompt_contract.sql" ]]; then
    "${pg_smoke_psql[@]}" -q <<'SQL'
INSERT INTO insight_card_details
SELECT (jsonb_populate_record(NULL::insight_card_details, to_jsonb(original) || jsonb_build_object(
 'id',gen_random_uuid(),'generation_key',repeat(fixture.key,64),'source_item_id','migration-'||fixture.code,
 'status','failed','detail_json',NULL,'ready_at',NULL,'lease_token',NULL,'lease_expires_at',NULL,'next_attempt_at',NULL,
 'attempt_count',3,'last_error_code',fixture.code))).*
FROM insight_card_details original CROSS JOIN (VALUES ('v','INVALID_PARAGRAPHS'),('t','SOURCE_FACTS_INCOMPLETE')) fixture(key,code)
WHERE original.generation_key=repeat('l',64);
SQL
  fi
  "${pg_smoke_psql[@]}" -q -f "$migration_file" >/dev/null
done

"${pg_smoke_psql[@]}" -q <<'SQL'
DO $$ BEGIN
 IF (SELECT status FROM insight_card_details WHERE generation_key=repeat('v',64)) IS DISTINCT FROM 'retry_wait' THEN
  RAISE EXCEPTION 'migration did not recover historical validation failure'; END IF;
 IF (SELECT status FROM insight_card_details WHERE generation_key=repeat('t',64)) IS DISTINCT FROM 'failed' THEN
  RAISE EXCEPTION 'migration retried deterministic source failure'; END IF;
END $$;
DELETE FROM insight_card_details WHERE generation_key IN (repeat('v',64),repeat('t',64));
DO $$ DECLARE role_name text; privilege_name text; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
  FOREACH privilege_name IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
   IF has_table_privilege(role_name,'public.history_records',privilege_name) THEN
     RAISE EXCEPTION 'raw history table privilege survived for %: %',role_name,privilege_name;
   END IF;
  END LOOP;
  FOREACH privilege_name IN ARRAY ARRAY['SELECT','INSERT','UPDATE','REFERENCES'] LOOP
   IF has_any_column_privilege(role_name,'public.history_records',privilege_name) THEN
     RAISE EXCEPTION 'raw history column privilege survived for %: %',role_name,privilege_name;
   END IF;
  END LOOP;
 END LOOP;
 IF NOT has_table_privilege('service_role','public.history_records','SELECT,INSERT,UPDATE,DELETE') THEN
   RAISE EXCEPTION 'projecting server lost history access'; END IF;
END $$;
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','09000000-0000-0000-0000-000000000001',true);
DO $$ BEGIN
 BEGIN
  PERFORM payload FROM history_records WHERE id='08000000-0000-0000-0000-000000000001';
  RAISE EXCEPTION 'raw history payload remained readable';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  UPDATE history_records SET payload='{}' WHERE id='08000000-0000-0000-0000-000000000001';
  RAISE EXCEPTION 'raw history payload remained writable';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
COMMIT;
BEGIN;
SET LOCAL ROLE service_role;
DO $$ BEGIN
 IF (SELECT payload->>'synthetic_members_only' FROM history_records WHERE id='08000000-0000-0000-0000-000000000001') <> 'full-five-and-ten-answers' THEN
   RAISE EXCEPTION 'server can no longer read the private original for projection'; END IF;
END $$;
COMMIT;
SQL
echo 'PG32 history raw table/column grants revoked after reproducing owner read/write bypass; service_role preserved'

"${pg_smoke_psql[@]}" -q -c "
  DO \$security\$
  DECLARE
    v_function_oid OID := 'claim_insight_card_detail(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, BOOLEAN)'::REGPROCEDURE;
    v_public_execute BOOLEAN;
    v_search_path TEXT[];
  BEGIN
    SELECT EXISTS (
      SELECT 1
      FROM pg_proc AS function_row,
        LATERAL aclexplode(COALESCE(
          function_row.proacl,
          acldefault('f', function_row.proowner)
        )) AS privilege
      WHERE function_row.oid = v_function_oid
        AND privilege.grantee = 0
        AND privilege.privilege_type = 'EXECUTE'
    ) INTO v_public_execute;
    SELECT proconfig INTO v_search_path FROM pg_proc WHERE oid = v_function_oid;

    IF EXISTS (SELECT 1 FROM insight_card_details WHERE source_item_id='legacy'
      AND (quota_day IS NULL OR detail_json->>'body'<>'legacy immutable text')) THEN
      RAISE EXCEPTION 'legacy normalization changed content or left the old NULL quota convention';
    END IF;
    IF v_public_execute
       OR has_function_privilege('anon', v_function_oid, 'EXECUTE')
       OR has_function_privilege('authenticated', v_function_oid, 'EXECUTE')
       OR NOT has_function_privilege('service_role', v_function_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'VNext detail claim ACL drifted';
    END IF;
    IF NOT COALESCE(v_search_path @> ARRAY['search_path=public, extensions, pg_temp'], FALSE) THEN
      RAISE EXCEPTION 'VNext detail claim search_path drifted: %', v_search_path;
    END IF;
    IF has_schema_privilege('anon', 'public', 'CREATE')
       OR has_schema_privilege('authenticated', 'public', 'CREATE') THEN
      RAISE EXCEPTION 'untrusted application role can create objects in public schema';
    END IF;
  END
  \$security\$;
"

"${pg_smoke_psql[@]}" -q -c "
  INSERT INTO auth.users(id, email)
  VALUES ('10000000-0000-0000-0000-000000000001', 'resume-smoke@example.com');
  INSERT INTO users(id, email)
  VALUES ('10000000-0000-0000-0000-000000000001', 'resume-smoke@example.com');
  INSERT INTO commerce_transactions(transaction_id, original_transaction_id, user_id, product_id,
    product_type, app_account_token, purchase_date, environment, signed_transaction_info, verification_source)
  VALUES ('smoke-subscription', 'smoke-subscription', '10000000-0000-0000-0000-000000000001',
    'com.zhizhi.membership.monthly', 'membership', '90000000-0000-4000-8000-000000000001',
    now(), 'Production', 'local-sql-fixture', 'apple_server_library:Production');
  INSERT INTO commerce_memberships(user_id, status, product_id, transaction_id, expires_at, environment)
  VALUES ('10000000-0000-0000-0000-000000000001', 'active', 'com.zhizhi.membership.monthly',
    'smoke-subscription', now() + interval '1 day', 'Production');
  INSERT INTO bazi_profiles(
    id, owner_user_id, is_owner, name, gender, birth_year, birth_month, birth_day
  ) VALUES (
    '20000000-0000-0000-0000-000000000001',
    '10000000-0000-0000-0000-000000000001',
    TRUE, 'resume-smoke', 'unknown', 1990, 1, 1
  );
  INSERT INTO insight_card_details(
    id, generation_key, user_id, profile_id, source_type, source_batch_id,
    source_item_id, quota_day, source_item_snapshot_json, selected_fact_snapshot_json,
    grounding_context_snapshot_json, fact_refs_json, status, lease_token, lease_epoch,
    lease_expires_at, attempt_count, next_attempt_at, contract_version, prompt_version,
    output_schema_version, model_id
  ) VALUES
  (
    '40000000-0000-0000-0000-000000000001', repeat('1', 64),
    '10000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000001',
    'medium', '30000000-0000-0000-0000-000000000001', 'resume-card-1',
    ((clock_timestamp() AT TIME ZONE 'Asia/Hong_Kong') + interval '1 hour')::DATE,
    '{}'::JSONB,
    jsonb_build_object('facts', jsonb_build_array(jsonb_build_object('ref', 'F1'))),
    '{}'::JSONB, jsonb_build_array('F1'),
    'retry_wait', NULL, 1, NULL, 1, clock_timestamp() - interval '1 second',
    'insight_card_content_v2', 'insight_medium_detail_prompt_v6',
    'insight_card_detail_output_v2', 'gemini-smoke'
  ),
  (
    '40000000-0000-0000-0000-000000000002', repeat('2', 64),
    '10000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000001',
    'medium', '30000000-0000-0000-0000-000000000001', 'resume-card-2',
    ((clock_timestamp() AT TIME ZONE 'Asia/Hong_Kong') + interval '1 hour')::DATE,
    '{}'::JSONB,
    jsonb_build_object('facts', jsonb_build_array(jsonb_build_object('ref', 'F1'))),
    '{}'::JSONB, jsonb_build_array('F1'),
    'retry_wait', NULL, 1, NULL, 1, clock_timestamp() - interval '1 second',
    'insight_card_content_v2', 'insight_medium_detail_prompt_v6',
    'insight_card_detail_output_v2', 'gemini-smoke'
  ),
  (
    '40000000-0000-0000-0000-000000000003', repeat('3', 64),
    '10000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000001',
    'medium', '30000000-0000-0000-0000-000000000001', 'resume-card-3',
    ((clock_timestamp() AT TIME ZONE 'Asia/Hong_Kong') + interval '1 hour')::DATE,
    '{}'::JSONB,
    jsonb_build_object('facts', jsonb_build_array(jsonb_build_object('ref', 'F1'))),
    '{}'::JSONB, jsonb_build_array('F1'),
    'generating', '50000000-0000-0000-0000-000000000003', 1,
    clock_timestamp() - interval '1 second', 1, NULL,
    'insight_card_content_v2', 'insight_medium_detail_prompt_v6',
    'insight_card_detail_output_v2', 'gemini-smoke'
  );

  WITH fixture(mode, batch_id, effective_date, content_id, batch_key) AS (
    VALUES
      ('valid',
        '31000000-0000-0000-0000-000000000001'::UUID,
        '2026-08-14'::DATE,
        '61000000-0000-0000-0000-000000000001'::TEXT,
        repeat('d', 64)),
      ('missing',
        '31000000-0000-0000-0000-000000000002'::UUID,
        '2026-08-15'::DATE,
        '61000000-0000-0000-0000-000000000002'::TEXT,
        repeat('e', 64)),
      ('duplicate',
        '31000000-0000-0000-0000-000000000003'::UUID,
        '2026-08-16'::DATE,
        '61000000-0000-0000-0000-000000000003'::TEXT,
        repeat('f', 64)),
      ('legacy',
        '31000000-0000-0000-0000-000000000004'::UUID,
        '2026-08-17'::DATE,
        '61000000-0000-0000-0000-000000000004'::TEXT,
        repeat('0', 64))
  )
  INSERT INTO medium_insight_batches(
    id, generation_key, user_id, profile_id, effective_date, batch_revision,
    supersedes_batch_id, generation_timezone, source_boundary_at,
    profile_updated_at, fact_hash, fact_snapshot_json,
    soft_context_snapshot_json, status, lease_token, lease_epoch,
    lease_expires_at, attempt_count, next_attempt_at, cards_json,
    contract_version, fact_projection_version, context_projection_version,
    prompt_version, output_schema_version, generator_version, model_id, ready_at
  )
  SELECT
    fixture.batch_id,
    fixture.batch_key,
    '10000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000001',
    fixture.effective_date,
    0,
    NULL,
    'Asia/Hong_Kong',
    clock_timestamp(),
    (SELECT updated_at FROM bazi_profiles
      WHERE id = '20000000-0000-0000-0000-000000000001'),
    repeat('a', 64),
    jsonb_build_object(
      'version', 'medium_fact_snapshot_v3',
      'effective_date', fixture.effective_date::TEXT,
      'profile_id', '20000000-0000-0000-0000-000000000001',
      'facts',
        jsonb_build_array(
          jsonb_build_object('ref', 'F1', 'source', 'natal_pillar',
            'canonical_text', '月柱丁卯'),
          jsonb_build_object('ref', 'F2', 'source', 'month_command',
            'fact_payload', jsonb_build_object('value', jsonb_build_object('month_branch', '卯'))),
          jsonb_build_object('ref', 'F3', 'source', 'day_master_capacity',
            'fact_payload', jsonb_build_object('value', jsonb_build_object('day_master', '庚'))),
          jsonb_build_object('ref', 'F4', 'source', 'pattern_candidates',
            'fact_payload', jsonb_build_object('value', jsonb_build_object('regular', jsonb_build_array())))
        )
        || CASE WHEN fixture.mode = 'missing' THEN jsonb_build_array()
          ELSE jsonb_build_array(jsonb_build_object(
            'ref', 'F5', 'source', 'yongshen_basis',
            'fact_payload', jsonb_build_object('value', jsonb_build_object('notes', jsonb_build_array('依据材料')))
          )) END
        || CASE WHEN fixture.mode = 'duplicate' THEN jsonb_build_array(jsonb_build_object(
          'ref', 'F7', 'source', 'month_command',
          'fact_payload', jsonb_build_object('value', jsonb_build_object('month_branch', '卯'))
        )) ELSE jsonb_build_array() END
        || jsonb_build_array(jsonb_build_object(
          'ref', 'F6', 'source', 'dayun',
          'fact_payload', jsonb_build_object('lifecycle', '长生')
        ))
    ),
    jsonb_build_object('version', 'medium_context_snapshot_v2', 'user_context', jsonb_build_object()),
    'ready', NULL, 1, NULL, 1, NULL,
    jsonb_build_object('domains', jsonb_build_array(jsonb_build_object(
      'domain', CASE WHEN fixture.mode = 'legacy' THEN 'study' ELSE 'overall' END,
      'cards', jsonb_build_array(jsonb_build_object(
        'content_id', fixture.content_id,
        'title', '普通柱位卡',
        'preview', '这张卡只引用一个普通柱位事实。',
        'content_type', 'pattern',
        'fact_refs', jsonb_build_array('F1')
      ))
    ))),
    'medium_insight_v2',
    'medium_fact_snapshot_v3',
    'medium_context_snapshot_v2',
    CASE WHEN fixture.mode = 'legacy'
      THEN 'medium_insight_prompt_v5'
      ELSE 'medium_insight_prompt_v13' END,
    'medium_insight_output_v2',
    'medium_generator_v6',
    'gemini-smoke',
    clock_timestamp()
  FROM fixture;

  WITH candidate AS (
    SELECT number, jsonb_build_object(
      'candidate_id', 'large-card-' || number::TEXT,
      'pool_position', number - 1,
      'semantic_key', 'career:direction:' || number::TEXT,
      'primary_time_window_key', 'liuyue:smoke',
      'referenced_window_keys', jsonb_build_array('liuyue:smoke'),
      'content_profile', jsonb_build_object(
        'domain', 'career', 'topic_key', 'career_direction',
        'question_job', 'forecast', 'content_horizon', 'month'
      ),
      'selection_role', CASE WHEN number = 1 THEN 'p1_mingli_change' ELSE 'p3_diversity' END,
      'event_hypothesis', jsonb_build_object(
        'event_family', 'adjustment', 'claim_mode', 'conditional',
        'summary', '当前时间窗口下值得观察工作节奏。',
        'fact_refs', jsonb_build_array('natal:pillar:day', 'time:liuyue:smoke:timing')
      ),
      'validity', jsonb_build_object('valid_from', '2026-08-01', 'valid_until', '2026-09-01'),
      'question', '未来一个月我该怎样安排工作重点？',
      'preview', '当前时间窗口让工作资源和节奏更值得重新确认。',
      'body', repeat('短', 120)
    ) AS card
    FROM generate_series(1, 30) number
  )
  INSERT INTO recommendation_batches(
    id, generation_key, user_id, profile_id, after_batch_id, effective_date,
    profile_revision_hash, profile_updated_at, generation_timezone, input_hash,
    valid_until, status, lease_token, lease_epoch, lease_expires_at,
    attempt_count, next_attempt_at, input_snapshot_json, cards_json,
    prompt_version, output_schema_version, taxonomy_version, model_id,
    candidate_pool_json, generation_kind, pool_source_batch_id,
    selection_context_json, generation_metrics_json, ready_at
  )
  SELECT
    '32000000-0000-0000-0000-000000000001', repeat('8', 64),
    '10000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000001', NULL, '2026-08-16',
    repeat('7', 64),
    (SELECT updated_at FROM bazi_profiles WHERE id = '20000000-0000-0000-0000-000000000001'),
    'Asia/Hong_Kong', repeat('6', 64), clock_timestamp() + interval '1 day',
    'ready', NULL, 1, NULL, 1, NULL,
    jsonb_build_object(
      'contract_version', 'recommendation_ai_v9',
      'taxonomy_version', 'recommendation_taxonomy_v4',
      'effective_date', '2026-08-16',
      'structure_facts', jsonb_build_array(
        jsonb_build_object('ref', 'S1', 'source', 'month_command', 'fact_payload', jsonb_build_object('value', jsonb_build_object())),
        jsonb_build_object('ref', 'S2', 'source', 'day_master_capacity', 'fact_payload', jsonb_build_object('value', jsonb_build_object())),
        jsonb_build_object('ref', 'S3', 'source', 'pattern_candidates', 'fact_payload', jsonb_build_object('value', jsonb_build_object())),
        jsonb_build_object('ref', 'S4', 'source', 'yongshen_basis', 'fact_payload', jsonb_build_object('value', jsonb_build_object()))
      ),
      'reality_context', jsonb_build_object('current_goal', '产品上线'),
      'fortune_facts', jsonb_build_object(
        'contract_version', 'daily_fortune_ai_first_v3',
        'effective_date', '2026-08-16',
        'natal', jsonb_build_object(
          'day_master', jsonb_build_object('stem', '庚'),
          'pillars', jsonb_build_array(jsonb_build_object('position', 'day', 'stem', '庚', 'branch', '申'))
        ),
        'mingli_interactions', jsonb_build_object('rule_version', 'v1', 'natal', jsonb_build_array())
      ),
      'time_windows', jsonb_build_array(jsonb_build_object(
        'window_key', 'liuyue:smoke',
        'timing', jsonb_build_object('gan_zhi', '丙申'),
        'interactions', jsonb_build_array()
      )),
      'available_fact_refs', jsonb_build_array(
        jsonb_build_object('ref', 'natal:pillar:day'),
        jsonb_build_object('ref', 'time:liuyue:smoke:timing')
      )
    ),
    jsonb_build_object(
      'deck_cards', (SELECT jsonb_agg(card ORDER BY number) FROM candidate),
      'center_cards', jsonb_build_array()
    ),
    'recommendation_prompt_v15', 'recommendation_output_v4',
    'recommendation_taxonomy_v4', 'gemini-smoke',
    jsonb_build_object(
      'pool_version', 'recommendation_pool_v2',
      'candidates', (SELECT jsonb_agg(card ORDER BY number) FROM candidate)
    ),
    'ai', NULL, jsonb_build_object(), jsonb_build_object(), clock_timestamp()
  FROM candidate
  LIMIT 1;
"

"${pg_smoke_psql[@]}" -q -f "$backend_dir/api/tests/recommendationCompleteDeckPostgres.sql"
echo 'PG33 complete deck passed: 10 rejected, 30 finalized, cards 11/30 open, continuation functions removed'

"${pg_smoke_psql[@]}" -q -c "
  DO \$smoke\$
  DECLARE
    v_claim RECORD;
    v_detail insight_card_details%ROWTYPE;
    v_sources JSONB;
  BEGIN
    SELECT * INTO v_claim
    FROM claim_insight_card_detail(
      '10000000-0000-0000-0000-000000000001',
      'medium',
      '31000000-0000-0000-0000-000000000001',
      '61000000-0000-0000-0000-000000000001',
      repeat('a', 64),
      'insight_card_content_v2',
      'insight_medium_detail_prompt_v6',
      'insight_card_detail_output_v2',
      'gemini-smoke',
      150,
      3
    );
    IF v_claim.claim_outcome <> 'owner' THEN
      RAISE EXCEPTION 'expected foundation fixture owner, got %', v_claim.claim_outcome;
    END IF;

    SELECT * INTO v_detail
    FROM insight_card_details
    WHERE id = v_claim.generation_id;
    IF v_detail.source_item_snapshot_json->>'domain' <> 'overall' THEN
      RAISE EXCEPTION 'current overall source domain was not preserved';
    END IF;
    IF v_detail.source_item_snapshot_json->'fact_refs' <> jsonb_build_array('F1') THEN
      RAISE EXCEPTION 'fixture source card must remain pillar-only';
    END IF;
    IF v_detail.fact_refs_json <> jsonb_build_array('F2', 'F3', 'F4', 'F5', 'F1') THEN
      RAISE EXCEPTION 'unexpected merged refs: %', v_detail.fact_refs_json;
    END IF;
    SELECT jsonb_agg(fact->>'source' ORDER BY position)
    INTO v_sources
    FROM jsonb_array_elements(v_detail.selected_fact_snapshot_json->'facts')
      WITH ORDINALITY AS selected(fact, position);
    IF v_sources <> jsonb_build_array(
      'month_command', 'day_master_capacity', 'pattern_candidates',
      'yongshen_basis', 'natal_pillar'
    ) THEN
      RAISE EXCEPTION 'unexpected selected source order: %', v_sources;
    END IF;
    IF v_detail.selected_fact_snapshot_json::TEXT LIKE '%lifecycle%'
       OR v_detail.selected_fact_snapshot_json::TEXT LIKE '%长生%' THEN
      RAISE EXCEPTION 'unreferenced twelve-lifecycle material leaked into detail';
    END IF;
    DELETE FROM insight_card_details WHERE id = v_detail.id;

    SELECT * INTO v_claim FROM claim_insight_card_detail(
        '10000000-0000-0000-0000-000000000001', 'medium',
        '31000000-0000-0000-0000-000000000001',
        '61000000-0000-0000-0000-000000000001', repeat('0', 64),
        'insight_card_content_v2', 'insight_medium_detail_prompt_v4',
        'insight_card_detail_output_v2', 'gemini-smoke', 150, 3
      );
    IF v_claim.claim_outcome <> 'owner' THEN RAISE EXCEPTION 'prompt-only revision must remain readable'; END IF;
    DELETE FROM insight_card_details WHERE id = v_claim.generation_id;

    BEGIN
      PERFORM claim_insight_card_detail(
        '10000000-0000-0000-0000-000000000001', 'medium',
        '31000000-0000-0000-0000-000000000004',
        '61000000-0000-0000-0000-000000000004', repeat('4', 64),
        'insight_card_content_v2', 'insight_medium_detail_prompt_v6',
        'insight_card_detail_output_v2', 'gemini-smoke', 150, 3
      );
      RAISE EXCEPTION 'retired study source unexpectedly succeeded';
    EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
    END;

    BEGIN
      PERFORM claim_insight_card_detail(
        '10000000-0000-0000-0000-000000000001',
        'medium',
        '31000000-0000-0000-0000-000000000002',
        '61000000-0000-0000-0000-000000000002',
        repeat('b', 64),
        'insight_card_content_v2',
        'insight_medium_detail_prompt_v6',
        'insight_card_detail_output_v2',
        'gemini-smoke',
        150,
        3
      );
      RAISE EXCEPTION 'missing structural foundation unexpectedly succeeded';
    EXCEPTION WHEN SQLSTATE '22023' THEN
      NULL;
    END;

    BEGIN
      PERFORM claim_insight_card_detail(
        '10000000-0000-0000-0000-000000000001',
        'medium',
        '31000000-0000-0000-0000-000000000003',
        '61000000-0000-0000-0000-000000000003',
        repeat('c', 64),
        'insight_card_content_v2',
        'insight_medium_detail_prompt_v6',
        'insight_card_detail_output_v2',
        'gemini-smoke',
        150,
        3
      );
      RAISE EXCEPTION 'duplicate structural foundation unexpectedly succeeded';
    EXCEPTION WHEN SQLSTATE '22023' THEN
      NULL;
    END;
  END
  \$smoke\$;
"

"${pg_smoke_psql[@]}" -q -c "
  DO \$smoke\$
  DECLARE
    v_claim RECORD;
    v_detail insight_card_details%ROWTYPE;
    v_finalized BOOLEAN;
    v_second_outcome TEXT;
    v_payload JSONB;
  BEGIN
    SELECT * INTO v_claim FROM claim_insight_card_detail(
      '10000000-0000-0000-0000-000000000001', 'large',
      '32000000-0000-0000-0000-000000000001', 'large-card-1',
      repeat('9', 64), 'insight_card_content_v2',
      'insight_large_detail_prompt_v6', 'insight_card_detail_output_v2',
      'gemini-smoke', 150, 3
    );
    IF v_claim.claim_outcome <> 'owner' THEN
      RAISE EXCEPTION 'expected large detail owner, got %', v_claim.claim_outcome;
    END IF;
    SELECT * INTO v_detail FROM insight_card_details WHERE id = v_claim.generation_id;

    v_payload := jsonb_build_object(
      'title', v_detail.source_item_snapshot_json->>'question',
      'preview', v_detail.source_item_snapshot_json->>'preview',
      'body', repeat('长', 600),
      'fact_refs', jsonb_build_array('natal:pillar:day', 'time:liuyue:smoke:timing'),
      'suggested_follow_ups', jsonb_build_array('现实里怎样验证这条判断？', '我现在最值得先做哪一步？'),
      'follow_ups', jsonb_build_array()
    );

    SELECT finalize_insight_card_detail(
      v_claim.generation_id,
      '10000000-0000-0000-0000-000000000001',
      v_claim.claim_lease_token,
      v_claim.claim_lease_epoch,
      v_payload,
      'gemini-smoke',
      jsonb_build_object(
        'provider_calls', 1, 'input_bytes', 74000,
        'prompt_tokens', 123, 'billed_output_tokens', 456
      )
    ) INTO v_finalized;
    IF NOT v_finalized THEN
      RAISE EXCEPTION 'large detail finalize failed status=% model=% refs=% source_refs=% lease_match=% title_match=% preview_match=% body_len=% suggestion_lengths=%',
        v_detail.status,
        v_detail.model_id,
        v_detail.fact_refs_json,
        v_detail.source_item_snapshot_json#>'{event_hypothesis,fact_refs}',
        v_detail.lease_token = v_claim.claim_lease_token,
        v_payload->>'title' = v_detail.source_item_snapshot_json->>'question',
        v_payload->>'preview' = v_detail.source_item_snapshot_json->>'preview',
        char_length(v_payload->>'body'),
        (SELECT jsonb_agg(char_length(value)) FROM jsonb_array_elements_text(v_payload->'suggested_follow_ups'));
    END IF;

    SELECT * INTO v_detail FROM insight_card_details WHERE id = v_claim.generation_id;
    IF v_detail.status <> 'ready' OR char_length(v_detail.detail_json->>'body') <> 600
       OR v_detail.provider_attempt_count <> 1
       OR v_detail.provider_prompt_tokens <> 123
       OR v_detail.provider_billed_output_tokens <> 456
       OR v_detail.quota_day IS NULL THEN
      RAISE EXCEPTION 'large detail persistence/cost contract failed';
    END IF;

    SELECT claim_outcome INTO v_second_outcome FROM claim_insight_card_detail(
      '10000000-0000-0000-0000-000000000001', 'large',
      '32000000-0000-0000-0000-000000000001', 'large-card-1',
      repeat('9', 64), 'insight_card_content_v2',
      'insight_large_detail_prompt_v6', 'insight_card_detail_output_v2',
      'gemini-smoke', 150, 3
    );
    IF v_second_outcome <> 'ready' THEN
      RAISE EXCEPTION 'expected cached large detail READY, got %', v_second_outcome;
    END IF;
  END
  \$smoke\$;
"

"${pg_smoke_psql[@]}" -q -c "
  CREATE TABLE smoke_detail_resume_results(
    item_no INTEGER PRIMARY KEY,
    outcome TEXT NOT NULL
  );
  CREATE FUNCTION smoke_claim_detail_resume(p_item_no INTEGER)
  RETURNS VOID
  LANGUAGE plpgsql
  AS \$smoke\$
  DECLARE
    v_outcome TEXT;
  BEGIN
    SELECT claim_outcome INTO v_outcome
    FROM claim_insight_card_detail(
      '10000000-0000-0000-0000-000000000001',
      'medium',
      '30000000-0000-0000-0000-000000000001',
      'resume-card-' || p_item_no::TEXT,
      repeat(p_item_no::TEXT, 64),
      'insight_card_content_v2',
      'insight_medium_detail_prompt_v6',
      'insight_card_detail_output_v2',
      'gemini-smoke',
      150,
      3
    );
    INSERT INTO smoke_detail_resume_results(item_no, outcome)
    VALUES (p_item_no, v_outcome);
  EXCEPTION
    WHEN SQLSTATE 'P4292' THEN
      INSERT INTO smoke_detail_resume_results(item_no, outcome)
      VALUES (p_item_no, 'P4292');
  END
  \$smoke\$;
"

claim_resume() {
  local item_no="$1"
  "${pg_smoke_psql[@]}" -Atq -c "SELECT smoke_claim_detail_resume($item_no);"
}

claim_resume 1 &
resume_pid_1=$!
claim_resume 2 &
resume_pid_2=$!
claim_resume 3 &
resume_pid_3=$!
wait "$resume_pid_1"
wait "$resume_pid_2"
wait "$resume_pid_3"

"${pg_smoke_psql[@]}" -q -c "
  DO \$smoke\$
  DECLARE
    v_active INTEGER;
    v_owner_count INTEGER;
    v_limit_count INTEGER;
    v_outcome TEXT;
    v_target insight_card_details%ROWTYPE;
  BEGIN
    SELECT COUNT(*) FILTER (WHERE outcome IN ('owner', 'owner_takeover')),
      COUNT(*) FILTER (WHERE outcome = 'P4292')
    INTO v_owner_count, v_limit_count
    FROM smoke_detail_resume_results;
    IF v_owner_count <> 2 OR v_limit_count <> 1 THEN
      RAISE EXCEPTION 'expected two owners and one P4292; got owners %, limits %',
        v_owner_count, v_limit_count;
    END IF;

    SELECT COUNT(*) INTO v_active
    FROM insight_card_details
    WHERE user_id = '10000000-0000-0000-0000-000000000001'
      AND source_type = 'medium'
      AND status = 'generating'
      AND lease_expires_at > clock_timestamp();
    IF v_active <> 2 THEN
      RAISE EXCEPTION 'expected two active resumed details, got %', v_active;
    END IF;

    SELECT * INTO v_target
    FROM insight_card_details
    WHERE user_id = '10000000-0000-0000-0000-000000000001'
      AND source_type = 'medium'
      AND status = 'generating'
      AND lease_expires_at > clock_timestamp()
    ORDER BY source_item_id
    LIMIT 1;

    SELECT claim_outcome INTO v_outcome
    FROM claim_insight_card_detail(
      v_target.user_id, v_target.source_type, v_target.source_batch_id,
      v_target.source_item_id, v_target.generation_key,
      v_target.contract_version, v_target.prompt_version,
      v_target.output_schema_version, v_target.model_id, 150, 3
    );
    IF v_outcome <> 'join' THEN
      RAISE EXCEPTION 'expected active owner retry to join, got %', v_outcome;
    END IF;
  END
  \$smoke\$;
"

active_count="$("${pg_smoke_psql[@]}" -Atq -c "
  SELECT COUNT(*)
  FROM insight_card_details
  WHERE user_id = '10000000-0000-0000-0000-000000000001'
    AND source_type = 'medium'
    AND status = 'generating'
    AND lease_expires_at > clock_timestamp();
")"
resume_outcomes="$("${pg_smoke_psql[@]}" -Atq -c "
  SELECT string_agg(item_no::TEXT || ':' || outcome, ',' ORDER BY item_no)
  FROM smoke_detail_resume_results;
")"

echo "PG31 detail smoke passed: overall_medium_v13+detail_v6 prompt_revision=accepted retired_source=rejected recommendation_v15=600chars+time_ref+cost+cached invalid=22023/22023 outcomes=$resume_outcomes active=$active_count self_retry=join"

# Membership quotas use real independent transactions and never call a provider.
"${pg_smoke_psql[@]}" -q <<'SQL'
INSERT INTO auth.users(id,email) VALUES ('10000000-0000-0000-0000-000000000002','quota-smoke@example.com');
INSERT INTO users(id,email) VALUES ('10000000-0000-0000-0000-000000000002','quota-smoke@example.com');
INSERT INTO bazi_profiles(id,owner_user_id,is_owner,name,gender,birth_year,birth_month,birth_day)
VALUES ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002',true,'quota','unknown',1990,1,1);
INSERT INTO insight_card_details(generation_key,user_id,profile_id,source_type,source_batch_id,source_item_id,
 quota_day,source_item_snapshot_json,selected_fact_snapshot_json,grounding_context_snapshot_json,fact_refs_json,
 status,lease_epoch,attempt_count,next_attempt_at,contract_version,prompt_version,output_schema_version,model_id)
SELECT md5(kind || n::text) || md5(n::text || kind),
 '10000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002',kind,
 t.source_batch_id,'quota-' || n::text,insight_product_day(),
 t.source_item_snapshot_json || jsonb_build_object('title',t.source_item_snapshot_json->>'question',
   'fact_refs',t.source_item_snapshot_json#>'{event_hypothesis,fact_refs}'),
 t.selected_fact_snapshot_json,t.grounding_context_snapshot_json,t.fact_refs_json,
 'retry_wait',1,1,clock_timestamp()-interval '1 second',t.contract_version,
 CASE WHEN kind='large' THEN 'insight_large_detail_prompt_v6' ELSE 'insight_medium_detail_prompt_v6' END,
 t.output_schema_version,t.model_id
FROM (SELECT * FROM insight_card_details WHERE user_id='10000000-0000-0000-0000-000000000001' AND status='ready' AND source_type='large' LIMIT 1) t
CROSS JOIN (VALUES ('large'),('medium')) kinds(kind) CROSS JOIN generate_series(1,3) n;
CREATE TABLE membership_smoke_results(kind text,item integer,outcome text);
CREATE FUNCTION membership_smoke_claim(p_kind text,p_item integer) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r insight_card_details; outcome text;
BEGIN
 SELECT * INTO r FROM insight_card_details WHERE user_id='10000000-0000-0000-0000-000000000002'
  AND source_type=p_kind AND source_item_id='quota-'||p_item::text;
 SELECT claim_outcome INTO outcome FROM claim_insight_card_detail(r.user_id,r.source_type,r.source_batch_id,r.source_item_id,
  r.generation_key,r.contract_version,r.prompt_version,r.output_schema_version,r.model_id,150,3);
 INSERT INTO membership_smoke_results VALUES(p_kind,p_item,outcome); RETURN outcome;
EXCEPTION WHEN SQLSTATE 'P4291' THEN
 INSERT INTO membership_smoke_results VALUES(p_kind,p_item,'quota'); RETURN 'quota';
END $$;
DO $$ BEGIN
 IF insight_product_day('2026-09-29T02:29:59.999Z') <> '2026-09-28'::date OR
    insight_product_day('2026-09-29T02:30:00Z') <> '2026-09-29'::date THEN RAISE EXCEPTION '10:30 boundary'; END IF;
 IF get_content_access('10000000-0000-0000-0000-000000000002')->>'plan' <> 'free' THEN RAISE EXCEPTION 'expected free'; END IF;
END $$;
SQL
"${pg_smoke_psql[@]}" -Atq -c "SELECT membership_smoke_claim('large',1);" > "$pg_smoke_root/last-slot-1" &
quota_pid_1=$!
"${pg_smoke_psql[@]}" -Atq -c "SELECT membership_smoke_claim('large',2);" > "$pg_smoke_root/last-slot-2" &
quota_pid_2=$!
wait "$quota_pid_1"
wait "$quota_pid_2"
"${pg_smoke_psql[@]}" -q <<'SQL'
DO $$
DECLARE r insight_card_details; source_detail insight_card_details; a jsonb; outcome text; ok boolean;
BEGIN
 IF (SELECT count(*) FROM membership_smoke_results results WHERE results.outcome='owner') <> 1 OR
    (SELECT count(*) FROM membership_smoke_results results WHERE results.outcome='quota') <> 1 THEN
   RAISE EXCEPTION 'last free large slot was not atomic'; END IF;
 a := get_content_access('10000000-0000-0000-0000-000000000002');
 IF a#>>'{large,used}' <> '0' OR a#>>'{large,reserved}' <> '1' OR a#>>'{medium,remaining}' <> '2' THEN
   RAISE EXCEPTION 'reservation or independent medium count: %',a; END IF;
 SELECT * INTO r FROM insight_card_details WHERE user_id='10000000-0000-0000-0000-000000000002' AND status='generating';
 -- Simulate provider failure through the same failed-state shape.
 UPDATE insight_card_details SET status='failed',lease_token=NULL,lease_expires_at=NULL WHERE id=r.id;
 a := get_content_access(r.user_id);
 IF a#>>'{large,remaining}' <> '1' OR a#>>'{large,used}' <> '0' THEN RAISE EXCEPTION 'failure charged'; END IF;
 outcome := membership_smoke_claim('large',3);
 SELECT * INTO r FROM insight_card_details WHERE user_id=r.user_id AND source_type='large' AND source_item_id='quota-3';
 SELECT * INTO source_detail FROM insight_card_details WHERE user_id='10000000-0000-0000-0000-000000000001' AND source_type='large' AND status='ready' LIMIT 1;
 ok := finalize_insight_card_detail(r.id,r.user_id,r.lease_token,r.lease_epoch,
   source_detail.detail_json - ARRAY['detail_id','source_type','source_batch_id','source_item_id'], r.model_id,
   source_detail.generation_metrics_json);
 IF NOT ok THEN RAISE EXCEPTION 'quota fixture finalization failed'; END IF;
 a := get_content_access(r.user_id);
 IF a#>>'{large,used}' <> '1' OR a#>>'{large,reserved}' <> '0' OR a#>>'{large,remaining}' <> '0' THEN RAISE EXCEPTION 'success not charged once: %',a; END IF;
 -- Prompt/model changes must hit the receipt before current-generator gates.
 SELECT claim_outcome INTO outcome FROM claim_insight_card_detail(r.user_id,r.source_type,r.source_batch_id,r.source_item_id,
   repeat('z',64),'future-contract','future-prompt','future-schema','future-model',150,3);
 IF outcome <> 'ready' THEN RAISE EXCEPTION 'same business card was charged again'; END IF;
 IF membership_smoke_claim('medium',1) <> 'owner' OR membership_smoke_claim('medium',2) <> 'owner' OR
    membership_smoke_claim('medium',3) <> 'quota' THEN RAISE EXCEPTION 'free medium two slots'; END IF;
 SELECT * INTO r FROM insight_card_details WHERE user_id=r.user_id AND source_type='medium' AND status='generating' LIMIT 1;
 UPDATE insight_card_details SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=r.id;
 SELECT * INTO source_detail FROM insight_card_details WHERE user_id='10000000-0000-0000-0000-000000000001' AND source_type='large' AND status='ready' LIMIT 1;
 ok := finalize_insight_card_detail(r.id,r.user_id,r.lease_token,r.lease_epoch,
   source_detail.detail_json - ARRAY['detail_id','source_type','source_batch_id','source_item_id'],r.model_id,source_detail.generation_metrics_json);
 IF ok THEN RAISE EXCEPTION 'expired worker finalized'; END IF;
 SELECT * INTO r FROM insight_card_details WHERE user_id=r.user_id AND source_type='medium' AND status='generating' AND lease_expires_at>clock_timestamp() LIMIT 1;
 ok := finalize_insight_card_detail(r.id,r.user_id,r.lease_token,r.lease_epoch,
   source_detail.detail_json - ARRAY['detail_id','source_type','source_batch_id','source_item_id'],r.model_id,source_detail.generation_metrics_json);
 IF NOT ok THEN RAISE EXCEPTION 'valid counterpart to expired lease did not finalize'; END IF;
END $$;
INSERT INTO commerce_transactions(transaction_id,original_transaction_id,user_id,product_id,product_type,app_account_token,
 purchase_date,environment,signed_transaction_info,verification_source)
VALUES ('quota-sub','quota-sub','10000000-0000-0000-0000-000000000002','com.zhizhi.membership.yearly','membership',
 '90000000-0000-4000-8000-000000000002',now(),'Production','local-fixture','apple_server_library:Production');
INSERT INTO commerce_memberships(user_id,status,product_id,transaction_id,expires_at,environment)
VALUES ('10000000-0000-0000-0000-000000000002','active','com.zhizhi.membership.yearly','quota-sub',now()+interval '1 day','Production');
DO $$ DECLARE a jsonb; BEGIN
 a:=get_content_access('10000000-0000-0000-0000-000000000002');
 IF a->>'plan'<>'member' OR a#>>'{large,used}'<>'1' OR a#>>'{large,remaining}'<>'4' OR a#>>'{medium,limit}'<>'10' THEN RAISE EXCEPTION 'upgrade reset usage: %',a; END IF;
 UPDATE commerce_memberships SET expires_at=now()-interval '1 second',status='billing_retry'
 WHERE user_id='10000000-0000-0000-0000-000000000002';
 a:=get_content_access('10000000-0000-0000-0000-000000000002');
 IF a->>'plan'<>'free' THEN RAISE EXCEPTION 'billing retry extended entitlement'; END IF;
 UPDATE commerce_memberships SET status='grace_period',grace_period_expires_at=now()+interval '1 hour'
 WHERE user_id='10000000-0000-0000-0000-000000000002';
 IF get_content_access('10000000-0000-0000-0000-000000000002')->>'plan'<>'member' THEN RAISE EXCEPTION 'grace denied'; END IF;
 UPDATE commerce_memberships SET revoked_at=now() WHERE user_id='10000000-0000-0000-0000-000000000002';
 IF get_content_access('10000000-0000-0000-0000-000000000002')->>'plan'<>'free' THEN RAISE EXCEPTION 'refund ignored'; END IF;
END $$;
SQL
echo 'PG32 membership smoke passed: free-last-slot atomic, independent types, failure release, READY reuse across versions, expired lease fenced, upgrade preserves use, grace/expiry/refund'

"${pg_smoke_psql[@]}" -q <<'SQL'
DO $$ DECLARE before_access jsonb; after_access jsonb; d date := insight_product_day(); r insight_card_details; BEGIN
 before_access := get_content_access('10000000-0000-0000-0000-000000000002',false,(d+time '10:29:59.999') AT TIME ZONE 'Asia/Shanghai');
 after_access := get_content_access('10000000-0000-0000-0000-000000000002',false,(d+time '10:30') AT TIME ZONE 'Asia/Shanghai');
 IF before_access->>'product_day'<>(d-1)::text OR before_access#>>'{large,used}'<>'0'
   OR after_access->>'product_day'<>d::text OR after_access#>>'{large,used}'<>'1' THEN
   RAISE EXCEPTION 'captured access clock mixed quota days: %, %',before_access,after_access; END IF;
 SELECT * INTO r FROM insight_card_details WHERE user_id='10000000-0000-0000-0000-000000000002' AND source_type='large' AND status='ready';
 INSERT INTO insight_card_details SELECT (jsonb_populate_record(NULL::insight_card_details,to_jsonb(r)||jsonb_build_object(
   'id',gen_random_uuid(),'generation_key',repeat('h',64),'prompt_version','historical-generator',
   'quota_day',d-1,'created_at',r.created_at-interval '1 day','ready_at',r.ready_at-interval '1 day'))).*;
 IF get_content_access(r.user_id)#>>'{large,used}'<>'0' THEN RAISE EXCEPTION 'canonical source counted again on later date'; END IF;
 IF (SELECT tgenabled FROM pg_trigger WHERE tgname='protect_ready_insight_detail_trigger')<>'O' THEN RAISE EXCEPTION 'READY protection not restored'; END IF;
END $$;
CREATE FUNCTION membership_race_claim(p_user uuid,p_item text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r insight_card_details; outcome text; BEGIN
 SELECT * INTO r FROM insight_card_details WHERE user_id=p_user AND source_item_id=p_item;
 SELECT claim_outcome INTO outcome FROM claim_insight_card_detail(r.user_id,r.source_type,r.source_batch_id,r.source_item_id,
   r.generation_key,r.contract_version,r.prompt_version,r.output_schema_version,r.model_id,150,3);
 RETURN outcome;
EXCEPTION WHEN SQLSTATE 'P4291' THEN RETURN 'quota'; END $$;
CREATE FUNCTION membership_race_finalize(p_user uuid) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE r insight_card_details; t insight_card_details; BEGIN
 SELECT * INTO r FROM insight_card_details WHERE user_id=p_user AND source_item_id='race-a';
 SELECT * INTO t FROM insight_card_details WHERE user_id='10000000-0000-0000-0000-000000000001' AND source_type='large' AND status='ready' LIMIT 1;
 RETURN finalize_insight_card_detail(r.id,r.user_id,r.lease_token,r.lease_epoch,
   t.detail_json-ARRAY['detail_id','source_type','source_batch_id','source_item_id'],r.model_id,t.generation_metrics_json);
END $$;
SQL
for race_index in $(seq 1 12); do
  race_user="$(printf '70000000-0000-4000-8000-%012d' "$race_index")"
  "${pg_smoke_psql[@]}" -q -c "
    INSERT INTO auth.users VALUES ('$race_user','race-$race_index@example.com');
    INSERT INTO users(id,email) VALUES ('$race_user','race-$race_index@example.com');
    INSERT INTO bazi_profiles(id,owner_user_id,is_owner,name,gender,birth_year,birth_month,birth_day)
      VALUES ('$race_user','$race_user',true,'race','unknown',1990,1,1);
    INSERT INTO insight_card_details SELECT (jsonb_populate_record(NULL::insight_card_details,to_jsonb(t)||jsonb_build_object(
      'id',gen_random_uuid(),'generation_key',md5('$race_user'||item)||md5(item||'$race_user'),
      'user_id','$race_user','profile_id','$race_user','source_item_id',item,'quota_day',insight_product_day(),
      'status','retry_wait','detail_json',null,'ready_at',null,'lease_token',null,'lease_expires_at',null,
      'attempt_count',1,'lease_epoch',1,'next_attempt_at',clock_timestamp()-interval '1 second'))).*
    FROM (SELECT * FROM insight_card_details WHERE user_id='10000000-0000-0000-0000-000000000001' AND source_type='large' AND status='ready' LIMIT 1) t
    CROSS JOIN (VALUES ('race-a'),('race-b')) fixture(item);
    SELECT membership_race_claim('$race_user','race-a');
  " >/dev/null
  "${pg_smoke_psql[@]}" -Atq -c "SELECT membership_race_finalize('$race_user');" > "$pg_smoke_root/race-finalize" &
  finalize_pid=$!
  "${pg_smoke_psql[@]}" -Atq -c "SELECT membership_race_claim('$race_user','race-b');" > "$pg_smoke_root/race-claim" &
  competing_claim_pid=$!
  wait "$finalize_pid"
  wait "$competing_claim_pid"
  [[ "$(cat "$pg_smoke_root/race-finalize")" == "t" ]]
  [[ "$(cat "$pg_smoke_root/race-claim")" == "quota" ]]
  "${pg_smoke_psql[@]}" -Atq -c "SELECT get_content_access('$race_user')#>>'{large,used}' = '1' AND get_content_access('$race_user')#>>'{large,reserved}' = '0';" > "$pg_smoke_root/race-invariant"
  [[ "$(cat "$pg_smoke_root/race-invariant")" == "t" ]]
done
echo 'PG32 captured-clock and canonical-history checks passed; 12 finalize/admission races preserved used+reserved=1'

"${pg_smoke_psql[@]}" -q <<'SQL'
INSERT INTO auth.users(id,email)
VALUES ('99000000-0000-4000-8000-000000000001','account-deletion@example.com');
INSERT INTO public.users(id,email)
VALUES ('99000000-0000-4000-8000-000000000001','account-deletion@example.com');
INSERT INTO public.bazi_profiles(id,owner_user_id,is_owner,name,gender,birth_year,birth_month,birth_day)
VALUES ('99000000-0000-4000-8000-000000000001','99000000-0000-4000-8000-000000000001',true,'deletion fixture','unknown',1990,1,1);
INSERT INTO public.history_records(user_id,bazi_profile_id,type,title,payload)
VALUES ('99000000-0000-4000-8000-000000000001','99000000-0000-4000-8000-000000000001','analysis','deletion fixture','{}');
SET ROLE service_role;
INSERT INTO public.oauth_provider_grants(user_id,provider,subject,client_id,token_type,token_ciphertext)
VALUES ('99000000-0000-4000-8000-000000000001','apple','fixture-subject','com.example.test','refresh_token','encrypted-test-fixture');
RESET ROLE;
SET ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM token_ciphertext FROM public.oauth_provider_grants;
    RAISE EXCEPTION 'authenticated client could read OAuth grants';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM public.oauth_provider_grants;
    RAISE EXCEPTION 'authenticated client could alter OAuth grants';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT bazi_profile_count FROM public.users WHERE id='99000000-0000-4000-8000-000000000001') <> 1 THEN
    RAISE EXCEPTION 'profile counter fixture did not run';
  END IF;
  IF has_function_privilege('authenticated','public.delete_user_account_v1(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'account deletion is exposed to authenticated clients';
  END IF;
END $$;
SET ROLE service_role;
DO $$ BEGIN
  IF NOT public.delete_user_account_v1('99000000-0000-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'owned account deletion did not succeed';
  END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM auth.users WHERE id='99000000-0000-4000-8000-000000000001')
    OR EXISTS (SELECT 1 FROM public.users WHERE id='99000000-0000-4000-8000-000000000001')
    OR EXISTS (SELECT 1 FROM public.bazi_profiles WHERE owner_user_id='99000000-0000-4000-8000-000000000001')
    OR EXISTS (SELECT 1 FROM public.history_records WHERE user_id='99000000-0000-4000-8000-000000000001')
    OR EXISTS (SELECT 1 FROM public.oauth_provider_grants WHERE user_id='99000000-0000-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'account deletion left owned data behind';
  END IF;
END $$;
SQL
echo 'PG34/35 account deletion passed: service-role RPC removed Auth, user, profile, history and OAuth grants; client access denied'

"${pg_smoke_psql[@]}" -q -f "$backend_dir/api/tests/generationRecoveryPostgres.sql"
echo 'PG36/37 recovery passed: cooldown, 24h budget, historical-card recovery, fencing, terminal facts, atomic registration'
