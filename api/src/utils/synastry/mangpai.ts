import type {
  CrossPillarRelationFact,
  MangpaiSynastryFacts,
  SynastryElementZh,
  SynastryLuInterplayFact,
  SynastryObservedPillar,
  SynastryPillarPosition,
  SynastryPunishmentSubtype,
  SynastryStorageInteractionFact,
  SynastryXunKongInterplayFact,
  SynastryYangRenInterplayFact,
  ZipingSynastryFacts,
} from '../../models/Synastry';
import {
  BRANCH_BREAKS,
  BRANCH_CLASHES,
  BRANCH_HARMS,
  BRANCH_SIX_COMBINATIONS,
  BRANCH_THREE_HARMONIES,
  BRANCH_THREE_MEETINGS,
  buildCanonicalDerivedBranchRules,
  STEM_COMBINATIONS,
} from '../ganZhiRelationRules';
import {
  LU_BRANCH_BY_STEM,
  YANG_REN_BRANCH_BY_YANG_STEM,
  YIN_JIE_CAI_PEAK_BRANCH_BY_YIN_STEM,
} from '../mangpaiStructureFacts';
import {
  BRANCHES_ORDER,
  computeTenGod,
  elementForTenGodGroup,
  ELEMENT_ZH_TO_EN,
  romanizeChar,
  round2,
  STEMS_ORDER,
} from './shared';

const PALACE_BASE_WEIGHT: Readonly<Record<SynastryPillarPosition, number>> = {
  day: 1.0,
  month: 0.75,
  hour: 0.6,
  year: 0.5,
};

const STEM_CLASH_CONTROL_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['甲', '庚'],
  ['乙', '辛'],
  ['丙', '壬'],
  ['丁', '癸'],
];

const HIDDEN_COMBINE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['寅', '丑'],
  ['午', '亥'],
  ['卯', '申'],
];

const SELF_PUNISH_BRANCHES = new Set(['辰', '午', '酉', '亥']);

/**
 * Storage (库) branch -> stored element.
 * Strictly NEVER uses 十二长生 terms (`墓` / `墓库` / `入墓`).
 */
export const STORAGE_ELEMENT_BY_BRANCH: Readonly<Record<'辰' | '戌' | '丑' | '未', SynastryElementZh>> = {
  辰: '水',
  戌: '火',
  丑: '金',
  未: '木',
};

function isStorageBranch(branch: string): branch is '辰' | '戌' | '丑' | '未' {
  return branch === '辰' || branch === '戌' || branch === '丑' || branch === '未';
}

