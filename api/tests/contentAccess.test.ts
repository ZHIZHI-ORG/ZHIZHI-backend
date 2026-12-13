import assert from 'node:assert/strict';
import { accessFixture } from './contentAccessFixture';
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY = 'unit-test-key';
const { projectDailyFortune, projectDailyFortuneHistory, allowsTestMembership } = require('../src/services/contentAccessService');
const { resolveInsightProductDay } = require('../src/services/insightProductDay');
const { resolveDailyFortuneDate } = require('../src/services/dailyFortuneService');
const { createInsightCardContentService } = require('../src/services/insightCardContentService');
const { InsightCardContentRepositoryError } = require('../src/database/repositories/InsightCardContentRepository');
const { sendContentCaught } = require('../api/v2/insights/contentRouteUtils');
const userId = '10000000-0000-4000-8000-000000000001';
const sourceId = '20000000-0000-4000-8000-000000000001';
const question = { question: 'paid-question', answer: 'paid-answer' };
const item = (body: string, kind: string) => ({ kind, title: body, body, follow_up_questions: [question, question] });
const original = { overall: { headline: 'overall', body: 'overall body', follow_up_questions: [question, question] },
  selected_scenes: ['career', 'love'].map(scene => ({ scene, headline: scene,
    items: [item(`${scene} first`, 'attention'), item(`${scene} second`, 'possible_event')] })) };

