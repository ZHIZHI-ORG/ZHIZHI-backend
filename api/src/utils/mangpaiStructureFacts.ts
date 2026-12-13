import {
  GAN_WUXING,
  HiddenStemData,
  PillarData,
  WUXING_CONTROLS,
  ZHI_HIDDEN_STEMS,
  ZHI_WUXING,
} from './baziCalculator';
import {
  BRANCH_CLASHES,
  BRANCH_HARMS,
  BRANCH_SIX_COMBINATIONS,
  BRANCH_THREE_HARMONIES,
  STEM_COMBINATIONS,
} from './ganZhiRelationRules';
import type { ZipingStructureFactsResult } from './zipingStructureFacts';
import {
  MANGPAI_STRUCTURE_FACTS_VERSION,
  MangpaiBladeAndPeerPeakFacts,
  MangpaiClashHarmonySwitchFact,
  MangpaiIncomingTenGodFact,
  MangpaiLianTiFact,
  MangpaiPalaceImpactTag,
  MangpaiPillarMechanicsFacts,
  MangpaiPillarUnitModifierFact,
  MangpaiSeatedTenGodFact,
  MangpaiStemFiveCombinationFact,
  MangpaiStructureFacts,
  MangpaiVirtualFloatingFact,
  MangpaiWorkVectorFact,
  MonthlyFortuneNatalPillarFact,
  MonthlyFortuneTimingPillarFact,
  MonthlyGuestPalace,
  MonthlyHostPalace,
  MonthlyNatalPillarPosition,
  MonthlySanitizedZipingFacts,
  MonthlyTenGodCategory,
  ZiPingMangPaiArbitrationSummary,
  ZiPingMangPaiQuadrant,
} from '../models/MonthlyFortune';

/**
 * Canonical Yang-Ren (阳刃/羊刃) branches ONLY for the 5 Yang Heavenly Stems,
 * aligned 1:1 with `zipingStructureFacts.ts`.
 * Five Yin stems NEVER have Yang-Ren and NEVER use tomb branches (辰戌丑未).
 */
export const YANG_REN_BRANCH_BY_YANG_STEM: Readonly<Record<string, string>> = {
  甲: '卯',
  丙: '午',
  戊: '午',
  庚: '酉',
  壬: '子',
};

/**
 * Five Yin Heavenly Stems use their Jie-Cai peak growth/corner branches (寅巳申亥),
 * never tomb branches (辰戌丑未) and never labeled as Yang-Ren.
 */
export const YIN_JIE_CAI_PEAK_BRANCH_BY_YIN_STEM: Readonly<Record<string, string>> = {
  乙: '寅',
  丁: '巳',
  己: '巳',
  辛: '申',
  癸: '亥',
};

/**
 * Canonical Lu (禄支) branches for all 10 Heavenly Stems.
 */
export const LU_BRANCH_BY_STEM: Readonly<Record<string, string>> = {
  甲: '寅',
  乙: '卯',
  丙: '巳',
  丁: '午',
  戊: '巳',
  己: '午',
  庚: '申',
  辛: '酉',
  壬: '亥',
  癸: '子',
};

const WUXING_GENERATES: Readonly<Record<string, string>> = {
  木: '火',
  火: '土',
  土: '金',
  金: '水',
  水: '木',
};

const GAN_YIN_YANG: Readonly<Record<string, boolean>> = {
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

const HIDDEN_COMBINATION_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['寅', '丑'],
  ['午', '亥'],
  ['卯', '申'],
];

type LayerSource = 'year' | 'month' | 'day' | 'hour' | 'dayun' | 'liunian' | 'liuyue';

const SOURCE_LABELS: Readonly<Record<LayerSource, string>> = {
  year: '年柱宾位',
  month: '月柱宾位',
  day: '日柱主位',
  hour: '时柱主位',
  dayun: '大运',
  liunian: '流年',
  liuyue: '流月',
};

export interface MangpaiPillarLike {
  stem?: string | null;
  branch?: string | null;
  ganZhi?: string;
  gan_zhi?: string;
  tenGod?: string | null;
  ten_god?: string | null;
  tenGodTop?: string | null;
  ten_god_top?: string | null;
  hiddenStems?: Array<HiddenStemData | { stem: string; ten_god?: string; tenGod?: string; element: string }>;
  hidden_stems?: Array<{ stem: string; ten_god: string; element: string }>;
}

export interface MangpaiStructureInput {
  dayMaster: string;
  hourPrecision?: 'known' | 'unknown';
  year: PillarData | MonthlyFortuneNatalPillarFact | MangpaiPillarLike;
  month: PillarData | MonthlyFortuneNatalPillarFact | MangpaiPillarLike;
  day: PillarData | MonthlyFortuneNatalPillarFact | MangpaiPillarLike;
  /** Omitted or null when birth hour is unknown. Accepts either `hour` or `time`. */
  hour?: PillarData | MonthlyFortuneNatalPillarFact | MangpaiPillarLike | null;
  time?: PillarData | MonthlyFortuneNatalPillarFact | MangpaiPillarLike | null;
  dayun?: MonthlyFortuneTimingPillarFact | MangpaiPillarLike | null;
  liunian: MonthlyFortuneTimingPillarFact | MangpaiPillarLike;
  liuyue: MonthlyFortuneTimingPillarFact | MangpaiPillarLike;
  zipingStructureFacts?: ZipingStructureFactsResult | MonthlySanitizedZipingFacts | null;
}

interface NormalizedLayerPillar {
  source: LayerSource;
  ganZhi: string;
  stem: string;
  branch: string;
  stemElement: string;
  branchElement: string;
  tenGodStem: string;
  hiddenStems: Array<{
    stem: string;
    tenGod: string;
    element: string;
  }>;
}

