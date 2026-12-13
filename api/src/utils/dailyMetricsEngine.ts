/**
 * 首页日运「今日节律与五维生活指标」纯确定性计算引擎（daily_metrics_v2）
 * 理论基底：纯正「五行流通 + 子平喜忌格局 + 盲派做功护体」
 *
 * 设计约束（硬不变量）：
 * 1. 纯确定性函数：零 LLM 调用、零随机数、零用户画像/MBTI/偏好快照依赖、零神煞迷信加权。
 * 2. 严格禁绝星运/自坐等衍生星宫口径（不读取、不参与任何计算）。
 * 3. 未知时辰（hour_precision === 'unknown'）严格仅使用年/月/日三柱，
 *    绝不伪造午时兜底，绝不复用包含内部午时兜底的旧四柱加权五行，并禁用从格分支。
 * 4. 阳刃严格仅限五阳干（甲卯 / 丙戊午 / 庚酉 / 壬子）；五阴干使用阴干劫财旺支（寅巳申亥），绝不设阳刃、绝不用墓库支。
 * 5. 天干相冲严格复用 mingliInteractionEngine.isStemControlClash（十组同性克冲，与天干五合零重叠）。
 * 6. 昨日对比（delta_vs_yesterday）由完全相同的单日纯函数在 effective_date - 1 天上算出。
 * 7. POST (Bundle) 与 GET 回填 (FactPackage) 包括性别配偶星逻辑在内 100% 数值一致。
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Solar } = require('lunar-javascript') as { Solar: any };

import {
  DAILY_METRICS_VERSION,
  DailyFortuneFactPackage,
  DailyFortuneHiddenStem,
  DailyFortuneMingliInteraction,
  DailyFortunePillar,
  DailyFortuneTimingPillar,
  DailyMetricsDimensionKey,
  DailyMetricsFlowBand,
  DailyMetricsResult,
} from '../models/DailyFortune';
import {
  GAN_WUXING,
  MONTH_SEASON_STAGE,
  PillarData,
  WUXING_CONTROLS,
  WuxingElement,
  ZHI_HIDDEN_QI_WEIGHTS,
  ZHI_WUXING,
  buildDailyLuckData,
  buildHiddenStemData,
} from './baziCalculator';
import {
  BRANCH_BREAKS,
  BRANCH_CLASHES,
  BRANCH_HARMS,
  BRANCH_PUNISHMENTS,
  BRANCH_SIX_COMBINATIONS,
  BRANCH_THREE_HARMONIES,
  BRANCH_THREE_MEETINGS,
  STEM_COMBINATIONS,
} from './ganZhiRelationRules';
import { SupportedLocale } from './locale';
import {
  LU_BRANCH_BY_STEM,
  YANG_REN_BRANCH_BY_YANG_STEM,
  YIN_JIE_CAI_PEAK_BRANCH_BY_YIN_STEM,
  buildMangpaiStructureFacts,
} from './mangpaiStructureFacts';
import {
  buildTimingMingliInteractions,
  isStemControlClash,
} from './mingliInteractionEngine';
import { buildPatternCandidates } from './patternJudgement';
import {
  PATTERN_RULES_BY_TEN_GOD,
  ZipingStructureFactsResult,
  buildZipingStructureFacts,
} from './zipingStructureFacts';

const HEAVENLY_STEMS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'] as const;
const EARTHLY_BRANCHES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'] as const;
const FIVE_ELEMENTS: readonly WuxingElement[] = ['木', '火', '土', '金', '水'];

const TEN_GOD_LIST = [
  '比肩', '劫财', '食神', '伤官', '正财', '偏财', '正官', '七杀', '正印', '偏印',
] as const;

type TenGodName = typeof TEN_GOD_LIST[number];
type NormalizedGender = 'male' | 'female' | 'unknown';

const WUXING_GENERATES: Readonly<Record<WuxingElement, WuxingElement>> = {
  木: '火',
  火: '土',
  土: '金',
  金: '水',
  水: '木',
};

const WUXING_CONTROLLED_BY: Readonly<Record<WuxingElement, WuxingElement>> = {
  木: '金',
  火: '水',
  土: '木',
  金: '火',
  水: '土',
};

const WUXING_GENERATED_BY: Readonly<Record<WuxingElement, WuxingElement>> = {
  木: '水',
  火: '木',
  土: '火',
  金: '土',
  水: '金',
};

const GAN_IS_YANG: Readonly<Record<string, boolean>> = {
  甲: true,
  丙: true,
  戊: true,
  庚: true,
  壬: true,
  乙: false,
  丁: false,
  己: false,
  辛: false,
  癸: false,
};

/** 盲派地支暗合五组（不与半合重叠） */
const HIDDEN_COMBINATION_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['寅', '丑'],
  ['午', '亥'],
  ['卯', '申'],
  ['子', '巳'],
  ['寅', '未'],
];

const BRANCH_SELF_PUNISHMENTS = new Set(['辰', '午', '酉', '亥']);

const STORAGE_ELEMENT_BY_BRANCH: Readonly<Record<string, WuxingElement>> = {
  辰: '水',
  戌: '火',
  丑: '金',
  未: '木',
};

const COLD_MONTHS = new Set(['亥', '子', '丑']);
const HOT_DRY_MONTHS = new Set(['巳', '午', '未', '戌']);
const WET_EARTH_BRANCHES = new Set(['辰', '丑']);
const DRY_EARTH_BRANCHES = new Set(['未', '戌']);

const SEASON_STATE_BY_MONTH_BRANCH: Readonly<Record<string, Record<WuxingElement, string>>> = {
  寅: { 木: '旺', 火: '相', 水: '休', 金: '囚', 土: '死' },
  卯: { 木: '旺', 火: '相', 水: '休', 金: '囚', 土: '死' },
  巳: { 火: '旺', 土: '相', 木: '休', 水: '囚', 金: '死' },
  午: { 火: '旺', 土: '相', 木: '休', 水: '囚', 金: '死' },
  申: { 金: '旺', 水: '相', 土: '休', 火: '囚', 木: '死' },
  酉: { 金: '旺', 水: '相', 土: '休', 火: '囚', 木: '死' },
  亥: { 水: '旺', 木: '相', 金: '休', 土: '囚', 火: '死' },
  子: { 水: '旺', 木: '相', 金: '休', 土: '囚', 火: '死' },
  辰: { 土: '旺', 金: '相', 火: '休', 木: '囚', 水: '死' },
  戌: { 土: '旺', 金: '相', 火: '休', 木: '囚', 水: '死' },
  丑: { 土: '旺', 金: '相', 火: '休', 木: '囚', 水: '死' },
  未: { 土: '旺', 金: '相', 火: '休', 木: '囚', 水: '死' },
};

const FLOW_LABELS: Readonly<Record<SupportedLocale, Record<DailyMetricsFlowBand, string>>> = {
  'zh-Hans': {
    high: '今日时运',
    steady: '今日时运',
    recharge: '今日时运',
  },
  en: {
    high: 'Daily Timing',
    steady: 'Daily Timing',
    recharge: 'Daily Timing',
  },
};

const DIMENSION_LABELS: Readonly<Record<SupportedLocale, Record<DailyMetricsDimensionKey, string>>> = {
  'zh-Hans': {
    work: '工作',
    wealth: '财运',
    love: '感情',
    social: '人际',
    mind: '心境',
  },
  en: {
    work: 'Work',
    wealth: 'Money',
    love: 'Love',
    social: 'People',
    mind: 'Mind',
  },
};

interface NormalizedHiddenStem {
  stem: string;
  tenGod: string;
  element: WuxingElement;
}

interface NormalizedPillar {
  stem: string;
  branch: string;
  ganZhi: string;
  stemElement: WuxingElement;
  branchElement: WuxingElement;
  tenGodStem: string;
  hiddenStems: NormalizedHiddenStem[];
  voidInfo?: string;
}

interface NormalizedNatalChart {
  dayMaster: string;
  dayElement: WuxingElement;
  gender: NormalizedGender;
  hourPrecision: 'known' | 'unknown';
  year: NormalizedPillar;
  month: NormalizedPillar;
  day: NormalizedPillar;
  hour: NormalizedPillar | null;
}

interface NormalizedTimingContext {
  dayun: NormalizedPillar | null;
  liunian: NormalizedPillar;
  liuyue: NormalizedPillar;
  liuri: NormalizedPillar;
  timingInteractions?: ReadonlyArray<Pick<DailyFortuneMingliInteraction, 'relation' | 'full_match' | 'transform_element' | 'source' | 'participants' | 'activated_palaces'>>;
}

interface NatalVaultRecord {
  position: 'year' | 'month' | 'day' | 'hour';
  branch: string;
  storageElement: WuxingElement;
  isHost: boolean;
  containsWealth: boolean;
  containsOfficer: boolean;
  containsResource: boolean;
  containsOutput: boolean;
}

interface NatalZipingModel {
  zipingFacts: ZipingStructureFactsResult;
  dmStrength: number;
  hasFollowWeak: boolean;
  hasFollowStrong: boolean;
  elementAffinity: Record<WuxingElement, number>;
  tenGodAffinity: Record<TenGodName, number>;
  primaryPatternTenGods: string[];
  natalTenGods: Set<string>;
  natalHiddenElements: Set<WuxingElement>;
  natalAllElements: Set<WuxingElement>;
  natalElementWeights: Record<WuxingElement, number>;
  tiaohouSuggestedElements: Set<WuxingElement>;
  tongguanMediatingElements: Set<WuxingElement>;
  bingyaoRemedyElements: Set<WuxingElement>;
  natalVaults: NatalVaultRecord[];
  natalWealthBranches: Set<string>;
  natalZhengCaiBranches: Set<string>;
  natalOfficerBranches: Set<string>;
  natalZhengGuanBranches: Set<string>;
  natalDayClashedInNatal: boolean;
  natalDayCombinedInNatal: boolean;
}

interface SingleDayComputation {
  flowIndex: number;
  flowBand: DailyMetricsFlowBand;
  dimensions: Record<DailyMetricsDimensionKey, number>;
}

export interface DailyMetricsBundleLike {
  profile?: {
    gender?: string | null;
  } | null;
  gender?: string | null;
  chart: {
    day_master: string;
    day_master_element?: string;
    hour_precision?: 'known' | 'unknown';
    pillars: Array<Record<string, unknown>>;
  };
  timeline: {
    active_luck_context: {
      dayun?: Record<string, unknown> | null;
      liunian?: Record<string, unknown> | null;
      liuyue?: Record<string, unknown> | null;
      liuri?: Record<string, unknown> | null;
    };
    timing_interactions?: Array<Record<string, unknown>>;
  };
  zipingStructureFacts?: ZipingStructureFactsResult | null;
}

export interface DailyMetricsTimelineLike {
  active_luck_context: {
    dayun?: Record<string, unknown> | null;
    liunian?: Record<string, unknown> | null;
    liuyue?: Record<string, unknown> | null;
    liuri?: Record<string, unknown> | null;
  };
  timing_interactions?: Array<Record<string, unknown>>;
}

/**
 * Shift a YYYY-MM-DD calendar date by `deltaDays` using pure UTC date math
 * (immune to local DST shifts, leap-year safe).
 */
