-- Behavior checks against real PostgreSQL, after the existing source/quota fixtures.
BEGIN;
INSERT INTO auth.users(id,email) VALUES ('90000000-0000-4000-8000-000000000001','recovery@example.com');
INSERT INTO users(id,email) VALUES ('90000000-0000-4000-8000-000000000001','recovery@example.com');
INSERT INTO bazi_profiles(id,owner_user_id,is_owner,name,gender,birth_year,birth_month,birth_day)
VALUES ('90000000-0000-4000-8000-000000000002','90000000-0000-4000-8000-000000000001',true,'recovery','unknown',1990,1,1);
INSERT INTO insight_card_details(id,generation_key,user_id,profile_id,source_type,source_batch_id,source_item_id,
 quota_day,source_item_snapshot_json,selected_fact_snapshot_json,grounding_context_snapshot_json,fact_refs_json,
 status,lease_epoch,attempt_count,next_attempt_at,contract_version,prompt_version,output_schema_version,model_id)
VALUES ('90000000-0000-4000-8000-000000000003',repeat('w',64),'90000000-0000-4000-8000-000000000001',
 '90000000-0000-4000-8000-000000000002','large','90000000-0000-4000-8000-000000000004','card',insight_product_day(),
 '{}','{}','{}','["time:test"]','retry_wait',3,3,clock_timestamp()-interval '1 second',
 'insight_card_content_v2','future-prompt-without-another-migration','insight_card_detail_output_v2','fixture');
CREATE FUNCTION pg_temp.claim_recovery_detail() RETURNS text LANGUAGE plpgsql AS $$
DECLARE result text; BEGIN
 SELECT claim_outcome INTO result FROM claim_insight_card_detail(
 '90000000-0000-4000-8000-000000000001','large','90000000-0000-4000-8000-000000000004','card',repeat('w',64),
 'insight_card_content_v2','future-prompt-without-another-migration','insight_card_detail_output_v2','fixture',150,9);
 RETURN result;
END $$;
DO $$ DECLARE result text; attempts integer; epoch bigint; BEGIN
 result:=pg_temp.claim_recovery_detail();
 IF result<>'owner' THEN RAISE EXCEPTION 'third transient failure did not recover: %',result; END IF;
 SELECT attempt_count,lease_epoch INTO attempts,epoch FROM insight_card_details WHERE id='90000000-0000-4000-8000-000000000003';
 IF attempts<>4 OR epoch<>4 THEN RAISE EXCEPTION 'wrong attempt/fence increment'; END IF;
 IF pg_temp.claim_recovery_detail()<>'join' THEN RAISE EXCEPTION 'concurrent caller did not join'; END IF;
 UPDATE insight_card_details SET status='retry_wait',lease_token=NULL,lease_expires_at=NULL,attempt_count=9,
  next_attempt_at=clock_timestamp()-interval '1 second' WHERE id='90000000-0000-4000-8000-000000000003';
 IF pg_temp.claim_recovery_detail()<>'wait' THEN RAISE EXCEPTION '24h budget was bypassed'; END IF;
 UPDATE insight_card_details SET attempt_window_started_at=clock_timestamp()-interval '25 hours',
  next_attempt_at=clock_timestamp()-interval '1 second' WHERE id='90000000-0000-4000-8000-000000000003';
 IF pg_temp.claim_recovery_detail()<>'owner' THEN RAISE EXCEPTION 'same historical card did not recover after window'; END IF;
 SELECT attempt_count,lease_epoch INTO attempts,epoch FROM insight_card_details WHERE id='90000000-0000-4000-8000-000000000003';
 IF attempts<>1 OR epoch<>5 THEN RAISE EXCEPTION 'window reset incorrectly reset fencing epoch'; END IF;
 UPDATE insight_card_details SET status='failed',lease_token=NULL,lease_expires_at=NULL,next_attempt_at=NULL,last_error_code='SOURCE_FACTS_INCOMPLETE'
 WHERE id='90000000-0000-4000-8000-000000000003';
 IF pg_temp.claim_recovery_detail()<>'failed' THEN RAISE EXCEPTION 'deterministic source failure was retried'; END IF;