export function buildMangpaiStructureFacts(
  input: MangpaiStructureInput,
): MangpaiStructureFacts {
  const dayMaster = (input.dayMaster || input.day?.stem || '').trim();
  const rawHour = input.hour ?? input.time ?? null;
  const hasKnownHour = input.hourPrecision
    ? input.hourPrecision === 'known' && Boolean(rawHour?.stem && rawHour?.branch)
    : Boolean(rawHour?.stem && rawHour?.branch);
  const hourPrecision: 'known' | 'unknown' = hasKnownHour ? 'known' : 'unknown';

  const year = normalizeLayerPillar('year', input.year, dayMaster)!;
  const month = normalizeLayerPillar('month', input.month, dayMaster)!;
  const day = normalizeLayerPillar('day', input.day, dayMaster)!;
  const hour = hasKnownHour && rawHour ? normalizeLayerPillar('hour', rawHour, dayMaster) : null;

  const dayun = normalizeTimingLayerPillar('dayun', input.dayun, dayMaster);
  const liunian = normalizeTimingLayerPillar('liunian', input.liunian, dayMaster)!;
  const liuyue = normalizeTimingLayerPillar('liuyue', input.liuyue, dayMaster)!;

  const natalPillars: NormalizedLayerPillar[] = [
    year,
    month,
    day,
    ...(hour ? [hour] : []),
  ];
  const hostPillars: NormalizedLayerPillar[] = [
    day,
    ...(hour ? [hour] : []),
  ];
  const guestNatalPillars: NormalizedLayerPillar[] = [year, month];
  const timingPillars: NormalizedLayerPillar[] = [
    ...(dayun ? [dayun] : []),
    liunian,
    liuyue,
  ];
  const allActivePillars: NormalizedLayerPillar[] = [
    ...natalPillars,
    ...timingPillars,
  ];

  const observedPillars: MonthlyNatalPillarPosition[] = hasKnownHour
    ? ['year', 'month', 'day', 'hour']
    : ['year', 'month', 'day'];
  const hostPalaces: MonthlyHostPalace[] = hasKnownHour ? ['day', 'hour'] : ['day'];
  const guestPalaces: MonthlyGuestPalace[] = ['year', 'month'];

  const hostSeatedTenGods = collectHostSeatedTenGods(hostPillars);
  const guestIncomingTenGods = collectGuestIncomingTenGods([
    ...guestNatalPillars,
    ...timingPillars,
  ]);

  const bladeAndPeerPeak = buildBladeAndPeerPeakFacts(
    dayMaster,
    allActivePillars,
    liuyue,
  );

  const pillarMechanics = buildPillarMechanics(
    dayMaster,
    natalPillars,
    hostPillars,
    dayun,
    liunian,
    liuyue,
  );

  const { workVectors, antiInversionTriggered } = buildWorkVectors({
    dayMaster,
    hostPillars,
    guestNatalPillars,
    dayun,
    liunian,
    liuyue,
    hostSeatedTenGods,
    guestIncomingTenGods,
    pillarMechanics,
    bladeAndPeerPeak,
  });

  const arbitrationSummary = buildArbitrationSummary({
    dayMaster,
    month,
    liunian,
    liuyue,
    zipingFacts: input.zipingStructureFacts ?? null,
    workVectors,
    pillarMechanics,
    bladeAndPeerPeak,
  });

  return {
    method_version: MANGPAI_STRUCTURE_FACTS_VERSION,
    hour_precision: hourPrecision,
    observed_pillars: observedPillars,
    host_palaces: hostPalaces,
    guest_palaces: guestPalaces,
    host_seated_ten_gods: hostSeatedTenGods,
    guest_incoming_ten_gods: guestIncomingTenGods,
    anti_inversion_guard_triggered: antiInversionTriggered,
    blade_and_peer_peak: bladeAndPeerPeak,
    pillar_mechanics: pillarMechanics,
    work_vectors: workVectors,
    arbitration_summary: arbitrationSummary,
  };
}

function normalizeLayerPillar(
  source: LayerSource,
  raw: MangpaiPillarLike | null | undefined,
  dayMaster: string,
): NormalizedLayerPillar | null {
  if (!raw) return null;
  const rawGanZhi = (raw.ganZhi || raw.gan_zhi || '').trim();
  if (rawGanZhi === '童限') return null;
  const stem = (raw.stem || rawGanZhi[0] || '').trim();
  const branch = (raw.branch || rawGanZhi[1] || '').trim();
  if (!stem || !branch) return null;

  const rawHidden = raw.hiddenStems || raw.hidden_stems || [];
  const hiddenStems = rawHidden.length > 0
    ? rawHidden.map((item: any) => {
        const hStem = String(item.stem || '').trim();
        return {
          stem: hStem,
          tenGod: String(item.tenGod || item.ten_god || computeTenGod(dayMaster, hStem)),
          element: String(item.element || GAN_WUXING[hStem] || ''),
        };
      })
    : (ZHI_HIDDEN_STEMS[branch] || []).map((hStem) => ({
        stem: hStem,
        tenGod: computeTenGod(dayMaster, hStem),
        element: GAN_WUXING[hStem] || '',
      }));

  const tenGodStem = source === 'day'
    ? '日主'
    : String(
        raw.tenGod
          || raw.ten_god
          || raw.tenGodTop
          || raw.ten_god_top
          || computeTenGod(dayMaster, stem),
      );

  return {
    source,
    ganZhi: `${stem}${branch}`,
    stem,
    branch,
    stemElement: GAN_WUXING[stem] || '',
    branchElement: ZHI_WUXING[branch] || '',
    tenGodStem,
    hiddenStems,
  };
}

function normalizeTimingLayerPillar(
  source: 'dayun' | 'liunian' | 'liuyue',
  raw: MangpaiPillarLike | null | undefined,
  dayMaster: string,
): NormalizedLayerPillar | null {
  if (!raw) return null;
  const gz = (raw.ganZhi || raw.gan_zhi || '').trim();
  if (gz === '童限') return null;
  return normalizeLayerPillar(source, raw, dayMaster);
}

function collectHostSeatedTenGods(
  hostPillars: NormalizedLayerPillar[],
): MangpaiSeatedTenGodFact[] {
  const results: MangpaiSeatedTenGodFact[] = [];

  for (const pillar of hostPillars) {
    const palace = pillar.source as MonthlyHostPalace;
    if (palace === 'hour' && pillar.tenGodStem && pillar.tenGodStem !== '日主') {
      const category = classifyTenGodCategory(pillar.tenGodStem);
      if (category) {
        results.push({
          palace,
          part: 'stem',
          stem: pillar.stem,
          branch: pillar.branch,
          ten_god: pillar.tenGodStem,
          element: pillar.stemElement,
          category,
        });
      }
    }

    pillar.hiddenStems.forEach((hidden, index) => {
      const category = classifyTenGodCategory(hidden.tenGod);
      if (!category) return;
      results.push({
        palace,
        part: index === 0 ? 'branch_main_qi' : 'branch_hidden',
        stem: hidden.stem,
        branch: pillar.branch,
        ten_god: hidden.tenGod,
        element: hidden.element,
        category,
      });
    });
  }

  return results;
}

function collectGuestIncomingTenGods(
  guestAndTimingPillars: NormalizedLayerPillar[],
): MangpaiIncomingTenGodFact[] {
  const results: MangpaiIncomingTenGodFact[] = [];

  for (const pillar of guestAndTimingPillars) {
    const source = pillar.source as MangpaiIncomingTenGodFact['source'];
    if (pillar.tenGodStem && pillar.tenGodStem !== '日主') {
      const stemCategory = classifyTenGodCategory(pillar.tenGodStem);
      if (stemCategory) {
        results.push({
          source,
          part: 'stem',
          stem: pillar.stem,
          branch: pillar.branch,
          ten_god: pillar.tenGodStem,
          element: pillar.stemElement,
          category: stemCategory,
        });
      }
    }

    pillar.hiddenStems.forEach((hidden, index) => {
      const category = classifyTenGodCategory(hidden.tenGod);
      if (!category) return;
      results.push({
        source,
        part: index === 0 ? 'branch_main_qi' : 'branch_hidden',
        stem: hidden.stem,
        branch: pillar.branch,
        ten_god: hidden.tenGod,
        element: hidden.element,
        category,
      });
    });
  }

  return results;
}

