import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
process.env.SUPABASE_ANON_KEY ||= 'test-anon-key';

import {
  DAILY_METRICS_DIMENSION_KEYS,
  DAILY_METRICS_FLOW_BANDS,
  DAILY_METRICS_VERSION,
  DailyMetricsResult,
} from '../src/models/DailyFortune';
import {
  buildBaziLuckTimelineFromProfile,
  projectChartToActualNatalPillars,
} from '../src/services/baziService';
import { buildDailyFortuneFactPackage } from '../src/services/dailyFortuneService';
import {
  calculateFullChart,
  buildHiddenStemData,
  GAN_WUXING,
  ZHI_WUXING,
} from '../src/utils/baziCalculator';
import {
  classifyFlowBand,
  computeDailyMetricsFromBundle,
  computeDailyMetricsFromFactPackage,
  localizeDailyMetrics,
  normalizeDailyMetricsGender,
  shiftYmd,
} from '../src/utils/dailyMetricsEngine';
import { hasCjkCharacters } from '../src/utils/locale';
import {
  YANG_REN_BRANCH_BY_YANG_STEM,
  YIN_JIE_CAI_PEAK_BRANCH_BY_YIN_STEM,
} from '../src/utils/mangpaiStructureFacts';
import { buildPatternCandidates } from '../src/utils/patternJudgement';
import { buildZipingStructureFacts } from '../src/utils/zipingStructureFacts';

async function run(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (error) {
    console.error(`✗ ${name}`);
    throw error;
  }
}

function dimScore(metrics: DailyMetricsResult, key: DailyMetricsResult['dimensions'][number]['key']): number {
  const found = metrics.dimensions.find((d) => d.key === key);
  assert.ok(found, `Missing dimension ${key}`);
  return found.score;
}

