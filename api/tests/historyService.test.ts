import { accessFixture } from './contentAccessFixture';
import type { HistoryRecord } from '../src/models/HistoryRecord';

const assert = require('node:assert/strict');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || 'test-service-key';

require('../src/services/contentAccessService').getContentAccess = async (userId: string) => accessFixture(userId);
const historyService = require('../src/services/historyService');
const fortuneService = require('../src/services/fortuneService');
const { historyRepository } = require('../src/database/repositories/HistoryRepository');
const { baziProfileRepository } = require('../src/database/repositories/BaziProfileRepository');
const { insightCardContentRepository } = require('../src/database/repositories/InsightCardContentRepository');
const { userInteractionRepository } = require('../src/database/repositories/UserInteractionRepository');
const { supabase } = require('../src/database/supabase');

type AsyncFn = (...args: any[]) => Promise<any>;

const originalHistoryMethods: Record<string, AsyncFn> = {
  listByUser: historyRepository.listByUser.bind(historyRepository),
  findById: historyRepository.findById.bind(historyRepository),
  findByDedupeKey: historyRepository.findByDedupeKey.bind(historyRepository),
  findAnyByDedupeKey: historyRepository.findAnyByDedupeKey.bind(historyRepository),
  create: historyRepository.create.bind(historyRepository),
  setFavorite: historyRepository.setFavorite.bind(historyRepository),
  softDelete: historyRepository.softDelete.bind(historyRepository),
};

const originalBaziFindById = baziProfileRepository.findById.bind(baziProfileRepository);
const originalFindReadyConversation = insightCardContentRepository.findReadyConversation.bind(insightCardContentRepository);
const originalFindReadyHistorySources = insightCardContentRepository.findReadyHistorySources.bind(insightCardContentRepository);
const originalUserInteractionWeights = userInteractionRepository.getCategoryWeights.bind(userInteractionRepository);
const originalSupabaseFrom = supabase.from.bind(supabase);

function restoreMocks(): void {
  for (const [name, fn] of Object.entries(originalHistoryMethods)) {
    historyRepository[name] = fn;
  }
  baziProfileRepository.findById = originalBaziFindById;
  insightCardContentRepository.findReadyConversation = originalFindReadyConversation;
  insightCardContentRepository.findReadyHistorySources = originalFindReadyHistorySources;
  userInteractionRepository.getCategoryWeights = originalUserInteractionWeights;
  supabase.from = originalSupabaseFrom;
}

function sampleRecord(overrides: Partial<HistoryRecord> = {}): HistoryRecord {
  return {
    id: 'history-1',
    user_id: 'user-1',
    bazi_profile_id: 'bazi-1',
    type: 'analysis',
    category: 'career',
    title: '事业发展',
    subtitle: null,
    summary: '今日适合收束方案。',
    source_date: '2026-05-03',
    payload: {
      schema_version: 1,
      detail_preview: {
        golden_sentence: '收束生金',
        detailed_content: '今日适合把方案细节补齐。',
      },
    },
    thumbnail_key: null,
    is_favorited: false,
    occurred_at: '2026-05-03T08:30:00Z',
    created_at: '2026-05-03T08:30:00Z',
    updated_at: '2026-05-03T08:30:00Z',
    deleted_at: null,
    dedupe_key: 'analysis:bazi-1:2026-05-03:career',
    ...overrides,
  };
}

async function run(name: string, fn: () => Promise<void>): Promise<void> {
  restoreMocks();
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (error) {
    console.error(`✗ ${name}`);
    throw error;
  }
}