function buildBladeAndPeerPeakFacts(
  dayMaster: string,
  allPillars: NormalizedLayerPillar[],
  liuyue: NormalizedLayerPillar,
): MangpaiBladeAndPeerPeakFacts {
  const isYang = Boolean(GAN_YIN_YANG[dayMaster]);
  const luBranch = LU_BRANCH_BY_STEM[dayMaster] || '';
  const yangRenBranch = isYang ? (YANG_REN_BRANCH_BY_YANG_STEM[dayMaster] || null) : null;
  const jieCaiPeakBranch = !isYang ? (YIN_JIE_CAI_PEAK_BRANCH_BY_YIN_STEM[dayMaster] || null) : null;

  const luPresentIn = allPillars
    .filter((p) => p.branch === luBranch)
    .map((p) => p.source);
  const yangRenPresentIn = yangRenBranch
    ? allPillars.filter((p) => p.branch === yangRenBranch).map((p) => p.source)
    : [];
  const jieCaiPeakPresentIn = jieCaiPeakBranch
    ? allPillars.filter((p) => p.branch === jieCaiPeakBranch).map((p) => p.source)
    : [];

  const liuyueTriggersYangRenClash = Boolean(
    yangRenBranch
      && yangRenPresentIn.some((src) => src !== 'liuyue')
      && areBranchesClashing(liuyue.branch, yangRenBranch),
  );
  const liuyueTriggersLuClashOrPierce = Boolean(
    luBranch
      && luPresentIn.some((src) => src !== 'liuyue')
      && (areBranchesClashing(liuyue.branch, luBranch) || areBranchesPiercing(liuyue.branch, luBranch)),
  );

  const evidence: string[] = [];
  if (luBranch) {
    evidence.push(
      luPresentIn.length > 0
        ? `日主${dayMaster}禄支在${luBranch}，见于${luPresentIn.map((s) => SOURCE_LABELS[s]).join('、')}`
        : `日主${dayMaster}禄支在${luBranch}（当前各柱未见）`,
    );
  }
  if (isYang && yangRenBranch) {
    evidence.push(
      yangRenPresentIn.length > 0
        ? `阳干${dayMaster}阳刃位在${yangRenBranch}，见于${yangRenPresentIn.map((s) => SOURCE_LABELS[s]).join('、')}`
        : `阳干${dayMaster}阳刃位在${yangRenBranch}（当前各柱未见）`,
    );
  } else if (!isYang && jieCaiPeakBranch) {
    evidence.push(
      jieCaiPeakPresentIn.length > 0
        ? `阴干${dayMaster}不设阳刃，劫财旺支在${jieCaiPeakBranch}，见于${jieCaiPeakPresentIn.map((s) => SOURCE_LABELS[s]).join('、')}`
        : `阴干${dayMaster}不设阳刃，劫财旺支在${jieCaiPeakBranch}（当前各柱未见）`,
    );
  }
  if (liuyueTriggersYangRenClash) {
    evidence.push(`流月${liuyue.branch}冲动阳刃${yangRenBranch}，竞争与突发消耗加剧`);
  }
  if (liuyueTriggersLuClashOrPierce) {
    evidence.push(`流月${liuyue.branch}冲穿日主禄支${luBranch}，精力与随身根基承压`);
  }

  return {
    day_master: dayMaster,
    is_yang_day_master: isYang,
    lu_branch: luBranch,
    yang_ren_branch: yangRenBranch,
    jie_cai_peak_branch: jieCaiPeakBranch,
    lu_present_in: luPresentIn,
    yang_ren_present_in: yangRenPresentIn,
    jie_cai_peak_present_in: jieCaiPeakPresentIn,
    liuyue_triggers_yang_ren_clash: liuyueTriggersYangRenClash,
    liuyue_triggers_lu_clash_or_pierce: liuyueTriggersLuClashOrPierce,
    evidence,
  };
}