function assertValidMetricsContract(
  metrics: DailyMetricsResult,
  locale: 'zh-Hans' | 'en',
  expectedHourPrecision?: 'known' | 'unknown',
): void {
  const topKeys = Object.keys(metrics).sort();
  assert.deepEqual(
    topKeys,
    [
      'delta_vs_yesterday',
      'dimensions',
      'effective_date',
      'flow_band',
      'flow_index',
      'flow_label',
      'hour_precision',
      'version',
      'yesterday_flow_index',
    ],
    'daily_metrics must strictly match frozen wire contract with zero extra fields (no hint/bazi_cue/state_char)',
  );

  assert.equal(metrics.version, DAILY_METRICS_VERSION);
  assert.equal(metrics.version, 'daily_metrics_v2');
  assert.match(metrics.effective_date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(Number.isInteger(metrics.flow_index), true);
  assert.ok(metrics.flow_index >= 38 && metrics.flow_index <= 96, `flow_index out of bounds: ${metrics.flow_index}`);
  assert.equal(Number.isInteger(metrics.yesterday_flow_index), true);
  assert.ok(
    metrics.yesterday_flow_index >= 38 && metrics.yesterday_flow_index <= 96,
    `yesterday_flow_index out of bounds: ${metrics.yesterday_flow_index}`,
  );
  assert.equal(metrics.delta_vs_yesterday, metrics.flow_index - metrics.yesterday_flow_index);
  assert.ok((DAILY_METRICS_FLOW_BANDS as readonly string[]).includes(metrics.flow_band));
  assert.equal(metrics.flow_band, classifyFlowBand(metrics.flow_index));

  if (expectedHourPrecision) {
    assert.equal(metrics.hour_precision, expectedHourPrecision);
  }

  const expectedFlowLabels = locale === 'en'
    ? { high: 'Daily Timing', steady: 'Daily Timing', recharge: 'Daily Timing' }
    : { high: '今日时运', steady: '今日时运', recharge: '今日时运' };
  assert.equal(metrics.flow_label, expectedFlowLabels[metrics.flow_band]);

  const expectedDimLabels = locale === 'en'
    ? { work: 'Work', wealth: 'Money', love: 'Love', social: 'People', mind: 'Mind' }
    : { work: '工作', wealth: '财运', love: '感情', social: '人际', mind: '心境' };

  assert.equal(metrics.dimensions.length, 5);
  assert.deepEqual(
    metrics.dimensions.map((d) => d.key),
    ['work', 'wealth', 'love', 'social', 'mind'],
  );
  assert.deepEqual(
    metrics.dimensions.map((d) => d.key),
    [...DAILY_METRICS_DIMENSION_KEYS],
  );
  for (const dim of metrics.dimensions) {
    assert.deepEqual(Object.keys(dim).sort(), ['key', 'label', 'score'], 'dimension must not include hint or state_char');
    assert.equal(dim.label, expectedDimLabels[dim.key]);
    assert.equal(Number.isInteger(dim.score), true);
    assert.ok(dim.score >= 25 && dim.score <= 96, `${dim.key} score out of bounds: ${dim.score}`);
  }

  if (locale === 'en') {
    assert.equal(hasCjkCharacters(JSON.stringify(metrics)), false, 'English daily_metrics must contain zero CJK characters');
  }
}

async function buildRealChartContext(spec: {
  label: string;
  y: number;
  m: number;
  d: number;
  h?: number;
  min?: number;
  gender: 'male' | 'female';
  unknownHour?: boolean;
}) {
  const chart = await calculateFullChart(
    spec.y,
    spec.m,
    spec.d,
    spec.h ?? 12,
    spec.min ?? 0,
    false,
    spec.gender === 'female' ? 2 : 1,
    1,
  );
  const includeHour = !spec.unknownHour;
  const profile: any = {
    id: `profile-${spec.label}`,
    owner_user_id: 'user-1',
    is_owner: true,
    name: spec.label,
    gender: spec.gender,
    birth_year: spec.y,
    birth_month: spec.m,
    birth_day: spec.d,
    birth_hour: includeHour ? (spec.h ?? 12) : null,
    birth_minute: includeHour ? (spec.min ?? 0) : null,
    is_lunar: false,
    birth_timezone: 'Asia/Shanghai',
    full_chart: chart,
    day_master: chart.dayMaster,
    day_master_element: chart.dayMasterElement,
    updated_at: '2026-01-01T00:00:00.000Z',
    created_at: '2026-01-01T00:00:00.000Z',
  };
  const actualChart = projectChartToActualNatalPillars(chart, includeHour);
  const patternCandidates = buildPatternCandidates({
    dayMaster: chart.dayMaster,
    year: actualChart.year,
    month: actualChart.month,
    day: actualChart.day,
    ...(includeHour ? { time: actualChart.time } : {}),
  });
  const zipingStructureFacts = buildZipingStructureFacts({
    dayMaster: chart.dayMaster,
    dayMasterElement: chart.dayMasterElement,
    year: actualChart.year,
    month: actualChart.month,
    day: actualChart.day,
    ...(includeHour ? { time: actualChart.time } : {}),
    patternCandidates,
  });

  const toContractPillar = (position: 'year' | 'month' | 'day' | 'hour', p: any) => ({
    position,
    gan_zhi: p.ganZhi,
    stem: p.stem,
    branch: p.branch,
    ten_god: p.tenGod,
    stem_element: p.stemElement,
    branch_element: p.branchElement,
    hidden_stems: p.hiddenStems.map((h: any) => ({
      stem: h.stem,
      ten_god: h.tenGod,
      element: h.element,
    })),
    void_info: p.voidInfo,
  });
  const pillars = [
    toContractPillar('year', chart.year),
    toContractPillar('month', chart.month),
    toContractPillar('day', chart.day),
    ...(includeHour ? [toContractPillar('hour', chart.time)] : []),
  ];

  return { chart, profile, includeHour, zipingStructureFacts, pillars };
}

function makeManualPillar(
  position: 'year' | 'month' | 'day' | 'hour',
  stem: string,
  branch: string,
  dayMaster: string,
) {
  return {
    position,
    gan_zhi: `${stem}${branch}`,
    stem,
    branch,
    stem_element: GAN_WUXING[stem],
    branch_element: ZHI_WUXING[branch],
    hidden_stems: buildHiddenStemData(dayMaster, branch).map((h) => ({
      stem: h.stem,
      ten_god: h.tenGod,
      element: h.element,
    })),
  };
}

function makeManualTimingPillar(stem: string, branch: string, dayMaster: string) {
  return {
    gan_zhi: `${stem}${branch}`,
    stem,
    branch,
    stem_element: GAN_WUXING[stem],
    branch_element: ZHI_WUXING[branch],
    hidden_stems: buildHiddenStemData(dayMaster, branch).map((h) => ({
      stem: h.stem,
      ten_god: h.tenGod,
      element: h.element,
    })),
  };
}

async function main(): Promise<void> {
  await run('静态源码不变量：零十二长生、零神煞迷信加权、零偏好快照、零 hint/bazi_cue/state_char、零随机数', () => {
    const engineSource = fs.readFileSync(
      path.resolve(__dirname, '../src/utils/dailyMetricsEngine.ts'),
      'utf8',
    );
    for (const forbidden of [
      'lifecycle',
      'self_sitting',
      'selfSitting',
      '十二长生',
      'getPreferenceSnapshot',
      'Math.random',
      'bazi_cue',
      'state_char',
      '天乙贵人',
      '咸池',
      '桃花',
      'TIAN_YI_GUI_REN',
      'TAO_HUA',
    ]) {
      assert.equal(
        engineSource.includes(forbidden),
        false,
        `dailyMetricsEngine.ts must not reference forbidden token: ${forbidden}`,
      );
    }
    assert.ok(
      engineSource.includes('isStemControlClash'),
      'dailyMetricsEngine.ts must reuse canonical isStemControlClash',
    );
    assert.deepEqual(
      Object.keys(YANG_REN_BRANCH_BY_YANG_STEM).sort(),
      ['丙', '壬', '戊', '庚', '甲'].sort(),
      '阳刃 must be strictly limited to the 5 Yang stems',
    );
    assert.deepEqual(
      Object.keys(YIN_JIE_CAI_PEAK_BRANCH_BY_YIN_STEM).sort(),
      ['丁', '乙', '己', '癸', '辛'].sort(),
    );
    assert.equal(normalizeDailyMetricsGender('male'), 'male');
    assert.equal(normalizeDailyMetricsGender('男'), 'male');
    assert.equal(normalizeDailyMetricsGender('female'), 'female');
    assert.equal(normalizeDailyMetricsGender('女'), 'female');
    assert.equal(normalizeDailyMetricsGender(undefined), 'unknown');
  });

  await run('感情维度(love)：同盘同日男女命配偶星精准分化 + 女命伤官见官/财星通关 + 男命比劫夺财', () => {
    // 甲木日主：丙寅 庚寅 甲午 丁卯（木火通明，男以己正财为妻星，女以辛正官为夫星）
    const chart = {
      day_master: '甲',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '丙', '寅', '甲'),
        makeManualPillar('month', '辛', '卯', '甲'), // 辛正官透月干
        makeManualPillar('day', '甲', '午', '甲'),
        makeManualPillar('hour', '戊', '辰', '甲'),
      ],
    };
    const makeTl = (s: string, b: string, liuyueS = '壬', liuyueB = '申') => ({
      active_luck_context: {
        dayun: makeManualTimingPillar('癸', '巳', '甲'),
        liunian: makeManualTimingPillar('丙', '午', '甲'),
        liuyue: makeManualTimingPillar(liuyueS, liuyueB, '甲'),
        liuri: makeManualTimingPillar(s, b, '甲'),
      },
      timing_interactions: [],
    });

    // 1) 己未日：己为正财且甲己五合（男命日干五合正财妻星），未六合日支午
    const maleZhengCai = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart, timeline: makeTl('己', '未') },
      makeTl('戊', '午'),
      '2026-08-20',
    );
    const femaleZhengCai = computeDailyMetricsFromBundle(
      { profile: { gender: 'female' }, chart, timeline: makeTl('己', '未') },
      makeTl('戊', '午'),
      '2026-08-20',
    );
    assert.ok(
      dimScore(maleZhengCai, 'love') > dimScore(femaleZhengCai, 'love'),
      `Male love on 己未 (日干五合正财=${dimScore(maleZhengCai, 'love')}) must exceed female (${dimScore(femaleZhengCai, 'love')})`,
    );

    // 2) 辛巳日：辛为正官（女命夫星透出），同盘女命 love 必高于男命
    const maleZhengGuan = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart, timeline: makeTl('辛', '巳') },
      makeTl('庚', '辰'),
      '2026-08-20',
    );
    const femaleZhengGuan = computeDailyMetricsFromBundle(
      { profile: { gender: 'female' }, chart, timeline: makeTl('辛', '巳') },
      makeTl('庚', '辰'),
      '2026-08-20',
    );
    assert.ok(
      dimScore(femaleZhengGuan, 'love') > dimScore(maleZhengGuan, 'love'),
      `Female love on 辛巳 (正官夫星=${dimScore(femaleZhengGuan, 'love')}) must exceed male (${dimScore(maleZhengGuan, 'love')})`,
    );

    // 3) 女命伤官见官无财通关 vs 有财星通关（伤官→财→正官）
    const noWealthChart = {
      day_master: '甲',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '壬', '寅', '甲'),
        makeManualPillar('month', '辛', '卯', '甲'), // 辛正官透出
        makeManualPillar('day', '甲', '寅', '甲'),
        makeManualPillar('hour', '甲', '子', '甲'), // 原局无财
      ],
    };
    const withWealthChart = {
      day_master: '甲',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '戊', '辰', '甲'), // 原局有财通关
        makeManualPillar('month', '辛', '卯', '甲'),
        makeManualPillar('day', '甲', '寅', '甲'),
        makeManualPillar('hour', '己', '巳', '甲'),
      ],
    };
    // 丁巳日（伤官透出冲克月干辛正官）
    const femaleShangGuanBlocked = computeDailyMetricsFromBundle(
      { profile: { gender: 'female' }, chart: noWealthChart, timeline: makeTl('丁', '巳', '乙', '卯') },
      makeTl('丙', '辰', '乙', '卯'),
      '2026-03-20',
    );
    const maleShangGuanSame = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: noWealthChart, timeline: makeTl('丁', '巳', '乙', '卯') },
      makeTl('丙', '辰', '乙', '卯'),
      '2026-03-20',
    );
    const femaleShangGuanMediated = computeDailyMetricsFromBundle(
      { profile: { gender: 'female' }, chart: withWealthChart, timeline: makeTl('丁', '巳', '戊', '辰') },
      makeTl('丙', '辰', '戊', '辰'),
      '2026-03-20',
    );
    assert.ok(
      dimScore(maleShangGuanSame, 'love') > dimScore(femaleShangGuanBlocked, 'love'),
      `Female 伤官见官无财 (${dimScore(femaleShangGuanBlocked, 'love')}) must drop below male on same chart/day (${dimScore(maleShangGuanSame, 'love')})`,
    );
    assert.ok(
      dimScore(femaleShangGuanMediated, 'love') > dimScore(femaleShangGuanBlocked, 'love'),
      `财星通关 (${dimScore(femaleShangGuanMediated, 'love')}) must rescue female 伤官见官 (${dimScore(femaleShangGuanBlocked, 'love')})`,
    );

    // 4) 男命比劫夺财（强木原局见财，流日乙卯强劫财夺财）vs 正财日
    const maleWealthChart = {
      day_master: '甲',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '甲', '寅', '甲'),
        makeManualPillar('month', '己', '卯', '甲'), // 己正财透出
        makeManualPillar('day', '甲', '寅', '甲'),
        makeManualPillar('hour', '甲', '子', '甲'), // 无食伤无官杀护财
      ],
    };
    const malePeerRob = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: maleWealthChart, timeline: makeTl('乙', '卯', '甲', '寅') },
      makeTl('甲', '寅', '甲', '寅'),
      '2026-02-20',
    );
    const maleCleanWealth = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: maleWealthChart, timeline: makeTl('己', '亥', '甲', '寅') },
      makeTl('戊', '戌', '甲', '寅'),
      '2026-02-20',
    );
    assert.ok(
      dimScore(maleCleanWealth, 'love') >= dimScore(malePeerRob, 'love') + 20,
      `Male 己亥 (${dimScore(maleCleanWealth, 'love')}) must strongly beat 比劫夺财 乙卯 (${dimScore(malePeerRob, 'love')}) on love`,
    );
  });

  await run('感情维度(love)：日支夫妻宫六合/暗合/冲处逢合助益 vs 六冲/六穿/相刑扣减', () => {
    // 日支为 寅（六合亥、暗合丑/未、六冲申、六穿巳）
    const chart = {
      day_master: '丙',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '甲', '辰', '丙'),
        makeManualPillar('month', '丙', '午', '丙'),
        makeManualPillar('day', '丙', '寅', '丙'),
        makeManualPillar('hour', '戊', '戌', '丙'),
      ],
    };
    const makeTl = (s: string, b: string) => ({
      active_luck_context: {
        dayun: makeManualTimingPillar('庚', '戌', '丙'),
        liunian: makeManualTimingPillar('丙', '午', '丙'),
        liuyue: makeManualTimingPillar('戊', '戌', '丙'),
        liuri: makeManualTimingPillar(s, b, '丙'),
      },
      timing_interactions: [],
    });

    const sixCombo = computeDailyMetricsFromBundle({ profile: { gender: 'male' }, chart, timeline: makeTl('乙', '亥') }, makeTl('甲', '戌'), '2026-10-15');
    const hiddenCombo = computeDailyMetricsFromBundle({ profile: { gender: 'male' }, chart, timeline: makeTl('乙', '丑') }, makeTl('甲', '子'), '2026-10-15');
    const dayClash = computeDailyMetricsFromBundle({ profile: { gender: 'male' }, chart, timeline: makeTl('戊', '申') }, makeTl('丁', '未'), '2026-10-15');
    const dayPierce = computeDailyMetricsFromBundle({ profile: { gender: 'male' }, chart, timeline: makeTl('乙', '巳') }, makeTl('甲', '辰'), '2026-10-15');

    assert.ok(dimScore(sixCombo, 'love') > dimScore(dayClash, 'love') + 25, `六合日支 (${dimScore(sixCombo, 'love')}) must strongly beat 六冲日支 (${dimScore(dayClash, 'love')})`);
    assert.ok(dimScore(hiddenCombo, 'love') > dimScore(dayPierce, 'love') + 15, `暗合日支 (${dimScore(hiddenCombo, 'love')}) must strongly beat 六穿日支 (${dimScore(dayPierce, 'love')})`);

    // 冲处逢合：原局年支申冲日支寅，流日遇亥（寅亥六合解原局寅申冲）
    const clashedNatalChart = {
      ...chart,
      pillars: [
        makeManualPillar('year', '庚', '申', '丙'), // 申冲日支寅
        makeManualPillar('month', '丙', '午', '丙'),
        makeManualPillar('day', '丙', '寅', '丙'),
        makeManualPillar('hour', '戊', '戌', '丙'),
      ],
    };
    const rescued = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: clashedNatalChart, timeline: makeTl('乙', '亥') },
      makeTl('甲', '戌'),
      '2026-10-15',
    );
    assert.ok(dimScore(rescued, 'love') >= 75, `冲处逢合 rescuing natal day clash should yield high love, got ${dimScore(rescued, 'love')}`);
  });

  await run('财运维度(wealth)：身强胜财 vs 身弱财压 + 食伤生财 + 盲派开财库(此消彼长) vs 比劫夺财', () => {
    const makeTl = (dm: string, s: string, b: string, lyS: string, lyB: string) => ({
      active_luck_context: {
        dayun: makeManualTimingPillar(lyS, lyB, dm),
        liunian: makeManualTimingPillar(lyS, lyB, dm),
        liuyue: makeManualTimingPillar(lyS, lyB, dm),
        liuri: makeManualTimingPillar(s, b, dm),
      },
      timing_interactions: [],
    });

    // 1) 身强甲木 vs 身弱甲木，同见重财 戊戌
    const strongJia = {
      day_master: '甲',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '壬', '寅', '甲'),
        makeManualPillar('month', '甲', '寅', '甲'),
        makeManualPillar('day', '甲', '子', '甲'),
        makeManualPillar('hour', '乙', '亥', '甲'),
      ],
    };
    const weakJia = {
      day_master: '甲',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '庚', '申', '甲'),
        makeManualPillar('month', '辛', '酉', '甲'),
        makeManualPillar('day', '甲', '申', '甲'),
        makeManualPillar('hour', '戊', '辰', '甲'),
      ],
    };
    const strongWealth = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: strongJia, timeline: makeTl('甲', '戊', '戌', '丙', '午') },
      makeTl('甲', '丁', '酉', '丙', '午'),
      '2026-06-15',
    );
    const weakWealth = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: weakJia, timeline: makeTl('甲', '戊', '戌', '庚', '申') },
      makeTl('甲', '丁', '酉', '庚', '申'),
      '2026-06-15',
    );
    assert.ok(
      dimScore(strongWealth, 'wealth') >= dimScore(weakWealth, 'wealth') + 20,
      `身强胜财 (${dimScore(strongWealth, 'wealth')}) must strongly beat 身弱财压 (${dimScore(weakWealth, 'wealth')})`,
    );

    // 2) 食伤生财 vs 比劫夺财（同身强原局带财）
    const strongWithWealth = {
      day_master: '甲',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '甲', '寅', '甲'),
        makeManualPillar('month', '甲', '卯', '甲'),
        makeManualPillar('day', '甲', '戌', '甲'), // 日支戌为财库（藏戊偏财、丁伤官）
        makeManualPillar('hour', '壬', '寅', '甲'),
      ],
    };
    const outputToWealth = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: strongWithWealth, timeline: makeTl('甲', '丙', '午', '甲', '寅') },
      makeTl('甲', '乙', '巳', '甲', '寅'),
      '2026-02-20',
    );
    const peerRobWealth = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: strongWithWealth, timeline: makeTl('甲', '乙', '卯', '甲', '寅') },
      makeTl('甲', '甲', '寅', '甲', '寅'),
      '2026-02-20',
    );
    assert.ok(
      dimScore(outputToWealth, 'wealth') >= dimScore(peerRobWealth, 'wealth') + 25,
      `食伤生财 (${dimScore(outputToWealth, 'wealth')}) must strongly beat 比劫夺财 (${dimScore(peerRobWealth, 'wealth')})`,
    );

    // 3) 盲派开主位财库 + 此消彼长：戊辰日冲开日支戌财库 -> 财运高涨，但夫妻宫/心境受冲回落
    const openWealthVault = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: strongWithWealth, timeline: makeTl('甲', '戊', '辰', '丙', '午') },
      makeTl('甲', '丁', '卯', '丙', '午'),
      '2026-06-20',
    );
    assert.ok(
      dimScore(openWealthVault, 'wealth') >= 75,
      `开主位财库 戊辰 should lift wealth >= 75, got ${dimScore(openWealthVault, 'wealth')}`,
    );
    assert.ok(
      dimScore(openWealthVault, 'wealth') >= dimScore(openWealthVault, 'love') + 20,
      `开日支财库 must exhibit authentic 此消彼长: wealth (${dimScore(openWealthVault, 'wealth')}) >> love (${dimScore(openWealthVault, 'love')})`,
    );
  });

  await run('工作维度(work)：官印相生/杀印相生/食神制杀助益 vs 七杀攻身无制/伤官见官无救扣减', () => {
    const makeTl = (dm: string, s: string, b: string, lyS: string, lyB: string) => ({
      active_luck_context: {
        dayun: makeManualTimingPillar(lyS, lyB, dm),
        liunian: makeManualTimingPillar(lyS, lyB, dm),
        liuyue: makeManualTimingPillar(lyS, lyB, dm),
        liuri: makeManualTimingPillar(s, b, dm),
      },
      timing_interactions: [],
    });

    // 身弱木命遇庚午七杀：无印无食（七杀攻身无制） vs 原局有壬子/癸亥印（杀印相生） vs 原局有丙午食神（食神制杀）
    // 注意：未(己丁乙)、戌(戊辛丁)、卯(乙) 均不含壬癸印星与丙火食神，且卯为真实木根（非从弱）
    const bareWeakWood = {
      day_master: '甲',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '戊', '戌', '甲'),
        makeManualPillar('month', '己', '未', '甲'),
        makeManualPillar('day', '甲', '卯', '甲'),
        makeManualPillar('hour', '己', '未', '甲'),
      ],
    };
    const sealAssistedWood = {
      day_master: '甲',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '壬', '子', '甲'), // 正/偏印通关化杀
        makeManualPillar('month', '癸', '亥', '甲'),
        makeManualPillar('day', '甲', '寅', '甲'),
        makeManualPillar('hour', '壬', '子', '甲'),
      ],
    };
    const shiShenWood = {
      day_master: '甲',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '丙', '寅', '甲'), // 食神制杀
        makeManualPillar('month', '丙', '午', '甲'),
        makeManualPillar('day', '甲', '寅', '甲'),
        makeManualPillar('hour', '丙', '寅', '甲'),
      ],
    };
    const shaAttack = computeDailyMetricsFromBundle(
      { chart: bareWeakWood, timeline: makeTl('甲', '庚', '午', '戊', '戌') },
      makeTl('甲', '己', '巳', '戊', '戌'),
      '2026-10-15',
    );
    const shaYinFlow = computeDailyMetricsFromBundle(
      { chart: sealAssistedWood, timeline: makeTl('甲', '庚', '戌', '壬', '子') },
      makeTl('甲', '己', '酉', '壬', '子'),
      '2026-12-15',
    );
    const shiShenControl = computeDailyMetricsFromBundle(
      { chart: shiShenWood, timeline: makeTl('甲', '庚', '戌', '丙', '午') },
      makeTl('甲', '己', '酉', '丙', '午'),
      '2026-06-15',
    );
    assert.ok(
      dimScore(shaYinFlow, 'work') > dimScore(shaAttack, 'work') + 15,
      `杀印相生 (${dimScore(shaYinFlow, 'work')}) must beat 七杀攻身无制 (${dimScore(shaAttack, 'work')})`,
    );
    assert.ok(
      dimScore(shiShenControl, 'work') > dimScore(shaAttack, 'work') + 15,
      `食神制杀 (${dimScore(shiShenControl, 'work')}) must beat 七杀攻身无制 (${dimScore(shaAttack, 'work')})`,
    );

    // 伤官见官无救 vs 官印相生
    const officerChart = {
      day_master: '甲',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '甲', '寅', '甲'),
        makeManualPillar('month', '辛', '酉', '甲'), // 正官月提纲
        makeManualPillar('day', '甲', '寅', '甲'),
        makeManualPillar('hour', '甲', '子', '甲'),
      ],
    };
    const shangGuanWork = computeDailyMetricsFromBundle(
      { chart: officerChart, timeline: makeTl('甲', '丁', '卯', '甲', '寅') }, // 丁伤官见辛官 + 卯冲月提纲酉
      makeTl('甲', '丙', '寅', '甲', '寅'),
      '2026-02-15',
    );
    const guanYinWork = computeDailyMetricsFromBundle(
      { chart: officerChart, timeline: makeTl('甲', '癸', '辰', '甲', '寅') }, // 癸正印 + 辰六合月提纲酉
      makeTl('甲', '壬', '卯', '甲', '寅'),
      '2026-02-15',
    );
    assert.ok(
      dimScore(guanYinWork, 'work') >= dimScore(shangGuanWork, 'work') + 30,
      `官印相生+合提纲 (${dimScore(guanYinWork, 'work')}) must strongly beat 伤官见官+冲提纲 (${dimScore(shangGuanWork, 'work')})`,
    );
  });

  await run('人际维度(social)：宾主合取与食伤流通助益 vs 宾位六穿/无礼之刑扣减（零天乙贵人）', () => {
    // 月支午、年支辰：未六合月支午（宾位合），丑六穿月支午（宾位穿）
    const chart = {
      day_master: '甲',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '丙', '辰', '甲'),
        makeManualPillar('month', '甲', '午', '甲'),
        makeManualPillar('day', '甲', '寅', '甲'),
        makeManualPillar('hour', '丙', '寅', '甲'),
      ],
    };
    const makeTl = (s: string, b: string) => ({
      active_luck_context: {
        dayun: makeManualTimingPillar('丙', '申', '甲'),
        liunian: makeManualTimingPillar('丙', '午', '甲'),
        liuyue: makeManualTimingPillar('甲', '午', '甲'),
        liuri: makeManualTimingPillar(s, b, '甲'),
      },
      timing_interactions: [],
    });

    const guestComboFlow = computeDailyMetricsFromBundle({ chart, timeline: makeTl('丙', '未') }, makeTl('乙', '午'), '2026-06-15');
    const guestPierced = computeDailyMetricsFromBundle({ chart, timeline: makeTl('辛', '丑') }, makeTl('庚', '子'), '2026-06-15');
    assert.ok(
      dimScore(guestComboFlow, 'social') >= dimScore(guestPierced, 'social') + 20,
      `宾位六合+食神流通 (${dimScore(guestComboFlow, 'social')}) must strongly beat 宾位六穿 (${dimScore(guestPierced, 'social')})`,
    );
  });

  await run('心境维度(mind)：冬夏寒暖燥湿调候 + 枭神夺食 + 主位护体与阳刃冲', () => {
    const makeTl = (dm: string, s: string, b: string, lyS: string, lyB: string) => ({
      active_luck_context: {
        dayun: makeManualTimingPillar(lyS, lyB, dm),
        liunian: makeManualTimingPillar(lyS, lyB, dm),
        liuyue: makeManualTimingPillar(lyS, lyB, dm),
        liuri: makeManualTimingPillar(s, b, dm),
      },
      timing_interactions: [],
    });

    // 1) 冬月(子月)寒命：丙午暖火调候 vs 壬子寒水加重（选无日支冲的日支辰）
    const winterChart = {
      day_master: '甲',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '庚', '申', '甲'),
        makeManualPillar('month', '戊', '子', '甲'),
        makeManualPillar('day', '甲', '辰', '甲'),
        makeManualPillar('hour', '乙', '亥', '甲'),
      ],
    };
    const winterWarmed = computeDailyMetricsFromBundle(
      { chart: winterChart, timeline: makeTl('甲', '丙', '寅', '戊', '子') }, // 火暖+不冲月支子
      makeTl('甲', '乙', '丑', '戊', '子'),
      '2026-12-15',
    );
    const winterFrozen = computeDailyMetricsFromBundle(
      { chart: winterChart, timeline: makeTl('甲', '壬', '亥', '戊', '子') }, // 寒水加重
      makeTl('甲', '辛', '戌', '戊', '子'),
      '2026-12-15',
    );
    assert.ok(
      dimScore(winterWarmed, 'mind') >= dimScore(winterFrozen, 'mind') + 15,
      `冬寒得火调候 (${dimScore(winterWarmed, 'mind')}) must strongly beat 寒水加重 (${dimScore(winterFrozen, 'mind')})`,
    );

    // 2) 夏月(午月)燥命：壬子润水调候 vs 丙午火燥加重（日支辰不冲午/子）
    const summerChart = {
      day_master: '甲',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '丙', '寅', '甲'),
        makeManualPillar('month', '甲', '午', '甲'),
        makeManualPillar('day', '甲', '辰', '甲'),
        makeManualPillar('hour', '丁', '卯', '甲'),
      ],
    };
    const summerCooled = computeDailyMetricsFromBundle(
      { chart: summerChart, timeline: makeTl('甲', '癸', '亥', '甲', '午') }, // 癸亥润水不冲午
      makeTl('甲', '壬', '戌', '甲', '午'),
      '2026-06-15',
    );
    const summerScorched = computeDailyMetricsFromBundle(
      { chart: summerChart, timeline: makeTl('甲', '丙', '巳', '甲', '午') }, // 火燥加重
      makeTl('甲', '乙', '辰', '甲', '午'),
      '2026-06-15',
    );
    assert.ok(
      dimScore(summerCooled, 'mind') >= dimScore(summerScorched, 'mind') + 15,
      `夏燥得水调候 (${dimScore(summerCooled, 'mind')}) must strongly beat 火燥加重 (${dimScore(summerScorched, 'mind')})`,
    );

    // 3) 枭神夺食无财救：甲木带丙食神无财，流日壬申（偏印夺食） vs 癸亥（正印温和）
    const shiShenNoWealth = {
      day_master: '甲',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '丙', '寅', '甲'),
        makeManualPillar('month', '丙', '寅', '甲'),
        makeManualPillar('day', '甲', '子', '甲'),
        makeManualPillar('hour', '乙', '亥', '甲'),
      ],
    };
    const xiaoYinAttack = computeDailyMetricsFromBundle(
      { chart: shiShenNoWealth, timeline: makeTl('甲', '壬', '申', '丙', '寅') }, // 壬偏印夺丙食神
      makeTl('甲', '辛', '未', '丙', '寅'),
      '2026-02-15',
    );
    const zhengYinCalm = computeDailyMetricsFromBundle(
      { chart: shiShenNoWealth, timeline: makeTl('甲', '癸', '亥', '丙', '寅') },
      makeTl('甲', '壬', '戌', '丙', '寅'),
      '2026-02-15',
    );
    assert.ok(
      dimScore(zhengYinCalm, 'mind') >= dimScore(xiaoYinAttack, 'mind') + 20,
      `正印安稳 (${dimScore(zhengYinCalm, 'mind')}) must strongly beat 枭神夺食无财 (${dimScore(xiaoYinAttack, 'mind')})`,
    );
  });

  await run('60日完整甲子周期扫描：6类命盘三档俱全、单日五维此消彼长(avg>=16)、非简单平均、昨日连续精确', async () => {
    const charts = [
      { label: 'WeakWinterWater', y: 1995, m: 12, d: 18, h: 14, min: 30, gender: 'female' as const, startDate: '2026-10-15' },
      { label: 'StrongSummerFire', y: 1990, m: 6, d: 20, h: 12, min: 0, gender: 'male' as const, startDate: '2026-10-15' },
      { label: 'BalancedAutumnMetal', y: 1988, m: 9, d: 15, h: 8, min: 15, gender: 'male' as const, startDate: '2026-10-15' },
      { label: 'UnknownHour3Pillar', y: 1992, m: 3, d: 22, gender: 'female' as const, unknownHour: true, startDate: '2026-10-15' },
      { label: 'YangRenGengZi', y: 1995, m: 11, d: 5, h: 22, min: 30, gender: 'male' as const, startDate: '2026-05-15' },
      { label: 'ChildhoodTongXian', y: 2024, m: 5, d: 10, h: 8, min: 0, gender: 'female' as const, startDate: '2026-06-01' },
    ];

    for (const spec of charts) {
      const ctx = await buildRealChartContext(spec);
      const flows: number[] = [];
      const dailySpreads: number[] = [];
      let nonAverageDays = 0;
      const dimScores: Record<string, number[]> = {
        work: [], wealth: [], love: [], social: [], mind: [],
      };
      const bands = new Set<string>();
      let previousFlow: number | null = null;
      let curDate = spec.startDate;
      let totalComputeMs = 0;

      for (let i = 0; i < 60; i += 1) {
        const prevDate = shiftYmd(curDate, -1);
        const tlToday = buildBaziLuckTimelineFromProfile(ctx.profile, { day: curDate });
        const tlYest = buildBaziLuckTimelineFromProfile(ctx.profile, { day: prevDate });

        const bundle = {
          profile: ctx.profile,
          chart: {
            day_master: ctx.chart.dayMaster,
            day_master_element: ctx.chart.dayMasterElement,
            hour_precision: ctx.includeHour ? 'known' as const : 'unknown' as const,
            pillars: ctx.pillars,
          },
          timeline: tlToday,
          zipingStructureFacts: ctx.zipingStructureFacts,
        };

        const t0 = performance.now();
        const zh = computeDailyMetricsFromBundle(bundle, tlYest, curDate, 'zh-Hans');
        totalComputeMs += performance.now() - t0;

        assertValidMetricsContract(zh, 'zh-Hans', ctx.includeHour ? 'known' : 'unknown');

        if (previousFlow !== null) {
          assert.equal(
            zh.yesterday_flow_index,
            previousFlow,
            `${spec.label} ${curDate}: yesterday_flow_index must match prior day flow_index`,
          );
          assert.equal(
            zh.delta_vs_yesterday,
            zh.flow_index - previousFlow,
            `${spec.label} ${curDate}: delta_vs_yesterday must equal today - yesterday`,
          );
        }
        previousFlow = zh.flow_index;

        if (i % 15 === 0) {
          const en = computeDailyMetricsFromBundle(bundle, tlYest, curDate, 'en');
          assertValidMetricsContract(en, 'en', ctx.includeHour ? 'known' : 'unknown');
          assert.equal(en.flow_index, zh.flow_index);
          assert.equal(en.yesterday_flow_index, zh.yesterday_flow_index);
          assert.equal(en.delta_vs_yesterday, zh.delta_vs_yesterday);
          assert.equal(en.flow_band, zh.flow_band);
          assert.deepEqual(
            en.dimensions.map((d) => ({ key: d.key, score: d.score })),
            zh.dimensions.map((d) => ({ key: d.key, score: d.score })),
          );
          assert.deepEqual(localizeDailyMetrics(zh, 'en'), en);
        }

        flows.push(zh.flow_index);
        bands.add(zh.flow_band);
        const vals = zh.dimensions.map((d) => d.score);
        dailySpreads.push(Math.max(...vals) - Math.min(...vals));
        const naiveAvg = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
        if (Math.abs(zh.flow_index - naiveAvg) >= 2) {
          nonAverageDays += 1;
        }
        for (const d of zh.dimensions) {
          dimScores[d.key].push(d.score);
        }

        curDate = shiftYmd(curDate, 1);
      }

      const flowRange = Math.max(...flows) - Math.min(...flows);
      const avgSpread = dailySpreads.reduce((a, b) => a + b, 0) / dailySpreads.length;
      const avgMs = totalComputeMs / 60;
      assert.ok(flowRange >= 28, `${spec.label} flow_index range too flat: ${flowRange}`);
      assert.equal(
        bands.size,
        3,
        `${spec.label} should exhibit all 3 flow bands across 60 days, got: ${[...bands].join(',')}`,
      );
      assert.ok(
        avgSpread >= 16,
        `${spec.label} within-day cross-dimension spread too flat (anti-uniformity): avg(max-min)=${avgSpread.toFixed(1)}`,
      );
      assert.ok(
        nonAverageDays >= 20,
        `${spec.label} flow_index appears too close to naive arithmetic average (${nonAverageDays}/60 days differed)`,
      );
      assert.ok(avgMs < 15, `${spec.label} compute too slow: ${avgMs.toFixed(2)}ms/day`);

      for (const key of DAILY_METRICS_DIMENSION_KEYS) {
        const arr = dimScores[key];
        const range = Math.max(...arr) - Math.min(...arr);
        assert.ok(range >= 35, `${spec.label} dimension ${key} range too narrow: ${range}`);
      }
    }
  });

  await run('特殊从格（从弱 / 从旺）与普通局在同日干支下呈现真实的喜忌反转，且三柱绝不触发从格', () => {
    const followWeakChart = {
      day_master: '乙',
      day_master_element: '木',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '辛', '酉', '乙'),
        makeManualPillar('month', '丁', '酉', '乙'),
        makeManualPillar('day', '乙', '巳', '乙'),
        makeManualPillar('hour', '丙', '戌', '乙'),
      ],
    };
    const threePillarWeak = {
      day_master: '乙',
      day_master_element: '木',
      hour_precision: 'unknown' as const,
      pillars: followWeakChart.pillars.slice(0, 3),
    };

    const baseTiming = (liuriStem: string, liuriBranch: string) => ({
      active_luck_context: {
        dayun: makeManualTimingPillar('庚', '申', '乙'),
        liunian: makeManualTimingPillar('丙', '午', '乙'),
        liuyue: makeManualTimingPillar('丁', '酉', '乙'),
        liuri: makeManualTimingPillar(liuriStem, liuriBranch, '乙'),
      },
      timing_interactions: [],
    });

    const fwWater = computeDailyMetricsFromBundle(
      { chart: followWeakChart, timeline: baseTiming('壬', '子') },
      baseTiming('辛', '亥'),
      '2026-09-20',
    );
    const tpWater = computeDailyMetricsFromBundle(
      { chart: threePillarWeak, timeline: baseTiming('壬', '子') },
      baseTiming('辛', '亥'),
      '2026-09-20',
    );
    assert.ok(
      tpWater.flow_index > fwWater.flow_index,
      `3-pillar weak chart must favor Resource water (got ${tpWater.flow_index}) vs 4-pillar follow-weak disfavoring Resource (got ${fwWater.flow_index})`,
    );

    const followStrongChart = {
      day_master: '癸',
      day_master_element: '水',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '辛', '酉', '癸'),
        makeManualPillar('month', '庚', '子', '癸'),
        makeManualPillar('day', '癸', '酉', '癸'),
        makeManualPillar('hour', '壬', '子', '癸'),
      ],
    };
    const threePillarStrong = {
      day_master: '癸',
      day_master_element: '水',
      hour_precision: 'unknown' as const,
      pillars: followStrongChart.pillars.slice(0, 3),
    };
    const strongTiming = (liuriStem: string, liuriBranch: string) => ({
      active_luck_context: {
        dayun: makeManualTimingPillar('辛', '丑', '癸'),
        liunian: makeManualTimingPillar('丙', '午', '癸'),
        liuyue: makeManualTimingPillar('庚', '子', '癸'),
        liuri: makeManualTimingPillar(liuriStem, liuriBranch, '癸'),
      },
      timing_interactions: [],
    });
    const fsOfficer = computeDailyMetricsFromBundle(
      { chart: followStrongChart, timeline: strongTiming('戊', '辰') },
      strongTiming('丁', '卯'),
      '2026-12-20',
    );
    const tpStrongOfficer = computeDailyMetricsFromBundle(
      { chart: threePillarStrong, timeline: strongTiming('戊', '辰') },
      strongTiming('丁', '卯'),
      '2026-12-20',
    );
    assert.ok(
      tpStrongOfficer.flow_index > fsOfficer.flow_index,
      `3-pillar strong chart must favor Officer control (got ${tpStrongOfficer.flow_index}) vs 4-pillar follow-strong disfavoring Officer (got ${fsOfficer.flow_index})`,
    );
    assertValidMetricsContract(fwWater, 'zh-Hans', 'known');
    assertValidMetricsContract(tpWater, 'zh-Hans', 'unknown');
    assertValidMetricsContract(fsOfficer, 'zh-Hans', 'known');
  });

  await run('未知时辰严格三柱隔离：即使底层对象带入内部午时柱也绝不泄漏或影响结果', () => {
    const year = makeManualPillar('year', '甲', '子', '己');
    const month = makeManualPillar('month', '乙', '未', '己');
    const day = makeManualPillar('day', '己', '丑', '己');
    const fakeNoonA = makeManualPillar('hour', '庚', '午', '己');
    const fakeNoonB = makeManualPillar('hour', '丙', '寅', '己');

    const tlToday = {
      active_luck_context: {
        dayun: makeManualTimingPillar('丁', '卯', '己'),
        liunian: makeManualTimingPillar('丙', '午', '己'),
        liuyue: makeManualTimingPillar('乙', '未', '己'),
        liuri: makeManualTimingPillar('甲', '子', '己'),
      },
      timing_interactions: [],
    };
    const tlYest = {
      active_luck_context: {
        ...tlToday.active_luck_context,
        liuri: makeManualTimingPillar('癸', '亥', '己'),
      },
      timing_interactions: [],
    };

    const mOnly3 = computeDailyMetricsFromBundle(
      { profile: { gender: 'female' }, chart: { day_master: '己', hour_precision: 'unknown', pillars: [year, month, day] }, timeline: tlToday },
      tlYest,
      '2026-07-23',
    );
    const mWithFakeA = computeDailyMetricsFromBundle(
      { profile: { gender: 'female' }, chart: { day_master: '己', hour_precision: 'unknown', pillars: [year, month, day, fakeNoonA] }, timeline: tlToday },
      tlYest,
      '2026-07-23',
    );
    const mWithFakeB = computeDailyMetricsFromBundle(
      { profile: { gender: 'female' }, chart: { day_master: '己', hour_precision: 'unknown', pillars: [year, month, day, fakeNoonB] }, timeline: tlToday },
      tlYest,
      '2026-07-23',
    );

    assert.deepEqual(mWithFakeA, mOnly3, 'unknown hour must ignore any injected hour pillar A');
    assert.deepEqual(mWithFakeB, mOnly3, 'unknown hour must ignore any injected hour pillar B');
    assert.equal(mOnly3.hour_precision, 'unknown');

    const mKnownA = computeDailyMetricsFromBundle(
      { profile: { gender: 'female' }, chart: { day_master: '己', hour_precision: 'known', pillars: [year, month, day, fakeNoonA] }, timeline: tlToday },
      tlYest,
      '2026-07-23',
    );
    assert.equal(mKnownA.hour_precision, 'known');
    assert.notDeepEqual(mKnownA.dimensions, mOnly3.dimensions, 'known hour pillar should genuinely participate');
  });

  await run('阳刃严格仅限五阳干 + 盲派反反转护主位（冲日支坐财官必落压不作合入主位）', () => {
    const jiaChart = {
      day_master: '甲',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '丙', '寅', '甲'),
        makeManualPillar('month', '辛', '卯', '甲'),
        makeManualPillar('day', '甲', '戌', '甲'),
        makeManualPillar('hour', '壬', '申', '甲'),
      ],
    };
    const makeTl = (s: string, b: string) => ({
      active_luck_context: {
        dayun: makeManualTimingPillar('戊', '子', '甲'),
        liunian: makeManualTimingPillar('丙', '午', '甲'),
        liuyue: makeManualTimingPillar('庚', '寅', '甲'),
        liuri: makeManualTimingPillar(s, b, '甲'),
      },
      timing_interactions: [],
    });

    const antiInversion = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: jiaChart, timeline: makeTl('己', '辰') },
      makeTl('戊', '卯'),
      '2026-02-15',
    );
    const authenticCapture = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: jiaChart, timeline: makeTl('己', '卯') },
      makeTl('戊', '寅'),
      '2026-02-15',
    );
    assert.ok(
      authenticCapture.flow_index >= antiInversion.flow_index + 12,
      `Authentic capture (${authenticCapture.flow_index}) must strongly beat clashed-host anti-inversion (${antiInversion.flow_index})`,
    );
    assert.equal(
      antiInversion.flow_band,
      'recharge',
      `Clashed-host anti-inversion must fall into recharge band, got ${antiInversion.flow_band} (${antiInversion.flow_index})`,
    );

    // Authentic 60-Jiazi non-vault anti-inversion: 日柱甲寅，己亥(甲己合+寅亥六合) vs 己巳(甲己合但寅巳六穿伤主位)
    const jiaYinChart = {
      ...jiaChart,
      pillars: [
        makeManualPillar('year', '丙', '寅', '甲'),
        makeManualPillar('month', '辛', '卯', '甲'),
        makeManualPillar('day', '甲', '寅', '甲'),
        makeManualPillar('hour', '戊', '辰', '甲'),
      ],
    };
    const pureCapture = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: jiaYinChart, timeline: makeTl('己', '亥') },
      makeTl('戊', '戌'),
      '2026-02-15',
    );
    const piercedAntiInversion = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: jiaYinChart, timeline: makeTl('己', '巳') },
      makeTl('戊', '辰'),
      '2026-02-15',
    );
    assert.ok(
      pureCapture.flow_index >= piercedAntiInversion.flow_index + 15,
      `Pure 60-Jiazi capture 己亥 (${pureCapture.flow_index}) must beat host-pierced anti-inversion 己巳 (${piercedAntiInversion.flow_index}) by >= 15`,
    );

    const yangRenClash = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: jiaChart, timeline: makeTl('辛', '酉') },
      makeTl('庚', '申'),
      '2026-02-15',
    );
    const calmDay = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: jiaChart, timeline: makeTl('丁', '亥') },
      makeTl('丙', '戌'),
      '2026-02-15',
    );
    assert.ok(
      dimScore(calmDay, 'mind') >= dimScore(yangRenClash, 'mind') + 15,
      `Yang-Ren clash mind (${dimScore(yangRenClash, 'mind')}) must drop well below peaceful day (${dimScore(calmDay, 'mind')})`,
    );
  });

  await run('时干五合不误判为天干相冲：未受冲时柱遇天干五合助益合取，同性相冲（如甲庚）仍扣分', () => {
    const renChart = {
      day_master: '壬',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '壬', '寅', '壬'),
        makeManualPillar('month', '庚', '申', '壬'),
        makeManualPillar('day', '壬', '子', '壬'),
        makeManualPillar('hour', '乙', '亥', '壬'),
      ],
    };
    const makeTl = (s: string, b: string) => ({
      active_luck_context: {
        dayun: makeManualTimingPillar('壬', '戌', '壬'),
        liunian: makeManualTimingPillar('丙', '午', '壬'),
        liuyue: makeManualTimingPillar('甲', '午', '壬'),
        liuri: makeManualTimingPillar(s, b, '壬'),
      },
      timing_interactions: [],
    });

    const hourFiveCombo = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: renChart, timeline: makeTl('庚', '辰') },
      makeTl('己', '卯'),
      '2026-06-20',
    );
    const sameBranchNeutral = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: renChart, timeline: makeTl('壬', '辰') },
      makeTl('辛', '卯'),
      '2026-06-20',
    );
    assert.ok(
      hourFiveCombo.flow_index > sameBranchNeutral.flow_index,
      `Hour stem 5-combo 庚辰 (${hourFiveCombo.flow_index}) must beat non-combining same-branch 壬辰 (${sameBranchNeutral.flow_index})`,
    );
    assert.ok(
      dimScore(hourFiveCombo, 'social') > dimScore(sameBranchNeutral, 'social'),
      `Hour 5-combo social (${dimScore(hourFiveCombo, 'social')}) must exceed neutral (${dimScore(sameBranchNeutral, 'social')})`,
    );

    // 2. 同性相冲（丁辛冲）vs 同地支无冲（己未）：丙火日主、时柱辛卯（正财坐时干），同为未支 60 甲子
    //    丁未：丁辛同性相冲（isStemControlClash = true），震荡时柱主位并劫夺时干正财
    //    己未：同地支未，己不冲辛反而食伤生财，时柱安稳
    const bingChart = {
      day_master: '丙',
      hour_precision: 'known' as const,
      pillars: [
        makeManualPillar('year', '丙', '寅', '丙'),
        makeManualPillar('month', '甲', '午', '丙'),
        makeManualPillar('day', '丙', '辰', '丙'),
        makeManualPillar('hour', '辛', '卯', '丙'),
      ],
    };
    const makeBingTl = (s: string, b: string) => ({
      active_luck_context: {
        dayun: makeManualTimingPillar('戊', '戌', '丙'),
        liunian: makeManualTimingPillar('丙', '午', '丙'),
        liuyue: makeManualTimingPillar('甲', '午', '丙'),
        liuri: makeManualTimingPillar(s, b, '丙'),
      },
      timing_interactions: [],
    });
    const hourSamePolClash = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: bingChart, timeline: makeBingTl('丁', '未') },
      makeBingTl('丙', '午'),
      '2026-06-20',
    );
    const hourUnclashed = computeDailyMetricsFromBundle(
      { profile: { gender: 'male' }, chart: bingChart, timeline: makeBingTl('己', '未') },
      makeBingTl('戊', '午'),
      '2026-06-20',
    );
    assert.ok(
      hourUnclashed.flow_index > hourSamePolClash.flow_index,
      `Same-polarity hour stem clash 丁未 (${hourSamePolClash.flow_index}) must score below unclashed 己未 (${hourUnclashed.flow_index})`,
    );
    assert.ok(
      dimScore(hourUnclashed, 'mind') > dimScore(hourSamePolClash, 'mind'),
      `Same-polarity hour stem clash mind (${dimScore(hourSamePolClash, 'mind')}) must drop below unclashed (${dimScore(hourUnclashed, 'mind')})`,
    );
  });

  await run('跨节气/跨立春/闰年边界 + 男女命：POST (Bundle) 与 GET 回填 (FactPackage) 100% 数值一致', async () => {
    for (const gender of ['male', 'female'] as const) {
      const ctx = await buildRealChartContext({
        label: `BoundaryCheck-${gender}`,
        y: 1995,
        m: 11,
        d: 5,
        h: 22,
        min: 30,
        gender,
      });

      const boundaryDates = [
        '2024-02-29',
        '2024-03-01',
        '2026-02-03',
        '2026-02-04',
        '2026-02-05',
        '2026-11-07',
        '2026-12-07',
      ];

      for (const day of boundaryDates) {
        const prev = shiftYmd(day, -1);
        const tlToday = buildBaziLuckTimelineFromProfile(ctx.profile, { day });
        const tlYest = buildBaziLuckTimelineFromProfile(ctx.profile, { day: prev });

        const bundle = {
          profile: ctx.profile,
          chart: {
            day_master: ctx.chart.dayMaster,
            day_master_element: ctx.chart.dayMasterElement,
            hour_precision: 'known' as const,
            pillars: ctx.pillars,
            mingli_facts: { rule_version: 'mingli_interactions_v1', natal_interactions: [] },
          },
          timeline: tlToday,
          zipingStructureFacts: ctx.zipingStructureFacts,
        };

        const fromBundle = computeDailyMetricsFromBundle(bundle, tlYest, day, 'zh-Hans');
        const facts = buildDailyFortuneFactPackage(bundle as any, day, 'Asia/Shanghai', null);
        const fromFacts = computeDailyMetricsFromFactPackage(facts, 'zh-Hans');

        assert.deepEqual(
          fromFacts,
          fromBundle,
          `POST bundle and GET fact-package backfill must match 100% for ${gender} on boundary date ${day}`,
        );
        assertValidMetricsContract(fromBundle, 'zh-Hans', 'known');
      }
    }
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
