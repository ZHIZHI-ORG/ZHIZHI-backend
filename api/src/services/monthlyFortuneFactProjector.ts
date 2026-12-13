import { createHash } from 'node:crypto';
import type { BaziProfile } from '../models/BaziProfile';
import type {
  DailyFortuneHiddenStem,
  DailyFortuneInteractionParticipant,
  DailyFortuneJsonValue,
  DailyFortuneMingliInteraction,
} from '../models/DailyFortune';
import {
  MONTHLY_FORTUNE_FACT_VERSION,
  MONTHLY_KEY_DATE_REF_IDS,
  MonthlyFortuneAdjacentMonthFact,
  MonthlyFortuneBannerPreview,
  MonthlyFortuneFactsWithoutUserContext,
  MonthlyFortuneKeyDateTone,
  MonthlyFortuneNatalPillarFact,
  MonthlyFortunePhaseKey,
  MonthlyFortuneTimingPillarFact,
  MonthlyKeyDateCandidate,
  MonthlyKeyDateTriggerType,
  MonthlyNatalPillarPosition,
  MonthlyPhaseWindowFact,
  MonthlySanitizedZipingFacts,
  MonthlySolarTermAnchor,
  MonthlySolarTermEndAnchor,
} from '../models/MonthlyFortune';
import {
  AnnualLuckData,
  buildDailyLuckData,
  buildHiddenStemData,
  ensureChartLuckMetadata,
  FullChartResult,
  GAN_WUXING,
  MajorCycleData,
  MonthlyLuckData,
  PillarData,
  selectMajorCycleByDate,
  WUXING_CONTROLS,
  ZHI_WUXING,
} from '../utils/baziCalculator';
import {
  BRANCH_CLASHES,
  BRANCH_HARMS,
  BRANCH_SIX_COMBINATIONS,
  BRANCH_THREE_HARMONIES,
  BRANCH_THREE_MEETINGS,
} from '../utils/ganZhiRelationRules';
import { SupportedLocale, parseOptionalLocale } from '../utils/locale';
import {
  buildMangpaiStructureFacts,
  LU_BRANCH_BY_STEM,
  YANG_REN_BRANCH_BY_YANG_STEM,
} from '../utils/mangpaiStructureFacts';
import {
  buildNatalMingliInteractions,
  buildTimingMingliInteractions,
  MingliInteraction,
} from '../utils/mingliInteractionEngine';
import { buildPatternCandidates } from '../utils/patternJudgement';
import {
  buildZipingStructureFacts,
  ZipingStructureFactsResult,
} from '../utils/zipingStructureFacts';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Solar, Lunar: LunarLib } = require('lunar-javascript') as { Solar: any; Lunar: any };

export const SHANGHAI_TIMEZONE = 'Asia/Shanghai' as const;

const ZHONG_QI_NAMES = new Set([
  '雨水',
  '春分',
  '谷雨',
  '小满',
  '夏至',
  '大暑',
  '处暑',
  '秋分',
  '霜降',
  '小雪',
  '冬至',
  '大寒',
]);

const JIE_TERM_FALLBACK_BY_MONTH: Readonly<Record<number, string>> = {
  1: '立春',
  2: '惊蛰',
  3: '清明',
  4: '立夏',
  5: '芒种',
  6: '小暑',
  7: '立秋',
  8: '白露',
  9: '寒露',
  10: '立冬',
  11: '大雪',
  12: '小寒',
};

const ZHONG_QI_FALLBACK_BY_MONTH: Readonly<Record<number, string>> = {
  1: '雨水',
  2: '春分',
  3: '谷雨',
  4: '小满',
  5: '夏至',
  6: '大暑',
  7: '处暑',
  8: '秋分',
  9: '霜降',
  10: '小雪',
  11: '冬至',
  12: '大寒',
};

const ENGLISH_SOLAR_TERMS: Readonly<Record<string, string>> = {
  立春: 'Start of Spring',
  雨水: 'Rain Water',
  惊蛰: 'Awakening of Insects',
  春分: 'Spring Equinox',
  清明: 'Clear and Bright',
  谷雨: 'Grain Rain',
  立夏: 'Start of Summer',
  小满: 'Grain Buds',
  芒种: 'Grain in Ear',
  夏至: 'Summer Solstice',
  小暑: 'Minor Heat',
  大暑: 'Major Heat',
  立秋: 'Start of Autumn',
  处暑: 'End of Heat',
  白露: 'White Dew',
  秋分: 'Autumn Equinox',
  寒露: 'Cold Dew',
  霜降: "Frost's Descent",
  立冬: 'Start of Winter',
  小雪: 'Minor Snow',
  大雪: 'Major Snow',
  冬至: 'Winter Solstice',
  小寒: 'Minor Cold',
  大寒: 'Major Cold',
};

const ENGLISH_MONTH_ABBR = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const GAN_ZHI_ROMANIZATION: Readonly<Record<string, string>> = {
  甲: 'Jia',
  乙: 'Yi',
  丙: 'Bing',
  丁: 'Ding',
  戊: 'Wu',
  己: 'Ji',
  庚: 'Geng',
  辛: 'Xin',
  壬: 'Ren',
  癸: 'Gui',
  子: 'Zi',
  丑: 'Chou',
  寅: 'Yin',
  卯: 'Mao',
  辰: 'Chen',
  巳: 'Si',
  午: 'Wu',
  未: 'Wei',
  申: 'Shen',
  酉: 'You',
  戌: 'Xu',
  亥: 'Hai',
};

const STORAGE_BRANCHES = new Set(['辰', '戌', '丑', '未']);

export class MonthlyFortuneFactError extends Error {
  constructor(
    message: string,
    public readonly code: string = 'MONTHLY_FACTS_INCOMPLETE',
  ) {
    super(message);
    this.name = 'MonthlyFortuneFactError';
    Object.setPrototypeOf(this, MonthlyFortuneFactError.prototype);
  }
}

export interface ProjectMonthlyFortuneFactsInput {
  profile: BaziProfile;
  chart?: Partial<FullChartResult> | Record<string, any> | null;
  /** Instant or `YYYY-MM-DD` date anchored in `Asia/Shanghai`. Defaults to `new Date()`. */
  now?: Date | string;
  /** Optional explicit `YYYY-干支` key (e.g. `'2026-己亥'`) to project a specific solar-term month. */
  liuyueKey?: string;
  locale?: SupportedLocale;
}

interface FlattenedMonthlyLuckEntry {
  annual: AnnualLuckData;
  monthly: MonthlyLuckData;
  canonicalKey: string;
  startYearKey: string;
}

/**
 * Resolves the current calendar date (`YYYY-MM-DD`) strictly in `Asia/Shanghai`.
 */
export function resolveShanghaiDateString(now: Date | string = new Date()): string {
  if (typeof now === 'string') {
    const trimmed = now.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new MonthlyFortuneFactError('无效的参考时间格式', 'INVALID_REFERENCE_DATE');
    }
    return formatInstantInShanghai(parsed);
  }
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new MonthlyFortuneFactError('无效的参考时间对象', 'INVALID_REFERENCE_DATE');
  }
  return formatInstantInShanghai(now);
}

/**
 * Projects the complete deterministic 6-layer BaZi monthly fortune package
 * (`baziCalculator` + `patternJudgement` + `zipingStructureFacts` +
 * `mingliInteractionEngine` + `mangpaiStructureFacts` + 30-day 5-method `K1..K6`),
 * strictly excluding user reality context, behavioral click rates, and all
 * `十二长生` (`lifecycle` / `self_sitting`) fields.
 */