function buildPillarMechanics(
  dayMaster: string,
  natalPillars: NormalizedLayerPillar[],
  hostPillars: NormalizedLayerPillar[],
  dayun: NormalizedLayerPillar | null,
  liunian: NormalizedLayerPillar,
  liuyue: NormalizedLayerPillar,
): MangpaiPillarMechanicsFacts {
  const cappedByStem: MangpaiPillarUnitModifierFact[] = [];
  const undercutByBranch: MangpaiPillarUnitModifierFact[] = [];
  const virtualFloating: MangpaiVirtualFloatingFact[] = [];
  const lianTi: MangpaiLianTiFact[] = [];
  const stemFiveCombinations: MangpaiStemFiveCombinationFact[] = [];
  const clashHarmonySwitches: MangpaiClashHarmonySwitchFact[] = [];

  const allPillars: NormalizedLayerPillar[] = [
    ...natalPillars,
    ...(dayun ? [dayun] : []),
    liunian,
    liuyue,
  ];
  const dayElement = GAN_WUXING[dayMaster] || '';

  // 1 & 2 & 4: Capped by stem (盖头), Undercut by branch (截脚), Lian-Ti (连体护根)
  for (const pillar of allPillars) {
    const branchMainTenGod = pillar.hiddenStems[0]?.tenGod || '';
    if (WUXING_CONTROLS[pillar.stemElement] === pillar.branchElement) {
      cappedByStem.push({
        source: pillar.source,
        gan_zhi: pillar.ganZhi,
        stem: pillar.stem,
        branch: pillar.branch,
        stem_element: pillar.stemElement,
        branch_element: pillar.branchElement,
        ten_god_stem: pillar.tenGodStem,
        ten_god_branch_main: branchMainTenGod,
        mechanic: 'capped_by_stem',
        summary: `${SOURCE_LABELS[pillar.source]}${pillar.ganZhi}天干${pillar.stem}(${pillar.tenGodStem})盖头克地支${pillar.branch}(${branchMainTenGod})，支中实气受抑难显`,
      });
    } else if (WUXING_CONTROLS[pillar.branchElement] === pillar.stemElement) {
      undercutByBranch.push({
        source: pillar.source,
        gan_zhi: pillar.ganZhi,
        stem: pillar.stem,
        branch: pillar.branch,
        stem_element: pillar.stemElement,
        branch_element: pillar.branchElement,
        ten_god_stem: pillar.tenGodStem,
        ten_god_branch_main: branchMainTenGod,
        mechanic: 'undercut_by_branch',
        summary: `${SOURCE_LABELS[pillar.source]}${pillar.ganZhi}地支${pillar.branch}(${branchMainTenGod})截脚克天干${pillar.stem}(${pillar.tenGodStem})，表层发力底气受掣`,
      });
    } else if (pillar.stemElement && pillar.stemElement === pillar.branchElement) {
      const protectsHostRoot = pillar.source === 'day'
        || pillar.source === 'hour'
        || pillar.stemElement === dayElement
        || WUXING_GENERATES[pillar.stemElement] === dayElement;
      lianTi.push({
        source: pillar.source,
        gan_zhi: pillar.ganZhi,
        stem: pillar.stem,
        branch: pillar.branch,
        relation_mode: 'same_element_pillar',
        protects_host_root: protectsHostRoot,
        summary: `${SOURCE_LABELS[pillar.source]}${pillar.ganZhi}干支一气连体，${pillar.stemElement}气专聚${protectsHostRoot ? '并护持主位根气' : ''}`,
      });
    } else if (
      (pillar.source === 'day' || pillar.source === 'hour' || pillar.source === 'liuyue')
      && (
        WUXING_GENERATES[pillar.branchElement] === pillar.stemElement
        || WUXING_GENERATES[pillar.stemElement] === pillar.branchElement
      )
      && (
        pillar.branchElement === dayElement
        || WUXING_GENERATES[pillar.branchElement] === dayElement
        || pillar.stemElement === dayElement
      )
    ) {
      lianTi.push({
        source: pillar.source,
        gan_zhi: pillar.ganZhi,
        stem: pillar.stem,
        branch: pillar.branch,
        relation_mode: 'generative_root_shield',
        protects_host_root: true,
        summary: `${SOURCE_LABELS[pillar.source]}${pillar.ganZhi}干支相生连体护根，为主位提供缓冲承托`,
      });
    }
  }

  // 3: Virtual floating (虚透无根) — non-Day-Master visible stems with zero same-element hidden root in natal branches
  const natalHiddenElements = new Set(
    natalPillars.flatMap((p) => p.hiddenStems.map((h) => h.element)),
  );
  for (const pillar of allPillars) {
    if (pillar.source === 'day') continue;
    const category = classifyTenGodCategory(pillar.tenGodStem);
    if (!category) continue;
    const hasNatalRoot = natalHiddenElements.has(pillar.stemElement);
    const hasOwnSittingSupport =
      pillar.branchElement === pillar.stemElement
      || WUXING_GENERATES[pillar.branchElement] === pillar.stemElement
      || pillar.hiddenStems.some((h) => h.element === pillar.stemElement);
    if (!hasNatalRoot && !hasOwnSittingSupport) {
      virtualFloating.push({
        source: pillar.source,
        stem: pillar.stem,
        element: pillar.stemElement,
        ten_god: pillar.tenGodStem,
        category,
        summary: `${SOURCE_LABELS[pillar.source]}天干${pillar.stem}(${pillar.tenGodStem})虚透无根，外显声势大于实际落袋厚度`,
      });
    }
  }

  // 5: Stem 5-combinations (天干五合)
  for (let i = 0; i < allPillars.length; i += 1) {
    for (let j = i + 1; j < allPillars.length; j += 1) {
      const left = allPillars[i];
      const right = allPillars[j];
      const combo = STEM_COMBINATIONS.find(
        (rule) =>
          (rule.stems[0] === left.stem && rule.stems[1] === right.stem)
          || (rule.stems[0] === right.stem && rule.stems[1] === left.stem),
      );
      if (!combo) continue;
      const involvesDayMaster = left.source === 'day' || right.source === 'day';
      const involvesHost = hostPillars.some(
        (hp) => hp.source === left.source || hp.source === right.source,
      );
      const involvesLiuyue = left.source === 'liuyue' || right.source === 'liuyue';

      // Determine effect type
      const otherPillar = left.source === 'day' || left.source === 'hour' ? right : left;
      const otherCategory = classifyTenGodCategory(otherPillar.tenGodStem);
      const hostClashedByLiuyue = hostPillars.some(
        (hp) => areBranchesClashing(liuyue.branch, hp.branch) || areBranchesPiercing(liuyue.branch, hp.branch),
      );
      let effectType: MangpaiStemFiveCombinationFact['effect_type'] = 'cooperative_link';
      if (
        involvesHost
        && (otherPillar.source === 'year' || otherPillar.source === 'month' || otherPillar.source === 'dayun' || otherPillar.source === 'liunian' || otherPillar.source === 'liuyue')
        && (otherCategory === 'wealth' || otherCategory === 'officer')
        && !hostClashedByLiuyue
      ) {
        effectType = 'host_capture';
      } else if (!involvesHost && involvesLiuyue) {
        effectType = 'bind_distraction';
      }

      stemFiveCombinations.push({
        participants: [left.source, right.source],
        stems: [left.stem, right.stem],
        target_element: combo.element,
        label: combo.label,
        involves_day_master: involvesDayMaster,
        involves_host: involvesHost,
        involves_liuyue: involvesLiuyue,
        effect_type: effectType,
        summary: `${SOURCE_LABELS[left.source]}${left.stem}与${SOURCE_LABELS[right.source]}${right.stem}成${combo.label}（${effectType === 'host_capture' ? '合取入主位' : effectType === 'bind_distraction' ? '外境合绊分心' : '干支协同牵引'}）`,
      });
    }
  }

  // 6: 冲处逢合 & 合处逢冲 triggered by Liuyue against prior layers (Natal + Dayun + Liunian)
  const priorPillars: NormalizedLayerPillar[] = [
    ...natalPillars,
    ...(dayun ? [dayun] : []),
    liunian,
  ];
  for (let i = 0; i < priorPillars.length; i += 1) {
    for (let j = i + 1; j < priorPillars.length; j += 1) {
      const p1 = priorPillars[i];
      const p2 = priorPillars[j];
      const hostInvolved =
        p1.source === 'day' || p1.source === 'hour' || p2.source === 'day' || p2.source === 'hour';

      // Branch 冲处逢合: prior clash resolved/bound by liuyue six-combination or half-harmony
      if (areBranchesClashing(p1.branch, p2.branch)) {
        const combinesP1 = areBranchesSixCombining(liuyue.branch, p1.branch);
        const combinesP2 = areBranchesSixCombining(liuyue.branch, p2.branch);
        if (combinesP1 || combinesP2) {
          const boundTarget = combinesP1 ? p1 : p2;
          clashHarmonySwitches.push({
            switch_type: 'clash_resolved_by_combination',
            layer: 'branch',
            base_relation: `${SOURCE_LABELS[p1.source]}${p1.branch}与${SOURCE_LABELS[p2.source]}${p2.branch}相冲`,
            liuyue_trigger: `流月${liuyue.branch}六合${SOURCE_LABELS[boundTarget.source]}${boundTarget.branch}`,
            involved_branches_or_stems: [p1.branch, p2.branch, liuyue.branch],
            involves_host: hostInvolved,
            summary: `冲处逢合：原有${p1.branch}${p2.branch}之冲逢流月${liuyue.branch}合住${boundTarget.branch}，紧绷对峙出现缓冲转圜`,
          });
        }
      }

      // Branch 合处逢冲: prior six-combination or center half-harmony broken by liuyue clash
      if (areBranchesSixCombining(p1.branch, p2.branch) || areBranchesCenterHalfHarmony(p1.branch, p2.branch)) {
        const clashesP1 = areBranchesClashing(liuyue.branch, p1.branch);
        const clashesP2 = areBranchesClashing(liuyue.branch, p2.branch);
        if (clashesP1 || clashesP2) {
          const clashedTarget = clashesP1 ? p1 : p2;
          clashHarmonySwitches.push({
            switch_type: 'combination_broken_by_clash',
            layer: 'branch',
            base_relation: `${SOURCE_LABELS[p1.source]}${p1.branch}与${SOURCE_LABELS[p2.source]}${p2.branch}相合`,
            liuyue_trigger: `流月${liuyue.branch}冲开${SOURCE_LABELS[clashedTarget.source]}${clashedTarget.branch}`,
            involved_branches_or_stems: [p1.branch, p2.branch, liuyue.branch],
            involves_host: hostInvolved || clashedTarget.source === 'day' || clashedTarget.source === 'hour',
            summary: `合处逢冲：原有${p1.branch}${p2.branch}合作绑定逢流月${liuyue.branch}冲动${clashedTarget.branch}，既有默契或约定易生变数重组`,
          });
        }
      }

      // Stem 合处逢冲: prior stem 5-combination broken by liuyue stem control/clash
      if (areStemsFiveCombining(p1.stem, p2.stem)) {
        const clashesS1 = areStemsClashing(liuyue.stem, p1.stem);
        const clashesS2 = areStemsClashing(liuyue.stem, p2.stem);
        if (clashesS1 || clashesS2) {
          const hit = clashesS1 ? p1 : p2;
          clashHarmonySwitches.push({
            switch_type: 'combination_broken_by_clash',
            layer: 'stem',
            base_relation: `${SOURCE_LABELS[p1.source]}${p1.stem}与${SOURCE_LABELS[p2.source]}${p2.stem}五合`,
            liuyue_trigger: `流月天干${liuyue.stem}冲克${hit.stem}`,
            involved_branches_or_stems: [p1.stem, p2.stem, liuyue.stem],
            involves_host: hostInvolved,
            summary: `天干合处逢冲：流月${liuyue.stem}冲动${p1.stem}${p2.stem}之合，台面协同需防外力打断`,
          });
        }
      }
    }
  }

  return {
    capped_by_stem: cappedByStem,
    undercut_by_branch: undercutByBranch,
    virtual_floating: virtualFloating,
    lian_ti: lianTi,
    stem_five_combinations: stemFiveCombinations,
    clash_harmony_switches: clashHarmonySwitches,
  };
}

