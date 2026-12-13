import type { ContentAccess } from './ContentAccess';
import type { SupportedLocale } from '../utils/locale';

// ============================================================
// Version & Enum Constants
// ============================================================

export const SYNASTRY_ENGINE_VERSION = 'synastry_engine_v1' as const;
export const SYNASTRY_REPORT_SCHEMA_VERSION = 'synastry_report_v1' as const;
export const SYNASTRY_MONTHLY_SCHEMA_VERSION = 'synastry_monthly_v1' as const;
export const SYNASTRY_FOLLOWUP_SCHEMA_VERSION = 'synastry_followup_v1' as const;

export const SYNASTRY_CONTEXTS = [
  'crush',
  'dating',
  'marriage',
  'business',
  'close_friend',
] as const;

export type SynastryContext = typeof SYNASTRY_CONTEXTS[number];

export function isSynastryContext(value: unknown): value is SynastryContext {
  return typeof value === 'string' && (SYNASTRY_CONTEXTS as readonly string[]).includes(value);
}

export const SYNASTRY_ARTIFACT_STATUSES = [
  'generating',
  'retry_wait',
  'ready',
] as const;

/**
 * Recoverable lease state machine for synastry AI artifacts.
 * Intentionally has NO terminal `'failed'` state.
 */
export type SynastryArtifactStatus = typeof SYNASTRY_ARTIFACT_STATUSES[number];
export type SynastryPollingStatus = 'pending' | SynastryArtifactStatus;
export type SynastryNextAction = 'poll' | 'resume_post' | null;

export type SynastryHourPrecision = 'known' | 'unknown';
export type SynastryPrecisionMode =
  | 'full_8_pillar'
  | 'mixed_7_pillar'
  | 'six_pillar_both_unknown';

export type SynastryPillarPosition = 'year' | 'month' | 'day' | 'hour';
export type SynastryElementKey = 'wood' | 'fire' | 'earth' | 'metal' | 'water';
export type SynastryElementZh = '木' | '火' | '土' | '金' | '水';

export const SYNASTRY_DIMENSION_KEYS = [
  'destiny_attraction',
  'mental_synergy',
  'emotional_tempo',
  'long_term_complement',
] as const;

export type SynastryDimensionKey = typeof SYNASTRY_DIMENSION_KEYS[number];

export const SYNASTRY_REPORT_SECTION_KEYS = [
  'destiny_attraction',
  'dynamics_power',
  'sweet_and_landmines',
  'practical_complement',
  'long_term_guidance',
] as const;

export type SynastryReportSectionKey = typeof SYNASTRY_REPORT_SECTION_KEYS[number];

export type SynastryDotTone =
  | 'rosewood'
  | 'deep_teal'
  | 'archive_blue'
  | 'wood'
  | 'earth';

export type SynastryAnchorHint = 'upper' | 'center' | 'lower';
export type SynastryLinkKind = 'harmony' | 'tension';
export type SynastryLinkCharLayer = 'stem' | 'branch' | 'both';

export type SynastryRelationType =
  | 'heaven_earth_harmony'
  | 'heaven_earth_clash'
  | 'stem_five_combination'
  | 'branch_six_combination'
  | 'branch_three_harmony'
  | 'branch_three_meeting'
  | 'branch_hidden_combination'
  | 'branch_half_harmony'
  | 'branch_six_clash'
  | 'branch_six_harm'
  | 'branch_punishment'
  | 'branch_break'
  | 'stem_clash_control'
  | 'fuyin';

export interface SynastryContentAccessPayload extends ContentAccess {
  synastry_free_partner_limit?: number;
  synastry_free_follow_up_limit?: number;
  synastry_unlimited_enabled?: boolean;
}

// ============================================================
// Classical Engine AST Types (Zero 十二长生 fields)
// ============================================================

export interface SynastryHiddenStemFact {
  stem: string;
  ten_god: string;
  element: SynastryElementZh;
  qi_level: 'main' | 'middle' | 'residual';
}

/**
 * Strictly excludes `lifecycle` and `self_sitting` (十二长生).
 */
export interface SynastryObservedPillar {
  position: SynastryPillarPosition;
  index: number;
  stem: string;
  branch: string;
  gan_zhi: string;
  stem_element: SynastryElementZh;
  branch_element: SynastryElementZh;
  natal_ten_god: string;
  hidden_stems: SynastryHiddenStemFact[];
  na_yin: string;
}

