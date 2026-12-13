import type {
  DiTianSuiSynastryFacts,
  MangpaiSynastryFacts,
  ShenShaNaYinSynastryFacts,
  SynastryContext,
  SynastryDimensionKey,
  SynastryScoresDTO,
  SynastryTimingFacts,
  TiaoHouSynastryFacts,
  ZipingSynastryFacts,
} from '../../models/Synastry';
import type { SupportedLocale } from '../locale';
import { getContextLens, getDimensionLabel, getTierLabel } from './contextLens';
import { SHENSHA_NAYIN_HARD_CAP } from './shenshaNayin';
import { clamp, round2 } from './shared';

export interface SynastryScoringOutput {
  scores: SynastryScoresDTO;
  score_breakdown: Record<SynastryDimensionKey, Record<string, number>>;
}

/**
 * Deterministic 4-Dimension + Overall Scoring & Tier Label Calculator (Contract §1.9.2).
 * Every dimension is strictly rounded and clamped to [35, 98].
 * P6 ShenSha/NaYin contributions are strictly bounded within [-6, +6] per dimension.
 */
export function computeSynastryScores(params: {
  context: SynastryContext;
  locale: SupportedLocale;
  ziping: ZipingSynastryFacts;
  tiaohou: TiaoHouSynastryFacts;
  mangpai: MangpaiSynastryFacts;
  ditiansui: DiTianSuiSynastryFacts;
  timing: SynastryTimingFacts;
  shenshaNayin: ShenShaNaYinSynastryFacts;
}): SynastryScoringOutput {
  const { context, locale, ziping, tiaohou, mangpai, ditiansui, timing, shenshaNayin } = params;
  const lens = getContextLens(context);
  const norm = mangpai.normalization_factor;

  // =========================================================================
  // 1. destiny_attraction (宿命吸引)
  // =========================================================================
  const dmScoreMap: Record<ZipingSynastryFacts['day_master_interaction']['relation_type'], number> = {
    true_transform: 20,
    affectionate_bind: 16,
    entangling_bind: 12,
    opposite_polarity_generate: 11,
    yin_controls_yang_soft: 9,
    same_polarity_generate: 7,
    same_stem_mirror: 6,
    same_element_opposite_polarity: 6,
    same_polarity_control: 4,
  };
  const sDmRelation = dmScoreMap[ziping.day_master_interaction.relation_type] ?? 6;

  const sHeHarmony = mangpai.has_day_heaven_earth_harmony
    ? 12
    : mangpai.has_heaven_earth_harmony
      ? 7
      : 0;

  let rawBranchCombine = 0;
  for (const rel of mangpai.relations) {
    if (rel.relation_type === 'branch_six_combination') {
      rawBranchCombine += 4.2 * rel.pair_weight;
    } else if (rel.relation_type === 'branch_three_harmony') {
      rawBranchCombine += 5.0 * rel.pair_weight;
    } else if (rel.relation_type === 'branch_hidden_combination') {
      rawBranchCombine += 3.5 * rel.pair_weight;
    } else if (rel.relation_type === 'branch_half_harmony') {
      rawBranchCombine += 2.2 * rel.pair_weight;
    }
  }
  const sBranchCombine = round2(clamp(rawBranchCombine * norm, 0, 14));

  const sShenshaAttr = clamp(shenshaNayin.dimension_deltas.destiny_attraction, -SHENSHA_NAYIN_HARD_CAP, SHENSHA_NAYIN_HARD_CAP);
  const sVoidFill = mangpai.xunkong_interplay.void_filled.length > 0 ? 3 : 0;
  const pCompeting = ziping.day_master_interaction.competing_combine ? 4 : 0;
  const pRawDayClash =
    mangpai.has_day_day_clash && !ziping.day_master_interaction.is_five_combination ? 6 : 0;

  // Business context bonus for strong Officer/Wealth mutual structure when romantic ShenSha is zeroed
  const sBizAttr =
    context === 'business' && ziping.mutual_nourishment_balance >= 20 ? 3 : 0;

  let raw1 =
    58 +
    sDmRelation +
    sHeHarmony +
    sBranchCombine +
    sShenshaAttr +
    sVoidFill +
    sBizAttr -
    pCompeting -
    pRawDayClash;

  if (context === 'crush') {
    raw1 = 65 + (raw1 - 65) * 1.04;
  }

  const d1 = Math.round(clamp(raw1, 35, 98));

  // =========================================================================
  // 2. mental_synergy (精神默契)
  // =========================================================================
  const selfRoles = new Set(ziping.self_as_taiji.top_projected_roles.map((r) => r.ten_god));
  const partnerRoles = new Set(ziping.partner_as_taiji.top_projected_roles.map((r) => r.ten_god));
  const allRoles = new Set([...selfRoles, ...partnerRoles]);

  let sTenGodFit = 4;
  if (
    (allRoles.has('食神') && (allRoles.has('正印') || allRoles.has('偏印'))) ||
    (allRoles.has('正印') && allRoles.has('正官'))
  ) {
    sTenGodFit += 7;
  }
  if (
    ziping.day_master_interaction.is_five_combination ||
    ziping.day_master_interaction.relation_type === 'opposite_polarity_generate'
  ) {
    sTenGodFit += 6;
  } else if (
    ziping.day_master_interaction.relation_type === 'same_stem_mirror' ||
    ziping.day_master_interaction.relation_type === 'same_element_opposite_polarity'
  ) {
    sTenGodFit += 4;
  }
  if (selfRoles.has('七杀') && partnerRoles.has('七杀')) {
    sTenGodFit -= 8;
  }
  sTenGodFit = clamp(sTenGodFit, -6, 18);

  const sCirc = round2(0.25 * (ditiansui.circulation_index - 50));

  let rawMonthDayHarmony = 0;
  for (const rel of mangpai.relations) {
    if (rel.kind !== 'harmony') continue;
    const isMonthDay =
      (rel.self_pillar === 'month' && rel.partner_pillar === 'month') ||
      (rel.self_pillar === 'day' && rel.partner_pillar === 'month') ||
      (rel.self_pillar === 'month' && rel.partner_pillar === 'day') ||
      (rel.self_pillar === 'day' && rel.partner_pillar === 'day');
    if (isMonthDay) {
      rawMonthDayHarmony += rel.base_intensity * 4.5;
    }
  }
  const sMonthDayHarmony = round2(clamp(rawMonthDayHarmony * norm, 0, 12));

  const hasHiddenCombine = mangpai.relations.some(
    (r) => r.relation_type === 'branch_hidden_combination',
  );
  const sShenshaMental = clamp(shenshaNayin.dimension_deltas.mental_synergy, -SHENSHA_NAYIN_HARD_CAP, SHENSHA_NAYIN_HARD_CAP);
  const sHiddenHuagai = round2(clamp((hasHiddenCombine ? 3.5 : 0) + sShenshaMental, -6, 6));

  let rawHarms = 0;
  for (const rel of mangpai.relations) {
    if (
      rel.relation_type === 'branch_six_harm' &&
      (rel.self_pillar === 'day' ||
        rel.self_pillar === 'month' ||
        rel.partner_pillar === 'day' ||
        rel.partner_pillar === 'month')
    ) {
      rawHarms += 5;
    }
  }
  const pHarms = Math.min(14, rawHarms);

  const pMuddiness =
    ditiansui.muddiness_flags.includes('owl_steals_food') ||
    ziping.self_to_partner.pattern_damage ||
    ziping.partner_to_self.pattern_damage
      ? Math.min(8, 4 + ditiansui.muddiness_flags.length * 2)
      : ditiansui.muddiness_flags.length > 0
        ? 4
        : 0;

  const raw2 =
    56 + sTenGodFit + sCirc + sMonthDayHarmony + sHiddenHuagai - pHarms - pMuddiness;
  const d2 = Math.round(clamp(raw2, 35, 98));

  // =========================================================================
  // 3. emotional_tempo (情绪步频)
  // =========================================================================
  let rawClashPenalty = 0;
  for (const rel of mangpai.relations) {
    if (rel.relation_type === 'heaven_earth_clash') {
      const basePen =
        rel.self_pillar === 'day' && rel.partner_pillar === 'day'
          ? 18
          : rel.self_pillar === 'day' || rel.partner_pillar === 'day'
            ? 11
            : 6;
      rawClashPenalty += rel.mitigated_by_combine ? basePen * 0.65 : basePen;
    } else if (rel.relation_type === 'branch_six_clash') {
      const basePen =
        rel.self_pillar === 'day' && rel.partner_pillar === 'day'
          ? 14
          : rel.self_pillar === 'day' || rel.partner_pillar === 'day'
            ? 9
            : 4;
      rawClashPenalty += rel.mitigated_by_combine ? basePen * 0.65 : basePen;
    }
  }
  const pClashes = round2(Math.min(26, rawClashPenalty));

  let rawPunishHarm = 0;
  for (const rel of mangpai.relations) {
    if (rel.relation_type === 'branch_six_harm' || rel.relation_type === 'branch_punishment') {
      const core = rel.self_pillar === 'day' || rel.partner_pillar === 'day';
      rawPunishHarm += core ? 5 : 3;
    } else if (rel.relation_type === 'branch_break') {
      rawPunishHarm += 2;
    }
  }
  const pPunishHarm = Math.min(12, rawPunishHarm);

  // Mediator god in chart buffers up to half the battle tension (+6..+10)
  let sMediatorInChart = 0;
  if (ditiansui.primary_mediator) {
    if (ditiansui.primary_mediator.in_chart_holder === 'both') {
      sMediatorInChart = 10;
    } else if (
      ditiansui.primary_mediator.in_chart_holder === 'self' ||
      ditiansui.primary_mediator.in_chart_holder === 'partner'
    ) {
      sMediatorInChart = 7;
    }
  }

  let sClimateTempo = 0;
  if (tiaohou.climate_effect === 'both_mild_balanced') {
    sClimateTempo = 5;
  } else if (tiaohou.climate_effect === 'both_hot_dry') {
    sClimateTempo = -6;
  } else if (tiaohou.climate_effect === 'both_cold_damp') {
    sClimateTempo = -4;
  } else if (
    tiaohou.climate_effect === 'mutually_balancing' &&
    Math.abs(tiaohou.self_climate.thermal - tiaohou.partner_climate.thermal) >= 8
  ) {
    // Opposite extremes: slight initial tempo friction (-3) while long-term complement soars!
    sClimateTempo = -3;
  } else if (tiaohou.climate_effect === 'mutually_balancing') {
    sClimateTempo = 2;
  }

  let pStrengthClash = 0;
  if (ditiansui.body_strength_dynamics === 'dual_strong_autonomy') pStrengthClash += 5;
  if (mangpai.yangren_interplay.blade_clashed) pStrengthClash += 5;

  // Hard cap ShenSha tempo penalty at [-3, 0] (within ±6 global hard cap)
  const sShenshaTempo = clamp(shenshaNayin.dimension_deltas.emotional_tempo, -3, 3);

  const raw3 =
    70 - pClashes - pPunishHarm + sMediatorInChart + sClimateTempo - pStrengthClash + sShenshaTempo;
  const d3 = Math.round(clamp(raw3, 35, 98));

  // =========================================================================
  // 4. long_term_complement (长久互补)
  // =========================================================================
  const sMutualNourish = round2(clamp(0.22 * ziping.mutual_nourishment_balance, -16, 22));

  const rescueCount =
    (ziping.self_to_partner.pattern_rescue ? 1 : 0) +
    (ziping.partner_to_self.pattern_rescue ? 1 : 0);
  const sPatternRescue = rescueCount === 2 ? 10 : rescueCount === 1 ? 6 : 0;

  const sTiaoHou = round2(clamp(0.30 * (tiaohou.tiaohou_rescue_score - 50), -12, 15));

  let rawLuStorage = 0;
  if (mangpai.lu_interplay.partner_carries_self_lu && mangpai.lu_interplay.self_carries_partner_lu) {
    rawLuStorage += 7;
  } else if (
    mangpai.lu_interplay.partner_carries_self_lu ||
    mangpai.lu_interplay.self_carries_partner_lu
  ) {
    rawLuStorage += 4;
  }
  if (mangpai.lu_interplay.partner_clashes_self_lu || mangpai.lu_interplay.self_clashes_partner_lu) {
    rawLuStorage -= 4;
  }
  if (mangpai.storage_dynamics.some((s) => s.type === 'beneficial_storage_open')) {
    rawLuStorage += 4;
  }
  if (mangpai.storage_dynamics.some((s) => s.type === 'volatile_storage_open')) {
    rawLuStorage -= 3;
  }
  const sLuStorage = clamp(rawLuStorage, -4, 10);

  const sDayunSync = round2(clamp(timing.ten_year_sync.sync_summary_score, -6, 8));

  const sShenshaLongTerm = clamp(
    shenshaNayin.dimension_deltas.long_term_complement,
    -SHENSHA_NAYIN_HARD_CAP,
    SHENSHA_NAYIN_HARD_CAP,
  );

  // Business context calibration (+4 when beneficial storage open or nobleman + solid nourishment)
  const hasTianYi = shenshaNayin.matches.some((m) => m.code === 'mutual_tianyi_guiren');
  const hasBeneficialOpen = mangpai.storage_dynamics.some((s) => s.type === 'beneficial_storage_open');
  const sBizLongTerm =
    context === 'business' && (hasTianYi || hasBeneficialOpen) && ziping.mutual_nourishment_balance >= 10
      ? 4
      : 0;

  const raw4 =
    54 +
    sMutualNourish +
    sPatternRescue +
    sTiaoHou +
    sLuStorage +
    sDayunSync +
    sShenshaLongTerm +
    sBizLongTerm;
  const d4 = Math.round(clamp(raw4, 35, 98));

  // =========================================================================
  // Overall Weighted Score & Tier Label
  // =========================================================================
  const w = lens.dimension_weights;
  const overallScore = Math.round(
    clamp(
      w.destiny_attraction * d1 +
        w.mental_synergy * d2 +
        w.emotional_tempo * d3 +
        w.long_term_complement * d4,
      35,
      98,
    ),
  );
  const tierLabel = getTierLabel(overallScore, context, locale);

  return {
    scores: {
      overall_score: overallScore,
      tier_label: tierLabel,
      dimensions: [
        { key: 'destiny_attraction', label: getDimensionLabel('destiny_attraction', locale), score: d1 },
        { key: 'mental_synergy', label: getDimensionLabel('mental_synergy', locale), score: d2 },
        { key: 'emotional_tempo', label: getDimensionLabel('emotional_tempo', locale), score: d3 },
        { key: 'long_term_complement', label: getDimensionLabel('long_term_complement', locale), score: d4 },
      ],
    },
    score_breakdown: {
      destiny_attraction: {
        base: 58,
        dm_relation: sDmRelation,
        he_harmony: sHeHarmony,
        branch_combine: sBranchCombine,
        shensha_attr: sShenshaAttr,
        void_fill: sVoidFill,
        biz_attr: sBizAttr,
        competing_penalty: -pCompeting,
        raw_day_clash_penalty: -pRawDayClash,
        final: d1,
      },
      mental_synergy: {
        base: 56,
        tengod_fit: sTenGodFit,
        circulation: sCirc,
        month_day_harmony: sMonthDayHarmony,
        hidden_huagai: sHiddenHuagai,
        harms_penalty: -pHarms,
        muddiness_penalty: -pMuddiness,
        final: d2,
      },
      emotional_tempo: {
        base: 70,
        clashes_penalty: -pClashes,
        punish_harm_penalty: -pPunishHarm,
        mediator_in_chart: sMediatorInChart,
        climate_tempo: sClimateTempo,
        strength_clash_penalty: -pStrengthClash,
        shensha_tempo: sShenshaTempo,
        final: d3,
      },
      long_term_complement: {
        base: 54,
        mutual_nourish: sMutualNourish,
        pattern_rescue: sPatternRescue,
        tiaohou: sTiaoHou,
        lu_storage: sLuStorage,
        dayun_sync: sDayunSync,
        nayin_shensha: sShenshaLongTerm,
        biz_long_term: sBizLongTerm,
        final: d4,
      },
    },
  };
}
