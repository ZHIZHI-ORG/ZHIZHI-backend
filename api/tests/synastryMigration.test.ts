import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const migration040 = fs.readFileSync(
  path.resolve(__dirname, '../../supabase/migrations/040_synastry.sql'),
  'utf8',
);
const migration039 = fs.readFileSync(
  path.resolve(__dirname, '../../supabase/migrations/039_monthly_fortune_reports.sql'),
  'utf8',
);

function extractFunction(source: string, name: string): string {
  const marker = `CREATE OR REPLACE FUNCTION public.${name}(`;
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `Expected function public.${name} to exist in 040_synastry.sql`);
  const end = source.indexOf('\n$$;', start);
  assert.ok(end > start, `Expected function public.${name} to terminate cleanly with $$;`);
  return source.slice(start, end + 4);
}

// 1. Transaction envelope & zero destructive mutations on pre-existing tables
assert.match(migration040, /^-- 040_synastry\.sql[\s\S]*?\bBEGIN;/);
assert.match(migration040, /\bCOMMIT;\s*$/);
assert.doesNotMatch(
  migration040,
  /\b(?:ALTER TABLE|UPDATE|DELETE FROM|DROP TABLE)\s+(?:public\.)?(?:monthly_fortune_artifacts|daily_fortune_artifacts|medium_insight_batches|recommendation_batches|insight_card_details|insight_card_follow_ups|bazi_profiles|users)\b/i,
  '040_synastry.sql must not destructively mutate pre-existing tables from 039 or earlier migrations',
);

// 2. All 4 synastry tables exist with strict CHECK constraints & UNIQUE cache keys
const createdTables = [...migration040.matchAll(/CREATE TABLE IF NOT EXISTS public\.(\w+)/g)].map(
  (m) => m[1],
);
assert.deepEqual(createdTables, [
  'synastry_partner_slots',
  'synastry_reports',
  'synastry_monthly_windows',
  'synastry_follow_ups',
]);

// Partner slots invariants: 1st partner free, anti-delete-farming partial unique index
assert.match(migration040, /CONSTRAINT synastry_partner_slots_unique_user_partner UNIQUE \(user_id, partner_profile_id\)/);
assert.match(migration040, /CONSTRAINT synastry_partner_slots_unique_user_slot_index UNIQUE \(user_id, slot_index\)/);
assert.match(migration040, /CREATE UNIQUE INDEX IF NOT EXISTS idx_synastry_single_free_slot\s+ON public\.synastry_partner_slots \(user_id\)\s+WHERE is_free_slot = true;/);

// Reports / Monthly / Follow-Ups: recoverable 3-state machine (NO terminal 'failed'), distinct profiles, 5 contexts
for (const table of ['synastry_reports', 'synastry_monthly_windows', 'synastry_follow_ups']) {
  const tableStart = migration040.indexOf(`CREATE TABLE IF NOT EXISTS public.${table}`);
  const tableEnd = migration040.indexOf(');', tableStart);
  assert.ok(tableStart >= 0 && tableEnd > tableStart, `${table} DDL must be present`);
  const tableDdl = migration040.slice(tableStart, tableEnd + 2);

  assert.match(
    tableDdl,
    /context TEXT NOT NULL CHECK \(context IN \('crush', 'dating', 'marriage', 'business', 'close_friend'\)\)/,
    `${table} must constrain all 5 synastry contexts`,
  );
  assert.match(
    tableDdl,
    /source_locale TEXT NOT NULL DEFAULT 'zh-Hans' CHECK \(source_locale IN \('zh-Hans', 'en'\)\)/,
    `${table} must constrain source_locale to zh-Hans | en`,
  );
  assert.match(
    tableDdl,
    /status TEXT NOT NULL CHECK \(status IN \('generating', 'retry_wait', 'ready'\)\)/,
    `${table} must use recoverable 3-state lease machine with NO terminal failed state`,
  );
  assert.match(
    tableDdl,
    /CHECK \(self_profile_id <> partner_profile_id\)/,
    `${table} must forbid self_profile_id = partner_profile_id`,
  );
  assert.match(
    tableDdl,
    /_status_shape CHECK/,
    `${table} must enforce strict status column shape invariant`,
  );
}

assert.match(
  migration040,
  /CONSTRAINT synastry_reports_unique_identity UNIQUE \(user_id, self_profile_id, partner_profile_id, context, input_hash\)/,
);
assert.match(
  migration040,
  /CONSTRAINT synastry_monthly_windows_unique_identity UNIQUE \(user_id, self_profile_id, partner_profile_id, context, liuyue_key, input_hash\)/,
);
assert.match(
  migration040,
  /CONSTRAINT synastry_follow_ups_unique_client_request UNIQUE \(user_id, client_request_id\)/,
);
assert.match(
  migration040,
  /suggested_index SMALLINT CHECK \(suggested_index IS NULL OR suggested_index IN \(0, 1\)\)/,
);
assert.match(
  migration040,
  /question TEXT NOT NULL CHECK \(char_length\(btrim\(question\)\) BETWEEN 2 AND 240\)/,
);