export interface SynastryPrecisionDisclosureDetail {
  mode: SynastryPrecisionMode;
  self_hour_precision: SynastryHourPrecision;
  partner_hour_precision: SynastryHourPrecision;
  badge_text_zh: string;
  badge_text_en: string;
  affected_areas_zh: string[];
  affected_areas_en: string[];
}

// ---- P1: ZiPing Pattern, Useful/Savior God, 5-Stem & Taiji Flip ----

export type SynastryPatternType = 'regular' | 'lu_ren' | 'follow' | 'dominant';
export type SynastryPatternConfidence = 'high' | 'medium' | 'tentative';
export type SynastryStrengthBand = 'strong' | 'balanced' | 'weak';

export interface SingleChartZipingProfile {
  day_master: string;
  day_master_element: SynastryElementZh;
  hour_precision: SynastryHourPrecision;
  observed_pillars: SynastryPillarPosition[];
  wuxing_percent: Record<SynastryElementZh, number>;
  day_master_strength_score: number;
  day_master_strength_band: SynastryStrengthBand;
  day_master_strength_label: string;
  pattern_type: SynastryPatternType;
  pattern_name: string;
  pattern_name_en: string;
  pattern_confidence: SynastryPatternConfidence;
  favorable_elements: SynastryElementZh[];
  auxiliary_savior_element: SynastryElementZh | null;
  unfavorable_elements: SynastryElementZh[];
  main_qi_roots: SynastryElementZh[];
  all_roots: SynastryElementZh[];
  visible_stems: string[];
  month_branch: string;
}

export type SynastryDayMasterRelationType =
  | 'true_transform'
  | 'affectionate_bind'
  | 'entangling_bind'
  | 'same_stem_mirror'
  | 'same_element_opposite_polarity'
  | 'opposite_polarity_generate'
  | 'same_polarity_generate'
  | 'yin_controls_yang_soft'
  | 'same_polarity_control';

export type SynastryCompetingDirection =
  | 'none'
  | 'multiple_A_for_B'
  | 'multiple_B_for_A'
  | 'mutual_multiple';

export interface SynastryDayMasterInteraction {
  self_stem: string;
  partner_stem: string;
  is_five_combination: boolean;
  combination_element: SynastryElementZh | null;
  combination_label: string | null;
  relation_type: SynastryDayMasterRelationType;
  competing_combine: boolean;
  competing_direction: SynastryCompetingDirection;
  self_stem_total_count: number;
  partner_stem_total_count: number;
  direction_summary_zh: string;
  direction_summary_en: string;
}

export interface SynastryTaijiPillarProjection {
  position: SynastryPillarPosition;
  index: number;
  stem: string;
  branch: string;
  stem_ten_god: string;
  branch_main_ten_god: string;
  hidden_ten_gods: SynastryHiddenStemFact[];
}

export interface SynastryTaijiRoleWeight {
  ten_god: string;
  ten_god_en: string;
  weight: number;
  theme_zh: string;
  theme_en: string;
}

export interface SynastryTaijiPerspective {
  observer_day_master: string;
  target_day_master: string;
  target_dm_as_observer_tengod: string;
  target_dm_as_observer_tengod_en: string;
  target_pillars_in_observer_view: SynastryTaijiPillarProjection[];
  top_projected_roles: SynastryTaijiRoleWeight[];
}

export interface SynastryNourishmentDirection {
  supply_score: number;
  burden_score: number;
  net_score: number;
  supplied_favorable_elements: SynastryElementZh[];
  burdened_unfavorable_elements: SynastryElementZh[];
  pattern_rescue: boolean;
  pattern_rescue_element: SynastryElementZh | null;
  pattern_rescue_note_zh: string | null;
  pattern_rescue_note_en: string | null;
  pattern_damage: boolean;
  pattern_damage_note_zh: string | null;
  pattern_damage_note_en: string | null;
}

export interface ZipingSynastryFacts {
  self_profile: SingleChartZipingProfile;
  partner_profile: SingleChartZipingProfile;
  self_to_partner: SynastryNourishmentDirection;
  partner_to_self: SynastryNourishmentDirection;
  mutual_nourishment_balance: number;
  asymmetry: number;
  day_master_interaction: SynastryDayMasterInteraction;
  self_as_taiji: SynastryTaijiPerspective;
  partner_as_taiji: SynastryTaijiPerspective;
}

// ---- P2: QiongTongBaoJian 2D Climate & TiaoHou ----

export interface SynastryClimateVector {
  thermal: number;
  moisture: number;
  distance: number;
  label_zh: string;
  label_en: string;
}

