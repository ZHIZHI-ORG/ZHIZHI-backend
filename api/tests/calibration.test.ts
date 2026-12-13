import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
process.env.SUPABASE_ANON_KEY ||= 'test-anon-key';
process.env.DAILY_FORTUNE_AI_MODEL ||= 'google/gemini-test';

import type { BaziProfile } from '../src/models/BaziProfile';
import { Gender } from '../src/models/BaziProfile';
import type {
  CalibrationAtlasSnapshotRow,
  CalibrationEpisodeRow,
} from '../src/models/Calibration';
import { createCalibrationHandlers } from '../src/routes/calibrationRoutes';
import { createCalibrationService } from '../src/services/calibrationService';
import {
  buildCalibrationAtlas,
  buildRetrodictionSession,
  extractNormalizedNatalContext,
  projectAtlasToZhizhiUnderstanding,
  sanitizeCalibrationBaziProse,
  scanTenYearWavePeaks,
} from '../src/utils/calibrationEngine';
import { parseDailyFortuneProfileContextInput } from '../src/utils/dailyFortuneUserContext';

const FORBIDDEN_TERMS = [
  '十二长生',
  '长生',
  '沐浴',
  '冠带',
  '临官',
  '帝旺',
  '墓库',
  '入墓',
  '冲墓',
  '命书',
  '司令',
  '当令',
  '准确率',
];

function assertNoForbiddenTerms(payload: unknown): void {
  const serialized = JSON.stringify(payload);
  for (const term of FORBIDDEN_TERMS) {
    assert.ok(
      !serialized.includes(term),
      `Calibration output must never contain forbidden term "${term}"`,
    );
  }
}

function makeKnownHourProfile(): BaziProfile {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    owner_user_id: 'user-owner-1',
    is_owner: true,
    name: '知之测试',
    gender: Gender.MALE,
    birth_year: 1995,
    birth_month: 12,
    birth_day: 18,
    birth_hour: 20,
    birth_minute: 15,
    is_lunar: false,
    birth_timezone: 'Asia/Shanghai',
    bazi_year_stem: '乙',
    bazi_year_branch: '亥',
    bazi_month_stem: '戊',
    bazi_month_branch: '子',
    bazi_day_stem: '丁',
    bazi_day_branch: '亥',
    bazi_hour_stem: '庚',
    bazi_hour_branch: '戌',
    day_master: '丁',
    day_master_element: '火',
    daily_fortune_context: {
      life_stage: { primary: 'rising_responsibility', tags: [] },
      work_study: { mode: 'career', career_status: 'employee', occupation: '产品负责人' },
      relationship: { status: 'dating' },
    },
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
  };
}

function makeUnknownHourProfile(): BaziProfile {
  return {
    ...makeKnownHourProfile(),
    id: '22222222-2222-4222-8222-222222222222',
    birth_hour: null,
    birth_minute: null,
    bazi_hour_stem: null,
    bazi_hour_branch: null,
    calculation_metadata: { hour_precision: 'unknown' },
  };
}

