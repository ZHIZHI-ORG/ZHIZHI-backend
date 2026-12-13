import {
  BRANCH_CLASHES,
  BRANCH_HARMS,
  BRANCH_PUNISHMENTS,
  BRANCH_SIX_COMBINATIONS,
  GAN_WUXING,
  STEM_COMBINATIONS,
  WUXING_CONTROLS,
  ZHI_HIDDEN_STEMS,
  ZHI_WUXING,
  buildHiddenStemData,
  ensureChartLuckMetadata,
  type AnnualLuckData,
  type MajorCycleData,
  type MonthlyLuckData,
  type PillarData,
} from './baziCalculator';
import { BRANCH_BREAKS } from './ganZhiRelationRules';
import { buildPatternCandidates } from './patternJudgement';
import { buildZipingStructureFacts, type ZipingStructureFactsResult } from './zipingStructureFacts';
import { buildMangpaiStructureFacts } from './mangpaiStructureFacts';
import { buildDailyFortuneUserContext } from './dailyFortuneUserContext';
import { DEFAULT_LOCALE, type SupportedLocale } from './locale';
const { Solar } = require('lunar-javascript') as { Solar: any };
import type { BaziProfile } from '../models/BaziProfile';
import type { DailyFortuneProfileContext } from '../models/DailyFortuneContext';
import type { User } from '../models/User';
import {
  CALIBRATION_ATLAS_ENGINE_VERSION,
  type AtlasDimensionOverviewItemDTO,
  type AtlasFlowCopingCardDTO,
  type AtlasFutureWindowTeaserDTO,
  type AtlasPalaceChannelBarDTO,
  type AtlasSolarPhaseCardDTO,
  type CalibrationAtlasDTO,
  type CalibrationCopingRoute,
  type CalibrationDimensionKey,
  type CalibrationEpisodeRow,
  type CalibrationManualOverrides,
  type CalibrationMemoryEchoDTO,
  type CalibrationOutcomeState,
  type CalibrationPalaceRoute,
  type CalibrationPhaseOffsetDays,
  type CalibrationRevealDTO,
  type CalibrationRevealTraitDTO,
  type CalibrationSourceKind,
  type CalibrationWealthRoute,
  type CurrentMonthBridgeDTO,
  type RetrodictionBranchOptionDTO,
  type RetrodictionPeakQuestionDTO,
  type RetrodictionSessionDTO,
  type RetrodictionWaveNodeDTO,
  type WindowSealMicroTagDTO,
} from '../models/Calibration';

const STORAGE_BRANCHES = new Set(['辰', '戌', '丑', '未']);

const SIXTY_JIAZI = [
  '甲子', '乙丑', '丙寅', '丁卯', '戊辰', '己巳', '庚午', '辛未', '壬申', '癸酉',
  '甲戌', '乙亥', '丙子', '丁丑', '戊寅', '己卯', '庚辰', '辛巳', '壬午', '癸未',
  '甲申', '乙酉', '丙戌', '丁亥', '戊子', '己丑', '庚寅', '辛卯', '壬辰', '癸巳',
  '甲午', '乙未', '丙申', '丁酉', '戊戌', '己亥', '庚子', '辛丑', '壬寅', '癸卯',
  '甲辰', '乙巳', '丙午', '丁未', '戊申', '己酉', '庚戌', '辛亥', '壬子', '癸丑',
  '甲寅', '乙卯', '丙辰', '丁巳', '戊午', '己未', '庚申', '辛酉', '壬戌', '癸亥',
] as const;

const FORBIDDEN_TWELVE_STAGE_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/十二长生/g, '气机流转'],
  [/墓库/g, '四库'],
  [/四墓/g, '四库'],
  [/库墓/g, '四库'],
  [/自坐墓/g, '自坐库'],
  [/入墓/g, '入库'],
  [/冲墓/g, '冲库'],
  [/坐墓/g, '坐库'],
  [/逢墓/g, '逢库'],
  [/归墓/g, '归库'],
  [/化墓/g, '归库'],
  [/墓气/g, '库气'],
  [/辰墓/g, '辰库'],
  [/戌墓/g, '戌库'],
  [/丑墓/g, '丑库'],
  [/未墓/g, '未库'],
  [/墓/g, '库'],
  [/长生/g, '生发'],
  [/沐浴/g, '桃花泛澜'],
  [/冠带/g, '渐成'],
  [/临官/g, '建禄'],
  [/帝旺/g, '极盛'],
  [/坐衰/g, '气缓'],
  [/衰地/g, '缓势'],
  [/坐病/g, '气滞'],
  [/病地/g, '滞势'],
  [/死绝/g, '气敛'],
  [/坐死/g, '气敛'],
  [/死地/g, '敛势'],
  [/坐绝/g, '气转'],
  [/入绝/g, '气转'],
  [/临绝/g, '气转'],
  [/绝地/g, '转势'],
  [/坐胎/g, '初孕'],
  [/入胎/g, '初孕'],
  [/胎地/g, '孕势'],
  [/坐养/g, '蓄养'],
  [/养地/g, '蓄势'],
  [/司令/g, '主气'],
  [/当令/g, '得令'],
  [/命书/g, '运书'],
];

const STEM_BRANCH_PINYIN: Record<string, string> = {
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

export function romanizeStemOrBranch(token: string): string {
  return STEM_BRANCH_PINYIN[token] || token;
}

export function romanizeGanZhi(ganZhi: string): string {
  const chars = Array.from((ganZhi || '').trim());
  if (chars.length === 2 && STEM_BRANCH_PINYIN[chars[0]] && STEM_BRANCH_PINYIN[chars[1]]) {
    return `${STEM_BRANCH_PINYIN[chars[0]]}-${STEM_BRANCH_PINYIN[chars[1]]}`;
  }
  if (chars.length === 1 && STEM_BRANCH_PINYIN[chars[0]]) {
    return STEM_BRANCH_PINYIN[chars[0]];
  }
  return ganZhi;
}

export function formatShanghaiYmd(now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fallback to UTC+8 arithmetic if Intl timezone fails
  }
  const shanghaiMs = now.getTime() + 8 * 3600 * 1000;
  return new Date(shanghaiMs).toISOString().slice(0, 10);
}

export function getShanghaiYear(now: Date = new Date()): number {
  return Number(formatShanghaiYmd(now).slice(0, 4)) || now.getUTCFullYear();
}

function localizePeriodLabelForDisplay(
  periodLabel: string,
  periodKey: string,
  isEn: boolean,
): string {
  if (!isEn) return sanitizeCalibrationBaziProse(periodLabel);
  if (!/[\u3400-\u9fff]/.test(periodLabel)) return periodLabel;
  const yearGzMatch = periodLabel.match(/^(\d{4})\s*\(?([\u4e00-\u9fff]{2})\)?年?$/);
  if (yearGzMatch) {
    return `${yearGzMatch[1]} (${romanizeGanZhi(yearGzMatch[2])})`;
  }
  const dateMatch = periodLabel.match(/(\d{4}-\d{2}-\d{2})/);
  if (dateMatch) {
    return `Window · ${dateMatch[1]}`;
  }
  const liuyueMatch = periodKey.match(/^(\d{4})-([\u4e00-\u9fff]{2})/);
  if (liuyueMatch) {
    return `${liuyueMatch[1]} ${romanizeGanZhi(liuyueMatch[2])} Month`;
  }
  if (/^\d{4}$/.test(periodKey)) {
    return `${periodKey} (${romanizeGanZhi(ganZhiForSolarYear(Number(periodKey)))})`;
  }
  return `Window · ${periodKey.replace(/[^\x20-\x7E]/g, '').trim() || 'Past Cycle'}`;
}