export interface SynastryTiaoHouNeed {
  day_master: string;
  month_branch: string;
  primary_stems: string[];
  secondary_stems: string[];
  climate_note_zh: string;
  climate_note_en: string;
}

export type SynastryClimateEffect =
  | 'mutually_balancing'
  | 'both_mild_balanced'
  | 'both_cold_damp'
  | 'both_hot_dry'
  | 'neutral_shift';

export interface TiaoHouSynastryFacts {
  self_climate: SynastryClimateVector;
  partner_climate: SynastryClimateVector;
  combined_climate: SynastryClimateVector;
  delta_distance: number;
  self_need: SynastryTiaoHouNeed;
  partner_need: SynastryTiaoHouNeed;
  partner_delivers_self_tiaohou: boolean;
  partner_delivered_stems: string[];
  self_delivers_partner_tiaohou: boolean;
  self_delivered_stems: string[];
  exact_delivery_count: number;
  climate_effect: SynastryClimateEffect;
  climate_amplification_warning: boolean;
  tiaohou_rescue_score: number;
}

// ---- P3: MangPai Palace, Cross-Chart Interactions, Storage, Lu, YangRen, XunKong ----

export type SynastryPunishmentSubtype =
  | 'wuli'
  | 'shishi'
  | 'wuen'
  | 'self_punish';

export interface CrossPillarRelationFact {
  id: string;
  relation_type: SynastryRelationType;
  kind: SynastryLinkKind;
  self_pillar: SynastryPillarPosition;
  partner_pillar: SynastryPillarPosition;
  self_pillar_index: number;
  partner_pillar_index: number;
  self_char: string;
  partner_char: string;
  char_layer: SynastryLinkCharLayer;
  label_zh: string;
  label_en: string;
  subtitle_zh: string;
  subtitle_en: string;
  base_intensity: number;
  pair_weight: number;
  priority_score: number;
  result_element?: SynastryElementZh | null;
  minor_break_undertone?: boolean;
  mitigated_by_combine?: boolean;
  high_voltage_spouse_clash?: boolean;
  mirror_blindspot_flag?: boolean;
  punishment_subtype?: SynastryPunishmentSubtype | null;
  combination_state?: 'true_transform' | 'affectionate_bind' | 'entangling_bind' | null;
  competing_combine?: boolean;
  group_branches?: string[];
  completing_owner?: 'self' | 'partner' | 'both' | null;
}

/**
 * Storage dynamics (辰/戌/丑/未). Strictly uses `storage` / `库` terminology;
 * NEVER uses 十二长生 terms (`墓` / `墓库` / `入墓`).
 */
export interface SynastryStorageInteractionFact {
  type:
    | 'self_enters_partner_storage'
    | 'partner_enters_self_storage'
    | 'beneficial_storage_open'
    | 'volatile_storage_open';
  storage_owner: 'self' | 'partner';
  storage_branch: '辰' | '戌' | '丑' | '未';
  storage_element: SynastryElementZh;
  storage_pillar: SynastryPillarPosition;
  actor_pillar: SynastryPillarPosition;
  actor_branch: string;
  summary_zh: string;
  summary_en: string;
}

export interface SynastryLuInterplayFact {
  self_lu_branch: string;
  partner_lu_branch: string;
  partner_carries_self_lu: boolean;
  self_carries_partner_lu: boolean;
  partner_clashes_self_lu: boolean;
  self_clashes_partner_lu: boolean;
  notes_zh: string[];
  notes_en: string[];
}

/**
 * Yang-Ren strictly ONLY for the 5 Yang stems (甲卯/丙戊午/庚酉/壬子).
 * Five Yin stems use `jie_cai_peak_branch` and are NEVER labeled Yang-Ren.
 */
export interface SynastryYangRenInterplayFact {
  self_yang_ren_branch: string | null;
  partner_yang_ren_branch: string | null;
  self_jie_cai_peak_branch: string | null;
  partner_jie_cai_peak_branch: string | null;
  blade_tames_killing: boolean;
  blade_clashed: boolean;
  notes_zh: string[];
  notes_en: string[];
}

export interface SynastryXunKongInterplayFact {
  self_day_xunkong: [string, string];
  partner_day_xunkong: [string, string];
  void_filled: Array<{
    filled_owner: 'self' | 'partner';
    filler_owner: 'self' | 'partner';
    filler_pillar: SynastryPillarPosition;
    branch: string;
  }>;
  void_activated: Array<{
    void_owner: 'self' | 'partner';
    actor_owner: 'self' | 'partner';
    actor_pillar: SynastryPillarPosition;
    branch: string;
    activation: 'combine' | 'clash';
  }>;
}

