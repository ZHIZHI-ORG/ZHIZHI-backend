import type {
  ShenShaNaYinSynastryFacts,
  SynastryContext,
  SynastryDimensionKey,
  SynastryElementZh,
  SynastryNaYinPairFact,
  SynastryObservedPillar,
  SynastryShenShaMatchFact,
} from '../../models/Synastry';
import { calculateNaYin, WUXING_CONTROLS } from '../baziCalculator';
import { calculateShenSha } from '../shenShaCalculator';
import {
  clamp,
  ELEMENT_ZH_TO_EN,
  romanizeChar,
  round2,
  WUXING_GENERATES,
} from './shared';

/**
 * Contract §1.6: Hard ±6 cap on ALL P6 ShenSha & NaYin contributions per dimension.
 */
export const SHENSHA_NAYIN_HARD_CAP = 6;

const TIANYI_GUIREN_BY_STEM: Readonly<Record<string, readonly string[]>> = {
  甲: ['丑', '未'],
  戊: ['丑', '未'],
  庚: ['丑', '未'],
  乙: ['子', '申'],
  己: ['子', '申'],
  丙: ['亥', '酉'],
  丁: ['亥', '酉'],
  壬: ['卯', '巳'],
  癸: ['卯', '巳'],
  辛: ['午', '寅'],
};

/** 红鸾 (by year branch -> matching branch in other chart) */
export const HONGLUAN_BY_YEAR_BRANCH: Readonly<Record<string, string>> = {
  子: '卯',
  丑: '寅',
  寅: '丑',
  卯: '子',
  辰: '亥',
  巳: '戌',
  午: '酉',
  未: '申',
  申: '未',
  酉: '午',
  戌: '巳',
  亥: '辰',
};

/** 天喜 (by year branch -> matching branch in other chart) */
export const TIANXI_BY_YEAR_BRANCH: Readonly<Record<string, string>> = {
  子: '酉',
  丑: '申',
  寅: '未',
  卯: '午',
  辰: '巳',
  巳: '辰',
  午: '卯',
  未: '寅',
  申: '丑',
  酉: '子',
  戌: '亥',
  亥: '戌',
};

/** 阴差阳错日 (12 classical day pillars) */
export const YINCHAYANGCUO_DAY_PILLARS = new Set([
  '丙子',
  '丙午',
  '丁丑',
  '丁未',
  '戊寅',
  '戊申',
  '辛卯',
  '辛酉',
  '壬辰',
  '壬戌',
  '癸巳',
  '癸亥',
]);

/** 咸池桃花 (strictly NEVER labeled as 沐浴!) */
export const PEACH_BLOSSOM_BY_BRANCH: Readonly<Record<string, string>> = {
  申: '酉',
  子: '酉',
  辰: '酉',
  寅: '卯',
  午: '卯',
  戌: '卯',
  巳: '午',
  酉: '午',
  丑: '午',
  亥: '子',
  卯: '子',
  未: '子',
};

const HONGYAN_BY_STEM: Readonly<Record<string, string>> = {
  甲: '午',
  乙: '午',
  丙: '寅',
  丁: '未',
  戊: '辰',
  己: '辰',
  庚: '戌',
  辛: '酉',
  壬: '子',
  癸: '申',
};

const HUAGAI_BY_BRANCH: Readonly<Record<string, string>> = {
  子: '辰',
  辰: '辰',
  申: '辰',
  丑: '丑',
  巳: '丑',
  酉: '丑',
  寅: '戌',
  午: '戌',
  戌: '戌',
  卯: '未',
  未: '未',
  亥: '未',
};

const GUCHEN_BY_YEAR_BRANCH: Readonly<Record<string, string>> = {
  寅: '巳',
  卯: '巳',
  辰: '巳',
  巳: '申',
  午: '申',
  未: '申',
  申: '亥',
  酉: '亥',
  戌: '亥',
  亥: '寅',
  子: '寅',
  丑: '寅',
};

const GUASU_BY_YEAR_BRANCH: Readonly<Record<string, string>> = {
  寅: '丑',
  卯: '丑',
  辰: '丑',
  巳: '辰',
  午: '辰',
  未: '辰',
  申: '未',
  酉: '未',
  戌: '未',
  亥: '戌',
  子: '戌',
  丑: '戌',
};

const YIMA_BY_BRANCH: Readonly<Record<string, string>> = {
  子: '寅',
  辰: '寅',
  申: '寅',
  丑: '亥',
  巳: '亥',
  酉: '亥',
  寅: '申',
  午: '申',
  戌: '申',
  卯: '巳',
  未: '巳',
  亥: '巳',
};