async function main(): Promise<void> {
  await run('list validates filters and returns preview-only items', async () => {
    let capturedQuery: any;
    historyRepository.listByUser = async (userId: string, query: any) => {
      assert.equal(userId, 'user-1');
      capturedQuery = query;
      return { items: [sampleRecord()], total: 1 };
    };

    const result = await historyService.listHistoryRecords('user-1', {
      page: '2',
      page_size: '10',
      type: 'analysis',
      favorited: 'false',
      date_from: '2026-05-01',
      date_to: '2026-05-03',
    });

    assert.deepEqual(capturedQuery, {
      page: 2,
      page_size: 10,
      type: 'analysis',
      favorited: false,
      date_from: '2026-05-01',
      date_to: '2026-05-03',
    });
    assert.equal(result.total_pages, 1);
    assert.equal(result.items[0].detail_preview.golden_sentence, '收束生金');
    assert.equal(Object.prototype.hasOwnProperty.call(result.items[0], 'payload'), false);
  });

  await run('free accounts can list and open legacy daily history without generated follow-ups', async () => {
    const accessService = require('../src/services/contentAccessService');
    const previousGetAccess = accessService.getContentAccess;
    accessService.getContentAccess = async (userId: string) => accessFixture(userId, false);
    const content = {
      overall: { headline: 'Saved overall', body: 'Saved overall body' },
      selected_scenes: ['career', 'love'].map(scene => ({ scene, headline: scene, items: [
        { kind: 'attention', title: 'Saved first', body: 'First saved body' },
        { kind: 'possible_event', title: 'Saved second', body: 'Second saved body' },
      ] })),
    };
    const legacy = sampleRecord({ id: 'old-daily', type: 'daily_fortune', payload: {
      source_type: 'daily_fortune_v2', daily_fortune_v2: content,
    } });
    const stored = JSON.stringify(legacy);
    historyRepository.listByUser = async () => ({ items: [sampleRecord(), legacy], total: 2 });
    historyRepository.findById = async () => legacy;
    try {
      const list = await historyService.listHistoryRecords('user-1', { page_size: 50 });
      assert.equal(list.total, 2);
      assert.deepEqual(list.items.map((item: any) => item.id), ['history-1', 'old-daily']);
      assert.equal(list.items[1].detail_preview.detailed_content, 'Saved overall body');
      const detail = await historyService.getHistoryRecord('user-1', 'old-daily');
      assert.deepEqual(detail.payload.daily_fortune_v2.overall.follow_up_questions, []);
      assert.ok(detail.payload.archive_content.body.includes('First saved body'));
      assert.equal(JSON.stringify(legacy), stored);
    } finally {
      accessService.getContentAccess = previousGetAccess;
    }
  });

  await run('list rejects invalid query values', async () => {
    await assert.rejects(
      () => historyService.listHistoryRecords('user-1', { favorited: 'maybe' }),
      /favorited 必须是 true 或 false/,
    );
    await assert.rejects(
      () => historyService.listHistoryRecords('user-1', { date_from: '2026/05/03' }),
      /date_from 必须是 YYYY-MM-DD 格式/,
    );
    await assert.rejects(
      () => historyService.listHistoryRecords('user-1', {
        date_from: '2026-05-04',
        date_to: '2026-05-03',
      }),
      /date_from 不能晚于 date_to/,
    );
  });

  await run('list projects existing V2 source types and resolves original images once per page', async () => {
    const detailIds = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
    const items = ['large', 'medium', 'large'].map((sourceType, index) => sampleRecord({
      id: `history-${index}`,
      source_date: '2026-10-07',
      payload: {
        schema_version: 2, source_type: 'insight_detail_v2',
        detail_preview: { golden_sentence: '原预览', detailed_content: '原正文', source_type: 'invalid' },
        insight_detail: {
          detail_id: detailIds[index % 2], source_type: sourceType,
          source_batch_id: `batch-${index % 2}`, source_item_id: `card-${index % 2}`,
        },
      },
    }));
    const before = JSON.stringify(items);
    historyRepository.listByUser = async () => ({ items, total: 60 });
    let calls = 0;
    insightCardContentRepository.findReadyHistorySources = async (userId: string, ids: string[]) => {
      calls += 1;
      assert.equal(userId, 'user-1');
      assert.deepEqual(ids, detailIds);
      return detailIds.map((id, index) => ({
        id, source_type: index === 0 ? 'large' : 'medium', source_batch_id: `batch-${index}`,
        source_item_id: `card-${index}`, effective_date: '2026-10-05',
      }));
    };

    const result = await historyService.listHistoryRecords('user-1', {});
    assert.equal(calls, 1);
    assert.equal(result.total, 60);
    assert.equal(result.total_pages, 3);
    assert.deepEqual(result.items.map((item: any) => item.type), ['analysis', 'analysis', 'analysis']);
    assert.deepEqual(result.items.map((item: any) => item.detail_preview), [
      { golden_sentence: '原预览', detailed_content: '原正文', source_type: 'large', image_rotation_key: '2026-10-05|card-0' },
      { golden_sentence: '原预览', detailed_content: '原正文', source_type: 'medium', image_rotation_key: '2026-10-05|card-1' },
      { golden_sentence: '原预览', detailed_content: '原正文', source_type: 'large', image_rotation_key: '2026-10-05|card-0' },
    ]);
    assert.equal(JSON.stringify(items), before, 'List projection must not rewrite stored history.');
  });

  await run('list uses valid frozen metadata without querying detail rows', async () => {
    historyRepository.listByUser = async () => ({
      items: [sampleRecord({ payload: {
        schema_version: 2, source_type: 'insight_detail_v2',
        detail_preview: { golden_sentence: '原预览', detailed_content: '原正文', source_type: 'large', image_rotation_key: '2026-10-05|card-1' },
        insight_detail: { source_type: 'large', source_item_id: 'card-1' },
      } })], total: 1,
    });
    let calls = 0;
    insightCardContentRepository.findReadyHistorySources = async () => { calls += 1; return []; };
    const result = await historyService.listHistoryRecords('user-1', {});
    assert.equal(calls, 0);
    assert.equal(result.items[0].detail_preview.image_rotation_key, '2026-10-05|card-1');
  });

  await run('list omits unsupported or malformed source metadata without guessing from category or date', async () => {
    const payloads = [
      { detail_preview: { source_type: 'large', image_rotation_key: '2026-10-05|card-1' } },
      { insight_detail: { source_type: 'unknown', source_item_id: 'card-1' } },
      { insight_detail: { source_type: 'medium', source_item_id: 'card-1', detail_id: 'invalid-id', source_batch_id: 'batch-1' } },
      { detail_preview: { image_rotation_key: '2026-02-30|card-1' }, insight_detail: { source_type: 'large', source_item_id: 'card-1' } },
      { detail_preview: { image_rotation_key: '2026-10-05|different-card' }, insight_detail: { source_type: 'large', source_item_id: 'card-1' } },
    ];
    historyRepository.listByUser = async () => ({
      items: payloads.map((payload, index) => sampleRecord({
        id: `history-${index}`, payload: { schema_version: 2, source_type: 'insight_detail_v2', ...payload },
      })), total: payloads.length,
    });
    let calls = 0;
    insightCardContentRepository.findReadyHistorySources = async () => { calls += 1; return []; };
    const result = await historyService.listHistoryRecords('user-1', {});
    assert.equal(calls, 0);
    assert.deepEqual(result.items.map((item: any) => item.detail_preview.source_type), [undefined, undefined, 'medium', 'large', 'large']);
    assert.ok(result.items.every((item: any) => item.detail_preview.image_rotation_key === undefined));
  });

  await run('list requires matching original identity and a real frozen calendar date', async () => {
    const ids = Array.from({ length: 7 }, (_, index) => `${index + 1}1111111-1111-4111-8111-111111111111`);
    historyRepository.listByUser = async () => ({
      items: ids.map(id => sampleRecord({ id, payload: {
        schema_version: 2, source_type: 'insight_detail_v2',
        insight_detail: { detail_id: id, source_type: 'large', source_batch_id: 'batch-1', source_item_id: 'card-1' },
      } })), total: ids.length,
    });
    const invalidSources = [
      { source_type: 'medium' }, { source_batch_id: 'other-batch' }, { source_item_id: 'other-card' },
      { effective_date: '2026-02-30' }, { effective_date: null }, { effective_date: 20261005 },
    ];
    let calls = 0;
    insightCardContentRepository.findReadyHistorySources = async () => {
      calls += 1;
      return invalidSources.map((overrides, index) => ({
        id: ids[index], source_type: 'large', source_batch_id: 'batch-1', source_item_id: 'card-1',
        effective_date: '2026-10-05', ...overrides,
      }));
    };
    const result = await historyService.listHistoryRecords('user-1', {});
    assert.equal(calls, 1);
    assert.ok(result.items.every((item: any) => item.detail_preview.source_type === 'large'));
    assert.ok(result.items.every((item: any) => item.detail_preview.image_rotation_key === undefined));
  });

  await run('optional image lookup failure preserves saved list content and explicit source type', async () => {
    historyRepository.listByUser = async () => ({ items: [sampleRecord({ payload: {
      schema_version: 2, source_type: 'insight_detail_v2',
      detail_preview: { golden_sentence: '原预览', detailed_content: '原正文' },
      insight_detail: {
        detail_id: '11111111-1111-4111-8111-111111111111', source_type: 'large', source_batch_id: 'batch-1', source_item_id: 'card-1',
      },
    } })], total: 1 });
    insightCardContentRepository.findReadyHistorySources = async () => { throw new Error('injected lookup failure'); };
    const originalError = console.error;
    const logs: any[][] = [];
    console.error = (...args: any[]) => { logs.push(args); };
    try {
      const result = await historyService.listHistoryRecords('user-1', {});
      assert.deepEqual(result.items[0].detail_preview, {
        golden_sentence: '原预览', detailed_content: '原正文', source_type: 'large',
      });
      assert.equal(logs.length, 1);
    } finally {
      console.error = originalError;
    }
  });

  await run('history source repository selects only page metadata scoped to the user and READY rows', async () => {
    const calls: any[] = [];
    const sources = [{
      id: 'detail-1', source_type: 'large', source_batch_id: 'batch-1', source_item_id: 'card-1', effective_date: '2026-10-05',
    }];
    const builder = {
      select(value: string) { calls.push(['select', value]); return this; },
      eq(field: string, value: string) { calls.push(['eq', field, value]); return this; },
      async in(field: string, value: string[]) { calls.push(['in', field, value]); return { data: sources, error: null }; },
    };
    supabase.from = (table: string) => { calls.push(['from', table]); return builder; };
    assert.deepEqual(await originalFindReadyHistorySources('user-1', []), []);
    assert.equal(calls.length, 0);
    assert.deepEqual(await originalFindReadyHistorySources('user-1', ['detail-1']), sources);
    assert.deepEqual(calls, [
      ['from', 'insight_card_details'],
      ['select', 'id,source_type,source_batch_id,source_item_id,effective_date:selected_fact_snapshot_json->>effective_date'],
      ['eq', 'user_id', 'user-1'], ['eq', 'status', 'ready'], ['in', 'id', ['detail-1']],
    ]);
  });

  await run('create trims title, enforces bazi ownership, and normalizes schema version', async () => {
    baziProfileRepository.findById = async (id: string) => ({
      id,
      owner_user_id: 'user-1',
    });
    let createdInput: any;
    historyRepository.create = async (userId: string, input: any) => {
      assert.equal(userId, 'user-1');
      createdInput = input;
      return sampleRecord({
        id: 'created-1',
        title: input.title,
        payload: input.payload,
        created_at: '2026-05-03T09:00:00Z',
      });
    };

    const result = await historyService.createHistoryRecord('user-1', {
      type: 'analysis',
      title: '  事业发展  ',
      source_date: '2026-05-03',
      bazi_profile_id: 'bazi-1',
      payload: { schema_version: 0, card: {} },
    });

    assert.equal(result.id, 'created-1');
    assert.equal(createdInput.title, '事业发展');
    assert.equal(createdInput.payload.schema_version, 1);
  });

  await run('create rejects records for another user bazi profile', async () => {
    baziProfileRepository.findById = async (id: string) => ({
      id,
      owner_user_id: 'user-2',
    });

    await assert.rejects(
      () => historyService.createHistoryRecord('user-1', {
        type: 'analysis',
        title: '事业发展',
        bazi_profile_id: 'bazi-2',
        payload: { schema_version: 1 },
      }),
      /无权使用此八字档案/,
    );
  });

  await run('createOrGet returns existing deduped record without creating duplicates', async () => {
    let createCalls = 0;
    historyRepository.findByDedupeKey = async () => sampleRecord({ id: 'existing-1' });
    historyRepository.create = async () => {
      createCalls += 1;
      return sampleRecord({ id: 'created-1' });
    };

    const result = await historyService.createOrGetHistoryRecord('user-1', {
      type: 'analysis',
      title: '事业发展',
      dedupe_key: 'same-key',
      payload: { schema_version: 1 },
    });

    assert.equal(result.id, 'existing-1');
    assert.equal(createCalls, 0);
  });

  await run('createOrGet returns the newly created row when no dedupe match exists', async () => {
    historyRepository.findByDedupeKey = async () => null;
    historyRepository.findAnyByDedupeKey = async () => null;
    historyRepository.create = async () => sampleRecord({ id: 'created-1' });

    const result = await historyService.createOrGetHistoryRecord('user-1', {
      type: 'analysis',
      title: '事业发展',
      dedupe_key: 'new-key',
      payload: { schema_version: 1 },
    });

    assert.equal(result.id, 'created-1');
  });

  await run('V2 READY artifacts map to idempotent replayable history payloads', async () => {
    baziProfileRepository.findById = async (id: string) => ({ id, owner_user_id: 'user-1' });
    historyRepository.findByDedupeKey = async () => null;
    historyRepository.findAnyByDedupeKey = async () => null;
    const created: any[] = [];
    historyRepository.create = async (userId: string, input: any) => {
      created.push({ userId, input });
      return sampleRecord({ id: `created-${created.length}`, user_id: userId, payload: input.payload });
    };

    await historyService.persistReadyDailyFortuneHistory({
      id: 'artifact-v2', user_id: 'user-1', profile_id: 'bazi-1', status: 'ready',
      effective_date: '2026-08-27', ready_at: '2026-08-27T01:00:00Z', created_at: '2026-08-27T00:00:00Z',
      content_json: {
        overall: { headline: '甲'.repeat(201), body: '先确认边界，再推进今天最重要的事情。' },
        selected_scenes: [{
          scene: 'career', headline: '工作先做减法', items: [
            { kind: 'attention', title: '确认优先级', body: '先确定唯一目标。' },
            { kind: 'possible_event', title: '等待反馈', body: '给协作留出确认空间。' },
          ],
        }, {
          scene: 'love', headline: '关系需要留白', items: [
            { kind: 'attention', title: '避免抢答', body: '先听完再回应。' },
            { kind: 'possible_event', title: '表达边界', body: '把真实需求说明白。' },
          ],
        }],
      },
    } as any);

    await historyService.persistReadyInsightDetailHistory({
      id: 'detail-v2', user_id: 'user-1', profile_id: 'bazi-1', source_type: 'medium',
      source_batch_id: 'batch-1', source_item_id: 'card-1', quota_day: '2026-08-27',
      source_item_snapshot_json: { domain: 'career' }, status: 'ready',
      selected_fact_snapshot_json: { effective_date: '2026-08-25' },
      ready_at: '2026-08-27T01:10:00Z', updated_at: '2026-08-27T01:10:00Z', created_at: '2026-08-27T01:00:00Z',
      detail_json: {
        detail_id: 'detail-v2', source_type: 'medium', source_batch_id: 'batch-1', source_item_id: 'card-1',
        title: '工作节奏', preview: '先确认边界，再持续推进。', body: '这是已经生成并冻结的完整解读。',
        fact_refs: ['F1'], suggested_follow_ups: ['如何验证？', '怎样减少代价？'], follow_ups: [],
      },
    } as any);

    assert.equal(created.length, 2);
    assert.equal(created[0].input.dedupe_key, 'daily-fortune-v2:artifact-v2');
    assert.equal(Array.from(created[0].input.title).length, 200);
    assert.equal(Array.from(created[0].input.payload.archive_content.title).length, 201);
    assert.equal(created[0].input.payload.archive_content.kind, 'daily_fortune_v2');
    assert.ok(created[0].input.payload.archive_content.body.includes('确认优先级'));
    assert.equal(created[1].input.dedupe_key, 'insight-detail:detail-v2');
    assert.equal(created[1].input.category, 'career');
    assert.equal(created[1].input.payload.insight_detail.source_batch_id, 'batch-1');
    assert.equal(created[1].input.payload.insight_detail.source_item_id, 'card-1');
    assert.equal(created[1].input.payload.detail_preview.source_type, 'medium');
    assert.equal(created[1].input.payload.detail_preview.image_rotation_key, '2026-08-25|card-1');
    assert.equal(created[1].input.source_date, '2026-08-27', 'Quota/source date remains unchanged.');
  });

  await run('READY history persists large source metadata and omits image identity when frozen inputs are missing or invalid', async () => {
    baziProfileRepository.findById = async (id: string) => ({ id, owner_user_id: 'user-1' });
    historyRepository.findAnyByDedupeKey = async () => null;
    const created: any[] = [];
    historyRepository.create = async (_userId: string, input: any) => {
      created.push(input);
      return sampleRecord({ payload: input.payload });
    };
    const snapshots = [{ effective_date: '2026-08-25' }, {}, { effective_date: '2026-02-30' }, null];
    for (const snapshot of snapshots) {
      await historyService.persistReadyInsightDetailHistory({
        id: 'detail-v2', user_id: 'user-1', profile_id: 'bazi-1', source_type: 'large',
        source_batch_id: 'batch-1', source_item_id: 'candidate-1', quota_day: '2026-08-27',
        source_item_snapshot_json: { category: 'career' }, selected_fact_snapshot_json: snapshot,
        status: 'ready', created_at: '2026-08-27T01:00:00Z',
        detail_json: { title: '原标题', preview: '原预览', body: '原正文', suggested_follow_ups: [] },
      });
    }
    assert.deepEqual(created.map(input => input.payload.detail_preview.source_type), ['large', 'large', 'large', 'large']);
    assert.deepEqual(created.map(input => input.payload.detail_preview.image_rotation_key), ['2026-08-25|candidate-1', undefined, undefined, undefined]);
    assert.ok(created.every(input => input.type === 'analysis' && input.payload.detail_preview.detailed_content === '原正文'));
  });

  await run('history detail hydrates immutable completed follow-ups by original detail id', async () => {
    historyRepository.findById = async () => sampleRecord({
      payload: {
        schema_version: 2,
        detail_id: 'detail-v2',
        archive_content: {
          kind: 'insight_detail_v2', title: '工作节奏', preview: '预览', body: '冻结正文', follow_ups: [],
        },
        insight_detail: { detail_id: 'detail-v2' },
      },
    });
    insightCardContentRepository.findReadyConversation = async (userId: string, detailId: string) => {
      assert.equal(userId, 'user-1');
      assert.equal(detailId, 'detail-v2');
      return [{
        follow_up_id: 'follow-1', parent_follow_up_id: null, question: '如何验证？',
        answer: '先观察连续三次相似情境。', fact_refs: ['F1'], created_at: '2026-08-27T02:00:00Z',
      }];
    };

    const detail = await historyService.getHistoryRecord('user-1', 'history-1');
    assert.equal(detail.payload.archive_content.follow_ups.length, 1);
    assert.equal(detail.payload.archive_content.follow_ups[0].answer, '先观察连续三次相似情境。');
  });

  await run('deleted generated history stays deleted on repeated READY reads', async () => {
    let createCalls = 0;
    baziProfileRepository.findById = async (id: string) => ({ id, owner_user_id: 'user-1' });
    historyRepository.findAnyByDedupeKey = async () => sampleRecord({
      dedupe_key: 'daily-fortune-v2:artifact-v2',
      deleted_at: '2026-08-28T00:00:00Z',
    });
    historyRepository.create = async () => {
      createCalls += 1;
      return sampleRecord();
    };

    await historyService.persistReadyDailyFortuneHistory({
      id: 'artifact-v2', user_id: 'user-1', profile_id: 'bazi-1', status: 'ready',
      effective_date: '2026-08-27', ready_at: '2026-08-27T01:00:00Z', created_at: '2026-08-27T00:00:00Z',
      content_json: {
        overall: { headline: '今日判断', body: '今天先完成最重要的一步。' },
        selected_scenes: [],
      },
    } as any);

    assert.equal(createCalls, 0);
  });

  await run('detail, favorite, and delete are user-scoped', async () => {
    const calls: string[] = [];
    historyRepository.findById = async (userId: string, id: string) => {
      calls.push(`find:${userId}:${id}`);
      return sampleRecord({ id, user_id: userId });
    };
    historyRepository.setFavorite = async (userId: string, id: string, value: boolean) => {
      calls.push(`favorite:${userId}:${id}:${value}`);
      return sampleRecord({ id, user_id: userId, is_favorited: value });
    };
    historyRepository.softDelete = async (userId: string, id: string) => {
      calls.push(`delete:${userId}:${id}`);
    };

    const detail = await historyService.getHistoryRecord('user-1', 'history-1');
    const favorite = await historyService.setHistoryFavorite('user-1', 'history-1', true);
    const deleted = await historyService.deleteHistoryRecord('user-1', 'history-1');

    assert.equal(detail.id, 'history-1');
    assert.equal(favorite.is_favorited, true);
    assert.equal(deleted.deleted, true);
    assert.deepEqual(calls, [
      'find:user-1:history-1',
      'find:user-1:history-1',
      'favorite:user-1:history-1:true',
      'find:user-1:history-1',
      'delete:user-1:history-1',
    ]);
  });

  await run('detail returns not found when user-scoped lookup misses', async () => {
    historyRepository.findById = async () => null;

    await assert.rejects(
      () => historyService.getHistoryRecord('user-1', 'missing-history'),
      /历史记录不存在/,
    );
  });

  await run('insight detail writes one replayable analysis history record', async () => {
    // This persistence test supplies provider output; it never relies on removed development fallbacks.
    require('../src/utils/fortuneAi').generateDailyFortune = async () => ({
      date: '2026-09-29', scenes: [], insight_cards: [],
      day_master_card: { title: '测试日运', tip: '测试概要' },
      analysis: { career: [{ golden_sentence: '测试建议', detailed_content: '这是用于验证历史存储的确定性正文。', followUpQuestions: [] }] },
    });
    const createdInputs: any[] = [];
    baziProfileRepository.findById = async (id: string) => ({
      id,
      owner_user_id: 'user-1',
      name: '本人',
      is_owner: true,
      birth_year: 1995,
      birth_month: 10,
      birth_day: 10,
      is_lunar: false,
      birth_timezone: 'Asia/Shanghai',
      day_master: '庚',
      day_master_element: '金',
      created_at: '2026-05-03T00:00:00Z',
      updated_at: '2026-05-03T00:00:00Z',
    });
    userInteractionRepository.getCategoryWeights = async () => [];
    historyRepository.findByDedupeKey = async () => null;
    historyRepository.create = async (userId: string, input: any) => {
      createdInputs.push({ userId, input });
      return sampleRecord({
        id: `created-${createdInputs.length}`,
        user_id: userId,
        type: input.type,
        title: input.title,
        source_date: input.source_date,
        bazi_profile_id: input.bazi_profile_id,
        category: input.category,
        payload: input.payload,
        dedupe_key: input.dedupe_key,
      });
    };

    const result = await fortuneService.getInsightDetail('user-1', 'career', 'bazi-1');
    const analysisWrite = createdInputs.find((item) => item.input.type === 'analysis');

    assert.equal(result.category, 'career');
    assert.equal(result.history_record_id, 'created-2');
    assert.ok(analysisWrite, 'analysis history write should exist');
    assert.equal(analysisWrite.input.dedupe_key, `insight_detail:bazi-1:${result.date}:career`);
    assert.equal(analysisWrite.input.payload.schema_version, 1);
    assert.equal(analysisWrite.input.payload.source_type, 'insight_detail');
    assert.equal(analysisWrite.input.payload.category, 'career');
    assert.ok(Array.isArray(analysisWrite.input.payload.cards));
    assert.ok(analysisWrite.input.payload.detail_preview.golden_sentence);
  });

  restoreMocks();
  console.log('History service tests passed');
}

main().catch((error) => {
  restoreMocks();
  console.error(error);
  process.exit(1);
});