export function projectMonthlyFortuneFacts(
  input: ProjectMonthlyFortuneFactsInput,
): MonthlyFortuneFactsWithoutUserContext {
  const locale = parseOptionalLocale(input.locale);
  const referenceDate = resolveShanghaiDateString(input.now ?? new Date());
  const profile = input.profile;
  if (!profile) {
    throw new MonthlyFortuneFactError('缺少八字档案', 'MISSING_PROFILE');
  }

  const rawChart = resolveNormalizedChartClone(profile, input.chart);
  const hasKnownHour = detectKnownBirthHour(profile, rawChart);
  const hourPrecision: 'known' | 'unknown' = hasKnownHour ? 'known' : 'unknown';

  const dayMaster = String(
    rawChart.dayMaster || profile.day_master || rawChart.day?.stem || '',
  ).trim();
  if (!dayMaster) {
    throw new MonthlyFortuneFactError('八字档案缺少日主天干', 'MISSING_DAY_MASTER');
  }
  const dayMasterElement = String(
    rawChart.dayMasterElement || profile.day_master_element || GAN_WUXING[dayMaster] || '',
  ).trim();

  // Strip synthetic noon hour pillar when birth hour is unknown
  const actualNatalChart = hasKnownHour
    ? rawChart
    : stripHourPillarFromChart(rawChart);

  const natalPillars = buildSanitizedNatalPillars(actualNatalChart, dayMaster, hasKnownHour);

  // Flatten across all majorCycles -> annualLuck -> monthlyLuck to cleanly cross 立春 and 大运 boundaries
  const majorCycles: MajorCycleData[] = Array.isArray(rawChart.majorCycles)
    ? rawChart.majorCycles
    : [];
  const flattenedMonths = flattenMonthlyLuckTimeline(majorCycles);
  if (flattenedMonths.length === 0) {
    throw new MonthlyFortuneFactError('命盘缺少流月大运时间线', 'MISSING_MONTHLY_TIMELINE');
  }

  const currentIdx = resolveTargetMonthlyEntryIndex(
    flattenedMonths,
    referenceDate,
    input.liuyueKey,
  );
  const currentEntry = flattenedMonths[currentIdx];
  const prevEntry = currentIdx > 0 ? flattenedMonths[currentIdx - 1] : null;
  const nextEntry = currentIdx + 1 < flattenedMonths.length ? flattenedMonths[currentIdx + 1] : null;

  const startDate = currentEntry.monthly.startDate;
  const endDate = currentEntry.monthly.endDate;
  if (!isYmd(startDate) || !isYmd(endDate) || endDate <= startDate) {
    throw new MonthlyFortuneFactError('流月节气起止日期不完整', 'INVALID_SOLAR_TERM_RANGE');
  }

  const monthDays = enumerateCalendarDaysExclusive(startDate, endDate);
  if (monthDays.length < 25 || monthDays.length > 35) {
    throw new MonthlyFortuneFactError(
      `流月天数异常 (${monthDays.length})`,
      'INVALID_SOLAR_MONTH_LENGTH',
    );
  }

  // Resolve exact active 大运 on the month's start/reference date and guard `'童限'`
  const activeDateForCycle =
    referenceDate >= startDate && referenceDate < endDate ? referenceDate : startDate;
  const activeMajorCycle = resolveActiveMajorCycle(
    majorCycles,
    activeDateForCycle,
    rawChart.startDate,
  );
  const isChildhoodLimit =
    !activeMajorCycle
    || activeMajorCycle.ganZhi === '童限'
    || (!activeMajorCycle.stem && !activeMajorCycle.branch);

  const dayunFact = buildDayunTimingFact(activeMajorCycle, dayMaster, isChildhoodLimit);
  const liunianFact = buildAnnualTimingFact(currentEntry.annual, dayMaster);
  const liuyueFact = buildMonthlyTimingFact(
    currentEntry.annual,
    currentEntry.monthly,
    dayMaster,
  );
  const prevLiuyueFact = prevEntry ? buildAdjacentMonthFact(prevEntry) : null;
  const nextLiuyueFact = nextEntry
    ? buildAdjacentMonthFact(nextEntry)
    : synthesizeFallbackNextMonthFact(endDate, dayMaster);

  // Scan daily Solar.fromYmd(y,m,d).getLunar().getJieQi() — NEVER getJieQiTable() ('DONG_ZHI'/'DA_HAN' bug guard)
  const { solarTermStart, solarTermMid, solarTermEnd } = scanSolarTermsDaily({
    monthDays,
    startDate,
    endDate,
    monthOrdinal: currentEntry.monthly.month,
    fallbackStartTerm: currentEntry.monthly.solarTerm,
    nextMonthGanZhi: nextLiuyueFact?.gan_zhi || '',
  });

  const phaseWindows = buildCrispPhaseWindows(monthDays);
  const solarRangeLabelZh = `${solarTermStart.name} ${formatMmDd(solarTermStart.date)} — ${formatMmDd(solarTermEnd.inclusive_end_date)}`;
  const solarRangeLabelEn = `${translateSolarTermEn(solarTermStart.name)} · ${formatEnglishMonthDay(solarTermStart.date)} – ${formatEnglishMonthDay(solarTermEnd.inclusive_end_date)}`;

  // Build 3-pillar or 4-pillar Zi-Ping structure facts (never passing synthetic noon weightedWuxing for unknown hour)
  const patternCandidates = buildPatternCandidates({
    dayMaster,
    year: actualNatalChart.year,
    month: actualNatalChart.month,
    day: actualNatalChart.day,
    ...(hasKnownHour && actualNatalChart.time ? { time: actualNatalChart.time } : {}),
    ...(hasKnownHour && rawChart.weightedWuxing ? { weightedWuxing: rawChart.weightedWuxing } : {}),
  });
  const rawZipingFacts = buildZipingStructureFacts({
    dayMaster,
    dayMasterElement,
    year: actualNatalChart.year,
    month: actualNatalChart.month,
    day: actualNatalChart.day,
    ...(hasKnownHour && actualNatalChart.time ? { time: actualNatalChart.time } : {}),
    patternCandidates,
  });
  const sanitizedZipingFacts = sanitizeZipingFactsForMonthly(rawZipingFacts);

  // Build Mingli natal & timing interactions (omitting dayun when 童限, omitting hour when unknown)
  const natalInteractionsRaw = buildNatalMingliInteractions(actualNatalChart);
  const timingInteractionsRaw = buildTimingMingliInteractions(actualNatalChart, {
    dayun: isChildhoodLimit ? null : activeMajorCycle,
    liunian: currentEntry.annual,
    liuyue: currentEntry.monthly,
  });
  const natalInteractions = natalInteractionsRaw.map(mapInteractionToContract);
  const timingInteractions = timingInteractionsRaw.map(mapInteractionToContract);

  // Build Mang-Pai structure facts & 2x2 Zi-Ping x Mang-Pai arbitration
  const mangpaiFacts = buildMangpaiStructureFacts({
    dayMaster,
    hourPrecision,
    year: natalPillars.find((p) => p.position === 'year')!,
    month: natalPillars.find((p) => p.position === 'month')!,
    day: natalPillars.find((p) => p.position === 'day')!,
    hour: hasKnownHour ? natalPillars.find((p) => p.position === 'hour') || null : null,
    dayun: isChildhoodLimit ? null : dayunFact,
    liunian: liunianFact,
    liuyue: liuyueFact,
    zipingStructureFacts: sanitizedZipingFacts,
  });

  // Run 30-day 5-method Key Date Scanner across [startDate, endDate) -> K1..K6
  const keyDateCandidates = scanMonthlyKeyDateCandidates({
    dayMaster,
    monthDays,
    phaseWindows,
    solarTermMid,
    natalPillars,
    dayunFact: isChildhoodLimit ? null : dayunFact,
    liunianFact,
    liuyueFact,
    nextLiuyueFact,
    natalInteractions,
    timingInteractions,
    locale,
  });

  const observedPillars: MonthlyNatalPillarPosition[] = hasKnownHour
    ? ['year', 'month', 'day', 'hour']
    : ['year', 'month', 'day'];

  return {
    fact_version: MONTHLY_FORTUNE_FACT_VERSION,
    timezone: SHANGHAI_TIMEZONE,
    reference_date: referenceDate,
    locale,
    liuyue_key: currentEntry.canonicalKey,
    bazi_year: currentEntry.annual.year,
    year_gan_zhi: currentEntry.annual.ganZhi,
    month_gan_zhi: currentEntry.monthly.ganZhi,
    hour_precision: hourPrecision,
    solar_term_start: solarTermStart,
    solar_term_mid: solarTermMid,
    solar_term_end: solarTermEnd,
    solar_range_label_zh: solarRangeLabelZh,
    solar_range_label_en: solarRangeLabelEn,
    phase_windows: phaseWindows,
    natal: {
      day_master: dayMaster,
      day_master_element: dayMasterElement,
      observed_pillars: observedPillars,
      pillars: natalPillars,
    },
    timing: {
      is_childhood_limit: isChildhoodLimit,
      dayun: dayunFact,
      liunian: liunianFact,
      prev_liuyue: prevLiuyueFact,
      liuyue: liuyueFact,
      next_liuyue: nextLiuyueFact,
    },
    ziping_structure_facts: sanitizedZipingFacts,
    mingli_interactions: {
      rule_version: 'mingli_interactions_v1',
      natal: natalInteractions,
      timing: timingInteractions,
    },
    mangpai_structure_facts: mangpaiFacts,
    key_date_candidates: keyDateCandidates,
  };
}

/**
 * Deterministic 0-AI-token banner copy for `status === 'pending'` (or pre-generation fallback).
 * Strictly human-first, non-jargon, uses 「运书」 (NEVER `命书`),
 * ~18–24 zh chars for `headline`, ~48–68 zh chars for 2-line `hook`,
 * and zero CJK characters when `locale === 'en'`.
 */
export function buildDeterministicMonthlyBannerPreview(
  facts: MonthlyFortuneFactsWithoutUserContext,
  localeInput?: SupportedLocale,
): MonthlyFortuneBannerPreview {
  const locale = parseOptionalLocale(localeInput ?? facts.locale);
  const { quadrant } = facts.mangpai_structure_facts.arbitration_summary;
  const vectors = facts.mangpai_structure_facts.work_vectors;
  const dayShaken = vectors.some(
    (v) => v.classification === 'host_palace_strain_or_loss' && v.host_palace === 'day',
  );
  const careerFocus = vectors.some((v) => v.target_category === 'officer');

  if (locale === 'en') {
    const yearRom = romanizeGanZhi(facts.year_gan_zhi);
    const monthRom = romanizeGanZhi(facts.month_gan_zhi);
    const startEn = translateSolarTermEn(facts.solar_term_start.name);
    const midEn = translateSolarTermEn(facts.solar_term_mid.name);
    const eyebrow = `Monthly Fortune Book · ${yearRom} Yr ${monthRom} Mo`;

    if (quadrant === 'harmonious_harvest') {
      return {
        eyebrow,
        solar_range_label: facts.solar_range_label_en,
        headline: careerFocus
          ? 'Outer timing meets steady footing to bring key work home'
          : 'Momentum aligns cleanly so tangible gains can settle in',
        hook: `From ${startEn}, collaboration and practical returns gather pace; around ${midEn}, open the five-volume Fortune Book for your career, wealth, and key dates.`,
      };
    }

    if (quadrant === 'external_breakthrough_with_internal_drain') {
      return {
        eyebrow,
        solar_range_label: facts.solar_range_label_en,
        headline: 'Real breakthroughs are within reach if you guard your stamina',
        hook: `After ${startEn}, demanding work yields concrete progress while stretching energy thin; pace around ${midEn} and read all five volumes for clear timing.`,
      };
    }

    if (quadrant === 'surface_calm_with_host_strain') {
      return {
        eyebrow,
        solar_range_label: facts.solar_range_label_en,
        headline: dayShaken
          ? 'The surface feels calm, yet close ties and budgets need care'
          : 'Bright options appear upfront, so check boundaries before committing',
        hook: `Since ${startEn}, smooth-looking invitations carry subtle wear on finances or close ties; around ${midEn}, use this five-volume Fortune Book to stay grounded.`,
      };
    }

    return {
      eyebrow,
      solar_range_label: facts.solar_range_label_en,
      headline: dayShaken
        ? 'Shifting currents call for steadying your closest priorities first'
        : 'Narrow your focus in brisk headwinds to keep the real initiative',
      hook: `Entering ${startEn}, rapid outer shifts reward protecting cash flow and daily rhythm over rushing; past ${midEn}, let five volumes guide a steady month.`,
    };
  }

  // zh-Hans copy (strictly 18–24 zh chars headline, 48–68 zh chars hook, ZERO BaZi jargon, ZERO 命书)
  const eyebrow = `流月运书 · ${facts.year_gan_zhi}年${facts.month_gan_zhi}月`;
  const startTerm = facts.solar_term_start.name;
  const midTerm = facts.solar_term_mid.name;

  if (quadrant === 'harmonious_harvest') {
    return {
      eyebrow,
      solar_range_label: facts.solar_range_label_zh,
      headline: careerFocus
        ? '外部风向与手头步调同频，正适合把关键事稳稳落地'
        : '顺风处更见定力，把实质进展一笔一笔收进自己手里',
      hook: `自${startTerm}入月，合作推进与资源兑现渐次明朗；待${midTerm}前后顺势收拢重点，五卷运书为你拆解事业、财帛与关键应期。`,
    };
  }

  if (quadrant === 'external_breakthrough_with_internal_drain') {
    return {
      eyebrow,
      solar_range_label: facts.solar_range_label_zh,
      headline: careerFocus
        ? '外事推进渐有破局之势，更要给身心留出换气的余地'
        : '硬仗能打出实在回响，但别用透支精力去换一时快进',
      hook: `自${startTerm}起手头攻坚易见实质突破，但精力弦也绷得更紧；${midTerm}前后宜调慢半拍，展卷细看本月进退节奏与关键节点。`,
    };
  }

  if (quadrant === 'surface_calm_with_host_strain') {
    return {
      eyebrow,
      solar_range_label: facts.solar_range_label_zh,
      headline: dayShaken
        ? '台面节奏看似平顺，越在亲近关系与账目上越要留心'
        : '热闹机会在眼前铺开，先核清底线再决定往哪里用力',
      hook: `${startTerm}之后外在邀约与议题看似顺畅，实则暗藏账目与关系磨合；${midTerm}前后重在守住边界，展卷细读五卷避耗与应对指南。`,
    };
  }

  return {
    eyebrow,
    solar_range_label: facts.solar_range_label_zh,
    headline: dayShaken
      ? '外在变数与内在消耗交织，先稳住手边最要紧的秩序'
      : '不必在迎风处强行抢跑，收拢战线反而更能守住主动',
    hook: `${startTerm}交节后外部节奏偏急，盲目铺摊不如先护稳现金流与近身秩序；${midTerm}过后气机渐定，五卷运书陪你安稳度月。`,
  };
}