function buildWorkVectors(params: {
  dayMaster: string;
  hostPillars: NormalizedLayerPillar[];
  guestNatalPillars: NormalizedLayerPillar[];
  dayun: NormalizedLayerPillar | null;
  liunian: NormalizedLayerPillar;
  liuyue: NormalizedLayerPillar;
  hostSeatedTenGods: MangpaiSeatedTenGodFact[];
  guestIncomingTenGods: MangpaiIncomingTenGodFact[];
  pillarMechanics: MangpaiPillarMechanicsFacts;
  bladeAndPeerPeak: MangpaiBladeAndPeerPeakFacts;
}): {
  workVectors: MangpaiWorkVectorFact[];
  antiInversionTriggered: boolean;
} {
  const {
    hostPillars,
    guestNatalPillars,
    dayun,
    liunian,
    liuyue,
    hostSeatedTenGods,
    pillarMechanics,
    bladeAndPeerPeak,
  } = params;

  const vectors: MangpaiWorkVectorFact[] = [];
  let antiInversionTriggered = false;
  const shakenHostPalaces = new Set<MonthlyHostPalace>();

  // ── Rule 1 (CRITICAL ANTI-INVERSION): Check if Liuyue clashes or pierces Host palaces (day / hour)
  for (const hostPillar of hostPillars) {
    const palace = hostPillar.source as MonthlyHostPalace;
    const isClashed = areBranchesClashing(liuyue.branch, hostPillar.branch);
    const isPierced = areBranchesPiercing(liuyue.branch, hostPillar.branch);
    const isHourStemClashed =
      palace === 'hour' && areStemsClashing(liuyue.stem, hostPillar.stem);

    const seatedWealthOrOfficer = hostSeatedTenGods.filter(
      (item) =>
        item.palace === palace
        && (item.category === 'wealth' || item.category === 'officer'),
    );

    if (isClashed || isPierced) {
      shakenHostPalaces.add(palace);
      const relationWord = isClashed ? '冲' : '穿';
      const impacts: MangpaiPalaceImpactTag[] = [
        palace === 'day' ? 'spouse_palace_shaken' : 'hour_palace_shaken',
      ];

      if (seatedWealthOrOfficer.length > 0) {
        antiInversionTriggered = true;
        const hasWealth = seatedWealthOrOfficer.some((x) => x.category === 'wealth');
        const hasOfficer = seatedWealthOrOfficer.some((x) => x.category === 'officer');
        if (hasWealth) impacts.push('resource_or_wealth_drain');
        if (hasOfficer) impacts.push('career_or_role_strain');
        if (!hasWealth) impacts.push('resource_or_wealth_drain');

        const targetCategory: MonthlyTenGodCategory = hasWealth ? 'wealth' : 'officer';
        const seatedLabel = seatedWealthOrOfficer
          .map((x) => `${x.stem}${x.ten_god}`)
          .join('、');

        vectors.push({
          id: `host_${palace}_${isClashed ? 'clash' : 'pierce'}_strain`,
          classification: 'host_palace_strain_or_loss',
          target_category: targetCategory,
          host_palace: palace,
          guest_source: 'liuyue',
          mechanism: `流月${liuyue.branch}${relationWord}${SOURCE_LABELS[palace]}${hostPillar.branch}（主位坐${seatedLabel}）`,
          is_wealth_or_officer_capture: false,
          palace_impacts: uniqueTags(impacts),
          summary: `${SOURCE_LABELS[palace]}${hostPillar.branch}内坐${seatedLabel}逢流月${liuyue.branch}相${relationWord}，属主位根基动摇与破耗损耗（${palace === 'day' ? '兼见夫妻宫/亲密边界受扰' : '兼见后劲与私域承压'}），断不可作外财外官入主论`,
        });
      } else {
        vectors.push({
          id: `host_${palace}_${isClashed ? 'clash' : 'pierce'}_palace_motion`,
          classification: 'host_palace_strain_or_loss',
          target_category: 'palace',
          host_palace: palace,
          guest_source: 'liuyue',
          mechanism: `流月${liuyue.branch}${relationWord}${SOURCE_LABELS[palace]}${hostPillar.branch}`,
          is_wealth_or_officer_capture: false,
          palace_impacts: uniqueTags([...impacts, 'resource_or_wealth_drain']),
          summary: `流月${liuyue.branch}${relationWord}动${SOURCE_LABELS[palace]}${hostPillar.branch}，${palace === 'day' ? '内在节律与亲密关系宫位易起波澜' : '执行收尾与精力储备易受牵动'}`,
        });
      }
    } else if (isHourStemClashed && seatedWealthOrOfficer.some((x) => x.part === 'stem')) {
      antiInversionTriggered = true;
      shakenHostPalaces.add('hour');
      const stemItem = seatedWealthOrOfficer.find((x) => x.part === 'stem')!;
      vectors.push({
        id: 'host_hour_stem_clash_strain',
        classification: 'host_palace_strain_or_loss',
        target_category: stemItem.category,
        host_palace: 'hour',
        guest_source: 'liuyue',
        mechanism: `流月天干${liuyue.stem}冲克时干主位${hostPillar.stem}(${stemItem.ten_god})`,
        is_wealth_or_officer_capture: false,
        palace_impacts: ['hour_palace_shaken', 'resource_or_wealth_drain'],
        summary: `时柱主位透出之${hostPillar.stem}${stemItem.ten_god}受流月${liuyue.stem}正面冲克，既有成果与账面收益需防折损`,
      });
    }
  }

  // ── Rule 2: Authentic Guest -> Host Capture (合入主位 / 主位体用制化宾位财官)
  // Only evaluated on unshaken host palaces!
  const externalPillars: NormalizedLayerPillar[] = [
    ...guestNatalPillars,
    ...(dayun ? [dayun] : []),
    liunian,
    liuyue,
  ];

  // 2a. Stem 5-combinations capturing Guest/Liuyue wealth or officer into Host
  for (const combo of pillarMechanics.stem_five_combinations) {
    if (combo.effect_type !== 'host_capture') continue;
    const hostSrc = combo.participants.find((p) => p === 'day' || p === 'hour') as MonthlyHostPalace | undefined;
    const guestSrc = combo.participants.find((p) => p !== 'day' && p !== 'hour') as
      | 'year'
      | 'month'
      | 'dayun'
      | 'liunian'
      | 'liuyue'
      | undefined;
    if (!hostSrc || !guestSrc || shakenHostPalaces.has(hostSrc)) continue;
    const guestPillar = externalPillars.find((p) => p.source === guestSrc);
    const guestCategory = guestPillar ? classifyTenGodCategory(guestPillar.tenGodStem) : null;
    if (guestCategory !== 'wealth' && guestCategory !== 'officer') continue;

    vectors.push({
      id: `capture_stem_combo_${hostSrc}_${guestSrc}`,
      classification: 'guest_captured_into_host',
      target_category: guestCategory,
      host_palace: hostSrc,
      guest_source: guestSrc,
      mechanism: `${combo.label}（${SOURCE_LABELS[hostSrc]}合取${SOURCE_LABELS[guestSrc]}${guestPillar!.stem}${guestPillar!.tenGodStem}）`,
      is_wealth_or_officer_capture: true,
      palace_impacts: ['host_capture_gain'],
      summary: `${SOURCE_LABELS[hostSrc]}通过${combo.label}将${SOURCE_LABELS[guestSrc]}${guestPillar!.stem}(${guestPillar!.tenGodStem})合入主位，外在机会与资源可转化为自身实得`,
    });
  }

  // 2b. Branch combinations (六合 / 半合 / 暗合) bringing Guest/Liuyue wealth or officer into unshaken Host
  for (const hostPillar of hostPillars) {
    const palace = hostPillar.source as MonthlyHostPalace;
    if (shakenHostPalaces.has(palace)) continue;

    for (const ext of [liuyue, liunian, ...guestNatalPillars]) {
      const sixCombo = areBranchesSixCombining(hostPillar.branch, ext.branch);
      const halfHarmony = !sixCombo && areBranchesCenterHalfHarmony(hostPillar.branch, ext.branch);
      const hiddenCombo = !sixCombo && !halfHarmony && areBranchesHiddenCombining(hostPillar.branch, ext.branch);
      if (!sixCombo && !halfHarmony && !hiddenCombo) continue;
      // Ensure at least liuyue participates or activates this pair
      if (ext.source !== 'liuyue' && liuyue.branch !== hostPillar.branch && !areBranchesCenterHalfHarmony(liuyue.branch, ext.branch)) {
        continue;
      }

      const extMain = ext.hiddenStems[0];
      const extCategory = extMain ? classifyTenGodCategory(extMain.tenGod) : null;
      if (extCategory !== 'wealth' && extCategory !== 'officer') continue;

      const relName = sixCombo ? '六合' : halfHarmony ? '半合' : '暗合';
      vectors.push({
        id: `capture_branch_${relName}_${palace}_${ext.source}`,
        classification: 'guest_captured_into_host',
        target_category: extCategory,
        host_palace: palace,
        guest_source: ext.source as 'year' | 'month' | 'liunian' | 'liuyue',
        mechanism: `${SOURCE_LABELS[palace]}${hostPillar.branch}与${SOURCE_LABELS[ext.source]}${ext.branch}${relName}入主`,
        is_wealth_or_officer_capture: true,
        palace_impacts: ['host_capture_gain'],
        summary: `${SOURCE_LABELS[palace]}${hostPillar.branch}与${SOURCE_LABELS[ext.source]}${ext.branch}(${extMain.tenGod})成${relName}，宾位财官顺势联结入主位`,
      });
    }
  }

  // 2c. Host Output/Resource transforming or controlling Liuyue Wealth/Officer (食伤生财 / 食神制杀 / 官印相生)
  const unshakenHostCategories = new Set(
    hostSeatedTenGods
      .filter((item) => !shakenHostPalaces.has(item.palace))
      .map((item) => item.category),
  );
  const liuyueStemCat = classifyTenGodCategory(liuyue.tenGodStem);
  const liuyueBranchMain = liuyue.hiddenStems[0];
  const liuyueBranchCat = liuyueBranchMain ? classifyTenGodCategory(liuyueBranchMain.tenGod) : null;
  const liuyueIsCapped = pillarMechanics.capped_by_stem.some((x) => x.source === 'liuyue');
  const liuyueIsUndercut = pillarMechanics.undercut_by_branch.some((x) => x.source === 'liuyue');

  if (
    unshakenHostCategories.has('output')
    && (liuyueStemCat === 'wealth' || (!liuyueIsCapped && liuyueBranchCat === 'wealth'))
    && !shakenHostPalaces.has('day')
  ) {
    vectors.push({
      id: 'capture_host_output_generates_liuyue_wealth',
      classification: 'guest_captured_into_host',
      target_category: 'wealth',
      host_palace: hostPillars.some((p) => p.source === 'hour' && !shakenHostPalaces.has('hour')) ? 'hour' : 'day',
      guest_source: 'liuyue',
      mechanism: `主位食伤生发流月${liuyue.ganZhi}财星`,
      is_wealth_or_officer_capture: true,
      palace_impacts: ['host_capture_gain'],
      summary: `主位自有食伤底气承接流月${liuyue.ganZhi}财星，凭专业产出与实在交付换取回款进账`,
    });
  }

  if (
    unshakenHostCategories.has('resource')
    && (
      (liuyueStemCat === 'officer' && !liuyueIsUndercut)
      || (liuyueBranchCat === 'officer' && !liuyueIsCapped)
    )
    && !shakenHostPalaces.has('day')
  ) {
    vectors.push({
      id: 'capture_liuyue_officer_generates_host_resource',
      classification: 'guest_captured_into_host',
      target_category: 'officer',
      host_palace: 'day',
      guest_source: 'liuyue',
      mechanism: `流月${liuyue.ganZhi}官杀生入主位印星（官印/杀印相生）`,
      is_wealth_or_officer_capture: true,
      palace_impacts: ['host_capture_gain'],
      summary: `流月${liuyue.ganZhi}外部考核与重任由主位印星顺势化纳，压力可沉淀为资历、署名权与口碑背书`,
    });
  }

  if (
    unshakenHostCategories.has('output')
    && (liuyue.tenGodStem === '七杀' || liuyueBranchMain?.tenGod === '七杀')
    && !unshakenHostCategories.has('wealth')
    && !shakenHostPalaces.has('day')
  ) {
    vectors.push({
      id: 'capture_host_output_controls_liuyue_killing',
      classification: 'guest_captured_into_host',
      target_category: 'officer',
      host_palace: 'day',
      guest_source: 'liuyue',
      mechanism: `主位食伤制化流月${liuyue.ganZhi}七杀`,
      is_wealth_or_officer_capture: true,
      palace_impacts: ['host_capture_gain'],
      summary: `流月${liuyue.ganZhi}带来高难度攻坚议题，主位食伤足以拆解应对，适合以方案解决棘手难题`,
    });
  }

  // ── Rule 3: Guest Peer Contention (比劫争财 / 阳刃逢冲分夺)
  const hasVisibleOrHostWealth =
    hostSeatedTenGods.some((x) => x.category === 'wealth')
    || guestNatalPillars.some((p) => classifyTenGodCategory(p.tenGodStem) === 'wealth');
  if (
    (liuyueStemCat === 'peer' || liuyueBranchCat === 'peer' || bladeAndPeerPeak.liuyue_triggers_yang_ren_clash)
    && hasVisibleOrHostWealth
  ) {
    vectors.push({
      id: 'guest_peer_wealth_contention',
      classification: 'guest_peer_contention',
      target_category: 'peer',
      host_palace: null,
      guest_source: 'liuyue',
      mechanism: `流月${liuyue.ganZhi}比劫介入原局财星动线`,
      is_wealth_or_officer_capture: false,
      palace_impacts: ['peer_bandwidth_split', 'resource_or_wealth_drain'],
      summary: `流月${liuyue.ganZhi}同辈比劫气盛，合作分润、人情往来或同业竞争易分摊原本归属自身的收益与精力`,
    });
  }

  // ── Rule 4: Fallback baseline vector when neither sharp clash nor direct capture dominates
  if (vectors.length === 0) {
    if (liuyueIsCapped || liuyueIsUndercut || bladeAndPeerPeak.liuyue_triggers_lu_clash_or_pierce) {
      vectors.push({
        id: 'external_self_friction_pacing',
        classification: 'external_pressure_or_drain',
        target_category: liuyueStemCat || 'output',
        host_palace: null,
        guest_source: 'liuyue',
        mechanism: `流月${liuyue.ganZhi}干支内部牵制或触动禄根`,
        is_wealth_or_officer_capture: false,
        palace_impacts: ['career_or_role_strain'],
        summary: `流月${liuyue.ganZhi}外在机会虽现但自带干支牵制，推进节奏宜先厘清权责边界、忌盲目铺摊`,
      });
    } else {
      vectors.push({
        id: 'host_steady_cultivation_baseline',
        classification: 'host_steady_cultivation',
        target_category: liuyueStemCat || 'resource',
        host_palace: 'day',
        guest_source: 'liuyue',
        mechanism: `流月${liuyue.ganZhi}与主位平和交接`,
        is_wealth_or_officer_capture: false,
        palace_impacts: ['steady_accumulation'],
        summary: `流月${liuyue.ganZhi}未对主位造成硬性冲穿，适合按部就班打磨手头正事、稳固基本盘`,
      });
    }
  }

  return {
    workVectors: vectors,
    antiInversionTriggered,
  };
}