END $$;

INSERT INTO medium_insight_batches SELECT (jsonb_populate_record(NULL::medium_insight_batches,
 to_jsonb(source) || jsonb_build_object('id','90000000-0000-4000-8000-000000000005','generation_key',repeat('m',64),
 'user_id','90000000-0000-4000-8000-000000000001','profile_id','90000000-0000-4000-8000-000000000002',
 'profile_updated_at',(SELECT updated_at FROM bazi_profiles WHERE id='90000000-0000-4000-8000-000000000002'),
 'status','retry_wait','lease_token',NULL,'lease_expires_at',NULL,'ready_at',NULL,'cards_json',NULL,
 'attempt_count',3,'lease_epoch',3,'batch_revision',0,'supersedes_batch_id',NULL,'next_attempt_at',clock_timestamp()-interval '1 second'))).*
 FROM medium_insight_batches source WHERE status='ready' LIMIT 1;
CREATE FUNCTION pg_temp.claim_recovery_medium() RETURNS text LANGUAGE plpgsql AS $$
DECLARE r medium_insight_batches; result text; BEGIN
 SELECT * INTO r FROM medium_insight_batches WHERE id='90000000-0000-4000-8000-000000000005';
 SELECT claim_outcome INTO result FROM claim_medium_insight_batch_v2(r.user_id,r.profile_id,r.effective_date,r.profile_updated_at,
 r.fact_hash,r.fact_snapshot_json,r.soft_context_snapshot_json,r.generation_timezone,r.source_boundary_at,
 r.contract_version,r.fact_projection_version,r.context_projection_version,r.generator_version,r.prompt_version,r.output_schema_version,150,20,9);
 RETURN result; END $$;
DO $$ BEGIN
 IF pg_temp.claim_recovery_medium()<>'owner' THEN RAISE EXCEPTION 'medium third-attempt recovery failed'; END IF;
 UPDATE medium_insight_batches SET status='retry_wait',lease_token=NULL,lease_expires_at=NULL,attempt_count=9,next_attempt_at=clock_timestamp()-interval '1 second'
 WHERE id='90000000-0000-4000-8000-000000000005';
 IF pg_temp.claim_recovery_medium()<>'wait' THEN RAISE EXCEPTION 'medium budget bypass'; END IF;
END $$;

INSERT INTO recommendation_batches(id,generation_key,user_id,profile_id,effective_date,profile_revision_hash,profile_updated_at,
 generation_timezone,input_hash,valid_until,status,attempt_count,lease_epoch,next_attempt_at)
SELECT '90000000-0000-4000-8000-000000000006','recovery-recommendation',owner_user_id,id,insight_product_day(),repeat('r',64),updated_at,
 'Asia/Hong_Kong',repeat('i',64),clock_timestamp()+interval '1 day','retry_wait',3,3,clock_timestamp()-interval '1 second'
FROM bazi_profiles WHERE id='90000000-0000-4000-8000-000000000002';
CREATE FUNCTION pg_temp.claim_recovery_recommendation() RETURNS text LANGUAGE plpgsql AS $$
DECLARE r recommendation_batches; result text; BEGIN
 SELECT * INTO r FROM recommendation_batches WHERE id='90000000-0000-4000-8000-000000000006';
 SELECT claim_outcome INTO result FROM claim_recommendation_batch(r.generation_key,r.user_id,r.profile_id,NULL,r.effective_date,
 r.profile_revision_hash,r.profile_updated_at,r.generation_timezone,r.input_hash,r.valid_until,150,20,6,9,100);
 RETURN result; END $$;
DO $$ BEGIN
 IF pg_temp.claim_recovery_recommendation()<>'owner' THEN RAISE EXCEPTION 'recommendation third-attempt recovery failed'; END IF;
 UPDATE recommendation_batches SET status='retry_wait',lease_token=NULL,lease_expires_at=NULL,attempt_count=9,next_attempt_at=clock_timestamp()-interval '1 second'
 WHERE id='90000000-0000-4000-8000-000000000006';
 IF pg_temp.claim_recovery_recommendation()<>'wait' THEN RAISE EXCEPTION 'recommendation budget bypass'; END IF;