function createInMemoryCalibrationRepo(clock: () => Date = () => new Date('2026-12-08T00:00:00.000Z')) {
  const episodes: CalibrationEpisodeRow[] = [];
  let snapshot: CalibrationAtlasSnapshotRow | null = null;

  return {
    episodes,
    getSnapshot: () => snapshot,
    async listEpisodes(userId: string, profileId: string) {
      return episodes.filter(
        (e) => e.user_id === userId && e.profile_id === profileId && !e.is_archived,
      );
    },
    async findEpisodesByHistoryIds(userId: string, ids: string[]) {
      return episodes.filter(
        (e) => e.user_id === userId && e.history_record_id && ids.includes(e.history_record_id),
      );
    },
    async findIsomorphicEpisodes(userId: string, profileId: string, tags: string[]) {
      return episodes.filter(
        (e) =>
          e.user_id === userId
          && e.profile_id === profileId
          && !e.is_archived
          && e.bazi_tags.some((t) => tags.includes(t)),
      );
    },
    async upsertEpisode(input: any): Promise<CalibrationEpisodeRow> {
      const idx = episodes.findIndex(
        (e) =>
          e.user_id === input.userId
          && e.profile_id === input.profileId
          && e.source_kind === input.sourceKind
          && e.source_ref_id === input.sourceRefId,
      );
      const existing = idx >= 0 ? episodes[idx] : null;
      const nowIso = clock().toISOString();
      const row: CalibrationEpisodeRow = {
        id: existing ? existing.id : `ep-${episodes.length + 1}`,
        user_id: input.userId,
        profile_id: input.profileId,
        source_kind: input.sourceKind,
        source_ref_id: input.sourceRefId,
        history_record_id: input.historyRecordId ?? existing?.history_record_id ?? null,
        period_key: input.periodKey,
        period_label: input.periodLabel,
        bazi_tags:
          Array.isArray(input.baziTags) && input.baziTags.length > 0
            ? input.baziTags
            : (existing?.bazi_tags ?? []),
        dimension_keys: existing
          ? [...new Set([...existing.dimension_keys, ...input.dimensionKeys])]
          : input.dimensionKeys,
        palace_route: input.palaceRoute !== undefined ? input.palaceRoute : (existing?.palace_route ?? null),
        coping_route: input.copingRoute !== undefined ? input.copingRoute : (existing?.coping_route ?? null),
        wealth_route: input.wealthRoute !== undefined ? input.wealthRoute : (existing?.wealth_route ?? null),
        phase_signal_days:
          input.phaseSignalDays !== undefined ? input.phaseSignalDays : (existing?.phase_signal_days ?? null),
        outcome_state: input.outcomeState,
        micro_tags: input.microTags !== undefined ? input.microTags : (existing?.micro_tags ?? []),
        original_claim_excerpt:
          input.originalClaimExcerpt !== undefined
            ? (input.originalClaimExcerpt ?? null)
            : (existing?.original_claim_excerpt ?? null),
        user_note:
          input.userNote !== undefined
            ? (input.userNote ?? null)
            : (existing?.user_note ?? null),
        life_context_snapshot: input.lifeContextSnapshot ?? existing?.life_context_snapshot ?? {},
        is_archived: input.isArchived !== undefined ? Boolean(input.isArchived) : Boolean(existing?.is_archived),
        created_at: existing ? existing.created_at : nowIso,
        updated_at: nowIso,
      };
      if (idx >= 0) episodes[idx] = row;
      else episodes.push(row);
      return row;
    },
    async getAtlasSnapshot() {
      return snapshot;
    },
    async upsertAtlasSnapshot(input: any): Promise<CalibrationAtlasSnapshotRow> {
      const nowIso = clock().toISOString();
      snapshot = {
        id: 'atlas-1',
        user_id: input.userId,
        profile_id: input.profileId,
        engine_version: 'calibration_atlas_v1',
        manual_overrides: input.manualOverrides,
        atlas_payload: input.atlasPayload,
        verified_count: input.verifiedCount,
        retrodiction_completed_at: input.retrodictionCompletedAt ?? snapshot?.retrodiction_completed_at ?? null,
        created_at: snapshot?.created_at ?? nowIso,
        updated_at: nowIso,
      };
      return snapshot;
    },
  };
}

