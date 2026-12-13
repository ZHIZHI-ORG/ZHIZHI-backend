import type {
  DiTianSuiSynastryFacts,
  MangpaiSynastryFacts,
  ShenShaNaYinSynastryFacts,
  SingleChartZipingProfile,
  SynastryActiveMonthTimingFacts,
  SynastryAnnualRhythm,
  SynastryAnnualSyncItem,
  SynastryCautionDateDTO,
  SynastryContext,
  SynastryCoupleMonthTrigger,
  SynastryElementZh,
  SynastryHeatingWindowDTO,
  SynastryHourPrecision,
  SynastryMonthPersonStateCode,
  SynastryMonthPersonStateFact,
  SynastryObservedPillar,
  SynastryTenYearSyncFacts,
  SynastryTimingFacts,
  TiaoHouSynastryFacts,
  ZipingSynastryFacts,
} from '../../models/Synastry';
import {
  AnnualLuckData,
  buildDailyLuckData,
  MajorCycleData,
  MonthlyLuckData,
  selectAnnualLuckByDate,
  selectMajorCycleByDate,
  ZHI_HIDDEN_STEMS,
} from '../baziCalculator';
import {
  BRANCH_CLASHES,
  BRANCH_HARMS,
  BRANCH_PUNISHMENTS,
  BRANCH_SIX_COMBINATIONS,
  BRANCH_THREE_HARMONIES,
  BRANCH_THREE_MEETINGS,
  STEM_COMBINATIONS,
} from '../ganZhiRelationRules';
import {
  resolveShanghaiDateString,
  SHANGHAI_TIMEZONE,
} from '../../services/monthlyFortuneFactProjector';
import {
  HONGLUAN_BY_YEAR_BRANCH,
  PEACH_BLOSSOM_BY_BRANCH,
  TIANXI_BY_YEAR_BRANCH,
} from './shenshaNayin';
import {
  branchElementZh,
  clamp,
  computeTenGod,
  ELEMENT_ZH_TO_EN,
  englishSafeDisplayName,
  romanizeChar,
  romanizeGanZhi,
  round2,
  stemElementZh,
} from './shared';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Solar } = require('lunar-javascript') as { Solar: any };

const ENGLISH_MONTH_ABBR = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

const JIE_TERMS = new Set([
  '立春', '惊蛰', '清明', '立夏', '芒种', '小暑',
  '立秋', '白露', '寒露', '立冬', '大雪', '小寒',
]);

const ENGLISH_SOLAR_TERMS: Readonly<Record<string, string>> = {
  立春: 'Start of Spring',
  惊蛰: 'Awakening of Insects',
  清明: 'Clear and Bright',
  立夏: 'Start of Summer',
  芒种: 'Grain in Ear',
  小暑: 'Minor Heat',
  立秋: 'Start of Autumn',
  白露: 'White Dew',
  寒露: 'Cold Dew',
  立冬: 'Start of Winter',
  大雪: 'Major Snow',
  小寒: 'Minor Cold',
};

const TIANYI_BY_STEM: Readonly<Record<string, readonly string[]>> = {
  甲: ['丑', '未'], 戊: ['丑', '未'], 庚: ['丑', '未'],
  乙: ['子', '申'], 己: ['子', '申'],
  丙: ['亥', '酉'], 丁: ['亥', '酉'],
  壬: ['卯', '巳'], 癸: ['卯', '巳'],
  辛: ['午', '寅'],
};

const COLD_BRANCHES = new Set(['亥', '子', '丑']);
const HOT_BRANCHES = new Set(['巳', '午', '未']);