END $$;

INSERT INTO insight_card_details SELECT (jsonb_populate_record(NULL::insight_card_details,
 to_jsonb(d) || jsonb_build_object('id','90000000-0000-4000-8000-000000000007','generation_key',repeat('j',64),
 'source_item_id','handoff','last_error_code','INVALID_PARAGRAPHS','updated_at',clock_timestamp()))).*
FROM insight_card_details d WHERE id='90000000-0000-4000-8000-000000000003';
\ir ../../supabase/maintenance/recover_generation_handoff.sql
DO $$ BEGIN
 IF (SELECT status FROM insight_card_details WHERE id='90000000-0000-4000-8000-000000000007')<>'retry_wait' THEN
  RAISE EXCEPTION 'handoff transient failure not recovered'; END IF;
 IF (SELECT lease_epoch FROM insight_card_details WHERE id='90000000-0000-4000-8000-000000000007')<>5 THEN
  RAISE EXCEPTION 'handoff recovery changed the fencing epoch'; END IF;
 IF (SELECT status FROM insight_card_details WHERE id='90000000-0000-4000-8000-000000000003')<>'failed' THEN
  RAISE EXCEPTION 'handoff cleanup retried deterministic facts'; END IF;
END $$;

INSERT INTO auth.users(id,email) VALUES ('91000000-0000-4000-8000-000000000001','registration@example.com'),('91000000-0000-4000-8000-000000000002','registration2@example.com');
INSERT INTO invite_codes(id,code,max_uses) VALUES('91000000-0000-4000-8000-000000000003','ATOMIC-REGISTRATION',1);
DO $$ BEGIN
 PERFORM create_business_user('91000000-0000-4000-8000-000000000001','registration@example.com',NULL,true,'91000000-0000-4000-8000-000000000003');
 BEGIN
  PERFORM create_business_user('91000000-0000-4000-8000-000000000002','registration2@example.com',NULL,true,'91000000-0000-4000-8000-000000000003');
  RAISE EXCEPTION 'exhausted invite succeeded';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 IF EXISTS(SELECT 1 FROM users WHERE id='91000000-0000-4000-8000-000000000002') THEN RAISE EXCEPTION 'failed registration left active business row'; END IF;
 IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id='91000000-0000-4000-8000-000000000002') THEN RAISE EXCEPTION 'failed registration deleted Auth identity'; END IF;
 IF (SELECT used_count FROM invite_codes WHERE id='91000000-0000-4000-8000-000000000003')<>1 THEN RAISE EXCEPTION 'invite usage count mismatch'; END IF;
 IF (SELECT count(*) FROM invite_usages WHERE invite_code_id='91000000-0000-4000-8000-000000000003')<>1 THEN RAISE EXCEPTION 'invite attribution mismatch'; END IF;
 IF has_function_privilege('authenticated','create_business_user(uuid,text,text,boolean,uuid)','EXECUTE') THEN RAISE EXCEPTION 'client can bypass registration'; END IF;
END $$;
-- Friend invites use this week's usage, not their lifetime counter.
INSERT INTO invite_codes(id,code,created_by,max_uses,used_count)
VALUES('91000000-0000-4000-8000-000000000004','WEEKLY-REGISTRATION','90000000-0000-4000-8000-000000000001',5,8);
DO $$ BEGIN
 PERFORM create_business_user('91000000-0000-4000-8000-000000000002','registration2@example.com',NULL,true,'91000000-0000-4000-8000-000000000004');
 IF (SELECT used_count FROM invite_codes WHERE id='91000000-0000-4000-8000-000000000004')<>9 THEN RAISE EXCEPTION 'weekly invite registration lost its lifetime count'; END IF;
END $$;
ROLLBACK;
