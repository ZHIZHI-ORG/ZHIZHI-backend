import type { ContentAccess } from './ContentAccess';
import type {
  DailyFortuneHiddenStem,
  DailyFortuneJsonValue,
  DailyFortuneMingliInteraction,
} from './DailyFortune';
import type { SupportedLocale } from '../utils/locale';

export const MONTHLY_FORTUNE_SCHEMA_VERSION = 'monthly_fortune_v1' as const;
export const MONTHLY_FORTUNE_FACT_VERSION = 'monthly_fortune_facts_v1' as const;
export const MANGPAI_STRUCTURE_FACTS_VERSION = 'mangpai_structure_facts_v1' as const;

export const MONTHLY_FORTUNE_ARTIFACT_STATUSES = [
  'generating',
  'retry_wait',
  'ready',
] as const;

/**
 * Recoverable lease state machine for monthly fortune artifacts.
 * Intentionally has NO terminal `'failed'` state so a transient error never
 * locks a user out for a 30-day solar-term month.
 */
export type MonthlyFortuneArtifactStatus =
  typeof MONTHLY_FORTUNE_ARTIFACT_STATUSES[number];

export const MONTHLY_FORTUNE_BANNER_STATUSES = [
  'pending',
  'generating',
  'ready',
] as const;

export type MonthlyFortuneBannerStatus =
  typeof MONTHLY_FORTUNE_BANNER_STATUSES[number];

export type MonthlyFortunePhaseKey = 'early' | 'mid' | 'late';

export type MonthlyFortuneRelationshipRoute =
  | 'single'
  | 'partnered'
  | 'general';

export type MonthlyFortuneKeyDateTone =
  | 'favorable'
  | 'opportunity'
  | 'caution'
  | 'settle';

export const MONTHLY_KEY_DATE_REF_IDS = [
  'K1',
  'K2',
  'K3',
  'K4',
  'K5',
  'K6',
] as const;

export type MonthlyKeyDateRefId = typeof MONTHLY_KEY_DATE_REF_IDS[number];

export type MonthlyKeyDateTriggerType =
  | 'clash_harmony_switch'
  | 'month_main_qi_grounded'
  | 'fuyin_or_pierce_lu_caution'
  | 'void_fill_or_exit'
  | 'month_transition_settlement';

export type MonthlyNatalPillarPosition = 'year' | 'month' | 'day' | 'hour';
export type MonthlyHostPalace = 'day' | 'hour';
export type MonthlyGuestPalace = 'year' | 'month';
export type MonthlyTenGodCategory =
  | 'wealth'
  | 'officer'
  | 'resource'
  | 'output'
  | 'peer';

export interface ContentAccessPayload extends ContentAccess {
  monthly_fortune_enabled?: boolean;
}

// ============================================================
// Wire Report & Summary DTO Contracts (1:1 parity with iOS)
// ============================================================

export interface MonthlySolarTermAnchor {
  name: string;
  date: string;
}

export interface MonthlySolarTermEndAnchor {
  name: string;
  date: string;
  inclusive_end_date: string;
  next_month_gan_zhi: string;
}

export interface MonthlyFortuneHero {
  dateline: string;
  headline: string;
  summary_hook: string;
  core_mantra: string;
}

export interface MonthlyFortunePhaseItem {
  key: MonthlyFortunePhaseKey;
  label: string;
  sub_note: string;
  date_range: string;
  body: string;
  focus: string | null;
}

export interface MonthlyFortuneOverallVolume {
  volume_label: string;
  title: string;
  description: string;
  opening_paragraphs: string[];
  opening_focus: string | null;
  phases: MonthlyFortunePhaseItem[];
}

export interface MonthlyFortuneVolumeSection {
  main_title: string;
  sub_note: string;
  paragraphs: string[];
  focus: string | null;
}

export interface MonthlyFortuneDomainVolume {
  volume_label: string;
  title: string;
  description: string;
  sections: MonthlyFortuneVolumeSection[];
}