/**
 * Deterministic SHA-256 fingerprint of the pure BaZi monthly facts (excluding locale/reference_date).
 */
export function hashMonthlyFortuneFacts(
  facts: MonthlyFortuneFactsWithoutUserContext,
): string {
  const payload = {
    fact_version: facts.fact_version,
    liuyue_key: facts.liuyue_key,
    hour_precision: facts.hour_precision,
    solar_term_start: facts.solar_term_start,
    solar_term_mid: facts.solar_term_mid,
    solar_term_end: facts.solar_term_end,
    phase_windows: facts.phase_windows,
    natal: facts.natal,
    timing: facts.timing,
    ziping_structure_facts: facts.ziping_structure_facts,
    mingli_interactions: facts.mingli_interactions,
    mangpai_structure_facts: facts.mangpai_structure_facts,
    key_date_candidates: facts.key_date_candidates.map((item) => ({
      ref_id: item.ref_id,
      solar_date: item.solar_date,
      day_gan_zhi: item.day_gan_zhi,
      trigger_type: item.trigger_type,
      recommended_tone: item.recommended_tone,
    })),
  };
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

// ============================================================
// Internal Chart & Luck Timeline Helpers
// ============================================================

function resolveNormalizedChartClone(
  profile: BaziProfile,
  chartOverride?: Partial<FullChartResult> | Record<string, any> | null,
): any {
  const source = chartOverride || profile.full_chart;
  if (source && Array.isArray(source.majorCycles) && source.majorCycles.length > 0) {
    const cloned = JSON.parse(JSON.stringify(source));
    return ensureChartLuckMetadata(cloned, profile.day_master);
  }

  // Fallback synchronous build from profile birth fields when full_chart was omitted in fixtures
  if (
    typeof profile.birth_year === 'number'
    && typeof profile.birth_month === 'number'
    && typeof profile.birth_day === 'number'
  ) {
    const built = buildSyncChartFromProfile(profile);
    return ensureChartLuckMetadata(built, profile.day_master);
  }

  throw new MonthlyFortuneFactError('八字档案缺少完整命盘数据', 'MISSING_FULL_CHART');
}

function buildSyncChartFromProfile(profile: BaziProfile): any {
  const hasKnownHour = profile.birth_hour !== undefined && profile.birth_hour !== null;
  const hour = hasKnownHour ? Number(profile.birth_hour) : 12;
  const minute = profile.birth_minute ?? 0;
  const genderNum = profile.gender === 'female' ? 2 : 1;

  const baseSolar = profile.is_lunar
    ? LunarLib.fromYmd(profile.birth_year, profile.birth_month, profile.birth_day).getSolar()
    : Solar.fromYmdHms(profile.birth_year, profile.birth_month, profile.birth_day, hour, minute, 0);
  const solar = profile.is_lunar
    ? Solar.fromYmdHms(baseSolar.getYear(), baseSolar.getMonth(), baseSolar.getDay(), hour, minute, 0)
    : baseSolar;

  const lunar = solar.getLunar();
  const bazi = lunar.getEightChar();
  bazi.setSect(1);

  const dayMaster = bazi.getDayGan();
  const makePillar = (
    name: string,
    stem: string,
    branch: string,
    tenGod: string,
    voidInfo: string,
    naYin: string,
  ): PillarData => ({
    name,
    stem,
    stemElement: GAN_WUXING[stem] || '',
    branch,
    branchElement: ZHI_WUXING[branch] || '',
    ganZhi: `${stem}${branch}`,
    tenGod,
    hiddenStems: buildHiddenStemData(dayMaster, branch),
    lifecycle: '',
    selfSitting: '',
    voidInfo: voidInfo || '',
    naYin: naYin || '',
    shenSha: [],
  });

  const yun = bazi.getYun(genderNum, 1);
  const startSolar = yun.getStartSolar();
  const startDate = startSolar ? startSolar.toYmd() : '';
  const daYunList = yun.getDaYun();

  const majorCycles: MajorCycleData[] = daYunList.slice(0, 10).map((dy: any, index: number) => {
    const gz = dy.getGanZhi() || '童限';
    const stem = gz === '童限' ? '' : (gz[0] || '');
    const branch = gz === '童限' ? '' : (gz[1] || '');
    const liuNian = (dy.getLiuNian?.() || []).map((ln: any) => {
      const lnGz = ln.getGanZhi?.() || '';
      const monthlyLuck = (ln.getLiuYue?.() || []).map((ly: any, mIdx: number) => {
        const mGz = ly.getGanZhi?.() || '';
        return {
          month: mIdx + 1,
          monthInChinese: ly.getMonthInChinese?.() || '',
          solarTerm: JIE_TERM_FALLBACK_BY_MONTH[mIdx + 1],
          stem: mGz[0] || '',
          branch: mGz[1] || '',
          ganZhi: mGz,
          tenGod: computeTenGodSimple(dayMaster, mGz[0] || ''),
          tenGodBottom: buildHiddenStemData(dayMaster, mGz[1] || '')[0]?.tenGod || '',
          hiddenStems: buildHiddenStemData(dayMaster, mGz[1] || ''),
          lifecycle: '',
          selfSitting: '',
          naYin: '',
          xun: ly.getXun?.() || '',
          xunKong: ly.getXunKong?.() || '',
        };
      });
      return {
        year: ln.getYear(),
        age: ln.getAge?.() || 0,
        stem: lnGz[0] || '',
        branch: lnGz[1] || '',
        ganZhi: lnGz,
        tenGodTop: computeTenGodSimple(dayMaster, lnGz[0] || ''),
        tenGodBottom: buildHiddenStemData(dayMaster, lnGz[1] || '')[0]?.tenGod || '',
        hiddenStems: buildHiddenStemData(dayMaster, lnGz[1] || ''),
        lifecycle: '',
        selfSitting: '',
        naYin: '',
        xun: ln.getXun?.() || '',
        xunKong: ln.getXunKong?.() || '',
        monthlyLuck,
      };
    });

    return {
      startYear: dy.getStartYear(),
      endYear: dy.getEndYear(),
      ...(index === 0
        ? { startDate: solar.toYmd(), endDate: startDate }
        : startSolar
          ? {
              startDate: startSolar.nextYear((index - 1) * 10).toYmd(),
              endDate: startSolar.nextYear(index * 10).toYmd(),
            }
          : {}),
      age: dy.getStartAge(),
      endAge: dy.getEndAge(),
      stem,
      branch,
      ganZhi: gz,
      tenGod: gz === '童限' ? '童限' : computeTenGodSimple(dayMaster, stem),
      hiddenStems: branch ? buildHiddenStemData(dayMaster, branch) : [],
      lifecycle: '',
      selfSitting: '',
      naYin: '',
      xun: gz === '童限' ? '' : (dy.getXun?.() || ''),
      xunKong: gz === '童限' ? '' : (dy.getXunKong?.() || ''),
      annualLuck: liuNian,
    };
  });

  return {
    solar: solar.toYmdHms(),
    dayMaster,
    dayMasterElement: GAN_WUXING[dayMaster] || '',
    year: makePillar('年柱', bazi.getYearGan(), bazi.getYearZhi(), bazi.getYearShiShenGan(), bazi.getYearXunKong(), bazi.getYearNaYin()),
    month: makePillar('月柱', bazi.getMonthGan(), bazi.getMonthZhi(), bazi.getMonthShiShenGan(), bazi.getMonthXunKong(), bazi.getMonthNaYin()),
    day: makePillar('日柱', dayMaster, bazi.getDayZhi(), '日主', bazi.getDayXunKong(), bazi.getDayNaYin()),
    time: makePillar('时柱', bazi.getTimeGan(), bazi.getTimeZhi(), bazi.getTimeShiShenGan(), bazi.getTimeXunKong(), bazi.getTimeNaYin()),
    startAge: yun.getStartYear(),
    startDate,
    isForward: yun.isForward(),
    majorCycles,
    calculationInfo: hasKnownHour ? {} : { hourPrecision: 'unknown', internalFallbackHour: 12 },
  };
}

function detectKnownBirthHour(profile: BaziProfile, chart: any): boolean {
  if (profile.birth_hour === null || profile.birth_hour === undefined) {
    return false;
  }
  if (profile.calculation_metadata?.hour_precision === 'unknown') {
    return false;
  }
  if (chart?.calculationInfo?.hourPrecision === 'unknown') {
    return false;
  }
  return Boolean(chart?.time?.stem && chart?.time?.branch);
}

function stripHourPillarFromChart(chart: any): any {
  const { time: _time, hour: _hour, ...rest } = chart || {};
  return rest;
}

function buildSanitizedNatalPillars(
  actualChart: any,
  dayMaster: string,
  hasKnownHour: boolean,
): MonthlyFortuneNatalPillarFact[] {
  const defs: Array<{ key: 'year' | 'month' | 'day' | 'time'; position: MonthlyNatalPillarPosition }> = [
    { key: 'year', position: 'year' },
    { key: 'month', position: 'month' },
    { key: 'day', position: 'day' },
    ...(hasKnownHour ? [{ key: 'time' as const, position: 'hour' as const }] : []),
  ];

  return defs.map(({ key, position }) => {
    const raw = actualChart[key];
    const stem = String(raw?.stem || '').trim();
    const branch = String(raw?.branch || '').trim();
    if (!stem || !branch) {
      throw new MonthlyFortuneFactError(`命局缺少 ${position} 柱干支`, 'MISSING_NATAL_PILLAR');
    }
    const rawHidden = Array.isArray(raw?.hiddenStems) && raw.hiddenStems.length > 0
      ? raw.hiddenStems
      : buildHiddenStemData(dayMaster, branch);
    const hiddenStems: DailyFortuneHiddenStem[] = rawHidden.map((item: any) => ({
      stem: String(item.stem || '').trim(),
      ten_god: String(item.tenGod || item.ten_god || computeTenGodSimple(dayMaster, String(item.stem || ''))),
      element: String(item.element || GAN_WUXING[String(item.stem || '')] || ''),
    }));

    const tenGod = position === 'day'
      ? '日主'
      : String(raw?.tenGod || raw?.ten_god || computeTenGodSimple(dayMaster, stem));

    const pillarFact: MonthlyFortuneNatalPillarFact = {
      position,
      gan_zhi: `${stem}${branch}`,
      stem,
      branch,
      stem_element: String(raw?.stemElement || GAN_WUXING[stem] || ''),
      branch_element: String(raw?.branchElement || ZHI_WUXING[branch] || ''),
      ten_god: tenGod,
      hidden_stems: hiddenStems,
      void_info: String(raw?.voidInfo || raw?.void_info || ''),
      na_yin: String(raw?.naYin || raw?.na_yin || ''),
    };
    if (hasKnownHour && Array.isArray(raw?.shenSha) && raw.shenSha.length > 0) {
      const filteredShenSha = raw.shenSha
        .filter((s: unknown): s is string => typeof s === 'string' && s !== '学堂' && s !== '正学堂')
        .map(scrubTwelveStageWords);
      if (filteredShenSha.length > 0) {
        pillarFact.shen_sha = filteredShenSha as DailyFortuneJsonValue;
      }
    }
    return pillarFact;
  });
}

function flattenMonthlyLuckTimeline(
  majorCycles: MajorCycleData[],
): FlattenedMonthlyLuckEntry[] {
  const byStartDate = new Map<string, FlattenedMonthlyLuckEntry>();

  const allAnnuals = majorCycles.flatMap((cycle) => cycle.annualLuck || []);
  for (const annual of allAnnuals) {
    const months = annual.monthlyLuck || [];
    for (const monthly of months) {
      if (!isYmd(monthly.startDate) || !isYmd(monthly.endDate) || !monthly.ganZhi) {
        continue;
      }
      if (!byStartDate.has(monthly.startDate)) {
        byStartDate.set(monthly.startDate, {
          annual,
          monthly,
          canonicalKey: `${annual.year}-${monthly.ganZhi}`,
          startYearKey: `${monthly.startDate.slice(0, 4)}-${monthly.ganZhi}`,
        });
      }
    }
  }

  return [...byStartDate.values()].sort((left, right) =>
    (left.monthly.startDate || '').localeCompare(right.monthly.startDate || ''),
  );
}

function resolveTargetMonthlyEntryIndex(
  entries: FlattenedMonthlyLuckEntry[],
  referenceDate: string,
  liuyueKey?: string,
): number {
  if (liuyueKey !== undefined && liuyueKey.trim() !== '') {
    const normalized = liuyueKey.trim();
    if (!/^\d{4}-[\u4e00-\u9fff]{2}$/.test(normalized)) {
      throw new MonthlyFortuneFactError('liuyue_key 格式无效，须为 YYYY-干支', 'INVALID_LIUYUE_KEY');
    }
    const exactIdx = entries.findIndex((e) => e.canonicalKey === normalized);
    if (exactIdx >= 0) return exactIdx;
    const startYearIdx = entries.findIndex((e) => e.startYearKey === normalized);
    if (startYearIdx >= 0) return startYearIdx;
    throw new MonthlyFortuneFactError(`未找到流月 ${normalized}`, 'LIUYUE_NOT_FOUND');
  }

  const byDateIdx = entries.findIndex(
    (e) =>
      Boolean(e.monthly.startDate && e.monthly.endDate)
      && referenceDate >= e.monthly.startDate!
      && referenceDate < e.monthly.endDate!,
  );
  if (byDateIdx >= 0) return byDateIdx;

  throw new MonthlyFortuneFactError(
    `参考日期 ${referenceDate} 超出档案流月范围`,
    'REFERENCE_DATE_OUT_OF_RANGE',
  );
}

function resolveActiveMajorCycle(
  cycles: MajorCycleData[],
  targetDate: string,
  chartStartDate?: string,
): MajorCycleData | undefined {
  const byRange = selectMajorCycleByDate(cycles, targetDate);
  if (byRange) return byRange;

  if (isYmd(chartStartDate) && targetDate < chartStartDate) {
    const childhood = cycles.find((c) => c.ganZhi === '童限');
    if (childhood) return childhood;
  }

  const calYear = Number(targetDate.slice(0, 4));
  return (
    cycles.find((c) => calYear >= c.startYear && calYear <= c.endYear)
    || cycles[0]
  );
}

function buildDayunTimingFact(
  cycle: MajorCycleData | undefined,
  dayMaster: string,
  isChildhoodLimit: boolean,
): MonthlyFortuneTimingPillarFact {
  if (!cycle || isChildhoodLimit) {
    return {
      gan_zhi: '童限',
      stem: null,
      branch: null,
      stem_element: null,
      branch_element: null,
      ten_god_top: null,
      ten_god_bottom: null,
      hidden_stems: [],
      void_info: '',
      na_yin: '',
      start_date: cycle?.startDate || null,
      end_date: cycle?.endDate || null,
      ...(typeof cycle?.startYear === 'number' ? { start_year: cycle.startYear } : {}),
      ...(typeof cycle?.endYear === 'number' ? { end_year: cycle.endYear } : {}),
      ...(typeof cycle?.age === 'number' ? { age_start: cycle.age } : {}),
      ...(typeof cycle?.endAge === 'number' ? { age_end: cycle.endAge } : {}),
      label: '童限',
    };
  }

  const stem = cycle.stem || cycle.ganZhi[0] || '';
  const branch = cycle.branch || cycle.ganZhi[1] || '';
  const hidden = buildSanitizedHiddenStems(cycle.hiddenStems, dayMaster, branch);

  return {
    gan_zhi: `${stem}${branch}`,
    stem,
    branch,
    stem_element: GAN_WUXING[stem] || null,
    branch_element: ZHI_WUXING[branch] || null,
    ten_god_top: cycle.tenGod || computeTenGodSimple(dayMaster, stem) || null,
    ten_god_bottom: hidden[0]?.ten_god || null,
    hidden_stems: hidden,
    void_info: cycle.xunKong || '',
    na_yin: cycle.naYin || '',
    start_date: cycle.startDate || null,
    end_date: cycle.endDate || null,
    start_year: cycle.startYear,
    end_year: cycle.endYear,
    age_start: cycle.age,
    age_end: cycle.endAge,
    label: null,
  };
}

function buildAnnualTimingFact(
  annual: AnnualLuckData,
  dayMaster: string,
): MonthlyFortuneTimingPillarFact {
  const stem = annual.stem || annual.ganZhi[0] || '';
  const branch = annual.branch || annual.ganZhi[1] || '';
  const hidden = buildSanitizedHiddenStems(annual.hiddenStems, dayMaster, branch);

  return {
    gan_zhi: `${stem}${branch}`,
    stem,
    branch,
    stem_element: GAN_WUXING[stem] || null,
    branch_element: ZHI_WUXING[branch] || null,
    ten_god_top: annual.tenGodTop || computeTenGodSimple(dayMaster, stem) || null,
    ten_god_bottom: annual.tenGodBottom || hidden[0]?.ten_god || null,
    hidden_stems: hidden,
    void_info: annual.xunKong || '',
    na_yin: annual.naYin || '',
    year: annual.year,
    start_date: annual.startDate || null,
    end_date: annual.endDate || null,
  };
}

function buildMonthlyTimingFact(
  annual: AnnualLuckData,
  monthly: MonthlyLuckData,
  dayMaster: string,
): MonthlyFortuneTimingPillarFact {
  const stem = monthly.stem || monthly.ganZhi[0] || '';
  const branch = monthly.branch || monthly.ganZhi[1] || '';
  const hidden = buildSanitizedHiddenStems(monthly.hiddenStems, dayMaster, branch);

  return {
    gan_zhi: `${stem}${branch}`,
    stem,
    branch,
    stem_element: GAN_WUXING[stem] || null,
    branch_element: ZHI_WUXING[branch] || null,
    ten_god_top: monthly.tenGod || computeTenGodSimple(dayMaster, stem) || null,
    ten_god_bottom: monthly.tenGodBottom || hidden[0]?.ten_god || null,
    hidden_stems: hidden,
    void_info: monthly.xunKong || '',
    na_yin: monthly.naYin || '',
    year: annual.year,
    month: monthly.month,
    solar_term: monthly.solarTerm || JIE_TERM_FALLBACK_BY_MONTH[monthly.month] || null,
    start_date: monthly.startDate || null,
    end_date: monthly.endDate || null,
  };
}

function buildAdjacentMonthFact(
  entry: FlattenedMonthlyLuckEntry,
): MonthlyFortuneAdjacentMonthFact {
  const stem = entry.monthly.stem || entry.monthly.ganZhi[0] || '';
  const branch = entry.monthly.branch || entry.monthly.ganZhi[1] || '';
  return {
    liuyue_key: entry.canonicalKey,
    year: entry.annual.year,
    year_gan_zhi: entry.annual.ganZhi,
    month: entry.monthly.month,
    gan_zhi: entry.monthly.ganZhi,
    stem,
    branch,
    ten_god_top: entry.monthly.tenGod || '',
    ten_god_bottom: entry.monthly.tenGodBottom || entry.monthly.hiddenStems?.[0]?.tenGod || '',
    solar_term: entry.monthly.solarTerm || JIE_TERM_FALLBACK_BY_MONTH[entry.monthly.month] || null,
    start_date: entry.monthly.startDate!,
    end_date: entry.monthly.endDate!,
  };
}

function synthesizeFallbackNextMonthFact(
  endDate: string,
  dayMaster: string,
): MonthlyFortuneAdjacentMonthFact | null {
  const [y, m, d] = endDate.split('-').map(Number);
  if (!y || !m || !d) return null;
  const probeSolar = Solar.fromYmdHms(y, m, d + 1 <= 28 ? d + 1 : d, 12, 0, 0);
  const bazi = probeSolar.getLunar().getEightChar();
  const yearGz = `${bazi.getYearGan()}${bazi.getYearZhi()}`;
  const monthStem = bazi.getMonthGan();
  const monthBranch = bazi.getMonthZhi();
  const monthGz = `${monthStem}${monthBranch}`;
  const hidden = buildHiddenStemData(dayMaster, monthBranch);
  const startTerm = queryDailyJieQi(endDate);
  // Scan forward up to 35 days to find the next Jie boundary
  let nextEnd = addDaysYmd(endDate, 30);
  for (let offset = 27; offset <= 34; offset += 1) {
    const candidate = addDaysYmd(endDate, offset);
    const jq = queryDailyJieQi(candidate);
    if (jq && !ZHONG_QI_NAMES.has(jq)) {
      nextEnd = candidate;
      break;
    }
  }
  const baziYear = monthBranch === '寅' && m <= 2 ? y : m === 1 ? y - 1 : y;
  return {
    liuyue_key: `${baziYear}-${monthGz}`,
    year: baziYear,
    year_gan_zhi: yearGz,
    month: 1,
    gan_zhi: monthGz,
    stem: monthStem,
    branch: monthBranch,
    ten_god_top: computeTenGodSimple(dayMaster, monthStem),
    ten_god_bottom: hidden[0]?.tenGod || '',
    solar_term: startTerm || null,
    start_date: endDate,
    end_date: nextEnd,
  };
}

function buildSanitizedHiddenStems(
  rawHidden: any[] | undefined,
  dayMaster: string,
  branch: string,
): DailyFortuneHiddenStem[] {
  const source = Array.isArray(rawHidden) && rawHidden.length > 0
    ? rawHidden
    : buildHiddenStemData(dayMaster, branch);
  return source.map((item: any) => ({
    stem: String(item.stem || '').trim(),
    ten_god: String(item.tenGod || item.ten_god || computeTenGodSimple(dayMaster, String(item.stem || ''))),
    element: String(item.element || GAN_WUXING[String(item.stem || '')] || ''),
  }));
}

// ============================================================
// Daily getJieQi() Solar-Term Scanner & Crisp Phase Windows
// ============================================================

function scanSolarTermsDaily(params: {
  monthDays: string[];
  startDate: string;
  endDate: string;
  monthOrdinal: number;
  fallbackStartTerm?: string;
  nextMonthGanZhi: string;
}): {
  solarTermStart: MonthlySolarTermAnchor;
  solarTermMid: MonthlySolarTermAnchor;
  solarTermEnd: MonthlySolarTermEndAnchor;
} {
  const { monthDays, startDate, endDate, monthOrdinal, fallbackStartTerm, nextMonthGanZhi } = params;
  const inclusiveEndDate = monthDays[monthDays.length - 1];

  const startName =
    queryDailyJieQi(startDate)
    || queryDailyJieQi(addDaysYmd(startDate, -1))
    || queryDailyJieQi(addDaysYmd(startDate, 1))
    || fallbackStartTerm
    || JIE_TERM_FALLBACK_BY_MONTH[monthOrdinal]
    || '交节';

  let midAnchor: MonthlySolarTermAnchor | null = null;
  for (let i = 1; i < monthDays.length; i += 1) {
    const day = monthDays[i];
    const jq = queryDailyJieQi(day);
    if (jq && ZHONG_QI_NAMES.has(jq)) {
      midAnchor = { name: jq, date: day };
      break;
    }
  }
  if (!midAnchor) {
    // Secondary pass for any solar term inside the interior window if naming ever varied
    for (let i = 10; i < monthDays.length - 5; i += 1) {
      const day = monthDays[i];
      const jq = queryDailyJieQi(day);
      if (jq) {
        midAnchor = { name: jq, date: day };
        break;
      }
    }
  }
  if (!midAnchor) {
    const midIdx = Math.floor(monthDays.length / 2);
    midAnchor = {
      name: ZHONG_QI_FALLBACK_BY_MONTH[monthOrdinal] || '中气',
      date: monthDays[midIdx],
    };
  }

  const nextOrdinal = monthOrdinal >= 12 ? 1 : monthOrdinal + 1;
  const endName =
    queryDailyJieQi(endDate)
    || queryDailyJieQi(addDaysYmd(endDate, 1))
    || queryDailyJieQi(addDaysYmd(endDate, -1))
    || JIE_TERM_FALLBACK_BY_MONTH[nextOrdinal]
    || '交节';

  return {
    solarTermStart: {
      name: startName,
      date: startDate,
    },
    solarTermMid: midAnchor,
    solarTermEnd: {
      name: endName,
      date: endDate,
      inclusive_end_date: inclusiveEndDate,
      next_month_gan_zhi: nextMonthGanZhi,
    },
  };
}

/**
 * Queries `Solar.fromYmd(y, m, d).getLunar().getJieQi()` directly on a calendar day.
 * Never calls `getJieQiTable()`, avoiding the year-end `'DONG_ZHI'/'DA_HAN'` key bug.
 */
function queryDailyJieQi(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return '';
  const raw = Solar.fromYmd(y, m, d).getLunar().getJieQi?.() || '';
  if (raw === 'DONG_ZHI') return '冬至';
  if (raw === 'XIAO_HAN') return '小寒';
  if (raw === 'DA_HAN') return '大寒';
  return String(raw).trim();
}

function buildCrispPhaseWindows(
  monthDays: string[],
): [MonthlyPhaseWindowFact, MonthlyPhaseWindowFact, MonthlyPhaseWindowFact] {
  const total = monthDays.length;
  const earlyLen = Math.floor(total / 3);
  const midLen = Math.floor((total - earlyLen) / 2);

  const earlyDays = monthDays.slice(0, earlyLen);
  const midDays = monthDays.slice(earlyLen, earlyLen + midLen);
  const lateDays = monthDays.slice(earlyLen + midLen);

  const makePhase = (
    key: MonthlyFortunePhaseKey,
    labelZh: string,
    labelEn: string,
    slice: string[],
  ): MonthlyPhaseWindowFact => {
    const start = slice[0];
    const end = slice[slice.length - 1];
    return {
      key,
      label_zh: labelZh,
      label_en: labelEn,
      start_date: start,
      end_date: end,
      date_range: `${formatMmDd(start)} — ${formatMmDd(end)}`,
    };
  };

  return [
    makePhase('early', '上旬', 'Early Phase', earlyDays),
    makePhase('mid', '中旬', 'Mid Phase', midDays),
    makePhase('late', '下旬', 'Late Phase', lateDays),
  ];
}

// ============================================================
// 30-Day 5-Method Key Date Scanner (K1..K6)
// ============================================================

interface ScoredDayCandidate {
  solarDate: string;
  dayIndex: number;
  phaseKey: MonthlyFortunePhaseKey;
  dayGanZhi: string;
  dayStem: string;
  dayBranch: string;
  tenGodTop: string;
  tenGodBottom: string;
  primaryTrigger: MonthlyKeyDateTriggerType;
  matchedTriggers: MonthlyKeyDateTriggerType[];
  recommendedTone: MonthlyFortuneKeyDateTone;
  score: number;
  evidence: string[];
}

function scanMonthlyKeyDateCandidates(params: {
  dayMaster: string;
  monthDays: string[];
  phaseWindows: [MonthlyPhaseWindowFact, MonthlyPhaseWindowFact, MonthlyPhaseWindowFact];
  solarTermMid: MonthlySolarTermAnchor;
  natalPillars: MonthlyFortuneNatalPillarFact[];
  dayunFact: MonthlyFortuneTimingPillarFact | null;
  liunianFact: MonthlyFortuneTimingPillarFact;
  liuyueFact: MonthlyFortuneTimingPillarFact;
  nextLiuyueFact: MonthlyFortuneAdjacentMonthFact | null;
  natalInteractions: DailyFortuneMingliInteraction[];
  timingInteractions: DailyFortuneMingliInteraction[];
  locale: SupportedLocale;
}): [
  MonthlyKeyDateCandidate,
  MonthlyKeyDateCandidate,
  MonthlyKeyDateCandidate,
  MonthlyKeyDateCandidate,
  MonthlyKeyDateCandidate,
  MonthlyKeyDateCandidate,
] {
  const {
    dayMaster,
    monthDays,
    phaseWindows,
    solarTermMid,
    natalPillars,
    dayunFact,
    liunianFact,
    liuyueFact,
    nextLiuyueFact,
    natalInteractions,
    timingInteractions,
    locale,
  } = params;

  const dayPillar = natalPillars.find((p) => p.position === 'day')!;
  const monthPillar = natalPillars.find((p) => p.position === 'month')!;
  const hourPillar = natalPillars.find((p) => p.position === 'hour') || null;
  const natalBranches = natalPillars.map((p) => p.branch);
  const activeBranchesBase = [
    ...natalBranches,
    ...(dayunFact?.branch ? [dayunFact.branch] : []),
    ...(liunianFact.branch ? [liunianFact.branch] : []),
    ...(liuyueFact.branch ? [liuyueFact.branch] : []),
  ];

  const luBranch = LU_BRANCH_BY_STEM[dayMaster] || '';
  const yangRenBranch = YANG_REN_BRANCH_BY_YANG_STEM[dayMaster] || null;
  const liuyueMainQiStem = liuyueFact.hidden_stems[0]?.stem || '';
  const liuyueStem = liuyueFact.stem || '';
  const liuyueBranch = liuyueFact.branch || '';
  const monthMainQiStem = monthPillar.hidden_stems[0]?.stem || '';

  // Collect void branches (空亡) + arched missing branches (拱虚之支)
  const voidBranches = new Set<string>();
  for (const ch of `${dayPillar.void_info}${liuyueFact.void_info}`) {
    if (ZHI_WUXING[ch]) voidBranches.add(ch);
  }
  const archedBranches = new Set<string>();
  for (const inter of [...natalInteractions, ...timingInteractions]) {
    if (inter.missing_branch && (inter.relation.includes('arch') || inter.relation.includes('half'))) {
      archedBranches.add(inter.missing_branch);
    }
  }

  // Detect active clashes and combinations in Natal + Liuyue for 冲处逢合 / 合处逢冲
  const clashingBranchesInMonth = new Set<string>();
  const combinedBranchesInMonth = new Set<string>();
  for (const inter of [...natalInteractions, ...timingInteractions]) {
    if (inter.relation === 'branch_clash') {
      inter.participants.forEach((pt) => {
        if (pt.branch) clashingBranchesInMonth.add(pt.branch);
      });
    }
    if (
      inter.relation === 'branch_six_combination'
      || inter.relation === 'branch_three_harmony'
      || inter.relation === 'branch_half_harmony'
    ) {
      inter.participants.forEach((pt) => {
        if (pt.branch) combinedBranchesInMonth.add(pt.branch);
      });
    }
  }

  const scoredDays: ScoredDayCandidate[] = monthDays.map((solarDate, dayIndex) => {
    const daily = buildDailyLuckData(dayMaster, solarDate);
    const dStem = daily.stem;
    const dBranch = daily.branch;
    const dGanZhi = daily.ganZhi;
    const phaseKey: MonthlyFortunePhaseKey =
      solarDate <= phaseWindows[0].end_date
        ? 'early'
        : solarDate <= phaseWindows[1].end_date
          ? 'mid'
          : 'late';

    const triggerScores = new Map<
      MonthlyKeyDateTriggerType,
      { score: number; tone: MonthlyFortuneKeyDateTone; reasons: string[] }
    >();

    const recordTrigger = (
      type: MonthlyKeyDateTriggerType,
      pts: number,
      tone: MonthlyFortuneKeyDateTone,
      reason: string,
    ) => {
      const existing = triggerScores.get(type);
      if (!existing) {
        triggerScores.set(type, { score: pts, tone, reasons: [reason] });
      } else {
        existing.score = Math.max(existing.score, pts) + 4;
        if (tone === 'caution') existing.tone = 'caution';
        existing.reasons.push(reason);
      }
    };

    // ① 冲合开关应期 (clash_harmony_switch)
    for (const cb of clashingBranchesInMonth) {
      if (isSixCombo(dBranch, cb)) {
        recordTrigger(
          'clash_harmony_switch',
          36,
          'opportunity',
          `流日${dBranch}六合${cb}化解月内相冲对峙（冲处逢合应期）`,
        );
      }
    }
    for (const combB of combinedBranchesInMonth) {
      if (isClash(dBranch, combB)) {
        const hitsDay = combB === dayPillar.branch || (hourPillar && combB === hourPillar.branch);
        recordTrigger(
          'clash_harmony_switch',
          33,
          hitsDay ? 'caution' : 'opportunity',
          `流日${dBranch}冲动已合之${combB}（合处逢冲开关日）`,
        );
      }
    }
    for (const triad of BRANCH_THREE_HARMONIES) {
      if (
        triad.branches.includes(dBranch)
        && triad.branches
          .filter((b) => b !== dBranch)
          .every((b) => activeBranchesBase.includes(b))
      ) {
        recordTrigger(
          'clash_harmony_switch',
          38,
          'opportunity',
          `流日${dBranch}补齐${triad.label}，多方协同力量汇拢`,
        );
      }
    }
    for (const meet of BRANCH_THREE_MEETINGS) {
      if (
        meet.branches.includes(dBranch)
        && meet.branches
          .filter((b) => b !== dBranch)
          .every((b) => activeBranchesBase.includes(b))
      ) {
        recordTrigger(
          'clash_harmony_switch',
          35,
          'opportunity',
          `流日${dBranch}聚齐${meet.label}，阶段气势推至高点`,
        );
      }
    }
    if (isSixCombo(dBranch, dayPillar.branch)) {
      recordTrigger(
        'clash_harmony_switch',
        29,
        'favorable',
        `流日${dBranch}与日支主位${dayPillar.branch}六合相契，宜洽谈推进合作`,
      );
    } else if (liuyueBranch && isSixCombo(dBranch, liuyueBranch)) {
      recordTrigger(
        'clash_harmony_switch',
        27,
        'opportunity',
        `流日${dBranch}六合流月令${liuyueBranch}，当月议题易得顺手衔接`,
      );
    }
    // Opening a Guest storage branch (excluding clashed Host day/hour)
    for (const guestB of [natalPillars[0].branch, monthPillar.branch, liuyueBranch]) {
      if (
        STORAGE_BRANCHES.has(guestB)
        && isClash(dBranch, guestB)
        && !isClash(dBranch, dayPillar.branch)
        && !(hourPillar && isClash(dBranch, hourPillar.branch))
      ) {
        recordTrigger(
          'clash_harmony_switch',
          30,
          'opportunity',
          `流日${dBranch}冲动宾位${guestB}库，积压事务或款项易见松动出口`,
        );
      }
    }

    // ② 月藏主气透干坐实 (month_main_qi_grounded)
    if (liuyueMainQiStem && dStem === liuyueMainQiStem) {
      const rooted = GAN_WUXING[dStem] === ZHI_WUXING[dBranch];
      recordTrigger(
        'month_main_qi_grounded',
        rooted ? 37 : 31,
        'favorable',
        `流月支主气${liuyueMainQiStem}(${daily.tenGodTop})透出流日天干${rooted ? '且自坐实根' : ''}，月度主线显化落定`,
      );
    }
    if (liuyueStem && LU_BRANCH_BY_STEM[liuyueStem] === dBranch) {
      recordTrigger(
        'month_main_qi_grounded',
        33,
        'favorable',
        `流月天干${liuyueStem}在流日地支${dBranch}得禄坐实，台面计划具备落地抓手`,
      );
    }
    if (monthMainQiStem && dStem === monthMainQiStem && dStem !== liuyueMainQiStem) {
      recordTrigger(
        'month_main_qi_grounded',
        25,
        'favorable',
        `原局月支主气${monthMainQiStem}透干应日，适合锚定自身核心专长发力`,
      );
    }

    // ③ 伏吟/岁运并临穿禄警示 (fuyin_or_pierce_lu_caution)
    if (dGanZhi === liuyueFact.gan_zhi) {
      recordTrigger(
        'fuyin_or_pierce_lu_caution',
        39,
        'caution',
        `流日${dGanZhi}与流月干支伏吟重叠，同题反复或情绪放大，忌仓促拍板`,
      );
    }
    if (dGanZhi === liunianFact.gan_zhi || (dayunFact?.gan_zhi && dGanZhi === dayunFact.gan_zhi)) {
      recordTrigger(
        'fuyin_or_pierce_lu_caution',
        36,
        'caution',
        `流日${dGanZhi}与岁运干支并临伏吟，外部压力集中显影，宜稳守底线`,
      );
    }
    if (dGanZhi === dayPillar.gan_zhi) {
      recordTrigger(
        'fuyin_or_pierce_lu_caution',
        33,
        'caution',
        `流日${dGanZhi}与日柱主位伏吟，内在纠结感易重，重大签约与争执宜缓`,
      );
    }
    if (luBranch && isPierce(dBranch, luBranch)) {
      recordTrigger(
        'fuyin_or_pierce_lu_caution',
        37,
        'caution',
        `流日${dBranch}穿害日主禄支${luBranch}，精力体能与细节衔接需防暗耗疏漏`,
      );
    }
    if (isClash(dBranch, dayPillar.branch) || isPierce(dBranch, dayPillar.branch)) {
      const rel = isClash(dBranch, dayPillar.branch) ? '冲' : '穿';
      recordTrigger(
        'fuyin_or_pierce_lu_caution',
        35,
        'caution',
        `流日${dBranch}${rel}动日支主位${dayPillar.branch}，亲密沟通与临场支出需留缓冲`,
      );
    }
    if (yangRenBranch && isClash(dBranch, yangRenBranch)) {
      recordTrigger(
        'fuyin_or_pierce_lu_caution',
        34,
        'caution',
        `流日${dBranch}冲动阳刃位${yangRenBranch}，防言语锋芒过盛或突发损耗`,
      );
    }

    // ④ 虚神填实/出空应期 (void_fill_or_exit)
    if (voidBranches.has(dBranch)) {
      recordTrigger(
        'void_fill_or_exit',
        31,
        'opportunity',
        `旬空之支${dBranch}逢流日本支填实，悬而未决之事易见明确回音`,
      );
    } else {
      for (const vb of voidBranches) {
        if (isClash(dBranch, vb)) {
          recordTrigger(
            'void_fill_or_exit',
            28,
            'opportunity',
            `流日${dBranch}冲起旬空之${vb}（冲空出空应期），停滞环节适合主动催办`,
          );
        }
      }
    }
    if (archedBranches.has(dBranch)) {
      recordTrigger(
        'void_fill_or_exit',
        32,
        'opportunity',
        `原局拱合虚神${dBranch}逢流日填实到位，潜在牵线资源得以显影`,
      );
    }

    // ⑤ 换月交节收口 (month_transition_settlement)
    if (dayIndex >= monthDays.length - 3) {
      const distFromEnd = monthDays.length - 1 - dayIndex; // 2, 1, 0
      let settlePts = distFromEnd === 1 ? 35 : 32;
      const connectsNext =
        nextLiuyueFact
        && (isSixCombo(dBranch, nextLiuyueFact.branch) || dStem === nextLiuyueFact.stem);
      if (connectsNext) settlePts += 5;
      if (isClash(dBranch, dayPillar.branch)) settlePts -= 6;
      recordTrigger(
        'month_transition_settlement',
        settlePts,
        'settle',
        `临近换月交节收口窗口${nextLiuyueFact ? `（将交${nextLiuyueFact.gan_zhi}月）` : ''}，宜复盘清账、收拢未完事项`,
      );
    } else if (solarDate === solarTermMid.date) {
      recordTrigger(
        'month_transition_settlement',
        24,
        'settle',
        `恰逢月内中气${solarTermMid.name}换气节点，适合校准上下半月重心`,
      );
    }

    // Pick best trigger for this day (or deterministic calm fallback so 6 candidates always exist)
    if (triggerScores.size === 0) {
      const generatesDay =
        ZHI_WUXING[dBranch] === GAN_WUXING[dayMaster]
        || GAN_WUXING[dStem] === GAN_WUXING[dayMaster];
      const fallbackScore = (generatesDay ? 16 : 12) + ((dayIndex * 7) % 5);
      return {
        solarDate,
        dayIndex,
        phaseKey,
        dayGanZhi: dGanZhi,
        dayStem: dStem,
        dayBranch: dBranch,
        tenGodTop: daily.tenGodTop,
        tenGodBottom: daily.tenGodBottom,
        primaryTrigger: dayIndex >= monthDays.length - 4 ? 'month_transition_settlement' : 'month_main_qi_grounded',
        matchedTriggers: [dayIndex >= monthDays.length - 4 ? 'month_transition_settlement' : 'month_main_qi_grounded'],
        recommendedTone: dayIndex >= monthDays.length - 4 ? 'settle' : 'favorable',
        score: fallbackScore,
        evidence: [`流日${dGanZhi}气机平稳，宜有序推进手头既定安排`],
      };
    }

    const entries = [...triggerScores.entries()].sort((a, b) => b[1].score - a[1].score);
    const [topType, topVal] = entries[0];
    const totalScore =
      topVal.score + Math.min(8, (entries.length - 1) * 3);

    return {
      solarDate,
      dayIndex,
      phaseKey,
      dayGanZhi: dGanZhi,
      dayStem: dStem,
      dayBranch: dBranch,
      tenGodTop: daily.tenGodTop,
      tenGodBottom: daily.tenGodBottom,
      primaryTrigger: topType,
      matchedTriggers: entries.map(([t]) => t),
      recommendedTone: topVal.tone,
      score: totalScore,
      evidence: entries.flatMap(([, v]) => v.reasons),
    };
  });

  // Select 6 diverse, well-spaced top candidates across triggers and phases
  const chosen: ScoredDayCandidate[] = [];
  const chosenDates = new Set<string>();

  const tryPick = (
    predicate: (c: ScoredDayCandidate) => boolean,
    minDaySpacing = 2,
  ): boolean => {
    const candidates = scoredDays
      .filter((c) => !chosenDates.has(c.solarDate) && predicate(c))
      .sort((a, b) => b.score - a.score || a.dayIndex - b.dayIndex);

    const spaced = candidates.find((c) =>
      chosen.every((existing) => Math.abs(existing.dayIndex - c.dayIndex) >= minDaySpacing),
    );
    const pick = spaced || candidates[0];
    if (!pick) return false;
    chosen.push(pick);
    chosenDates.add(pick.solarDate);
    return true;
  };

  // 1. Ensure 1 late-month settlement candidate (Trigger ⑤) in the closing window before 交节
  const lateSettlementPool = scoredDays
    .filter((c) => c.dayIndex >= monthDays.length - 3)
    .sort((a, b) => {
      const aCaution = a.recommendedTone === 'caution' ? 1 : 0;
      const bCaution = b.recommendedTone === 'caution' ? 1 : 0;
      if (aCaution !== bCaution) return aCaution - bCaution;
      return b.score - a.score || b.dayIndex - a.dayIndex;
    });
  if (lateSettlementPool[0]) {
    const settleDay: ScoredDayCandidate = {
      ...lateSettlementPool[0],
      primaryTrigger: 'month_transition_settlement',
      recommendedTone: 'settle',
    };
    chosen.push(settleDay);
    chosenDates.add(settleDay.solarDate);
  }
  // 2. Ensure 1 caution candidate (Trigger ③)
  tryPick((c) => c.recommendedTone === 'caution' || c.matchedTriggers.includes('fuyin_or_pierce_lu_caution'));
  // 3. Ensure 1 clash/harmony switch candidate (Trigger ①)
  tryPick((c) => c.primaryTrigger === 'clash_harmony_switch' || c.matchedTriggers.includes('clash_harmony_switch'));
  // 4. Ensure 1 month main qi grounded candidate (Trigger ②)
  tryPick((c) => c.primaryTrigger === 'month_main_qi_grounded' || c.matchedTriggers.includes('month_main_qi_grounded'));
  // 5. Ensure 1 void fill/exit candidate (Trigger ④)
  tryPick((c) => c.primaryTrigger === 'void_fill_or_exit' || c.matchedTriggers.includes('void_fill_or_exit'));

  // Ensure every phase (early, mid, late) has at least 1 representative if slots remain
  for (const requiredPhase of ['early', 'mid', 'late'] as const) {
    if (chosen.length >= 6) break;
    if (!chosen.some((c) => c.phaseKey === requiredPhase)) {
      tryPick((c) => c.phaseKey === requiredPhase, 2);
    }
  }

  // Fill remaining slots up to 6 by highest score (preferring >= 2-day spacing first, then any)
  while (chosen.length < 6) {
    if (!tryPick(() => true, 2)) {
      if (!tryPick(() => true, 0)) break;
    }
  }

  // Sort chronologically so K1..K6 progress naturally across the month
  chosen.sort((a, b) => a.solarDate.localeCompare(b.solarDate));

  const mapped = chosen.slice(0, 6).map((item, idx): MonthlyKeyDateCandidate => {
    const displayZh = formatChineseMonthDay(item.solarDate);
    const displayEn = formatEnglishMonthDay(item.solarDate);
    return {
      ref_id: MONTHLY_KEY_DATE_REF_IDS[idx],
      solar_date: item.solarDate,
      display_date: locale === 'en' ? displayEn : displayZh,
      display_date_zh: displayZh,
      display_date_en: displayEn,
      day_gan_zhi: item.dayGanZhi,
      day_stem: item.dayStem,
      day_branch: item.dayBranch,
      ten_god_top: item.tenGodTop,
      ten_god_bottom: item.tenGodBottom,
      phase_key: item.phaseKey,
      trigger_type: item.primaryTrigger,
      matched_triggers: item.matchedTriggers,
      recommended_tone: item.recommendedTone,
      score: item.score,
      evidence: item.evidence.map(scrubTwelveStageWords),
    };
  });

  return mapped as [
    MonthlyKeyDateCandidate,
    MonthlyKeyDateCandidate,
    MonthlyKeyDateCandidate,
    MonthlyKeyDateCandidate,
    MonthlyKeyDateCandidate,
    MonthlyKeyDateCandidate,
  ];
}

// ============================================================
// Zi-Ping Facts & Mingli Interaction Sanitizers (Zero 十二长生)
// ============================================================

function sanitizeZipingFactsForMonthly(
  raw: ZipingStructureFactsResult,
): MonthlySanitizedZipingFacts {
  const mc = raw.month_command;
  const dm = raw.day_master_facts;
  const yb = raw.yongshen_basis_facts;

  const normalizeState = (state: string): string =>
    state === '死' ? '失令受克' : scrubTwelveStageWords(state);

  const allPatterns = [
    ...raw.pattern_candidates.regular,
    ...raw.pattern_candidates.mixed_qi,
    ...raw.pattern_candidates.auxiliary,
  ];

  const supportingTenGods = [
    ...dm.supporting_facts.resource_stems.map((x) => `${x.position}:${x.stem}${x.ten_god}`),
    ...dm.supporting_facts.peer_stems.map((x) => `${x.position}:${x.stem}${x.ten_god}`),
    ...dm.supporting_facts.resource_hidden_stems.map((x) => `${x.position}${x.branch}:${x.stem}${x.ten_god}`),
    ...dm.supporting_facts.peer_hidden_stems.map((x) => `${x.position}${x.branch}:${x.stem}${x.ten_god}`),
  ];

  const pressureTenGods = [
    ...dm.pressure_facts.wealth.map((x) => `${x.position}:${x.stem}${x.ten_god}`),
    ...dm.pressure_facts.officer_killing.map((x) => `${x.position}:${x.stem}${x.ten_god}`),
    ...dm.pressure_facts.output.map((x) => `${x.position}:${x.stem}${x.ten_god}`),
  ];

  return {
    method_version: 'ziping_structure_v2_monthly_sanitized',
    hour_precision: raw.hour_precision,
    observed_pillars: [...raw.observed_pillars],
    month_command: {
      month_branch: mc.month_branch,
      is_mixed_qi_month: mc.is_mixed_qi_month,
      main_qi_stem: mc.command_stem,
      main_qi_ten_god: mc.command_ten_god,
      hidden_stems: mc.hidden_stems.map((h) => ({
        stem: h.stem,
        ten_god: h.ten_god,
        element: h.element,
      })),
      penetrations: mc.penetrations.map((p) => ({
        stem: p.stem,
        ten_god: p.ten_god,
        element: p.element,
        positions: [...p.positions],
      })),
      climate_facts: {
        cold_sources: mc.climate_facts.cold_sources.map(scrubTwelveStageWords),
        heat_sources: mc.climate_facts.heat_sources.map(scrubTwelveStageWords),
        dryness_sources: mc.climate_facts.dryness_sources.map(scrubTwelveStageWords),
        dampness_sources: mc.climate_facts.dampness_sources.map(scrubTwelveStageWords),
      },
      tiaohou_needs: mc.tiaohou_needs.map((n) => ({
        need: scrubTwelveStageWords(n.need),
        suggested_elements_by_rule: [...n.suggested_elements_by_rule],
        basis: n.basis.map(scrubTwelveStageWords),
      })),
      pattern_entry_hint: mc.pattern_entry_hint,
    },
    day_master_facts: {
      day_master: dm.day_master,
      element: dm.element,
      season_state: {
        month_branch: dm.season_state.month_branch,
        state: normalizeState(dm.season_state.state),
        basis: scrubTwelveStageWords(dm.season_state.basis),
      },
      roots_summary: dm.roots.map(
        (r) => `${r.branch_position}${r.branch}藏${r.stem}${r.ten_god}`,
      ),
      supporting_ten_gods: supportingTenGods,
      pressure_ten_gods: pressureTenGods,
    },
    pattern_candidates: allPatterns.map((p) => ({
      id: p.id,
      name: scrubTwelveStageWords(p.name),
      family: p.family,
      confidence: p.confidence,
      ten_god: p.ten_god,
      evidence: p.evidence.map(scrubTwelveStageWords),
      supporting_materials: p.supporting_materials.map(scrubTwelveStageWords),
      conflict_materials: p.conflict_materials.map(scrubTwelveStageWords),
    })),
    yongshen_basis_facts: {
      tiaohou_suggested_elements: [
        ...new Set(yb.tiaohou.rule_suggested_elements.map((x) => x.element)),
      ],
      pattern_suggested_ten_gods: [
        ...new Set(yb.pattern.rule_suggested_ten_gods.map((x) => x.ten_god)),
      ],
      pattern_conflict_ten_gods: [
        ...new Set(yb.pattern.pattern_conflicts.map((x) => x.ten_god)),
      ],
      mediating_elements: [
        ...new Set(yb.tongguan.mediating_elements_by_rule.map((x) => x.element)),
      ],
      remedy_ten_gods: [
        ...new Set(yb.bingyao.remedy_materials_by_rule.flatMap((x) => x.suggested_ten_gods || [])),
      ],
      remedy_elements: [
        ...new Set(yb.bingyao.remedy_materials_by_rule.flatMap((x) => x.suggested_elements || [])),
      ],
    },
    storage_events: raw.gan_zhi_effects.storage_events.map((ev) => ({
      branch: ev.branch,
      position: ev.position,
      storage_element: ev.storage_element,
      event: ev.event,
      evidence: ev.evidence.map(scrubTwelveStageWords),
    })),
  };
}

/**
 * Scrubs any classical 十二长生 stage labels from structural evidence strings
 * so zero 十二长生 vocabulary ever enters prompts or downstream checks.
 */
function scrubTwelveStageWords(text: string): string {
  if (!text) return '';
  return text
    .replace(/临官位/g, '建禄本位')
    .replace(/临官/g, '禄位')
    .replace(/帝旺\s*\/\s*羊刃位/g, '阳刃旺位')
    .replace(/帝旺/g, '旺位')
    .replace(/长生/g, '生发位')
    .replace(/沐浴/g, '败地')
    .replace(/冠带/g, '进气位')
    .replace(/处于死地/g, '处于失令受制位')
    .replace(/死地/g, '受制位')
    .replace(/墓库/g, '四库')
    .replace(/入墓/g, '入库')
    .replace(/绝地/g, '转向位')
    .replace(/死|墓|绝|胎|养/g, (ch) => {
      const map: Record<string, string> = {
        死: '滞',
        墓: '库',
        绝: '转',
        胎: '萌',
        养: '蓄',
      };
      return map[ch] || '';
    });
}

function mapInteractionToContract(
  item: MingliInteraction,
): DailyFortuneMingliInteraction {
  const mapParticipant = (
    p: MingliInteraction['participants'][number],
  ): DailyFortuneInteractionParticipant => ({
    type: p.type,
    pillar: p.pillar || null,
    label: p.label,
    stem: p.stem || '',
    branch: p.branch || '',
    gan_zhi: p.ganZhi || '',
    ten_gods: [...(p.tenGods || [])],
  });

  return {
    id: item.id,
    scope: item.scope,
    relation: item.relation,
    relation_name: scrubTwelveStageWords(item.relationName),
    fact_label: scrubTwelveStageWords(item.factLabel),
    short_label: scrubTwelveStageWords(item.shortLabel),
    display_group: item.displayGroup,
    aliases: item.aliases.map(scrubTwelveStageWords),
    participants: item.participants.map(mapParticipant),
    source: item.source ? mapParticipant(item.source) : null,
    targets: item.targets.map(mapParticipant),
    transform_element: item.transformElement || null,
    center_branch: item.centerBranch || null,
    activated_palaces: [...item.activatedPalaces],
    target_part: item.relation.startsWith('stem_') ? 'stem' : 'branch',
    intensity: item.intensity,
    time_horizon: item.timeHorizon,
    adjacent: item.adjacent,
    full_match: item.fullMatch,
    missing_branch: item.missingBranch || null,
    seen_stem: item.seenStem || null,
    compared_against: item.comparedAgainst,
    rule_version: item.ruleVersion,
  };
}

// ============================================================
// Pure Date, Formatting & Relation Utilities
// ============================================================

function formatInstantInShanghai(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: SHANGHAI_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function isYmd(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function enumerateCalendarDaysExclusive(startYmd: string, endExclusiveYmd: string): string[] {
  const [sy, sm, sd] = startYmd.split('-').map(Number);
  const [ey, em, ed] = endExclusiveYmd.split('-').map(Number);
  const startUtc = Date.UTC(sy, sm - 1, sd);
  const endUtc = Date.UTC(ey, em - 1, ed);
  const days: string[] = [];
  const dayMs = 24 * 60 * 60 * 1000;
  for (let ts = startUtc; ts < endUtc && days.length < 40; ts += dayMs) {
    const dt = new Date(ts);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    days.push(`${y}-${m}-${d}`);
  }
  return days;
}

function addDaysYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const ry = dt.getUTCFullYear();
  const rm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const rd = String(dt.getUTCDate()).padStart(2, '0');
  return `${ry}-${rm}-${rd}`;
}

function formatMmDd(ymd: string): string {
  return `${ymd.slice(5, 7)}.${ymd.slice(8, 10)}`;
}

function formatChineseMonthDay(ymd: string): string {
  const m = Number(ymd.slice(5, 7));
  const d = Number(ymd.slice(8, 10));
  return `${m}月${d}日`;
}

function formatEnglishMonthDay(ymd: string): string {
  const m = Number(ymd.slice(5, 7));
  const d = Number(ymd.slice(8, 10));
  const abbr = ENGLISH_MONTH_ABBR[m - 1] || 'Jan';
  return `${abbr} ${d}`;
}

function translateSolarTermEn(zhName: string): string {
  return ENGLISH_SOLAR_TERMS[zhName] || 'Solar Term';
}

function romanizeGanZhi(gz: string): string {
  const chars = Array.from(gz);
  if (chars.length === 2 && GAN_ZHI_ROMANIZATION[chars[0]] && GAN_ZHI_ROMANIZATION[chars[1]]) {
    return `${GAN_ZHI_ROMANIZATION[chars[0]]}-${GAN_ZHI_ROMANIZATION[chars[1]]}`;
  }
  return 'Gan-Zhi';
}

function isClash(b1: string, b2: string): boolean {
  return BRANCH_CLASHES.some(
    ([l, r]) => (l === b1 && r === b2) || (l === b2 && r === b1),
  );
}

function isPierce(b1: string, b2: string): boolean {
  return BRANCH_HARMS.some(
    ([l, r]) => (l === b1 && r === b2) || (l === b2 && r === b1),
  );
}

function isSixCombo(b1: string, b2: string): boolean {
  return BRANCH_SIX_COMBINATIONS.some(
    ({ branches: [l, r] }) => (l === b1 && r === b2) || (l === b2 && r === b1),
  );
}

function computeTenGodSimple(dayGan: string, targetGan: string): string {
  if (!dayGan || !targetGan) return '';
  const generates: Record<string, string> = { 木: '火', 火: '土', 土: '金', 金: '水', 水: '木' };
  const yangStems = new Set(['甲', '丙', '戊', '庚', '壬']);
  const dEl = GAN_WUXING[dayGan];
  const tEl = GAN_WUXING[targetGan];
  if (!dEl || !tEl) return '';
  const samePol = yangStems.has(dayGan) === yangStems.has(targetGan);
  if (dEl === tEl) return samePol ? '比肩' : '劫财';
  if (generates[dEl] === tEl) return samePol ? '食神' : '伤官';
  if (WUXING_CONTROLS[dEl] === tEl) return samePol ? '偏财' : '正财';
  if (WUXING_CONTROLS[tEl] === dEl) return samePol ? '七杀' : '正官';
  if (generates[tEl] === dEl) return samePol ? '偏印' : '正印';
  return '';
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    return `{${Object.keys(rec)
      .filter((k) => rec[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