export interface MangpaiSynastryFacts {
  normalization_factor: number;
  active_pair_count: number;
  relations: CrossPillarRelationFact[];
  has_heaven_earth_harmony: boolean;
  has_day_heaven_earth_harmony: boolean;
  has_day_day_clash: boolean;
  has_day_day_heaven_earth_clash: boolean;
  storage_dynamics: SynastryStorageInteractionFact[];
  lu_interplay: SynastryLuInterplayFact;
  yangren_interplay: SynastryYangRenInterplayFact;
  xunkong_interplay: SynastryXunKongInterplayFact;
}

// ---- P4: DiTianSui Body Strength, Flow Loop & Two-Qi Mediator ----

export type SynastryBodyStrengthDynamics =
  | 'complementary_anchor'
  | 'dual_strong_autonomy'
  | 'dual_gentle_resonance'
  | 'steady_balanced';

export type SynastryMuddinessFlag =
  | 'owl_steals_food'
  | 'wealth_resource_clash'
  | 'officer_killing_mixed';

export interface SynastryTwoQiBattleFact {
  clashing_elements: [SynastryElementZh, SynastryElementZh];
  mediator_element: SynastryElementZh;
  mediator_element_key: SynastryElementKey;
  in_chart_holder: 'self' | 'partner' | 'both' | 'neither';
  trigger_source: 'element_dominance' | 'core_palace_clash' | 'both';
  behavioral_mapping_zh: string;
  behavioral_mapping_en: string;
}

export interface DiTianSuiSynastryFacts {
  self_strength_band: SynastryStrengthBand;
  partner_strength_band: SynastryStrengthBand;
  body_strength_dynamics: SynastryBodyStrengthDynamics;
  combined_wuxing_percent: Record<SynastryElementZh, number>;
  longest_flow_chain: number;
  entropy_score: number;
  muddiness_flags: SynastryMuddinessFlag[];
  muddiness_penalty: number;
  circulation_index: number;
  two_qi_battles: SynastryTwoQiBattleFact[];
  primary_mediator: SynastryTwoQiBattleFact | null;
}

// ---- P5: Timing (10-Year DaYun Sync + Active Month + Daily Heating/Caution Scan) ----

export type SynastryAnnualRhythm =
  | 'mutual_upswing'
  | 'complementary_relay'
  | 'co_consolidation'
  | 'steady_sync';

export interface SynastryAnnualSyncItem {
  year: number;
  year_gan_zhi: string;
  self_dayun_gan_zhi: string | null;
  partner_dayun_gan_zhi: string | null;
  self_score: number;
  partner_score: number;
  rhythm: SynastryAnnualRhythm;
}

export interface SynastryTenYearSyncFacts {
  start_year: number;
  end_year: number;
  self_dayun_boundary_approx: boolean;
  partner_dayun_boundary_approx: boolean;
  years: SynastryAnnualSyncItem[];
  mutual_upswing_count: number;
  complementary_relay_count: number;
  co_consolidation_count: number;
  sync_summary_score: number;
  summary_zh: string;
  summary_en: string;
}

export type SynastryMonthPersonStateCode =
  | 'eager_intense'
  | 'overthinking'
  | 'relaxed_open'
  | 'pragmatic_steady'
  | 'cautious_guarded'
  | 'bandwidth_split'
  | 'warming_proactive'
  | 'steady_observing';

export interface SynastryMonthPersonStateFact {
  month_stem_ten_god: string;
  month_branch_ten_god: string;
  clashes_day_branch: boolean;
  combines_day_branch: boolean;
  clashes_month_branch: boolean;
  combines_month_branch: boolean;
  climate_shift: 'warming' | 'cooling' | 'moistening' | 'drying' | 'neutral';
  state_code: SynastryMonthPersonStateCode;
  tag_zh: string;
  tag_en: string;
  body_zh: string;
  body_en: string;
  evidence: string[];
}

export type SynastryCoupleMonthTrigger =
  | 're_triggers_natal_clash'
  | 'mediates_natal_clash'
  | 'completes_cross_harmony'
  | 'neutral_background';

export interface SynastryHeatingWindowDTO {
  start_date: string;
  end_date: string;
  display_label: string;
  peak_day_gan_zhi: string;
  trigger_reason: string;
}

