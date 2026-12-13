#!/usr/bin/env bash

set -euo pipefail

backend_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
initdb_bin="${INITDB_BIN:-/opt/homebrew/bin/initdb}"
pg_ctl_bin="${PG_CTL_BIN:-/opt/homebrew/bin/pg_ctl}"
psql_bin="${PSQL_BIN:-/opt/homebrew/bin/psql}"
pg_smoke_port="${INSIGHT_LEASE_COMMIT_PG_PORT:-55449}"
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
  "${pg_smoke_psql[@]}" -q -f "$migration_file" >/dev/null
done

"${pg_smoke_psql[@]}" -q <<'SQL'
INSERT INTO auth.users(id,email) VALUES('10000000-0000-4000-8000-000000000001','lease-commit@example.com');
INSERT INTO users(id,email) VALUES('10000000-0000-4000-8000-000000000001','lease-commit@example.com');
INSERT INTO bazi_profiles(id,owner_user_id,is_owner,name,gender,birth_year,birth_month,birth_day)
VALUES('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',true,'lease-commit','unknown',1990,1,1);
INSERT INTO insight_card_details(id,generation_key,user_id,profile_id,source_type,source_batch_id,source_item_id,
 quota_day,source_item_snapshot_json,selected_fact_snapshot_json,grounding_context_snapshot_json,fact_refs_json,
 status,lease_token,lease_expires_at,next_attempt_at,contract_version,prompt_version,output_schema_version,model_id)
SELECT id,repeat(key,64),'10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',
 'large','30000000-0000-4000-8000-000000000001',key,insight_product_day(),
 '{"question":"finalize fixture","preview":"preview","event_hypothesis":{"fact_refs":["time:test"]}}',
 '{}','{}','["time:test"]',status,
 CASE WHEN key='a' THEN '50000000-0000-4000-8000-000000000001'::uuid ELSE NULL END,
 CASE WHEN key='a' THEN clock_timestamp()+interval '2 seconds' ELSE NULL END,
 CASE WHEN key='b' THEN clock_timestamp()-interval '1 second' ELSE NULL END,
 'insight_card_content_v2','insight_large_detail_prompt_v6','insight_card_detail_output_v2','lease-fixture'
FROM (VALUES ('40000000-0000-4000-8000-000000000001'::uuid,'a','generating'),
 ('40000000-0000-4000-8000-000000000002'::uuid,'b','retry_wait')) fixtures(id,key,status);
-- V2 grants two large details per seven days. Consume one before racing for the last.
INSERT INTO insight_card_details(generation_key,user_id,profile_id,source_type,source_batch_id,source_item_id,
 quota_day,source_item_snapshot_json,selected_fact_snapshot_json,grounding_context_snapshot_json,fact_refs_json,
 status,detail_json,generation_metrics_json,ready_at,contract_version,prompt_version,output_schema_version,model_id)
SELECT repeat('c',64),user_id,profile_id,source_type,source_batch_id,'already-read',
 quota_day,source_item_snapshot_json,selected_fact_snapshot_json,grounding_context_snapshot_json,fact_refs_json,
 'ready','{"body":"already read"}','{}',clock_timestamp(),contract_version,prompt_version,output_schema_version,model_id
FROM insight_card_details WHERE generation_key=repeat('a',64);
CREATE FUNCTION lease_commit_competing_claim() RETURNS text LANGUAGE plpgsql AS $$
DECLARE outcome text; BEGIN
 SELECT claim_outcome INTO outcome FROM claim_insight_card_detail(
 '10000000-0000-4000-8000-000000000001','large','30000000-0000-4000-8000-000000000001','b',repeat('b',64),
 'insight_card_content_v2','insight_large_detail_prompt_v6','insight_card_detail_output_v2','lease-fixture',150,3);
 RETURN outcome;
EXCEPTION WHEN SQLSTATE 'P4291' THEN RETURN 'quota'; END $$;
SQL

# UPDATE succeeds while the lease is live, but deliberately hold its transaction
# open past expiration. This is a test-only delay, not a production wait/queue.
"${pg_smoke_psql[@]}" -Atq > "$pg_smoke_root/finalize-result" <<SQL &
BEGIN;
SELECT finalize_insight_card_detail('40000000-0000-4000-8000-000000000001',
 '10000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001',1,
 '{"title":"finalize fixture","preview":"preview","body":"immutable successful body","fact_refs":["time:test"],"suggested_follow_ups":["第一个问题应该怎么做？","第二个问题该如何验证？"],"follow_ups":[]}',
 'lease-fixture','{"provider_calls":1}');
\! touch "$pg_smoke_root/finalized-before-commit"
SELECT pg_sleep(3);
COMMIT;
SQL
finalize_pid=$!

for attempt in $(seq 1 60); do
  if [[ -f "$pg_smoke_root/finalized-before-commit" ]]; then break; fi
  sleep 0.05
done
if [[ ! -f "$pg_smoke_root/finalized-before-commit" ]]; then echo "finalize marker missing" >&2; exit 1; fi
for attempt in $(seq 1 60); do
  expired="$("${pg_smoke_psql[@]}" -Atq -c "SELECT lease_expires_at <= clock_timestamp() FROM insight_card_details WHERE id='40000000-0000-4000-8000-000000000001';")"
  if [[ "$expired" == "t" ]]; then break; fi
  sleep 0.05
done
if [[ "$expired" != "t" ]]; then echo "did not observe the expired uncommitted row" >&2; exit 1; fi
# At this exact point MVCC readers still see A as generating with an expired lease.
competing_result="$("${pg_smoke_psql[@]}" -Atq -c 'SELECT lease_commit_competing_claim();')"
wait "$finalize_pid"
if [[ "$(head -1 "$pg_smoke_root/finalize-result")" != 't' ]]; then echo "initial finalize failed" >&2; exit 1; fi
access_result="$("${pg_smoke_psql[@]}" -Atq -c "SELECT get_content_access('10000000-0000-4000-8000-000000000001')->'large';")"
echo "lease-boundary competing claim=$competing_result access=$access_result"
if [[ "$competing_result" != 'quota' ]]; then echo "FAIL: lease expiration released an uncommitted successful allowance" >&2; exit 1; fi
invariant="$("${pg_smoke_psql[@]}" -Atq -c "SELECT get_content_access('10000000-0000-4000-8000-000000000001')#>>'{large,used}'='2' AND get_content_access('10000000-0000-4000-8000-000000000001')#>>'{large,reserved}'='0';")"
if [[ "$invariant" != 't' ]]; then echo "FAIL: used/reserved invariant" >&2; exit 1; fi
echo 'V2 lease boundary delayed-COMMIT race passed: READY commit and new admission are serialized'