export interface MonthlyFortuneRelationshipVolume extends MonthlyFortuneDomainVolume {
  relationship_route: MonthlyFortuneRelationshipRoute;
}

export interface MonthlyFortuneWellnessNote {
  label: string;
  tag: string;
  body: string;
}

export interface MonthlyFortuneKeyDateItem {
  ref_id: string;
  solar_date: string;
  display_date: string;
  day_gan_zhi: string;
  tag: string;
  tone: MonthlyFortuneKeyDateTone;
  body: string;
}

export interface MonthlyFortuneKeyDatesVolume {
  volume_label: string;
  title: string;
  description: string;
  items: MonthlyFortuneKeyDateItem[];
  colophon: string;
}

export interface MonthlyFortuneReportContent {
  schema_version: typeof MONTHLY_FORTUNE_SCHEMA_VERSION;
  liuyue_key: string;
  year_gan_zhi: string;
  month_gan_zhi: string;
  solar_term_start: MonthlySolarTermAnchor;
  solar_term_mid: MonthlySolarTermAnchor;
  solar_term_end: MonthlySolarTermEndAnchor;
  hero: MonthlyFortuneHero;
  vol_1_overall: MonthlyFortuneOverallVolume;
  vol_2_career: MonthlyFortuneDomainVolume;
  vol_3_wealth: MonthlyFortuneDomainVolume;
  vol_4_relationship: MonthlyFortuneRelationshipVolume;
  wellness_note: MonthlyFortuneWellnessNote;
  vol_5_key_dates: MonthlyFortuneKeyDatesVolume;
}

export interface MonthlyFortuneSummaryDTO {
  liuyue_key: string;
  status: MonthlyFortuneBannerStatus;
  artifact_id: string | null;
  eyebrow: string;
  headline: string;
  hook: string;
  solar_range_label: string;
  poll_after_ms: number | null;
  access: ContentAccessPayload;
  report: MonthlyFortuneReportContent | null;
}

export interface MonthlyFortuneBannerPreview {
  eyebrow: string;
  headline: string;
  hook: string;
  solar_range_label: string;
}

// ============================================================
// Mang-Pai (盲派) Deterministic Structure Facts Contracts
// ============================================================

export interface MangpaiSeatedTenGodFact {
  palace: MonthlyHostPalace;
  part: 'stem' | 'branch_main_qi' | 'branch_hidden';
  stem: string;
  branch: string;
  ten_god: string;
  element: string;
  category: MonthlyTenGodCategory;
}

export interface MangpaiIncomingTenGodFact {
  source: 'year' | 'month' | 'dayun' | 'liunian' | 'liuyue';
  part: 'stem' | 'branch_main_qi' | 'branch_hidden';
  stem: string;
  branch: string;
  ten_god: string;
  element: string;
  category: MonthlyTenGodCategory;
}

export interface MangpaiBladeAndPeerPeakFacts {
  day_master: string;
  is_yang_day_master: boolean;
  lu_branch: string;
  /** Strictly ONLY populated for the 5 Yang stems (甲卯/丙戊午/庚酉/壬子); null for all 5 Yin stems. */
  yang_ren_branch: string | null;
  /** Populated ONLY for the 5 Yin stems using growth/corner branches (乙寅/丁己巳/辛申/癸亥), never tomb branches. */
  jie_cai_peak_branch: string | null;
  lu_present_in: Array<'year' | 'month' | 'day' | 'hour' | 'dayun' | 'liunian' | 'liuyue'>;
  yang_ren_present_in: Array<'year' | 'month' | 'day' | 'hour' | 'dayun' | 'liunian' | 'liuyue'>;
  jie_cai_peak_present_in: Array<'year' | 'month' | 'day' | 'hour' | 'dayun' | 'liunian' | 'liuyue'>;
  liuyue_triggers_yang_ren_clash: boolean;
  liuyue_triggers_lu_clash_or_pierce: boolean;
  evidence: string[];
}

