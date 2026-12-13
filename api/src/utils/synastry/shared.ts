import type { BaziProfile } from '../../models/BaziProfile';
import type {
  SynastryElementKey,
  SynastryElementZh,
  SynastryHiddenStemFact,
  SynastryHourPrecision,
  SynastryObservedPillar,
  SynastryPillarPosition,
  SynastryPrecisionDisclosureDetail,
  SynastryPrecisionMode,
} from '../../models/Synastry';
import {
  buildHiddenStemData,
  calculateNaYin,
  ensureChartLuckMetadata,
  GAN_WUXING,
  PillarData,
  WUXING_CONTROLS,
  WUXING_ELEMENTS,
  ZHI_HIDDEN_STEMS,
  ZHI_WUXING,
} from '../baziCalculator';
import { TEN_GOD_GLOSSARY } from '../baziGlossary';
import { hasCjkCharacters, type SupportedLocale } from '../locale';

export const STEMS_ORDER = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'] as const;
export const BRANCHES_ORDER = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'] as const;

export const ELEMENT_ZH_TO_KEY: Readonly<Record<SynastryElementZh, SynastryElementKey>> = {
  木: 'wood',
  火: 'fire',
  土: 'earth',
  金: 'metal',
  水: 'water',
};

export const ELEMENT_KEY_TO_ZH: Readonly<Record<SynastryElementKey, SynastryElementZh>> = {
  wood: '木',
  fire: '火',
  earth: '土',
  metal: '金',
  water: '水',
};

export const ELEMENT_ZH_TO_EN: Readonly<Record<SynastryElementZh, string>> = {
  木: 'Wood',
  火: 'Fire',
  土: 'Earth',
  金: 'Metal',
  水: 'Water',
};

export const ELEMENT_KEY_TO_EN: Readonly<Record<SynastryElementKey, string>> = {
  wood: 'Wood',
  fire: 'Fire',
  earth: 'Earth',
  metal: 'Metal',
  water: 'Water',
};

export const WUXING_GENERATES: Readonly<Record<SynastryElementZh, SynastryElementZh>> = {
  木: '火',
  火: '土',
  土: '金',
  金: '水',
  水: '木',
};

export const WUXING_GENERATED_BY: Readonly<Record<SynastryElementZh, SynastryElementZh>> = {
  木: '水',
  火: '木',
  土: '火',
  金: '土',
  水: '金',
};

export const WUXING_CONTROLLED_BY: Readonly<Record<SynastryElementZh, SynastryElementZh>> = {
  木: '金',
  火: '水',
  土: '木',
  金: '火',
  水: '土',
};