export interface SynastryCautionDateDTO {
  solar_date: string;
  display_date: string;
  day_gan_zhi: string;
  reason: string;
  reason_code?: string;
}

export interface SynastryActiveMonthTimingFacts {
  liuyue_key: string;
  bazi_year: number;
  reference_date: string;
  year_gan_zhi: string;
  month_gan_zhi: string;
  solar_term_start: { name: string; date: string };
  solar_term_end: { name: string; date: string; inclusive_end_date: string };
  display_title_zh: string;
  display_title_en: string;
  solar_range_label_zh: string;
  solar_range_label_en: string;
  self_month_state: SynastryMonthPersonStateFact;
  partner_month_state: SynastryMonthPersonStateFact;
  couple_month_trigger: SynastryCoupleMonthTrigger;
  couple_month_trigger_note_zh: string;
  couple_month_trigger_note_en: string;
  heating_window_zh: SynastryHeatingWindowDTO;
  heating_window_en: SynastryHeatingWindowDTO;
  caution_dates_zh: SynastryCautionDateDTO[];
  caution_dates_en: SynastryCautionDateDTO[];
  action_banner_zh: string;
  action_banner_en: string;
  detail_note_zh: string;
  detail_note_en: string;
}

export interface SynastryTimingFacts {
  ten_year_sync: SynastryTenYearSyncFacts;
  active_month_timing: SynastryActiveMonthTimingFacts;
}

// ---- P6: NaYin & ShenSha (Hard Cap ±6 per dimension) ----

export interface SynastryNaYinPairFact {
  self_nayin: string;
  partner_nayin: string;
  self_element: SynastryElementZh | null;
  partner_element: SynastryElementZh | null;
  relation: 'generate' | 'same' | 'special_harmony' | 'control' | 'neutral';
  score_delta: number;
  note_zh: string;
  note_en: string;
}

export type SynastryShenShaCode =
  | 'mutual_tianyi_guiren'
  | 'cross_hongluan_tianxi'
  | 'cross_peach_blossom'
  | 'cross_hongyan'
  | 'cross_huagai'
  | 'cross_guchen_guasu'
  | 'cross_yima'
  | 'yinchayangcuo_flag';

export interface SynastryShenShaMatchFact {
  code: SynastryShenShaCode;
  label_zh: string;
  label_en: string;
  direction: 'mutual' | 'self_to_partner' | 'partner_to_self' | 'self_natal' | 'partner_natal';
  raw_delta: number;
  dimension: SynastryDimensionKey;
  evidence: string;
}

export interface ShenShaNaYinSynastryFacts {
  year_nayin: SynastryNaYinPairFact;
  day_nayin: SynastryNaYinPairFact;
  nayin_total_delta: number;
  matches: SynastryShenShaMatchFact[];
  /** Strictly clamped within [-6, +6] for every dimension. */
  dimension_deltas: Record<SynastryDimensionKey, number>;
}

// ---- Master Read-Only Engine AST ----

export interface SynastryFactsAST {
  engine_version: typeof SYNASTRY_ENGINE_VERSION;
  pair_key: string;
  input_hash: string;
  context: SynastryContext;
  locale: SupportedLocale;
  self_name: string;
  partner_name: string;
  precision_disclosure: SynastryPrecisionDisclosureDetail;
  ziping: ZipingSynastryFacts;
  tiaohou: TiaoHouSynastryFacts;
  mangpai: MangpaiSynastryFacts;
  ditiansui: DiTianSuiSynastryFacts;
  timing: SynastryTimingFacts;
  shensha_nayin: ShenShaNaYinSynastryFacts;
  scores: SynastryScoresDTO;
  score_breakdown: Record<SynastryDimensionKey, Record<string, number>>;
}

// ============================================================
// Wire DTO Contracts (1:1 snake_case parity with iOS & REST API)
// ============================================================

export interface SynastryPrecisionDisclosureDTO {
  mode: SynastryPrecisionMode;
  self_hour_precision: SynastryHourPrecision;
  partner_hour_precision: SynastryHourPrecision;
  badge_text: string;
  affected_areas: string[];
}

export interface SynastryPillarDTO {
  position: SynastryPillarPosition;
  index: number;
  label: string;
  stem: string;
  branch: string;
  stem_element: SynastryElementKey | '';
  branch_element: SynastryElementKey | '';
  natal_ten_god: string;
  taiji_ten_god_from_other: string;
  is_unknown: boolean;
}