export interface MangpaiPillarUnitModifierFact {
  source: 'year' | 'month' | 'day' | 'hour' | 'dayun' | 'liunian' | 'liuyue';
  gan_zhi: string;
  stem: string;
  branch: string;
  stem_element: string;
  branch_element: string;
  ten_god_stem: string;
  ten_god_branch_main: string;
  mechanic: 'capped_by_stem' | 'undercut_by_branch';
  summary: string;
}

export interface MangpaiVirtualFloatingFact {
  source: 'year' | 'month' | 'hour' | 'dayun' | 'liunian' | 'liuyue';
  stem: string;
  element: string;
  ten_god: string;
  category: MonthlyTenGodCategory;
  summary: string;
}

export interface MangpaiLianTiFact {
  source: 'year' | 'month' | 'day' | 'hour' | 'dayun' | 'liunian' | 'liuyue';
  gan_zhi: string;
  stem: string;
  branch: string;
  relation_mode: 'same_element_pillar' | 'generative_root_shield';
  protects_host_root: boolean;
  summary: string;
}

export interface MangpaiStemFiveCombinationFact {
  participants: Array<'year' | 'month' | 'day' | 'hour' | 'dayun' | 'liunian' | 'liuyue'>;
  stems: [string, string];
  target_element: string;
  label: string;
  involves_day_master: boolean;
  involves_host: boolean;
  involves_liuyue: boolean;
  effect_type: 'host_capture' | 'bind_distraction' | 'cooperative_link';
  summary: string;
}

export interface MangpaiClashHarmonySwitchFact {
  switch_type: 'clash_resolved_by_combination' | 'combination_broken_by_clash';
  layer: 'branch' | 'stem';
  base_relation: string;
  liuyue_trigger: string;
  involved_branches_or_stems: string[];
  involves_host: boolean;
  summary: string;
}

export interface MangpaiPillarMechanicsFacts {
  capped_by_stem: MangpaiPillarUnitModifierFact[];
  undercut_by_branch: MangpaiPillarUnitModifierFact[];
  virtual_floating: MangpaiVirtualFloatingFact[];
  lian_ti: MangpaiLianTiFact[];
  stem_five_combinations: MangpaiStemFiveCombinationFact[];
  clash_harmony_switches: MangpaiClashHarmonySwitchFact[];
}

export type MangpaiWorkClassification =
  | 'host_palace_strain_or_loss'
  | 'guest_captured_into_host'
  | 'guest_peer_contention'
  | 'external_pressure_or_drain'
  | 'host_steady_cultivation';

export type MangpaiPalaceImpactTag =
  | 'spouse_palace_shaken'
  | 'hour_palace_shaken'
  | 'resource_or_wealth_drain'
  | 'career_or_role_strain'
  | 'host_capture_gain'
  | 'peer_bandwidth_split'
  | 'steady_accumulation';

export interface MangpaiWorkVectorFact {
  id: string;
  classification: MangpaiWorkClassification;
  target_category: MonthlyTenGodCategory | 'palace';
  host_palace: MonthlyHostPalace | null;
  guest_source: 'year' | 'month' | 'dayun' | 'liunian' | 'liuyue' | null;
  mechanism: string;
  /** Strictly false whenever host-seated wealth/officer is clashed or pierced! */
  is_wealth_or_officer_capture: boolean;
  palace_impacts: MangpaiPalaceImpactTag[];
  summary: string;
}

export type ZiPingMangPaiQuadrant =
  | 'harmonious_harvest'
  | 'external_breakthrough_with_internal_drain'
  | 'surface_calm_with_host_strain'
  | 'conserve_and_guard_foundation';