function mockRes() {
  let statusCode = 200;
  let jsonBody: any = null;
  const headers: Record<string, string> = {};
  const res: any = {
    setHeader(k: string, v: string) {
      headers[k] = v;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(body: any) {
      jsonBody = body;
      return res;
    },
  };
  return { res, getStatus: () => statusCode, getJson: () => jsonBody, headers };
}

async function run() {
  // 1. Verify 041 SQL migration contract
  const migrationPath = path.resolve(__dirname, '../../supabase/migrations/041_footprints_calibration.sql');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.calibration_episodes'));
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.calibration_atlas_snapshots'));
  assert.ok(sql.includes('USING GIN (bazi_tags)'));
  assert.ok(sql.includes('ENABLE ROW LEVEL SECURITY'));
  assert.ok(sql.includes('REVOKE ALL ON TABLE public.calibration_episodes FROM PUBLIC, anon, authenticated'));

  // 2. Verify 4-pillar Ding-Hai / Geng-Xu wave peaks (detects 2024 甲辰 clashing 戌库 & 2025 乙巳 clashing 亥坐)
  const fixedNow = new Date('2026-12-08T00:00:00.000Z');
  const knownProfile = makeKnownHourProfile();
  const natal4 = extractNormalizedNatalContext(knownProfile);
  assert.equal(natal4.hourPrecision, 'known');
  const peaks4 = scanTenYearWavePeaks(natal4, knownProfile.birth_year, fixedNow);
  assert.equal(peaks4.length, 3);
  assert.ok(peaks4[0].year < peaks4[1].year && peaks4[1].year < peaks4[2].year, 'Wave peaks must be sorted chronologically');
  assert.ok(peaks4.some((p) => p.year === 2024 && p.ganZhi === '甲辰'), '2024 甲辰 clashing Geng-Xu vault must be selected');
  assert.ok(peaks4.some((p) => p.year === 2025 && p.ganZhi === '乙巳'), '2025 乙巳 clashing Ding-Hai day base must be selected');

  const session4 = buildRetrodictionSession({
    profile: knownProfile,
    user: null,
    episodes: [],
    locale: 'zh-Hans',
    now: fixedNow,
  });
  assert.equal(session4.chassis_title, '丁亥日 · 庚戌时');
  assert.equal(session4.peaks.length, 3);
  for (const peak of session4.peaks) {
    assert.equal(peak.options.length, 4);
    assert.ok(!peak.prompt_headline.includes(peak.gan_zhi), 'Screen 01 headline must stay conversational without GanZhi jargon');
  }
  assertNoForbiddenTerms(session4);

  // 3. Verify 3-pillar unknown birth hour protection (zero hour-pillar fabrication or hour_duty_vault option)
  const unknownProfile = makeUnknownHourProfile();
  const session3 = buildRetrodictionSession({
    profile: unknownProfile,
    user: null,
    episodes: [],
    locale: 'zh-Hans',
    now: fixedNow,
  });
  assert.equal(session3.hour_precision, 'unknown');
  assert.equal(session3.chassis_title, '丁亥日 · 时辰待考');
  for (const peak of session3.peaks) {
    assert.notEqual(peak.activated_palace, 'hour');
    assert.ok(peak.options.every((o) => o.palace_route !== 'hour_duty_vault'));
  }
  assert.ok(
    session3.atlas.palace_distribution.recalibrate_options.every((o) => o.palace_route !== 'hour_duty_vault'),
  );
  assertNoForbiddenTerms(session3);

  // 4. Verify Service + P0-2 No Profile Mutation + Anti-Bounce Gate + Quick-Seal Protection + Reset Phase
  let currentNow = new Date('2026-12-08T00:00:00.000Z');
  const repo = createInMemoryCalibrationRepo(() => currentNow);
  const service = createCalibrationService({
    repository: repo,
    findOwnerProfile: async (_userId, profileId) =>
      profileId === unknownProfile.id ? unknownProfile : knownProfile,
    findUser: async () => null,
    now: () => currentNow,
  });

  // Reject hour_duty_vault on unknown-hour profile & verify atomic batch pre-validation
  await assert.rejects(
    () =>
      service.submitRetrodictionAnswers('user-owner-1', {
        profile_id: unknownProfile.id,
        answers: [{ year: 2025, palace_route: 'hour_duty_vault' }],
      }),
    /未知出生时辰/,
  );
  await assert.rejects(
    () =>
      service.submitRetrodictionAnswers('user-owner-1', {
        answers: [
          { year: 2024, palace_route: 'hour_duty_vault' },
          { year: 3099, palace_route: 'career_door' },
        ],
      }),
    /无效的前事年份/,
  );
  assert.equal(repo.episodes.length, 0, 'Pre-validation failure must not partially write earlier batch items');

  // Diverged-only chart must stay at 0 verified_episode_count & honest "等待首次立盘印证" portrait
  const divergedOnlyAtlas = buildCalibrationAtlas({
    profile: knownProfile,
    user: null,
    episodes: [
      {
        id: 'ep-div-only',
        user_id: 'user-owner-1',
        profile_id: knownProfile.id,
        source_kind: 'daily_fortune',
        source_ref_id: 'daily-div',
        history_record_id: null,
        period_key: '2026-12-07',
        period_label: '2026-12-07 应期',
        bazi_tags: [],
        dimension_keys: ['palace_clash'],
        palace_route: null,
        coping_route: null,
        wealth_route: null,
        phase_signal_days: null,
        outcome_state: 'diverged',
        micro_tags: [],
        original_claim_excerpt: null,
        user_note: null,
        life_context_snapshot: {},
        is_archived: false,
        created_at: currentNow.toISOString(),
        updated_at: currentNow.toISOString(),
      },
    ],
    locale: 'zh-Hans',
    now: currentNow,
  });
  assert.equal(divergedOnlyAtlas.verified_episode_count, 0, 'Diverged seals must not inflate verified_episode_count');
  assert.equal(divergedOnlyAtlas.remembered_portrait.updated_label, '等待首次立盘印证');

  // Submit retrodiction baseline on 4-pillar profile (must NOT bump knownProfile.updated_at!)
  const originalProfileUpdatedAt = knownProfile.updated_at;
  const afterRetro = await service.submitRetrodictionAnswers('user-owner-1', {
    answers: [
      { year: 2024, palace_route: 'hour_duty_vault', user_note: '独立接手新产品线' },
      { year: 2025, palace_route: 'hour_duty_vault' },
    ],
  });
  assert.equal(afterRetro.atlas.palace_distribution.primary_route, 'hour_duty_vault');
  assert.equal(knownProfile.updated_at, originalProfileUpdatedAt, 'P0-2: Calibration writes must never bump bazi_profiles.updated_at');

  // Anti-bounce gate: 1 single diverged daily seal MUST NOT flip primary_route, shift Δt, or increment verified_episode_count
  const afterSingleDiverge = await service.upsertWindowSeal('user-owner-1', {
    source_kind: 'large_card',
    source_ref_id: 'batch-1:card-1',
    outcome_state: 'diverged',
    micro_tags: ['early_solar_term'],
  });
  assert.equal(afterSingleDiverge.atlas.palace_distribution.primary_route, 'hour_duty_vault');
  assert.equal(afterSingleDiverge.atlas.verified_episode_count, 2, 'Diverged seal must be excluded from verified_episode_count');
  assert.equal(afterSingleDiverge.atlas.solar_phase.offset_days, 0, 'Single diverged or single timing vote must not shift Δt');

  // 2 consistent early solar-term mitigated/verified seals shift Δt to -3 days, infer palaceRoute, & reinforce stress coping
  const firstWindowSeal = await service.upsertWindowSeal('user-owner-1', {
    source_kind: 'large_card',
    source_ref_id: 'batch-1:card-2',
    bazi_tags: ['vault_clash:戌库', 'palace:hour'],
    outcome_state: 'mitigated',
    micro_tags: ['written_boundary', 'early_solar_term'],
    user_note: '提前三天发邮件划清了交付范围',
  });
  assert.equal(firstWindowSeal.episode.palace_route, 'hour_duty_vault', 'upsertWindowSeal must infer palace_route from bazi_tags');

  // Unknown-hour guard on inferred palaceRoute
  const unknownHourSeal = await service.upsertWindowSeal('user-owner-1', {
    profile_id: unknownProfile.id,
    source_kind: 'large_card',
    source_ref_id: 'batch-u:card-1',
    bazi_tags: ['palace:hour', 'domain:career'],
    outcome_state: 'verified',
  });
  assert.equal(unknownHourSeal.episode.palace_route, 'career_door', 'Unknown-hour profile must never infer hour_duty_vault');

  // Quick-seal omitting user_note & micro_tags on the same canonical source_ref_id preserves note & tags without extra lookup!
  const episodeCountBeforeQuickSeal = repo.episodes.filter((e) => e.profile_id === knownProfile.id).length;
  const quickResealed = await service.upsertWindowSeal('user-owner-1', {
    source_kind: 'large_card',
    source_ref_id: 'batch-1:card-2',
    history_record_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    outcome_state: 'verified',
  });
  assert.equal(
    repo.episodes.filter((e) => e.profile_id === knownProfile.id).length,
    episodeCountBeforeQuickSeal,
    'P0-4: Quick-seal updates canonical row in place without duplicate episodes',
  );
  assert.equal(quickResealed.episode.user_note, '提前三天发邮件划清了交付范围', 'P0-4: Quick-seal must preserve existing user_note');
  assert.deepEqual(quickResealed.episode.micro_tags, ['written_boundary', 'early_solar_term'], 'P0-4: Quick-seal must preserve existing micro_tags');

  const afterSecondSeal = await service.upsertWindowSeal('user-owner-1', {
    source_kind: 'monthly_key_date',
    source_ref_id: '2026-庚子:K1',
    bazi_tags: ['mechanism:officer_killing_pressure'],
    outcome_state: 'verified',
    micro_tags: ['written_boundary', 'early_solar_term'],
  });
  assert.equal(afterSecondSeal.atlas.solar_phase.offset_days, -3);
  assert.equal(afterSecondSeal.atlas.flow_coping.is_calibrated, true);
  assertNoForbiddenTerms(afterSecondSeal.atlas);

  // Screen 05 controls: archive flow coping & reset phase offset (must store null, NOT 0, so future seals can re-shift!)
  const archived = await service.updateAtlasControl('user-owner-1', {
    action: 'archive_flow_coping',
  });
  assert.equal(archived.atlas.flow_coping.is_archived, true);

  currentNow = new Date('2026-12-09T00:00:00.000Z');
  const resetPhase = await service.updateAtlasControl('user-owner-1', {
    action: 'reset_phase_offset',
  });
  assert.equal(resetPhase.atlas.solar_phase.offset_days, 0);
  assert.equal(repo.getSnapshot()?.manual_overrides.phase_offset_override_days, null, 'reset_phase_offset must set null, not 0');

  // Verify 2 new post-reset early seals auto-calibrate Δt back to -3!
  currentNow = new Date('2026-12-10T00:00:00.000Z');
  await service.upsertWindowSeal('user-owner-1', {
    source_kind: 'daily_fortune',
    source_ref_id: 'daily-post-reset-1',
    outcome_state: 'verified',
    micro_tags: ['early_solar_term'],
  });
  const reShifted = await service.upsertWindowSeal('user-owner-1', {
    source_kind: 'daily_fortune',
    source_ref_id: 'daily-post-reset-2',
    outcome_state: 'verified',
    micro_tags: ['early_solar_term'],
  });
  assert.equal(reShifted.atlas.solar_phase.offset_days, -3, 'Auto-calibration must work again after reset_phase_offset');

  // Screen 06 isomorphic memory echo enrichment (must work in-memory without calling findIsomorphicEpisodes!)
  repo.findIsomorphicEpisodes = async () => {
    throw new Error('findIsomorphicEpisodes should not be queried when episodes are already loaded');
  };
  const enrichment = await service.resolveLargeCardCalibrationEnrichment({
    userId: 'user-owner-1',
    profileId: knownProfile.id,
    sourceRefId: 'batch-2:card-9',
    factRefs: ['vault_clash:戌库'],
    sourceSnapshot: { domain: 'career', validity: { valid_from: '2026-12-03', valid_until: '2026-12-15' } },
    locale: 'zh-Hans',
  });
  assert.ok(enrichment.groundingHeader);
  assert.ok(enrichment.memoryEcho, 'Must recall isomorphic past episode in-memory with overlapping vault_clash:戌库 tag');
  assert.ok(enrichment.verificationWindow);

  // 5. Verify English locale rendering, ZERO CJK in English prose, dynamic solar-term month, & canonical zh-Hans projection
  const summerNow = new Date('2026-06-15T04:00:00.000Z');
  const enSession = buildRetrodictionSession({
    profile: knownProfile,
    user: null,
    episodes: repo.episodes.filter((e) => e.profile_id === knownProfile.id),
    locale: 'en',
    now: summerNow,
  });
  assert.equal(enSession.atlas.remembered_portrait.title, 'What ZHIZHI Remembers About You');
  assert.equal(enSession.reveal.current_month_bridge.month_gan_zhi, '甲午', 'Summer date must dynamically resolve 甲午, never hardcoded 庚子');
  assertNoForbiddenTerms(enSession);

  const enDisplayStrings = [
    enSession.chassis_title,
    enSession.wave_badge_label,
    ...enSession.wave_nodes.map((n) => n.short_mechanism_label),
    ...enSession.peaks.flatMap((p) => [
      p.mechanism_summary,
      p.prompt_headline,
      p.prompt_subcopy,
      ...p.options.flatMap((o) => [o.title, o.palace_micro_label, o.receipt_text]),
    ]),
    enSession.atlas.remembered_portrait.title,
    enSession.atlas.remembered_portrait.narrative,
    enSession.atlas.remembered_portrait.updated_label,
    enSession.atlas.future_window_teaser.eyebrow,
    enSession.atlas.future_window_teaser.title,
    enSession.atlas.future_window_teaser.summary,
    enSession.atlas.future_window_teaser.matched_mechanism,
    enSession.reveal.eyebrow,
    enSession.reveal.headline,
    enSession.reveal.share_card_summary,
    enSession.reveal.current_month_bridge.eyebrow,
    enSession.reveal.current_month_bridge.headline,
    enSession.reveal.current_month_bridge.body,
    enSession.reveal.current_month_bridge.sync_targets_line,
  ];
  for (const str of enDisplayStrings) {
    assert.ok(!/[\u3400-\u9fff]/.test(str), `English display string must contain zero CJK characters: "${str}"`);
  }

  const enEnrichment = await service.resolveLargeCardCalibrationEnrichment({
    userId: 'user-owner-1',
    profileId: knownProfile.id,
    sourceRefId: 'batch-2:card-10',
    factRefs: ['vault_clash:戌库'],
    sourceSnapshot: { domain: 'career', validity: { valid_from: '2026-12-03', valid_until: '2026-12-15' } },
    locale: 'en',
  });
  assert.ok(enEnrichment.groundingHeader && !/[\u3400-\u9fff]/.test(enEnrichment.groundingHeader.context_summary));
  assert.ok(enEnrichment.memoryEcho && !/[\u3400-\u9fff]/.test(enEnrichment.memoryEcho.summary_text));

  // Verify canonical zh-Hans understanding projection even when given an English atlas + expanded sanitizer
  const projectedFromEn = parseDailyFortuneProfileContextInput(
    projectAtlasToZhizhiUnderstanding(enSession.atlas, knownProfile.daily_fortune_context),
  );
  const projectedJson = JSON.stringify(projectedFromEn.zhizhi_understanding);
  assert.ok(!projectedJson.includes('Written boundaries'), 'zhizhi_understanding must remain pure canonical zh-Hans');
  assert.ok(!projectedJson.includes('已完成'), 'zhizhi_understanding must omit volatile verified counts');

  const dirtyProse = '月令司令当令，自坐墓库入墓冲墓坐死绝地，十二长生沐浴冠带临官帝旺坐胎坐养命书';
  const scrubbedProse = sanitizeCalibrationBaziProse(dirtyProse);
  assertNoForbiddenTerms({ scrubbedProse });
  assert.ok(!scrubbedProse.includes('墓') && !scrubbedProse.includes('死绝') && !scrubbedProse.includes('坐绝'));

  // 6. Verify HTTP Route Handlers
  const handlers = createCalibrationHandlers({
    getCurrentUser: async () => ({ id: 'user-owner-1' }),
    service,
    createRequestId: () => 'req-cal-test',
  });

  const getAtlasCall = mockRes();
  await handlers.atlasHandler({ method: 'GET', query: { locale: 'zh-Hans' } } as any, getAtlasCall.res);
  assert.equal(getAtlasCall.getStatus(), 200);
  assert.equal(getAtlasCall.getJson().success, true);
  assert.ok(getAtlasCall.getJson().data.atlas);

  const getSealPresetCall = mockRes();
  await handlers.sealsHandler(
    {
      method: 'GET',
      query: { source_kind: 'large_card', source_ref_id: 'batch-1:card-2', locale: 'zh-Hans' },
    } as any,
    getSealPresetCall.res,
  );
  assert.equal(getSealPresetCall.getStatus(), 200);
  assert.equal(getSealPresetCall.getJson().data.micro_tag_options.length, 4);
  assert.equal(getSealPresetCall.getJson().data.existing_seal.outcome_state, 'verified');

  console.log('All calibration engine, anti-bounce gate, memory recall, and route tests passed!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