function buildArbitrationSummary(params: {
  dayMaster: string;
  month: NormalizedLayerPillar;
  liunian: NormalizedLayerPillar;
  liuyue: NormalizedLayerPillar;
  zipingFacts: ZipingStructureFactsResult | MonthlySanitizedZipingFacts | null;
  workVectors: MangpaiWorkVectorFact[];
  pillarMechanics: MangpaiPillarMechanicsFacts;
  bladeAndPeerPeak: MangpaiBladeAndPeerPeakFacts;
}): ZiPingMangPaiArbitrationSummary {
  const { month, liuyue, zipingFacts, workVectors, pillarMechanics, bladeAndPeerPeak } = params;

  const zipingRationale: string[] = [];
  let zipingScore = 0;

  const liuyueElements = new Set(
    [liuyue.stemElement, liuyue.branchElement].filter(Boolean),
  );
  const liuyueTenGods = new Set(
    [liuyue.tenGodStem, liuyue.hiddenStems[0]?.tenGod || ''].filter(Boolean),
  );

  if (zipingFacts) {
    const tiaohouEls = extractTiaohouSuggestedElements(zipingFacts);
    const patternSuggested = extractPatternSuggestedTenGods(zipingFacts);
    const patternConflicts = extractPatternConflictTenGods(zipingFacts);
    const mediatingEls = extractMediatingElements(zipingFacts);

    const coldMonth = ['亥', '子', '丑'].includes(month.branch);
    const hotMonth = ['巳', '午', '未', '戌'].includes(month.branch);
    const matchedPrimaryWarmOrCool =
      (coldMonth && liuyueElements.has('火'))
      || (hotMonth && liuyueElements.has('水'));
    const matchedTiaohou = tiaohouEls.filter((el) => liuyueElements.has(el));

    if (coldMonth && ['亥', '子'].includes(liuyue.branch) && !liuyueElements.has('火')) {
      zipingScore -= 3;
      zipingRationale.push(`原局生于${month.branch}月寒湿之令，流月${liuyue.ganZhi}支临寒水而未见火暖，调候体感偏寒紧`);
    } else if (hotMonth && ['巳', '午'].includes(liuyue.branch) && !liuyueElements.has('水')) {
      zipingScore -= 3;
      zipingRationale.push(`原局生于${month.branch}月燥热之令，流月${liuyue.ganZhi}支临旺火而未见水润，调候易生燥耗`);
    } else if (matchedPrimaryWarmOrCool || matchedTiaohou.length > 0) {
      zipingScore += 2;
      zipingRationale.push(`流月${liuyue.ganZhi}补入调候所需之${matchedTiaohou.join('、') || (coldMonth ? '火' : '水')}，季节寒暖燥湿趋于舒展`);
    }

    const matchedPatternGood = patternSuggested.filter((tg) => liuyueTenGods.has(tg));
    if (matchedPatternGood.length > 0) {
      zipingScore += 2;
      zipingRationale.push(`流月透藏${matchedPatternGood.join('、')}顺应月令格局相成方向`);
    }

    const matchedPatternBad = patternConflicts.filter((tg) => liuyueTenGods.has(tg));
    if (matchedPatternBad.length > 0) {
      zipingScore -= 2;
      zipingRationale.push(`流月引动${matchedPatternBad.join('、')}触及原局格局忌惮点，需借缓冲化解`);
    }

    const matchedMediating = mediatingEls.filter((el) => liuyueElements.has(el));
    if (matchedMediating.length > 0) {
      zipingScore += 1;
      zipingRationale.push(`流月${matchedMediating.join('、')}气起到通关调停之效`);
    }
  }

  if (areBranchesClashing(liuyue.branch, month.branch)) {
    zipingScore -= 2;
    zipingRationale.push(`流月${liuyue.branch}正面冲动月令提纲${month.branch}，外部环境与角色节奏变化显著`);
  }

  if (zipingRationale.length === 0) {
    const gentleSeason = WUXING_GENERATES[liuyue.branchElement] === GAN_WUXING[params.dayMaster]
      || liuyue.branchElement === GAN_WUXING[params.dayMaster];
    if (gentleSeason) {
      zipingScore += 1;
      zipingRationale.push(`流月${liuyue.ganZhi}气机平和扶助日主，整体外部季节底色较稳`);
    } else {
      zipingScore -= 1;
      zipingRationale.push(`流月${liuyue.ganZhi}对日主形成一定克泄考验，外境推进需留意精力分配`);
    }
  }

  const zipingAxis: 'supportive' | 'strained' = zipingScore >= 0 ? 'supportive' : 'strained';

  // Mang-Pai work axis evaluation
  const mangpaiRationale: string[] = [];
  const hasHostStrain = workVectors.some((v) => v.classification === 'host_palace_strain_or_loss');
  const hasHostCapture = workVectors.some((v) => v.is_wealth_or_officer_capture);
  const hasPeerContention = workVectors.some((v) => v.classification === 'guest_peer_contention');
  const hasLiuyueSelfBlock =
    pillarMechanics.capped_by_stem.some((x) => x.source === 'liuyue')
    || pillarMechanics.undercut_by_branch.some((x) => x.source === 'liuyue');

  let mangpaiScore = 0;
  if (hasHostCapture) {
    mangpaiScore += 3;
    workVectors
      .filter((v) => v.is_wealth_or_officer_capture)
      .forEach((v) => mangpaiRationale.push(v.mechanism));
  }
  if (hasHostStrain) {
    mangpaiScore -= 4;
    workVectors
      .filter((v) => v.classification === 'host_palace_strain_or_loss')
      .forEach((v) => mangpaiRationale.push(v.mechanism));
  }
  if (hasPeerContention) {
    mangpaiScore -= 2;
    mangpaiRationale.push(`流月比劫介入分夺资源带宽`);
  }
  if (hasLiuyueSelfBlock) {
    mangpaiScore -= 1;
    mangpaiRationale.push(`流月${liuyue.ganZhi}自柱盖头或截脚，做功兑现需多一道磨合`);
  }
  if (bladeAndPeerPeak.liuyue_triggers_lu_clash_or_pierce || bladeAndPeerPeak.liuyue_triggers_yang_ren_clash) {
    mangpaiScore -= 2;
    mangpaiRationale.push(`流月触动禄刃根基，防急躁硬碰`);
  }
  if (!hasHostCapture && !hasHostStrain && pillarMechanics.lian_ti.some((x) => x.protects_host_root)) {
    mangpaiScore += 1;
    mangpaiRationale.push(`主位连体护根稳固，日常耕耘可有序积累`);
  }
  if (mangpaiRationale.length === 0) {
    mangpaiRationale.push(workVectors[0]?.mechanism || `流月${liuyue.ganZhi}做功平实`);
  }

  const mangpaiAxis: 'productive' | 'draining' = mangpaiScore >= 0 ? 'productive' : 'draining';

  let quadrant: ZiPingMangPaiQuadrant;
  let reconciliationVerdict: string;

  if (zipingAxis === 'supportive' && mangpaiAxis === 'productive') {
    quadrant = 'harmonious_harvest';
    reconciliationVerdict =
      '子平调候格局与盲派主位做功同向顺遂：外部时机温润配合，且主位能稳妥承接合作与产出，宜聚焦核心事项稳步落袋。';
  } else if (zipingAxis === 'strained' && mangpaiAxis === 'productive') {
    quadrant = 'external_breakthrough_with_internal_drain';
    reconciliationVerdict =
      '盲派做功有成而子平调候承压：现实事务与攻坚突破能拿到实质进展，但外部节律偏紧、身心续航消耗较大，切忌透支硬扛。';
  } else if (zipingAxis === 'supportive' && mangpaiAxis === 'draining') {
    quadrant = 'surface_calm_with_host_strain';
    reconciliationVerdict =
      '子平外势看似平顺而盲派主位逢冲耗受掣：台面氛围与宏观风向尚可，但日时内部宫位或账面资源易有暗耗摩擦，宜重核实利、稳护亲密边界。';
  } else {
    quadrant = 'conserve_and_guard_foundation';
    reconciliationVerdict =
      '子平气候格局与盲派主位根基双重承压：本月不宜强求大开大合的外部扩张，先收敛战线、护住现金流与核心关系稳定即是最好做功。';
  }

  return {
    quadrant,
    ziping_axis: zipingAxis,
    mangpai_axis: mangpaiAxis,
    ziping_rationale: zipingRationale,
    mangpai_rationale: mangpaiRationale,
    reconciliation_verdict: reconciliationVerdict,
  };
}