export interface ZiPingMangPaiArbitrationSummary {
  quadrant: ZiPingMangPaiQuadrant;
  ziping_axis: 'supportive' | 'strained';
  mangpai_axis: 'productive' | 'draining';
  ziping_rationale: string[];
  mangpai_rationale: string[];
  reconciliation_verdict: string;
}

export interface MangpaiStructureFacts {
  method_version: typeof MANGPAI_STRUCTURE_FACTS_VERSION;
  hour_precision: 'known' | 'unknown';
  observed_pillars: MonthlyNatalPillarPosition[];
  host_palaces: MonthlyHostPalace[];
  guest_palaces: MonthlyGuestPalace[];
  host_seated_ten_gods: MangpaiSeatedTenGodFact[];
  guest_incoming_ten_gods: MangpaiIncomingTenGodFact[];
  anti_inversion_guard_triggered: boolean;
  blade_and_peer_peak: MangpaiBladeAndPeerPeakFacts;
  pillar_mechanics: MangpaiPillarMechanicsFacts;
  work_vectors: MangpaiWorkVectorFact[];
  arbitration_summary: ZiPingMangPaiArbitrationSummary;
}

// ============================================================
// Monthly Projector & 30-Day Key Date Candidate Contracts
// ============================================================

export interface MonthlyKeyDateCandidate {
  ref_id: MonthlyKeyDateRefId;
  solar_date: string;
  display_date: string;
  display_date_zh: string;
  display_date_en: string;
  day_gan_zhi: string;
  day_stem: string;
  day_branch: string;
  ten_god_top: string;
  ten_god_bottom: string;
  phase_key: MonthlyFortunePhaseKey;
  trigger_type: MonthlyKeyDateTriggerType;
  matched_triggers: MonthlyKeyDateTriggerType[];
  recommended_tone: MonthlyFortuneKeyDateTone;
  score: number;
  evidence: string[];
}

/**
 * Strictly excludes `lifecycle` and `self_sitting` (十二长生).
 */
export interface MonthlyFortuneNatalPillarFact {
  position: MonthlyNatalPillarPosition;
  gan_zhi: string;
  stem: string;
  branch: string;
  stem_element: string;
  branch_element: string;
  ten_god: string;
  hidden_stems: DailyFortuneHiddenStem[];
  void_info: string;
  na_yin: string;
  shen_sha?: DailyFortuneJsonValue;
}

/**
 * Strictly excludes `lifecycle` and `self_sitting` (十二长生).
 * For unstarted luck (`童限`), `gan_zhi === '童限'`, `stem === null`, `branch === null`.
 */
export interface MonthlyFortuneTimingPillarFact {
  gan_zhi: string;
  stem: string | null;
  branch: string | null;
  stem_element: string | null;
  branch_element: string | null;
  ten_god_top: string | null;
  ten_god_bottom: string | null;
  hidden_stems: DailyFortuneHiddenStem[];
  void_info: string;
  na_yin: string;
  year?: number;
  month?: number;
  start_date: string | null;
  end_date: string | null;
  start_year?: number;
  end_year?: number;
  age_start?: number;
  age_end?: number;
  solar_term?: string | null;
  label?: string | null;
}

export interface MonthlyFortuneAdjacentMonthFact {
  liuyue_key: string;
  year: number;
  year_gan_zhi: string;
  month: number;
  gan_zhi: string;
  stem: string;
  branch: string;
  ten_god_top: string;
  ten_god_bottom: string;
  solar_term: string | null;
  start_date: string;
  end_date: string;
}

export interface MonthlyPhaseWindowFact {
  key: MonthlyFortunePhaseKey;
  label_zh: string;
  label_en: string;
  start_date: string;
  end_date: string;
  date_range: string;
}