export const GAN_YIN_YANG: Readonly<Record<string, boolean>> = {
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

export const PILLAR_INDEX_BY_POS: Readonly<Record<SynastryPillarPosition, number>> = {
  year: 0,
  month: 1,
  day: 2,
  hour: 3,
};

export const PILLAR_LABEL_ZH: Readonly<Record<SynastryPillarPosition, string>> = {
  year: '年柱',
  month: '月柱',
  day: '日柱',
  hour: '时柱',
};

export const PILLAR_LABEL_EN: Readonly<Record<SynastryPillarPosition, string>> = {
  year: 'Year',
  month: 'Month',
  day: 'Day',
  hour: 'Hour',
};

export const GAN_ZHI_ROMAN: Readonly<Record<string, string>> = {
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

export function isSynastryElementZh(value: unknown): value is SynastryElementZh {
  return typeof value === 'string' && (WUXING_ELEMENTS as readonly string[]).includes(value);
}

export function toSynastryElementZh(value: string | undefined | null, fallback: SynastryElementZh = '土'): SynastryElementZh {
  if (value && isSynastryElementZh(value)) {
    return value;
  }
  return fallback;
}

export function stemElementZh(stem: string): SynastryElementZh {
  return toSynastryElementZh(GAN_WUXING[stem], '土');
}

export function branchElementZh(branch: string): SynastryElementZh {
  return toSynastryElementZh(ZHI_WUXING[branch], '土');
}

export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function romanizeChar(ch: string): string {
  return GAN_ZHI_ROMAN[ch] || ch;
}

export function romanizeGanZhi(ganZhi: string): string {
  if (!ganZhi) return '';
  if (ganZhi.length === 2) {
    return `${romanizeChar(ganZhi[0])}-${romanizeChar(ganZhi[1])}`;
  }
  return [...ganZhi].map((ch) => romanizeChar(ch)).join('-');
}

export function formatDayMaster(stem: string, locale: SupportedLocale): string {
  const el = stemElementZh(stem);
  if (locale === 'en') {
    const polarity = GAN_YIN_YANG[stem] ? 'Yang' : 'Yin';
    return `${polarity} ${ELEMENT_ZH_TO_EN[el]} (${romanizeChar(stem)})`;
  }
  return `${stem}${el}`;
}

export function computeTenGod(dayMaster: string, targetStem: string): string {
  const dmEl = GAN_WUXING[dayMaster];
  const targetEl = GAN_WUXING[targetStem];
  if (!dmEl || !targetEl) return '';
  const samePolarity = Boolean(GAN_YIN_YANG[dayMaster]) === Boolean(GAN_YIN_YANG[targetStem]);

  if (dmEl === targetEl) {
    return samePolarity ? '比肩' : '劫财';
  }
  if (WUXING_GENERATES[dmEl as SynastryElementZh] === targetEl) {
    return samePolarity ? '食神' : '伤官';
  }
  if (WUXING_CONTROLS[dmEl] === targetEl) {
    return samePolarity ? '偏财' : '正财';
  }
  if (WUXING_CONTROLS[targetEl] === dmEl) {
    return samePolarity ? '七杀' : '正官';
  }
  if (WUXING_GENERATES[targetEl as SynastryElementZh] === dmEl) {
    return samePolarity ? '偏印' : '正印';
  }
  return '';
}

export function tenGodToEn(tenGod: string): string {
  if (tenGod === '日主') return 'Day Master';
  if (tenGod === '偏印') return 'Indirect Resource';
  if (tenGod === '正印') return 'Direct Resource';
  const entry = TEN_GOD_GLOSSARY[tenGod];
  if (entry?.enShort) return entry.enShort;
  return tenGod || '';
}

export type TenGodGroup = 'peer' | 'output' | 'wealth' | 'officer' | 'resource';

export function tenGodToGroup(tenGod: string): TenGodGroup {
  if (tenGod === '比肩' || tenGod === '劫财' || tenGod === '日主') return 'peer';
  if (tenGod === '食神' || tenGod === '伤官') return 'output';
  if (tenGod === '正财' || tenGod === '偏财') return 'wealth';
  if (tenGod === '正官' || tenGod === '七杀') return 'officer';
  return 'resource';
}

export function elementForTenGodGroup(
  dayMasterElement: SynastryElementZh,
  group: TenGodGroup,
): SynastryElementZh {
  switch (group) {
    case 'peer':
      return dayMasterElement;
    case 'output':
      return WUXING_GENERATES[dayMasterElement];
    case 'wealth':
      return toSynastryElementZh(WUXING_CONTROLS[dayMasterElement], dayMasterElement);
    case 'officer':
      return WUXING_CONTROLLED_BY[dayMasterElement];
    case 'resource':
      return WUXING_GENERATED_BY[dayMasterElement];
  }
}

/**
 * Canonical single source of truth for birth hour precision (Contract §0.1 #3 & §1.7).
 * NEVER trusts `full_chart.time` noon fallback when `birth_hour` or `bazi_hour_*` is absent.
 */
export function detectKnownBirthHour(profile: BaziProfile, chart: any): boolean {
  if (profile.birth_hour === null || profile.birth_hour === undefined) {
    return false;
  }
  if (!profile.bazi_hour_stem || !profile.bazi_hour_branch) {
    return false;
  }
  if (profile.calculation_metadata?.hour_precision === 'unknown') {
    return false;
  }
  if (chart?.calculationInfo?.hourPrecision === 'unknown') {
    return false;
  }
  const timePillar = chart?.time ?? chart?.hour;
  return Boolean(timePillar?.stem && timePillar?.branch);
}

/**
 * Pure equivalent of `projectChartToActualNatalPillars(chart, includeHour)`.
 * Strips synthetic noon fallback `time`/`hour` cleanly when birth hour is unknown.
 */
export function projectActualNatalChart(chart: any, includeHour: boolean): any {
  if (!chart || typeof chart !== 'object') return {};
  if (includeHour) {
    return { ...chart };
  }
  const {
    time: _internalFallbackTime,
    hour: _internalFallbackHour,
    weightedWuxing: _syntheticWeighted,
    ...actualChart
  } = chart;
  return actualChart;
}

/**
 * Ensures we always have a safe deep-enough clone with normalized luck metadata
 * and valid year/month/day/(time) pillars.
 */
export function resolveNormalizedChartForProfile(profile: BaziProfile, chartOverride?: any): any {
  const source = chartOverride ?? profile.full_chart;
  const clone: any = source ? JSON.parse(JSON.stringify(source)) : {};

  const fallbackDayMaster = String(
    clone.dayMaster || profile.day_master || clone.day?.stem || profile.bazi_day_stem || '',
  ).trim();

  const ensurePillar = (
    key: 'year' | 'month' | 'day' | 'time',
    stemFallback?: string | null,
    branchFallback?: string | null,
  ) => {
    const existing: Partial<PillarData> | undefined = clone[key];
    const stem = String(existing?.stem || stemFallback || '').trim();
    const branch = String(existing?.branch || branchFallback || '').trim();
    if (!stem || !branch) return;
    const dm = fallbackDayMaster || (key === 'day' ? stem : '');
    const hidden = Array.isArray(existing?.hiddenStems) && existing!.hiddenStems!.length > 0
      ? existing!.hiddenStems!
      : buildHiddenStemData(dm, branch);
    clone[key] = {
      ...existing,
      name: existing?.name || (key === 'year' ? '年柱' : key === 'month' ? '月柱' : key === 'day' ? '日柱' : '时柱'),
      ganZhi: existing?.ganZhi || `${stem}${branch}`,
      stem,
      branch,
      stemElement: existing?.stemElement || GAN_WUXING[stem] || '',
      branchElement: existing?.branchElement || ZHI_WUXING[branch] || '',
      tenGod: existing?.tenGod || (key === 'day' ? '日主' : computeTenGod(dm, stem)),
      hiddenStems: hidden,
      naYin: existing?.naYin || calculateNaYin(`${stem}${branch}`),
    };
  };

  ensurePillar('year', profile.bazi_year_stem, profile.bazi_year_branch);
  ensurePillar('month', profile.bazi_month_stem, profile.bazi_month_branch);
  ensurePillar('day', profile.bazi_day_stem, profile.bazi_day_branch);
  if (profile.birth_hour != null && profile.bazi_hour_stem && profile.bazi_hour_branch) {
    ensurePillar('time', profile.bazi_hour_stem, profile.bazi_hour_branch);
  }

  if (!clone.dayMaster && fallbackDayMaster) {
    clone.dayMaster = fallbackDayMaster;
  }
  if (!clone.dayMasterElement && clone.dayMaster) {
    clone.dayMasterElement = GAN_WUXING[clone.dayMaster] || '';
  }

  return ensureChartLuckMetadata(clone, clone.dayMaster);
}

/**
 * Extracts sanitized natal pillars (3 or 4) strictly stripping `lifecycle` and `self_sitting`.
 */
export function extractObservedPillars(
  actualChart: any,
  dayMaster: string,
  hasKnownHour: boolean,
): SynastryObservedPillar[] {
  const defs: Array<{ chartKey: 'year' | 'month' | 'day' | 'time'; position: SynastryPillarPosition }> = [
    { chartKey: 'year', position: 'year' },
    { chartKey: 'month', position: 'month' },
    { chartKey: 'day', position: 'day' },
    ...(hasKnownHour ? [{ chartKey: 'time' as const, position: 'hour' as const }] : []),
  ];

  const pillars: SynastryObservedPillar[] = [];
  for (const { chartKey, position } of defs) {
    const raw = actualChart?.[chartKey];
    const stem = String(raw?.stem || '').trim();
    const branch = String(raw?.branch || '').trim();
    if (!stem || !branch) {
      throw new Error(`Missing required natal pillar "${position}" for synastry calculation`);
    }

    const canonicalStems = ZHI_HIDDEN_STEMS[branch] || [];
    const hiddenRaw = canonicalStems.length > 0
      ? canonicalStems
      : (Array.isArray(raw?.hiddenStems) ? raw.hiddenStems.map((h: any) => String(h.stem || '')) : []);

    const hiddenStems: SynastryHiddenStemFact[] = hiddenRaw
      .filter(Boolean)
      .map((hStem: string, idx: number) => ({
        stem: hStem,
        ten_god: computeTenGod(dayMaster, hStem),
        element: stemElementZh(hStem),
        qi_level: idx === 0 ? 'main' : idx === 1 ? 'middle' : 'residual',
      }));

    pillars.push({
      position,
      index: PILLAR_INDEX_BY_POS[position],
      stem,
      branch,
      gan_zhi: `${stem}${branch}`,
      stem_element: stemElementZh(stem),
      branch_element: branchElementZh(branch),
      natal_ten_god: position === 'day' ? '日主' : computeTenGod(dayMaster, stem),
      hidden_stems: hiddenStems,
      na_yin: String(raw?.naYin || calculateNaYin(`${stem}${branch}`) || ''),
    });
  }

  return pillars;
}

export function buildPrecisionDisclosure(
  selfPrecision: SynastryHourPrecision,
  partnerPrecision: SynastryHourPrecision,
): SynastryPrecisionDisclosureDetail {
  const mode: SynastryPrecisionMode =
    selfPrecision === 'known' && partnerPrecision === 'known'
      ? 'full_8_pillar'
      : selfPrecision === 'unknown' && partnerPrecision === 'unknown'
        ? 'six_pillar_both_unknown'
        : 'mixed_7_pillar';

  if (mode === 'full_8_pillar') {
    return {
      mode,
      self_hour_precision: selfPrecision,
      partner_hour_precision: partnerPrecision,
      badge_text_zh: '双方四柱完整推演',
      badge_text_en: 'Full 4-Pillar analysis for both charts',
      affected_areas_zh: [],
      affected_areas_en: [],
    };
  }

  if (mode === 'six_pillar_both_unknown') {
    return {
      mode,
      self_hour_precision: selfPrecision,
      partner_hour_precision: partnerPrecision,
      badge_text_zh: '双方时辰未填 · 按三柱推演',
      badge_text_en: 'Birth hours omitted · 3-Pillar analysis',
      affected_areas_zh: [
        '晚年归宿与深层私密习惯细节（双方时柱归宿宫未计入）',
        '极端从格/专旺格的终局判定保留审慎留白',
        '双方大运交接年份存在换运边界近似',
      ],
      affected_areas_en: [
        'Long-term private habits and late-life alignment (both Hour Pillars omitted)',
        'Extreme follow-pattern classifications remain conservatively bounded',
        'Both 10-year luck cycle transition boundaries are approximate',
      ],
    };
  }

  const unknownWhoZh = partnerPrecision === 'unknown' ? '对方' : '本人';
  const unknownWhoEn = partnerPrecision === 'unknown' ? "Partner's" : 'Your';

  return {
    mode,
    self_hour_precision: selfPrecision,
    partner_hour_precision: partnerPrecision,
    badge_text_zh: '时辰未填 · 按三柱推演',
    badge_text_en: 'Birth hour omitted · 3-Pillar analysis',
    affected_areas_zh: [
      '晚年归宿与深层私密习惯细节（时柱归宿宫未计入）',
      '极端从格/专旺格的终局判定保留审慎留白',
      `${unknownWhoZh}大运交接年份存在换运边界近似`,
    ],
    affected_areas_en: [
      'Long-term private habits and late-life alignment (Hour Pillar omitted)',
      'Extreme follow-pattern classifications remain conservatively bounded',
      `${unknownWhoEn} 10-year luck cycle transition boundary is approximate`,
    ],
  };
}

export function sanitizeShortTag(name: string, fallback: string): string {
  const trimmed = (name || '').trim();
  if (!trimmed) return fallback;
  return trimmed.length <= 4 ? trimmed : trimmed.slice(0, 4);
}

/**
 * Returns an ASCII/English-safe name for English prose & tags so real users
 * with Chinese archive names (e.g. "周屿", "林") never leak CJK into `locale: 'en'` copy.
 */
export function englishSafeDisplayName(name: string, fallback: string): string {
  const trimmed = (name || '').trim();
  if (!trimmed || hasCjkCharacters(trimmed)) {
    return fallback;
  }
  return trimmed;
}