function extractTiaohouSuggestedElements(
  facts: ZipingStructureFactsResult | MonthlySanitizedZipingFacts,
): string[] {
  const basis = facts.yongshen_basis_facts as any;
  if (Array.isArray(basis?.tiaohou_suggested_elements)) {
    return basis.tiaohou_suggested_elements;
  }
  if (Array.isArray(basis?.tiaohou?.rule_suggested_elements)) {
    return [...new Set<string>(basis.tiaohou.rule_suggested_elements.map((x: any) => String(x.element)))];
  }
  return [];
}

function extractPatternSuggestedTenGods(
  facts: ZipingStructureFactsResult | MonthlySanitizedZipingFacts,
): string[] {
  const basis = facts.yongshen_basis_facts as any;
  if (Array.isArray(basis?.pattern_suggested_ten_gods)) {
    return basis.pattern_suggested_ten_gods;
  }
  if (Array.isArray(basis?.pattern?.rule_suggested_ten_gods)) {
    return [...new Set<string>(basis.pattern.rule_suggested_ten_gods.map((x: any) => String(x.ten_god)))];
  }
  return [];
}

function extractPatternConflictTenGods(
  facts: ZipingStructureFactsResult | MonthlySanitizedZipingFacts,
): string[] {
  const basis = facts.yongshen_basis_facts as any;
  if (Array.isArray(basis?.pattern_conflict_ten_gods)) {
    return basis.pattern_conflict_ten_gods;
  }
  if (Array.isArray(basis?.pattern?.pattern_conflicts)) {
    return [...new Set<string>(basis.pattern.pattern_conflicts.map((x: any) => String(x.ten_god)))];
  }
  return [];
}