export interface SynastryProfileSnapshotDTO {
  profile_id: string;
  name: string;
  short_tag: string;
  gender: 'male' | 'female' | 'unknown';
  day_master: string;
  day_master_stem: string;
  day_master_element: SynastryElementKey;
  day_pillar: string;
  day_stem: string;
  day_branch: string;
  hour_precision: SynastryHourPrecision;
  precision_subtitle: string;
  pillars: [SynastryPillarDTO, SynastryPillarDTO, SynastryPillarDTO, SynastryPillarDTO];
}

export interface SynastryDimensionScoreDTO {
  key: SynastryDimensionKey;
  label: string;
  score: number;
}

export interface SynastryScoresDTO {
  overall_score: number;
  tier_label: string;
  dimensions: [
    SynastryDimensionScoreDTO,
    SynastryDimensionScoreDTO,
    SynastryDimensionScoreDTO,
    SynastryDimensionScoreDTO,
  ];
}

export interface SynastryPerspectiveDTO {
  viewpoint: 'self' | 'partner';
  toggle_cta: string;
  eyebrow: string;
  headline: string;
  summary: string;
  taiji_role_summary: string;
}

export interface SynastryVisualLinkDTO {
  id: string;
  relation_type: SynastryRelationType;
  kind: SynastryLinkKind;
  title: string;
  subtitle: string;
  self_pillar_index: number;
  partner_pillar_index: number;
  self_char: string;
  partner_char: string;
  char_layer: SynastryLinkCharLayer;
  self_anchor: SynastryAnchorHint;
  partner_anchor: SynastryAnchorHint;
  priority_score: number;
  explanation_self_view: string;
  explanation_partner_view: string;
}

export interface SynastryFiveElementItemDTO {
  element: SynastryElementKey;
  label: string;
  self_strength: number;
  partner_strength: number;
  self_percent: number;
  partner_percent: number;
  role_tag_self_view: string;
  role_tag_partner_view: string;
  is_key_complement: boolean;
}

export interface SynastryFiveElementsSummaryDTO {
  headline: string;
  detail: string;
}

export interface SynastryMediatorElementDTO {
  element: SynastryElementKey;
  label: string;
  holder: 'self' | 'partner' | 'both' | 'neither';
  action_hint: string;
}

export interface SynastryFiveElementsDTO {
  items: [
    SynastryFiveElementItemDTO,
    SynastryFiveElementItemDTO,
    SynastryFiveElementItemDTO,
    SynastryFiveElementItemDTO,
    SynastryFiveElementItemDTO,
  ];
  summary_self_view: SynastryFiveElementsSummaryDTO;
  summary_partner_view: SynastryFiveElementsSummaryDTO;
  mediator_element: SynastryMediatorElementDTO | null;
}

export interface SynastryActiveMonthPreviewDTO {
  liuyue_key: string;
  display_title: string;
  year_gan_zhi: string;
  month_gan_zhi: string;
  solar_range_label: string;
  heating_window: SynastryHeatingWindowDTO;
  caution_dates: SynastryCautionDateDTO[];
}

export interface SynastryFollowUpQuotaDTO {
  is_unlimited: boolean;
  free_limit: number;
  free_used: number;
  free_remaining: number;
}

/**
 * Pure deterministic chart payload emitted by the Classical Synastry Engine.
 * Service layer decorates this with `partner_slot_index`, `is_free_partner_slot`,
 * `follow_up_quota`, and `access` to produce `SynastryChartResponseDTO`.
 */
export interface SynastryEngineChartPayload {
  engine_version: typeof SYNASTRY_ENGINE_VERSION;
  pair_key: string;
  input_hash: string;
  context: SynastryContext;
  context_label: string;
  locale: SupportedLocale;
  precision_disclosure: SynastryPrecisionDisclosureDTO;
  self_profile: SynastryProfileSnapshotDTO;
  partner_profile: SynastryProfileSnapshotDTO;
  scores: SynastryScoresDTO;
  self_perspective: SynastryPerspectiveDTO;
  partner_perspective: SynastryPerspectiveDTO;
  visual_links: SynastryVisualLinkDTO[];
  default_selected_link_id: string | null;
  five_elements: SynastryFiveElementsDTO;
  active_month_preview: SynastryActiveMonthPreviewDTO;
}

export interface SynastryEngineComputationResult {
  ast: SynastryFactsAST;
  chartPayload: SynastryEngineChartPayload;
}

// ---- Endpoint 1: POST /api/v2/synastry/chart ----