export function sanitizeCalibrationBaziProse(text: string): string {
  let out = text;
  for (const [pattern, replacement] of FORBIDDEN_TWELVE_STAGE_REPLACEMENTS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

interface NormalizedNatalContext {
  dayMaster: string;
  dayMasterElement: string;
  hourPrecision: 'known' | 'unknown';
  year: PillarData;
  month: PillarData;
  day: PillarData;
  time: PillarData | null;
  majorCycles: MajorCycleData[];
  zipingFacts: ZipingStructureFactsResult;
}

interface ScoredPastYearCandidate {
  year: number;
  ganZhi: string;
  stem: string;
  branch: string;
  stemTenGod: string;
  branchMainTenGod: string;
  dayunGanZhi: string | null;
  score: number;
  activatedPalace: 'year' | 'month' | 'day' | 'hour';
  mechanismKind:
    | 'tian_ke_di_chong'
    | 'vault_clash'
    | 'host_clash_pierce'
    | 'clash_harmony_switch'
    | 'door_clash'
    | 'ten_god_pivot';
  shortNodeLabelZh: string;
  shortNodeLabelEn: string;
  mechanismSummaryZh: string;
  mechanismSummaryEn: string;
  baziTags: string[];
  dimensionKeys: CalibrationDimensionKey[];
  isHostStrain: boolean;
}

export function detectKnownBirthHourForCalibration(
  profile: BaziProfile,
  rawChart: any,
): boolean {
  if (
    profile.calculation_metadata?.hour_precision === 'unknown'
    || rawChart?.hourPrecision === 'unknown'
    || rawChart?.calculationInfo?.hourPrecision === 'unknown'
    || rawChart?.calculationMetadata?.hour_precision === 'unknown'
  ) {
    return false;
  }
  if (profile.birth_hour === null || profile.birth_hour === undefined) {
    return Boolean(profile.bazi_hour_stem && profile.bazi_hour_branch);
  }
  return true;
}

export function extractNormalizedNatalContext(
  profile: BaziProfile,
  explicitChart?: any,
): NormalizedNatalContext {
  const baseChart = ensureChartLuckMetadata(
    explicitChart ?? profile.full_chart ?? {},
    profile.day_master || profile.bazi_day_stem,
  );
  const hasKnownHour = detectKnownBirthHourForCalibration(profile, baseChart);
  const hourPrecision: 'known' | 'unknown' = hasKnownHour ? 'known' : 'unknown';

  const dayMaster = String(
    baseChart?.dayMaster || profile.day_master || baseChart?.day?.stem || profile.bazi_day_stem || '丁',
  ).trim();
  const dayMasterElement = String(
    baseChart?.dayMasterElement || profile.day_master_element || GAN_WUXING[dayMaster] || '火',
  ).trim();

  const year = resolvePillar('年柱', baseChart?.year, profile.bazi_year_stem, profile.bazi_year_branch, dayMaster, '甲', '子');
  const month = resolvePillar('月柱', baseChart?.month, profile.bazi_month_stem, profile.bazi_month_branch, dayMaster, '丙', '子');
  const day = resolvePillar('日柱', baseChart?.day, profile.bazi_day_stem, profile.bazi_day_branch, dayMaster, dayMaster, '亥');
  const time = hasKnownHour
    ? resolvePillar('时柱', baseChart?.time ?? baseChart?.hour, profile.bazi_hour_stem ?? undefined, profile.bazi_hour_branch ?? undefined, dayMaster, '庚', '戌')
    : null;

  const patternCandidates = buildPatternCandidates({
    dayMaster,
    year,
    month,
    day,
    ...(time ? { time } : {}),
  });

  const zipingFacts = buildZipingStructureFacts({
    dayMaster,
    dayMasterElement,
    year,
    month,
    day,
    ...(time ? { time } : {}),
    patternCandidates,
  });

  return {
    dayMaster,
    dayMasterElement,
    hourPrecision,
    year,
    month,
    day,
    time,
    majorCycles: Array.isArray(baseChart?.majorCycles) ? baseChart.majorCycles : [],
    zipingFacts,
  };
}

function resolvePillar(
  pillarName: string,
  raw: any,
  fallbackStem: string | undefined,
  fallbackBranch: string | undefined,
  dayMaster: string,
  defaultStem: string,
  defaultBranch: string,
): PillarData {
  const rawGz = typeof raw?.ganZhi === 'string' ? raw.ganZhi.trim() : '';
  const stem = String(raw?.stem || rawGz[0] || fallbackStem || defaultStem).trim();
  const branch = String(raw?.branch || rawGz[1] || fallbackBranch || defaultBranch).trim();
  const hiddenStems = Array.isArray(raw?.hiddenStems) && raw.hiddenStems.length > 0
    ? raw.hiddenStems
    : buildHiddenStemData(dayMaster, branch);
  return {
    name: pillarName,
    stem,
    stemElement: GAN_WUXING[stem] || '',
    branch,
    branchElement: ZHI_WUXING[branch] || '',
    ganZhi: `${stem}${branch}`,
    tenGod: pillarName === '日柱' ? '日主' : (raw?.tenGod || computeTenGod(dayMaster, stem)),
    hiddenStems,
    lifecycle: '',
    selfSitting: '',
    voidInfo: raw?.voidInfo || '',
    naYin: raw?.naYin || '',
    shenSha: Array.isArray(raw?.shenSha) ? raw.shenSha : [],
  };
}

export function ganZhiForSolarYear(year: number): string {
  const idx = ((year - 1984) % 60 + 60) % 60;
  return SIXTY_JIAZI[idx];
}

export function computeTenGod(dayMaster: string, targetStem: string): string {
  if (!dayMaster || !targetStem) return '比肩';
  if (dayMaster === targetStem) return '比肩';
  const dmElem = GAN_WUXING[dayMaster];
  const tgElem = GAN_WUXING[targetStem];
  if (!dmElem || !tgElem) return '比肩';
  const sameParity = isYangStem(dayMaster) === isYangStem(targetStem);

  if (dmElem === tgElem) return sameParity ? '比肩' : '劫财';
  if (generates(dmElem, tgElem)) return sameParity ? '食神' : '伤官';
  if (generates(tgElem, dmElem)) return sameParity ? '偏印' : '正印';
  if (WUXING_CONTROLS[dmElem] === tgElem) return sameParity ? '偏财' : '正财';
  if (WUXING_CONTROLS[tgElem] === dmElem) return sameParity ? '七杀' : '正官';
  return '比肩';
}

function isYangStem(stem: string): boolean {
  return stem === '甲' || stem === '丙' || stem === '戊' || stem === '庚' || stem === '壬';
}

function generates(a: string, b: string): boolean {
  return (
    (a === '木' && b === '火')
    || (a === '火' && b === '土')
    || (a === '土' && b === '金')
    || (a === '金' && b === '水')
    || (a === '水' && b === '木')
  );
}

function branchesClash(a: string, b: string): boolean {
  return BRANCH_CLASHES.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

function branchesHarm(a: string, b: string): boolean {
  return BRANCH_HARMS.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

function branchesBreak(a: string, b: string): boolean {
  return BRANCH_BREAKS.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

function branchesPunish(a: string, b: string): boolean {
  if (a === b && ['辰', '午', '酉', '亥'].includes(a)) return true;
  return BRANCH_PUNISHMENTS.some((group) => group.includes(a) && group.includes(b) && a !== b);
}

function branchesSixCombine(a: string, b: string): boolean {
  return BRANCH_SIX_COMBINATIONS.some(({ branches: [x, y] }) => (x === a && y === b) || (x === b && y === a));
}

function stemsClashOrControl(a: string, b: string): boolean {
  if (!a || !b || a === b) return false;
  const ea = GAN_WUXING[a];
  const eb = GAN_WUXING[b];
  return Boolean(ea && eb && (WUXING_CONTROLS[ea] === eb || WUXING_CONTROLS[eb] === ea));
}

function stemsFiveCombine(a: string, b: string): boolean {
  return STEM_COMBINATIONS.some(({ stems: [x, y] }) => (x === a && y === b) || (x === b && y === a));
}

function findAnnualContext(
  majorCycles: MajorCycleData[],
  year: number,
  dayMaster: string,
): { dayun: MajorCycleData | null; annual: AnnualLuckData | null; ganZhi: string } {
  for (const cycle of majorCycles) {
    const annuals = Array.isArray(cycle.annualLuck) ? cycle.annualLuck : [];
    const matched = annuals.find((item) => Number(item.year) === year);
    if (matched) {
      const isChildhood = cycle.ganZhi === '童限' || (!cycle.stem && !cycle.branch);
      return {
        dayun: isChildhood ? null : cycle,
        annual: matched,
        ganZhi: matched.ganZhi || ganZhiForSolarYear(year),
      };
    }
  }
  return {
    dayun: null,
    annual: null,
    ganZhi: ganZhiForSolarYear(year),
  };
}

// ============================================================
// 1. Deterministic 10-Year Wave-Peak Scanner (Ziping × Mangpai)
// ============================================================

export function scanTenYearWavePeaks(
  natal: NormalizedNatalContext,
  birthYear: number,
  now: Date = new Date(),
): ScoredPastYearCandidate[] {
  const refYear = now.getUTCFullYear();
  const minCandidateYear = Math.max(refYear - 9, birthYear + 14);
  const maxCandidateYear = refYear - 1;

  const startYear = minCandidateYear <= maxCandidateYear ? minCandidateYear : Math.max(birthYear + 1, refYear - 5);
  const endYear = Math.max(startYear, maxCandidateYear);

  const natalPillarEntries: Array<{
    pos: 'hour' | 'day' | 'month' | 'year';
    pillar: PillarData;
    palaceWeight: number;
    shortPalaceZh: string;
    shortPalaceEn: string;
  }> = [
    ...(natal.time
      ? [{
          pos: 'hour' as const,
          pillar: natal.time,
          palaceWeight: 10,
          shortPalaceZh: STORAGE_BRANCHES.has(natal.time.branch) ? `${natal.time.branch}时库` : `时支${natal.time.branch}`,
          shortPalaceEn: 'Hour Pillar',
        }]
      : []),
    {
      pos: 'day',
      pillar: natal.day,
      palaceWeight: 11,
      shortPalaceZh: STORAGE_BRANCHES.has(natal.day.branch) ? `${natal.day.branch}坐库` : `日支${natal.day.branch}`,
      shortPalaceEn: 'Day Base',
    },
    {
      pos: 'month',
      pillar: natal.month,
      palaceWeight: 9,
      shortPalaceZh: STORAGE_BRANCHES.has(natal.month.branch) ? `${natal.month.branch}月库` : `月支${natal.month.branch}`,
      shortPalaceEn: 'Career Month',
    },
    {
      pos: 'year',
      pillar: natal.year,
      palaceWeight: 6,
      shortPalaceZh: STORAGE_BRANCHES.has(natal.year.branch) ? `${natal.year.branch}年库` : `年支${natal.year.branch}`,
      shortPalaceEn: 'Year Pillar',
    },
  ];

  // Detect natal six-combinations to catch Mangpai "合处逢冲" switches
  const natalCombinedBranches = new Set<string>();
  for (let i = 0; i < natalPillarEntries.length; i += 1) {
    for (let j = i + 1; j < natalPillarEntries.length; j += 1) {
      const b1 = natalPillarEntries[i].pillar.branch;
      const b2 = natalPillarEntries[j].pillar.branch;
      if (branchesSixCombine(b1, b2)) {
        natalCombinedBranches.add(b1);
        natalCombinedBranches.add(b2);
      }
    }
  }

  const scored: ScoredPastYearCandidate[] = [];

  for (let year = startYear; year <= endYear; year += 1) {
    const { dayun, ganZhi } = findAnnualContext(natal.majorCycles, year, natal.dayMaster);
    const stem = ganZhi[0] || '甲';
    const branch = ganZhi[1] || '辰';
    const stemTenGod = computeTenGod(natal.dayMaster, stem);
    const mainHiddenStem = (ZHI_HIDDEN_STEMS[branch] || [])[0] || stem;
    const branchMainTenGod = computeTenGod(natal.dayMaster, mainHiddenStem);

    const mangpai = buildMangpaiStructureFacts({
      dayMaster: natal.dayMaster,
      hourPrecision: natal.hourPrecision,
      year: natal.year,
      month: natal.month,
      day: natal.day,
      hour: natal.time,
      dayun: dayun ? { stem: dayun.stem, branch: dayun.branch, ganZhi: dayun.ganZhi } : null,
      liunian: { stem, branch, ganZhi },
      liuyue: { stem, branch, ganZhi },
      zipingStructureFacts: natal.zipingFacts,
    });

    const gzEn = romanizeGanZhi(ganZhi);
    const brEn = romanizeStemOrBranch(branch);
    let bestScore = 0;
    let bestPalace: 'year' | 'month' | 'day' | 'hour' = 'month';
    let bestKind: ScoredPastYearCandidate['mechanismKind'] = 'ten_god_pivot';
    let shortZh = `${branch}年引动`;
    let shortEn = `${gzEn} Shift`;
    let summaryZh = `${year} ${ganZhi}年岁运引动原局气机`;
    let summaryEn = `${year} (${gzEn}) activated natal structure`;
    const tags = new Set<string>([`ten_god:${stemTenGod}`, `branch_ten_god:${branchMainTenGod}`]);
    const dims = new Set<CalibrationDimensionKey>(['palace_clash']);

    if (['正官', '七杀', '偏印'].includes(stemTenGod) || ['正官', '七杀'].includes(branchMainTenGod)) {
      dims.add('pressure_flow');
      tags.add('mechanism:officer_killing_pressure');
    }
    if (['正财', '偏财'].includes(stemTenGod) || ['正财', '偏财'].includes(branchMainTenGod)) {
      dims.add('wealth_capture');
      tags.add('mechanism:wealth_movement');
    }

    for (const entry of natalPillarEntries) {
      const pBranch = entry.pillar.branch;
      const pBranchEn = romanizeStemOrBranch(pBranch);
      const pStem = entry.pillar.stem;
      const isClash = branchesClash(branch, pBranch);
      const isHarm = branchesHarm(branch, pBranch);
      const isPunish = branchesPunish(branch, pBranch);
      const isBreak = branchesBreak(branch, pBranch);
      const isStemHit = stemsClashOrControl(stem, pStem);
      const isVault = STORAGE_BRANCHES.has(pBranch) || STORAGE_BRANCHES.has(branch);

      if (isClash && isStemHit) {
        const s = 44 + entry.palaceWeight;
        tags.add(`branch_clash:${pBranch}`);
        tags.add(`palace:${entry.pos}`);
        if (isVault) tags.add(`vault_clash:${pBranch}库`);
        if (s > bestScore) {
          bestScore = s;
          bestPalace = entry.pos;
          bestKind = 'tian_ke_di_chong';
          shortZh = STORAGE_BRANCHES.has(pBranch) ? `冲${entry.shortPalaceZh}` : `${branch}${pBranch}相冲`;
          shortEn = `Clash ${entry.shortPalaceEn}`;
          summaryZh = `${year} ${ganZhi}年天克地冲引动${palaceChineseFullLabel(entry.pos, pBranch)}`;
          summaryEn = `${year} (${gzEn}) stem-branch clash on ${entry.shortPalaceEn}`;
        }
      } else if (isClash && STORAGE_BRANCHES.has(pBranch)) {
        const s = 38 + entry.palaceWeight;
        tags.add(`branch_clash:${pBranch}`);
        tags.add(`vault_clash:${pBranch}库`);
        tags.add(`palace:${entry.pos}`);
        dims.add('wealth_capture');
        if (s > bestScore) {
          bestScore = s;
          bestPalace = entry.pos;
          bestKind = 'vault_clash';
          shortZh = `冲${entry.shortPalaceZh}`;
          shortEn = `Vault Clash`;
          summaryZh = `${year} ${ganZhi}年${branch}${pBranch}相冲引动${palaceChineseFullLabel(entry.pos, pBranch)}`;
          summaryEn = `${year} (${gzEn}) vault clash on ${entry.shortPalaceEn}`;
        }
      } else if (isClash && natalCombinedBranches.has(pBranch)) {
        const s = 36 + entry.palaceWeight;
        tags.add(`branch_clash:${pBranch}`);
        tags.add('mechanism:clash_harmony_switch');
        tags.add(`palace:${entry.pos}`);
        if (s > bestScore) {
          bestScore = s;
          bestPalace = entry.pos;
          bestKind = 'clash_harmony_switch';
          shortZh = `冲开${pBranch}合`;
          shortEn = `Break Natal Bind`;
          summaryZh = `${year} ${ganZhi}年合处逢冲，拨动${palaceChineseFullLabel(entry.pos, pBranch)}`;
          summaryEn = `${year} (${gzEn}) broke natal harmony at ${entry.shortPalaceEn}`;
        }
      } else if (isClash) {
        const s = 33 + entry.palaceWeight;
        tags.add(`branch_clash:${pBranch}`);
        tags.add(`palace:${entry.pos}`);
        if (s > bestScore) {
          bestScore = s;
          bestPalace = entry.pos;
          bestKind = entry.pos === 'day' || entry.pos === 'hour' ? 'host_clash_pierce' : 'door_clash';
          shortZh = `${branch}${pBranch}相冲`;
          shortEn = `${brEn}-${pBranchEn} Clash`;
          summaryZh = `${year} ${ganZhi}年${branch}${pBranch}相冲引动${palaceChineseFullLabel(entry.pos, pBranch)}`;
          summaryEn = `${year} (${gzEn}) clashed ${entry.shortPalaceEn}`;
        }
      } else if (isPunish || isHarm) {
        const s = (isPunish ? 26 : 24) + entry.palaceWeight;
        tags.add(isPunish ? `branch_punish:${pBranch}` : `branch_harm:${pBranch}`);
        tags.add(`palace:${entry.pos}`);
        if (STORAGE_BRANCHES.has(pBranch)) tags.add(`vault_punish:${pBranch}库`);
        if (s > bestScore) {
          bestScore = s;
          bestPalace = entry.pos;
          bestKind = isVault ? 'vault_clash' : 'host_clash_pierce';
          shortZh = isPunish ? `刑${pBranch}` : `穿${pBranch}`;
          shortEn = isPunish ? `Friction ${pBranchEn}` : `Pierce ${pBranchEn}`;
          summaryZh = `${year} ${ganZhi}年${isPunish ? '相刑' : '相穿'}触动${palaceChineseFullLabel(entry.pos, pBranch)}`;
          summaryEn = `${year} (${gzEn}) friction on ${entry.shortPalaceEn}`;
        }
      } else if (branchesSixCombine(branch, pBranch) || stemsFiveCombine(stem, pStem) || isBreak) {
        const s = 18 + entry.palaceWeight;
        tags.add(`branch_combine:${pBranch}`);
        tags.add(`palace:${entry.pos}`);
        if (s > bestScore) {
          bestScore = s;
          bestPalace = entry.pos;
          bestKind = 'ten_god_pivot';
          shortZh = branchesSixCombine(branch, pBranch) ? `${branch}${pBranch}相合` : `合动${pStem}`;
          shortEn = `Bind ${entry.shortPalaceEn}`;
          summaryZh = `${year} ${ganZhi}年干支合动${palaceChineseFullLabel(entry.pos, pBranch)}`;
          summaryEn = `${year} (${gzEn}) combined with ${entry.shortPalaceEn}`;
        }
      }
    }

    if (dayun && dayun.ganZhi === ganZhi) {
      bestScore += 12;
      tags.add('mechanism:suiyun_binglin');
    }

    if (bestScore === 0) {
      bestScore = 14;
      bestPalace = 'month';
      shortZh = `${stemTenGod}透年`;
      shortEn = `${gzEn} Pivot`;
    }

    scored.push({
      year,
      ganZhi,
      stem,
      branch,
      stemTenGod,
      branchMainTenGod,
      dayunGanZhi: dayun?.ganZhi ?? null,
      score: bestScore,
      activatedPalace: bestPalace,
      mechanismKind: bestKind,
      shortNodeLabelZh: sanitizeCalibrationBaziProse(shortZh),
      shortNodeLabelEn: shortEn,
      mechanismSummaryZh: sanitizeCalibrationBaziProse(summaryZh),
      mechanismSummaryEn: summaryEn,
      baziTags: [...tags],
      dimensionKeys: [...dims],
      isHostStrain: Boolean(mangpai.anti_inversion_guard_triggered),
    });
  }

  // Select top 3 peaks, preferring distinct activated palaces/mechanisms first
  const byScore = [...scored].sort((a, b) => b.score - a.score || b.year - a.year);
  const picked: ScoredPastYearCandidate[] = [];
  const seenPalaces = new Set<string>();

  for (const item of byScore) {
    if (picked.length >= 3) break;
    if (!seenPalaces.has(item.activatedPalace)) {
      picked.push(item);
      seenPalaces.add(item.activatedPalace);
    }
  }
  for (const item of byScore) {
    if (picked.length >= 3) break;
    if (!picked.some((p) => p.year === item.year)) {
      picked.push(item);
    }
  }

  return picked.sort((a, b) => a.year - b.year);
}

function palaceChineseFullLabel(pos: 'year' | 'month' | 'day' | 'hour', branch: string): string {
  const vaultSuffix = STORAGE_BRANCHES.has(branch) ? `${branch}库` : `${branch}支`;
  switch (pos) {
    case 'hour':
      return `时柱主位（${vaultSuffix}职责产出宫）`;
    case 'day':
      return `日支主位（${vaultSuffix}自身坐基与关系宫）`;
    case 'month':
      return `月柱门户（${vaultSuffix}事业协作宫）`;
    case 'year':
      return `年柱宾位（${vaultSuffix}外部平台与迁移宫）`;
  }
}

// ============================================================
// 2. Retrodiction Branching Question Builder (Screen 01 & 02)
// ============================================================

export function buildRetrodictionSession(params: {
  profile: BaziProfile;
  user: User | null;
  episodes: CalibrationEpisodeRow[];
  manualOverrides?: CalibrationManualOverrides;
  locale?: SupportedLocale;
  now?: Date;
}): RetrodictionSessionDTO {
  const locale = params.locale ?? DEFAULT_LOCALE;
  const isEn = locale === 'en';
  const now = params.now ?? new Date();
  const natal = extractNormalizedNatalContext(params.profile);
  const peaksRaw = scanTenYearWavePeaks(natal, params.profile.birth_year || 1996, now);

  const retroEpisodes = params.episodes.filter(
    (e) => e.source_kind === 'retrodiction_peak' && !e.is_archived,
  );
  const byYear = new Map<number, CalibrationEpisodeRow>();
  for (const ep of retroEpisodes) {
    const yr = Number(ep.period_key);
    if (!Number.isNaN(yr)) byYear.set(yr, ep);
  }

  const chassisTitle = natal.time
    ? (isEn
        ? `${romanizeGanZhi(natal.day.ganZhi)} Day · ${romanizeGanZhi(natal.time.ganZhi)} Hour`
        : `${natal.day.ganZhi}日 · ${natal.time.ganZhi}时`)
    : (isEn
        ? `${romanizeGanZhi(natal.day.ganZhi)} Day · 3-Pillar Chart`
        : `${natal.day.ganZhi}日 · 时辰待考`);

  const waveBadgeLabel = isEn
    ? `${peaksRaw.length} Decade Wave Peaks`
    : `近十年 ${peaksRaw.length} 处岁运波峰`;

  const waveNodes: RetrodictionWaveNodeDTO[] = peaksRaw.map((peak) => {
    const answered = byYear.get(peak.year);
    const baseShort = isEn ? peak.shortNodeLabelEn : peak.shortNodeLabelZh;
    const shortWithState = answered
      ? (isEn ? `${baseShort} · Done` : `${baseShort.slice(0, 3)}·已校`)
      : baseShort;
    return {
      year: peak.year,
      gan_zhi: peak.ganZhi,
      short_mechanism_label: shortWithState,
      is_calibrated: Boolean(answered),
      selected_palace_route: answered?.palace_route ?? null,
    };
  });

  const peaks: RetrodictionPeakQuestionDTO[] = peaksRaw.map((peak, index) => {
    const answered = byYear.get(peak.year);
    const { headline, subcopy, options } = buildConversationalBranchingForPeak(
      peak,
      natal,
      locale,
    );
    return {
      peak_index: index,
      year: peak.year,
      gan_zhi: peak.ganZhi,
      dayun_gan_zhi: peak.dayunGanZhi,
      activated_palace: peak.activatedPalace,
      mechanism_summary: isEn ? peak.mechanismSummaryEn : peak.mechanismSummaryZh,
      prompt_headline: headline,
      prompt_subcopy: subcopy,
      bazi_tags: peak.baziTags,
      dimension_keys: peak.dimensionKeys,
      options,
      existing_answer: answered && answered.palace_route
        ? {
            palace_route: answered.palace_route,
            user_note: answered.user_note,
            updated_at: answered.updated_at,
          }
        : null,
    };
  });

  const atlas = buildCalibrationAtlas({
    profile: params.profile,
    user: params.user,
    natal,
    episodes: params.episodes,
    manualOverrides: params.manualOverrides ?? {},
    locale,
    now,
  });

  const reveal = buildCalibrationReveal({
    natal,
    atlas,
    peaks: peaksRaw,
    episodes: params.episodes,
    locale,
    now,
  });

  return {
    profile_id: params.profile.id,
    hour_precision: natal.hourPrecision,
    chassis_title: chassisTitle,
    wave_badge_label: waveBadgeLabel,
    wave_nodes: waveNodes,
    peaks,
    atlas,
    reveal,
  };
}

function buildConversationalBranchingForPeak(
  peak: ScoredPastYearCandidate,
  natal: NormalizedNatalContext,
  locale: SupportedLocale,
): {
  headline: string;
  subcopy: string;
  options: RetrodictionBranchOptionDTO[];
} {
  const isEn = locale === 'en';
  const hasKnownHour = natal.hourPrecision === 'known';

  if (isEn) {
    const headline =
      peak.mechanismKind === 'vault_clash'
        ? `In ${peak.year}, standing still felt nearly impossible—where did the biggest shake-up actually land for you?`
        : peak.activatedPalace === 'day'
          ? `Around ${peak.year}, your closest footing was stirred—how did that shift show up in real life?`
          : `In ${peak.year}, external momentum pressed hard against your routine—which lane took the main impact?`;

    const subcopy =
      'Identical BaZi flows can land in different life arenas. Picking what truly happened teaches ZHIZHI your chart’s real outlet.';

    const firstRoute: CalibrationPalaceRoute = hasKnownHour && peak.activatedPalace === 'hour'
      ? 'hour_duty_vault'
      : 'career_door';

    const options: RetrodictionBranchOptionDTO[] = [
      {
        option_id: `${peak.year}_${firstRoute}`,
        palace_route: firstRoute,
        title: firstRoute === 'hour_duty_vault'
          ? 'Took on heavier scope, restructured core deliverables, or launched an independent track'
          : 'Switched roles, team reporting lines shifted, or career responsibilities were redrawn',
        palace_micro_label: firstRoute === 'hour_duty_vault' ? 'Output Palace' : 'Career Palace',
        coping_hint: 'seal_mediation',
        wealth_hint: peak.isHostStrain ? 'host_leakage_guard' : 'skill_monetization',
        receipt_text: 'Recorded in Chart Atlas: clash energy channels primarily into work scope & deliverables.',
      },
      {
        option_id: `${peak.year}_migration_outer`,
        palace_route: 'migration_outer',
        title: 'Changed cities, switched industry tracks, or stepped out of a long-standing platform',
        palace_micro_label: 'Movement Axis',
        coping_hint: 'output_counter',
        wealth_hint: 'guest_capture',
        receipt_text: 'Recorded in Chart Atlas: major branch clashes manifest externally as relocation or track shifts.',
      },
      {
        option_id: `${peak.year}_day_base`,
        palace_route: 'day_base',
        title: 'Living arrangements, family duty, or a close relationship reached a clear turning point',
        palace_micro_label: 'Base Palace',
        coping_hint: 'climate_conservation',
        wealth_hint: 'host_leakage_guard',
        receipt_text: 'Recorded in Chart Atlas: structural impacts resonate first through home & close relationships.',
      },
      {
        option_id: `${peak.year}_natal_buffer`,
        palace_route: 'natal_buffer',
        title: 'Surroundings were noisy, yet my core pace stayed steady without dramatic disruption',
        palace_micro_label: 'Natal Buffer',
        coping_hint: 'seal_mediation',
        wealth_hint: null,
        receipt_text: 'Recorded in Chart Atlas: natal mediating factors cushion external branch clashes.',
      },
    ];
    return { headline, subcopy, options };
  }

  // Chinese conversational headline (strictly NO GanZhi or Ten-God jargon in headline per V4 spec!)
  let headline: string;
  if (peak.mechanismKind === 'vault_clash') {
    headline = '这一年你的节奏很难原地踏步，当时最明显的变动落在了哪里？';
  } else if (peak.activatedPalace === 'day') {
    headline = '这一年贴身的生活重心被明显拨动，回想起来最切身的体会是哪一种？';
  } else if (peak.mechanismKind === 'clash_harmony_switch') {
    headline = '这一年原本稳固的合作或日常默契容易被打破，实际落在了哪件事上？';
  } else {
    headline = '这一年外部推力与现实压力交织，你当时最集中的精力花在了哪一处？';
  }

  const subcopy = '同一种岁运引动在不同人身上落点各异，选出最贴近当年实况的一项，帮知之校准你的应事通道。';

  const primaryWorkRoute: CalibrationPalaceRoute =
    hasKnownHour && peak.activatedPalace === 'hour' ? 'hour_duty_vault' : 'career_door';

  const options: RetrodictionBranchOptionDTO[] = [
    {
      option_id: `${peak.year}_${primaryWorkRoute}`,
      palace_route: primaryWorkRoute,
      title: primaryWorkRoute === 'hour_duty_vault'
        ? '接手更重的业务权责、重构核心产出，或独立挑起新项目'
        : '岗位职责调整、团队架构变动，或工作汇报边界重新划分',
      palace_micro_label: primaryWorkRoute === 'hour_duty_vault' ? '应职责库' : '应事业宫',
      coping_hint: ['正官', '七杀', '偏印'].includes(peak.stemTenGod) ? 'seal_mediation' : 'output_counter',
      wealth_hint: peak.isHostStrain ? 'host_leakage_guard' : 'skill_monetization',
      receipt_text: primaryWorkRoute === 'hour_duty_vault'
        ? '已记入命盘图谱：逢库位引动优先显化于权责边界与核心交付。'
        : '已记入命盘图谱：逢门户引动优先显化于职场角色与团队协作。',
    },
    {
      option_id: `${peak.year}_migration_outer`,
      palace_route: 'migration_outer',
      title: '跨城迁动、转换行业赛道，或离开待了许久的外部平台',
      palace_micro_label: '应迁移象',
      coping_hint: 'output_counter',
      wealth_hint: 'guest_capture',
      receipt_text: '已记入命盘图谱：逢岁运冲动优先向外显化为换场与平台迁移。',
    },
    {
      option_id: `${peak.year}_day_base`,
      palace_route: 'day_base',
      title: '居住环境搬迁、亲密关系进入分水岭，或家庭内部事务牵动精力',
      palace_micro_label: '应坐基象',
      coping_hint: 'climate_conservation',
      wealth_hint: 'host_leakage_guard',
      receipt_text: '已记入命盘图谱：岁运冲击优先牵动自身坐基、居所与亲密关系。',
    },
    {
      option_id: `${peak.year}_natal_buffer`,
      palace_route: 'natal_buffer',
      title: '外部环境虽有嘈杂变动，但自身核心盘平稳过渡，未见剧烈折腾',
      palace_micro_label: '原局缓冲',
      coping_hint: 'seal_mediation',
      wealth_hint: null,
      receipt_text: '已记入命盘图谱：原局通关与合绊有效缓冲了岁运直冲。',
    },
  ];

  return { headline, subcopy, options };
}

// ============================================================
// 3. 4-Dimension Atlas Aggregator with Anti-Bounce Gate (Screen 04 & 05)
// ============================================================

export function buildCalibrationAtlas(params: {
  profile: BaziProfile;
  user: User | null;
  natal?: NormalizedNatalContext;
  episodes: CalibrationEpisodeRow[];
  manualOverrides?: CalibrationManualOverrides;
  pendingWindowCount?: number;
  locale?: SupportedLocale;
  now?: Date;
}): CalibrationAtlasDTO {
  const locale = params.locale ?? DEFAULT_LOCALE;
  const isEn = locale === 'en';
  const now = params.now ?? new Date();
  const natal = params.natal ?? extractNormalizedNatalContext(params.profile);
  const overrides = params.manualOverrides ?? {};
  const activeEpisodes = params.episodes.filter((e) => !e.is_archived);

  const retroEpisodes = activeEpisodes.filter((e) => e.source_kind === 'retrodiction_peak');
  const hasRetrodiction = retroEpisodes.length > 0;
  const verifiedCount = activeEpisodes.filter((e) => e.outcome_state !== 'diverged').length;

  // --- Dimension 1: Palace Clash Distribution (with Anti-Bounce Gate) ---
  const allowedPalaces: CalibrationPalaceRoute[] = natal.hourPrecision === 'known'
    ? ['hour_duty_vault', 'career_door', 'migration_outer', 'day_base', 'natal_buffer']
    : ['career_door', 'migration_outer', 'day_base', 'natal_buffer'];

  const palaceScores = new Map<CalibrationPalaceRoute, number>();
  for (const r of allowedPalaces) palaceScores.set(r, 0.12);

  // Natal structural prior
  const defaultNatalRoute: CalibrationPalaceRoute =
    natal.time && STORAGE_BRANCHES.has(natal.time.branch)
      ? 'hour_duty_vault'
      : 'career_door';
  palaceScores.set(defaultNatalRoute, 0.28);

  for (const ep of activeEpisodes) {
    if (!ep.palace_route || !allowedPalaces.includes(ep.palace_route)) continue;
    const current = palaceScores.get(ep.palace_route) ?? 0.12;
    if (ep.source_kind === 'retrodiction_peak') {
      palaceScores.set(ep.palace_route, current + 1.15);
    } else if (ep.outcome_state === 'verified' || ep.outcome_state === 'mitigated') {
      palaceScores.set(ep.palace_route, current + 0.65);
    } else if (ep.outcome_state === 'diverged') {
      // Single miss never flips established baseline (anti-bounce damping)
      palaceScores.set(ep.palace_route, Math.max(0.08, current - 0.25));
    }
  }

  let primaryPalace: CalibrationPalaceRoute = defaultNatalRoute;
  if (overrides.palace_primary_override && allowedPalaces.includes(overrides.palace_primary_override)) {
    primaryPalace = overrides.palace_primary_override;
    palaceScores.set(primaryPalace, Math.max((palaceScores.get(primaryPalace) ?? 1) + 1.5, 2.0));
  } else {
    const sorted = [...palaceScores.entries()].sort((a, b) => b[1] - a[1]);
    primaryPalace = sorted[0]?.[0] ?? defaultNatalRoute;
  }

  const rankedPalaces = [...palaceScores.entries()].sort((a, b) => b[1] - a[1]);
  const maxScore = Math.max(rankedPalaces[0]?.[1] ?? 1, 0.5);
  const secondaryEntry = rankedPalaces.find(([r]) => r !== primaryPalace) ?? [allowedPalaces[1] ?? 'migration_outer', 0.2];
  const unobservedEntry = rankedPalaces[rankedPalaces.length - 1] ?? ['natal_buffer', 0.1];

  const palaceCalibrated =
    hasRetrodiction
    || Boolean(overrides.palace_primary_override)
    || activeEpisodes.filter((e) => e.palace_route && e.outcome_state !== 'diverged').length >= 2;

  const channels: AtlasPalaceChannelBarDTO[] = [
    {
      palace_route: primaryPalace,
      label: palaceRouteDisplayLabel(primaryPalace, isEn),
      role_tag: 'primary',
      role_label: isEn ? 'Primary Outlet' : '主落点',
      weight: palaceCalibrated ? 0.84 : 0.52,
      evidence_note: palaceRouteEvidenceNote(primaryPalace, palaceCalibrated, isEn),
    },
    {
      palace_route: secondaryEntry[0] as CalibrationPalaceRoute,
      label: palaceRouteDisplayLabel(secondaryEntry[0] as CalibrationPalaceRoute, isEn),
      role_tag: 'secondary',
      role_label: isEn ? 'Secondary' : '次要动象',
      weight: Math.min(0.56, Math.max(0.26, Number(secondaryEntry[1]) / maxScore * 0.62)),
      evidence_note: palaceRouteSecondaryNote(secondaryEntry[0] as CalibrationPalaceRoute, isEn),
    },
    {
      palace_route: unobservedEntry[0] as CalibrationPalaceRoute,
      label: palaceRouteDisplayLabel(unobservedEntry[0] as CalibrationPalaceRoute, isEn),
      role_tag: 'unobserved',
      role_label: isEn ? 'Quiet' : '未见显影',
      weight: 0.12,
      evidence_note: isEn ? 'Buffered in past verified cycles' : '过往印证周期内较少直接波及',
    },
  ];

  // --- Dimension 2: Flow & Climate Coping ("流通与调候体感") ---
  const flowCoping = buildFlowCopingCard({
    natal,
    activeEpisodes,
    isArchived: Boolean(overrides.flow_coping_archived),
    isEn,
  });

  // --- Dimension 3: Solar-Term Phase Offset Δt ("节气应期相位") ---
  const solarPhase = buildSolarPhaseCard({
    activeEpisodes,
    overrideDays: overrides.phase_offset_override_days,
    resetAt: overrides.phase_offset_reset_at,
    isEn,
  });

  // --- Dimension 4: Wealth Capture & Leakage Guard ("财星得失") ---
  const wealthEpisodes = activeEpisodes.filter(
    (e) => e.wealth_route !== null || e.dimension_keys.includes('wealth_capture'),
  );
  const wealthCalibrated = wealthEpisodes.filter((e) => e.outcome_state !== 'diverged').length >= 2
    || retroEpisodes.filter((e) => e.wealth_route !== null).length >= 2;
  const dominantWealthRoute = resolveDominantWealthRoute(wealthEpisodes);

  // --- 4-Dimension Overview Strip ---
  const dimensions: AtlasDimensionOverviewItemDTO[] = [
    {
      key: 'palace_clash',
      short_title: isEn ? 'Clash Outlet' : '逢冲落点',
      status_label: palaceCalibrated
        ? (isEn ? 'Calibrated' : '已校准')
        : (isEn ? 'Pending' : '待印证'),
      dot_summary: palaceDotSummary(primaryPalace, palaceCalibrated, isEn),
      is_lit: palaceCalibrated,
    },
    {
      key: 'pressure_flow',
      short_title: isEn ? 'Stress Flow' : '官杀抗压',
      status_label: flowCoping.is_calibrated && !flowCoping.is_archived
        ? (isEn ? 'Calibrated' : '已校准')
        : flowCoping.is_archived
          ? (isEn ? 'Archived' : '已归档')
          : (isEn ? 'Pending' : '待印证'),
      dot_summary: flowCoping.is_calibrated && !flowCoping.is_archived
        ? copingDotSummary(flowCoping.coping_route ?? 'seal_mediation', isEn)
        : (isEn ? 'Stress Flow Pending' : '抗压待印证'),
      is_lit: flowCoping.is_calibrated && !flowCoping.is_archived,
    },
    {
      key: 'solar_term_phase',
      short_title: isEn ? 'Term Offset' : '交节时差',
      status_label: solarPhase.offset_days === -3
        ? (isEn ? '3d Early' : '前置3天')
        : solarPhase.offset_days === 3
          ? (isEn ? '3d Late' : '滞后3天')
          : solarPhase.is_calibrated
            ? (isEn ? 'On Term' : '正节同步')
            : (isEn ? 'Default' : '正节默认'),
      dot_summary: solarPhase.offset_days === -3
        ? (isEn ? 'Feels Terms 3d Early' : '换月早3天')
        : solarPhase.offset_days === 3
          ? (isEn ? 'Settles 3d After Term' : '节后3天落定')
          : (isEn ? 'On Solar Term' : '交节正日'),
      is_lit: solarPhase.is_calibrated || solarPhase.offset_days !== 0,
    },
    {
      key: 'wealth_capture',
      short_title: isEn ? 'Wealth Mode' : '财星得失',
      status_label: wealthCalibrated
        ? (isEn ? 'Calibrated' : '已校准')
        : (isEn ? 'Pending' : '待印证'),
      dot_summary: wealthCalibrated
        ? wealthDotSummary(dominantWealthRoute, isEn)
        : (isEn ? 'Wealth Pending' : '财星待印证'),
      is_lit: wealthCalibrated,
    },
  ];

  // --- Remembered Portrait (Screen 04 Top Hero Card) ---
  const rememberedPortrait = buildRememberedPortrait({
    natal,
    primaryPalace,
    palaceCalibrated,
    flowCoping,
    solarPhase,
    wealthCalibrated,
    verifiedCount,
    isEn,
  });

  // --- Next Future Isomorphic Annual Window Teaser (Screen 05 Bottom Anchor) ---
  const futureWindowTeaser = scanNextFutureIsomorphicYear({
    natal,
    primaryPalace,
    isEn,
    now,
  });

  const provenanceYears = retroEpisodes
    .map((e) => `${e.period_key}年`)
    .slice(0, 3);
  const provenanceLine = isEn
    ? `Grounded in ${verifiedCount} verified records${provenanceYears.length > 0 ? ` (incl. ${retroEpisodes.map((e) => e.period_key).join(', ')})` : ''}`
    : verifiedCount > 0
      ? `溯源依据：综合 ${verifiedCount} 段实证记录${provenanceYears.length > 0 ? `（含 ${provenanceYears.join('、')} 前事核验）` : ''}`
      : '溯源依据：当前基于原局宾主结构推演，完成前事立盘后自动锁定实证比重';

  return {
    engine_version: CALIBRATION_ATLAS_ENGINE_VERSION,
    profile_id: params.profile.id,
    locale,
    hour_precision: natal.hourPrecision,
    has_retrodiction: hasRetrodiction,
    verified_episode_count: verifiedCount,
    pending_window_count: Math.max(0, params.pendingWindowCount ?? 0),
    remembered_portrait: rememberedPortrait,
    dimensions,
    palace_distribution: {
      title: isEn ? 'Palace & Clash Manifestation' : '宫位与逢冲落点',
      subtitle: isEn
        ? 'Where branch clashes and vault activations actually land in your life'
        : '岁运逢冲或引动库位时，最优先在你身上显影的现实领域',
      is_user_confirmed: Boolean(overrides.palace_primary_override) || hasRetrodiction,
      primary_route: primaryPalace,
      channels,
      provenance_line: sanitizeCalibrationBaziProse(provenanceLine),
      recalibrate_options: allowedPalaces.map((r) => ({
        palace_route: r,
        label: palaceRouteDisplayLabel(r, isEn),
      })),
    },
    flow_coping: flowCoping,
    solar_phase: solarPhase,
    future_window_teaser: futureWindowTeaser,
    updated_at: now.toISOString(),
  };
}

function buildFlowCopingCard(params: {
  natal: NormalizedNatalContext;
  activeEpisodes: CalibrationEpisodeRow[];
  isArchived: boolean;
  isEn: boolean;
}): AtlasFlowCopingCardDTO {
  const { natal, activeEpisodes, isArchived, isEn } = params;
  const copingCounts = new Map<CalibrationCopingRoute, number>();
  for (const ep of activeEpisodes) {
    if (!ep.coping_route || ep.outcome_state === 'diverged') continue;
    const bonus = ep.outcome_state === 'mitigated' ? 1.5 : 1.0;
    copingCounts.set(ep.coping_route, (copingCounts.get(ep.coping_route) ?? 0) + bonus);
  }

  const climateProblems = natal.zipingFacts.yongshen_basis_facts.tiaohou.climate_problems;
  const primaryClimate = climateProblems[0]?.type ?? 'cold';
  const climateZh =
    primaryClimate === 'cold'
      ? '寒凝需温 · 印星通关'
      : primaryClimate === 'heat'
        ? '炎燥需润 · 调候降压'
        : primaryClimate === 'dampness'
          ? '湿滞需疏 · 食伤泄秀'
          : '燥气需敛 · 守神蓄力';
  const climateEn =
    primaryClimate === 'cold'
      ? 'Cold Season · Resource Mediation'
      : primaryClimate === 'heat'
        ? 'Warm Chart · Cooling Buffer'
        : 'Flow & Pressure Mediation';

  const ranked = [...copingCounts.entries()].sort((a, b) => b[1] - a[1]);
  const topCoping: CalibrationCopingRoute = ranked[0]?.[0] ?? 'seal_mediation';
  const isCalibrated = (ranked[0]?.[1] ?? 0) >= 1.0;

  if (isEn) {
    const headlineByRoute: Record<CalibrationCopingRoute, string> = {
      seal_mediation: 'Written boundaries & buffer rules outperform head-on confrontation',
      output_counter: 'Breaking pressure into concrete deliverables clears bottlenecks fastest',
      peer_alliance: 'Sharing scope across trusted collaborators prevents solo burnout',
      climate_conservation: 'Protecting sleep & pacing first prevents impulsive over-commitment',
    };
    return {
      is_calibrated: isCalibrated,
      is_archived: isArchived,
      coping_route: topCoping,
      climate_tag: climateEn,
      headline: headlineByRoute[topCoping],
      mechanism_body: isArchived
        ? 'This coping pattern has been archived for your new life chapter and will fade out of future readings.'
        : 'When Seven Killings or Officer pressure peaks, channeling force through structured boundaries (Resource mediation) steadies outcomes far better than direct friction.',
      provenance_note: isCalibrated
        ? 'Distilled from your verified pressure & mitigation windows'
        : 'Derived from natal climate & mediating structure; refines as you seal windows',
    };
  }

  const headlineByRouteZh: Record<CalibrationCopingRoute, string> = {
    seal_mediation: '高压官杀入局时，先立书面边界比硬顶更能破局',
    output_counter: '遇阻卡顿时，拆出可交付的专业方案最能顺势化压',
    peer_alliance: '事务繁杂期，拉齐同侪分责比独自硬扛更稳得住阵脚',
    climate_conservation: '气机偏寒偏紧时，先收战线稳住作息，反能避开无谓暗耗',
  };

  const bodyByRouteZh: Record<CalibrationCopingRoute, string> = {
    seal_mediation: `${natal.dayMaster}${natal.dayMasterElement}日主逢官杀或外部急单催逼时，直接硬碰易伤心神；借印星通关（明确权责条款、留出缓冲周期）往往能把压力转成资历筹码。`,
    output_counter: `${natal.dayMaster}${natal.dayMasterElement}日主逢外部考核施压时，食伤制杀通路最灵——把模糊焦虑收敛成一件具体作品或技术节点，局面很快松动。`,
    peer_alliance: `原局比劫可作护卫，遇到跨部门拉扯或资源紧绷时，主动切分任务边界、引入协作者共担，能有效卸掉孤军消耗。`,
    climate_conservation: `结合原局月令寒暖调候特征，换季与高压叠加期不宜盲目扩摊，优先护持精力底盘与现金流安全垫最为顺遂。`,
  };

  return {
    is_calibrated: isCalibrated,
    is_archived: isArchived,
    coping_route: topCoping,
    climate_tag: climateZh,
    headline: headlineByRouteZh[topCoping],
    mechanism_body: isArchived
      ? '该阶段的应对经验已归档翻篇，后续日运与流月运书将按你当下的新处境重新观察归纳。'
      : sanitizeCalibrationBaziProse(bodyByRouteZh[topCoping]),
    provenance_note: isCalibrated
      ? '已由你的前事立盘与「顺势化解」回响共同印证'
      : '当前基于原局流通调候结构推演，落印满 2 次后自动定稿',
  };
}

function buildSolarPhaseCard(params: {
  activeEpisodes: CalibrationEpisodeRow[];
  overrideDays: CalibrationPhaseOffsetDays | null | undefined;
  resetAt?: string | null;
  isEn: boolean;
}): AtlasSolarPhaseCardDTO {
  const { activeEpisodes, overrideDays, resetAt, isEn } = params;

  let earlyVotes = 0;
  let lateVotes = 0;
  let onTimeVotes = 0;

  for (const ep of activeEpisodes) {
    if (ep.outcome_state === 'diverged') continue;
    if (resetAt && ep.updated_at && ep.updated_at <= resetAt) continue;
    if (ep.phase_signal_days === -3 || ep.micro_tags.includes('early_solar_term')) earlyVotes += 1;
    else if (ep.phase_signal_days === 3 || ep.micro_tags.includes('late_solar_term')) lateVotes += 1;
    else if (ep.phase_signal_days === 0) onTimeVotes += 1;
  }

  let offsetDays: CalibrationPhaseOffsetDays = 0;
  let isCalibrated = false;

  if (overrideDays === -3 || overrideDays === 0 || overrideDays === 3) {
    offsetDays = overrideDays;
    isCalibrated = true;
  } else if (earlyVotes >= 2 && earlyVotes > lateVotes) {
    offsetDays = -3;
    isCalibrated = true;
  } else if (lateVotes >= 2 && lateVotes > earlyVotes) {
    offsetDays = 3;
    isCalibrated = true;
  } else if (onTimeVotes >= 2) {
    offsetDays = 0;
    isCalibrated = true;
  }

  const stops: AtlasSolarPhaseCardDTO['stops'] = isEn
    ? [
        { offset_days: -3, short_label: '3d Early', subtitle: 'Pre-term qi arrival' },
        { offset_days: 0, short_label: 'On Term', subtitle: 'Exact solar boundary' },
        { offset_days: 3, short_label: '3d After', subtitle: 'Post-term settling' },
      ]
    : [
        { offset_days: -3, short_label: '前置 3 天', subtitle: '交节进气即显' },
        { offset_days: 0, short_label: '交节同步', subtitle: '正节当日切换' },
        { offset_days: 3, short_label: '滞后 3 天', subtitle: '余气退尽落定' },
      ];

  const selectedStopLabel =
    offsetDays === -3
      ? (isEn ? 'Manifests ~3 days before solar term' : '交节前约 3 天提前显象')
      : offsetDays === 3
        ? (isEn ? 'Settles ~3 days after solar term' : '交节后约 3 天方才落定')
        : (isEn ? 'Aligned with exact solar-term switch' : '与节气交接正日同步');

  const explanation =
    offsetDays === -3
      ? (isEn
          ? 'Your chart responds early to incoming monthly qi; key window reminders shift 3 days ahead.'
          : '你对换月进气较为敏锐，人事苗头常在交节前 2–4 天浮现；关键应期提醒已自动为你前置 3 天。')
      : offsetDays === 3
        ? (isEn
            ? 'Previous month qi lingers slightly longer on your chart; decisions settle cleanly 3 days post-term.'
            : '旧月余气在你身上延续略久，重要定案常在交节后 3 天左右水落石出；应期提示已为你顺延校准。')
        : (isEn
            ? 'Currently tracking standard solar-term boundaries; shifts automatically after 2 consistent timing seals.'
            : '当前按标准交节边界推演；日常落印中若连续 2 次出现提前或滞后体感，图谱将自动微调相位。');

  return {
    offset_days: offsetDays,
    is_calibrated: isCalibrated,
    is_default: offsetDays === 0,
    selected_stop_label: selectedStopLabel,
    explanation,
    stops,
  };
}

function buildRememberedPortrait(params: {
  natal: NormalizedNatalContext;
  primaryPalace: CalibrationPalaceRoute;
  palaceCalibrated: boolean;
  flowCoping: AtlasFlowCopingCardDTO;
  solarPhase: AtlasSolarPhaseCardDTO;
  wealthCalibrated: boolean;
  verifiedCount: number;
  isEn: boolean;
}): CalibrationAtlasDTO['remembered_portrait'] {
  const {
    natal,
    primaryPalace,
    palaceCalibrated,
    flowCoping,
    solarPhase,
    wealthCalibrated,
    verifiedCount,
    isEn,
  } = params;

  const hasCalibratedEvidence =
    verifiedCount > 0
    && (
      palaceCalibrated
      || (flowCoping.is_calibrated && !flowCoping.is_archived)
      || solarPhase.is_calibrated
      || solarPhase.offset_days !== 0
      || wealthCalibrated
    );

  if (isEn) {
    if (!hasCalibratedEvidence) {
      return {
        title: 'What ZHIZHI Remembers About You',
        narrative: `Your ${romanizeGanZhi(natal.day.ganZhi)} Day Master chart is set. Verify 3 past wave-peak years or seal matured readings so ZHIZHI learns where your chart’s energy truly lands.`,
        updated_label: 'Awaiting first verification',
      };
    }
    const outlet = palaceRouteDisplayLabel(primaryPalace, true).toLowerCase();
    const copingPart = flowCoping.is_calibrated && !flowCoping.is_archived
      ? ` Under pressure, ${flowCoping.headline.toLowerCase()}`
      : '';
    const phaseNote = solarPhase.offset_days === -3
      ? `${copingPart ? ',' : ' Monthly'} shifts tend to register ~3 days before the solar term`
      : solarPhase.offset_days === 3
        ? `${copingPart ? ', with' : ' Key'} decisions settling ~3 days after the solar term`
        : '';
    return {
      title: 'What ZHIZHI Remembers About You',
      narrative: `When major branch clashes arrive, your chart channels momentum primarily into ${outlet}.${copingPart}${phaseNote}${copingPart || phaseNote ? '.' : ''}`,
      updated_label: `${verifiedCount} verified footprints`,
    };
  }

  if (!hasCalibratedEvidence) {
    return {
      title: '知之记住的你',
      narrative: `已建立 ${natal.day.ganZhi}日底盘。花一分钟核对近十年 3 处岁运波峰，或在应期届满后落印回响，知之会逐步摸清专属于你的应事落点与破局节奏。`,
      updated_label: '等待首次立盘印证',
    };
  }

  const palaceClause: Record<CalibrationPalaceRoute, string> = {
    hour_duty_vault: '每逢岁运引动库位，动象多落在业务权责重整与独立交付上',
    career_door: '每逢岁运拨动门户，变化优先显现在职场角色换挡与团队协同边界',
    migration_outer: '每逢岁运大冲，气机往往向外显化为赛道切换、出差或外部平台迁移',
    day_base: '每逢岁运冲合，体感最先牵动自身坐基、居所环境与亲密关系节奏',
    natal_buffer: '原局自带合化缓冲，外部风浪较难直接动摇你的核心生活底盘',
  };

  const copingClause = !flowCoping.is_archived
    ? (flowCoping.coping_route === 'seal_mediation'
        ? '；高压期借书面规则立界最能稳住心神'
        : flowCoping.coping_route === 'output_counter'
          ? '；遇阻时靠拆解具体作品交付最易破局'
          : flowCoping.coping_route === 'peer_alliance'
            ? '；繁重窗口期借同侪协同分责最能避耗'
            : '；换季紧绷期先稳作息与现金流最为顺遂')
    : '';

  const phaseClause =
    solarPhase.offset_days === -3
      ? '，且换月气机常在交节前 3 天提前显象。'
      : solarPhase.offset_days === 3
        ? '，且重要定案多在交节后 3 天左右落定。'
        : '。';

  return {
    title: '知之记住的你',
    narrative: sanitizeCalibrationBaziProse(`${palaceClause[primaryPalace]}${copingClause}${phaseClause}`),
    updated_label: `已沉淀 ${verifiedCount} 段实证足迹`,
  };
}

function scanNextFutureIsomorphicYear(params: {
  natal: NormalizedNatalContext;
  primaryPalace: CalibrationPalaceRoute;
  isEn: boolean;
  now: Date;
}): AtlasFutureWindowTeaserDTO {
  const { natal, primaryPalace, isEn, now } = params;
  const currentYear = now.getUTCFullYear();
  const targetPillar =
    primaryPalace === 'hour_duty_vault' && natal.time
      ? natal.time
      : primaryPalace === 'day_base'
        ? natal.day
        : primaryPalace === 'migration_outer'
          ? natal.year
          : natal.month;

  let chosenYear = currentYear + 1;
  let chosenGz = ganZhiForSolarYear(chosenYear);
  let bestScore = -1;
  let matchedMechZh = '岁运交接换挡引动';
  let matchedMechEn = 'Structural cycle shift';

  for (let yr = currentYear + 1; yr <= currentYear + 5; yr += 1) {
    const gz = ganZhiForSolarYear(yr);
    const gzEn = romanizeGanZhi(gz);
    const br = gz[1] || '未';
    const brEn = romanizeStemOrBranch(br);
    const targetBrEn = romanizeStemOrBranch(targetPillar.branch);
    let sc = 0;
    let mechZh = `${gz}年气机流转`;
    let mechEn = `${gzEn} annual interaction`;

    if (branchesClash(br, targetPillar.branch)) {
      sc = 40;
      mechZh = STORAGE_BRANCHES.has(targetPillar.branch)
        ? `${br}${targetPillar.branch}相冲再动${targetPillar.branch}库`
        : `${br}${targetPillar.branch}相冲引动主通道`;
      mechEn = `${brEn}-${targetBrEn} clash reactivating your primary outlet`;
    } else if (branchesPunish(br, targetPillar.branch)) {
      sc = 32;
      mechZh = STORAGE_BRANCHES.has(targetPillar.branch)
        ? `${br}${targetPillar.branch}相刑引动${targetPillar.branch}库`
        : `${br}${targetPillar.branch}相刑触动关键宫位`;
      mechEn = `${brEn}-${targetBrEn} friction awakening key palace`;
    } else if (
      [natal.day.branch, natal.month.branch, ...(natal.time ? [natal.time.branch] : [])].some((nb) =>
        branchesClash(br, nb),
      )
    ) {
      sc = 25;
      mechZh = `${gz}年岁支逢冲换挡`;
      mechEn = `${gzEn} branch clash transition`;
    }

    if (sc > bestScore) {
      bestScore = sc;
      chosenYear = yr;
      chosenGz = gz;
      matchedMechZh = mechZh;
      matchedMechEn = mechEn;
    }
  }

  const outletZh = palaceRouteDisplayLabel(primaryPalace, false);
  const outletEn = palaceRouteDisplayLabel(primaryPalace, true);
  const chosenGzEn = romanizeGanZhi(chosenGz);

  return {
    target_year: chosenYear,
    gan_zhi: chosenGz,
    eyebrow: isEn ? 'Next Isomorphic Shift Window' : '下一处同类换挡窗口预告',
    title: isEn
      ? `${chosenYear} (${chosenGzEn}) · ${matchedMechEn}`
      : sanitizeCalibrationBaziProse(`${chosenYear} ${chosenGz}年 · ${matchedMechZh}`),
    summary: isEn
      ? `Based on your calibrated ${outletEn.toLowerCase()} pattern, ZHIZHI will pre-anchor boundary & timing reminders ahead of ${chosenYear}.`
      : sanitizeCalibrationBaziProse(
          `按你已校准的「${outletZh}」应事规律，进入 ${chosenYear} ${chosenGz}年前后将再次迎来同类换挡窗口，届时流年与运书会提前为你布防。`,
        ),
    matched_mechanism: isEn ? matchedMechEn : sanitizeCalibrationBaziProse(matchedMechZh),
  };
}

// ============================================================
// 4. Screen 02 Calibration Reveal & Current-Month Bridge Builder
// ============================================================

export function buildCalibrationReveal(params: {
  natal: NormalizedNatalContext;
  atlas: CalibrationAtlasDTO;
  peaks: ScoredPastYearCandidate[];
  episodes: CalibrationEpisodeRow[];
  locale: SupportedLocale;
  now: Date;
}): CalibrationRevealDTO {
  const { natal, atlas, peaks, episodes, locale, now } = params;
  const isEn = locale === 'en';
  const retroEpisodes = episodes.filter((e) => e.source_kind === 'retrodiction_peak' && !e.is_archived);
  const latestPeakYear = retroEpisodes[0]?.period_key || String(peaks[peaks.length - 1]?.year || now.getUTCFullYear() - 1);

  const traits: CalibrationRevealTraitDTO[] = [
    {
      dimension_key: 'palace_clash',
      title: isEn ? 'Primary Clash Outlet' : '逢冲主落点',
      conclusion: atlas.palace_distribution.channels[0]?.label || (isEn ? 'Career & Scope' : '职责边界与事业门户'),
      provenance_label: isEn
        ? `Basis: ${latestPeakYear} wave-peak verification`
        : `依据：${latestPeakYear}年岁运波峰实证核验`,
      strength: atlas.palace_distribution.channels[0]?.weight ?? 0.84,
      is_calibrated: atlas.dimensions[0]?.is_lit ?? true,
    },
    {
      dimension_key: 'pressure_flow',
      title: isEn ? 'Pressure Resolution Path' : '官杀流通破局',
      conclusion: atlas.flow_coping.headline,
      provenance_label: isEn
        ? `Basis: ${atlas.flow_coping.climate_tag}`
        : `依据：${atlas.flow_coping.climate_tag}`,
      strength: atlas.flow_coping.is_calibrated ? 0.78 : 0.58,
      is_calibrated: atlas.dimensions[1]?.is_lit ?? false,
    },
    {
      dimension_key: 'solar_term_phase',
      title: isEn ? 'Solar-Term Phase Rhythm' : '节气进气相位',
      conclusion: atlas.solar_phase.selected_stop_label,
      provenance_label: isEn
        ? 'Refines continuously via window seals'
        : '依据：节气交接窗口追踪校准',
      strength: atlas.solar_phase.is_calibrated ? 0.74 : 0.5,
      is_calibrated: atlas.dimensions[2]?.is_lit ?? false,
    },
    {
      dimension_key: 'wealth_capture',
      title: isEn ? 'Resource & Risk Tendency' : '财星得失取向',
      conclusion: atlas.dimensions[3]?.is_lit
        ? atlas.dimensions[3].dot_summary
        : (isEn ? 'Prioritize budget guardrails during host clashes' : '主位动摇期优先守住预算边界与交付回款'),
      provenance_label: atlas.dimensions[3]?.is_lit
        ? (isEn ? 'Basis: Verified wealth episodes' : '依据：过往财帛窗口实证')
        : (isEn ? 'Awaiting upcoming wealth window seal' : '待后续财帛应期落印深化'),
      strength: atlas.dimensions[3]?.is_lit ? 0.76 : 0.42,
      is_calibrated: atlas.dimensions[3]?.is_lit ?? false,
    },
  ];

  const currentMonthBridge = resolveCurrentMonthBridge(natal, atlas, isEn, now);

  const shareSummary = isEn
    ? `ZHIZHI Chart Atlas · ${romanizeGanZhi(natal.day.ganZhi)} Day Master · Primary Outlet: ${traits[0].conclusion}`
    : `知之命盘图谱 · ${natal.day.ganZhi}日主 · 主显影通道：${traits[0].conclusion}`;

  return {
    eyebrow: isEn ? 'YOUR CHART ATLAS · INITIAL EDITION' : '你的命盘图谱 · 初定稿',
    headline: isEn
      ? 'Past footprints aligned—future readings now speak to your real outlet'
      : '前事脉络已立住，后续推演将循着你的真实落点展开',
    share_card_summary: shareSummary,
    traits,
    current_month_bridge: currentMonthBridge,
  };
}

function resolveDynamicSolarMonthFallback(ymd: string): {
  baziYear: number;
  monthGz: string;
  rangeLabel: string;
} {
  const [yStr, mStr, dStr] = ymd.split('-');
  const y = Number(yStr) || 2026;
  const m = Number(mStr) || 12;
  const d = Number(dStr) || 8;
  try {
    const lunar = Solar.fromYmdHms(y, m, d, 12, 0, 0).getLunar();
    const monthGz = String(lunar.getMonthInGanZhiExact());
    const yearGz = String(lunar.getYearInGanZhiExact());
    const baziYear = (m === 1 || (m === 2 && yearGz !== ganZhiForSolarYear(y))) ? y - 1 : y;

    const baseMs = Date.UTC(y, m - 1, d, 12, 0, 0);
    let startYmd = ymd;
    for (let back = 1; back <= 35; back += 1) {
      const dt = new Date(baseMs - back * 86400_000);
      const candLunar = Solar.fromYmdHms(
        dt.getUTCFullYear(),
        dt.getUTCMonth() + 1,
        dt.getUTCDate(),
        12,
        0,
        0,
      ).getLunar();
      if (String(candLunar.getMonthInGanZhiExact()) !== monthGz) break;
      startYmd = dt.toISOString().slice(0, 10);
    }
    let endYmd = ymd;
    for (let fwd = 1; fwd <= 35; fwd += 1) {
      const dt = new Date(baseMs + fwd * 86400_000);
      const candLunar = Solar.fromYmdHms(
        dt.getUTCFullYear(),
        dt.getUTCMonth() + 1,
        dt.getUTCDate(),
        12,
        0,
        0,
      ).getLunar();
      endYmd = dt.toISOString().slice(0, 10);
      if (String(candLunar.getMonthInGanZhiExact()) !== monthGz) break;
    }

    return {
      baziYear,
      monthGz,
      rangeLabel: `${startYmd.slice(5).replace('-', '.')} — ${endYmd.slice(5).replace('-', '.')}`,
    };
  } catch {
    return {
      baziYear: y,
      monthGz: ganZhiForSolarYear(y),
      rangeLabel: '',
    };
  }
}

function resolveCurrentMonthBridge(
  natal: NormalizedNatalContext,
  atlas: CalibrationAtlasDTO,
  isEn: boolean,
  now: Date,
): CurrentMonthBridgeDTO {
  const ymd = formatShanghaiYmd(now);
  let activeMonth: MonthlyLuckData | null = null;
  let activeAnnual: AnnualLuckData | null = null;

  for (const cycle of natal.majorCycles) {
    for (const annual of cycle.annualLuck || []) {
      for (const monthly of annual.monthlyLuck || []) {
        if (monthly.startDate && monthly.endDate && ymd >= monthly.startDate && ymd < monthly.endDate) {
          activeMonth = monthly;
          activeAnnual = annual;
          break;
        }
      }
      if (activeMonth) break;
    }
    if (activeMonth) break;
  }

  const fallback = activeMonth ? null : resolveDynamicSolarMonthFallback(ymd);
  const monthGz = activeMonth?.ganZhi || fallback?.monthGz || '甲子';
  const yearNum = activeAnnual?.year || fallback?.baziYear || getShanghaiYear(now);
  const liuyueKey = `${yearNum}-${monthGz}`;
  const rangeLabel = activeMonth?.startDate && activeMonth?.endDate
    ? `${activeMonth.startDate.slice(5).replace('-', '.')} — ${activeMonth.endDate.slice(5).replace('-', '.')}`
    : (fallback?.rangeLabel ?? '');

  const primaryLabel = atlas.palace_distribution.channels[0]?.label || (isEn ? 'your primary outlet' : '主显影通道');
  const monthGzEn = romanizeGanZhi(monthGz);

  if (isEn) {
    return {
      liuyue_key: liuyueKey,
      month_gan_zhi: monthGz,
      solar_range_label: rangeLabel,
      eyebrow: `ACTIVE WINDOW THIS MONTH · ${monthGzEn.toUpperCase()} MONTH`,
      headline: `This ${monthGzEn} month reactivates ${primaryLabel.toLowerCase()}`,
      body: 'Your calibrated palace outlet and pressure coping rule have been synced so this month’s guidance targets the right arena.',
      sync_targets_line: `Synced to: Today’s Judgment · ${monthGzEn} Monthly Fortune · Follow-up Memory`,
      matched_bazi_tags: [`liuyue:${monthGz}`, `primary_palace:${atlas.palace_distribution.primary_route}`],
    };
  }

  return {
    liuyue_key: liuyueKey,
    month_gan_zhi: monthGz,
    solar_range_label: rangeLabel,
    eyebrow: `本月重逢同类窗口 · ${monthGz}月`,
    headline: sanitizeCalibrationBaziProse(`眼下${monthGz}月气机正触动「${primaryLabel}」，恰可借刚立住的规律先一步布防`),
    body: sanitizeCalibrationBaziProse(
      `知之已将你的逢冲主落点与抗压破局方式写入底盘上下文，本月何处宜进、何处宜立界已按你的个体脉络收束。`,
    ),
    sync_targets_line: `已同步至：今日判断 · ${monthGz}月流月运书 · 深度追问记忆`,
    matched_bazi_tags: [`liuyue:${monthGz}`, `primary_palace:${atlas.palace_distribution.primary_route}`],
  };
}

// ============================================================
// 5. Screen 03 Zero-Typing 2×2 Micro-Tags & Screen 06 Memory Echo
// ============================================================

export function buildWindowSealMicroTags(
  sourceKind: CalibrationSourceKind,
  baziTags: string[],
  locale: SupportedLocale = DEFAULT_LOCALE,
): WindowSealMicroTagDTO[] {
  const isEn = locale === 'en';
  const joined = baziTags.join(' ').toLowerCase();
  const isWealth = joined.includes('wealth') || joined.includes('财') || joined.includes('vault');
  const isRelationship = sourceKind === 'synastry_window' || joined.includes('love') || joined.includes('day_base') || joined.includes('配偶');

  if (isRelationship) {
    return [
      {
        tag_id: 'clear_spoken_boundary',
        label: isEn ? 'Spoke needs clearly' : '坦诚说清边界',
        implies_coping: 'seal_mediation',
      },
      {
        tag_id: 'early_solar_term',
        label: isEn ? 'Felt before term shift' : '换月前已显象',
        implies_phase_days: -3,
      },
      {
        tag_id: 'tone_softened',
        label: isEn ? 'Tension softened fast' : '对方态度缓和',
        implies_coping: 'climate_conservation',
      },
      {
        tag_id: 'shared_rhythm_shift',
        label: isEn ? 'Landed on daily routine' : '落在日常分工',
      },
    ];
  }

  if (isWealth) {
    return [
      {
        tag_id: 'budget_line_held',
        label: isEn ? 'Held budget guardrail' : '守住了预算红线',
        implies_wealth: 'host_leakage_guard',
        implies_coping: 'seal_mediation',
      },
      {
        tag_id: 'early_solar_term',
        label: isEn ? 'Showed up 3d early' : '换月前已显象',
        implies_phase_days: -3,
      },
      {
        tag_id: 'deliverable_payout',
        label: isEn ? 'Tied to project delivery' : '随项目交付兑现',
        implies_wealth: 'skill_monetization',
      },
      {
        tag_id: 'unexpected_outflow',
        label: isEn ? 'Landed on extra expense' : '落在人情或垫付',
        implies_wealth: 'host_leakage_guard',
      },
    ];
  }

  return [
    {
      tag_id: 'written_boundary',
      label: isEn ? 'Used written boundary' : '靠书面边界稳住',
      implies_coping: 'seal_mediation',
    },
    {
      tag_id: 'early_solar_term',
      label: isEn ? 'Showed up before term' : '换月前已显象',
      implies_phase_days: -3,
    },
    {
      tag_id: 'split_deliverable',
      label: isEn ? 'Split into small steps' : '拆解交付破局',
      implies_coping: 'output_counter',
    },
    {
      tag_id: 'late_solar_term',
      label: isEn ? 'Settled after term' : '交节后才落定',
      implies_phase_days: 3,
    },
  ];
}

export function inferRoutesFromMicroTags(microTags: string[]): {
  copingRoute: CalibrationCopingRoute | null;
  wealthRoute: CalibrationWealthRoute | null;
  phaseSignalDays: CalibrationPhaseOffsetDays | null;
} {
  let copingRoute: CalibrationCopingRoute | null = null;
  let wealthRoute: CalibrationWealthRoute | null = null;
  let phaseSignalDays: CalibrationPhaseOffsetDays | null = null;

  for (const tag of microTags) {
    if (tag === 'written_boundary' || tag === 'clear_spoken_boundary' || tag === 'budget_line_held') {
      copingRoute = copingRoute ?? 'seal_mediation';
    } else if (tag === 'split_deliverable') {
      copingRoute = copingRoute ?? 'output_counter';
    } else if (tag === 'tone_softened') {
      copingRoute = copingRoute ?? 'climate_conservation';
    }

    if (tag === 'budget_line_held' || tag === 'unexpected_outflow') {
      wealthRoute = wealthRoute ?? 'host_leakage_guard';
    } else if (tag === 'deliverable_payout') {
      wealthRoute = wealthRoute ?? 'skill_monetization';
    }

    if (tag === 'early_solar_term') phaseSignalDays = -3;
    else if (tag === 'late_solar_term' && phaseSignalDays === null) phaseSignalDays = 3;
  }

  return { copingRoute, wealthRoute, phaseSignalDays };
}

export function inferPalaceRouteFromBaziTags(
  baziTags: string[],
  microTags: string[],
  hourPrecision: 'known' | 'unknown',
): CalibrationPalaceRoute | null {
  for (const tag of baziTags) {
    if (tag.startsWith('palace_route:')) {
      const candidate = tag.slice('palace_route:'.length) as CalibrationPalaceRoute;
      if (candidate === 'hour_duty_vault') {
        return hourPrecision === 'known' ? 'hour_duty_vault' : 'career_door';
      }
      if (
        candidate === 'career_door'
        || candidate === 'migration_outer'
        || candidate === 'day_base'
        || candidate === 'natal_buffer'
      ) {
        return candidate;
      }
    }
  }
  if (microTags.includes('shared_rhythm_shift') || microTags.includes('clear_spoken_boundary')) {
    return 'day_base';
  }
  const tagSet = new Set(baziTags.map((t) => t.trim()));
  const joined = baziTags.join(' ');
  if (
    tagSet.has('palace:hour')
    || tagSet.has('natal:pillar:hour')
    || tagSet.has('natal:pillar:time')
  ) {
    return hourPrecision === 'known' ? 'hour_duty_vault' : 'career_door';
  }
  if (
    tagSet.has('palace:day')
    || tagSet.has('natal:pillar:day')
    || tagSet.has('domain:love')
    || joined.includes('day_base')
  ) {
    return 'day_base';
  }
  if (
    tagSet.has('palace:month')
    || tagSet.has('natal:pillar:month')
    || tagSet.has('domain:career')
  ) {
    return 'career_door';
  }
  if (tagSet.has('palace:year') || tagSet.has('natal:pillar:year')) {
    return 'migration_outer';
  }
  return null;
}

export function buildMemoryEchoFromEpisode(
  episode: CalibrationEpisodeRow,
  locale: SupportedLocale = DEFAULT_LOCALE,
): CalibrationMemoryEchoDTO {
  const isEn = locale === 'en';
  const outletLabel = episode.palace_route
    ? palaceRouteDisplayLabel(episode.palace_route, isEn)
    : (isEn ? 'similar chart window' : '同类气机窗口');
  const localizedPeriodLabel = localizePeriodLabelForDisplay(
    episode.period_label,
    episode.period_key,
    isEn,
  );

  const mechanismLabel = isEn
    ? `Echo from ${localizedPeriodLabel}`
    : `图谱记忆回响 · ${localizedPeriodLabel}`;

  let summaryText: string;
  if (isEn) {
    summaryText = episode.outcome_state === 'mitigated'
      ? `In ${localizedPeriodLabel}, a matching stem-branch trigger was smoothly defused by setting early boundaries around ${outletLabel.toLowerCase()}.`
      : `In ${localizedPeriodLabel}, this same mechanism manifested directly through ${outletLabel.toLowerCase()}.`;
  } else {
    summaryText = episode.outcome_state === 'mitigated'
      ? `上次逢同类干支引动（${localizedPeriodLabel}），你曾借提前立界顺势化解了波动，本次可沿用同一节奏从容应对。`
      : `上次逢同类干支引动（${localizedPeriodLabel}），动象实际落在了「${outletLabel}」，本次推演已循此通道为你收束重点。`;
  }

  return {
    episode_id: episode.id,
    period_label: localizedPeriodLabel,
    mechanism_label: sanitizeCalibrationBaziProse(mechanismLabel),
    summary_text: sanitizeCalibrationBaziProse(summaryText),
    user_note_excerpt: episode.user_note ? sanitizeCalibrationBaziProse(episode.user_note) : null,
    outcome_state: episode.outcome_state,
  };
}

export function buildLearnedReceiptText(
  outcome: CalibrationOutcomeState,
  microTags: string[],
  locale: SupportedLocale = DEFAULT_LOCALE,
): string {
  const isEn = locale === 'en';
  const inferred = inferRoutesFromMicroTags(microTags);
  if (isEn) {
    if (outcome === 'mitigated') {
      return 'Added to Stress Flow Atlas: proactive mitigation confirmed as an effective breaker.';
    }
    if (outcome === 'diverged') {
      return 'Logged quietly: single divergence buffered; Atlas shifts only after 2 consistent signals.';
    }
    if (inferred.phaseSignalDays === -3) {
      return 'Updated Chart Atlas: reinforced early solar-term sensitivity & primary outlet.';
    }
    return 'Added to Chart Atlas: verified manifestation strengthens future isomorphic readings.';
  }

  if (outcome === 'mitigated') {
    return '已收入高压应对图谱：提前立界顺势化解已记为你的有效破局方式';
  }
  if (outcome === 'diverged') {
    return '已记入校准缓冲：单次走向不同不会贸然翻盘，累计两次一致信号后再微调图谱';
  }
  if (inferred.phaseSignalDays === -3) {
    return '已更新命盘图谱：同步强化应事主通道与交节前显象体感';
  }
  return '已收入命盘图谱：本次应验将作为后续同类干支窗口的实证参照';
}

/**
 * Projects calibrated Atlas traits into `bazi_profiles.daily_fortune_context.zhizhi_understanding`
 * (strictly respecting `MAX_TAG_COUNT = 8` and `MAX_TAG_LENGTH = 80` in `dailyFortuneUserContext.ts`)
 * so Daily Fortune, Recommendations, Medium/Large Details, Monthly Fortune, and Synastry consume them seamlessly!
 */
export function projectAtlasToZhizhiUnderstanding(
  atlas: CalibrationAtlasDTO,
  existingContext?: DailyFortuneProfileContext,
): DailyFortuneProfileContext {
  const prev = existingContext?.zhizhi_understanding;
  const primaryLabel = palaceRouteDisplayLabel(atlas.palace_distribution.primary_route, false);

  const currentFocus: string[] = [];
  if (atlas.dimensions[0]?.is_lit) {
    currentFocus.push(sanitizeCalibrationBaziProse(`逢冲引动优先关注：${primaryLabel}`).slice(0, 78));
  }
  if (atlas.dimensions[3]?.is_lit) {
    const rawDot = atlas.dimensions[3].dot_summary;
    const canonicalWealthSummary =
      rawDot === 'Skill Payout' || rawDot === '食伤兑现稳'
        ? '食伤兑现稳'
        : rawDot === 'Partner Window' || rawDot === '外合抓窗口'
          ? '外合抓窗口'
          : '主位防暗耗';
    currentFocus.push(sanitizeCalibrationBaziProse(`财帛窗口重点：${canonicalWealthSummary}`).slice(0, 78));
  }
  for (const oldTag of prev?.current_focus ?? []) {
    if (
      !oldTag.startsWith('逢冲引动优先关注：')
      && !oldTag.startsWith('财帛窗口重点：')
      && /[a-zA-Z]/.test(oldTag) === false
      && currentFocus.length < 6
    ) {
      currentFocus.push(oldTag.slice(0, 78));
    }
  }

  const headlineZhByCoping: Record<CalibrationCopingRoute, string> = {
    seal_mediation: '高压官杀入局时，先立书面边界比硬顶更能破局',
    output_counter: '遇阻卡顿时，拆出可交付的专业方案最能顺势化压',
    peer_alliance: '事务繁杂期，拉齐同侪分责比独自硬扛更稳得住阵脚',
    climate_conservation: '气机偏寒偏紧时，先收战线稳住作息，反能避开无谓暗耗',
  };

  const behaviorSignals: string[] = [];
  if (atlas.flow_coping.is_calibrated && !atlas.flow_coping.is_archived) {
    const copingHeadlineZh = headlineZhByCoping[atlas.flow_coping.coping_route ?? 'seal_mediation'];
    behaviorSignals.push(sanitizeCalibrationBaziProse(`实证有效破局：${copingHeadlineZh}`).slice(0, 78));
  }
  if (atlas.solar_phase.offset_days !== 0) {
    const stopLabelZh =
      atlas.solar_phase.offset_days === -3
        ? '交节前约 3 天提前显象'
        : '交节后约 3 天方才落定';
    behaviorSignals.push(sanitizeCalibrationBaziProse(`节气体感相位：${stopLabelZh}`).slice(0, 78));
  }

  const expressionPreferences = [...new Set([
    '具体直给、落到现实处境，不堆砌玄虚术语',
    ...(prev?.expression_preferences ?? []).filter((t) => !/[a-zA-Z]{4,}/.test(t)),
  ])].slice(0, 6);

  const nextFocus = [...new Set(currentFocus)].slice(0, 6);
  const nextSignals = [...new Set(behaviorSignals)].slice(0, 6);
  const sameAsPrev =
    prev?.snapshot_version === CALIBRATION_ATLAS_ENGINE_VERSION
    && JSON.stringify(prev.current_focus ?? []) === JSON.stringify(nextFocus)
    && JSON.stringify(prev.expression_preferences ?? []) === JSON.stringify(expressionPreferences)
    && JSON.stringify(prev.behavior_signals ?? []) === JSON.stringify(nextSignals);

  return {
    ...(existingContext ?? {}),
    zhizhi_understanding: {
      snapshot_version: CALIBRATION_ATLAS_ENGINE_VERSION,
      current_focus: nextFocus,
      expression_preferences: expressionPreferences,
      behavior_signals: nextSignals,
      updated_at: sameAsPrev && prev?.updated_at ? prev.updated_at : atlas.updated_at,
    },
  };
}

export function summarizeRealityContextForHeader(
  profile: BaziProfile,
  user: User | null,
  verifiedCount: number,
  locale: SupportedLocale = DEFAULT_LOCALE,
): string {
  const isEn = locale === 'en';
  const ctx = buildDailyFortuneUserContext(profile, user);
  const rawOccupation = ctx.declared.work_study.occupation;
  const usableOccupation =
    rawOccupation && (!isEn || !/[\u3400-\u9fff]/.test(rawOccupation))
      ? rawOccupation
      : null;
  const roleRaw =
    usableOccupation
    || mapWorkStatusDisplay(ctx.declared.work_study.career_status || ctx.declared.work_study.study_status, isEn)
    || mapLifeStageDisplay(ctx.declared.life_stage.primary, isEn);

  if (isEn) {
    const prefix = roleRaw ? `${roleRaw} · ` : '';
    return verifiedCount > 0
      ? `${prefix}${verifiedCount} verified footprints`
      : `${prefix}Context active`;
  }

  const prefix = roleRaw ? `${roleRaw} · ` : '当前处境 · ';
  return verifiedCount > 0
    ? `${prefix}已融入 ${verifiedCount} 段印证`
    : `${prefix}待落印校准`;
}

// ============================================================
// Display Helpers
// ============================================================

function palaceRouteDisplayLabel(route: CalibrationPalaceRoute, isEn: boolean): string {
  if (isEn) {
    switch (route) {
      case 'hour_duty_vault': return 'Project Scope & Independent Output';
      case 'career_door': return 'Career Role & Team Structure';
      case 'migration_outer': return 'Relocation & External Platform';
      case 'day_base': return 'Home Base & Close Relationships';
      case 'natal_buffer': return 'Natal Mediation & Steady Buffer';
    }
  }
  switch (route) {
    case 'hour_duty_vault': return '业务权责与核心交付（时库主位）';
    case 'career_door': return '职场门户与协作角色（月令门户）';
    case 'migration_outer': return '跨城换场与外部赛道（年柱迁移）';
    case 'day_base': return '居所坐基与亲密关系（日支主位）';
    case 'natal_buffer': return '原局通关缓冲（内部平稳过渡）';
  }
}

function palaceRouteEvidenceNote(route: CalibrationPalaceRoute, calibrated: boolean, isEn: boolean): string {
  if (isEn) {
    return calibrated ? 'Confirmed across past wave-peak footprints' : 'Projected from natal palace structure';
  }
  if (!calibrated) return '基于原局宾主结构初判，核对前事后锁定';
  switch (route) {
    case 'hour_duty_vault': return '过往冲动库位时，多体现为接手重任与产出重构';
    case 'career_door': return '过往拨动门户时，多体现为岗位职责与汇报线更替';
    case 'migration_outer': return '过往岁运逢冲时，多体现为换城、出差或换平台';
    case 'day_base': return '过往岁运触及主位时，多牵动居所搬迁与伴侣默契';
    case 'natal_buffer': return '原局合绊通关有力，外部波动较少伤及核心节奏';
  }
}

function palaceRouteSecondaryNote(route: CalibrationPalaceRoute, isEn: boolean): string {
  if (isEn) return 'Occasional secondary ripple during compound timing';
  switch (route) {
    case 'hour_duty_vault': return '复合交战年份偶见交付节奏加快';
    case 'career_door': return '偶随外部业务调整伴随协作磨合';
    case 'migration_outer': return '偶伴随短期差旅或外部合作接触';
    case 'day_base': return '高压期偶需兼顾家宅作息与情绪留白';
    case 'natal_buffer': return '温和流月里具备自我缓冲余地';
  }
}

function palaceDotSummary(route: CalibrationPalaceRoute, calibrated: boolean, isEn: boolean): string {
  if (!calibrated) return isEn ? 'Outlet Pending' : '落点待校';
  if (isEn) {
    switch (route) {
      case 'hour_duty_vault': return 'Vault → Scope';
      case 'career_door': return 'Door → Career';
      case 'migration_outer': return 'Clash → Move';
      case 'day_base': return 'Base → Home/Bond';
      case 'natal_buffer': return 'Natal Buffer';
    }
  }
  switch (route) {
    case 'hour_duty_vault': return '时库应职责';
    case 'career_door': return '门户应事业';
    case 'migration_outer': return '逢冲应迁移';
    case 'day_base': return '坐基应关系';
    case 'natal_buffer': return '原局自带缓冲';
  }
}

function copingDotSummary(route: CalibrationCopingRoute, isEn: boolean): string {
  if (isEn) {
    switch (route) {
      case 'seal_mediation': return 'Clear Boundaries';
      case 'output_counter': return 'Ship Deliverables';
      case 'peer_alliance': return 'Shared Scope';
      case 'climate_conservation': return 'Pace & Conserve';
    }
  }
  switch (route) {
    case 'seal_mediation': return '官杀宜立界';
    case 'output_counter': return '食伤宜交付';
    case 'peer_alliance': return '比劫宜协同';
    case 'climate_conservation': return '调候宜守神';
  }
}

function resolveDominantWealthRoute(episodes: CalibrationEpisodeRow[]): CalibrationWealthRoute {
  const counts = new Map<CalibrationWealthRoute, number>();
  for (const ep of episodes) {
    if (!ep.wealth_route || ep.outcome_state === 'diverged') continue;
    counts.set(ep.wealth_route, (counts.get(ep.wealth_route) ?? 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return sorted[0]?.[0] ?? 'host_leakage_guard';
}

function wealthDotSummary(route: CalibrationWealthRoute, isEn: boolean): string {
  if (isEn) {
    switch (route) {
      case 'skill_monetization': return 'Skill Payout';
      case 'guest_capture': return 'Partner Window';
      case 'host_leakage_guard': return 'Guard Outflow';
    }
  }
  switch (route) {
    case 'skill_monetization': return '食伤兑现稳';
    case 'guest_capture': return '外合抓窗口';
    case 'host_leakage_guard': return '主位防暗耗';
  }
}

function mapWorkStatusDisplay(raw: string | null | undefined, isEn: boolean): string | null {
  if (!raw) return null;
  const table: Record<string, [string, string]> = {
    employee: ['职场在职', 'In-house Role'],
    freelance: ['自由职业', 'Independent'],
    founder: ['创业主理', 'Founder'],
    job_seeking: ['求职换挡', 'In Transition'],
    student: ['在校研学', 'In Study'],
  };
  const hit = table[raw.trim().toLowerCase()];
  return hit ? (isEn ? hit[1] : hit[0]) : null;
}

function mapLifeStageDisplay(raw: string | null | undefined, isEn: boolean): string | null {
  if (!raw) return null;
  const table: Record<string, [string, string]> = {
    early_career: ['起步探索期', 'Early Career'],
    rising_responsibility: ['扛事进阶期', 'Growing Scope'],
    transition_reset: ['换挡重整期', 'Chapter Reset'],
    steady_cultivation: ['深耕守成期', 'Steady Chapter'],
  };
  const hit = table[raw.trim().toLowerCase()];
  return hit ? (isEn ? hit[1] : hit[0]) : null;
}