function extractMediatingElements(
  facts: ZipingStructureFactsResult | MonthlySanitizedZipingFacts,
): string[] {
  const basis = facts.yongshen_basis_facts as any;
  if (Array.isArray(basis?.mediating_elements)) {
    return basis.mediating_elements;
  }
  if (Array.isArray(basis?.tongguan?.mediating_elements_by_rule)) {
    return [...new Set<string>(basis.tongguan.mediating_elements_by_rule.map((x: any) => String(x.element)))];
  }
  return [];
}

function classifyTenGodCategory(tenGod: string | null | undefined): MonthlyTenGodCategory | null {
  switch (tenGod) {
    case '正财':
    case '偏财':
      return 'wealth';
    case '正官':
    case '七杀':
      return 'officer';
    case '正印':
    case '偏印':
      return 'resource';
    case '食神':
    case '伤官':
      return 'output';
    case '比肩':
    case '劫财':
      return 'peer';
    default:
      return null;
  }
}

function computeTenGod(dayGan: string, targetGan: string): string {
  if (!dayGan || !targetGan) return '';
  const dayEl = GAN_WUXING[dayGan];
  const targetEl = GAN_WUXING[targetGan];
  if (!dayEl || !targetEl) return '';

  const samePol = GAN_YIN_YANG[dayGan] === GAN_YIN_YANG[targetGan];
  if (dayEl === targetEl) return samePol ? '比肩' : '劫财';
  if (WUXING_GENERATES[dayEl] === targetEl) return samePol ? '食神' : '伤官';
  if (WUXING_CONTROLS[dayEl] === targetEl) return samePol ? '偏财' : '正财';
  if (WUXING_CONTROLS[targetEl] === dayEl) return samePol ? '七杀' : '正官';
  if (WUXING_GENERATES[targetEl] === dayEl) return samePol ? '偏印' : '正印';
  return '';
}

function areBranchesClashing(b1: string, b2: string): boolean {
  if (!b1 || !b2) return false;
  return BRANCH_CLASHES.some(
    ([left, right]) => (left === b1 && right === b2) || (left === b2 && right === b1),
  );
}

function areBranchesPiercing(b1: string, b2: string): boolean {
  if (!b1 || !b2) return false;
  return BRANCH_HARMS.some(
    ([left, right]) => (left === b1 && right === b2) || (left === b2 && right === b1),
  );
}

function areBranchesSixCombining(b1: string, b2: string): boolean {
  if (!b1 || !b2) return false;
  return BRANCH_SIX_COMBINATIONS.some(
    ({ branches: [left, right] }) =>
      (left === b1 && right === b2) || (left === b2 && right === b1),
  );
}

function areBranchesCenterHalfHarmony(b1: string, b2: string): boolean {
  if (!b1 || !b2 || b1 === b2) return false;
  return BRANCH_THREE_HARMONIES.some(
    ({ branches, center }) =>
      branches.includes(b1)
      && branches.includes(b2)
      && (b1 === center || b2 === center),
  );
}

function areBranchesHiddenCombining(b1: string, b2: string): boolean {
  if (!b1 || !b2) return false;
  return HIDDEN_COMBINATION_PAIRS.some(
    ([left, right]) => (left === b1 && right === b2) || (left === b2 && right === b1),
  );
}

function areStemsFiveCombining(s1: string, s2: string): boolean {
  if (!s1 || !s2) return false;
  return STEM_COMBINATIONS.some(
    ({ stems: [left, right] }) =>
      (left === s1 && right === s2) || (left === s2 && right === s1),
  );
}

function areStemsClashing(s1: string, s2: string): boolean {
  if (!s1 || !s2 || s1 === s2) return false;
  const e1 = GAN_WUXING[s1];
  const e2 = GAN_WUXING[s2];
  if (!e1 || !e2) return false;
  return WUXING_CONTROLS[e1] === e2 || WUXING_CONTROLS[e2] === e1;
}

function uniqueTags(tags: MangpaiPalaceImpactTag[]): MangpaiPalaceImpactTag[] {
  return [...new Set(tags)];
}