function pairMatches(
  list: ReadonlyArray<readonly [string, string]>,
  a: string,
  b: string,
): boolean {
  return list.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

function pairWeight(pA: SynastryPillarPosition, pB: SynastryPillarPosition): number {
  const base = Math.sqrt(PALACE_BASE_WEIGHT[pA] * PALACE_BASE_WEIGHT[pB]);
  const dayDayBoost = pA === 'day' && pB === 'day' ? 1.3 : 1.0;
  return round2(base * dayDayBoost);
}

/**
 * Computes exact 60-JiaZi XunKong (旬空) void branch pair for any stem-branch pillar.
 */
export function computeXunKongPair(stem: string, branch: string): [string, string] {
  const stemIdx = STEMS_ORDER.indexOf(stem as typeof STEMS_ORDER[number]);
  const branchIdx = BRANCHES_ORDER.indexOf(branch as typeof BRANCHES_ORDER[number]);
  if (stemIdx < 0 || branchIdx < 0) return ['子', '丑'];
  const xunHeadBranchIdx = (branchIdx - stemIdx + 12) % 12;
  const void1 = BRANCHES_ORDER[(xunHeadBranchIdx + 10) % 12];
  const void2 = BRANCHES_ORDER[(xunHeadBranchIdx + 11) % 12];
  return [void1, void2];
}

function isMinorBreakSixCombine(b1: string, b2: string): boolean {
  return (
    (b1 === '寅' && b2 === '亥') ||
    (b1 === '亥' && b2 === '寅') ||
    (b1 === '巳' && b2 === '申') ||
    (b1 === '申' && b2 === '巳')
  );
}

function punishmentSubtypeForPair(
  b1: string,
  b2: string,
  combinedBranches: Set<string>,
): { subtype: SynastryPunishmentSubtype; labelZh: string; labelEn: string } | null {
  if (b1 === b2 && SELF_PUNISH_BRANCHES.has(b1)) {
    return {
      subtype: 'self_punish',
      labelZh: `${b1}${b2}自刑`,
      labelEn: `${romanizeChar(b1)}-${romanizeChar(b2)} Self-Friction`,
    };
  }
  if ((b1 === '子' && b2 === '卯') || (b1 === '卯' && b2 === '子')) {
    return {
      subtype: 'wuli',
      labelZh: '子卯相刑',
      labelEn: 'Zi-Mao Friction',
    };
  }
  // 恃势三刑: 寅巳申 (寅巳, 巳申, or full 寅巳申; skip pure 寅申 without 巳 since 寅申 is already six-clash)
  if ((b1 === '寅' && b2 === '巳') || (b1 === '巳' && b2 === '寅')) {
    const full = combinedBranches.has('申');
    return {
      subtype: 'shishi',
      labelZh: full ? '寅巳申三刑' : '寅巳相刑',
      labelEn: full ? 'Yin-Si-Shen Trio Friction' : 'Yin-Si Friction',
    };
  }
  if (
    ((b1 === '巳' && b2 === '申') || (b1 === '申' && b2 === '巳')) &&
    combinedBranches.has('寅')
  ) {
    return {
      subtype: 'shishi',
      labelZh: '寅巳申三刑',
      labelEn: 'Yin-Si-Shen Trio Friction',
    };
  }
  // 无恩三刑: 丑戌未 (丑戌, 戌未, or full 丑戌未; skip pure 丑未 without 戌 since 丑未 is already six-clash)
  if ((b1 === '丑' && b2 === '戌') || (b1 === '戌' && b2 === '丑')) {
    const full = combinedBranches.has('未');
    return {
      subtype: 'wuen',
      labelZh: full ? '丑戌未三刑' : '丑戌相刑',
      labelEn: full ? 'Chou-Xu-Wei Trio Friction' : 'Chou-Xu Friction',
    };
  }
  if ((b1 === '戌' && b2 === '未') || (b1 === '未' && b2 === '戌')) {
    const full = combinedBranches.has('丑');
    return {
      subtype: 'wuen',
      labelZh: full ? '丑戌未三刑' : '戌未相刑',
      labelEn: full ? 'Chou-Xu-Wei Trio Friction' : 'Xu-Wei Friction',
    };
  }
  return null;
}

/**
 * Layer P3: Complete MangPai Palace & Cross-Chart Interactions Engine (Contract §1.5).
 */
export function evaluateMangpaiSynastry(
  selfPillars: SynastryObservedPillar[],
  partnerPillars: SynastryObservedPillar[],
  ziping: ZipingSynastryFacts,
): MangpaiSynastryFacts {
  const activePairCount = selfPillars.length * partnerPillars.length;
  const normalizationFactor = round2(Math.sqrt(16 / Math.max(activePairCount, 1)));

  const selfBranchSet = new Set(selfPillars.map((p) => p.branch));
  const partnerBranchSet = new Set(partnerPillars.map((p) => p.branch));
  const combinedBranches = new Set([...selfBranchSet, ...partnerBranchSet]);

  // First identify cross-chart completed three-harmonies & three-meetings
  const completedThreeHarmonyElements = new Set<string>();
  const crossThreeHarmonyRelations: CrossPillarRelationFact[] = [];
  const crossThreeMeetingRelations: CrossPillarRelationFact[] = [];

  for (const rule of BRANCH_THREE_HARMONIES) {
    const allPresent = rule.branches.every((b) => combinedBranches.has(b));
    if (!allPresent) continue;
    const selfMembers = selfPillars.filter((p) => rule.branches.includes(p.branch));
    const partnerMembers = partnerPillars.filter((p) => rule.branches.includes(p.branch));
    if (selfMembers.length === 0 || partnerMembers.length === 0) continue;

    // Confirm neither side alone already holds all 3 OR both meaningfully participate
    const selfDistinct = new Set(selfMembers.map((p) => p.branch));
    const partnerDistinct = new Set(partnerMembers.map((p) => p.branch));
    const partnerCompletes = rule.branches.some((b) => !selfDistinct.has(b) && partnerDistinct.has(b));
    const selfCompletes = rule.branches.some((b) => !partnerDistinct.has(b) && selfDistinct.has(b));
    if (!partnerCompletes && !selfCompletes) continue;

    completedThreeHarmonyElements.add(rule.branches.join(''));

    // Pick highest-weight cross pair from the participating pillars
    let bestPair: { s: SynastryObservedPillar; p: SynastryObservedPillar; w: number } | null = null;
    for (const s of selfMembers) {
      for (const p of partnerMembers) {
        if (s.branch === p.branch) continue;
        const w = pairWeight(s.position, p.position);
        if (!bestPair || w > bestPair.w) bestPair = { s, p, w };
      }
    }
    if (!bestPair) {
      bestPair = {
        s: selfMembers[0],
        p: partnerMembers[0],
        w: pairWeight(selfMembers[0].position, partnerMembers[0].position),
      };
    }

    const completingOwner: 'self' | 'partner' | 'both' =
      selfCompletes && partnerCompletes ? 'both' : partnerCompletes ? 'partner' : 'self';

    crossThreeHarmonyRelations.push({
      id: `three-harmony-${rule.branches.map((b) => romanizeChar(b).toLowerCase()).join('-')}-${bestPair.s.index}-${bestPair.p.index}`,
      relation_type: 'branch_three_harmony',
      kind: 'harmony',
      self_pillar: bestPair.s.position,
      partner_pillar: bestPair.p.position,
      self_pillar_index: bestPair.s.index,
      partner_pillar_index: bestPair.p.index,
      self_char: bestPair.s.branch,
      partner_char: bestPair.p.branch,
      char_layer: 'branch',
      label_zh: `${rule.branches.join('')}三合${rule.element}局`,
      label_en: `${rule.branches.map(romanizeChar).join('-')} ${ELEMENT_ZH_TO_EN[rule.element as SynastryElementZh]} Trio`,
      subtitle_zh: '合力成势',
      subtitle_en: 'Shared momentum',
      base_intensity: 0.88,
      pair_weight: bestPair.w,
      priority_score: round2(0.88 * bestPair.w),
      result_element: rule.element as SynastryElementZh,
      group_branches: [...rule.branches],
      completing_owner: completingOwner,
    });
  }

  for (const rule of BRANCH_THREE_MEETINGS) {
    const allPresent = rule.branches.every((b) => combinedBranches.has(b));
    if (!allPresent) continue;
    const selfMembers = selfPillars.filter((p) => rule.branches.includes(p.branch));
    const partnerMembers = partnerPillars.filter((p) => rule.branches.includes(p.branch));
    if (selfMembers.length === 0 || partnerMembers.length === 0) continue;

    const selfDistinct = new Set(selfMembers.map((p) => p.branch));
    const partnerDistinct = new Set(partnerMembers.map((p) => p.branch));
    const partnerCompletes = rule.branches.some((b) => !selfDistinct.has(b) && partnerDistinct.has(b));
    const selfCompletes = rule.branches.some((b) => !partnerDistinct.has(b) && selfDistinct.has(b));
    if (!partnerCompletes && !selfCompletes) continue;

    let bestPair: { s: SynastryObservedPillar; p: SynastryObservedPillar; w: number } | null = null;
    for (const s of selfMembers) {
      for (const p of partnerMembers) {
        if (s.branch === p.branch) continue;
        const w = pairWeight(s.position, p.position);
        if (!bestPair || w > bestPair.w) bestPair = { s, p, w };
      }
    }
    if (!bestPair) continue;

    crossThreeMeetingRelations.push({
      id: `three-meeting-${rule.branches.map((b) => romanizeChar(b).toLowerCase()).join('-')}-${bestPair.s.index}-${bestPair.p.index}`,
      relation_type: 'branch_three_meeting',
      kind: 'harmony',
      self_pillar: bestPair.s.position,
      partner_pillar: bestPair.p.position,
      self_pillar_index: bestPair.s.index,
      partner_pillar_index: bestPair.p.index,
      self_char: bestPair.s.branch,
      partner_char: bestPair.p.branch,
      char_layer: 'branch',
      label_zh: `${rule.branches.join('')}三会${rule.element}局`,
      label_en: `${rule.branches.map(romanizeChar).join('-')} ${ELEMENT_ZH_TO_EN[rule.element as SynastryElementZh]} Alliance`,
      subtitle_zh: '同气成局',
      subtitle_en: 'Seasonal alliance',
      base_intensity: 0.82,
      pair_weight: bestPair.w,
      priority_score: round2(0.82 * bestPair.w),
      result_element: rule.element as SynastryElementZh,
      group_branches: [...rule.branches],
      completing_owner: selfCompletes && partnerCompletes ? 'both' : partnerCompletes ? 'partner' : 'self',
    });
  }

  // Track branches that participate in any six-combine or completed three-harmony (for clash mitigation)
  const combinedBranchPool = new Set<string>();
  for (const rel of crossThreeHarmonyRelations) {
    (rel.group_branches || []).forEach((b) => combinedBranchPool.add(b));
  }
  for (const rule of BRANCH_SIX_COMBINATIONS) {
    if (combinedBranches.has(rule.branches[0]) && combinedBranches.has(rule.branches[1])) {
      combinedBranchPool.add(rule.branches[0]);
      combinedBranchPool.add(rule.branches[1]);
    }
  }

  const derivedHalfHarmonies = buildCanonicalDerivedBranchRules().filter(
    (r) => r.relation === 'branch_half_harmony',
  );

  const relations: CrossPillarRelationFact[] = [
    ...crossThreeHarmonyRelations,
    ...crossThreeMeetingRelations,
  ];

  let hasHeavenEarthHarmony = false;
  let hasDayHeavenEarthHarmony = false;
  let hasDayDayClash = false;
  let hasDayDayHeavenEarthClash = false;

  for (const s of selfPillars) {
    for (const p of partnerPillars) {
      const w = pairWeight(s.position, p.position);
      const isDayDay = s.position === 'day' && p.position === 'day';

      const stemCombo = STEM_COMBINATIONS.find(
        (rule) =>
          (rule.stems[0] === s.stem && rule.stems[1] === p.stem) ||
          (rule.stems[0] === p.stem && rule.stems[1] === s.stem),
      );
      const branchSixCombo = BRANCH_SIX_COMBINATIONS.find(
        (rule) =>
          (rule.branches[0] === s.branch && rule.branches[1] === p.branch) ||
          (rule.branches[0] === p.branch && rule.branches[1] === s.branch),
      );
      const isStemClash = pairMatches(STEM_CLASH_CONTROL_PAIRS, s.stem, p.stem);
      const isBranchClash = pairMatches(BRANCH_CLASHES, s.branch, p.branch);
      const isFuyin = s.gan_zhi === p.gan_zhi;

      // 1. Heaven-Earth Harmony (overrides split stem_five_combination + branch_six_combination on same pair)
      if (stemCombo && branchSixCombo) {
        hasHeavenEarthHarmony = true;
        if (isDayDay || s.position === 'day' || p.position === 'day') {
          hasDayHeavenEarthHarmony = true;
        }
        relations.push({
          id: `he-harmony-${romanizeChar(s.stem).toLowerCase()}${romanizeChar(s.branch).toLowerCase()}-${romanizeChar(p.stem).toLowerCase()}${romanizeChar(p.branch).toLowerCase()}-${s.index}-${p.index}`,
          relation_type: 'heaven_earth_harmony',
          kind: 'harmony',
          self_pillar: s.position,
          partner_pillar: p.position,
          self_pillar_index: s.index,
          partner_pillar_index: p.index,
          self_char: s.gan_zhi,
          partner_char: p.gan_zhi,
          char_layer: 'both',
          label_zh: `${s.gan_zhi}${p.gan_zhi}天合地合`,
          label_en: `${romanizeChar(s.stem)}-${romanizeChar(s.branch)} × ${romanizeChar(p.stem)}-${romanizeChar(p.branch)} Double Union`,
          subtitle_zh: '双柱契合',
          subtitle_en: 'Deep magnetic bond',
          base_intensity: 1.0,
          pair_weight: w,
          priority_score: round2(1.0 * w),
          result_element: stemCombo.element as SynastryElementZh,
          minor_break_undertone: isMinorBreakSixCombine(s.branch, p.branch),
          combination_state:
            isDayDay &&
            (ziping.day_master_interaction.relation_type === 'true_transform' ||
              ziping.day_master_interaction.relation_type === 'affectionate_bind' ||
              ziping.day_master_interaction.relation_type === 'entangling_bind')
              ? ziping.day_master_interaction.relation_type
              : null,
          competing_combine: isDayDay ? ziping.day_master_interaction.competing_combine : false,
        });
      } else {
        // Split Stem Five Combination
        if (stemCombo) {
          const comboState =
            isDayDay &&
            (ziping.day_master_interaction.relation_type === 'true_transform' ||
              ziping.day_master_interaction.relation_type === 'affectionate_bind' ||
              ziping.day_master_interaction.relation_type === 'entangling_bind')
              ? ziping.day_master_interaction.relation_type
              : 'affectionate_bind';

          relations.push({
            id: `stem-combine-${romanizeChar(s.stem).toLowerCase()}-${romanizeChar(p.stem).toLowerCase()}-${s.index}-${p.index}`,
            relation_type: 'stem_five_combination',
            kind: 'harmony',
            self_pillar: s.position,
            partner_pillar: p.position,
            self_pillar_index: s.index,
            partner_pillar_index: p.index,
            self_char: s.stem,
            partner_char: p.stem,
            char_layer: 'stem',
            label_zh: stemCombo.label,
            label_en: `${romanizeChar(s.stem)}-${romanizeChar(p.stem)} ${ELEMENT_ZH_TO_EN[stemCombo.element as SynastryElementZh]} Union`,
            subtitle_zh: isDayDay ? '磁力吸引' : '意气相投',
            subtitle_en: isDayDay ? 'Magnetic pull' : 'Natural rapport',
            base_intensity: 0.9,
            pair_weight: w,
            priority_score: round2(0.9 * w),
            result_element: stemCombo.element as SynastryElementZh,
            combination_state: comboState,
            competing_combine: isDayDay ? ziping.day_master_interaction.competing_combine : false,
          });
        }

        // Split Branch Six Combination
        if (branchSixCombo) {
          const minorBreak = isMinorBreakSixCombine(s.branch, p.branch);
          relations.push({
            id: `branch-six-${romanizeChar(s.branch).toLowerCase()}-${romanizeChar(p.branch).toLowerCase()}-${s.index}-${p.index}`,
            relation_type: 'branch_six_combination',
            kind: 'harmony',
            self_pillar: s.position,
            partner_pillar: p.position,
            self_pillar_index: s.index,
            partner_pillar_index: p.index,
            self_char: s.branch,
            partner_char: p.branch,
            char_layer: 'branch',
            label_zh: branchSixCombo.label,
            label_en: `${romanizeChar(s.branch)}-${romanizeChar(p.branch)} Six-Harmony`,
            subtitle_zh: minorBreak ? '合中带微磨' : '生活合拍',
            subtitle_en: minorBreak ? 'Close with minor quirks' : 'Everyday harmony',
            base_intensity: 0.85,
            pair_weight: w,
            priority_score: round2(0.85 * w),
            result_element: branchSixCombo.element as SynastryElementZh,
            minor_break_undertone: minorBreak,
          });
        }
      }

      // 2. Heaven-Earth Clash (overrides split stem clash + branch six clash on same pair)
      if (isStemClash && isBranchClash) {
        if (isDayDay) {
          hasDayDayClash = true;
          hasDayDayHeavenEarthClash = true;
        }
        const mitigated =
          combinedBranchPool.has(s.branch) || combinedBranchPool.has(p.branch);
        relations.push({
          id: `he-clash-${romanizeChar(s.stem).toLowerCase()}${romanizeChar(s.branch).toLowerCase()}-${romanizeChar(p.stem).toLowerCase()}${romanizeChar(p.branch).toLowerCase()}-${s.index}-${p.index}`,
          relation_type: 'heaven_earth_clash',
          kind: 'tension',
          self_pillar: s.position,
          partner_pillar: p.position,
          self_pillar_index: s.index,
          partner_pillar_index: p.index,
          self_char: s.gan_zhi,
          partner_char: p.gan_zhi,
          char_layer: 'both',
          label_zh: `${s.gan_zhi}${p.gan_zhi}天克地冲`,
          label_en: `${romanizeChar(s.stem)}-${romanizeChar(s.branch)} vs ${romanizeChar(p.stem)}-${romanizeChar(p.branch)} Direct Clash`,
          subtitle_zh: isDayDay ? '核心步频碰撞' : '直面节奏张力',
          subtitle_en: isDayDay ? 'Core tempo clash' : 'Direct pacing friction',
          base_intensity: 1.0,
          pair_weight: w,
          priority_score: round2(1.0 * w),
          mitigated_by_combine: mitigated,
          high_voltage_spouse_clash: isDayDay,
        });
      } else {
        if (isBranchClash) {
          if (isDayDay) hasDayDayClash = true;
          const mitigated =
            combinedBranchPool.has(s.branch) || combinedBranchPool.has(p.branch);
          const orderedLabel = BRANCH_CLASHES.find(
            ([x, y]) => (x === s.branch && y === p.branch) || (x === p.branch && y === s.branch),
          );
          const pairStr = orderedLabel ? `${orderedLabel[0]}${orderedLabel[1]}` : `${s.branch}${p.branch}`;
          relations.push({
            id: `branch-clash-${romanizeChar(s.branch).toLowerCase()}-${romanizeChar(p.branch).toLowerCase()}-${s.index}-${p.index}`,
            relation_type: 'branch_six_clash',
            kind: 'tension',
            self_pillar: s.position,
            partner_pillar: p.position,
            self_pillar_index: s.index,
            partner_pillar_index: p.index,
            self_char: s.branch,
            partner_char: p.branch,
            char_layer: 'branch',
            label_zh: `${pairStr}相冲`,
            label_en: `${romanizeChar(s.branch)}-${romanizeChar(p.branch)} Clash`,
            subtitle_zh: '情绪节奏差',
            subtitle_en: 'Emotional tempo gap',
            base_intensity: 0.88,
            pair_weight: w,
            priority_score: round2(0.88 * w),
            mitigated_by_combine: mitigated,
            high_voltage_spouse_clash: isDayDay,
          });
        }

        if (isStemClash) {
          relations.push({
            id: `stem-clash-${romanizeChar(s.stem).toLowerCase()}-${romanizeChar(p.stem).toLowerCase()}-${s.index}-${p.index}`,
            relation_type: 'stem_clash_control',
            kind: 'tension',
            self_pillar: s.position,
            partner_pillar: p.position,
            self_pillar_index: s.index,
            partner_pillar_index: p.index,
            self_char: s.stem,
            partner_char: p.stem,
            char_layer: 'stem',
            label_zh: `${s.stem}${p.stem}直冲`,
            label_en: `${romanizeChar(s.stem)}-${romanizeChar(p.stem)} Stem Tension`,
            subtitle_zh: '立场直白碰撞',
            subtitle_en: 'Candid stance friction',
            base_intensity: 0.65,
            pair_weight: w,
            priority_score: round2(0.65 * w),
          });
        }
      }

      // 3. Fuyin (same pillar)
      if (isFuyin) {
        relations.push({
          id: `fuyin-${romanizeChar(s.stem).toLowerCase()}${romanizeChar(s.branch).toLowerCase()}-${s.index}-${p.index}`,
          relation_type: 'fuyin',
          kind: 'harmony',
          self_pillar: s.position,
          partner_pillar: p.position,
          self_pillar_index: s.index,
          partner_pillar_index: p.index,
          self_char: s.gan_zhi,
          partner_char: p.gan_zhi,
          char_layer: 'both',
          label_zh: `双${s.gan_zhi}同柱伏吟`,
          label_en: `Mirror ${romanizeChar(s.stem)}-${romanizeChar(s.branch)} Pillar`,
          subtitle_zh: '镜像共鸣',
          subtitle_en: 'Mirror resonance',
          base_intensity: 0.7,
          pair_weight: w,
          priority_score: round2(0.7 * w),
          mirror_blindspot_flag: true,
        });
      }

      // 4. Hidden Branch Combination (暗合: 寅丑 / 午亥 / 卯申)
      if (pairMatches(HIDDEN_COMBINE_PAIRS, s.branch, p.branch)) {
        relations.push({
          id: `hidden-combine-${romanizeChar(s.branch).toLowerCase()}-${romanizeChar(p.branch).toLowerCase()}-${s.index}-${p.index}`,
          relation_type: 'branch_hidden_combination',
          kind: 'harmony',
          self_pillar: s.position,
          partner_pillar: p.position,
          self_pillar_index: s.index,
          partner_pillar_index: p.index,
          self_char: s.branch,
          partner_char: p.branch,
          char_layer: 'branch',
          label_zh: `${s.branch}${p.branch}暗合`,
          label_en: `${romanizeChar(s.branch)}-${romanizeChar(p.branch)} Subtle Affinity`,
          subtitle_zh: '私下默契',
          subtitle_en: 'Unspoken closeness',
          base_intensity: 0.76,
          pair_weight: w,
          priority_score: round2(0.76 * w),
        });
      }

      // 5. Half Harmony (suppressed if completed three-harmony already exists for that group)
      const matchedHalf = derivedHalfHarmonies.find(
        (rule) =>
          !completedThreeHarmonyElements.has(rule.groupBranches.join('')) &&
          ((rule.branches[0] === s.branch && rule.branches[1] === p.branch) ||
            (rule.branches[0] === p.branch && rule.branches[1] === s.branch)),
      );
      if (matchedHalf) {
        relations.push({
          id: `half-harmony-${romanizeChar(s.branch).toLowerCase()}-${romanizeChar(p.branch).toLowerCase()}-${s.index}-${p.index}`,
          relation_type: 'branch_half_harmony',
          kind: 'harmony',
          self_pillar: s.position,
          partner_pillar: p.position,
          self_pillar_index: s.index,
          partner_pillar_index: p.index,
          self_char: s.branch,
          partner_char: p.branch,
          char_layer: 'branch',
          label_zh: `${s.branch}${p.branch}半合${matchedHalf.element}`,
          label_en: `${romanizeChar(s.branch)}-${romanizeChar(p.branch)} Half-Harmony`,
          subtitle_zh: '气场顺承',
          subtitle_en: 'Supportive synergy',
          base_intensity: 0.62,
          pair_weight: w,
          priority_score: round2(0.62 * w),
          result_element: matchedHalf.element as SynastryElementZh,
        });
      }

      // 6. Six Harm (六穿 / 六害)
      if (pairMatches(BRANCH_HARMS, s.branch, p.branch)) {
        relations.push({
          id: `branch-harm-${romanizeChar(s.branch).toLowerCase()}-${romanizeChar(p.branch).toLowerCase()}-${s.index}-${p.index}`,
          relation_type: 'branch_six_harm',
          kind: 'tension',
          self_pillar: s.position,
          partner_pillar: p.position,
          self_pillar_index: s.index,
          partner_pillar_index: p.index,
          self_char: s.branch,
          partner_char: p.branch,
          char_layer: 'branch',
          label_zh: `${s.branch}${p.branch}相穿`,
          label_en: `${romanizeChar(s.branch)}-${romanizeChar(p.branch)} Six-Harm`,
          subtitle_zh: '隐性委屈',
          subtitle_en: 'Unspoken sensitivity',
          base_intensity: 0.78,
          pair_weight: w,
          priority_score: round2(0.78 * w),
        });
      }

      // 7. Branch Punishment (无礼/恃势/无恩/自刑)
      const punishment = punishmentSubtypeForPair(s.branch, p.branch, combinedBranches);
      if (punishment) {
        relations.push({
          id: `branch-punish-${romanizeChar(s.branch).toLowerCase()}-${romanizeChar(p.branch).toLowerCase()}-${s.index}-${p.index}`,
          relation_type: 'branch_punishment',
          kind: 'tension',
          self_pillar: s.position,
          partner_pillar: p.position,
          self_pillar_index: s.index,
          partner_pillar_index: p.index,
          self_char: s.branch,
          partner_char: p.branch,
          char_layer: 'branch',
          label_zh: punishment.labelZh,
          label_en: punishment.labelEn,
          subtitle_zh: '较劲内耗',
          subtitle_en: 'Inner friction',
          base_intensity: 0.74,
          pair_weight: w,
          priority_score: round2(0.74 * w),
          punishment_subtype: punishment.subtype,
        });
      }

      // 8. Branch Break (excluding 寅亥 & 巳申 which remain branch_six_combination with minor_break_undertone)
      if (
        !isMinorBreakSixCombine(s.branch, p.branch) &&
        pairMatches(BRANCH_BREAKS, s.branch, p.branch)
      ) {
        relations.push({
          id: `branch-break-${romanizeChar(s.branch).toLowerCase()}-${romanizeChar(p.branch).toLowerCase()}-${s.index}-${p.index}`,
          relation_type: 'branch_break',
          kind: 'tension',
          self_pillar: s.position,
          partner_pillar: p.position,
          self_pillar_index: s.index,
          partner_pillar_index: p.index,
          self_char: s.branch,
          partner_char: p.branch,
          char_layer: 'branch',
          label_zh: `${s.branch}${p.branch}相破`,
          label_en: `${romanizeChar(s.branch)}-${romanizeChar(p.branch)} Minor Break`,
          subtitle_zh: '琐事微磨',
          subtitle_en: 'Minor everyday friction',
          base_intensity: 0.45,
          pair_weight: w,
          priority_score: round2(0.45 * w),
        });
      }
    }
  }

  relations.sort((a, b) => b.priority_score - a.priority_score);

  // ---- Storage Dynamics (四库收藏与冲刑开库; ZERO 墓/墓库/入墓 vocabulary) ----
  const storageDynamics = evaluateStorageDynamics(selfPillars, partnerPillars, ziping);

  // ---- Lu Interplay (禄神互坐/冲禄) ----
  const luInterplay = evaluateLuInterplay(selfPillars, partnerPillars);

  // ---- YangRen Interplay (STRICTLY 5 Yang stems only; 5 Yin stems use jie_cai_peak) ----
  const yangrenInterplay = evaluateYangRenInterplay(selfPillars, partnerPillars);

  // ---- XunKong Interplay (旬空填实 / 合空 / 冲空) ----
  const xunkongInterplay = evaluateXunKongInterplay(selfPillars, partnerPillars);

  return {
    normalization_factor: normalizationFactor,
    active_pair_count: activePairCount,
    relations,
    has_heaven_earth_harmony: hasHeavenEarthHarmony,
    has_day_heaven_earth_harmony: hasDayHeavenEarthHarmony,
    has_day_day_clash: hasDayDayClash,
    has_day_day_heaven_earth_clash: hasDayDayHeavenEarthClash,
    storage_dynamics: storageDynamics,
    lu_interplay: luInterplay,
    yangren_interplay: yangrenInterplay,
    xunkong_interplay: xunkongInterplay,
  };
}

function evaluateStorageDynamics(
  selfPillars: SynastryObservedPillar[],
  partnerPillars: SynastryObservedPillar[],
  ziping: ZipingSynastryFacts,
): SynastryStorageInteractionFact[] {
  const results: SynastryStorageInteractionFact[] = [];
  const seenKeys = new Set<string>();

  const selfCore = selfPillars.filter((p) => p.position === 'day' || p.position === 'month');
  const partnerCore = partnerPillars.filter((p) => p.position === 'day' || p.position === 'month');
  const selfDay = selfPillars.find((p) => p.position === 'day')!;
  const partnerDay = partnerPillars.find((p) => p.position === 'day')!;

  // 1. Who enters whose storage (psychological gravitational pull — DM primary + dominant Wealth/Officer >= 20%)
  const buildEntryCandidates = (
    profile: ZipingSynastryFacts['self_profile'],
  ): Array<{ el: SynastryElementZh; roleZh: string; roleEn: string }> => {
    const out: Array<{ el: SynastryElementZh; roleZh: string; roleEn: string }> = [
      { el: profile.day_master_element, roleZh: '日主', roleEn: 'core' },
    ];
    const wealthEl = elementForTenGodGroup(profile.day_master_element, 'wealth');
    const officerEl = elementForTenGodGroup(profile.day_master_element, 'officer');
    if (wealthEl !== profile.day_master_element && (profile.wuxing_percent[wealthEl] ?? 0) >= 20) {
      out.push({ el: wealthEl, roleZh: '财星', roleEn: 'dominant Wealth' });
    }
    if (
      officerEl !== profile.day_master_element &&
      officerEl !== wealthEl &&
      (profile.wuxing_percent[officerEl] ?? 0) >= 20
    ) {
      out.push({ el: officerEl, roleZh: '官星', roleEn: 'dominant Officer' });
    }
    return out;
  };

  const selfCandidates = buildEntryCandidates(ziping.self_profile);
  for (const pPillar of partnerCore) {
    if (!isStorageBranch(pPillar.branch)) continue;
    const storedEl = STORAGE_ELEMENT_BY_BRANCH[pPillar.branch];
    const matched = selfCandidates.find((c) => c.el === storedEl);
    if (matched) {
      const key = `self-in-partner-${pPillar.position}-${pPillar.branch}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        results.push({
          type: 'self_enters_partner_storage',
          storage_owner: 'partner',
          storage_branch: pPillar.branch,
          storage_element: storedEl,
          storage_pillar: pPillar.position,
          actor_pillar: 'day',
          actor_branch: selfDay.branch,
          summary_zh: `你的${matched.roleZh}${storedEl}气归入对方${pPillar.branch}库，对方天然容易“兜住”并牵动你的情绪焦点`,
          summary_en: `Your ${matched.roleEn} ${ELEMENT_ZH_TO_EN[storedEl]} energy gravitates into partner's ${romanizeChar(pPillar.branch)} storage, giving them natural emotional anchoring over you`,
        });
      }
    }
  }

  const partnerCandidates = buildEntryCandidates(ziping.partner_profile);
  for (const sPillar of selfCore) {
    if (!isStorageBranch(sPillar.branch)) continue;
    const storedEl = STORAGE_ELEMENT_BY_BRANCH[sPillar.branch];
    const matched = partnerCandidates.find((c) => c.el === storedEl);
    if (matched) {
      const key = `partner-in-self-${sPillar.position}-${sPillar.branch}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        results.push({
          type: 'partner_enters_self_storage',
          storage_owner: 'self',
          storage_branch: sPillar.branch,
          storage_element: storedEl,
          storage_pillar: sPillar.position,
          actor_pillar: 'day',
          actor_branch: partnerDay.branch,
          summary_zh: `对方的${matched.roleZh}${storedEl}气归入你的${sPillar.branch}库，你在潜意识里更容易兜住对方的心绪与节奏`,
          summary_en: `Partner's ${matched.roleEn} ${ELEMENT_ZH_TO_EN[storedEl]} energy gravitates into your ${romanizeChar(sPillar.branch)} storage, letting you quietly anchor their focus`,
        });
      }
    }
  }

  // 2. Clash/Punishment opening storage (辰戌冲, 丑未冲, 丑戌/戌未刑)
  const checkOpenStorage = (
    owner: 'self' | 'partner',
    ownerProfile: ZipingSynastryFacts['self_profile'],
    ownerPillars: SynastryObservedPillar[],
    actorPillars: SynastryObservedPillar[],
  ) => {
    const ownerWealthEl = elementForTenGodGroup(ownerProfile.day_master_element, 'wealth');
    const ownerOfficerEl = elementForTenGodGroup(ownerProfile.day_master_element, 'officer');

    for (const oPillar of ownerPillars) {
      if (!isStorageBranch(oPillar.branch)) continue;
      const storedEl = STORAGE_ELEMENT_BY_BRANCH[oPillar.branch];
      for (const aPillar of actorPillars) {
        const opensByClash =
          (oPillar.branch === '辰' && aPillar.branch === '戌') ||
          (oPillar.branch === '戌' && aPillar.branch === '辰') ||
          (oPillar.branch === '丑' && aPillar.branch === '未') ||
          (oPillar.branch === '未' && aPillar.branch === '丑');
        const opensByPunish =
          (oPillar.branch === '丑' && aPillar.branch === '戌') ||
          (oPillar.branch === '戌' && aPillar.branch === '丑') ||
          (oPillar.branch === '戌' && aPillar.branch === '未') ||
          (oPillar.branch === '未' && aPillar.branch === '戌');

        if (!opensByClash && !opensByPunish) continue;

        const key = `open-${owner}-${oPillar.position}-${oPillar.branch}-${aPillar.position}-${aPillar.branch}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);

        const isBeneficial =
          ownerProfile.favorable_elements.includes(storedEl) ||
          ((storedEl === ownerWealthEl || storedEl === ownerOfficerEl) &&
            !ownerProfile.unfavorable_elements.includes(storedEl));

        if (isBeneficial) {
          results.push({
            type: 'beneficial_storage_open',
            storage_owner: owner,
            storage_branch: oPillar.branch,
            storage_element: storedEl,
            storage_pillar: oPillar.position,
            actor_pillar: aPillar.position,
            actor_branch: aPillar.branch,
            summary_zh: `${aPillar.branch}冲开${oPillar.branch}${storedEl}库（喜用/财官之库），利于现实破局与共同推进目标`,
            summary_en: `${romanizeChar(aPillar.branch)} opens the ${romanizeChar(oPillar.branch)} ${ELEMENT_ZH_TO_EN[storedEl]} storage, unlocking practical momentum and shared goals`,
          });
        } else {
          results.push({
            type: 'volatile_storage_open',
            storage_owner: owner,
            storage_branch: oPillar.branch,
            storage_element: storedEl,
            storage_pillar: oPillar.position,
            actor_pillar: aPillar.position,
            actor_branch: aPillar.branch,
            summary_zh: `${aPillar.branch}冲动${oPillar.branch}${storedEl}库，现实琐事与外部压力容易突然引爆小争执`,
            summary_en: `${romanizeChar(aPillar.branch)} agitates the ${romanizeChar(oPillar.branch)} ${ELEMENT_ZH_TO_EN[storedEl]} storage, so sudden logistics pressure can spark friction`,
          });
        }
      }
    }
  };

  checkOpenStorage('self', ziping.self_profile, selfPillars, partnerPillars);
  checkOpenStorage('partner', ziping.partner_profile, partnerPillars, selfPillars);

  return results;
}

function evaluateLuInterplay(
  selfPillars: SynastryObservedPillar[],
  partnerPillars: SynastryObservedPillar[],
): SynastryLuInterplayFact {
  const selfDay = selfPillars.find((p) => p.position === 'day')!;
  const partnerDay = partnerPillars.find((p) => p.position === 'day')!;
  const selfLu = LU_BRANCH_BY_STEM[selfDay.stem] || '';
  const partnerLu = LU_BRANCH_BY_STEM[partnerDay.stem] || '';

  const partnerCoreBranches = partnerPillars
    .filter((p) => p.position === 'day' || p.position === 'month')
    .map((p) => p.branch);
  const selfCoreBranches = selfPillars
    .filter((p) => p.position === 'day' || p.position === 'month')
    .map((p) => p.branch);

  const selfHasNatalLu = selfPillars.some((p) => p.branch === selfLu);
  const partnerHasNatalLu = partnerPillars.some((p) => p.branch === partnerLu);

  const partnerCarriesSelfLu = Boolean(selfLu && partnerCoreBranches.includes(selfLu));
  const selfCarriesPartnerLu = Boolean(partnerLu && selfCoreBranches.includes(partnerLu));
  const partnerClashesSelfLu = Boolean(
    selfHasNatalLu &&
      selfLu &&
      partnerCoreBranches.some((b) => pairMatches(BRANCH_CLASHES, b, selfLu)),
  );
  const selfClashesPartnerLu = Boolean(
    partnerHasNatalLu &&
      partnerLu &&
      selfCoreBranches.some((b) => pairMatches(BRANCH_CLASHES, b, partnerLu)),
  );

  const notesZh: string[] = [];
  const notesEn: string[] = [];
  if (partnerCarriesSelfLu) {
    notesZh.push(`对方日月坐你禄支（${selfLu}），日常相处舒展且具务实托底力`);
    notesEn.push(`Partner's core pillars carry your Lu branch (${romanizeChar(selfLu)}), bringing practical ease`);
  }
  if (selfCarriesPartnerLu) {
    notesZh.push(`你日月坐对方禄支（${partnerLu}），你能稳稳承托对方的现实舒适度`);
    notesEn.push(`Your core pillars carry partner's Lu branch (${romanizeChar(partnerLu)}), offering steady grounding`);
  }
  if (partnerClashesSelfLu || selfClashesPartnerLu) {
    notesZh.push('双方核心宫位触及禄支相冲，消费习惯与日常作息需提前对齐');
    notesEn.push('Core pillars clash a Lu branch, so daily routines and spending pace need clear alignment');
  }

  return {
    self_lu_branch: selfLu,
    partner_lu_branch: partnerLu,
    partner_carries_self_lu: partnerCarriesSelfLu,
    self_carries_partner_lu: selfCarriesPartnerLu,
    partner_clashes_self_lu: partnerClashesSelfLu,
    self_clashes_partner_lu: selfClashesPartnerLu,
    notes_zh: notesZh,
    notes_en: notesEn,
  };
}

function evaluateYangRenInterplay(
  selfPillars: SynastryObservedPillar[],
  partnerPillars: SynastryObservedPillar[],
): SynastryYangRenInterplayFact {
  const selfDay = selfPillars.find((p) => p.position === 'day')!;
  const partnerDay = partnerPillars.find((p) => p.position === 'day')!;

  // Strictly ONLY 5 Yang stems have Yang-Ren!
  const selfYangRen = YANG_REN_BRANCH_BY_YANG_STEM[selfDay.stem] ?? null;
  const partnerYangRen = YANG_REN_BRANCH_BY_YANG_STEM[partnerDay.stem] ?? null;
  const selfJieCaiPeak = YIN_JIE_CAI_PEAK_BRANCH_BY_YIN_STEM[selfDay.stem] ?? null;
  const partnerJieCaiPeak = YIN_JIE_CAI_PEAK_BRANCH_BY_YIN_STEM[partnerDay.stem] ?? null;

  const selfHasNatalYangRen = Boolean(selfYangRen && selfPillars.some((p) => p.branch === selfYangRen));
  const partnerHasNatalYangRen = Boolean(
    partnerYangRen && partnerPillars.some((p) => p.branch === partnerYangRen),
  );

  const partnerCoreBranches = partnerPillars
    .filter((p) => p.position === 'day' || p.position === 'month')
    .map((p) => p.branch);
  const selfCoreBranches = selfPillars
    .filter((p) => p.position === 'day' || p.position === 'month')
    .map((p) => p.branch);

  const selfBladeClashed = Boolean(
    selfHasNatalYangRen &&
      selfYangRen &&
      partnerCoreBranches.some((b) => pairMatches(BRANCH_CLASHES, b, selfYangRen)),
  );
  const partnerBladeClashed = Boolean(
    partnerHasNatalYangRen &&
      partnerYangRen &&
      selfCoreBranches.some((b) => pairMatches(BRANCH_CLASHES, b, partnerYangRen)),
  );

  const selfBladeTamesKilling = Boolean(
    selfHasNatalYangRen &&
      partnerPillars.some(
        (p) =>
          computeTenGod(selfDay.stem, p.stem) === '七杀' ||
          computeTenGod(selfDay.stem, p.hidden_stems[0]?.stem || '') === '七杀',
      ),
  );
  const partnerBladeTamesKilling = Boolean(
    partnerHasNatalYangRen &&
      selfPillars.some(
        (p) =>
          computeTenGod(partnerDay.stem, p.stem) === '七杀' ||
          computeTenGod(partnerDay.stem, p.hidden_stems[0]?.stem || '') === '七杀',
      ),
  );

  const notesZh: string[] = [];
  const notesEn: string[] = [];
  if (selfBladeTamesKilling || partnerBladeTamesKilling) {
    notesZh.push('阳刃驾杀成势，逆境抗压与关键拍板极具魄力');
    notesEn.push('Yang-Ren pairs with Seven Killings, yielding decisive grit under pressure');
  }
  if (selfBladeClashed || partnerBladeClashed) {
    notesZh.push('对方日月支直冲原局阳刃，切忌情绪上头时激将或正面硬刚');
    notesEn.push('Core branch clashes natal Yang-Ren; avoid heated ultimatums or head-on standoffs');
  }

  return {
    self_yang_ren_branch: selfYangRen,
    partner_yang_ren_branch: partnerYangRen,
    self_jie_cai_peak_branch: selfJieCaiPeak,
    partner_jie_cai_peak_branch: partnerJieCaiPeak,
    blade_tames_killing: selfBladeTamesKilling || partnerBladeTamesKilling,
    blade_clashed: selfBladeClashed || partnerBladeClashed,
    notes_zh: notesZh,
    notes_en: notesEn,
  };
}

function evaluateXunKongInterplay(
  selfPillars: SynastryObservedPillar[],
  partnerPillars: SynastryObservedPillar[],
): SynastryXunKongInterplayFact {
  const selfDay = selfPillars.find((p) => p.position === 'day')!;
  const partnerDay = partnerPillars.find((p) => p.position === 'day')!;

  const selfVoid = computeXunKongPair(selfDay.stem, selfDay.branch);
  const partnerVoid = computeXunKongPair(partnerDay.stem, partnerDay.branch);

  const voidFilled: SynastryXunKongInterplayFact['void_filled'] = [];
  const voidActivated: SynastryXunKongInterplayFact['void_activated'] = [];

  const checkCore = (
    voidOwner: 'self' | 'partner',
    voidBranches: [string, string],
    actorOwner: 'self' | 'partner',
    actorPillars: SynastryObservedPillar[],
  ) => {
    for (const pillar of actorPillars) {
      if (pillar.position !== 'day' && pillar.position !== 'month') continue;
      if (voidBranches.includes(pillar.branch)) {
        voidFilled.push({
          filled_owner: voidOwner,
          filler_owner: actorOwner,
          filler_pillar: pillar.position,
          branch: pillar.branch,
        });
      } else {
        for (const vb of voidBranches) {
          const combines = BRANCH_SIX_COMBINATIONS.some(
            (r) =>
              (r.branches[0] === pillar.branch && r.branches[1] === vb) ||
              (r.branches[0] === vb && r.branches[1] === pillar.branch),
          );
          if (combines) {
            voidActivated.push({
              void_owner: voidOwner,
              actor_owner: actorOwner,
              actor_pillar: pillar.position,
              branch: pillar.branch,
              activation: 'combine',
            });
          } else if (pairMatches(BRANCH_CLASHES, pillar.branch, vb)) {
            voidActivated.push({
              void_owner: voidOwner,
              actor_owner: actorOwner,
              actor_pillar: pillar.position,
              branch: pillar.branch,
              activation: 'clash',
            });
          }
        }
      }
    }
  };

  checkCore('self', selfVoid, 'partner', partnerPillars);
  checkCore('partner', partnerVoid, 'self', selfPillars);

  return {
    self_day_xunkong: selfVoid,
    partner_day_xunkong: partnerVoid,
    void_filled: voidFilled,
    void_activated: voidActivated,
  };
}