export interface MonthlySanitizedZipingFacts {
  method_version: 'ziping_structure_v2_monthly_sanitized';
  hour_precision: 'known' | 'unknown';
  observed_pillars: Array<'year' | 'month' | 'day' | 'time'>;
  month_command: {
    month_branch: string;
    is_mixed_qi_month: boolean;
    main_qi_stem: string;
    main_qi_ten_god: string;
    hidden_stems: DailyFortuneHiddenStem[];
    penetrations: Array<{
      stem: string;
      ten_god: string;
      element: string;
      positions: Array<'year' | 'month' | 'day' | 'time'>;
    }>;
    climate_facts: {
      cold_sources: string[];
      heat_sources: string[];
      dryness_sources: string[];
      dampness_sources: string[];
    };
    tiaohou_needs: Array<{
      need: string;
      suggested_elements_by_rule: string[];
      basis: string[];
    }>;
    pattern_entry_hint: string;
  };
  day_master_facts: {
    day_master: string;
    element: string;
    season_state: {
      month_branch: string;
      state: string;
      basis: string;
    };
    roots_summary: string[];
    supporting_ten_gods: string[];
    pressure_ten_gods: string[];
  };
  pattern_candidates: Array<{
    id: string;
    name: string;
    family: string;
    confidence: string;
    ten_god: string;
    evidence: string[];
    supporting_materials: string[];
    conflict_materials: string[];
  }>;
  yongshen_basis_facts: {
    tiaohou_suggested_elements: string[];
    pattern_suggested_ten_gods: string[];
    pattern_conflict_ten_gods: string[];
    mediating_elements: string[];
    remedy_ten_gods: string[];
    remedy_elements: string[];
  };
  storage_events: Array<{
    branch: string;
    position: 'year' | 'month' | 'day' | 'time';
    storage_element: string;
    event: 'storage_present' | 'storage_clashed';
    evidence: string[];
  }>;
}

/**
 * Pure deterministic 6-layer BaZi monthly projection.
 * Strictly contains ZERO user reality context, ZERO behavioral click rates,
 * and ZERO 十二长生 (`lifecycle` / `self_sitting`) fields.
 */
export interface MonthlyFortuneFactsWithoutUserContext {
  fact_version: typeof MONTHLY_FORTUNE_FACT_VERSION;
  timezone: 'Asia/Shanghai';
  reference_date: string;
  locale: SupportedLocale;
  liuyue_key: string;
  bazi_year: number;
  year_gan_zhi: string;
  month_gan_zhi: string;
  hour_precision: 'known' | 'unknown';
  solar_term_start: MonthlySolarTermAnchor;
  solar_term_mid: MonthlySolarTermAnchor;
  solar_term_end: MonthlySolarTermEndAnchor;
  solar_range_label_zh: string;
  solar_range_label_en: string;
  phase_windows: [MonthlyPhaseWindowFact, MonthlyPhaseWindowFact, MonthlyPhaseWindowFact];
  natal: {
    day_master: string;
    day_master_element: string;
    observed_pillars: MonthlyNatalPillarPosition[];
    pillars: MonthlyFortuneNatalPillarFact[];
  };
  timing: {
    is_childhood_limit: boolean;
    dayun: MonthlyFortuneTimingPillarFact;
    liunian: MonthlyFortuneTimingPillarFact;
    prev_liuyue: MonthlyFortuneAdjacentMonthFact | null;
    liuyue: MonthlyFortuneTimingPillarFact;
    next_liuyue: MonthlyFortuneAdjacentMonthFact | null;
  };
  ziping_structure_facts: MonthlySanitizedZipingFacts;
  mingli_interactions: {
    rule_version: string;
    natal: DailyFortuneMingliInteraction[];
    timing: DailyFortuneMingliInteraction[];
  };
  mangpai_structure_facts: MangpaiStructureFacts;
  key_date_candidates: [
    MonthlyKeyDateCandidate,
    MonthlyKeyDateCandidate,
    MonthlyKeyDateCandidate,
    MonthlyKeyDateCandidate,
    MonthlyKeyDateCandidate,
    MonthlyKeyDateCandidate,
  ];
}