async function main() {
  const free = accessFixture(userId, false), member = accessFixture(userId, true);
  const frozen = JSON.stringify(original);
  const projection = projectDailyFortune(original, free);
  assert.equal(projection.selected_scenes[0].items[0].kind, 'attention', 'delivery preserves original order');
  assert.equal(projection.overall.follow_up_questions.length, 0);
  assert.doesNotMatch(JSON.stringify(projection), /paid-answer/);
  assert.deepEqual(projection.overall.locked_follow_up_questions, [{ question: 'paid-question' }, { question: 'paid-question' }]);
  for (const [sceneIndex, scene] of projection.selected_scenes.entries()) {
    assert.equal(scene.items.length, 2, 'free delivery includes both complete readings');
    assert.equal('locked_items' in scene, false);
    for (const [itemIndex, projectedItem] of scene.items.entries()) {
      const { follow_up_questions, locked_follow_up_questions, ...reading } = projectedItem;
      const { follow_up_questions: _, ...originalReading } = original.selected_scenes[sceneIndex].items[itemIndex];
      assert.deepEqual(reading, originalReading);
      assert.deepEqual(follow_up_questions, []);
      assert.deepEqual(locked_follow_up_questions, projection.overall.locked_follow_up_questions);
    }
  }
  const memberProjection = projectDailyFortune(original, member);
  assert.deepEqual(memberProjection.overall.locked_follow_up_questions, []);
  const { locked_follow_up_questions: _, ...memberOverall } = memberProjection.overall;
  assert.deepEqual(memberOverall, original.overall);
  for (const [index, scene] of memberProjection.selected_scenes.entries()) {
    assert.equal('locked_items' in scene, false);
    assert.equal(scene.items.length, 2);
    for (const [itemIndex, projectedItem] of scene.items.entries()) {
      const { locked_follow_up_questions, ...readable } = projectedItem;
      assert.deepEqual(locked_follow_up_questions, []);
      assert.deepEqual(readable, original.selected_scenes[index].items[itemIndex]);
    }
  }
  assert.equal(JSON.stringify(original), frozen, 'projection never mutates stored full artifact');
  const history = projectDailyFortuneHistory({ source_type: 'daily_fortune_v2', daily_fortune_v2: original,
    fortune_data: { daily_fortune_v2: original, day_master_card: { tip: 'stale' } },
    archive_content: { body: 'stale' } }, free);
  assert.doesNotMatch(JSON.stringify(history), /paid-answer|stale/);
  assert.deepEqual(history.daily_fortune_v2, projection);
  assert.deepEqual(history.fortune_data.daily_fortune_v2, projection);
  assert.deepEqual(history.archive_content, {
    kind: 'daily_fortune_v2', title: 'overall', preview: 'overall body',
    body: 'overall body\n\ncareer\n\ncareer first：career first\n\ncareer second：career second\n\nlove\n\nlove first：love first\n\nlove second：love second', follow_ups: [],
  });
  assert.deepEqual(projectDailyFortuneHistory({ daily_fortune_v2: original }, member).daily_fortune_v2, memberProjection);
  // Older saved readings predate the generated question/answer contract.
  const legacy: any = JSON.parse(frozen);
  delete legacy.overall.follow_up_questions;
  for (const scene of legacy.selected_scenes) {
    for (const reading of scene.items) delete reading.follow_up_questions;
  }
  const legacyFrozen = JSON.stringify(legacy);
  for (const payload of [{ daily_fortune_v2: legacy }, { fortune_data: { daily_fortune_v2: legacy } }]) {
    for (const access of [free, member]) {
      const archived = projectDailyFortuneHistory(payload, access);
      assert.equal(archived.daily_fortune_v2.overall.body, legacy.overall.body);
      assert.deepEqual(archived.daily_fortune_v2.overall.follow_up_questions, []);
      assert.deepEqual(archived.daily_fortune_v2.overall.locked_follow_up_questions, []);
      for (const scene of archived.daily_fortune_v2.selected_scenes) {
        assert.equal(scene.items.length, 2);
        for (const reading of scene.items) {
          assert.deepEqual(reading.follow_up_questions, []);
          assert.deepEqual(reading.locked_follow_up_questions, []);
          assert.ok(archived.archive_content.body.includes(reading.body));
        }
      }
      assert.deepEqual(archived.fortune_data.daily_fortune_v2, archived.daily_fortune_v2);
    }
  }
  assert.equal(JSON.stringify(legacy), legacyFrozen, 'legacy records must remain unchanged');
  const mixed: any = JSON.parse(frozen);
  delete mixed.overall.follow_up_questions;
  mixed.selected_scenes[0].items[0].follow_up_questions = null;
  const mixedFrozen = JSON.stringify(mixed);
  const mixedFree = projectDailyFortuneHistory({ daily_fortune_v2: mixed }, free);
  assert.doesNotMatch(JSON.stringify(mixedFree), /paid-answer/);
  assert.deepEqual(mixedFree.daily_fortune_v2.selected_scenes[0].items[0].locked_follow_up_questions, []);
  assert.deepEqual(mixedFree.daily_fortune_v2.selected_scenes[1].items[0].locked_follow_up_questions,
    [{ question: 'paid-question' }, { question: 'paid-question' }]);
  const mixedMember = projectDailyFortuneHistory({ daily_fortune_v2: mixed }, member);
  assert.deepEqual(mixedMember.daily_fortune_v2.selected_scenes[0].items[0].follow_up_questions, []);
  assert.deepEqual(mixedMember.daily_fortune_v2.selected_scenes[1].items[0].follow_up_questions,
    original.selected_scenes[1].items[0].follow_up_questions);
  assert.equal(JSON.stringify(mixed), mixedFrozen, 'mixed history projection must not mutate stored answers');
  assert.equal(resolveInsightProductDay(new Date('2026-09-29T02:29:59.999Z')).effectiveDate, '2026-09-28');
  assert.equal(resolveInsightProductDay(new Date('2026-09-29T02:30:00.000Z')).effectiveDate, '2026-09-29');
  assert.equal(resolveInsightProductDay(new Date('2026-09-29T02:30:00.000Z')).nextBoundaryAt, '2026-09-30T02:30:00.000Z');
  assert.equal(resolveDailyFortuneDate(new Date('2026-09-29T15:00:00Z'), 'Asia/Shanghai').effectiveDate, '2026-09-30');
  let calls = 0;
  const error = new InsightCardContentRepositoryError('claim', 'daily limit', 'P4291');
  const service = createInsightCardContentService({ getAccess: async () => free,
    repository: { claimDetail: async () => { throw error; } },
    generateDetail: async () => { calls++; throw new Error('must not generate'); } });
  await assert.rejects(service.resolveDetail(userId, { source_type: 'large', source_batch_id: sourceId, source_item_id: 'one' }), error);
  assert.equal(calls, 0);
  let status = 0, response: any;
  sendContentCaught({ status: (code: number) => { status = code; return { json: (body: any) => response = body }; } }, 'request', error);
  assert.equal(status, 429);
  assert.deepEqual(response.error.access, free);
  assert.equal(response.error.source_type, 'large');
  process.env.NODE_ENV = 'production';
  process.env.COMMERCE_SANDBOX_DELIVERY_ENABLED = 'true';
  process.env.COMMERCE_SANDBOX_TEST_USER_IDS = userId;
  assert.equal(allowsTestMembership(userId), true);
  assert.equal(allowsTestMembership(sourceId), false);
  process.env.COMMERCE_SANDBOX_TEST_USER_IDS = '*';
  assert.equal(allowsTestMembership(sourceId), true);
  console.log('Membership projections, complete history readings, date boundaries, and quota metadata passed');
}
main().catch(error => { console.error(error); process.exit(1); });