const SPECIAL_NAYIN_HARMONY_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['剑锋金', '炉中火'],
  ['杨柳木', '涧下水'],
  ['大海水', '桑柘木'],
];

function extractNaYinElement(naYin: string): SynastryElementZh | null {
  const last = naYin.slice(-1);
  if (last === '木' || last === '火' || last === '土' || last === '金' || last === '水') {
    return last;
  }
  return null;
}

function evaluateNaYinPair(selfGanZhi: string, partnerGanZhi: string): SynastryNaYinPairFact {
  const selfNaYin = calculateNaYin(selfGanZhi) || '';
  const partnerNaYin = calculateNaYin(partnerGanZhi) || '';
  const elA = extractNaYinElement(selfNaYin);
  const elB = extractNaYinElement(partnerNaYin);

  if (!elA || !elB) {
    return {
      self_nayin: selfNaYin,
      partner_nayin: partnerNaYin,
      self_element: elA,
      partner_element: elB,
      relation: 'neutral',
      score_delta: 0,
      note_zh: '纳音气场平稳',
      note_en: 'Neutral NaYin resonance',
    };
  }

  const isSpecial = SPECIAL_NAYIN_HARMONY_PAIRS.some(
    ([x, y]) =>
      (selfNaYin === x && partnerNaYin === y) || (selfNaYin === y && partnerNaYin === x),
  );
  if (isSpecial) {
    return {
      self_nayin: selfNaYin,
      partner_nayin: partnerNaYin,
      self_element: elA,
      partner_element: elB,
      relation: 'special_harmony',
      score_delta: 1.0,
      note_zh: `${selfNaYin}与${partnerNaYin}古典成器相济`,
      note_en: `Classical complementary NaYin pairing (${ELEMENT_ZH_TO_EN[elA]} & ${ELEMENT_ZH_TO_EN[elB]})`,
    };
  }

  if (WUXING_GENERATES[elA] === elB || WUXING_GENERATES[elB] === elA) {
    return {
      self_nayin: selfNaYin,
      partner_nayin: partnerNaYin,
      self_element: elA,
      partner_element: elB,
      relation: 'generate',
      score_delta: 2.0,
      note_zh: `${selfNaYin}与${partnerNaYin}纳音相生，步调柔和顺承`,
      note_en: `Generative NaYin flow (${ELEMENT_ZH_TO_EN[elA]} & ${ELEMENT_ZH_TO_EN[elB]}) supports smooth pacing`,
    };
  }

  if (elA === elB) {
    return {
      self_nayin: selfNaYin,
      partner_nayin: partnerNaYin,
      self_element: elA,
      partner_element: elB,
      relation: 'same',
      score_delta: 1.5,
      note_zh: `${selfNaYin}与${partnerNaYin}同气比和，底色相近`,
      note_en: `Kindred ${ELEMENT_ZH_TO_EN[elA]} NaYin baseline fosters natural familiarity`,
    };
  }

  if (WUXING_CONTROLS[elA] === elB || WUXING_CONTROLS[elB] === elA) {
    return {
      self_nayin: selfNaYin,
      partner_nayin: partnerNaYin,
      self_element: elA,
      partner_element: elB,
      relation: 'control',
      score_delta: -1.5,
      note_zh: `${selfNaYin}与${partnerNaYin}纳音相克，细节习惯略有温差`,
      note_en: `Contrasting NaYin (${ELEMENT_ZH_TO_EN[elA]} vs ${ELEMENT_ZH_TO_EN[elB]}) brings slight lifestyle friction`,
    };
  }

  return {
    self_nayin: selfNaYin,
    partner_nayin: partnerNaYin,
    self_element: elA,
    partner_element: elB,
    relation: 'neutral',
    score_delta: 0,
    note_zh: '纳音气场平和',
    note_en: 'Balanced NaYin tone',
  };
}

/**
 * Layer P6: NaYin & Core Relational ShenSha Auxiliary Signals (Contract §1.6).
 * Strictly enforces ±6 hard cap on every dimension and bans all 十二长生 terminology.
 */