// 3. BEFORE UPDATE READY-immutability triggers on all 4 tables
const expectedTriggers: Array<[string, string]> = [
  ['protect_synastry_partner_slot_identity', 'synastry_partner_slots'],
  ['protect_ready_synastry_report', 'synastry_reports'],
  ['protect_ready_synastry_monthly_window', 'synastry_monthly_windows'],
  ['protect_ready_synastry_follow_up', 'synastry_follow_ups'],
];
for (const [fnName, tableName] of expectedTriggers) {
  const fnSql = extractFunction(migration040, fnName);
  assert.match(fnSql, /RETURNS TRIGGER/);
  assert.match(fnSql, /SET search_path = public, pg_temp/);
  assert.match(
    migration040,
    new RegExp(
      `CREATE TRIGGER ${fnName}_trigger\\s+BEFORE UPDATE ON public\\.${tableName}\\s+FOR EACH ROW\\s+EXECUTE FUNCTION public\\.${fnName}\\(\\);`,
    ),
    `Expected BEFORE UPDATE trigger for ${tableName}`,
  );
}

// 4. RLS SELECT-own + REVOKE ALL / GRANT service_role hygiene on all 4 tables
for (const table of createdTables) {
  assert.match(
    migration040,
    new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY;`),
    `${table} must enable RLS`,
  );
  assert.match(
    migration040,
    new RegExp(
      `CREATE POLICY ${table}_select_own\\s+ON public\\.${table}\\s+FOR SELECT\\s+TO authenticated\\s+USING \\(auth\\.uid\\(\\) = user_id\\);`,
    ),
    `${table} must expose authenticated SELECT-own policy only`,
  );
  assert.match(
    migration040,
    new RegExp(`REVOKE ALL ON TABLE public\\.${table} FROM PUBLIC, anon, authenticated;`),
    `${table} must revoke raw table privileges from PUBLIC, anon, authenticated`,
  );
  assert.match(
    migration040,
    new RegExp(`GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public\\.${table} TO service_role;`),
    `${table} must grant table privileges to service_role`,
  );
}

// 5. Atomic SECURITY DEFINER RPCs: locks, membership checks, fenced lease updates, REVOKE/GRANT
const slotFn = extractFunction(migration040, 'resolve_synastry_partner_slot');
assert.match(slotFn, /SECURITY DEFINER/);
assert.match(slotFn, /SET search_path = public, extensions, pg_temp/);
assert.match(slotFn, /pg_advisory_xact_lock/);
assert.match(slotFn, /FOR UPDATE/);
assert.match(slotFn, /public\.content_member_until\(p_user_id, COALESCE\(p_allow_sandbox, false\), v_now\)/);
assert.match(slotFn, /AND profile\.is_owner = false/);
assert.match(slotFn, /v_slot\.first_unlocked_as_member/);
assert.match(slotFn, /SYNASTRY_SECOND_PARTNER_LOCKED/);

const claimReportFn = extractFunction(migration040, 'claim_synastry_report');
assert.match(claimReportFn, /SECURITY DEFINER/);
assert.match(claimReportFn, /AND profile\.is_owner = true/);
assert.match(claimReportFn, /AND profile\.is_owner = false/);
assert.match(claimReportFn, /resolve_synastry_partner_slot/);
assert.match(claimReportFn, /pg_advisory_xact_lock/);
assert.match(claimReportFn, /FOR UPDATE/);
assert.match(claimReportFn, /public\.content_member_until/);
assert.match(claimReportFn, /'ready_expired_member'::TEXT/);
assert.match(claimReportFn, /'owner_takeover'::TEXT/);

const finalizeReportFn = extractFunction(migration040, 'finalize_synastry_report');
assert.match(finalizeReportFn, /SECURITY DEFINER/);
assert.match(finalizeReportFn, /AND status = 'generating'/);
assert.match(finalizeReportFn, /AND lease_token = p_lease_token/);
assert.match(finalizeReportFn, /AND lease_epoch = p_lease_epoch/);
assert.match(finalizeReportFn, /AND lease_expires_at > clock_timestamp\(\)/);

const retryReportFn = extractFunction(migration040, 'mark_synastry_report_retry_wait');
assert.match(retryReportFn, /SECURITY DEFINER/);
assert.match(retryReportFn, /SET status = 'retry_wait'/);
assert.match(retryReportFn, /AND lease_token = p_lease_token/);
assert.match(retryReportFn, /AND lease_epoch = p_lease_epoch/);

const claimMonthlyFn = extractFunction(migration040, 'claim_synastry_monthly_window');
assert.match(claimMonthlyFn, /SECURITY DEFINER/);
assert.match(claimMonthlyFn, /AND profile\.is_owner = true/);
assert.match(claimMonthlyFn, /AND profile\.is_owner = false/);
assert.match(claimMonthlyFn, /resolve_synastry_partner_slot/);
assert.match(claimMonthlyFn, /pg_advisory_xact_lock/);
assert.match(claimMonthlyFn, /FOR UPDATE/);
assert.match(claimMonthlyFn, /public\.content_member_until/);
assert.match(claimMonthlyFn, /'ready_expired_member'::TEXT/);

const finalizeMonthlyFn = extractFunction(migration040, 'finalize_synastry_monthly_window');
assert.match(finalizeMonthlyFn, /AND lease_token = p_lease_token/);
assert.match(finalizeMonthlyFn, /AND lease_epoch = p_lease_epoch/);
assert.match(finalizeMonthlyFn, /AND lease_expires_at > clock_timestamp\(\)/);

const retryMonthlyFn = extractFunction(migration040, 'mark_synastry_monthly_window_retry_wait');
assert.match(retryMonthlyFn, /SET status = 'retry_wait'/);
assert.match(retryMonthlyFn, /AND lease_token = p_lease_token/);
assert.match(retryMonthlyFn, /AND lease_epoch = p_lease_epoch/);

const claimFollowUpFn = extractFunction(migration040, 'claim_synastry_follow_up');
assert.match(claimFollowUpFn, /SECURITY DEFINER/);
assert.match(claimFollowUpFn, /AND profile\.is_owner = true/);
assert.match(claimFollowUpFn, /AND profile\.is_owner = false/);
assert.match(claimFollowUpFn, /resolve_synastry_partner_slot/);
assert.match(claimFollowUpFn, /pg_advisory_xact_lock/);
assert.match(claimFollowUpFn, /FOR UPDATE/);
assert.match(claimFollowUpFn, /public\.content_member_until/);
assert.match(claimFollowUpFn, /SYNASTRY_SECOND_PARTNER_LOCKED/);
assert.match(claimFollowUpFn, /SYNASTRY_FOLLOW_UP_LIMIT_REACHED/);
assert.match(claimFollowUpFn, /'rate_limited'::TEXT/);
assert.match(
  claimFollowUpFn,
  /f\.is_free_trial = true\s+AND \(\s+f\.status = 'ready'\s+OR \(f\.status = 'generating' AND f\.lease_expires_at > v_now\)\s+\)/,
  'retry_wait rows must NOT count against free trial follow-up quota',
);

const finalizeFollowUpFn = extractFunction(migration040, 'finalize_synastry_follow_up');
assert.match(finalizeFollowUpFn, /AND lease_token = p_lease_token/);
assert.match(finalizeFollowUpFn, /AND lease_epoch = p_lease_epoch/);
assert.match(finalizeFollowUpFn, /AND lease_expires_at > clock_timestamp\(\)/);

const retryFollowUpFn = extractFunction(migration040, 'mark_synastry_follow_up_retry_wait');
assert.match(retryFollowUpFn, /SET status = 'retry_wait'/);
assert.match(retryFollowUpFn, /AND lease_token = p_lease_token/);
assert.match(retryFollowUpFn, /AND lease_epoch = p_lease_epoch/);

// Check REVOKE ALL & GRANT EXECUTE for all 10 synastry RPCs
for (const rpcSignature of [
  'public.resolve_synastry_partner_slot(UUID, UUID, BOOLEAN)',
  'public.claim_synastry_report(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, INTEGER, INTEGER)',
  'public.finalize_synastry_report(UUID, UUID, UUID, BIGINT, JSONB, JSONB, TEXT, TEXT)',
  'public.mark_synastry_report_retry_wait(UUID, UUID, UUID, BIGINT, INTEGER, TEXT)',
  'public.claim_synastry_monthly_window(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, BOOLEAN, INTEGER, INTEGER)',
  'public.finalize_synastry_monthly_window(UUID, UUID, UUID, BIGINT, JSONB, JSONB, TEXT, TEXT)',
  'public.mark_synastry_monthly_window_retry_wait(UUID, UUID, UUID, BIGINT, INTEGER, TEXT)',
  'public.claim_synastry_follow_up(UUID, UUID, UUID, TEXT, UUID, TEXT, UUID, UUID, SMALLINT, TEXT, BOOLEAN, INTEGER, INTEGER, INTEGER, INTEGER)',
  'public.finalize_synastry_follow_up(UUID, UUID, UUID, BIGINT, JSONB, TEXT, TEXT)',
  'public.mark_synastry_follow_up_retry_wait(UUID, UUID, UUID, BIGINT, INTEGER, TEXT)',
]) {
  assert.ok(
    migration040.includes(rpcSignature),
    `Expected explicit REVOKE/GRANT signature for ${rpcSignature}`,
  );
}
assert.match(migration040, /REVOKE ALL ON FUNCTION[\s\S]*?public\.mark_synastry_follow_up_retry_wait[\s\S]*?FROM PUBLIC, anon, authenticated;/);
assert.match(migration040, /GRANT EXECUTE ON FUNCTION[\s\S]*?public\.mark_synastry_follow_up_retry_wait[\s\S]*?TO service_role;/);

// 6. Compatibility with 039: `get_content_access` preserves all 039 fields and adds 3 synastry flags
const access039 = extractFunction(migration039, 'get_content_access');
const access040 = extractFunction(migration040, 'get_content_access');
for (const preservedField of [
  "'policy_version', 'base_membership_v1'",
  "'home_reading_count'",
  "'home_follow_ups_enabled'",
  "'monthly_fortune_enabled', v_is_member",
  "'product_day'",
  "'reset_at'",
]) {
  assert.ok(access039.includes(preservedField), `039 sanity check: ${preservedField}`);
  assert.ok(access040.includes(preservedField), `040 get_content_access must preserve ${preservedField}`);
}
for (const additiveField of [
  "'synastry_free_partner_limit', 1",
  "'synastry_free_follow_up_limit', 1",
  "'synastry_unlimited_enabled', v_is_member",
]) {
  assert.ok(access040.includes(additiveField), `040 get_content_access must add ${additiveField}`);
}
assert.match(
  migration040,
  /REVOKE ALL ON FUNCTION public\.get_content_access\(uuid, boolean, timestamptz\) FROM PUBLIC, anon, authenticated;/,
);
assert.match(
  migration040,
  /GRANT EXECUTE ON FUNCTION public\.get_content_access\(uuid, boolean, timestamptz\) TO service_role;/,
);

// 7. Compatibility with 038/039: `content_renditions` & `claim_content_rendition` preserve all 6 existing kinds + add 3 synastry kinds
const renditionFn040 = extractFunction(migration040, 'claim_content_rendition');
const expectedSourceKinds = [
  'daily_fortune',
  'medium_batch',
  'recommendation_batch',
  'insight_detail',
  'insight_follow_up',
  'monthly_fortune',
  'synastry_report',
  'synastry_monthly',
  'synastry_follow_up',
];
for (const kind of expectedSourceKinds) {
  assert.ok(
    migration040.includes(`'${kind}'`),
    `040 content_renditions CHECK constraint must allow '${kind}'`,
  );
  assert.ok(
    renditionFn040.includes(`p_source_kind = '${kind}'`),
    `040 claim_content_rendition must look up READY parent for '${kind}'`,
  );
}
assert.match(
  migration040,
  /REVOKE ALL ON FUNCTION public\.claim_content_rendition\(UUID, TEXT, UUID, TEXT, TEXT, INTEGER, INTEGER\)\s+FROM PUBLIC, anon, authenticated;/,
);
assert.match(
  migration040,
  /GRANT EXECUTE ON FUNCTION public\.claim_content_rendition\(UUID, TEXT, UUID, TEXT, TEXT, INTEGER, INTEGER\)\s+TO service_role;/,
);

// 8. Validate lean idempotent cleanup 042_synastry_owner_guard_hotfix.sql (zero duplicated PL/pgSQL)
const migration042 = fs.readFileSync(
  path.resolve(__dirname, '../../supabase/migrations/042_synastry_owner_guard_hotfix.sql'),
  'utf8',
);
assert.match(migration042, /^-- 042_synastry_owner_guard_hotfix\.sql[\s\S]*?\bBEGIN;/);
assert.match(migration042, /\bCOMMIT;\s*$/);
assert.match(migration042, /DELETE FROM public\.synastry_partner_slots AS s\s+USING public\.bazi_profiles AS p\s+WHERE s\.partner_profile_id = p\.id\s+AND p\.is_owner = true;/);
assert.doesNotMatch(migration042, /CREATE OR REPLACE FUNCTION/i);

console.log(
  '✓ 040_synastry.sql & lean 042_synastry_owner_guard_hotfix.sql validated: 4 tables, owner/non-owner guards, immutability triggers, RLS/REVOKE/GRANT hygiene, 10 atomic RPCs, 039-compatible get_content_access & content_renditions',
);
