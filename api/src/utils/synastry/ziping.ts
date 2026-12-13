import type {
  SingleChartZipingProfile,
  SynastryCompetingDirection,
  SynastryDayMasterInteraction,
  SynastryDayMasterRelationType,
  SynastryElementZh,
  SynastryHourPrecision,
  SynastryNourishmentDirection,
  SynastryObservedPillar,
  SynastryPatternConfidence,
  SynastryPatternType,
  SynastryPillarPosition,
  SynastryStrengthBand,
  SynastryTaijiPerspective,
  SynastryTaijiPillarProjection,
  SynastryTaijiRoleWeight,
  ZipingSynastryFacts,
} from '../../models/Synastry';
import {
  calculateWeightedWuxingFromChart,
  GAN_WUXING,
  WUXING_CONTROLS,
  WUXING_ELEMENTS,
  ZHI_HIDDEN_STEMS,
} from '../baziCalculator';
import {
  BRANCH_THREE_HARMONIES,
  BRANCH_THREE_MEETINGS,
  STEM_COMBINATIONS,
} from '../ganZhiRelationRules';
import { buildPatternCandidates } from '../patternJudgement';
import { buildZipingStructureFacts } from '../zipingStructureFacts';
import {
  clamp,
  computeTenGod,
  elementForTenGodGroup,
  ELEMENT_ZH_TO_EN,
  GAN_YIN_YANG,
  romanizeChar,
  round2,
  stemElementZh,
  tenGodToEn,
  tenGodToGroup,
  WUXING_CONTROLLED_BY,
  WUXING_GENERATED_BY,
  WUXING_GENERATES,
} from './shared';

const PALACE_TAIJI_WEIGHT: Readonly<Record<SynastryPillarPosition, number>> = {
  day: 1.0,
  month: 0.75,
  hour: 0.6,
  year: 0.5,
};

const DOMINANT_PATTERN_NAME: Readonly<Record<SynastryElementZh, { zh: string; en: string }>> = {
  木: { zh: '曲直格', en: 'Dominant Wood Structure' },
  火: { zh: '炎上格', en: 'Dominant Fire Structure' },
  土: { zh: '稼穑格', en: 'Dominant Earth Structure' },
  金: { zh: '从革格', en: 'Dominant Metal Structure' },
  水: { zh: '润下格', en: 'Dominant Water Structure' },
};

const PATTERN_NAME_EN_MAP: Readonly<Record<string, string>> = {
  正官格: 'Direct Officer Structure',
  七杀格: 'Seven Killings Structure',
  正财格: 'Direct Wealth Structure',
  偏财格: 'Indirect Wealth Structure',
  正印格: 'Direct Resource Structure',
  偏印格: 'Indirect Resource Structure',
  食神格: 'Eating God Structure',
  伤官格: 'Hurting Officer Structure',
  建禄格: 'Established Lu Structure',
  月劫格: 'Monthly Rival Structure',
  阳刃格: 'Yang-Ren Blade Structure',
  月刃格: 'Monthly Blade Structure',
  杂气财官格: 'Mixed-Qi Structure',
  从财格: 'Follow-Wealth Structure',
  从杀格: 'Follow-Officer Structure',
  从儿格: 'Follow-Output Structure',
  从势格: 'Follow-Momentum Structure',
  中和扶抑格: 'Balanced Regulation Structure',
};

const TEN_GOD_THEMES: Readonly<Record<string, { zh: string; en: string }>> = {
  正官: { zh: '笃定感与规则边界', en: 'steadiness and clear commitments' },
  七杀: { zh: '魄力张力与紧迫感', en: 'decisive drive and sharp urgency' },
  正财: { zh: '温暖陪伴与务实托底', en: 'warm reliability and practical care' },
  偏财: { zh: '松弛风趣与外向视野', en: 'easygoing charm and broad horizons' },
  正印: { zh: '温和接纳与情绪安全感', en: 'gentle acceptance and emotional shelter' },
  偏印: { zh: '敏锐洞察与独处留白', en: 'sharp intuition and quiet personal space' },
  食神: { zh: '松弛表达与生活情趣', en: 'relaxed expression and everyday warmth' },
  伤官: { zh: '鲜明主见与情绪直率', en: 'vivid candor and expressive spark' },
  比肩: { zh: '平等共鸣与并肩独立', en: 'equal footing and independent resonance' },
  劫财: { zh: '惺惺相惜与暗中较劲', en: 'kindred energy with subtle rivalry' },
};

function classifyStrengthBand(score: number): SynastryStrengthBand {
  if (score >= 18) return 'strong';
  if (score <= -18) return 'weak';
  return 'balanced';
}