function isYmd(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function parseYmdParts(ymd: string): { year: number; month: number; day: number } {
  const [y, m, d] = ymd.split('-').map(Number);
  return { year: y, month: m, day: d };
}

function addDaysYmd(ymd: string, deltaDays: number): string {
  const { year, month, day } = parseYmdParts(ymd);
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function enumerateDaysInclusive(startYmd: string, inclusiveEndYmd: string): string[] {
  const days: string[] = [];
  let cursor = startYmd;
  for (let i = 0; i < 40; i++) {
    days.push(cursor);
    if (cursor >= inclusiveEndYmd) break;
    cursor = addDaysYmd(cursor, 1);
  }
  return days;
}

function formatMmDd(ymd: string): string {
  return `${ymd.slice(5, 7)}.${ymd.slice(8, 10)}`;
}

function formatEnMonDay(ymd: string): string {
  const { month, day } = parseYmdParts(ymd);
  return `${ENGLISH_MONTH_ABBR[month - 1] || 'Jan'} ${day}`;
}

function pairMatches(list: ReadonlyArray<readonly [string, string]>, a: string, b: string): boolean {
  return list.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

function sixCombines(a: string, b: string): boolean {
  return BRANCH_SIX_COMBINATIONS.some(
    (r) => (r.branches[0] === a && r.branches[1] === b) || (r.branches[0] === b && r.branches[1] === a),
  );
}

function stemCombines(a: string, b: string): boolean {
  return STEM_COMBINATIONS.some(
    (r) => (r.stems[0] === a && r.stems[1] === b) || (r.stems[0] === b && r.stems[1] === a),
  );
}

interface ResolvedSolarMonthWindow {
  liuyueKey: string;
  baziYear: number;
  yearGanZhi: string;
  monthGanZhi: string;
  startDate: string;
  endDateExclusive: string;
  inclusiveEndDate: string;
  startTermName: string;
  endTermName: string;
}

function scanSolarTermAtDate(ymd: string): string {
  const { year, month, day } = parseYmdParts(ymd);
  const lunar = Solar.fromYmd(year, month, day).getLunar();
  return String(lunar.getJieQi?.() || '');
}

function getEightCharAtDate(ymd: string): { yearGanZhi: string; monthGanZhi: string; baziYear: number } {
  const { year, month, day } = parseYmdParts(ymd);
  // Use 12:00 to avoid late-hour edge flips;立春 switches year GanZhi accurately
  const lunar = Solar.fromYmdHms(year, month, day, 12, 0, 0).getLunar();
  const ec = lunar.getEightChar();
  const yearGanZhi = String(ec.getYear());
  const monthGanZhi = String(ec.getMonth());
  // Determine BaZi year: before 立春 (Jan / early Feb), baziYear is year - 1
  const jan1Ec = Solar.fromYmdHms(year, 1, 15, 12, 0, 0).getLunar().getEightChar();
  const baziYear = yearGanZhi === String(jan1Ec.getYear()) && month <= 2 ? year - 1 : year;
  return { yearGanZhi, monthGanZhi, baziYear };
}

function resolveSolarMonthFromChartCycles(
  cycles: MajorCycleData[],
  referenceDate: string,
  explicitLiuyueKey?: string,
): ResolvedSolarMonthWindow | null {
  const entries: Array<{
    annual: AnnualLuckData;
    monthly: MonthlyLuckData;
    canonicalKey: string;
    startYearKey: string;
  }> = [];
  const seen = new Set<string>();

  for (const cycle of cycles) {
    for (const annual of cycle.annualLuck || []) {
      for (const monthly of annual.monthlyLuck || []) {
        if (!isYmd(monthly.startDate) || !isYmd(monthly.endDate) || !monthly.ganZhi) continue;
        if (seen.has(monthly.startDate)) continue;
        seen.add(monthly.startDate);
        entries.push({
          annual,
          monthly,
          canonicalKey: `${annual.year}-${monthly.ganZhi}`,
          startYearKey: `${monthly.startDate.slice(0, 4)}-${monthly.ganZhi}`,
        });
      }
    }
  }

  entries.sort((a, b) => (a.monthly.startDate || '').localeCompare(b.monthly.startDate || ''));

  let picked = null as (typeof entries)[number] | null;
  if (explicitLiuyueKey && explicitLiuyueKey.trim()) {
    const k = explicitLiuyueKey.trim();
    picked =
      entries.find((e) => e.canonicalKey === k) ||
      entries.find((e) => e.startYearKey === k) ||
      null;
  } else {
    picked =
      entries.find(
        (e) =>
          referenceDate >= e.monthly.startDate! && referenceDate < e.monthly.endDate!,
      ) || null;
  }

  if (!picked) return null;

  const startDate = picked.monthly.startDate!;
  const endDateExclusive = picked.monthly.endDate!;
  const inclusiveEndDate = addDaysYmd(endDateExclusive, -1);

  // Scan actual daily JieQi for accurate start/end term names
  let startTermName = picked.monthly.solarTerm || '';
  for (let offset = -1; offset <= 2; offset++) {
    const t = scanSolarTermAtDate(addDaysYmd(startDate, offset));
    if (JIE_TERMS.has(t)) {
      startTermName = t;
      break;
    }
  }
  let endTermName = '';
  for (let offset = -1; offset <= 2; offset++) {
    const t = scanSolarTermAtDate(addDaysYmd(endDateExclusive, offset));
    if (JIE_TERMS.has(t)) {
      endTermName = t;
      break;
    }
  }

  return {
    liuyueKey: picked.canonicalKey,
    baziYear: picked.annual.year,
    yearGanZhi: picked.annual.ganZhi,
    monthGanZhi: picked.monthly.ganZhi,
    startDate,
    endDateExclusive,
    inclusiveEndDate,
    startTermName: startTermName || '交节',
    endTermName: endTermName || '下节',
  };
}

/**
 * Pure calendar fallback using daily lunar-javascript JieQi scan (never calls getJieQiTable()).
 */
function resolveSolarMonthByCalendarScan(
  referenceDate: string,
  explicitLiuyueKey?: string,
): ResolvedSolarMonthWindow {
  let anchorDate = referenceDate;

  if (explicitLiuyueKey && /^\d{4}-[\u4e00-\u9fff]{2}$/.test(explicitLiuyueKey.trim())) {
    const [yearStr, targetGz] = explicitLiuyueKey.trim().split('-');
    const y = Number(yearStr);
    // Scan mid-month probe dates across Feb(y)..Jan(y+1)
    for (let mOffset = 0; mOffset < 13; mOffset++) {
      const probeYear = mOffset < 11 ? y : y + 1;
      const probeMonth = ((1 + mOffset) % 12) + 1;
      const probe = `${probeYear}-${String(probeMonth).padStart(2, '0')}-15`;
      const ec = getEightCharAtDate(probe);
      if (ec.monthGanZhi === targetGz && (ec.baziYear === y || probeYear === y)) {
        anchorDate = probe;
        break;
      }
    }
  }

  const { yearGanZhi, monthGanZhi, baziYear } = getEightCharAtDate(anchorDate);

  // Walk backwards up to 35 days to find start of current solar-term month
  let startDate = anchorDate;
  let startTermName = '';
  for (let back = 0; back <= 35; back++) {
    const candidate = addDaysYmd(anchorDate, -back);
    const prev = addDaysYmd(candidate, -1);
    const curGz = getEightCharAtDate(candidate).monthGanZhi;
    const prevGz = getEightCharAtDate(prev).monthGanZhi;
    const jq = scanSolarTermAtDate(candidate);
    if (curGz === monthGanZhi && (prevGz !== monthGanZhi || JIE_TERMS.has(jq))) {
      startDate = candidate;
      if (JIE_TERMS.has(jq)) startTermName = jq;
      if (prevGz !== monthGanZhi) break;
    }
  }
  if (!startTermName) {
    for (let o = -1; o <= 2; o++) {
      const t = scanSolarTermAtDate(addDaysYmd(startDate, o));
      if (JIE_TERMS.has(t)) {
        startTermName = t;
        break;
      }
    }
  }

  // Walk forwards up to 35 days from startDate to find next solar-term month start
  let endDateExclusive = addDaysYmd(startDate, 30);
  let endTermName = '';
  for (let fwd = 25; fwd <= 35; fwd++) {
    const candidate = addDaysYmd(startDate, fwd);
    const curGz = getEightCharAtDate(candidate).monthGanZhi;
    if (curGz !== monthGanZhi) {
      endDateExclusive = candidate;
      const jq = scanSolarTermAtDate(candidate);
      if (JIE_TERMS.has(jq)) endTermName = jq;
      break;
    }
  }
  if (!endTermName) {
    for (let o = -1; o <= 2; o++) {
      const t = scanSolarTermAtDate(addDaysYmd(endDateExclusive, o));
      if (JIE_TERMS.has(t)) {
        endTermName = t;
        break;
      }
    }
  }

  return {
    liuyueKey: `${baziYear}-${monthGanZhi}`,
    baziYear,
    yearGanZhi,
    monthGanZhi,
    startDate,
    endDateExclusive,
    inclusiveEndDate: addDaysYmd(endDateExclusive, -1),
    startTermName: startTermName || '交节',
    endTermName: endTermName || '下节',
  };
}

function scoreSingleYearLuck(
  profile: SingleChartZipingProfile,
  pillars: SynastryObservedPillar[],
  tiaohouNeedStems: string[],
  dayunStem: string | null,
  dayunBranch: string | null,
  liunianStem: string,
  liunianBranch: string,
): number {
  const dayBranch = pillars.find((p) => p.position === 'day')!.branch;
  let score = 0;

  const evalLayer = (stem: string | null, branch: string | null, weight: number) => {
    if (!stem || !branch) return;
    const sEl = stemElementZh(stem);
    const bEl = branchElementZh(branch);
    const mainHidden = ZHI_HIDDEN_STEMS[branch]?.[0] || '';

    if (profile.favorable_elements.includes(sEl)) score += 0.35 * weight;
    if (profile.favorable_elements.includes(bEl)) score += 0.45 * weight;
    if (profile.unfavorable_elements.includes(sEl)) score -= 0.25 * weight;
    if (profile.unfavorable_elements.includes(bEl)) score -= 0.35 * weight;

    if (tiaohouNeedStems.includes(stem) || tiaohouNeedStems.includes(mainHidden)) {
      score += 0.28 * weight;
    }
    if (pairMatches(BRANCH_CLASHES, branch, dayBranch)) {
      score -= 0.42 * weight;
    } else if (pairMatches(BRANCH_HARMS, branch, dayBranch)) {
      score -= 0.25 * weight;
    } else if (sixCombines(branch, dayBranch)) {
      score += 0.22 * weight;
    }
  };

  if (dayunStem && dayunBranch) {
    evalLayer(dayunStem, dayunBranch, 0.58);
    evalLayer(liunianStem, liunianBranch, 0.42);
  } else {
    // 童限 (childhood limit): DaYun omitted, evaluate LiuNian alone
    evalLayer(liunianStem, liunianBranch, 1.0);
  }

  return round2(clamp(score, -1, 1));
}

function evaluateTenYearSync(
  selfRawChart: any,
  partnerRawChart: any,
  selfPillars: SynastryObservedPillar[],
  partnerPillars: SynastryObservedPillar[],
  selfHourPrecision: SynastryHourPrecision,
  partnerHourPrecision: SynastryHourPrecision,
  ziping: ZipingSynastryFacts,
  tiaohou: TiaoHouSynastryFacts,
  referenceDate: string,
): SynastryTenYearSyncFacts {
  const startYear = Number(referenceDate.slice(0, 4));
  const endYear = startYear + 9;
  const selfCycles: MajorCycleData[] = Array.isArray(selfRawChart?.majorCycles)
    ? selfRawChart.majorCycles
    : [];
  const partnerCycles: MajorCycleData[] = Array.isArray(partnerRawChart?.majorCycles)
    ? partnerRawChart.majorCycles
    : [];

  const selfTiaoHou = [...tiaohou.self_need.primary_stems, ...tiaohou.self_need.secondary_stems];
  const partnerTiaoHou = [
    ...tiaohou.partner_need.primary_stems,
    ...tiaohou.partner_need.secondary_stems,
  ];

  const years: SynastryAnnualSyncItem[] = [];
  let mutualUpswing = 0;
  let complementaryRelay = 0;
  let coConsolidation = 0;

  for (let y = startYear; y <= endYear; y++) {
    const midYearDate = `${y}-06-15`;
    const selfCycle = selectMajorCycleByDate(selfCycles, midYearDate);
    const partnerCycle = selectMajorCycleByDate(partnerCycles, midYearDate);

    const selfInChildhood = !selfCycle || selfCycle.ganZhi === '童限' || !selfCycle.stem || !selfCycle.branch;
    const partnerInChildhood =
      !partnerCycle || partnerCycle.ganZhi === '童限' || !partnerCycle.stem || !partnerCycle.branch;

    const annualFromChart =
      selectAnnualLuckByDate(selfCycles, midYearDate) ||
      selectAnnualLuckByDate(partnerCycles, midYearDate);
    const yearGanZhi =
      annualFromChart?.ganZhi || getEightCharAtDate(midYearDate).yearGanZhi;
    const liunianStem = yearGanZhi[0] || '甲';
    const liunianBranch = yearGanZhi[1] || '子';

    const selfScore = scoreSingleYearLuck(
      ziping.self_profile,
      selfPillars,
      selfTiaoHou,
      selfInChildhood ? null : selfCycle!.stem,
      selfInChildhood ? null : selfCycle!.branch,
      liunianStem,
      liunianBranch,
    );
    const partnerScore = scoreSingleYearLuck(
      ziping.partner_profile,
      partnerPillars,
      partnerTiaoHou,
      partnerInChildhood ? null : partnerCycle!.stem,
      partnerInChildhood ? null : partnerCycle!.branch,
      liunianStem,
      liunianBranch,
    );

    let rhythm: SynastryAnnualRhythm;
    if (selfScore >= 0.25 && partnerScore >= 0.25) {
      rhythm = 'mutual_upswing';
      mutualUpswing += 1;
    } else if (
      (selfScore >= 0.25 && partnerScore <= -0.15) ||
      (partnerScore >= 0.25 && selfScore <= -0.15)
    ) {
      rhythm = 'complementary_relay';
      complementaryRelay += 1;
    } else if (selfScore <= -0.15 && partnerScore <= -0.15) {
      rhythm = 'co_consolidation';
      coConsolidation += 1;
    } else {
      rhythm = 'steady_sync';
    }

    years.push({
      year: y,
      year_gan_zhi: yearGanZhi,
      self_dayun_gan_zhi: selfInChildhood ? null : selfCycle!.ganZhi,
      partner_dayun_gan_zhi: partnerInChildhood ? null : partnerCycle!.ganZhi,
      self_score: selfScore,
      partner_score: partnerScore,
      rhythm,
    });
  }

  // Contract §1.8.1: sync_summary_score ∈ [-6, +8], rewarding mutual upswing & complementary relay
  const rawSync =
    mutualUpswing * 1.15 +
    complementaryRelay * 1.35 -
    coConsolidation * 1.1;
  const syncSummaryScore = round2(clamp(rawSync, -6, 8));

  let summaryZh: string;
  let summaryEn: string;
  if (complementaryRelay >= 3) {
    summaryZh = `未来十年有 ${complementaryRelay} 年呈「错峰托底」节律，一方低谷时另一方恰好起势扛事，抗风浪韧性极佳。`;
    summaryEn = `Across the next decade, ${complementaryRelay} years show staggered relay support—when one partner faces headwinds, the other carries steady momentum.`;
  } else if (mutualUpswing >= 4) {
    summaryZh = `未来十年有 ${mutualUpswing} 年呈「同频上行」走势，适合同步推进重要的人生或事业节点。`;
    summaryEn = `Across the next decade, ${mutualUpswing} years align in mutual upswing, favoring shared milestones and joint expansion.`;
  } else if (coConsolidation >= 4) {
    summaryZh = `未来十年中有 ${coConsolidation} 年偏共同蓄力沉淀期，宜降低短期硬推预期、稳守节奏与现金流。`;
    summaryEn = `${coConsolidation} years in the coming decade favor joint consolidation—keep expectations grounded and protect daily rhythm.`;
  } else {
    summaryZh = '未来十年整体呈平稳并行节律，重大选择提前对齐步调即可稳健累积。';
    summaryEn = 'The next decade tracks a steady parallel rhythm where early alignment pays off steadily.';
  }

  return {
    start_year: startYear,
    end_year: endYear,
    self_dayun_boundary_approx: selfHourPrecision === 'unknown',
    partner_dayun_boundary_approx: partnerHourPrecision === 'unknown',
    years,
    mutual_upswing_count: mutualUpswing,
    complementary_relay_count: complementaryRelay,
    co_consolidation_count: coConsolidation,
    sync_summary_score: syncSummaryScore,
    summary_zh: summaryZh,
    summary_en: summaryEn,
  };
}

function evaluatePersonMonthState(
  role: 'self' | 'partner',
  otherName: string,
  profile: SingleChartZipingProfile,
  pillars: SynastryObservedPillar[],
  monthStem: string,
  monthBranch: string,
  personClimateThermal: number,
  context: SynastryContext,
): SynastryMonthPersonStateFact {
  const dayPillar = pillars.find((p) => p.position === 'day')!;
  const monthPillar = pillars.find((p) => p.position === 'month')!;
  const stemTG = computeTenGod(profile.day_master, monthStem);
  const mainHidden = ZHI_HIDDEN_STEMS[monthBranch]?.[0] || '';
  const branchTG = mainHidden ? computeTenGod(profile.day_master, mainHidden) : '';

  const clashesDay = pairMatches(BRANCH_CLASHES, monthBranch, dayPillar.branch);
  const combinesDay = sixCombines(monthBranch, dayPillar.branch);
  const clashesMonth = pairMatches(BRANCH_CLASHES, monthBranch, monthPillar.branch);
  const combinesMonth = sixCombines(monthBranch, monthPillar.branch);

  let climateShift: SynastryMonthPersonStateFact['climate_shift'] = 'neutral';
  if (HOT_BRANCHES.has(monthBranch) || monthStem === '丙' || monthStem === '丁') {
    climateShift = personClimateThermal < -2 ? 'warming' : 'drying';
  } else if (COLD_BRANCHES.has(monthBranch) || monthStem === '壬' || monthStem === '癸') {
    climateShift = personClimateThermal > 2 ? 'moistening' : 'cooling';
  }

  const evidence: string[] = [
    `流月${monthStem}${monthBranch}见${stemTG}/${branchTG}`,
  ];
  if (clashesDay) evidence.push(`流月支${monthBranch}冲日支${dayPillar.branch}`);
  if (combinesDay) evidence.push(`流月支${monthBranch}合日支${dayPillar.branch}`);
  if (clashesMonth) evidence.push(`流月支${monthBranch}冲月支${monthPillar.branch}`);
  if (combinesMonth) evidence.push(`流月支${monthBranch}合月支${monthPillar.branch}`);

  let stateCode: SynastryMonthPersonStateCode;
  let tagZh: string;
  let tagEn: string;
  let bodyZh: string;
  let bodyEn: string;

  const isBiz = context === 'business';
  const isFriend = context === 'close_friend';
  const enOtherName = englishSafeDisplayName(
    otherName,
    role === 'self' ? 'your partner' : 'you',
  );

  if (clashesDay || stemTG === '七杀' || stemTG === '伤官') {
    if (role === 'self') {
      stateCode = 'eager_intense';
      tagZh = '情绪偏急';
      tagEn = 'Restless Pace';
      bodyZh = isBiz
        ? `心里想尽快把事定下来，面对${otherName}的迟疑容易直接催进度`
        : isFriend
          ? `这阵子心里容易装不住事，跟${otherName}聊天时更想立刻得到回应`
          : `心里容易装不住事，很想尽快跟${otherName}拿个明确态度`;
      bodyEn = isBiz
        ? `Eager to lock down decisions quickly, which can feel pressing if ${enOtherName} hesitates`
        : `Emotions run close to the surface this month, making quick clarity feel urgent`;
    } else {
      stateCode = 'cautious_guarded';
      tagZh = '慢热防备';
      tagEn = 'Guarded Tempo';
      bodyZh = isBiz
        ? '手头压力偏大，遇到临时催拍板会先收紧防线再评估'
        : '近期精力偏分散，遇直球追问会先观望消化再给回应';
      bodyEn = isBiz
        ? 'Carrying heavier workload pressure; sudden demands trigger a careful step back'
        : 'Energy is split across competing tasks; direct pressure triggers a brief protective pause';
    }
  } else if (combinesDay || combinesMonth || stemTG === '食神' || stemTG === '正财') {
    if (role === 'self') {
      stateCode = 'relaxed_open';
      tagZh = '松弛向外';
      tagEn = 'Warm & Open';
      bodyZh = isBiz
        ? `状态舒展有推进欲，主动跟${otherName}对齐具体小目标很顺畅`
        : `整体状态比较松弛，自然分享日常细节最能带动${otherName}的情绪`;
      bodyEn = isBiz
        ? `Grounded and collaborative—aligning with ${enOtherName} on concrete milestones feels smooth`
        : `Relaxed and receptive; easy everyday sharing naturally warms the space`;
    } else {
      stateCode = 'warming_proactive';
      tagZh = '主动升温';
      tagEn = 'Warming Up';
      bodyZh = isBiz
        ? '协作意愿明显回升，愿意在具体事务上多往前迈半步'
        : '防御感比平时低很多，只要氛围轻松就愿意主动靠近回应';
      bodyEn = isBiz
        ? 'More receptive to joint execution and willing to step forward on clear tasks'
        : 'Noticeably more at ease and open to leaning in when the tone stays light';
    }
  } else if (stemTG === '偏印' || stemTG === '正印' || climateShift === 'cooling') {
    stateCode = role === 'self' ? 'overthinking' : 'bandwidth_split';
    tagZh = role === 'self' ? '思虑偏重' : '精力分散';
    tagEn = role === 'self' ? 'Reflective' : 'Split Focus';
    bodyZh = role === 'self'
      ? `脑海里反复琢磨细节，容易把${otherName}的简短回复放大解读`
      : '最近更想先顾好自己手头的事，回复慢不代表态度转冷';
    bodyEn = role === 'self'
      ? `More reflective than usual—quiet gaps from ${enOtherName} can easily be overread`
      : 'Focused on personal bandwidth right now; slower replies signal busyness rather than distance';
  } else {
    stateCode = role === 'self' ? 'pragmatic_steady' : 'steady_observing';
    tagZh = role === 'self' ? '务实推进' : '守稳观望';
    tagEn = role === 'self' ? 'Steady Focus' : 'Calm & Steady';
    bodyZh = role === 'self'
      ? `节奏平稳务实，适合和${otherName}按部就班落地具体约定`
      : '情绪起伏不大，按平常舒适的节奏互动最容易积累好感';
    bodyEn = role === 'self'
      ? `Even-keeled and practical—steady follow-through with ${enOtherName} works best`
      : 'Even-tempered and observant; familiar, low-pressure pacing builds steady trust';
  }

  return {
    month_stem_ten_god: stemTG,
    month_branch_ten_god: branchTG,
    clashes_day_branch: clashesDay,
    combines_day_branch: combinesDay,
    clashes_month_branch: clashesMonth,
    combines_month_branch: combinesMonth,
    climate_shift: climateShift,
    state_code: stateCode,
    tag_zh: tagZh,
    tag_en: tagEn,
    body_zh: bodyZh,
    body_en: bodyEn,
    evidence,
  };
}

/**
 * Layer P5: Complete 10-Year DaYun Sync + Active Solar-Term Month Dual Impact + Daily Scan (Contract §1.8).
 */
export function evaluateTimingSynastry(params: {
  selfRawChart: any;
  partnerRawChart: any;
  selfPillars: SynastryObservedPillar[];
  partnerPillars: SynastryObservedPillar[];
  selfHourPrecision: SynastryHourPrecision;
  partnerHourPrecision: SynastryHourPrecision;
  selfName: string;
  partnerName: string;
  ziping: ZipingSynastryFacts;
  tiaohou: TiaoHouSynastryFacts;
  mangpai: MangpaiSynastryFacts;
  ditiansui: DiTianSuiSynastryFacts;
  shenshaNayin: ShenShaNaYinSynastryFacts;
  context: SynastryContext;
  now?: Date | string;
  liuyueKey?: string;
}): SynastryTimingFacts {
  const referenceDate = resolveShanghaiDateString(params.now ?? new Date());
  void SHANGHAI_TIMEZONE;

  const tenYearSync = evaluateTenYearSync(
    params.selfRawChart,
    params.partnerRawChart,
    params.selfPillars,
    params.partnerPillars,
    params.selfHourPrecision,
    params.partnerHourPrecision,
    params.ziping,
    params.tiaohou,
    referenceDate,
  );

  // Resolve active solar-term month (chart timeline first, daily JieQi scan fallback)
  const selfCycles: MajorCycleData[] = Array.isArray(params.selfRawChart?.majorCycles)
    ? params.selfRawChart.majorCycles
    : [];
  const partnerCycles: MajorCycleData[] = Array.isArray(params.partnerRawChart?.majorCycles)
    ? params.partnerRawChart.majorCycles
    : [];

  const monthWindow =
    resolveSolarMonthFromChartCycles(selfCycles, referenceDate, params.liuyueKey) ||
    resolveSolarMonthFromChartCycles(partnerCycles, referenceDate, params.liuyueKey) ||
    resolveSolarMonthByCalendarScan(referenceDate, params.liuyueKey);

  const monthStem = monthWindow.monthGanZhi[0] || '甲';
  const monthBranch = monthWindow.monthGanZhi[1] || '子';

  const selfMonthState = evaluatePersonMonthState(
    'self',
    params.partnerName,
    params.ziping.self_profile,
    params.selfPillars,
    monthStem,
    monthBranch,
    params.tiaohou.self_climate.thermal,
    params.context,
  );
  const partnerMonthState = evaluatePersonMonthState(
    'partner',
    params.selfName,
    params.ziping.partner_profile,
    params.partnerPillars,
    monthStem,
    monthBranch,
    params.tiaohou.partner_climate.thermal,
    params.context,
  );

  // Determine couple_month_trigger
  const selfDayBranch = params.selfPillars.find((p) => p.position === 'day')!.branch;
  const partnerDayBranch = params.partnerPillars.find((p) => p.position === 'day')!.branch;
  const selfMonthBranch = params.selfPillars.find((p) => p.position === 'month')!.branch;
  const partnerMonthBranch = params.partnerPillars.find((p) => p.position === 'month')!.branch;
  const selfYearBranch = params.selfPillars.find((p) => p.position === 'year')!.branch;
  const partnerYearBranch = params.partnerPillars.find((p) => p.position === 'year')!.branch;

  const natalClashBranches = new Set<string>();
  for (const rel of params.mangpai.relations) {
    if (rel.relation_type === 'branch_six_clash' || rel.relation_type === 'heaven_earth_clash') {
      natalClashBranches.add(rel.char_layer === 'both' ? rel.self_char.slice(-1) : rel.self_char);
      natalClashBranches.add(rel.char_layer === 'both' ? rel.partner_char.slice(-1) : rel.partner_char);
    }
  }

  const mediatorEl: SynastryElementZh | null =
    params.ditiansui.primary_mediator?.mediator_element ?? null;
  const monthStemEl = stemElementZh(monthStem);
  const monthBranchEl = branchElementZh(monthBranch);

  const combinedNatalBranches = new Set([
    ...params.selfPillars.map((p) => p.branch),
    ...params.partnerPillars.map((p) => p.branch),
  ]);
  const monthCompletesTrio =
    BRANCH_THREE_HARMONIES.some(
      (r) =>
        r.branches.includes(monthBranch) &&
        !r.branches.every((b) => combinedNatalBranches.has(b)) &&
        r.branches.every((b) => b === monthBranch || combinedNatalBranches.has(b)),
    ) ||
    BRANCH_THREE_MEETINGS.some(
      (r) =>
        r.branches.includes(monthBranch) &&
        !r.branches.every((b) => combinedNatalBranches.has(b)) &&
        r.branches.every((b) => b === monthBranch || combinedNatalBranches.has(b)),
    );

  let coupleTrigger: SynastryCoupleMonthTrigger = 'neutral_background';
  let triggerNoteZh = `${monthWindow.monthGanZhi}月整体气场平稳，适合按自然节奏推进日常互动。`;
  let triggerNoteEn = `${romanizeGanZhi(monthWindow.monthGanZhi)} month offers a steady backdrop for natural everyday pacing.`;

  if (
    natalClashBranches.size > 0 &&
    (natalClashBranches.has(monthBranch) ||
      (selfMonthState.clashes_day_branch && partnerMonthState.clashes_day_branch))
  ) {
    coupleTrigger = 're_triggers_natal_clash';
    triggerNoteZh = `${monthWindow.monthGanZhi}月再次引动原局冲克支，遇到节奏差时宜先留缓冲再谈结论。`;
    triggerNoteEn = `${romanizeGanZhi(monthWindow.monthGanZhi)} month re-activates a natal branch clash—give pacing differences breathing room before pressing for answers.`;
  } else if (
    mediatorEl &&
    (monthStemEl === mediatorEl || monthBranchEl === mediatorEl)
  ) {
    coupleTrigger = 'mediates_natal_clash';
    triggerNoteZh = `${monthWindow.monthGanZhi}月自带${mediatorEl}气通关，恰好帮你们把原局张力转成顺畅沟通。`;
    triggerNoteEn = `${romanizeGanZhi(monthWindow.monthGanZhi)} month carries mediating ${ELEMENT_ZH_TO_EN[mediatorEl]} energy that softens natal friction into smooth dialogue.`;
  } else if (
    monthCompletesTrio ||
    (selfMonthState.combines_day_branch && partnerMonthState.combines_day_branch)
  ) {
    coupleTrigger = 'completes_cross_harmony';
    triggerNoteZh = `${monthWindow.monthGanZhi}月牵动双盘合局，默契度与见面意愿明显走高。`;
    triggerNoteEn = `${romanizeGanZhi(monthWindow.monthGanZhi)} month completes a cross-chart harmony, lifting warmth and shared initiative.`;
  }

  // ---- Daily Scan across [startDate .. inclusiveEndDate] (Contract §1.8.3) ----
  const allMonthDays = enumerateDaysInclusive(monthWindow.startDate, monthWindow.inclusiveEndDate);

  const sharedTiaoHouStems = new Set([
    ...params.tiaohou.self_need.primary_stems,
    ...params.tiaohou.partner_need.primary_stems,
  ]);
  const crossGuiRenBranches = new Set([
    ...(TIANYI_BY_STEM[params.ziping.self_profile.day_master] || []),
    ...(TIANYI_BY_STEM[params.ziping.partner_profile.day_master] || []),
  ]);
  const romanticStarBranches = new Set(
    [
      HONGLUAN_BY_YEAR_BRANCH[selfYearBranch],
      TIANXI_BY_YEAR_BRANCH[selfYearBranch],
      HONGLUAN_BY_YEAR_BRANCH[partnerYearBranch],
      TIANXI_BY_YEAR_BRANCH[partnerYearBranch],
      PEACH_BLOSSOM_BY_BRANCH[selfDayBranch],
      PEACH_BLOSSOM_BY_BRANCH[partnerDayBranch],
    ].filter(Boolean),
  );

  interface ScoredDay {
    date: string;
    ganZhi: string;
    stem: string;
    branch: string;
    heatingScore: number;
    cautionScore: number;
    heatReasonZh: string;
    heatReasonEn: string;
    cautionReasonZh: string;
    cautionReasonEn: string;
    cautionCode: string;
  }

  const scoredDays: ScoredDay[] = allMonthDays.map((dateStr) => {
    const daily = buildDailyLuckData(params.ziping.self_profile.day_master, dateStr);
    const dStem = daily.stem;
    const dBranch = daily.branch;
    const dStemEl = stemElementZh(dStem);
    const dBranchEl = branchElementZh(dBranch);

    let heat = 0;
    let caution = 0;
    let heatReasonZh = '气场温和顺畅，适合自然见面或轻松互动';
    let heatReasonEn = 'Balanced daily energy favors relaxed connection';
    let cautionReasonZh = '当日气场波动略大，重要沟通宜放缓半拍';
    let cautionReasonEn = 'Higher daily friction—avoid pressing sensitive topics';
    let cautionCode = 'general_tension';

    // +4.0: mediator or shared TiaoHou
    if (mediatorEl && (dStemEl === mediatorEl || dBranchEl === mediatorEl)) {
      heat += 4.0;
      heatReasonZh = `${mediatorEl}气通关化解双方张力，适合面对面自然升温`;
      heatReasonEn = `Mediating ${ELEMENT_ZH_TO_EN[mediatorEl]} eases tension and opens warm dialogue`;
    } else if (sharedTiaoHouStems.has(dStem)) {
      heat += 4.0;
      heatReasonZh = '流日调候寒暖得宜，相处体感格外松弛舒服';
      heatReasonEn = 'Seasonal climate balances cleanly, making interaction effortless';
    }

    // +3.5: six-combine or three-harmony with core day/month branches (or binds natal clash branch)
    const combinesSelfCore = sixCombines(dBranch, selfDayBranch) || sixCombines(dBranch, selfMonthBranch);
    const combinesPartnerCore = sixCombines(dBranch, partnerDayBranch) || sixCombines(dBranch, partnerMonthBranch);
    const bindsClashBranch = [...natalClashBranches].some((cb) => sixCombines(dBranch, cb));
    if (combinesSelfCore || combinesPartnerCore || bindsClashBranch) {
      heat += 3.5;
      if (heat < 5) {
        heatReasonZh = bindsClashBranch
          ? '流日合住原局冲支，轻松约见最易化解隔阂'
          : '流日牵动双方核心宫位六合，默契与亲近感明显回升';
        heatReasonEn = bindsClashBranch
          ? 'Daily branch softens a natal clash, ideal for low-pressure connection'
          : 'Daily harmony engages core pillars, lifting warmth and rapport';
      }
    }

    // +2.5: stem five-combine with either Day Master
    if (
      stemCombines(dStem, params.ziping.self_profile.day_master) ||
      stemCombines(dStem, params.ziping.partner_profile.day_master)
    ) {
      heat += 2.5;
    }

    // +2.0: cross Nobleman / HongLuan-TianXi / Peach Blossom
    if (
      crossGuiRenBranches.has(dBranch) ||
      (params.context !== 'business' && romanticStarBranches.has(dBranch))
    ) {
      heat += 2.0;
    }

    // Check clashes & harms
    const clashesSelfDay = pairMatches(BRANCH_CLASHES, dBranch, selfDayBranch);
    const clashesPartnerDay = pairMatches(BRANCH_CLASHES, dBranch, partnerDayBranch);
    const harmsSelfDay = pairMatches(BRANCH_HARMS, dBranch, selfDayBranch);
    const harmsPartnerDay = pairMatches(BRANCH_HARMS, dBranch, partnerDayBranch);

    // -3.0 penalty to heatingScore if clashing either day branch
    if (clashesSelfDay || clashesPartnerDay) {
      heat -= 3.0;
    }

    // Caution +4.5: clashes/harms both day branches OR re-triggers natal clash branch
    if (
      (clashesSelfDay && clashesPartnerDay) ||
      ((clashesSelfDay || harmsSelfDay) && (clashesPartnerDay || harmsPartnerDay)) ||
      (natalClashBranches.has(dBranch) && (clashesSelfDay || clashesPartnerDay))
    ) {
      caution += 4.5;
      cautionCode = 're_triggers_natal_clash';
      cautionReasonZh = params.context === 'business'
        ? '流日重引核心宫位对冲，忌临时催拍板或争主导权'
        : '流日重引原局对冲，忌情绪上头当场逼表态';
      cautionReasonEn = params.context === 'business'
        ? 'Daily branch re-triggers core clash—avoid rushing major sign-offs'
        : 'Daily branch re-triggers natal clash—avoid pushing for ultimatums';
    } else if (clashesSelfDay || clashesPartnerDay) {
      caution += 2.8;
      cautionCode = 'day_palace_clash';
      cautionReasonZh = '流日冲动伴侣宫，易因语气直白起小误会';
      cautionReasonEn = 'Daily clash nudges the core palace—keep tone gentle and unhurried';
    }

    // Caution +3.0: completes or hits punishment with core branches
    const hitsPunish =
      pairMatches(BRANCH_PUNISHMENTS, dBranch, selfDayBranch) ||
      pairMatches(BRANCH_PUNISHMENTS, dBranch, partnerDayBranch);
    if (hitsPunish) {
      caution += 3.0;
      if (cautionCode === 'general_tension') {
        cautionCode = 'branch_punishment';
        cautionReasonZh = '流日引动地支相刑，容易钻牛角尖或闷声较劲';
        cautionReasonEn = 'Daily branch friction can amplify overthinking—keep conversations light';
      }
    }

    // Caution +2.0: amplifies existing thermal extreme
    if (
      params.tiaohou.climate_amplification_warning &&
      ((params.tiaohou.climate_effect === 'both_cold_damp' && COLD_BRANCHES.has(dBranch)) ||
        (params.tiaohou.climate_effect === 'both_hot_dry' && HOT_BRANCHES.has(dBranch)))
    ) {
      caution += 2.0;
      if (cautionCode === 'general_tension') {
        cautionCode = 'climate_amplification';
        cautionReasonZh = params.tiaohou.climate_effect === 'both_cold_damp'
          ? '寒湿叠加日容易各自退回壳里，别把安静当冷漠'
          : '燥热叠加日容易一点就着，先降温再谈分歧';
        cautionReasonEn = params.tiaohou.climate_effect === 'both_cold_damp'
          ? 'Cooler day encourages withdrawal—do not mistake quietness for distance'
          : 'Heated day shortens tempers—cool down before debating details';
      }
    }

    return {
      date: dateStr,
      ganZhi: daily.ganZhi,
      stem: dStem,
      branch: dBranch,
      heatingScore: round2(heat),
      cautionScore: round2(caution),
      heatReasonZh,
      heatReasonEn,
      cautionReasonZh,
      cautionReasonEn,
      cautionCode,
    };
  });

  // Select best 2-4 day heating window (Contract §1.8.3)
  const inMonthRef =
    referenceDate >= monthWindow.startDate && referenceDate <= monthWindow.inclusiveEndDate
      ? referenceDate
      : monthWindow.startDate;

  const isCleanHot = (d: ScoredDay) => d.heatingScore >= 4.0 && d.cautionScore < 2.5;
  const pickBestWindow = (pool: ScoredDay[]): { startIdx: number; endIdx: number; peakIdx: number } | null => {
    let best: { startIdx: number; endIdx: number; peakIdx: number; sum: number } | null = null;
    for (let i = 0; i < pool.length; i++) {
      if (!isCleanHot(pool[i])) continue;
      let j = i;
      while (j + 1 < pool.length && j - i < 3 && pool[j + 1].heatingScore >= 2.5 && pool[j + 1].cautionScore < 2.5) {
        j += 1;
      }
      let sum = 0;
      let peakIdx = i;
      for (let k = i; k <= j; k++) {
        sum += pool[k].heatingScore;
        if (pool[k].heatingScore > pool[peakIdx].heatingScore) peakIdx = k;
      }
      // Prefer windows with >=2 days slightly
      const spanBonus = j > i ? 1.5 : 0;
      const total = sum + spanBonus;
      if (!best || total > best.sum) {
        best = { startIdx: i, endIdx: j, peakIdx, sum: total };
      }
    }
    return best ? { startIdx: best.startIdx, endIdx: best.endIdx, peakIdx: best.peakIdx } : null;
  };

  const upcomingDays = scoredDays.filter((d) => d.date >= inMonthRef);
  let chosenPool = upcomingDays;
  let pickedWin = pickBestWindow(upcomingDays);
  if (!pickedWin) {
    chosenPool = scoredDays;
    pickedWin = pickBestWindow(scoredDays);
  }
  if (!pickedWin) {
    // Fallback to single highest (heatingScore - cautionScore) day + neighbor
    let peakIdx = 0;
    for (let i = 1; i < scoredDays.length; i++) {
      if (
        scoredDays[i].heatingScore - scoredDays[i].cautionScore >
        scoredDays[peakIdx].heatingScore - scoredDays[peakIdx].cautionScore
      ) {
        peakIdx = i;
      }
    }
    chosenPool = scoredDays;
    pickedWin = {
      startIdx: peakIdx,
      endIdx: Math.min(scoredDays.length - 1, peakIdx + 2),
      peakIdx,
    };
  }

  const winStart = chosenPool[pickedWin.startIdx];
  const winEnd = chosenPool[pickedWin.endIdx];
  const winPeak = chosenPool[pickedWin.peakIdx];

  const heatingWindowZh: SynastryHeatingWindowDTO = {
    start_date: winStart.date,
    end_date: winEnd.date,
    display_label: `${formatMmDd(winStart.date)} 后`,
    peak_day_gan_zhi: winPeak.ganZhi,
    trigger_reason: winPeak.heatReasonZh,
  };
  const heatingWindowEn: SynastryHeatingWindowDTO = {
    start_date: winStart.date,
    end_date: winEnd.date,
    display_label: `After ${formatEnMonDay(winStart.date)}`,
    peak_day_gan_zhi: romanizeGanZhi(winPeak.ganZhi),
    trigger_reason: winPeak.heatReasonEn,
  };

  // Top 1–2 caution dates
  const cautionRanked = [...scoredDays]
    .filter((d) => d.cautionScore >= 2.5)
    .sort((a, b) => b.cautionScore - a.cautionScore || a.date.localeCompare(b.date));

  const pickedCautions: ScoredDay[] = [];
  for (const cand of cautionRanked) {
    if (pickedCautions.length >= 2) break;
    // Avoid picking adjacent consecutive days when we have another distinct peak
    if (
      pickedCautions.length === 1 &&
      Math.abs(allMonthDays.indexOf(cand.date) - allMonthDays.indexOf(pickedCautions[0].date)) <= 1
    ) {
      continue;
    }
    pickedCautions.push(cand);
  }
  if (pickedCautions.length === 0 && scoredDays.length > 0) {
    const worst = [...scoredDays].sort((a, b) => b.cautionScore - a.cautionScore)[0];
    pickedCautions.push(worst);
  }

  const cautionDatesZh: SynastryCautionDateDTO[] = pickedCautions.map((d) => ({
    solar_date: d.date,
    display_date: formatMmDd(d.date),
    day_gan_zhi: d.ganZhi,
    reason: d.cautionReasonZh,
    reason_code: d.cautionCode,
  }));
  const cautionDatesEn: SynastryCautionDateDTO[] = pickedCautions.map((d) => ({
    solar_date: d.date,
    display_date: formatEnMonDay(d.date),
    day_gan_zhi: romanizeGanZhi(d.ganZhi),
    reason: d.cautionReasonEn,
    reason_code: d.cautionCode,
  }));

  const startParts = parseYmdParts(monthWindow.startDate);
  const startTermEn = ENGLISH_SOLAR_TERMS[monthWindow.startTermName] || 'Solar Term';
  const displayTitleZh = `当期流月引动 · ${startParts.year}年${startParts.month}月 ${monthWindow.monthGanZhi}月`;
  const displayTitleEn = `Monthly Dynamics · ${ENGLISH_MONTH_ABBR[startParts.month - 1]} ${startParts.year} (${romanizeGanZhi(monthWindow.monthGanZhi)})`;
  const solarRangeLabelZh = `${formatMmDd(monthWindow.startDate)} ${monthWindow.startTermName} — ${formatMmDd(monthWindow.inclusiveEndDate)}`;
  const solarRangeLabelEn = `${formatEnMonDay(monthWindow.startDate)} ${startTermEn} – ${formatEnMonDay(monthWindow.inclusiveEndDate)}`;

  const actionBannerZh =
    params.context === 'business'
      ? `前期先稳步对齐细节，别急着硬推结论 · ${heatingWindowZh.display_label} 推进合作更顺`
      : `近期适合轻松聊日常，别急着逼表态 · ${heatingWindowZh.display_label} 见面更易升温`;

  const actionBannerEn =
    params.context === 'business'
      ? `Align details steadily first, skip rushed sign-offs · ${heatingWindowEn.display_label} flows best`
      : `Keep daily check-ins light without rushing clarity · ${heatingWindowEn.display_label} warms up naturally`;

  const detailNoteZh = `${monthWindow.monthGanZhi}月气场流转下，${triggerNoteZh}把重要话题留到 ${heatingWindowZh.display_label} 面对面轻松聊开，会比情绪紧绷时反复试探顺畅得多。`;
  const detailNoteEn = `During ${romanizeGanZhi(monthWindow.monthGanZhi)} month, ${triggerNoteEn.charAt(0).toLowerCase()}${triggerNoteEn.slice(1)} Saving important talks for ${heatingWindowEn.display_label} in person works far better than over-analyzing short messages.`;

  const activeMonthTiming: SynastryActiveMonthTimingFacts = {
    liuyue_key: monthWindow.liuyueKey,
    bazi_year: monthWindow.baziYear,
    reference_date: referenceDate,
    year_gan_zhi: monthWindow.yearGanZhi,
    month_gan_zhi: monthWindow.monthGanZhi,
    solar_term_start: { name: monthWindow.startTermName, date: monthWindow.startDate },
    solar_term_end: {
      name: monthWindow.endTermName,
      date: monthWindow.endDateExclusive,
      inclusive_end_date: monthWindow.inclusiveEndDate,
    },
    display_title_zh: displayTitleZh,
    display_title_en: displayTitleEn,
    solar_range_label_zh: solarRangeLabelZh,
    solar_range_label_en: solarRangeLabelEn,
    self_month_state: selfMonthState,
    partner_month_state: partnerMonthState,
    couple_month_trigger: coupleTrigger,
    couple_month_trigger_note_zh: triggerNoteZh,
    couple_month_trigger_note_en: triggerNoteEn,
    heating_window_zh: heatingWindowZh,
    heating_window_en: heatingWindowEn,
    caution_dates_zh: cautionDatesZh,
    caution_dates_en: cautionDatesEn,
    action_banner_zh: actionBannerZh,
    action_banner_en: actionBannerEn,
    detail_note_zh: detailNoteZh,
    detail_note_en: detailNoteEn,
  };

  return {
    ten_year_sync: tenYearSync,
    active_month_timing: activeMonthTiming,
  };
}
