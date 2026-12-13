import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { createLuckBundleEncoder } from '../src/utils/compactLuckBundle';
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
process.env.SUPABASE_ANON_KEY = 'test-anon-key';
const { calculateFullChart } = require('../src/utils/baziCalculator');
const { baziProfileRepository } = require('../src/database/repositories/BaziProfileRepository');
const service = require('../src/services/baziService');
async function main() {
  const member = { type: 'natal_pillar', pillar: 'day', label: '日柱', gan_zhi: '甲子' };
  const original = { id: 'relation', relation: 'branch_clash', evidence: '子午冲', participants: [member], source: member, targets: [member] };
  const encoder = createLuckBundleEncoder();
  assert.equal(encoder.relation(original), encoder.relation(original));
  const record = encoder.tables.relation_dictionary[0];
  const members = encoder.tables.participant_dictionary;
  assert.deepEqual({ ...record.value, participants: record.participants.map(i => members[i]), source: members[record.source!], targets: record.targets.map(i => members[i]) }, original);
  for (const known of [true, false]) {
    const chart = await calculateFullChart(1992, 6, 15, known ? 8 : 12, 0, false, 1, 1);
    const profile = { id: 'profile', owner_user_id: 'owner', name: 'Fixture', gender: 'male', is_owner: true,
      birth_year: 1992, birth_month: 6, birth_day: 15, birth_hour: known ? 8 : null, birth_minute: 0,
      is_lunar: false, birth_timezone: 'Asia/Shanghai', time_basis: 'standard_time', full_chart: chart,
      day_master: chart.dayMaster, day_master_element: chart.dayMasterElement, wuxing_analysis: chart.wuxing };
    baziProfileRepository.findById = async () => profile;
    const bundle = await service.getBaziLuckDisplayBundle('owner', 'profile');
    assert.equal(bundle.cache_version, 'bazi_luck_display_bundle_v2');
    assert.equal(bundle.day_dictionary.length, 60);
    if (!known) assert.ok(bundle.participant_dictionary.every((p: any) => p.pillar !== 'hour'));
    let days = 0;
    for (const cycle of bundle.major_cycles) for (const annual of cycle.annual_lucks) for (const month of annual.monthly_lucks) {
      days += month.daily_lucks.length;
      for (const ref of month.timing_interactions) assert.ok(bundle.relation_dictionary[ref]);
      for (const [date, lunar, ref] of month.daily_lucks) { assert.match(date, /^\d{4}-\d{2}-\d{2}$/); assert.ok(lunar); assert.ok(bundle.day_dictionary[ref]); }
    }
    assert.equal(days, 35429);
    const data = JSON.stringify(bundle);
    assert.ok(Buffer.byteLength(data) < 4_400_000);
    console.log(`Full compact bundle: known=${known} days=${days} bytes=${Buffer.byteLength(data)} gzip=${gzipSync(data).length}`);
    if (known && process.env.BAZI_COMPACT_FIXTURE_PATH) writeFileSync(process.env.BAZI_COMPACT_FIXTURE_PATH, data);
    const timeline = await service.getBaziLuckTimeline('owner', 'profile', { year: 2000, month: 6 });
    assert.equal(timeline.selected_year, 2000);
    assert.ok(timeline.active_luck_context.dayun.start_year <= 2000 && timeline.active_luck_context.dayun.end_year >= 2000);
    await assert.rejects(() => service.getBaziLuckDisplayBundle('other', 'profile'));
  }
  // Fixed largest cases from a deterministic forty-profile sample (seed 20261002).
  const budgetCases: Array<{ year: number; month: number; day: number; hour: number; gender: number }> = require('./fixtures/luckBundleBudget.json');
  let largest = 0;
  for (const fixture of budgetCases) {
    const chart = await calculateFullChart(fixture.year, fixture.month, fixture.day, fixture.hour, 0, false, fixture.gender, 1);
    baziProfileRepository.findById = async () => ({ id: '00000000-0000-4000-8000-000000000001', owner_user_id: 'owner',
      birth_year: fixture.year, birth_month: fixture.month, birth_day: fixture.day, birth_hour: fixture.hour,
      birth_minute: 0, gender: fixture.gender === 1 ? 'male' : 'female', is_lunar: false,
      birth_timezone: 'Asia/Shanghai', full_chart: chart, day_master: chart.dayMaster, day_master_element: chart.dayMasterElement });
    const data = await service.getBaziLuckDisplayBundle('owner', '00000000-0000-4000-8000-000000000001');
    const size = Buffer.byteLength(JSON.stringify({ success: true, data }));
    assert.ok(size < 4_400_000, `Full response exceeds budget for ${JSON.stringify(fixture)}: ${size}`);
    largest = Math.max(largest, size);
  }
  console.log(`Fixed bundle budget corpus: cases=${budgetCases.length} largest_bytes=${largest}`);
  console.log('Compact full timeline, three-pillar boundaries and historical cycle selection passed');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
