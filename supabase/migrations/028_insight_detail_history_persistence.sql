-- Backfill replayable History records for existing V2 daily-fortune artifacts
-- and insight details. Future READY writes are performed best-effort by the
-- services so a History outage can never roll back generated content.
BEGIN;

DROP TRIGGER IF EXISTS persist_ready_insight_detail_history_trigger
  ON insight_card_details;
DROP FUNCTION IF EXISTS persist_ready_insight_detail_history();

INSERT INTO history_records (
  user_id,
  bazi_profile_id,
  type,
  category,
  title,
  subtitle,
  summary,
  source_date,
  payload,
  occurred_at,
  dedupe_key
)
SELECT
  detail.user_id,
  detail.profile_id,
  'analysis',
  COALESCE(
    detail.source_item_snapshot_json#>>'{content_profile,domain}',
    detail.source_item_snapshot_json->>'domain',
    detail.source_item_snapshot_json->>'category',
    (
      SELECT domain_row->>'domain'
      FROM medium_insight_batches AS medium,
        jsonb_array_elements(medium.cards_json->'domains') AS domain_row,
        jsonb_array_elements(domain_row->'cards') AS card
      WHERE detail.source_type = 'medium'
        AND medium.id = detail.source_batch_id
        AND card->>'content_id' = detail.source_item_id
      LIMIT 1
    ),
    detail.source_type
  ),
  left(detail.detail_json->>'title', 200),
  detail.detail_json->>'preview',
  detail.detail_json->>'preview',
  detail.quota_day,
  jsonb_build_object(
    'schema_version', 2,
    'source_type', 'insight_detail_v2',
    'detail_id', detail.id,
    'question', jsonb_build_object('text', detail.detail_json->>'title'),
    'answer', detail.detail_json->>'body',
    'detail_preview', jsonb_build_object(
      'golden_sentence', detail.detail_json->>'preview',
      'detailed_content', detail.detail_json->>'body'
    ),
    'follow_up_questions', COALESCE(
      detail.detail_json->'suggested_follow_ups',
      '[]'::jsonb
    ),
    'insight_detail', detail.detail_json || jsonb_build_object(
      'detail_id', detail.id,
      'source_type', detail.source_type,
      'source_batch_id', detail.source_batch_id,
      'source_item_id', detail.source_item_id,
      'follow_ups', '[]'::jsonb
    ),
    'archive_content', jsonb_build_object(
      'kind', 'insight_detail_v2',
      'title', detail.detail_json->>'title',
      'preview', detail.detail_json->>'preview',
      'body', detail.detail_json->>'body',
      'follow_ups', '[]'::jsonb
    )
  ),
  COALESCE(detail.ready_at, detail.updated_at, clock_timestamp()),
  'insight-detail:' || detail.id::text
FROM insight_card_details AS detail
WHERE detail.status = 'ready'
  AND detail.detail_json IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM history_records AS existing
    WHERE existing.user_id = detail.user_id
      AND existing.dedupe_key = 'insight-detail:' || detail.id::text
  )
ON CONFLICT DO NOTHING;

INSERT INTO history_records (
  user_id,
  bazi_profile_id,
  type,
  category,
  title,
  summary,
  source_date,
  payload,
  occurred_at,
  dedupe_key
)
SELECT
  artifact.user_id,
  artifact.profile_id,
  'daily_fortune',
  'overall',
  left(artifact.content_json#>>'{overall,headline}', 200),
  artifact.content_json#>>'{overall,body}',
  artifact.effective_date,
  jsonb_build_object(
    'schema_version', 2,
    'source_type', 'daily_fortune_v2',
    'artifact_id', artifact.id,
    'fortune_data', jsonb_build_object(
      'date', artifact.effective_date,
      'day_master_card', jsonb_build_object(
        'title', artifact.content_json#>>'{overall,headline}',
        'tip', artifact.content_json#>>'{overall,body}'
      ),
      'daily_fortune_v2', artifact.content_json
    ),
    'daily_fortune_v2', artifact.content_json,
    'detail_preview', jsonb_build_object(
      'golden_sentence', artifact.content_json#>>'{overall,headline}',
      'detailed_content', artifact.content_json#>>'{overall,body}'
    ),
    'archive_content', jsonb_build_object(
      'kind', 'daily_fortune_v2',
      'title', artifact.content_json#>>'{overall,headline}',
      'preview', artifact.content_json#>>'{overall,body}',
      'body', artifact.content_json#>>'{overall,body}',
      'follow_ups', '[]'::jsonb
    )
  ),
  COALESCE(artifact.ready_at, artifact.created_at, clock_timestamp()),
  'daily-fortune-v2:' || artifact.id::text
FROM daily_fortune_artifacts AS artifact
WHERE artifact.status = 'ready'
  AND artifact.content_json IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM history_records AS existing
    WHERE existing.user_id = artifact.user_id
      AND existing.dedupe_key = 'daily-fortune-v2:' || artifact.id::text
  )
ON CONFLICT DO NOTHING;

COMMIT;