function dedupeElements(items: Array<SynastryElementZh | null | undefined>, max = 2): SynastryElementZh[] {
  const seen = new Set<SynastryElementZh>();
  const out: SynastryElementZh[] = [];
  for (const item of items) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

function deriveRegularUsefulElements(
  dayMasterElement: SynastryElementZh,
  strengthScore: number,
  patternName: string,
  patternType: 'regular' | 'lu_ren',
  wuxingPercent: Record<SynastryElementZh, number>,
): {
  favorable: SynastryElementZh[];
  savior: SynastryElementZh | null;
  unfavorable: SynastryElementZh[];
} {
  const peer = dayMasterElement;
  const output = WUXING_GENERATES[dayMasterElement];
  const wealth = elementForTenGodGroup(dayMasterElement, 'wealth');
  const officer = WUXING_CONTROLLED_BY[dayMasterElement];
  const resource = WUXING_GENERATED_BY[dayMasterElement];

  let savior: SynastryElementZh | null = null;
  if (patternName.includes('七杀')) {
    savior = strengthScore < 10 ? resource : output;
  } else if (patternName.includes('伤官')) {
    savior = strengthScore < 5 || wuxingPercent[officer] >= 16 ? resource : wealth;
  } else if (patternName.includes('正官')) {
    savior = strengthScore < 5 || wuxingPercent[output] >= 16 ? resource : wealth;
  } else if (patternName.includes('财')) {
    savior = strengthScore < -5 ? (wuxingPercent[resource] < 16 ? resource : peer) : output;
  } else if (patternName.includes('食神')) {
    savior = strengthScore < -10 ? peer : wealth;
  } else if (patternName.includes('印')) {
    savior = strengthScore > 20 ? wealth : officer;
  } else if (patternType === 'lu_ren') {
    savior = wuxingPercent[officer] >= wuxingPercent[output] ? officer : output;
  } else {
    savior = strengthScore >= 0 ? output : resource;
  }

  if (strengthScore >= 18) {
    const favorable = patternType === 'lu_ren'
      ? dedupeElements([officer, wealth, output], 2)
      : dedupeElements([savior, output, wealth, officer], 2);
    const unfavorable = dedupeElements([peer, resource], 2);
    return { favorable, savior, unfavorable };
  }

  if (strengthScore <= -18) {
    const favorable = dedupeElements([resource, peer], 2);
    const heavyDrain = ([officer, wealth, output] as SynastryElementZh[])
      .sort((a, b) => wuxingPercent[b] - wuxingPercent[a]);
    const unfavorable = dedupeElements([heavyDrain[0], heavyDrain[1]], 2);
    return { favorable, savior, unfavorable };
  }

  // Balanced band (-17..17): prioritize pattern savior and under-represented gentle balancer
  const gentlePreferred: SynastryElementZh[] = strengthScore >= 0
    ? [savior ?? output, wealth, output]
    : [savior ?? resource, resource, peer];
  const favorable = dedupeElements(gentlePreferred, 2);
  const excessive = [...WUXING_ELEMENTS]
    .filter((el) => !favorable.includes(el))
    .sort((a, b) => wuxingPercent[b] - wuxingPercent[a]);
  const unfavorable = dedupeElements(excessive, 2);
  return { favorable, savior, unfavorable };
}

/**
 * Layer P1.1: Single-chart ZiPing profile built strictly from observed natal pillars
 * (4 pillars when birth hour known; 3 normalized pillars when birth hour unknown).
 */
export function buildSingleChartZipingProfile(
  actualChart: any,
  observedPillars: SynastryObservedPillar[],
  hourPrecision: SynastryHourPrecision,
): SingleChartZipingProfile {
  const dayPillar = observedPillars.find((p) => p.position === 'day')!;
  const monthPillar = observedPillars.find((p) => p.position === 'month')!;
  const dayMaster = dayPillar.stem;
  const dayMasterElement = dayPillar.stem_element;

  // Always compute weightedWuxing strictly from `actualChart` (already stripped of `time` when unknown)
  const weighted = calculateWeightedWuxingFromChart(actualChart);

  const wuxingPercent: Record<SynastryElementZh, number> = {
    木: round2(weighted.scores['木']?.percent ?? 0),
    火: round2(weighted.scores['火']?.percent ?? 0),
    土: round2(weighted.scores['土']?.percent ?? 0),
    金: round2(weighted.scores['金']?.percent ?? 0),
    水: round2(weighted.scores['水']?.percent ?? 0),
  };

  // Ensure exact 100.00 sum sanity
  const pctSum = WUXING_ELEMENTS.reduce((s, e) => s + wuxingPercent[e], 0);
  if (pctSum > 0 && Math.abs(pctSum - 100) > 0.05) {
    for (const el of WUXING_ELEMENTS) {
      wuxingPercent[el] = round2((wuxingPercent[el] / pctSum) * 100);
    }
  }

  const strengthScore = weighted.dayMasterStrength.score;
  const strengthBand = classifyStrengthBand(strengthScore);

  const mainQiRoots = dedupeElements(
    observedPillars.map((p) => p.hidden_stems[0]?.element).filter(Boolean) as SynastryElementZh[],
    5,
  );
  const allRoots = dedupeElements(
    observedPillars.flatMap((p) => p.hidden_stems.map((h) => h.element)),
    5,
  );
  const visibleStems = observedPillars.map((p) => p.stem);

  const peerEl = dayMasterElement;
  const resourceEl = WUXING_GENERATED_BY[dayMasterElement];
  const outputEl = WUXING_GENERATES[dayMasterElement];
  const wealthEl = elementForTenGodGroup(dayMasterElement, 'wealth');
  const officerEl = WUXING_CONTROLLED_BY[dayMasterElement];

  // Re-use canonical single-chart pattern judgement & ziping structure facts (strictly on actualChart)
  const hasKnownHour = hourPrecision === 'known';
  const patternCandidates = buildPatternCandidates({
    dayMaster,
    year: actualChart.year,
    month: actualChart.month,
    day: actualChart.day,
    ...(hasKnownHour && actualChart.time ? { time: actualChart.time } : {}),
    weightedWuxing: weighted,
  });

  const zipingFacts = buildZipingStructureFacts({
    dayMaster,
    dayMasterElement,
    year: actualChart.year,
    month: actualChart.month,
    day: actualChart.day,
    ...(hasKnownHour && actualChart.time ? { time: actualChart.time } : {}),
    patternCandidates,
  });

  // Check Dominant Pattern (专旺格): score >= 72, peer+resource >= 78%, no main-qi officer root
  const supportPct = wuxingPercent[peerEl] + wuxingPercent[resourceEl];
  const hasStrongOfficerRoot = mainQiRoots.includes(officerEl);
  const isDominant = strengthScore >= 72 && supportPct >= 78 && !hasStrongOfficerRoot;

  // Check Follow Pattern (从格): score <= -68, no main/middle DM root in observed branches, no visible resource stem
  const hasDmMainOrMiddleRoot = observedPillars.some((p) =>
    p.hidden_stems.some(
      (h) => (h.qi_level === 'main' || h.qi_level === 'middle') && h.element === dayMasterElement,
    ),
  );
  const hasVisibleResourceStem = observedPillars.some(
    (p) => p.position !== 'day' && p.stem_element === resourceEl,
  );
  const isFollow = !isDominant && strengthScore <= -68 && !hasDmMainOrMiddleRoot && !hasVisibleResourceStem;

  let patternType: SynastryPatternType = 'regular';
  let patternName = '中和扶抑格';
  let patternNameEn = PATTERN_NAME_EN_MAP[patternName];
  let patternConfidence: SynastryPatternConfidence = hasKnownHour ? 'high' : 'medium';
  let favorableElements: SynastryElementZh[] = [];
  let auxiliarySavior: SynastryElementZh | null = null;
  let unfavorableElements: SynastryElementZh[] = [];

  if (isDominant) {
    patternType = 'dominant';
    patternName = DOMINANT_PATTERN_NAME[dayMasterElement].zh;
    patternNameEn = DOMINANT_PATTERN_NAME[dayMasterElement].en;
    // Honest 3-Pillar Guard: tentative when hour unknown
    patternConfidence = hasKnownHour ? 'high' : 'tentative';
    favorableElements = dedupeElements([peerEl, resourceEl], 2);
    auxiliarySavior = outputEl;
    unfavorableElements = dedupeElements([officerEl, wealthEl], 2);
  } else if (isFollow) {
    patternType = 'follow';
    patternConfidence = hasKnownHour ? 'high' : 'tentative';
    const wPct = wuxingPercent[wealthEl];
    const oPct = wuxingPercent[officerEl];
    const outPct = wuxingPercent[outputEl];

    if (wPct >= 45) {
      patternName = '从财格';
      favorableElements = dedupeElements([wealthEl, outputEl], 2);
      auxiliarySavior = outputEl;
    } else if (oPct >= 45) {
      patternName = '从杀格';
      favorableElements = dedupeElements([officerEl, wealthEl], 2);
      auxiliarySavior = wealthEl;
    } else if (outPct >= 45) {
      patternName = '从儿格';
      favorableElements = dedupeElements([outputEl, wealthEl], 2);
      auxiliarySavior = wealthEl;
    } else {
      patternName = '从势格';
      const ranked = ([wealthEl, officerEl, outputEl] as SynastryElementZh[])
        .sort((a, b) => wuxingPercent[b] - wuxingPercent[a]);
      favorableElements = dedupeElements([ranked[0], ranked[1]], 2);
      auxiliarySavior = ranked[1];
    }
    patternNameEn = PATTERN_NAME_EN_MAP[patternName] || 'Follow Structure';
    unfavorableElements = dedupeElements([resourceEl, peerEl], 2);
  } else {
    const primaryCandidate =
      zipingFacts.pattern_candidates.regular[0] ||
      zipingFacts.pattern_candidates.mixed_qi[0] ||
      zipingFacts.pattern_candidates.auxiliary[0] ||
      patternCandidates.regular[0] ||
      patternCandidates.mixedQi[0] ||
      patternCandidates.auxiliary[0];
    if (primaryCandidate) {
      patternName = primaryCandidate.name;
      patternType = primaryCandidate.family === 'lu_ren' ? 'lu_ren' : 'regular';
      patternConfidence = primaryCandidate.confidence === 'high' && hasKnownHour
        ? 'high'
        : primaryCandidate.confidence === 'low'
          ? 'tentative'
          : 'medium';
    }
    patternNameEn = PATTERN_NAME_EN_MAP[patternName] || 'Classical Regular Structure';
    const derived = deriveRegularUsefulElements(
      dayMasterElement,
      strengthScore,
      patternName,
      patternType,
      wuxingPercent,
    );
    favorableElements = derived.favorable;
    auxiliarySavior = derived.savior;
    unfavorableElements = derived.unfavorable;
  }

  return {
    day_master: dayMaster,
    day_master_element: dayMasterElement,
    hour_precision: hourPrecision,
    observed_pillars: observedPillars.map((p) => p.position),
    wuxing_percent: wuxingPercent,
    day_master_strength_score: strengthScore,
    day_master_strength_band: strengthBand,
    day_master_strength_label: weighted.dayMasterStrength.label,
    pattern_type: patternType,
    pattern_name: patternName,
    pattern_name_en: patternNameEn,
    pattern_confidence: patternConfidence,
    favorable_elements: favorableElements,
    auxiliary_savior_element: auxiliarySavior,
    unfavorable_elements: unfavorableElements,
    main_qi_roots: mainQiRoots,
    all_roots: allRoots,
    visible_stems: visibleStems,
    month_branch: monthPillar.branch,
  };
}

function rootBonusFor(source: SingleChartZipingProfile, element: SynastryElementZh): number {
  if (source.main_qi_roots.includes(element)) return 1.2;
  const visibleHas = source.visible_stems.some((s) => GAN_WUXING[s] === element);
  if (source.all_roots.includes(element) || visibleHas) return 1.0;
  return 0.75;
}

function computeSupplyBurdenRaw(
  fromProfile: SingleChartZipingProfile,
  favElements: SynastryElementZh[],
  unfavElements: SynastryElementZh[],
): {
  supply: number;
  burden: number;
  supplied: SynastryElementZh[];
  burdened: SynastryElementZh[];
} {
  const alpha = favElements.length <= 1 ? [1.0] : [0.65, 0.35];
  const beta = unfavElements.length <= 1 ? [1.0] : [0.65, 0.35];

  let supply = 0;
  const supplied: SynastryElementZh[] = [];
  favElements.forEach((el, idx) => {
    const w = fromProfile.wuxing_percent[el] ?? 0;
    const norm = clamp((w - 12) / 28, 0, 1);
    const contrib = (alpha[idx] ?? 0.35) * norm * rootBonusFor(fromProfile, el) * 55;
    supply += contrib;
    if (norm >= 0.25) supplied.push(el);
  });

  let burden = 0;
  const burdened: SynastryElementZh[] = [];
  unfavElements.forEach((el, idx) => {
    const w = fromProfile.wuxing_percent[el] ?? 0;
    const norm = clamp((w - 22) / 32, 0, 1);
    const contrib = (beta[idx] ?? 0.35) * norm * rootBonusFor(fromProfile, el) * 45;
    burden += contrib;
    if (norm >= 0.2) burdened.push(el);
  });

  return { supply, burden, supplied, burdened };
}

/**
 * Layer P1.2: Cross-chart useful/savior/taboo nourishment matrix (Contract §1.2.2).
 */
export function computeNourishmentDirection(
  fromProfile: SingleChartZipingProfile,
  fromPillars: SynastryObservedPillar[],
  toProfile: SingleChartZipingProfile,
): SynastryNourishmentDirection {
  const base = computeSupplyBurdenRaw(
    fromProfile,
    toProfile.favorable_elements,
    toProfile.unfavorable_elements,
  );

  let supply = base.supply;
  let burden = base.burden;

  // Honest 3-Pillar Guard: 70% follow/dominant + 30% regular regulation blend when tentative
  if (
    toProfile.pattern_confidence === 'tentative' &&
    (toProfile.pattern_type === 'follow' || toProfile.pattern_type === 'dominant')
  ) {
    const regularFallback = deriveRegularUsefulElements(
      toProfile.day_master_element,
      toProfile.day_master_strength_score,
      '中和扶抑格',
      'regular',
      toProfile.wuxing_percent,
    );
    const reg = computeSupplyBurdenRaw(
      fromProfile,
      regularFallback.favorable,
      regularFallback.unfavorable,
    );
    supply = 0.7 * supply + 0.3 * reg.supply;
    burden = 0.7 * burden + 0.3 * reg.burden;
  }

  // Pattern Savior Rescue (+15)
  let patternRescue = false;
  let patternRescueEl: SynastryElementZh | null = null;
  let patternRescueNoteZh: string | null = null;
  let patternRescueNoteEn: string | null = null;

  const savior = toProfile.auxiliary_savior_element;
  if (
    savior &&
    (toProfile.wuxing_percent[savior] ?? 0) < 15 &&
    (fromProfile.wuxing_percent[savior] ?? 0) >= 22 &&
    fromProfile.all_roots.includes(savior)
  ) {
    patternRescue = true;
    patternRescueEl = savior;
    supply += 15;
    patternRescueNoteZh = `以带根${savior}气补足对方${toProfile.pattern_name}所需相神`;
    patternRescueNoteEn = `Delivers rooted ${ELEMENT_ZH_TO_EN[savior]} to rescue ${toProfile.pattern_name_en}`;
  }

  // Pattern Damage (+12 burden): Direct Officer hit by Hurting Officer without Resource, or Eating God hit by Indirect Resource
  let patternDamage = false;
  let patternDamageNoteZh: string | null = null;
  let patternDamageNoteEn: string | null = null;

  const toResourceEl = WUXING_GENERATED_BY[toProfile.day_master_element];
  const toWealthEl = elementForTenGodGroup(toProfile.day_master_element, 'wealth');
  const coreFromPillars = fromPillars.filter((p) => p.position === 'day' || p.position === 'month');

  if (toProfile.pattern_name.includes('正官')) {
    const hasCoreHurtingOfficer = coreFromPillars.some(
      (p) =>
        computeTenGod(toProfile.day_master, p.stem) === '伤官' ||
        computeTenGod(toProfile.day_master, p.hidden_stems[0]?.stem || '') === '伤官',
    );
    const hasResourceShield =
      (toProfile.wuxing_percent[toResourceEl] ?? 0) >= 18 ||
      (fromProfile.wuxing_percent[toResourceEl] ?? 0) >= 18;
    if (hasCoreHurtingOfficer && !hasResourceShield) {
      patternDamage = true;
      burden += 12;
      patternDamageNoteZh = '日月强旺伤官直击正官格且乏印星通关';
      patternDamageNoteEn = 'Strong Hurting Officer in core pillars pressures Direct Officer without Resource buffering';
    }
  } else if (toProfile.pattern_name.includes('食神')) {
    const hasCoreOwl = coreFromPillars.some(
      (p) =>
        computeTenGod(toProfile.day_master, p.stem) === '偏印' ||
        computeTenGod(toProfile.day_master, p.hidden_stems[0]?.stem || '') === '偏印',
    );
    const hasWealthGuard =
      (toProfile.wuxing_percent[toWealthEl] ?? 0) >= 18 ||
      (fromProfile.wuxing_percent[toWealthEl] ?? 0) >= 18;
    if (hasCoreOwl && (fromProfile.wuxing_percent[toResourceEl] ?? 0) >= 22 && !hasWealthGuard) {
      patternDamage = true;
      burden += 12;
      patternDamageNoteZh = '日月重偏印贴身制约食神格舒展之气';
      patternDamageNoteEn = 'Heavy Indirect Resource in core pillars dampens Eating God expression';
    }
  }

  const netScore = clamp(Math.round(supply - burden), -100, 100);

  return {
    supply_score: round2(supply),
    burden_score: round2(burden),
    net_score: netScore,
    supplied_favorable_elements: base.supplied,
    burdened_unfavorable_elements: base.burdened,
    pattern_rescue: patternRescue,
    pattern_rescue_element: patternRescueEl,
    pattern_rescue_note_zh: patternRescueNoteZh,
    pattern_rescue_note_en: patternRescueNoteEn,
    pattern_damage: patternDamage,
    pattern_damage_note_zh: patternDamageNoteZh,
    pattern_damage_note_en: patternDamageNoteEn,
  };
}

/**
 * Layer P1.3: 5-Stem Combination (True Transform / Affectionate Bind / Entangling Bind / Competing)
 * + complete 10×10 Yin-Yang generation/control matrix (Contract §1.2.3).
 */
export function evaluateDayMasterInteraction(
  selfProfile: SingleChartZipingProfile,
  partnerProfile: SingleChartZipingProfile,
  selfPillars: SynastryObservedPillar[],
  partnerPillars: SynastryObservedPillar[],
): SynastryDayMasterInteraction {
  const sA = selfProfile.day_master;
  const sB = partnerProfile.day_master;
  const elA = selfProfile.day_master_element;
  const elB = partnerProfile.day_master_element;

  const allObservedStems = [...selfPillars.map((p) => p.stem), ...partnerPillars.map((p) => p.stem)];
  const countA = allObservedStems.filter((s) => s === sA).length;
  const countB = allObservedStems.filter((s) => s === sB).length;

  const comboRule = STEM_COMBINATIONS.find(
    (rule) =>
      (rule.stems[0] === sA && rule.stems[1] === sB) ||
      (rule.stems[0] === sB && rule.stems[1] === sA),
  );

  if (comboRule) {
    const targetEl = comboRule.element as SynastryElementZh;
    const combinedTargetPct =
      0.5 * (selfProfile.wuxing_percent[targetEl] ?? 0) +
      0.5 * (partnerProfile.wuxing_percent[targetEl] ?? 0);

    const monthBranchA = selfProfile.month_branch;
    const monthBranchB = partnerProfile.month_branch;
    const monthMainA = stemElementZh(ZHI_HIDDEN_STEMS[monthBranchA]?.[0] || '');
    const monthMainB = stemElementZh(ZHI_HIDDEN_STEMS[monthBranchB]?.[0] || '');
    const resourceOfTarget = WUXING_GENERATED_BY[targetEl];
    const controllerOfTarget = WUXING_CONTROLLED_BY[targetEl];

    const allBranches = [
      ...selfPillars.map((p) => p.branch),
      ...partnerPillars.map((p) => p.branch),
    ];
    const hasCombinedThreeFrame =
      BRANCH_THREE_HARMONIES.some(
        (r) => r.element === targetEl && r.branches.every((b) => allBranches.includes(b)),
      ) ||
      BRANCH_THREE_MEETINGS.some(
        (r) => r.element === targetEl && r.branches.every((b) => allBranches.includes(b)),
      );

    // Condition 1: Month season support or combined three-harmony/three-meeting, without strong opposing month command
    const monthSupports =
      monthMainA === targetEl ||
      monthMainB === targetEl ||
      monthMainA === resourceOfTarget ||
      monthMainB === resourceOfTarget ||
      hasCombinedThreeFrame;
    const monthOpposesHard =
      (monthMainA === controllerOfTarget && monthMainB !== targetEl && !hasCombinedThreeFrame) ||
      (monthMainB === controllerOfTarget && monthMainA !== targetEl && !hasCombinedThreeFrame);
    const cond1 = monthSupports && !monthOpposesHard;

    // Condition 2: Combined target >= 24%, at least one chart has main-qi root, no strong blocking visible controller
    const hasMainRoot =
      selfProfile.main_qi_roots.includes(targetEl) ||
      partnerProfile.main_qi_roots.includes(targetEl);
    const controllerStrengthA = selfProfile.wuxing_percent[controllerOfTarget] ?? 0;
    const controllerStrengthB = partnerProfile.wuxing_percent[controllerOfTarget] ?? 0;
    const hasBlockingControllerStem =
      (selfPillars.some((p) => p.position === 'month' && p.stem_element === controllerOfTarget) &&
        controllerStrengthA >= 24) ||
      (partnerPillars.some((p) => p.position === 'month' && p.stem_element === controllerOfTarget) &&
        controllerStrengthB >= 24);
    const cond2 = combinedTargetPct >= 24 && hasMainRoot && !hasBlockingControllerStem;

    // Condition 3: At least one DM not rigidly over-strong (< 65), or target is favorable to either
    const targetFavorable =
      selfProfile.favorable_elements.includes(targetEl) ||
      partnerProfile.favorable_elements.includes(targetEl);
    const cond3 =
      selfProfile.day_master_strength_score < 65 ||
      partnerProfile.day_master_strength_score < 65 ||
      targetFavorable;

    let relationType: SynastryDayMasterRelationType;
    if (cond1 && cond2 && cond3) {
      relationType = 'true_transform';
    } else {
      const bindsKeyUseful =
        (selfProfile.favorable_elements[0] === elA && !targetFavorable) ||
        (partnerProfile.favorable_elements[0] === elB && !targetFavorable);
      const hasPositiveAffinity =
        targetFavorable ||
        selfProfile.favorable_elements.includes(elB) ||
        partnerProfile.favorable_elements.includes(elA);

      relationType = bindsKeyUseful && !hasPositiveAffinity ? 'entangling_bind' : 'affectionate_bind';
    }

    const competingA = countA >= 2;
    const competingB = countB >= 2;
    const competingCombine = competingA || competingB;
    const competingDirection: SynastryCompetingDirection =
      competingA && competingB
        ? 'mutual_multiple'
        : competingA
          ? 'multiple_A_for_B'
          : competingB
            ? 'multiple_B_for_A'
            : 'none';

    const zhSummary =
      relationType === 'true_transform'
        ? `${comboRule.label}得令通根，日干真合化气，天然磁场极强`
        : relationType === 'affectionate_bind'
          ? `${comboRule.label}合而有情，相处自带熟悉感与牵挂`
          : `${comboRule.label}合绊拉扯，互相放不下却易在期待里内耗`;

    const enSummary =
      relationType === 'true_transform'
        ? `${romanizeChar(sA)}-${romanizeChar(sB)} five-stem union transforms cleanly into ${ELEMENT_ZH_TO_EN[targetEl]} with magnetic affinity`
        : relationType === 'affectionate_bind'
          ? `${romanizeChar(sA)}-${romanizeChar(sB)} affectionate stem bond sparks effortless familiarity and lingering warmth`
          : `${romanizeChar(sA)}-${romanizeChar(sB)} binding stem pull creates strong attachment alongside push-pull tension`;

    return {
      self_stem: sA,
      partner_stem: sB,
      is_five_combination: true,
      combination_element: targetEl,
      combination_label: comboRule.label,
      relation_type: relationType,
      competing_combine: competingCombine,
      competing_direction: competingDirection,
      self_stem_total_count: countA,
      partner_stem_total_count: countB,
      direction_summary_zh: zhSummary,
      direction_summary_en: enSummary,
    };
  }

  // Non-five-combination 10×10 Yin-Yang classification (all 90 remaining pairs -> 6 exact classes)
  const yangA = Boolean(GAN_YIN_YANG[sA]);
  const yangB = Boolean(GAN_YIN_YANG[sB]);
  const samePolarity = yangA === yangB;

  let relationType: SynastryDayMasterRelationType;
  let zhSummary: string;
  let enSummary: string;

  if (sA === sB) {
    relationType = 'same_stem_mirror';
    zhSummary = `双${sA}同干比肩镜像，频率高度同源，遇事易各自坚持主见`;
    enSummary = `Mirror ${romanizeChar(sA)}-${romanizeChar(sB)} Day Masters share immediate wavelength while both holding firm viewpoints`;
  } else if (elA === elB) {
    relationType = 'same_element_opposite_polarity';
    zhSummary = `${sA}${sB}同气异极，既能惺惺相惜切磋，也容易暗暗比较步调`;
    enSummary = `Opposite-polarity ${ELEMENT_ZH_TO_EN[elA]} Day Masters admire each other's style while subtly pacing one another`;
  } else if (WUXING_GENERATES[elA] === elB || WUXING_GENERATES[elB] === elA) {
    const giverZh = WUXING_GENERATES[elA] === elB ? `${sA}生${sB}` : `${sB}生${sA}`;
    if (!samePolarity) {
      relationType = 'opposite_polarity_generate';
      zhSummary = `${giverZh}阴阳有情相生，天然愿意照顾与欣赏彼此`;
      enSummary = `Opposite-polarity generative flow between ${romanizeChar(sA)} and ${romanizeChar(sB)} fosters natural warmth and care`;
    } else {
      relationType = 'same_polarity_generate';
      zhSummary = `${giverZh}同极相生，深层互相赋能，但表达方式偶有节奏差`;
      enSummary = `Same-polarity generative flow between ${romanizeChar(sA)} and ${romanizeChar(sB)} offers deep support with occasional pacing gaps`;
    }
  } else if (!samePolarity) {
    // Remaining opposite-polarity control pairs are strictly Yin controls Yang (正官/正财)
    relationType = 'yin_controls_yang_soft';
    zhSummary = `${sA}${sB}阴克阳有礼相制，刚柔并济、角色结构互补`;
    enSummary = `Balanced Yin-controls-Yang structure between ${romanizeChar(sA)} and ${romanizeChar(sB)} creates respectful complementarity`;
  } else {
    relationType = 'same_polarity_control';
    zhSummary = `${sA}${sB}同极相克张力鲜明，初见容易彼此吸引刺激，相处宜靠通关缓冲`;
    enSummary = `High-voltage same-polarity tension between ${romanizeChar(sA)} and ${romanizeChar(sB)} sparks vivid intrigue and benefits from a mediating bridge`;
  }

  return {
    self_stem: sA,
    partner_stem: sB,
    is_five_combination: false,
    combination_element: null,
    combination_label: null,
    relation_type: relationType,
    competing_combine: false,
    competing_direction: 'none',
    self_stem_total_count: countA,
    partner_stem_total_count: countB,
    direction_summary_zh: zhSummary,
    direction_summary_en: enSummary,
  };
}

/**
 * Layer P1.4: Bidirectional Ten-God Taiji Flip (Contract §1.2.4).
 */
export function buildTaijiPerspective(
  observerDayMaster: string,
  targetPillars: SynastryObservedPillar[],
): SynastryTaijiPerspective {
  const targetDayPillar = targetPillars.find((p) => p.position === 'day')!;
  const targetDm = targetDayPillar.stem;
  const targetDmAsObserver = computeTenGod(observerDayMaster, targetDm);

  const weights = new Map<string, number>();

  const projections: SynastryTaijiPillarProjection[] = targetPillars.map((pillar) => {
    const stemTenGod = computeTenGod(observerDayMaster, pillar.stem);
    const hiddenTenGods = pillar.hidden_stems.map((h) => ({
      stem: h.stem,
      ten_god: computeTenGod(observerDayMaster, h.stem),
      element: h.element,
      qi_level: h.qi_level,
    }));
    const branchMainTenGod = hiddenTenGods[0]?.ten_god || '';

    const palaceWeight = PALACE_TAIJI_WEIGHT[pillar.position];
    if (stemTenGod) {
      const stemBoost = pillar.position === 'day' ? 1.15 : 0.65;
      weights.set(stemTenGod, (weights.get(stemTenGod) || 0) + palaceWeight * stemBoost);
    }
    if (branchMainTenGod) {
      weights.set(branchMainTenGod, (weights.get(branchMainTenGod) || 0) + palaceWeight * 0.45);
    }

    return {
      position: pillar.position,
      index: pillar.index,
      stem: pillar.stem,
      branch: pillar.branch,
      stem_ten_god: stemTenGod,
      branch_main_ten_god: branchMainTenGod,
      hidden_ten_gods: hiddenTenGods,
    };
  });

  const topRoles: SynastryTaijiRoleWeight[] = [...weights.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([tg, w]) => ({
      ten_god: tg,
      ten_god_en: tenGodToEn(tg),
      weight: round2(w),
      theme_zh: TEN_GOD_THEMES[tg]?.zh || '独特相处磁场',
      theme_en: TEN_GOD_THEMES[tg]?.en || 'distinct relational dynamic',
    }));

  return {
    observer_day_master: observerDayMaster,
    target_day_master: targetDm,
    target_dm_as_observer_tengod: targetDmAsObserver,
    target_dm_as_observer_tengod_en: tenGodToEn(targetDmAsObserver),
    target_pillars_in_observer_view: projections,
    top_projected_roles: topRoles,
  };
}

export function evaluateZipingSynastry(
  selfActualChart: any,
  partnerActualChart: any,
  selfPillars: SynastryObservedPillar[],
  partnerPillars: SynastryObservedPillar[],
  selfHourPrecision: SynastryHourPrecision,
  partnerHourPrecision: SynastryHourPrecision,
): ZipingSynastryFacts {
  const selfProfile = buildSingleChartZipingProfile(selfActualChart, selfPillars, selfHourPrecision);
  const partnerProfile = buildSingleChartZipingProfile(
    partnerActualChart,
    partnerPillars,
    partnerHourPrecision,
  );

  const selfToPartner = computeNourishmentDirection(selfProfile, selfPillars, partnerProfile);
  const partnerToSelf = computeNourishmentDirection(partnerProfile, partnerPillars, selfProfile);

  const mutualNourishmentBalance = round2((selfToPartner.net_score + partnerToSelf.net_score) / 2);
  const asymmetry = selfToPartner.net_score - partnerToSelf.net_score;

  const dayMasterInteraction = evaluateDayMasterInteraction(
    selfProfile,
    partnerProfile,
    selfPillars,
    partnerPillars,
  );

  const selfAsTaiji = buildTaijiPerspective(selfProfile.day_master, partnerPillars);
  const partnerAsTaiji = buildTaijiPerspective(partnerProfile.day_master, selfPillars);

  return {
    self_profile: selfProfile,
    partner_profile: partnerProfile,
    self_to_partner: selfToPartner,
    partner_to_self: partnerToSelf,
    mutual_nourishment_balance: mutualNourishmentBalance,
    asymmetry,
    day_master_interaction: dayMasterInteraction,
    self_as_taiji: selfAsTaiji,
    partner_as_taiji: partnerAsTaiji,
  };
}