export function evaluateShenShaNaYinSynastry(
  selfPillars: SynastryObservedPillar[],
  partnerPillars: SynastryObservedPillar[],
  context: SynastryContext,
): ShenShaNaYinSynastryFacts {
  const selfYear = selfPillars.find((p) => p.position === 'year')!;
  const selfMonth = selfPillars.find((p) => p.position === 'month')!;
  const selfDay = selfPillars.find((p) => p.position === 'day')!;
  const selfHour = selfPillars.find((p) => p.position === 'hour');

  const partnerYear = partnerPillars.find((p) => p.position === 'year')!;
  const partnerMonth = partnerPillars.find((p) => p.position === 'month')!;
  const partnerDay = partnerPillars.find((p) => p.position === 'day')!;
  const partnerHour = partnerPillars.find((p) => p.position === 'hour');

  // Invoke canonical single-chart calculateShenSha on observed pillars (empty string for omitted hour)
  const _selfNatalShenSha = calculateShenSha({
    yearGan: selfYear.stem,
    yearZhi: selfYear.branch,
    monthGan: selfMonth.stem,
    monthZhi: selfMonth.branch,
    dayGan: selfDay.stem,
    dayZhi: selfDay.branch,
    timeGan: selfHour?.stem || '',
    timeZhi: selfHour?.branch || '',
  });
  const _partnerNatalShenSha = calculateShenSha({
    yearGan: partnerYear.stem,
    yearZhi: partnerYear.branch,
    monthGan: partnerMonth.stem,
    monthZhi: partnerMonth.branch,
    dayGan: partnerDay.stem,
    dayZhi: partnerDay.branch,
    timeGan: partnerHour?.stem || '',
    timeZhi: partnerHour?.branch || '',
  });
  void _selfNatalShenSha;
  void _partnerNatalShenSha;

  // 1. NaYin (Year + Day)
  const yearNaYin = evaluateNaYinPair(selfYear.gan_zhi, partnerYear.gan_zhi);
  const dayNaYin = evaluateNaYinPair(selfDay.gan_zhi, partnerDay.gan_zhi);
  const nayinTotalDelta = round2(
    clamp(0.4 * yearNaYin.score_delta + 0.6 * dayNaYin.score_delta, -2, 2),
  );

  const selfBranches = selfPillars.map((p) => p.branch);
  const partnerBranches = partnerPillars.map((p) => p.branch);
  const selfYearMonthDay = [selfYear.branch, selfMonth.branch, selfDay.branch];
  const partnerYearMonthDay = [partnerYear.branch, partnerMonth.branch, partnerDay.branch];

  const matches: SynastryShenShaMatchFact[] = [];
  const rawDim: Record<SynastryDimensionKey, number> = {
    destiny_attraction: 0,
    mental_synergy: 0,
    emotional_tempo: 0,
    long_term_complement: nayinTotalDelta,
  };

  // 2.1 Mutual TianYi GuiRen (互为天乙贵人)
  const selfGuiRenBranches = TIANYI_GUIREN_BY_STEM[selfDay.stem] || [];
  const partnerGuiRenBranches = TIANYI_GUIREN_BY_STEM[partnerDay.stem] || [];
  const partnerIsSelfGuiRen = partnerBranches.some((b) => selfGuiRenBranches.includes(b));
  const selfIsPartnerGuiRen = selfBranches.some((b) => partnerGuiRenBranches.includes(b));

  if (partnerIsSelfGuiRen || selfIsPartnerGuiRen) {
    const isMutual = partnerIsSelfGuiRen && selfIsPartnerGuiRen;
    const baseDelta = isMutual ? 4.0 : 2.0;
    const delta = context === 'business' ? Math.min(5.0, baseDelta * 1.25) : baseDelta;
    matches.push({
      code: 'mutual_tianyi_guiren',
      label_zh: isMutual ? '互为天乙贵人' : '单向天乙贵人',
      label_en: isMutual ? 'Mutual Nobleman Benefactor' : 'Nobleman Benefactor Link',
      direction: isMutual ? 'mutual' : partnerIsSelfGuiRen ? 'partner_to_self' : 'self_to_partner',
      raw_delta: delta,
      dimension: 'destiny_attraction',
      evidence: `self(${selfDay.stem}->${selfGuiRenBranches.join('/')}), partner(${partnerDay.stem}->${partnerGuiRenBranches.join('/')})`,
    });
    rawDim.destiny_attraction += delta;
  }

  // 2.2 Cross HongLuan / TianXi (红鸾 / 天喜)
  const selfHL = HONGLUAN_BY_YEAR_BRANCH[selfYear.branch];
  const selfTX = TIANXI_BY_YEAR_BRANCH[selfYear.branch];
  const partnerHL = HONGLUAN_BY_YEAR_BRANCH[partnerYear.branch];
  const partnerTX = TIANXI_BY_YEAR_BRANCH[partnerYear.branch];

  const selfSeesHLTX = partnerYearMonthDay.some((b) => b === selfHL || b === selfTX);
  const partnerSeesHLTX = selfYearMonthDay.some((b) => b === partnerHL || b === partnerTX);
  if (selfSeesHLTX || partnerSeesHLTX) {
    const isRomantic = context === 'crush' || context === 'dating' || context === 'marriage';
    const delta = context === 'business' ? 0 : isRomantic ? 2.5 : 1.5;
    matches.push({
      code: 'cross_hongluan_tianxi',
      label_zh: '跨盘红鸾天喜',
      label_en: 'Hong-Luan & Tian-Xi Joy Star',
      direction: selfSeesHLTX && partnerSeesHLTX ? 'mutual' : selfSeesHLTX ? 'partner_to_self' : 'self_to_partner',
      raw_delta: delta,
      dimension: 'destiny_attraction',
      evidence: `selfYear(${selfYear.branch}->${selfHL}/${selfTX}), partnerYear(${partnerYear.branch}->${partnerHL}/${partnerTX})`,
    });
    rawDim.destiny_attraction += delta;
  }

  // 2.3 Cross Peach Blossom (咸池桃花 — NEVER called 沐浴!)
  const selfPeachTargets = new Set([
    PEACH_BLOSSOM_BY_BRANCH[selfYear.branch],
    PEACH_BLOSSOM_BY_BRANCH[selfDay.branch],
  ].filter(Boolean));
  const partnerPeachTargets = new Set([
    PEACH_BLOSSOM_BY_BRANCH[partnerYear.branch],
    PEACH_BLOSSOM_BY_BRANCH[partnerDay.branch],
  ].filter(Boolean));
  const partnerHitsSelfPeach = partnerBranches.some((b) => selfPeachTargets.has(b));
  const selfHitsPartnerPeach = selfBranches.some((b) => partnerPeachTargets.has(b));

  if (partnerHitsSelfPeach || selfHitsPartnerPeach) {
    const delta =
      context === 'business'
        ? 0
        : context === 'crush' || context === 'dating'
          ? 2.0
          : 1.0;
    matches.push({
      code: 'cross_peach_blossom',
      label_zh: '跨盘咸池桃花',
      label_en: 'Peach Blossom Attraction',
      direction: partnerHitsSelfPeach && selfHitsPartnerPeach ? 'mutual' : partnerHitsSelfPeach ? 'partner_to_self' : 'self_to_partner',
      raw_delta: delta,
      dimension: 'destiny_attraction',
      evidence: `peach targets self(${[...selfPeachTargets].join('/')}), partner(${[...partnerPeachTargets].join('/')})`,
    });
    rawDim.destiny_attraction += delta;
  }

  // 2.4 Cross HongYan (红艳煞)
  const selfHY = HONGYAN_BY_STEM[selfDay.stem];
  const partnerHY = HONGYAN_BY_STEM[partnerDay.stem];
  const partnerHitsSelfHY = Boolean(selfHY && partnerBranches.includes(selfHY));
  const selfHitsPartnerHY = Boolean(partnerHY && selfBranches.includes(partnerHY));
  if (partnerHitsSelfHY || selfHitsPartnerHY) {
    const delta = context === 'business' ? 0 : context === 'crush' || context === 'dating' ? 1.5 : 0.8;
    matches.push({
      code: 'cross_hongyan',
      label_zh: '跨盘红艳心动',
      label_en: 'Hong-Yan Romantic Spark',
      direction: partnerHitsSelfHY && selfHitsPartnerHY ? 'mutual' : partnerHitsSelfHY ? 'partner_to_self' : 'self_to_partner',
      raw_delta: delta,
      dimension: 'destiny_attraction',
      evidence: `self(${selfDay.stem}->${selfHY}), partner(${partnerDay.stem}->${partnerHY})`,
    });
    rawDim.destiny_attraction += delta;
  }

  // 2.5 Cross HuaGai (华盖 -> mental_synergy)
  const selfHG = HUAGAI_BY_BRANCH[selfDay.branch];
  const partnerHG = HUAGAI_BY_BRANCH[partnerDay.branch];
  const crossHuaGai =
    (selfHG && partnerBranches.includes(selfHG)) ||
    (partnerHG && selfBranches.includes(partnerHG));
  if (crossHuaGai) {
    const delta = context === 'close_friend' ? 2.0 : 1.5;
    matches.push({
      code: 'cross_huagai',
      label_zh: '跨盘华盖共鸣',
      label_en: 'Canopy Aesthetic Resonance',
      direction:
        selfHG && partnerBranches.includes(selfHG) && partnerHG && selfBranches.includes(partnerHG)
          ? 'mutual'
          : selfHG && partnerBranches.includes(selfHG)
            ? 'partner_to_self'
            : 'self_to_partner',
      raw_delta: delta,
      dimension: 'mental_synergy',
      evidence: `selfDay(${selfDay.branch}->${selfHG}), partnerDay(${partnerDay.branch}->${partnerHG})`,
    });
    rawDim.mental_synergy += delta;
  }

  // 2.6 Cross GuChen / GuaSu (孤辰 / 寡宿 -> emotional_tempo, framed gently as solo-recharge space)
  const selfGC = GUCHEN_BY_YEAR_BRANCH[selfYear.branch];
  const selfGS = GUASU_BY_YEAR_BRANCH[selfYear.branch];
  const partnerGC = GUCHEN_BY_YEAR_BRANCH[partnerYear.branch];
  const partnerGS = GUASU_BY_YEAR_BRANCH[partnerYear.branch];

  const hitsSolitude =
    partnerBranches.some((b) => b === selfGC || b === selfGS) ||
    selfBranches.some((b) => b === partnerGC || b === partnerGS);
  if (hitsSolitude) {
    const delta = -1.5;
    matches.push({
      code: 'cross_guchen_guasu',
      label_zh: '独处留白信号（孤寡）',
      label_en: 'Solo-Recharge Space Signal',
      direction: 'mutual',
      raw_delta: delta,
      dimension: 'emotional_tempo',
      evidence: `selfYear(${selfYear.branch}->${selfGC}/${selfGS}), partnerYear(${partnerYear.branch}->${partnerGC}/${partnerGS})`,
    });
    rawDim.emotional_tempo += delta;
  }

  // 2.7 Cross YiMa (驿马)
  const selfYM = YIMA_BY_BRANCH[selfDay.branch];
  const partnerYM = YIMA_BY_BRANCH[partnerDay.branch];
  const hitsYiMa =
    (selfYM && partnerBranches.includes(selfYM)) ||
    (partnerYM && selfBranches.includes(partnerYM));
  if (hitsYiMa) {
    const delta = context === 'business' ? 1.5 : 0.5;
    matches.push({
      code: 'cross_yima',
      label_zh: '跨盘驿马动象',
      label_en: 'Traveling Horse Momentum',
      direction: 'mutual',
      raw_delta: delta,
      dimension: 'long_term_complement',
      evidence: `selfDay(${romanizeChar(selfDay.branch)}->${romanizeChar(selfYM)}), partnerDay(${romanizeChar(partnerDay.branch)}->${romanizeChar(partnerYM)})`,
    });
    rawDim.long_term_complement += delta;
  }

  // 2.8 YinChaYangCuo (阴差阳错日)
  const selfYCYC = YINCHAYANGCUO_DAY_PILLARS.has(selfDay.gan_zhi);
  const partnerYCYC = YINCHAYANGCUO_DAY_PILLARS.has(partnerDay.gan_zhi);
  if (selfYCYC || partnerYCYC) {
    const delta = -1.5;
    matches.push({
      code: 'yinchayangcuo_flag',
      label_zh: '阴差阳错沟通提醒',
      label_en: 'Expectation-Alignment Reminder',
      direction: selfYCYC && partnerYCYC ? 'mutual' : selfYCYC ? 'self_natal' : 'partner_natal',
      raw_delta: delta,
      dimension: 'emotional_tempo',
      evidence: `selfDay(${selfDay.gan_zhi}), partnerDay(${partnerDay.gan_zhi})`,
    });
    rawDim.emotional_tempo += delta;
  }

  // Enforce strict [-6, +6] hard cap per dimension (Contract §1.6)
  const dimensionDeltas: Record<SynastryDimensionKey, number> = {
    destiny_attraction: round2(clamp(rawDim.destiny_attraction, -SHENSHA_NAYIN_HARD_CAP, SHENSHA_NAYIN_HARD_CAP)),
    mental_synergy: round2(clamp(rawDim.mental_synergy, -SHENSHA_NAYIN_HARD_CAP, SHENSHA_NAYIN_HARD_CAP)),
    emotional_tempo: round2(clamp(rawDim.emotional_tempo, -SHENSHA_NAYIN_HARD_CAP, SHENSHA_NAYIN_HARD_CAP)),
    long_term_complement: round2(clamp(rawDim.long_term_complement, -SHENSHA_NAYIN_HARD_CAP, SHENSHA_NAYIN_HARD_CAP)),
  };

  return {
    year_nayin: yearNaYin,
    day_nayin: dayNaYin,
    nayin_total_delta: nayinTotalDelta,
    matches,
    dimension_deltas: dimensionDeltas,
  };
}