export function shiftYmd(ymd: string, deltaDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!match) {
    throw new Error(`Invalid YYYY-MM-DD date: ${ymd}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = String(shifted.getUTCFullYear()).padStart(4, '0');
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function normalizeDailyMetricsGender(raw: unknown): NormalizedGender {
  if (typeof raw === 'number') {
    if (raw === 1) return 'male';
    if (raw === 2) return 'female';
    return 'unknown';
  }
  if (typeof raw !== 'string') return 'unknown';
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === 'male'
    || normalized === 'm'
    || normalized === '男'
    || normalized === '乾'
    || normalized === '乾造'
    || normalized === '1'
  ) {
    return 'male';
  }
  if (
    normalized === 'female'
    || normalized === 'f'
    || normalized === '女'
    || normalized === '坤'
    || normalized === '坤造'
    || normalized === '2'
  ) {
    return 'female';
  }
  return 'unknown';
}

export function classifyFlowBand(flowIndex: number): DailyMetricsFlowBand {
  if (flowIndex >= 75) return 'high';
  if (flowIndex >= 60) return 'steady';
  return 'recharge';
}

export function localizeDailyMetrics(
  metrics: DailyMetricsResult,
  locale: SupportedLocale,
): DailyMetricsResult {
  const dimLabels = DIMENSION_LABELS[locale];
  return {
    ...metrics,
    flow_label: FLOW_LABELS[locale][metrics.flow_band],
    dimensions: metrics.dimensions.map((item) => ({
      key: item.key,
      label: dimLabels[item.key],
      score: item.score,
    })) as DailyMetricsResult['dimensions'],
  };
}

/**
 * Primary POST entry point: uses the bundle for T and an already-resolved
 * in-memory timeline for T-1 (from `buildBaziLuckTimelineFromProfile`).
 * Guarantees exact continuity across solar terms, Lichun, and Dayun transitions.
 */
export function computeDailyMetricsFromBundle(
  bundle: DailyMetricsBundleLike,
  yesterdayTimeline: DailyMetricsTimelineLike,
  effectiveDate: string,
  locale: SupportedLocale = 'zh-Hans',
): DailyMetricsResult {
  const natal = normalizeNatalFromPillars(
    bundle.chart.pillars,
    bundle.chart.day_master,
    bundle.chart.hour_precision ?? bundle.zipingStructureFacts?.hour_precision,
    bundle.profile?.gender ?? bundle.gender,
  );
  const zipingModel = buildNatalZipingModel(natal, bundle.zipingStructureFacts ?? null);

  const todayTiming = normalizeTimingFromContext(
    bundle.timeline.active_luck_context,
    natal.dayMaster,
    bundle.timeline.timing_interactions,
  );
  const yesterdayTiming = normalizeTimingFromContext(
    yesterdayTimeline.active_luck_context,
    natal.dayMaster,
    yesterdayTimeline.timing_interactions,
  );

  const todayResult = computeSingleDayMetrics(natal, zipingModel, todayTiming);
  const yesterdayResult = computeSingleDayMetrics(natal, zipingModel, yesterdayTiming);

  return assembleDailyMetricsResult(
    effectiveDate,
    natal.hourPrecision,
    todayResult,
    yesterdayResult.flowIndex,
    locale,
  );
}

/**
 * Read-time backfill / fallback entry point (used on GET polling when
 * `row.fact_snapshot_json` is available, and on minimal test bundles without
 * `full_chart.majorCycles`). Purely in-memory, zero DB queries, zero network calls.
 */
export function computeDailyMetricsFromFactPackage(
  facts: DailyFortuneFactPackage,
  locale: SupportedLocale = 'zh-Hans',
): DailyMetricsResult {
  const natal = normalizeNatalFromFactPillars(
    facts.natal.pillars,
    facts.natal.day_master,
    facts.structure_brief.hour_precision,
    facts.profile?.gender,
  );
  const zipingModel = buildNatalZipingModel(natal, null);

  const todayTiming = normalizeTimingFromFacts(facts.timing, natal.dayMaster, facts.mingli_interactions.timing);
  const yesterdayTiming = resolveYesterdayTimingFromFacts(facts, natal);

  const todayResult = computeSingleDayMetrics(natal, zipingModel, todayTiming);
  const yesterdayResult = computeSingleDayMetrics(natal, zipingModel, yesterdayTiming);

  return assembleDailyMetricsResult(
    facts.effective_date,
    natal.hourPrecision,
    todayResult,
    yesterdayResult.flowIndex,
    locale,
  );
}

// ============================================================
// Core Single-Day Computation (Layer A + Layer B + 5 Arenas + Composite)
// ============================================================

function assembleDailyMetricsResult(
  effectiveDate: string,
  hourPrecision: 'known' | 'unknown',
  today: SingleDayComputation,
  yesterdayFlowIndex: number,
  locale: SupportedLocale,
): DailyMetricsResult {
  const flowIndex = clampInt(today.flowIndex, 38, 96);
  const clampedYesterday = clampInt(yesterdayFlowIndex, 38, 96);
  const flowBand = classifyFlowBand(flowIndex);
  const dimLabels = DIMENSION_LABELS[locale];

  const dimensions: DailyMetricsResult['dimensions'] = [
    { key: 'work', label: dimLabels.work, score: clampInt(today.dimensions.work, 25, 96) },
    { key: 'wealth', label: dimLabels.wealth, score: clampInt(today.dimensions.wealth, 25, 96) },
    { key: 'love', label: dimLabels.love, score: clampInt(today.dimensions.love, 25, 96) },
    { key: 'social', label: dimLabels.social, score: clampInt(today.dimensions.social, 25, 96) },
    { key: 'mind', label: dimLabels.mind, score: clampInt(today.dimensions.mind, 25, 96) },
  ];

  return {
    version: DAILY_METRICS_VERSION,
    effective_date: effectiveDate,
    flow_index: flowIndex,
    flow_band: flowBand,
    flow_label: FLOW_LABELS[locale][flowBand],
    delta_vs_yesterday: flowIndex - clampedYesterday,
    yesterday_flow_index: clampedYesterday,
    hour_precision: hourPrecision,
    dimensions,
  };
}

function buildNatalZipingModel(
  natal: NormalizedNatalChart,
  existingZiping: ZipingStructureFactsResult | null,
): NatalZipingModel {
  const zipingFacts = resolveCompleteZipingFacts(natal, existingZiping);
  const { dayElement, hourPrecision, year, month, day, hour } = natal;

  const observedNatal: Array<{ position: 'year' | 'month' | 'day' | 'hour'; pillar: NormalizedPillar }> = [
    { position: 'year', pillar: year },
    { position: 'month', pillar: month },
    { position: 'day', pillar: day },
    ...(hourPrecision === 'known' && hour ? [{ position: 'hour' as const, pillar: hour }] : []),
  ];

  // 1. Actual-pillar Day-Master Strength dmStrength in [-1, +1]
  const rawSeasonState =
    zipingFacts.day_master_facts?.season_state?.state
    || SEASON_STATE_BY_MONTH_BRANCH[month.branch]?.[dayElement]
    || '休';

  let seasonScore = 0;
  switch (rawSeasonState) {
    case '旺':
      seasonScore = dayElement === '土' && ['辰', '戌', '丑', '未'].includes(month.branch) ? 0.36 : 0.42;
      break;
    case '相':
      seasonScore = 0.22;
      break;
    case '休':
      seasonScore = -0.08;
      break;
    case '囚':
      seasonScore = -0.24;
      break;
    case '死':
      seasonScore = -0.36;
      break;
    default:
      seasonScore = 0;
      break;
  }

  const natalMonthClashed = observedNatal.some(
    ({ position, pillar }) => position !== 'month' && areBranchesClashing(month.branch, pillar.branch),
  );
  if (natalMonthClashed) {
    seasonScore *= 0.85;
  }

  const stemPosWeights: Record<'year' | 'month' | 'hour', number> = {
    month: 1.5,
    hour: 1.0,
    year: 0.6,
  };
  const branchPosWeights: Record<'year' | 'month' | 'day' | 'hour', number> = {
    month: 3.0,
    day: 1.6,
    hour: 1.1,
    year: 0.7,
  };
  const seasonMultipliers = MONTH_SEASON_STAGE[month.branch];

  let supportWeight = 0;
  let drainWeight = 0;
  const natalElementWeights: Record<WuxingElement, number> = { 木: 0, 火: 0, 土: 0, 金: 0, 水: 0 };

  for (const { position, pillar } of observedNatal) {
    if (position !== 'day') {
      const sWeight = stemPosWeights[position];
      const sSeasonMult = seasonMultipliers?.[pillar.stemElement] ?? 1.0;
      const contrib = sWeight * sSeasonMult;
      natalElementWeights[pillar.stemElement] += contrib;
      if (isSupportTenGod(pillar.tenGodStem)) {
        supportWeight += contrib;
      } else if (isDrainTenGod(pillar.tenGodStem)) {
        drainWeight += contrib;
      }
    } else {
      natalElementWeights[pillar.stemElement] += 1.0 * (seasonMultipliers?.[pillar.stemElement] ?? 1.0);
    }

    const bWeight = branchPosWeights[position];
    const qiWeights = hiddenQiWeightsFor(pillar.branch, pillar.hiddenStems.length);
    pillar.hiddenStems.forEach((hidden, idx) => {
      const qiW = qiWeights[idx] ?? 0.1;
      const bSeasonMult = position === 'month' ? 1.0 : (seasonMultipliers?.[hidden.element] ?? 1.0);
      const contrib = bWeight * qiW * bSeasonMult;
      natalElementWeights[hidden.element] += contrib;
      if (isSupportTenGod(hidden.tenGod)) {
        supportWeight += contrib;
      } else if (isDrainTenGod(hidden.tenGod)) {
        drainWeight += contrib;
      }
    });
  }

  const rawBalance = (supportWeight - drainWeight) / Math.max(0.01, supportWeight + drainWeight);
  let dmStrength = clamp(0.45 * seasonScore + 0.55 * rawBalance, -1, 1);
  if (hourPrecision === 'unknown') {
    dmStrength *= 0.82;
  }

  // 2. Four-factor 子平 Affinity Tables (扶抑 + 调候 + 格局 + 通关病药)
  const elementAffinity: Record<WuxingElement, number> = { 木: 0, 火: 0, 土: 0, 金: 0, 水: 0 };
  const tenGodAffinity: Record<TenGodName, number> = {
    比肩: 0, 劫财: 0, 食神: 0, 伤官: 0, 正财: 0,
    偏财: 0, 正官: 0, 七杀: 0, 正印: 0, 偏印: 0,
  };

  const addTenGodAndEl = (tgs: TenGodName[], delta: number, elWeight = 0.72) => {
    for (const tg of tgs) {
      tenGodAffinity[tg] += delta;
    }
    if (tgs.length > 0 && elWeight > 0) {
      const el = elementForTenGod(dayElement, tgs[0]);
      if (el) elementAffinity[el] += delta * elWeight;
    }
  };

  const specialMaterials = hourPrecision === 'known'
    ? (zipingFacts.day_master_facts?.special_pattern_materials || [])
    : [];
  const hasFollowWeak = hourPrecision === 'known'
    && specialMaterials.some((item) => item.type === 'follow_weak_material');
  const hasFollowStrong = hourPrecision === 'known'
    && specialMaterials.some((item) => item.type === 'follow_strong_material');

  // 2a. 扶抑 (Fuyi — smooth continuous response to dmStrength)
  if (hasFollowWeak) {
    addTenGodAndEl(['正财', '偏财'], 0.52);
    addTenGodAndEl(['正官', '七杀'], 0.50);
    addTenGodAndEl(['食神', '伤官'], 0.48);
    addTenGodAndEl(['正印', '偏印'], -0.58);
    addTenGodAndEl(['比肩', '劫财'], -0.58);
  } else if (hasFollowStrong) {
    addTenGodAndEl(['比肩', '劫财'], 0.48);
    addTenGodAndEl(['正印', '偏印'], 0.48);
    addTenGodAndEl(['食神', '伤官'], 0.48);
    addTenGodAndEl(['正官', '七杀'], -0.58);
    addTenGodAndEl(['正财', '偏财'], -0.45);
  } else {
    // Smooth linear-saturated fuyi response: zero step cliffs around ±0.15
    const s = Math.tanh(dmStrength * 1.45);
    addTenGodAndEl(['正官', '七杀'], 0.50 * s);
    addTenGodAndEl(['食神', '伤官'], 0.46 * s);
    addTenGodAndEl(['正财', '偏财'], 0.44 * s);
    addTenGodAndEl(['比肩', '劫财'], -0.48 * s);
    addTenGodAndEl(['正印', '偏印'], -0.46 * s);
  }

  // 2b. 调候 (Tiaohou)
  const urgency = tiaohouUrgency(month.branch);
  const tiaohouSuggestedList = uniqueStrings(
    (zipingFacts.yongshen_basis_facts?.tiaohou?.rule_suggested_elements || [])
      .map((item) => item.element)
      .filter(isWuxingElement),
  );
  const tiaohouSuggestedElements = new Set<WuxingElement>(tiaohouSuggestedList);
  const availableTiaohouEls = new Set(
    (zipingFacts.yongshen_basis_facts?.tiaohou?.available_elements_in_chart || [])
      .map((item) => item.element)
      .filter(isWuxingElement),
  );
  const natalAllElements = new Set<WuxingElement>();
  const natalHiddenElements = new Set<WuxingElement>();
  const natalTenGods = new Set<string>();
  const natalVaults: NatalVaultRecord[] = [];
  const natalWealthBranches = new Set<string>();
  const natalZhengCaiBranches = new Set<string>();
  const natalOfficerBranches = new Set<string>();
  const natalZhengGuanBranches = new Set<string>();

  for (const { position, pillar } of observedNatal) {
    natalAllElements.add(pillar.stemElement);
    natalAllElements.add(pillar.branchElement);
    if (position !== 'day' && pillar.tenGodStem) natalTenGods.add(pillar.tenGodStem);

    const branchMainTg = pillar.hiddenStems[0]?.tenGod || '';
    const hasStemWealth = position !== 'day' && (pillar.tenGodStem === '正财' || pillar.tenGodStem === '偏财');
    const hasMainWealth = branchMainTg === '正财' || branchMainTg === '偏财';
    if (hasStemWealth || hasMainWealth) {
      natalWealthBranches.add(pillar.branch);
    }
    if ((position !== 'day' && pillar.tenGodStem === '正财') || branchMainTg === '正财') {
      natalZhengCaiBranches.add(pillar.branch);
    }

    const hasStemOfficer = position !== 'day' && (pillar.tenGodStem === '正官' || pillar.tenGodStem === '七杀');
    const hasMainOfficer = branchMainTg === '正官' || branchMainTg === '七杀';
    if (hasStemOfficer || hasMainOfficer) {
      natalOfficerBranches.add(pillar.branch);
    }
    if ((position !== 'day' && pillar.tenGodStem === '正官') || branchMainTg === '正官') {
      natalZhengGuanBranches.add(pillar.branch);
    }

    for (const h of pillar.hiddenStems) {
      natalTenGods.add(h.tenGod);
      natalAllElements.add(h.element);
      natalHiddenElements.add(h.element);
    }

    const storageEl = STORAGE_ELEMENT_BY_BRANCH[pillar.branch];
    if (storageEl) {
      const hiddenTgs = pillar.hiddenStems.map((h) => h.tenGod);
      natalVaults.push({
        position,
        branch: pillar.branch,
        storageElement: storageEl,
        isHost: position === 'day' || position === 'hour',
        containsWealth: hiddenTgs.includes('正财') || hiddenTgs.includes('偏财'),
        containsOfficer: hiddenTgs.includes('正官') || hiddenTgs.includes('七杀'),
        containsResource: hiddenTgs.includes('正印') || hiddenTgs.includes('偏印'),
        containsOutput: hiddenTgs.includes('食神') || hiddenTgs.includes('伤官'),
      });
    }
  }

  for (const el of tiaohouSuggestedList) {
    const presentInChart = availableTiaohouEls.has(el) || natalAllElements.has(el);
    elementAffinity[el] += (presentInChart ? 0.42 : 0.55) * urgency;
  }
  if (COLD_MONTHS.has(month.branch)) {
    elementAffinity['水'] -= (natalAllElements.has('火') ? 0.24 : 0.36) * urgency;
  }
  if (HOT_DRY_MONTHS.has(month.branch)) {
    elementAffinity['火'] -= (natalAllElements.has('水') ? 0.24 : 0.36) * urgency;
  }

  // 2c. 格局成败救应 (Pattern)
  const regularAndMixed = [
    ...(zipingFacts.pattern_candidates?.regular || []),
    ...(zipingFacts.pattern_candidates?.mixed_qi || []),
  ];
  const auxiliaryPatterns = zipingFacts.pattern_candidates?.auxiliary || [];

  const patternWeightByTenGod = new Map<string, number>();
  for (const candidate of regularAndMixed) {
    if (candidate.ten_god) {
      patternWeightByTenGod.set(candidate.ten_god, Math.max(patternWeightByTenGod.get(candidate.ten_god) ?? 0, 1.0));
    }
  }
  for (const candidate of auxiliaryPatterns) {
    if (candidate.ten_god) {
      patternWeightByTenGod.set(candidate.ten_god, Math.max(patternWeightByTenGod.get(candidate.ten_god) ?? 0, 0.45));
    }
  }
  if (patternWeightByTenGod.size === 0 && zipingFacts.month_command?.command_ten_god) {
    patternWeightByTenGod.set(zipingFacts.month_command.command_ten_god, 0.75);
  }

  const primaryPatternTenGods = regularAndMixed.length > 0
    ? uniqueStrings(regularAndMixed.map((c) => c.ten_god).filter(Boolean))
    : uniqueStrings([zipingFacts.month_command?.command_ten_god || ''].filter(Boolean));

  const suggestedMaxWeight = new Map<TenGodName, number>();
  const conflictMaxPenalty = new Map<TenGodName, number>();

  for (const [patternTg, mult] of patternWeightByTenGod.entries()) {
    const rule = PATTERN_RULES_BY_TEN_GOD[patternTg];
    if (!rule) continue;
    for (const tg of rule.suggested) {
      if (!isTenGodName(tg)) continue;
      suggestedMaxWeight.set(tg, Math.max(suggestedMaxWeight.get(tg) ?? 0, 0.34 * mult));
    }
    for (const tg of rule.conflicts) {
      if (!isTenGodName(tg)) continue;
      const mitigated = isPatternConflictMitigated(patternTg, tg, natalTenGods);
      const pen = (mitigated ? 0.18 : 0.42) * mult;
      conflictMaxPenalty.set(tg, Math.max(conflictMaxPenalty.get(tg) ?? 0, pen));
    }
  }

  for (const [tg, bonus] of suggestedMaxWeight.entries()) {
    tenGodAffinity[tg] += bonus;
  }
  for (const [tg, pen] of conflictMaxPenalty.entries()) {
    tenGodAffinity[tg] -= pen;
  }

  // 2d. 通关 & 病药 (Tongguan & Bingyao)
  const mediatingEls = uniqueStrings(
    (zipingFacts.yongshen_basis_facts?.tongguan?.mediating_elements_by_rule || [])
      .map((item) => item.element)
      .filter(isWuxingElement),
  );
  const tongguanMediatingElements = new Set<WuxingElement>(mediatingEls);
  for (const el of mediatingEls) {
    elementAffinity[el] += 0.30;
  }

  const bingyaoRemedyElements = new Set<WuxingElement>();
  const remedyTgs = new Set<TenGodName>();
  for (const item of zipingFacts.yongshen_basis_facts?.bingyao?.remedy_materials_by_rule || []) {
    for (const el of item.suggested_elements || []) {
      if (isWuxingElement(el)) bingyaoRemedyElements.add(el);
    }
    for (const tg of item.suggested_ten_gods || []) {
      if (isTenGodName(tg)) remedyTgs.add(tg);
    }
  }
  for (const el of bingyaoRemedyElements) {
    elementAffinity[el] += 0.24;
  }
  for (const tg of remedyTgs) {
    tenGodAffinity[tg] += 0.22;
  }

  for (const el of FIVE_ELEMENTS) {
    elementAffinity[el] = clamp(elementAffinity[el], -1, 1);
  }
  for (const tg of TEN_GOD_LIST) {
    tenGodAffinity[tg] = clamp(tenGodAffinity[tg], -1, 1);
  }

  const otherNatalBranches = observedNatal
    .filter(({ position }) => position !== 'day')
    .map(({ pillar }) => pillar.branch);
  const natalDayClashedInNatal = otherNatalBranches.some((b) => areBranchesClashing(day.branch, b));
  const natalDayCombinedInNatal = otherNatalBranches.some(
    (b) => areBranchesSixCombining(day.branch, b) || areBranchesCenterHalfHarmony(day.branch, b),
  );

  return {
    zipingFacts,
    dmStrength,
    hasFollowWeak,
    hasFollowStrong,
    elementAffinity,
    tenGodAffinity,
    primaryPatternTenGods,
    natalTenGods,
    natalHiddenElements,
    natalAllElements,
    natalElementWeights,
    tiaohouSuggestedElements,
    tongguanMediatingElements,
    bingyaoRemedyElements,
    natalVaults,
    natalWealthBranches,
    natalZhengCaiBranches,
    natalOfficerBranches,
    natalZhengGuanBranches,
    natalDayClashedInNatal,
    natalDayCombinedInNatal,
  };
}

function computeSingleDayMetrics(
  natal: NormalizedNatalChart,
  model: NatalZipingModel,
  timing: NormalizedTimingContext,
): SingleDayComputation {
  const { dayMaster, dayElement, gender, hourPrecision, year, month, day, hour } = natal;
  const { dayun, liunian, liuyue, liuri } = timing;

  const natalPillars: Array<{ source: 'year' | 'month' | 'day' | 'hour'; pillar: NormalizedPillar }> = [
    { source: 'year', pillar: year },
    { source: 'month', pillar: month },
    { source: 'day', pillar: day },
    ...(hourPrecision === 'known' && hour ? [{ source: 'hour' as const, pillar: hour }] : []),
  ];
  const hostPillars: Array<{ source: 'day' | 'hour'; pillar: NormalizedPillar }> = [
    { source: 'day', pillar: day },
    ...(hourPrecision === 'known' && hour ? [{ source: 'hour' as const, pillar: hour }] : []),
  ];
  const priorPillars: Array<{
    source: 'year' | 'month' | 'day' | 'hour' | 'dayun' | 'liunian' | 'liuyue';
    pillar: NormalizedPillar;
  }> = [
    ...natalPillars,
    ...(dayun ? [{ source: 'dayun' as const, pillar: dayun }] : []),
    { source: 'liunian' as const, pillar: liunian },
    { source: 'liuyue' as const, pillar: liuyue },
  ];
  const priorBranches = priorPillars.map((p) => p.pillar.branch);

  const combinedAffinity = (stem: string, tenGod: string): number => {
    const el = GAN_WUXING[stem] as WuxingElement | undefined;
    const tgVal = isTenGodName(tenGod) ? model.tenGodAffinity[tenGod] : 0;
    const elVal = el ? model.elementAffinity[el] : 0;
    return clamp(0.58 * tgVal + 0.42 * elVal, -1, 1);
  };

  const qual = (tg: TenGodName): number => clamp(0.85 + 0.50 * model.tenGodAffinity[tg], 0.30, 1.40);

  const pillarZipingAffinity = (p: NormalizedPillar): number => {
    const stemAff = combinedAffinity(p.stem, p.tenGodStem);
    const qiWeights = hiddenQiWeightsFor(p.branch, p.hiddenStems.length);
    let branchAff = 0;
    let totalW = 0;
    p.hiddenStems.forEach((h, idx) => {
      const w = qiWeights[idx] ?? 0.1;
      branchAff += w * combinedAffinity(h.stem, h.tenGod);
      totalW += w;
    });
    if (totalW > 0) branchAff /= totalW;
    return 0.45 * stemAff + 0.55 * branchAff;
  };

  // ==========================================================
  // 1. Daily Pillar Mechanics & Active Ten-God Vectors (D & E)
  // ==========================================================
  const liuriIsCapped = WUXING_CONTROLS[liuri.stemElement] === liuri.branchElement;
  const liuriIsUndercut = WUXING_CONTROLS[liuri.branchElement] === liuri.stemElement;
  const liuriIsLianTi =
    liuri.stemElement === liuri.branchElement
    || WUXING_GENERATES[liuri.branchElement] === liuri.stemElement;
  const coherenceMult = liuriIsLianTi ? 1.12 : (liuriIsCapped || liuriIsUndercut ? 0.84 : 1.0);
  const rawZDay = pillarZipingAffinity(liuri) * coherenceMult;

  const liuriHasOwnSittingSupport =
    liuri.branchElement === liuri.stemElement
    || WUXING_GENERATES[liuri.branchElement] === liuri.stemElement
    || liuri.hiddenStems.some((h) => h.element === liuri.stemElement);
  const liuriStemRooted = model.natalHiddenElements.has(liuri.stemElement) || liuriHasOwnSittingSupport;

  // Completed 三合 / 三会 involving liuri
  const completedTriadElements = findCompletedTriadsForLiuri(
    liuri.branch,
    priorBranches,
    timing.timingInteractions,
  );

  // D: pure daily activation vector (high daily contrast)
  // E: daily + contextual backdrop vector (for structural chain detection)
  const D = createZeroTenGodRecord();
  const E = createZeroTenGodRecord();
  const addD = (tg: string, amount: number) => {
    if (isTenGodName(tg)) {
      D[tg] += amount;
      E[tg] += amount;
    }
  };
  const addContextE = (tg: string, amount: number) => {
    if (isTenGodName(tg)) {
      E[tg] += amount;
    }
  };

  const liuriStemMult = liuriIsUndercut ? 0.78 : (liuriIsLianTi || liuriStemRooted ? 1.14 : 1.0);
  const liuriBranchMult = liuriIsCapped ? 0.78 : (liuriIsLianTi ? 1.14 : 1.0);
  addD(liuri.tenGodStem, 0.56 * liuriStemMult);

  const liuriQi = hiddenQiWeightsFor(liuri.branch, liuri.hiddenStems.length);
  liuri.hiddenStems.forEach((h, idx) => addD(h.tenGod, 0.52 * (liuriQi[idx] ?? 0.1) * liuriBranchMult));

  const liuyueMainStem = liuyue.hiddenStems[0]?.stem || '';
  const liuyueLuBranch = LU_BRANCH_BY_STEM[liuyue.stem] || '';
  const liuyueMainQiGrounded = Boolean(
    (liuyueMainStem && liuri.stem === liuyueMainStem)
    || (liuyueLuBranch && liuri.branch === liuyueLuBranch),
  );
  if (liuyueMainQiGrounded) {
    if (liuyueMainStem && liuri.stem === liuyueMainStem) {
      addD(liuri.tenGodStem, 0.14);
    } else {
      addD(liuyue.tenGodStem, 0.14);
    }
  }

  if (completedTriadElements.length > 0) {
    const share = 0.22 / completedTriadElements.length;
    for (const el of completedTriadElements) {
      const pair = tenGodPairForElement(dayElement, el);
      for (const tg of pair) addD(tg, share / pair.length);
    }
  }

  addContextE(liuyue.tenGodStem, 0.10);
  const liuyueQi = hiddenQiWeightsFor(liuyue.branch, liuyue.hiddenStems.length);
  liuyue.hiddenStems.forEach((h, idx) => addContextE(h.tenGod, 0.14 * (liuyueQi[idx] ?? 0.1)));

  addContextE(liunian.tenGodStem, 0.05);
  const liunianQi = hiddenQiWeightsFor(liunian.branch, liunian.hiddenStems.length);
  liunian.hiddenStems.forEach((h, idx) => addContextE(h.tenGod, 0.07 * (liunianQi[idx] ?? 0.1)));

  if (dayun) {
    addContextE(dayun.tenGodStem, 0.03);
    const dayunQi = hiddenQiWeightsFor(dayun.branch, dayun.hiddenStems.length);
    dayun.hiddenStems.forEach((h, idx) => addContextE(h.tenGod, 0.05 * (dayunQi[idx] ?? 0.1)));
  }

  const liuyueTenGods = new Set<string>([
    liuyue.tenGodStem,
    ...liuyue.hiddenStems.slice(0, 2).map((h) => h.tenGod),
  ]);
  const activeTenGodPool = new Set<string>([...model.natalTenGods, ...liuyueTenGods]);
  if (liuri.tenGodStem) activeTenGodPool.add(liuri.tenGodStem);
  liuri.hiddenStems.forEach((h) => activeTenGodPool.add(h.tenGod));

  // Continuous presence helper for Ten-God circulation checks (natal + liuyue + liuri)
  const presence = (tg: TenGodName): number =>
    clamp(
      D[tg]
      + (model.natalTenGods.has(tg) ? 0.42 : 0)
      + (liuyueTenGods.has(tg) ? 0.25 : 0),
      0,
      1.25,
    );

  // ==========================================================
  // 2. Daily Palace Interaction Ledger (Host + Guest + Roots)
  // ==========================================================
  const dayClashed = areBranchesClashing(liuri.branch, day.branch);
  const dayPierced = areBranchesPiercing(liuri.branch, day.branch);
  const dayPunished = isDailyBranchPunishingTarget(liuri.branch, day.branch, priorBranches);
  const dayBroken = areBranchesBreaking(liuri.branch, day.branch);
  const daySixCombined = !dayClashed && areBranchesSixCombining(liuri.branch, day.branch);
  const dayHalfHarmony = !dayClashed && areBranchesCenterHalfHarmony(liuri.branch, day.branch);
  const dayHiddenCombined = !dayClashed && areBranchesHiddenCombining(liuri.branch, day.branch);
  const dayInCompletedTriad = !dayClashed && isPairInCompletedTriad(liuri.branch, day.branch, priorBranches);
  const daySameBranch = liuri.branch === day.branch;

  const shakenHostPalaces = new Set<'day' | 'hour'>();
  if (dayClashed || dayPierced) {
    shakenHostPalaces.add('day');
  }

  let hourClashed = false;
  let hourPierced = false;
  let hourPunished = false;
  let hourBroken = false;
  let hourStemClashed = false;
  let hourSixCombined = false;
  let hourHalfHarmony = false;
  let hourHiddenCombined = false;

  if (hourPrecision === 'known' && hour) {
    hourClashed = areBranchesClashing(liuri.branch, hour.branch);
    hourPierced = areBranchesPiercing(liuri.branch, hour.branch);
    hourPunished = isDailyBranchPunishingTarget(liuri.branch, hour.branch, priorBranches);
    hourBroken = areBranchesBreaking(liuri.branch, hour.branch);
    hourStemClashed = isStemControlClash(liuri.stem, hour.stem);
    hourSixCombined = !hourClashed && areBranchesSixCombining(liuri.branch, hour.branch);
    hourHalfHarmony = !hourClashed && areBranchesCenterHalfHarmony(liuri.branch, hour.branch);
    hourHiddenCombined = !hourClashed && areBranchesHiddenCombining(liuri.branch, hour.branch);

    if (hourClashed || hourPierced || hourStemClashed) {
      shakenHostPalaces.add('hour');
    }
  }

  const monthClashed = areBranchesClashing(liuri.branch, month.branch);
  const monthPierced = areBranchesPiercing(liuri.branch, month.branch);
  const monthPunished = isDailyBranchPunishingTarget(liuri.branch, month.branch, priorBranches);
  const monthSixCombined = !monthClashed && areBranchesSixCombining(liuri.branch, month.branch);
  const monthHalfHarmony = !monthClashed && areBranchesCenterHalfHarmony(liuri.branch, month.branch);
  const monthHiddenCombined = !monthClashed && areBranchesHiddenCombining(liuri.branch, month.branch);
  const monthStemClashed = isStemControlClash(liuri.stem, month.stem);
  const monthStem5Combo = areStemsFiveCombining(liuri.stem, month.stem);

  const yearClashed = areBranchesClashing(liuri.branch, year.branch);
  const yearPierced = areBranchesPiercing(liuri.branch, year.branch);
  const yearPunished = isDailyBranchPunishingTarget(liuri.branch, year.branch, priorBranches);
  const yearSixCombined = !yearClashed && areBranchesSixCombining(liuri.branch, year.branch);
  const yearHalfHarmony = !yearClashed && areBranchesCenterHalfHarmony(liuri.branch, year.branch);
  const yearHiddenCombined = !yearClashed && areBranchesHiddenCombining(liuri.branch, year.branch);
  const yearStem5Combo = areStemsFiveCombining(liuri.stem, year.stem);

  // 天干五合 & 争合 (authentic stem combination & rivalry)
  const rawDayMasterStem5Combo = areStemsFiveCombining(liuri.stem, dayMaster);
  const hourStem5Combo = Boolean(
    hourPrecision === 'known'
    && hour
    && !shakenHostPalaces.has('hour')
    && areStemsFiveCombining(liuri.stem, hour.stem),
  );
  const otherExposedStems = [
    year.stem,
    month.stem,
    ...(hourPrecision === 'known' && hour ? [hour.stem] : []),
    liuyue.stem,
  ];
  const rivalStem5Combo = rawDayMasterStem5Combo && (
    otherExposedStems.some((s) => s === dayMaster)
    || otherExposedStems.some((s) => areStemsFiveCombining(s, dayMaster) && s === liuri.stem)
  );
  const dayMasterStem5ComboUnshaken = rawDayMasterStem5Combo && !shakenHostPalaces.has('day') && !rivalStem5Combo;
  const heShaLiuGuan = Boolean(
    (model.natalTenGods.has('正官') || liuyueTenGods.has('正官'))
    && [year, month, ...(hourPrecision === 'known' && hour ? [hour] : []), liuyue].some(
      (p) => p.tenGodStem === '七杀' && areStemsFiveCombining(liuri.stem, p.stem),
    ),
  );

  // Switches: 冲处逢合 & 合处逢冲 (global + spouse-palace specific)
  let clashResolvedByCombo = false;
  let comboBrokenByClash = false;
  for (let i = 0; i < priorPillars.length; i += 1) {
    for (let j = i + 1; j < priorPillars.length; j += 1) {
      const b1 = priorPillars[i].pillar.branch;
      const b2 = priorPillars[j].pillar.branch;
      if (!clashResolvedByCombo && areBranchesClashing(b1, b2)) {
        if (areBranchesSixCombining(liuri.branch, b1) || areBranchesSixCombining(liuri.branch, b2)) {
          clashResolvedByCombo = true;
        }
      }
      if (!comboBrokenByClash && (areBranchesSixCombining(b1, b2) || areBranchesCenterHalfHarmony(b1, b2))) {
        if (areBranchesClashing(liuri.branch, b1) || areBranchesClashing(liuri.branch, b2)) {
          comboBrokenByClash = true;
        }
      }
    }
  }
  const dayClashResolvedByCombo = model.natalDayClashedInNatal && (daySixCombined || dayHalfHarmony);
  const dayComboBrokenByClash = model.natalDayCombinedInNatal && dayClashed;

  // Body roots: 禄 / 阳刃 (5 Yang stems only) / 阴干劫财旺支 (5 Yin stems)
  const isYangDayMaster = Boolean(GAN_IS_YANG[dayMaster]);
  const luBranch = LU_BRANCH_BY_STEM[dayMaster] || '';
  const yangRenBranch = isYangDayMaster ? (YANG_REN_BRANCH_BY_YANG_STEM[dayMaster] || null) : null;
  const jieCaiPeakBranch = !isYangDayMaster ? (YIN_JIE_CAI_PEAK_BRANCH_BY_YIN_STEM[dayMaster] || null) : null;

  const luPresent = Boolean(luBranch && priorPillars.some((p) => p.pillar.branch === luBranch));
  const yangRenPresent = Boolean(yangRenBranch && priorPillars.some((p) => p.pillar.branch === yangRenBranch));
  const jieCaiPeakPresent = Boolean(jieCaiPeakBranch && priorPillars.some((p) => p.pillar.branch === jieCaiPeakBranch));

  const luClashedOrPierced = Boolean(
    luBranch && (areBranchesClashing(liuri.branch, luBranch) || areBranchesPiercing(liuri.branch, luBranch)),
  );
  const yangRenClashed = Boolean(yangRenBranch && areBranchesClashing(liuri.branch, yangRenBranch));
  const jieCaiPeakClashed = Boolean(jieCaiPeakBranch && jieCaiPeakPresent && areBranchesClashing(liuri.branch, jieCaiPeakBranch));
  const liuriHitsLuUnclashed = Boolean(
    luBranch && liuri.branch === luBranch && !shakenHostPalaces.has('day') && !luClashedOrPierced,
  );

  // 伏吟
  const fuyin =
    liuri.ganZhi === day.ganZhi
    || liuri.ganZhi === liuyue.ganZhi
    || liuri.ganZhi === liunian.ganZhi;
  const dayFuyin = liuri.ganZhi === day.ganZhi;

  // 盲派开库账本 (observed natal 辰戌丑未 vaults + liuyue vault)
  const openedNatalVaults = model.natalVaults.filter((v) => areBranchesClashing(liuri.branch, v.branch));
  const liuyueStorageEl = STORAGE_ELEMENT_BY_BRANCH[liuyue.branch];
  const liuyueVaultOpened = Boolean(liuyueStorageEl && areBranchesClashing(liuri.branch, liuyue.branch));
  const liuyueVaultContainsWealth = liuyueVaultOpened
    && liuyue.hiddenStems.some((h) => h.tenGod === '正财' || h.tenGod === '偏财');

  // 日柱旬空
  const dayVoidBranches = parseVoidBranches(day.voidInfo, day.stem, day.branch);
  const liuriInDayVoid = dayVoidBranches.includes(liuri.branch);

  // ==========================================================
  // 3. First-Class 五行流通与通关引擎 (Circulation & Mediation)
  // ==========================================================
  const liuriElements = uniqueStrings<WuxingElement>([liuri.stemElement, liuri.branchElement]);

  // 3a. Direct Tongguan & Bingyao element hit from ZiPing structure facts
  let tongguanElHitScore = 0;
  for (const el of liuriElements) {
    if (model.tongguanMediatingElements.has(el)) {
      tongguanElHitScore += 3.8;
    }
    if (model.bingyaoRemedyElements.has(el)) {
      tongguanElHitScore += 2.2;
    }
  }
  tongguanElHitScore = Math.min(7.0, tongguanElHitScore);

  // 3b. True Five-Element Circulation vs Clash-Blockage (zero-centered!)
  // Genuine bridge: liuri supplies a scarce/needed element bridging two strong upstream & downstream elements.
  // Genuine blockage: liuri intensifies an elemental clash (A controls B) while the mediating element is scarce.
  let dailyFlowBridge = 0;
  for (const el of liuriElements) {
    const upstream = WUXING_GENERATED_BY[el];
    const downstream = WUXING_GENERATES[el];
    const hasStrongUpstream = model.natalElementWeights[upstream] >= 1.3 || liuyue.stemElement === upstream || liuyue.branchElement === upstream;
    const hasStrongDownstream = model.natalElementWeights[downstream] >= 1.3 || liuyue.stemElement === downstream || liuyue.branchElement === downstream;
    if (hasStrongUpstream && hasStrongDownstream && model.natalElementWeights[el] < 1.8) {
      const scarcityBoost = model.natalElementWeights[el] < 0.8 ? 1.35 : 0.90;
      const affMod = clamp(0.75 + 0.55 * model.elementAffinity[el], 0.15, 1.30);
      dailyFlowBridge += 2.4 * scarcityBoost * affMod;
    }

    // Check unmediated elemental clash blockage: liuri attacks a strong natal element without mediator
    const target = WUXING_CONTROLS[el] as WuxingElement;
    const mediator = WUXING_GENERATES[el]; // el -> mediator -> target (wait: A controls B, mediator is A->C->B => C = WUXING_GENERATES[el]!)
    if (
      model.natalElementWeights[target] >= 2.0
      && model.natalElementWeights[mediator] < 0.9
      && liuri.stemElement !== mediator
      && liuri.branchElement !== mediator
      && model.elementAffinity[el] < 0.05
    ) {
      dailyFlowBridge -= 2.2;
    }
  }
  const guestHostElementFlow =
    (WUXING_GENERATES[liuri.branchElement] === day.branchElement && !dayClashed && !dayPierced ? 1.8 : 0)
    + (WUXING_GENERATES[day.branchElement] === liuri.branchElement && !dayClashed && !dayPierced && model.elementAffinity[liuri.branchElement] >= 0 ? 1.5 : 0)
    - (WUXING_CONTROLS[liuri.branchElement] === day.branchElement && model.elementAffinity[liuri.branchElement] < 0 ? 1.8 : 0);
  dailyFlowBridge = clamp(dailyFlowBridge + guestHostElementFlow, -5.5, 5.5);

  // 3c. Smooth Continuous Day-Master Capacity Factors (身强胜财官 vs 身弱受压)
  const dailySupport = D['正印'] + D['偏印'] + D['比肩'] + D['劫财'];
  const dailyOutput = D['食神'] + D['伤官'];
  const dailyWealth = D['正财'] + D['偏财'];
  const dailyOfficer = D['正官'] + D['七杀'];
  const dailyPeers = D['比肩'] + D['劫财'];
  const dailySeal = D['正印'] + D['偏印'];

  const totalSealPresence = presence('正印') + presence('偏印');
  const totalOutputPresence = presence('食神') + presence('伤官');
  const totalWealthPresence = presence('正财') + presence('偏财');
  const totalOfficerPresence = presence('正官') + presence('七杀');

  const wealthCarryFactor = model.hasFollowWeak
    ? 1.15
    : model.hasFollowStrong
      ? -0.65
      : clamp(
          0.42 + 1.15 * model.dmStrength + (model.dmStrength < 0 ? 0.25 * Math.min(1, dailySupport) : 0),
          -0.65,
          1.25,
        );

  const officerCarryFactor = model.hasFollowWeak
    ? 1.10
    : model.hasFollowStrong
      ? -0.80
      : clamp(
          0.38 + 1.12 * model.dmStrength + 0.35 * Math.min(1, totalSealPresence),
          -0.70,
          1.25,
        );

  // 3d. Four Classical Ten-God Circulation & Blockage Loops (smooth continuous intensities in [0, 1])
  // Loop 1: 印星通关 (官杀 -> 印 -> 日主) & 食神制杀 vs 七杀攻身无制 / 官杀混杂
  const guanYinFlow = clamp(
    Math.min(D['正官'], presence('正印') + 0.65 * presence('偏印')) * 1.4
    + Math.min(D['正印'], presence('正官')) * 1.3,
    0,
    1,
  );
  const shaYinFlow = clamp(
    Math.min(D['七杀'], presence('正印') + 0.85 * presence('偏印')) * 1.45
    + Math.min(dailySeal, presence('七杀')) * 1.25,
    0,
    1,
  );
  const officerToSelfFlow = clamp(Math.max(guanYinFlow, shaYinFlow) + 0.35 * Math.min(guanYinFlow, shaYinFlow), 0, 1.15);

  const shiShenControlsSha = clamp(
    Math.min(D['食神'], presence('七杀')) * 1.5
    + Math.min(D['七杀'], presence('食神')) * 1.35,
    0,
    1.1,
  );
  const shaReliefFactor = clamp(totalSealPresence * 0.75 + presence('食神') * 0.85 + (heShaLiuGuan ? 0.8 : 0), 0, 1);
  const shaVulnerability = model.hasFollowWeak ? 0 : clamp(0.55 - 0.85 * model.dmStrength, 0.10, 1.0);
  const shaAttackUnmitigated = clamp(D['七杀'] * 1.35 * (1 - shaReliefFactor) * shaVulnerability, 0, 1.1);

  const guanShaMixedUnresolved = clamp(
    Math.min(presence('正官'), presence('七杀'))
    * Math.min(1, (D['正官'] + D['七杀']) * 1.3)
    * (1 - clamp(0.6 * totalSealPresence + 0.6 * presence('食神') + (heShaLiuGuan ? 1 : 0), 0, 1)),
    0,
    1,
  );

  // Loop 2: 食伤生财 & 食伤通关 (比劫 -> 食伤 -> 财) vs 比劫夺财
  const outputSustain = model.hasFollowWeak
    ? 1.1
    : clamp(0.68 + 0.55 * model.dmStrength + 0.25 * Math.min(1, totalSealPresence), 0.22, 1.2);
  const outputWealthFlow = clamp(
    (
      Math.min(dailyOutput, totalWealthPresence) * 1.35
      + Math.min(dailyWealth, totalOutputPresence) * 1.15
      + Math.min(dailyOutput, dailyWealth) * 0.85
    ) * outputSustain,
    0,
    1.15,
  );
  const peerOutputWealthTongguan = clamp(
    Math.min(presence('比肩') + presence('劫财'), totalOutputPresence, totalWealthPresence)
    * Math.min(1, (dailyOutput + dailyWealth + dailyPeers) * 1.1),
    0,
    1,
  );
  const peerHostility = model.hasFollowStrong
    ? 0
    : clamp(0.52 + 0.85 * model.dmStrength - 0.35 * model.tenGodAffinity['比肩'], 0, 1.2);
  const peerWealthGuard = clamp(totalOutputPresence * 0.72 + totalOfficerPresence * 0.65, 0, 1);
  const peerWealthClash = clamp(
    (D['比肩'] * 0.90 + D['劫财'] * 1.30)
    * Math.min(1, totalWealthPresence * 1.25)
    * peerHostility
    * (1 - peerWealthGuard * 0.78),
    0,
    1.15,
  );

  // Loop 3: 伤官见官 & 财星通关 (伤官 -> 财 -> 正官) & 伤官配印
  const shangGuanJianGuanRaw = clamp(
    Math.min(D['伤官'], presence('正官')) * 1.55
    + Math.min(D['正官'], presence('伤官')) * 1.35,
    0,
    1.1,
  );
  const outputOfficerWealthMediation = clamp(totalWealthPresence * 0.85, 0, 1);
  const outputOfficerSealMediation = clamp(totalSealPresence * 0.78, 0, 1);
  const outputOfficerMediation = clamp(Math.max(outputOfficerWealthMediation, outputOfficerSealMediation), 0, 1);
  const shangGuanJianGuanBlocked = clamp(shangGuanJianGuanRaw * (1 - outputOfficerMediation * 0.78), 0, 1.1);
  const outputOfficerRescued = clamp(shangGuanJianGuanRaw * outputOfficerWealthMediation, 0, 1);
  const shangGuanPeiYin = clamp(
    Math.min(D['伤官'], totalSealPresence) * 1.25 * (1 - 0.6 * shangGuanJianGuanBlocked),
    0,
    1,
  );

  // Loop 4: 枭神夺食 vs 财星救应
  const xiaoYinDuoShiRaw = clamp(
    Math.min(D['偏印'], presence('食神')) * 1.55
    + Math.min(D['食神'], presence('偏印')) * 1.35,
    0,
    1.1,
  );
  const wealthRescuesXiaoYin = clamp(totalWealthPresence * 0.82, 0, 1);
  const xiaoYinDuoShiBlocked = clamp(xiaoYinDuoShiRaw * (1 - wealthRescuesXiaoYin * 0.80), 0, 1.1);

  // Weak DM over-drain (泄耗过重)
  const weakDrainOverload = model.hasFollowWeak
    ? 0
    : clamp(
        Math.max(0, -model.dmStrength - 0.12) * 1.75
        * Math.max(0, (D['伤官'] * 1.1 + dailyWealth * 0.95) - 0.30)
        * (1 - Math.min(0.75, dailySupport * 0.9)),
        0,
        1.1,
      );

  const circulationScore =
    tongguanElHitScore
    + dailyFlowBridge
    + 3.6 * officerToSelfFlow
    + 3.8 * shiShenControlsSha
    + 3.5 * outputWealthFlow
    + 2.8 * peerOutputWealthTongguan
    + 2.2 * outputOfficerRescued
    + (liuriIsLianTi ? 2.0 : (liuriIsCapped || liuriIsUndercut ? -3.4 : 0))
    - 6.2 * shaAttackUnmitigated
    - 5.8 * shangGuanJianGuanBlocked
    - 5.8 * xiaoYinDuoShiBlocked
    - 5.2 * peerWealthClash
    - 4.2 * guanShaMixedUnresolved
    - 2.2;

  // ==========================================================
  // 4. Climate Regulation (子平寒暖燥湿调候舒适度)
  // ==========================================================
  const climateComfortScore = computeClimateComfortScore(
    month.branch,
    liuyue.branch,
    liuri,
    model.natalAllElements,
    model.tiaohouSuggestedElements,
  );

  // ==========================================================
  // 5. Primary Pattern Alignment (格局成败顺逆)
  // ==========================================================
  const liuriPrimaryTenGods = uniqueStrings([
    liuri.tenGodStem,
    liuri.hiddenStems[0]?.tenGod || '',
  ].filter(Boolean));

  let patternHitSuggested = false;
  let patternHitConflict = false;
  let patternConflictMitigated = true;

  for (const patternTg of model.primaryPatternTenGods) {
    const rule = PATTERN_RULES_BY_TEN_GOD[patternTg];
    if (!rule) continue;
    if (liuriPrimaryTenGods.some((tg) => rule.suggested.includes(tg))) {
      patternHitSuggested = true;
    }
    for (const conflictTg of rule.conflicts) {
      if (liuriPrimaryTenGods.includes(conflictTg)) {
        patternHitConflict = true;
        if (!isPatternConflictMitigated(patternTg, conflictTg, activeTenGodPool)) {
          patternConflictMitigated = false;
        }
      }
    }
  }

  let patternDelta = 0;
  if (patternHitSuggested) patternDelta += 4.2;
  if (patternHitConflict) patternDelta += patternConflictMitigated ? -2.4 : -6.2;

  // ==========================================================
  // 6. Layer B: Monthly 盲派 Backdrop + Daily Work + Host Guard
  // ==========================================================
  const mangpaiMonthly = buildMangpaiStructureFacts({
    dayMaster,
    hourPrecision,
    year: toMangpaiPillarLike(year),
    month: toMangpaiPillarLike(month),
    day: toMangpaiPillarLike(day),
    hour: hourPrecision === 'known' && hour ? toMangpaiPillarLike(hour) : null,
    dayun: dayun ? toMangpaiPillarLike(dayun) : null,
    liunian: toMangpaiPillarLike(liunian),
    liuyue: toMangpaiPillarLike(liuyue),
    zipingStructureFacts: model.zipingFacts,
  });

  const quadrant = mangpaiMonthly.arbitration_summary.quadrant;
  const quadrantBonus =
    quadrant === 'harmonious_harvest' ? 3.2 :
    quadrant === 'external_breakthrough_with_internal_drain' ? 0.5 :
    quadrant === 'surface_calm_with_host_strain' ? -1.4 :
    -3.2;

  const weightedBackdropAff = dayun
    ? 0.22 * pillarZipingAffinity(dayun) + 0.33 * pillarZipingAffinity(liunian) + 0.45 * pillarZipingAffinity(liuyue)
    : (0.33 / 0.78) * pillarZipingAffinity(liunian) + (0.45 / 0.78) * pillarZipingAffinity(liuyue);
  const rawBackdrop = weightedBackdropAff * 10.5 + quadrantBonus;
  const B_backdrop = 8.2 * Math.tanh(rawBackdrop / 11.0);

  // Daily MangPai Guest->Host Work Efficiency (Z_work_day)
  let Z_work_day = 0;

  if (dayMasterStem5ComboUnshaken || hourStem5Combo) {
    if (isWealthOrOfficer(liuri.tenGodStem) || combinedAffinity(liuri.stem, liuri.tenGodStem) >= 0) {
      Z_work_day += 6.5;
    } else {
      Z_work_day += 2.5;
    }
  }
  if (rivalStem5Combo) {
    Z_work_day -= 3.5;
  }

  if (!shakenHostPalaces.has('day')) {
    if (daySixCombined) Z_work_day += 6.5;
    else if (dayHalfHarmony) Z_work_day += 4.0;
    else if (dayHiddenCombined) Z_work_day += 3.0;
  }
  if (hourPrecision === 'known' && hour && !shakenHostPalaces.has('hour')) {
    if (hourSixCombined) Z_work_day += 3.8;
    else if (hourHalfHarmony) Z_work_day += 2.4;
    else if (hourHiddenCombined) Z_work_day += 1.6;
  }

  // Host-grounded work chains
  if (!shakenHostPalaces.has('day')) {
    const workChainBonus = Math.min(
      8.0,
      4.8 * outputWealthFlow + 4.8 * officerToSelfFlow + 4.8 * shiShenControlsSha,
    );
    Z_work_day += workChainBonus;
  }

  if (clashResolvedByCombo) Z_work_day += 5.5;
  if (comboBrokenByClash) Z_work_day -= 5.5;
  if (monthClashed) Z_work_day -= 5.2;
  if (monthPierced) Z_work_day -= 4.5;
  if (yearPierced) Z_work_day -= 2.5;
  if (monthPunished || yearPunished) Z_work_day -= 2.8;
  if (monthSixCombined) Z_work_day += 3.2;

  let triadAffinitySum = 0;
  for (const el of completedTriadElements) {
    triadAffinitySum += model.elementAffinity[el] >= 0 ? 5.2 : -3.8;
  }
  Z_work_day += clamp(triadAffinitySum, -6.5, 7.5);

  if (liuriHitsLuUnclashed) Z_work_day += 3.5;
  if (liuyueMainQiGrounded) Z_work_day += 2.2;
  if (liuriIsCapped || liuriIsUndercut) Z_work_day -= 3.2;
  else if (liuriIsLianTi && rawZDay >= 0) Z_work_day += 2.6;

  // Vault opening efficiency
  let openedWealthVaultHost = false;
  let openedWealthVaultGuest = false;
  let openedOfficerOrResourceVault = false;
  for (const v of openedNatalVaults) {
    const storageFav = model.elementAffinity[v.storageElement] >= -0.05;
    if (v.containsWealth) {
      if (v.isHost) openedWealthVaultHost = true;
      else openedWealthVaultGuest = true;
    }
    if (v.containsOfficer || v.containsResource) {
      if (storageFav) openedOfficerOrResourceVault = true;
    }
    if (!shakenHostPalaces.has('day')) {
      Z_work_day += storageFav ? 3.2 : -2.0;
    }
  }
  if (liuyueVaultOpened && !shakenHostPalaces.has('day')) {
    const fav = liuyueStorageEl ? model.elementAffinity[liuyueStorageEl] >= -0.05 : false;
    Z_work_day += fav ? 2.5 : -1.5;
    if (liuyueVaultContainsWealth) openedWealthVaultGuest = true;
  }

  // Daily MangPai Host Protection & Anti-Inversion (M_host)
  let M_host = 0;
  const dayHasWealthOrOfficer = day.hiddenStems.some((h) => isWealthOrOfficer(h.tenGod));

  if (dayClashed) {
    M_host -= 10.5;
    if (dayHasWealthOrOfficer) M_host -= 3.5;
  }
  if (dayPierced) {
    M_host -= 8.8;
    if (dayHasWealthOrOfficer) M_host -= 3.0;
  }
  if (dayPunished) M_host -= 6.2;
  if (dayBroken) M_host -= 3.8;

  if (hourPrecision === 'known' && hour) {
    const hourHasWealthOrOfficer =
      isWealthOrOfficer(hour.tenGodStem) || hour.hiddenStems.some((h) => isWealthOrOfficer(h.tenGod));
    if (hourClashed) {
      M_host -= 6.0;
      if (hourHasWealthOrOfficer) M_host -= 2.2;
    }
    if (hourPierced) {
      M_host -= 5.2;
      if (hourHasWealthOrOfficer) M_host -= 2.0;
    }
    if (hourPunished || hourBroken) M_host -= 3.2;
    if (hourStemClashed) {
      M_host -= 3.8;
      if (isWealthOrOfficer(hour.tenGodStem)) M_host -= 1.8;
    }
  }

  if (luClashedOrPierced) M_host -= luPresent ? 6.5 : 2.8;
  if (yangRenClashed) M_host -= yangRenPresent ? 8.0 : 3.5;
  if (jieCaiPeakClashed) M_host -= 3.0;
  if (fuyin) M_host -= 4.2;

  const hostCompletelyIntact =
    !dayClashed && !dayPierced && !dayPunished && !dayBroken
    && !hourClashed && !hourPierced && !hourPunished && !hourStemClashed
    && !luClashedOrPierced && !yangRenClashed && !fuyin;
  if (hostCompletelyIntact) {
    M_host += 2.2;
  }

  // ==========================================================
  // 7. Five Life Arenas (Pure ZiPing × MangPai, Zero ShenSha!)
  // ==========================================================

  // ── Arena 1: work (工作 / Work)
  // Mechanics: (1) 官杀印星喜忌与流通 (2) 盲派做功 + 月提纲(事业宫) (3) 事业格局顺逆
  const sealOverweightDrag =
    !model.hasFollowStrong && model.dmStrength > 0.25 && totalWealthPresence < 0.35 && totalOutputPresence < 0.35
      ? 6.5 * dailySeal
      : 0;
  const officerRawWork =
    15.0 * D['正官'] * clamp(0.65 + 0.55 * model.tenGodAffinity['正官'], 0.15, 1.35) * clamp(0.45 + 0.60 * officerCarryFactor, 0.20, 1.25)
    + 14.5 * D['七杀'] * clamp(officerCarryFactor, -0.55, 1.25) * clamp(0.65 + 0.45 * model.tenGodAffinity['七杀'], 0.25, 1.35)
    + 12.0 * D['正印'] * qual('正印')
    + 7.5 * D['偏印'] * qual('偏印')
    + 5.0 * D['食神'] * qual('食神')
    - sealOverweightDrag;

  const workCirculation =
    10.5 * officerToSelfFlow
    + 11.0 * shiShenControlsSha
    + (heShaLiuGuan ? 7.5 : 0)
    + 6.0 * shangGuanPeiYin
    + 4.5 * outputOfficerRescued
    + 0.45 * tongguanElHitScore
    - 13.0 * shangGuanJianGuanBlocked
    - 12.5 * shaAttackUnmitigated
    - 9.0 * guanShaMixedUnresolved
    - 5.0 * xiaoYinDuoShiBlocked;

  const monthBranchAff = pillarZipingAffinity(month);
  const monthPalaceWork =
    (monthSixCombined ? (monthBranchAff >= -0.2 ? 6.0 : 3.0) : monthHalfHarmony ? 3.5 : monthHiddenCombined ? 2.5 : 0)
    + (monthStem5Combo && !monthStemClashed ? 3.5 : 0)
    - (monthClashed ? 9.5 : 0)
    - (monthPierced ? 6.5 : 0)
    - (monthPunished ? 4.5 : 0)
    - (monthStemClashed ? 4.5 : 0);

  const officerPillarHit = [...model.natalOfficerBranches].some(
    (b) => areBranchesClashing(liuri.branch, b) || areBranchesPiercing(liuri.branch, b),
  );
  const careerPatternAligned = model.primaryPatternTenGods.some((tg) =>
    ['正官', '七杀', '正印', '偏印', '食神', '伤官'].includes(tg),
  );

  const rawWork =
    -10.5
    + officerRawWork
    + workCirculation
    + 0.65 * Z_work_day
    + 0.35 * Math.min(0, M_host)
    + monthPalaceWork
    + (openedOfficerOrResourceVault ? 6.0 : 0)
    - (officerPillarHit ? 5.5 : 0)
    + (careerPatternAligned ? 0.85 * patternDelta : 0.30 * patternDelta)
    + (liuriIsLianTi ? 3.2 : (liuriIsCapped || liuriIsUndercut ? -5.0 : 0))
    + 0.32 * B_backdrop;

  // ── Arena 2: wealth (财运 / Money)
  // Mechanics: (1) 正偏财激活 × 身强胜财/身弱财压 (2) 食伤生财通关 + 盲派开财库 (3) 扣比劫夺财与财根受损
  const wealthBaseSignal =
    (17.5 * D['正财'] * clamp(0.75 + 0.40 * model.tenGodAffinity['正财'], 0.30, 1.30)
      + 16.5 * D['偏财'] * clamp(0.75 + 0.40 * model.tenGodAffinity['偏财'], 0.30, 1.30))
    * wealthCarryFactor;

  // Explicit continuous overload drag when weak DM confronts heavy Wealth with insufficient support
  const weakWealthPressure = model.hasFollowWeak
    ? 0
    : clamp(Math.max(0, -model.dmStrength - 0.14) * 1.6, 0, 1.0)
      * Math.max(0, dailyWealth - 0.32)
      * 18.0
      * (1 - Math.min(0.70, dailySupport * 0.85));

  const dayMasterCombinesWealth =
    rawDayMasterStem5Combo && (liuri.tenGodStem === '正财' || liuri.tenGodStem === '偏财');

  // 盲派开财库 (strictly conditional on actual natal/liuyue wealth vault being clashed + DM capacity)
  const canHoldOpenedVault = wealthCarryFactor >= 0.05 && peerWealthClash < 0.45;
  let wealthVaultDelta = 0;
  if (openedWealthVaultHost) {
    wealthVaultDelta += canHoldOpenedVault ? 14.0 : -7.5;
  } else if (openedWealthVaultGuest) {
    wealthVaultDelta += canHoldOpenedVault ? 10.5 : -6.0;
  }

  // Natal wealth branch hit (excluding favorable wealth vault opening)
  const wealthBranchDamaged = [...model.natalWealthBranches].some((b) => {
    const isOpenedWealthVault = openedNatalVaults.some((v) => v.branch === b && v.containsWealth);
    if (isOpenedWealthVault && canHoldOpenedVault) return false;
    return areBranchesClashing(liuri.branch, b) || areBranchesPiercing(liuri.branch, b);
  });

  // Peers helping weak DM hold wealth (身弱得比劫助身担财)
  const weakDmPeerAssist = !model.hasFollowWeak && model.dmStrength < -0.18 && totalWealthPresence >= 0.35
    ? 7.5 * dailyPeers * clamp(-model.dmStrength * 1.4, 0, 1)
    : 0;

  const wealthPatternAligned = model.primaryPatternTenGods.some((tg) => tg === '正财' || tg === '偏财');

  const rawWealth =
    -5.8
    + wealthBaseSignal
    - weakWealthPressure
    + weakDmPeerAssist
    + 12.5 * outputWealthFlow
    + 7.5 * peerOutputWealthTongguan
    + wealthVaultDelta
    + (dayMasterCombinesWealth && !rivalStem5Combo && wealthCarryFactor > 0 ? 8.0 : 0)
    - (dayMasterCombinesWealth && rivalStem5Combo ? 8.5 : 0)
    + (liuriHitsLuUnclashed ? 5.5 : 0)
    - (luClashedOrPierced ? 7.5 : 0)
    - 16.0 * peerWealthClash
    - (yangRenClashed && totalWealthPresence >= 0.35 ? 4.5 : 0)
    - (wealthBranchDamaged ? 9.0 : 0)
    + (wealthPatternAligned ? 0.80 * patternDelta : 0.25 * patternDelta)
    + (liuriIsLianTi && dailyWealth + dailyOutput > 0.25 ? 2.5 : (liuriIsCapped || liuriIsUndercut ? -3.5 : 0))
    + 0.30 * B_backdrop;

  // ── Arena 3: love (感情 / Love)
  // Mechanics: (1) 日支夫妻宫合冲刑穿 (2) 男女命配偶星与情意流通 (3) 温润流通
  const spousePalaceDelta =
    (daySixCombined ? 14.5 : 0)
    + (!daySixCombined && dayHiddenCombined ? 9.5 : 0)
    + (!daySixCombined && !dayHiddenCombined && (dayHalfHarmony || dayInCompletedTriad)
      ? (rawZDay >= -0.15 ? 8.0 : 4.5)
      : 0)
    + (dayClashResolvedByCombo ? 11.0 : 0)
    - (dayClashed ? 18.0 : 0)
    - (dayPierced ? 15.0 : 0)
    - (dayPunished ? 11.5 : 0)
    - (dayBroken ? 6.5 : 0)
    - (dayComboBrokenByClash ? 9.5 : 0)
    - (dayFuyin ? 6.5 : (daySameBranch && rawZDay < 0 ? 3.5 : 0));

  let spouseStarDelta = 0;
  if (gender === 'male') {
    const zhengCaiSignal = 14.5 * D['正财'] * clamp(0.75 + 0.45 * model.tenGodAffinity['正财'], 0.35, 1.35);
    const pianCaiSignal = 6.5 * D['偏财'] * clamp(0.65 + 0.45 * model.tenGodAffinity['偏财'], 0.20, 1.25);
    const combinesPrimarySpouse = rawDayMasterStem5Combo && liuri.tenGodStem === '正财';
    const spouseBranchHit = [...model.natalZhengCaiBranches].some(
      (b) => areBranchesClashing(liuri.branch, b) || areBranchesPiercing(liuri.branch, b),
    );
    spouseStarDelta =
      zhengCaiSignal
      + pianCaiSignal
      + (combinesPrimarySpouse && !rivalStem5Combo ? 11.5 : 0)
      + (!combinesPrimarySpouse && dayMasterStem5ComboUnshaken ? 4.0 : 0)
      - (rivalStem5Combo ? 9.5 : 0)
      - 13.5 * peerWealthClash
      - (spouseBranchHit ? 6.5 : 0);
  } else if (gender === 'female') {
    const zhengGuanSignal = 14.5 * D['正官'] * clamp(0.75 + 0.45 * model.tenGodAffinity['正官'], 0.35, 1.35);
    const qiShaSignal = D['七杀'] * (
      shaReliefFactor >= 0.45 || officerCarryFactor >= 0.35
        ? 6.5 * clamp(0.65 + 0.45 * model.tenGodAffinity['七杀'], 0.25, 1.25)
        : -9.5 * (1 - shaReliefFactor)
    );
    const combinesPrimarySpouse = rawDayMasterStem5Combo && liuri.tenGodStem === '正官';
    const femalePeerOfficerRivalry = clamp(
      (D['比肩'] * 0.85 + D['劫财'] * 1.15)
      * Math.min(1, presence('正官') * 1.25)
      * clamp(0.45 - 0.65 * model.tenGodAffinity['比肩'], 0, 1),
      0,
      1,
    );
    const spouseBranchHit = [...model.natalZhengGuanBranches].some(
      (b) => areBranchesClashing(liuri.branch, b) || areBranchesPiercing(liuri.branch, b),
    );
    spouseStarDelta =
      zhengGuanSignal
      + qiShaSignal
      + (combinesPrimarySpouse && !rivalStem5Combo ? 11.5 : 0)
      + (!combinesPrimarySpouse && dayMasterStem5ComboUnshaken ? 4.0 : 0)
      - (rivalStem5Combo ? 9.5 : 0)
      - 14.5 * shangGuanJianGuanBlocked
      + 4.0 * outputOfficerRescued
      - 9.5 * guanShaMixedUnresolved
      - 9.0 * femalePeerOfficerRivalry
      - (spouseBranchHit ? 6.5 : 0);
  } else {
    // Unknown gender: symmetric gentle weighting across 正财 & 正官
    spouseStarDelta =
      7.5 * D['正财'] * clamp(0.75 + 0.40 * model.tenGodAffinity['正财'], 0.35, 1.30)
      + 7.5 * D['正官'] * clamp(0.75 + 0.40 * model.tenGodAffinity['正官'], 0.35, 1.30)
      + (dayMasterStem5ComboUnshaken ? 7.5 : 0)
      - (rivalStem5Combo ? 7.5 : 0)
      - 6.5 * shangGuanJianGuanBlocked
      - 6.0 * peerWealthClash;
  }

  const rawLove =
    -1.2
    + spousePalaceDelta
    + spouseStarDelta
    + 6.0 * D['食神'] * qual('食神')
    + 0.22 * climateComfortScore
    + 0.25 * dailyFlowBridge
    + 0.22 * B_backdrop;

  // ── Arena 4: social (人际 / People)
  // Mechanics: (1) 宾主合取与五行流通 (2) 食伤/比劫协作顺逆与通关 (3) 扣相穿/相刑/口舌克战
  const guestHarmonyDelta =
    (monthSixCombined ? 8.5 : monthHalfHarmony ? 4.5 : monthHiddenCombined ? 3.5 : 0)
    + (yearSixCombined ? 6.5 : yearHalfHarmony ? 3.5 : yearHiddenCombined ? 2.5 : 0)
    + (monthStem5Combo || yearStem5Combo ? 5.0 : 0)
    + (daySixCombined || hourSixCombined || dayMasterStem5ComboUnshaken || hourStem5Combo ? 7.5 : 0)
    + (completedTriadElements.length > 0 ? (triadAffinitySum >= 0 ? 8.5 : 2.5) : 0)
    + (clashResolvedByCombo ? 7.5 : 0);

  // Smooth collaboration vs ego-rivalry response to Peers (比肩/劫财)
  const peerSocialPolarity = model.hasFollowStrong
    ? 0.90
    : model.hasFollowWeak
      ? -0.85
      : clamp(0.20 - 1.15 * model.dmStrength + 0.55 * model.tenGodAffinity['比肩'], -1.0, 1.0);
  const peerSocialDelta = (10.5 * D['比肩'] + 9.5 * D['劫财']) * peerSocialPolarity;

  const guestFrictionPenalty =
    (monthPierced || yearPierced ? 12.5 : 0)
    + (dayPierced || hourPierced ? 8.0 : 0)
    + (monthPunished || yearPunished ? 8.5 : dayPunished ? 5.5 : 0)
    + (monthClashed || yearClashed ? 6.5 : 0)
    + (comboBrokenByClash ? 8.5 : 0)
    + (rivalStem5Combo ? 6.5 : 0)
    + (yangRenClashed ? 8.0 : 0);

  const rawSocial =
    -8.2
    + guestHarmonyDelta
    + 1.05 * (tongguanElHitScore + dailyFlowBridge)
    + 14.5 * D['食神'] * qual('食神')
    + 8.5 * D['偏财'] * qual('偏财')
    + peerSocialDelta
    + 8.0 * peerOutputWealthTongguan
    - guestFrictionPenalty
    - 10.5 * shangGuanJianGuanBlocked
    - 9.5 * xiaoYinDuoShiBlocked
    - 5.5 * peerWealthClash
    + 0.26 * B_backdrop;

  // ── Arena 5: mind (心境 / Mind)
  // Mechanics: (1) 主位护体安稳度 M_host (2) 子平寒暖燥湿调候 (3) 印食滋养流通 vs 枭神夺食/七杀压身/泄耗 + 旬空
  const voidMindDelta = liuriInDayVoid ? clamp(-4.5 * rawZDay, -4.5, 4.5) : 0;

  const rawMind =
    -3.2
    + 1.12 * M_host
    + (daySixCombined || hourSixCombined ? 5.5 : 0)
    + (clashResolvedByCombo ? 7.5 : 0)
    - (comboBrokenByClash ? 6.5 : 0)
    + 1.05 * climateComfortScore
    + 14.0 * D['正印'] * qual('正印')
    + 13.0 * D['食神'] * qual('食神')
    + 0.60 * (tongguanElHitScore + dailyFlowBridge)
    + 4.5 * officerToSelfFlow
    - 15.5 * xiaoYinDuoShiBlocked
    - 14.0 * shaAttackUnmitigated
    - 10.5 * weakDrainOverload
    + (liuriIsLianTi ? 3.5 : (liuriIsCapped || liuriIsUndercut ? -4.5 : 0))
    + voidMindDelta
    + 0.25 * B_backdrop;

  const mapDim = (rawScore: number): number =>
    clampInt(Math.round(61 + 37 * Math.tanh(rawScore / 20.5)), 25, 96);

  const dimensions: Record<DailyMetricsDimensionKey, number> = {
    work: mapDim(rawWork),
    wealth: mapDim(rawWealth),
    love: mapDim(rawLove),
    social: mapDim(rawSocial),
    mind: mapDim(rawMind),
  };

  // ==========================================================
  // 8. Composite Overall Daily Timing Index (flow_index: 38..96)
  // Smooth, parsimonious, non-overfit: ZERO hard if-cliffs or ad-hoc caps!
  // ==========================================================
  const F_ziping = 15.0 * rawZDay + 0.68 * climateComfortScore + patternDelta + 0.80 * circulationScore;
  const Z_mangpai = (Z_work_day - 2.0) + B_backdrop;
  const rawOverall = 0.48 * F_ziping + 0.38 * Z_mangpai + 0.56 * M_host;
  const S_overall = 61.5 + 34.5 * Math.tanh(rawOverall / 18.0);

  // Parameter-free smooth downside-aware generalized mean (power mean p = 0.5)
  const dimValues = [
    dimensions.work,
    dimensions.wealth,
    dimensions.love,
    dimensions.social,
    dimensions.mind,
  ];
  const sqrtMean = dimValues.reduce((acc, v) => acc + Math.sqrt(v), 0) / dimValues.length;
  const arenaPowerMean = sqrtMean * sqrtMean;

  const flowIndex = clampInt(Math.round(0.70 * S_overall + 0.30 * arenaPowerMean), 38, 96);
  const flowBand = classifyFlowBand(flowIndex);

  return {
    flowIndex,
    flowBand,
    dimensions,
  };
}

/**
 * 子平月令 × 流月 × 流日寒暖燥湿调候舒适度（连续标量，约 [-12.5, +12.5]）
 */
function computeClimateComfortScore(
  monthBranch: string,
  liuyueBranch: string,
  liuri: NormalizedPillar,
  natalAllElements: Set<WuxingElement>,
  tiaohouSuggestedElements: Set<WuxingElement>,
): number {
  const evalMonthClimate = (mBranch: string, weight: number): number => {
    const liuriHasFire = liuri.stemElement === '火' || liuri.branchElement === '火';
    const liuriPureFire = liuri.stemElement === '火' && liuri.branchElement === '火';
    const liuriHasWater = liuri.stemElement === '水' || liuri.branchElement === '水';
    const liuriPureWater = liuri.stemElement === '水' && liuri.branchElement === '水';
    const liuriIsWetEarth = WET_EARTH_BRANCHES.has(liuri.branch);
    const liuriIsDryEarth = DRY_EARTH_BRANCHES.has(liuri.branch);

    if (COLD_MONTHS.has(mBranch)) {
      const noNatalFire = !natalAllElements.has('火');
      const coldMult = noNatalFire ? 1.15 : 0.92;
      if (liuriPureFire) return 11.5 * coldMult * weight;
      if (liuriHasFire) return 8.5 * coldMult * weight;
      if (liuriPureWater || ((liuri.branch === '亥' || liuri.branch === '子') && !liuriHasFire)) {
        return -10.5 * coldMult * weight;
      }
      if (liuri.stemElement === '水' || liuri.branch === '丑') {
        return -5.5 * coldMult * weight;
      }
      return 0;
    }

    if (HOT_DRY_MONTHS.has(mBranch)) {
      const noNatalWater = !natalAllElements.has('水');
      const hotMult = noNatalWater ? 1.15 : 0.92;
      if (liuriPureWater) return 11.5 * hotMult * weight;
      if (liuriHasWater) return 8.5 * hotMult * weight;
      if (liuriIsWetEarth && !liuriHasFire) return 5.5 * hotMult * weight;
      if (liuriPureFire || ((liuri.branch === '巳' || liuri.branch === '午') && !liuriHasWater)) {
        return -10.5 * hotMult * weight;
      }
      if (liuriIsDryEarth && !liuriHasWater) {
        return -6.0 * hotMult * weight;
      }
      return 0;
    }

    // Spring / Autumn transitional months: follow ZiPing tiaohou suggestions smoothly
    let trans = 0;
    if (tiaohouSuggestedElements.has(liuri.stemElement)) trans += 3.2;
    if (tiaohouSuggestedElements.has(liuri.branchElement)) trans += 3.8;
    return trans * weight;
  };

  const natalPart = evalMonthClimate(monthBranch, 0.82);
  const liuyuePart = evalMonthClimate(liuyueBranch, 0.28);
  return clamp(natalPart + liuyuePart, -12.5, 12.5);
}

// ============================================================
// Normalization & T-1 Resolution Helpers
// ============================================================

function resolveCompleteZipingFacts(
  natal: NormalizedNatalChart,
  existing: ZipingStructureFactsResult | null,
): ZipingStructureFactsResult {
  if (
    existing
    && existing.method_version === 'ziping_structure_v2_fact_layer'
    && existing.hour_precision === natal.hourPrecision
    && Array.isArray(existing.month_command?.tiaohou_needs)
    && Array.isArray(existing.day_master_facts?.special_pattern_materials)
    && Array.isArray(existing.yongshen_basis_facts?.tiaohou?.rule_suggested_elements)
    && Array.isArray(existing.yongshen_basis_facts?.pattern?.rule_suggested_ten_gods)
    && Array.isArray(existing.yongshen_basis_facts?.tongguan?.mediating_elements_by_rule)
    && Array.isArray(existing.yongshen_basis_facts?.bingyao?.remedy_materials_by_rule)
  ) {
    return existing;
  }

  const yearData = toZipingPillarData('年柱', natal.year);
  const monthData = toZipingPillarData('月柱', natal.month);
  const dayData = toZipingPillarData('日柱', natal.day);
  const timeData = natal.hourPrecision === 'known' && natal.hour
    ? toZipingPillarData('时柱', natal.hour)
    : undefined;

  const patternCandidates = buildPatternCandidates({
    dayMaster: natal.dayMaster,
    year: yearData,
    month: monthData,
    day: dayData,
    ...(timeData ? { time: timeData } : {}),
  });

  return buildZipingStructureFacts({
    dayMaster: natal.dayMaster,
    dayMasterElement: natal.dayElement,
    year: yearData,
    month: monthData,
    day: dayData,
    ...(timeData ? { time: timeData } : {}),
    patternCandidates,
  });
}

function toZipingPillarData(name: string, p: NormalizedPillar): PillarData {
  return {
    name,
    stem: p.stem,
    stemElement: p.stemElement,
    branch: p.branch,
    branchElement: p.branchElement,
    ganZhi: p.ganZhi,
    tenGod: p.tenGodStem,
    hiddenStems: p.hiddenStems.map((h) => ({
      stem: h.stem,
      tenGod: h.tenGod,
      element: h.element,
    })),
    voidInfo: p.voidInfo || '',
    naYin: '',
    shenSha: [],
  } as unknown as PillarData;
}

function toMangpaiPillarLike(p: NormalizedPillar) {
  return {
    stem: p.stem,
    branch: p.branch,
    ganZhi: p.ganZhi,
    tenGod: p.tenGodStem,
    hiddenStems: p.hiddenStems.map((h) => ({
      stem: h.stem,
      tenGod: h.tenGod,
      element: h.element,
    })),
  };
}

function normalizeNatalFromPillars(
  rawPillars: Array<Record<string, unknown>>,
  rawDayMaster: string,
  explicitHourPrecision?: 'known' | 'unknown',
  rawGender?: unknown,
): NormalizedNatalChart {
  const byPos = new Map<string, Record<string, unknown>>();
  for (const p of rawPillars) {
    if (typeof p.position === 'string') {
      byPos.set(p.position, p);
    }
  }
  const rawYear = byPos.get('year');
  const rawMonth = byPos.get('month');
  const rawDay = byPos.get('day');
  if (!rawYear || !rawMonth || !rawDay) {
    throw new Error('Daily metrics requires year, month, and day natal pillars');
  }

  const dayStem = extractStem(rawDay) || extractSingleStem(rawDayMaster);
  const dayMaster = extractSingleStem(dayStem);
  const dayElement = GAN_WUXING[dayMaster] as WuxingElement | undefined;
  if (!dayMaster || !dayElement) {
    throw new Error(`Invalid day master for daily metrics: ${rawDayMaster}`);
  }

  const rawHour = explicitHourPrecision === 'unknown' ? undefined : byPos.get('hour');
  const hasKnownHour = Boolean(
    explicitHourPrecision !== 'unknown'
    && rawHour
    && extractStem(rawHour)
    && extractBranch(rawHour),
  );

  return {
    dayMaster,
    dayElement,
    gender: normalizeDailyMetricsGender(rawGender),
    hourPrecision: hasKnownHour ? 'known' : 'unknown',
    year: normalizePillarRecord(rawYear, dayMaster, false),
    month: normalizePillarRecord(rawMonth, dayMaster, false),
    day: normalizePillarRecord(rawDay, dayMaster, true),
    hour: hasKnownHour && rawHour ? normalizePillarRecord(rawHour, dayMaster, false) : null,
  };
}

function normalizeNatalFromFactPillars(
  pillars: DailyFortunePillar[],
  rawDayMaster: string,
  hourPrecision: 'known' | 'unknown',
  rawGender?: unknown,
): NormalizedNatalChart {
  return normalizeNatalFromPillars(
    pillars as unknown as Array<Record<string, unknown>>,
    rawDayMaster,
    hourPrecision,
    rawGender,
  );
}

function normalizeTimingFromContext(
  activeLuck: DailyMetricsTimelineLike['active_luck_context'],
  dayMaster: string,
  rawInteractions?: Array<Record<string, unknown>>,
): NormalizedTimingContext {
  const dayun = normalizeOptionalTimingPillar(activeLuck.dayun, dayMaster);
  const liunian = normalizeOptionalTimingPillar(activeLuck.liunian, dayMaster);
  const liuyue = normalizeOptionalTimingPillar(activeLuck.liuyue, dayMaster);
  const liuri = normalizeOptionalTimingPillar(activeLuck.liuri, dayMaster);
  if (!liunian || !liuyue || !liuri) {
    throw new Error('Daily metrics requires liunian, liuyue, and liuri timing pillars');
  }
  return {
    dayun,
    liunian,
    liuyue,
    liuri,
    timingInteractions: rawInteractions as NormalizedTimingContext['timingInteractions'],
  };
}

function normalizeTimingFromFacts(
  timing: DailyFortuneFactPackage['timing'],
  dayMaster: string,
  timingInteractions?: DailyFortuneMingliInteraction[],
): NormalizedTimingContext {
  return normalizeTimingFromContext(
    {
      dayun: timing.dayun as unknown as Record<string, unknown>,
      liunian: timing.liunian as unknown as Record<string, unknown>,
      liuyue: timing.liuyue as unknown as Record<string, unknown>,
      liuri: timing.liuri as unknown as Record<string, unknown>,
    },
    dayMaster,
    timingInteractions as unknown as Array<Record<string, unknown>> | undefined,
  );
}

function resolveYesterdayTimingFromFacts(
  facts: DailyFortuneFactPackage,
  natal: NormalizedNatalChart,
): NormalizedTimingContext {
  const yesterdayDate = shiftYmd(facts.effective_date, -1);
  const yesterdayDaily = buildDailyLuckData(natal.dayMaster, yesterdayDate);

  let dayun = normalizeOptionalTimingPillar(
    facts.timing.dayun as unknown as Record<string, unknown>,
    natal.dayMaster,
  );
  let liunian = normalizeOptionalTimingPillar(
    facts.timing.liunian as unknown as Record<string, unknown>,
    natal.dayMaster,
  )!;
  let liuyue = normalizeOptionalTimingPillar(
    facts.timing.liuyue as unknown as Record<string, unknown>,
    natal.dayMaster,
  )!;

  // Handle solar-term (流月) and Lichun (流年) boundaries accurately in memory
  const crossedMonthBoundary = Boolean(
    facts.timing.liuyue.start_date && yesterdayDate < facts.timing.liuyue.start_date,
  );
  const crossedYearBoundary = Boolean(
    facts.timing.liunian.start_date && yesterdayDate < facts.timing.liunian.start_date,
  );

  if (crossedMonthBoundary || crossedYearBoundary) {
    const [yStr, mStr, dStr] = yesterdayDate.split('-');
    const solar = Solar.fromYmdHms(Number(yStr), Number(mStr), Number(dStr), 12, 0, 0);
    const eightChar = solar.getLunar().getEightChar();
    eightChar.setSect?.(1);

    const prevMonthGz = String(eightChar.getMonth?.() || '');
    if (prevMonthGz.length >= 2) {
      liuyue = makeNormalizedPillarFromGanZhi(prevMonthGz[0], prevMonthGz[1], natal.dayMaster, false);
    }
    const prevYearGz = String(eightChar.getYear?.() || '');
    if (prevYearGz.length >= 2) {
      liunian = makeNormalizedPillarFromGanZhi(prevYearGz[0], prevYearGz[1], natal.dayMaster, false);
    }
  }

  // Handle Dayun start_date boundary when yesterday falls strictly before current Dayun start_date
  if (
    dayun
    && facts.timing.dayun.start_date
    && yesterdayDate < facts.timing.dayun.start_date
    && typeof facts.timing.dayun.age_start === 'number'
    && facts.timing.dayun.age_start <= 10
  ) {
    dayun = null;
  }

  const liuri = makeNormalizedPillarFromGanZhi(
    yesterdayDaily.stem,
    yesterdayDaily.branch,
    natal.dayMaster,
    false,
    yesterdayDaily.xunKong,
  );

  const actualChart = {
    year: toZipingPillarData('年柱', natal.year),
    month: toZipingPillarData('月柱', natal.month),
    day: toZipingPillarData('日柱', natal.day),
    ...(natal.hourPrecision === 'known' && natal.hour
      ? { time: toZipingPillarData('时柱', natal.hour) }
      : {}),
  };

  const rebuiltTimingInteractions = buildTimingMingliInteractions(actualChart, {
    dayun: dayun ? { stem: dayun.stem, branch: dayun.branch, ganZhi: dayun.ganZhi, tenGod: dayun.tenGodStem } : null,
    liunian: { stem: liunian.stem, branch: liunian.branch, ganZhi: liunian.ganZhi, tenGodTop: liunian.tenGodStem },
    liuyue: { stem: liuyue.stem, branch: liuyue.branch, ganZhi: liuyue.ganZhi, tenGod: liuyue.tenGodStem },
    liuri: { stem: liuri.stem, branch: liuri.branch, ganZhi: liuri.ganZhi, tenGodTop: liuri.tenGodStem },
  }).map((item) => ({
    relation: item.relation,
    full_match: item.fullMatch,
    transform_element: item.transformElement ?? null,
    source: item.source
      ? {
          type: item.source.type,
          pillar: item.source.pillar ?? null,
          label: item.source.label,
          stem: item.source.stem || '',
          branch: item.source.branch || '',
          gan_zhi: item.source.ganZhi || '',
          ten_gods: item.source.tenGods || [],
        }
      : null,
    participants: item.participants.map((p) => ({
      type: p.type,
      pillar: p.pillar ?? null,
      label: p.label,
      stem: p.stem || '',
      branch: p.branch || '',
      gan_zhi: p.ganZhi || '',
      ten_gods: p.tenGods || [],
    })),
    activated_palaces: item.activatedPalaces,
  }));

  return {
    dayun,
    liunian,
    liuyue,
    liuri,
    timingInteractions: rebuiltTimingInteractions,
  };
}

function normalizeOptionalTimingPillar(
  raw: Record<string, unknown> | DailyFortuneTimingPillar | null | undefined,
  dayMaster: string,
): NormalizedPillar | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const ganZhi = String(rec.gan_zhi || rec.ganZhi || '').trim();
  if (ganZhi === '童限') return null;
  const stem = extractStem(rec);
  const branch = extractBranch(rec);
  if (!stem || !branch) return null;
  return normalizePillarRecord(rec, dayMaster, false);
}

function normalizePillarRecord(
  rec: Record<string, unknown>,
  dayMaster: string,
  isDayPillar: boolean,
): NormalizedPillar {
  const stem = extractStem(rec);
  const branch = extractBranch(rec);
  if (!stem || !branch) {
    throw new Error(`Pillar missing stem or branch: ${JSON.stringify(rec)}`);
  }

  const rawHidden = (Array.isArray(rec.hidden_stems) ? rec.hidden_stems : rec.hiddenStems) as
    | Array<DailyFortuneHiddenStem | { stem?: string; ten_god?: string; tenGod?: string; element?: string }>
    | undefined;

  const hiddenStems: NormalizedHiddenStem[] =
    rawHidden && rawHidden.length > 0
      ? rawHidden.map((item) => {
          const hStem = String(item.stem || '').trim();
          const hEl = (GAN_WUXING[hStem] || item.element || '土') as WuxingElement;
          const hTg = computeTenGod(dayMaster, hStem) || String((item as any).ten_god || (item as any).tenGod || '');
          return { stem: hStem, tenGod: hTg, element: hEl };
        })
      : buildHiddenStemData(dayMaster, branch).map((h) => ({
          stem: h.stem,
          tenGod: h.tenGod,
          element: (GAN_WUXING[h.stem] || h.element || '土') as WuxingElement,
        }));

  const tenGodStem = isDayPillar ? '日主' : computeTenGod(dayMaster, stem);
  const voidInfo = typeof rec.void_info === 'string'
    ? rec.void_info
    : typeof rec.xun_kong === 'string'
      ? rec.xun_kong
      : typeof rec.voidInfo === 'string'
        ? rec.voidInfo
        : undefined;

  return {
    stem,
    branch,
    ganZhi: `${stem}${branch}`,
    stemElement: (GAN_WUXING[stem] || '土') as WuxingElement,
    branchElement: (ZHI_WUXING[branch] || '土') as WuxingElement,
    tenGodStem,
    hiddenStems,
    ...(voidInfo ? { voidInfo } : {}),
  };
}

function makeNormalizedPillarFromGanZhi(
  stem: string,
  branch: string,
  dayMaster: string,
  isDayPillar: boolean,
  voidInfo?: string,
): NormalizedPillar {
  const hiddenStems = buildHiddenStemData(dayMaster, branch).map((h) => ({
    stem: h.stem,
    tenGod: h.tenGod,
    element: (GAN_WUXING[h.stem] || h.element || '土') as WuxingElement,
  }));
  return {
    stem,
    branch,
    ganZhi: `${stem}${branch}`,
    stemElement: (GAN_WUXING[stem] || '土') as WuxingElement,
    branchElement: (ZHI_WUXING[branch] || '土') as WuxingElement,
    tenGodStem: isDayPillar ? '日主' : computeTenGod(dayMaster, stem),
    hiddenStems,
    ...(voidInfo ? { voidInfo } : {}),
  };
}

// ============================================================
// Pure BaZi Relation & Element Helpers
// ============================================================

function createZeroTenGodRecord(): Record<TenGodName, number> {
  return {
    比肩: 0, 劫财: 0, 食神: 0, 伤官: 0, 正财: 0,
    偏财: 0, 正官: 0, 七杀: 0, 正印: 0, 偏印: 0,
  };
}

function extractStem(rec: Record<string, unknown>): string {
  const direct = typeof rec.stem === 'string' ? rec.stem.trim() : '';
  if (direct && GAN_WUXING[direct]) return direct;
  const gz = String(rec.gan_zhi || rec.ganZhi || '').trim();
  if (gz.length >= 1 && GAN_WUXING[gz[0]]) return gz[0];
  return '';
}

function extractBranch(rec: Record<string, unknown>): string {
  const direct = typeof rec.branch === 'string' ? rec.branch.trim() : '';
  if (direct && ZHI_WUXING[direct]) return direct;
  const gz = String(rec.gan_zhi || rec.ganZhi || '').trim();
  if (gz.length >= 2 && ZHI_WUXING[gz[1]]) return gz[1];
  return '';
}

function extractSingleStem(value: string): string {
  const trimmed = (value || '').trim();
  if (!trimmed) return '';
  if (GAN_WUXING[trimmed]) return trimmed;
  if (trimmed.length >= 1 && GAN_WUXING[trimmed[0]]) return trimmed[0];
  return '';
}

function computeTenGod(dayMaster: string, targetStem: string): string {
  const dayEl = GAN_WUXING[dayMaster] as WuxingElement | undefined;
  const targetEl = GAN_WUXING[targetStem] as WuxingElement | undefined;
  if (!dayEl || !targetEl) return '';
  const samePol = GAN_IS_YANG[dayMaster] === GAN_IS_YANG[targetStem];
  if (dayEl === targetEl) return samePol ? '比肩' : '劫财';
  if (WUXING_GENERATES[dayEl] === targetEl) return samePol ? '食神' : '伤官';
  if (WUXING_CONTROLS[dayEl] === targetEl) return samePol ? '偏财' : '正财';
  if (WUXING_CONTROLS[targetEl] === dayEl) return samePol ? '七杀' : '正官';
  if (WUXING_GENERATES[targetEl] === dayEl) return samePol ? '偏印' : '正印';
  return '';
}

function elementForTenGod(dayElement: WuxingElement, tenGod: TenGodName): WuxingElement | null {
  switch (tenGod) {
    case '比肩':
    case '劫财':
      return dayElement;
    case '食神':
    case '伤官':
      return WUXING_GENERATES[dayElement];
    case '正财':
    case '偏财':
      return WUXING_CONTROLS[dayElement] as WuxingElement;
    case '正官':
    case '七杀':
      return WUXING_CONTROLLED_BY[dayElement];
    case '正印':
    case '偏印':
      return WUXING_GENERATED_BY[dayElement];
    default:
      return null;
  }
}

function tenGodPairForElement(dayElement: WuxingElement, targetElement: WuxingElement): [TenGodName, TenGodName] {
  if (targetElement === dayElement) return ['比肩', '劫财'];
  if (targetElement === WUXING_GENERATES[dayElement]) return ['食神', '伤官'];
  if (targetElement === WUXING_CONTROLS[dayElement]) return ['正财', '偏财'];
  if (targetElement === WUXING_CONTROLLED_BY[dayElement]) return ['正官', '七杀'];
  return ['正印', '偏印'];
}

function hiddenQiWeightsFor(branch: string, count: number): number[] {
  const canonical = ZHI_HIDDEN_QI_WEIGHTS[branch];
  if (canonical && canonical.length === count) return canonical;
  if (count === 1) return [1.0];
  if (count === 2) return [0.7, 0.3];
  if (count === 3) return [0.6, 0.25, 0.15];
  return Array.from({ length: Math.max(1, count) }, () => 1 / Math.max(1, count));
}

function tiaohouUrgency(monthBranch: string): number {
  if (['亥', '子', '丑', '巳', '午', '未', '戌'].includes(monthBranch)) return 1.0;
  if (['寅', '辰', '申', '酉'].includes(monthBranch)) return 0.55;
  if (monthBranch === '卯') return 0.30;
  return 0.55;
}

function isPatternConflictMitigated(
  patternTenGod: string,
  conflictTenGod: string,
  presentTenGods: Set<string>,
): boolean {
  // 伤官见官 -> 财星通关或印星救应
  if ((patternTenGod === '正官' && conflictTenGod === '伤官') || (patternTenGod === '伤官' && conflictTenGod === '正官')) {
    return presentTenGods.has('正财') || presentTenGods.has('偏财') || presentTenGods.has('正印') || presentTenGods.has('偏印');
  }
  // 枭印夺食 -> 财星救应
  if ((patternTenGod === '食神' && conflictTenGod === '偏印') || (patternTenGod === '偏印' && conflictTenGod === '食神')) {
    return presentTenGods.has('偏财') || presentTenGods.has('正财');
  }
  // 比劫争财 -> 官杀护财或食伤通关
  if ((patternTenGod === '正财' || patternTenGod === '偏财') && (conflictTenGod === '比肩' || conflictTenGod === '劫财')) {
    return presentTenGods.has('正官') || presentTenGods.has('七杀') || presentTenGods.has('食神') || presentTenGods.has('伤官');
  }
  // 财破印 -> 比劫护印或官星通关
  if ((patternTenGod === '正印' || patternTenGod === '偏印') && (conflictTenGod === '正财' || conflictTenGod === '偏财')) {
    return presentTenGods.has('比肩') || presentTenGods.has('劫财') || presentTenGods.has('正官');
  }
  // 官杀混杂 -> 食神制杀或印化杀
  if ((patternTenGod === '正官' && conflictTenGod === '七杀') || (patternTenGod === '七杀' && conflictTenGod === '正官')) {
    return presentTenGods.has('食神') || presentTenGods.has('正印');
  }
  return false;
}

function findCompletedTriadsForLiuri(
  liuriBranch: string,
  priorBranches: string[],
  timingInteractions?: NormalizedTimingContext['timingInteractions'],
): WuxingElement[] {
  const elements = new Set<WuxingElement>();

  if (Array.isArray(timingInteractions)) {
    for (const item of timingInteractions) {
      if (
        item.full_match === true
        && item.source?.type === 'liuri'
        && (item.relation === 'branch_three_harmony' || item.relation === 'branch_three_meeting')
        && item.transform_element
        && isWuxingElement(item.transform_element)
      ) {
        elements.add(item.transform_element);
      }
    }
  }

  const priorSet = new Set(priorBranches);
  for (const rule of BRANCH_THREE_HARMONIES) {
    if (!rule.branches.includes(liuriBranch)) continue;
    const others = rule.branches.filter((b) => b !== liuriBranch);
    if (others.every((b) => priorSet.has(b))) {
      elements.add(rule.element);
    }
  }
  for (const rule of BRANCH_THREE_MEETINGS) {
    if (!rule.branches.includes(liuriBranch)) continue;
    const others = rule.branches.filter((b) => b !== liuriBranch);
    if (others.every((b) => priorSet.has(b))) {
      elements.add(rule.element);
    }
  }

  return [...elements];
}

function isPairInCompletedTriad(b1: string, b2: string, priorBranches: string[]): boolean {
  if (!b1 || !b2 || b1 === b2) return false;
  const all = new Set([b1, ...priorBranches]);
  for (const rule of BRANCH_THREE_HARMONIES) {
    if (rule.branches.includes(b1) && rule.branches.includes(b2) && rule.branches.every((b) => all.has(b))) {
      return true;
    }
  }
  return false;
}

function parseVoidBranches(voidInfo: string | undefined, stem: string, branch: string): string[] {
  if (voidInfo) {
    const chars = [...voidInfo].filter((ch) => Boolean(ZHI_WUXING[ch]));
    if (chars.length >= 2) return chars.slice(0, 2);
  }
  const stemIdx = HEAVENLY_STEMS.indexOf(stem as typeof HEAVENLY_STEMS[number]);
  const branchIdx = EARTHLY_BRANCHES.indexOf(branch as typeof EARTHLY_BRANCHES[number]);
  if (stemIdx < 0 || branchIdx < 0) return [];
  const xunStart = (branchIdx - stemIdx + 12) % 12;
  return [
    EARTHLY_BRANCHES[(xunStart + 10) % 12],
    EARTHLY_BRANCHES[(xunStart + 11) % 12],
  ];
}

function areBranchesClashing(b1: string, b2: string): boolean {
  return BRANCH_CLASHES.some(([l, r]) => (l === b1 && r === b2) || (l === b2 && r === b1));
}

function areBranchesPiercing(b1: string, b2: string): boolean {
  return BRANCH_HARMS.some(([l, r]) => (l === b1 && r === b2) || (l === b2 && r === b1));
}

function areBranchesBreaking(b1: string, b2: string): boolean {
  return BRANCH_BREAKS.some(([l, r]) => (l === b1 && r === b2) || (l === b2 && r === b1));
}

function isDailyBranchPunishingTarget(
  liuriBranch: string,
  targetBranch: string,
  priorBranches: string[],
): boolean {
  if (liuriBranch === targetBranch && BRANCH_SELF_PUNISHMENTS.has(liuriBranch)) {
    return true;
  }
  if (BRANCH_PUNISHMENTS.some(([l, r]) => (l === liuriBranch && r === targetBranch) || (l === targetBranch && r === liuriBranch))) {
    return true;
  }
  const allBranches = new Set([liuriBranch, ...priorBranches]);
  for (const trio of [['寅', '巳', '申'], ['丑', '未', '戌']] as const) {
    if (
      trio.includes(liuriBranch as never)
      && trio.includes(targetBranch as never)
      && trio.every((b) => allBranches.has(b))
    ) {
      return true;
    }
  }
  return false;
}

function areBranchesSixCombining(b1: string, b2: string): boolean {
  return BRANCH_SIX_COMBINATIONS.some(
    ({ branches: [l, r] }) => (l === b1 && r === b2) || (l === b2 && r === b1),
  );
}

function areBranchesCenterHalfHarmony(b1: string, b2: string): boolean {
  if (!b1 || !b2 || b1 === b2) return false;
  return BRANCH_THREE_HARMONIES.some(
    ({ branches, center }) => branches.includes(b1) && branches.includes(b2) && (b1 === center || b2 === center),
  );
}

function areBranchesHiddenCombining(b1: string, b2: string): boolean {
  return HIDDEN_COMBINATION_PAIRS.some(([l, r]) => (l === b1 && r === b2) || (l === b2 && r === b1));
}

function areStemsFiveCombining(s1: string, s2: string): boolean {
  return STEM_COMBINATIONS.some(
    ({ stems: [l, r] }) => (l === s1 && r === s2) || (l === s2 && r === s1),
  );
}

function isSupportTenGod(tg: string): boolean {
  return tg === '比肩' || tg === '劫财' || tg === '正印' || tg === '偏印';
}

function isDrainTenGod(tg: string): boolean {
  return tg === '食神' || tg === '伤官' || tg === '正财' || tg === '偏财' || tg === '正官' || tg === '七杀';
}

function isWealthOrOfficer(tg: string): boolean {
  return tg === '正财' || tg === '偏财' || tg === '正官' || tg === '七杀';
}

function isWuxingElement(value: unknown): value is WuxingElement {
  return value === '木' || value === '火' || value === '土' || value === '金' || value === '水';
}

function isTenGodName(value: unknown): value is TenGodName {
  return typeof value === 'string' && (TEN_GOD_LIST as readonly string[]).includes(value);
}

function uniqueStrings<T extends string>(items: T[]): T[] {
  return [...new Set(items)];
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}