export interface SynastryChartRequestDTO {
  self_profile_id?: string;
  partner_profile_id: string;
  context?: SynastryContext;
  locale?: SupportedLocale;
}

export interface SynastryChartResponseDTO extends SynastryEngineChartPayload {
  partner_slot_index: number;
  is_free_partner_slot: boolean;
  follow_up_quota: SynastryFollowUpQuotaDTO;
  access: SynastryContentAccessPayload;
}

// ---- Endpoint 2 & 3: POST /api/v2/synastry/report/resolve & GET /api/v2/synastry/report ----

export type SynastryReportSectionMode = 'trial_2' | 'full_5';
export type SynastryReportResolveAction = 'trial_2' | 'full_5' | 'backfill_3_to_5';

export interface SynastryReportResolveRequestDTO {
  self_profile_id?: string;
  partner_profile_id: string;
  context?: SynastryContext;
  locale?: SupportedLocale;
  action?: SynastryReportResolveAction;
  payment_mode?: 'quota' | 'credits';
  idempotency_key?: string;
}

export interface SynastryReportBlockDTO {
  id: string;
  subtitle: string;
  paragraph: string;
  highlight_phrase: string | null;
}

export interface SynastryReportSectionDTO {
  id: string;
  section_number: 1 | 2 | 3 | 4 | 5;
  key: SynastryReportSectionKey;
  jump_pill_label: string;
  section_title: string;
  quiet_note: string;
  dot_tone: SynastryDotTone;
  is_locked: boolean;
  lock_teaser: string | null;
  blocks: SynastryReportBlockDTO[];
}

export interface SynastryReportTeaserBlockDTO {
  section_key: SynastryReportSectionKey;
  dot_tone: SynastryDotTone;
  subtitle: string;
  paragraph: string;
}

export interface SynastryReportPreviewExcerptDTO {
  lead_summary: string;
  teaser_blocks: SynastryReportTeaserBlockDTO[];
}

export interface SynastryReportContentDTO {
  schema_version: typeof SYNASTRY_REPORT_SCHEMA_VERSION;
  overall_score: number;
  tier_label: string;
  dimensions: SynastryScoresDTO['dimensions'];
  overall_summary: string;
  preview_excerpt: SynastryReportPreviewExcerptDTO;
  sections: SynastryReportSectionDTO[];
  suggested_questions: [string, string];
}

export interface SynastryReportEntitlementDTO {
  partner_slot_index: number;
  is_free_partner_slot: boolean;
  total_sections: number;
  unlocked_sections: number;
  has_locked_sections: boolean;
  locked_section_titles: string[];
  unlock_cta_label: string | null;
}

export interface SynastryReportResponseDTO {
  status: SynastryPollingStatus;
  generation_id: string | null;
  artifact_id: string | null;
  pair_key: string;
  context: SynastryContext;
  input_hash: string;
  poll_after_ms: number | null;
  retry_after_ms: number | null;
  next_action: SynastryNextAction;
  content_locale: SupportedLocale;
  source_locale: SupportedLocale;
  section_mode?: SynastryReportSectionMode;
  access: SynastryContentAccessPayload;
  entitlement: SynastryReportEntitlementDTO;
  report: SynastryReportContentDTO | null;
}

// ---- Endpoint 4 & 5: POST /api/v2/synastry/monthly/resolve & GET /api/v2/synastry/monthly ----

export interface SynastryMonthlyResolveRequestDTO {
  self_profile_id?: string;
  partner_profile_id: string;
  context?: SynastryContext;
  liuyue_key?: string;
  locale?: SupportedLocale;
}

export interface SynastryMonthlyPersonStateDTO {
  title: string;
  tag: string;
  body: string;
  accent_tone: 'archive_blue' | 'rosewood';
}

export interface SynastryMonthlyContentDTO {
  schema_version: typeof SYNASTRY_MONTHLY_SCHEMA_VERSION;
  liuyue_key: string;
  display_title: string;
  badge_label: string;
  year_gan_zhi: string;
  month_gan_zhi: string;
  solar_range_label: string;
  self_state: SynastryMonthlyPersonStateDTO;
  partner_state: SynastryMonthlyPersonStateDTO;
  heating_window: SynastryHeatingWindowDTO;
  caution_dates: SynastryCautionDateDTO[];
  action_banner: string;
  detail_note: string;
}

export interface SynastryMonthlyResponseDTO {
  status: SynastryPollingStatus;
  generation_id: string | null;
  artifact_id: string | null;
  liuyue_key: string;
  poll_after_ms: number | null;
  retry_after_ms: number | null;
  next_action?: SynastryNextAction;
  content_locale: SupportedLocale;
  source_locale: SupportedLocale;
  access: SynastryContentAccessPayload;
  monthly: SynastryMonthlyContentDTO | null;
}

// ---- Endpoint 6 & 7: POST & GET /api/v2/synastry/follow-ups ----

export interface SynastryFollowUpCreateRequestDTO {
  report_id?: string | null;
  self_profile_id?: string;
  partner_profile_id: string;
  context?: SynastryContext;
  client_request_id: string;
  question: string;
  parent_follow_up_id?: string | null;
  suggested_index?: 0 | 1 | null;
  locale?: SupportedLocale;
  payment_mode?: 'quota' | 'credits';
  idempotency_key?: string;
}

export interface SynastryFollowUpAnswerDTO {
  schema_version: typeof SYNASTRY_FOLLOWUP_SCHEMA_VERSION;
  direct_answer: string;
  highlight_phrase: string | null;
  action_tip: string;
  follow_up_prompts: [string, string];
}

export interface SynastryFollowUpItemDTO {
  follow_up_id: string;
  report_id: string | null;
  client_request_id: string;
  parent_follow_up_id: string | null;
  suggested_index: 0 | 1 | null;
  question: string;
  answer: SynastryFollowUpAnswerDTO;
  created_at: string;
  ready_at: string;
  content_locale: SupportedLocale;
  source_locale: SupportedLocale;
}

export interface SynastryFollowUpResolveResponseDTO {
  status: SynastryArtifactStatus;
  generation_id: string;
  retry_after_ms: number | null;
  next_action: SynastryNextAction;
  follow_up_quota: SynastryFollowUpQuotaDTO;
  access: SynastryContentAccessPayload;
  follow_up: SynastryFollowUpItemDTO | null;
}

export interface SynastryFollowUpListResponseDTO {
  pair_key: string;
  context: SynastryContext;
  follow_up_quota: SynastryFollowUpQuotaDTO;
  items: SynastryFollowUpItemDTO[];
  access: SynastryContentAccessPayload;
}

// ============================================================
// Database & Repository Row Contracts (for synastryRepository.ts)
// ============================================================

export interface SynastryPartnerSlotResolution {
  allowed: boolean;
  slot_index: number;
  is_free_slot: boolean;
  has_existing_ready: boolean;
  gate_reason: string | null;
}

export interface SynastryLeaseColumns {
  status: SynastryArtifactStatus;
  lease_token: string | null;
  lease_epoch: number;
  attempt_count: number;
  lease_expires_at: string | null;
  next_retry_at: string | null;
  last_error: string | null;
}

export interface SynastryReportRow extends SynastryLeaseColumns {
  id: string;
  user_id: string;
  self_profile_id: string;
  partner_profile_id: string;
  context: SynastryContext;
  input_hash: string;
  engine_version: string;
  source_locale: SupportedLocale;
  section_mode?: SynastryReportSectionMode;
  trial_source_report_id?: string | null;
  facts_snapshot: SynastryFactsAST | null;
  report_content: SynastryReportContentDTO | null;
  prompt_version: string | null;
  model_used: string | null;
  created_at: string;
  updated_at: string;
  ready_at: string | null;
}

export interface SynastryMonthlyWindowRow extends SynastryLeaseColumns {
  id: string;
  user_id: string;
  self_profile_id: string;
  partner_profile_id: string;
  context: SynastryContext;
  liuyue_key: string;
  input_hash: string;
  engine_version: string;
  source_locale: SupportedLocale;
  facts_snapshot: SynastryActiveMonthTimingFacts | null;
  monthly_content: SynastryMonthlyContentDTO | null;
  prompt_version: string | null;
  model_used: string | null;
  created_at: string;
  updated_at: string;
  ready_at: string | null;
}

export interface SynastryFollowUpRow extends SynastryLeaseColumns {
  id: string;
  user_id: string;
  report_id: string | null;
  self_profile_id: string;
  partner_profile_id: string;
  context: SynastryContext;
  client_request_id: string;
  parent_follow_up_id: string | null;
  suggested_index: 0 | 1 | null;
  question: string;
  source_locale: SupportedLocale;
  is_free_trial: boolean;
  answer_content: SynastryFollowUpAnswerDTO | null;
  prompt_version: string | null;
  model_used: string | null;
  created_at: string;
  updated_at: string;
  ready_at: string | null;
}
