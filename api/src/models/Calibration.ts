import type { SupportedLocale } from '../utils/locale';

export const CALIBRATION_ATLAS_ENGINE_VERSION = 'calibration_atlas_v1' as const;

export const CALIBRATION_SOURCE_KINDS = [
  'retrodiction_peak',
  'daily_fortune',
  'large_card',
  'monthly_key_date',
  'synastry_window',
  'widget_echo',
] as const;
export type CalibrationSourceKind = typeof CALIBRATION_SOURCE_KINDS[number];

export const CALIBRATION_OUTCOME_STATES = [
  'verified',   // ● 如期应验
  'mitigated',  // ◐ 顺势化解（反脆弱高阶应验：提前觉察并顺势避险）
  'diverged',   // ○ 走向不同（未发生或落向其他宫位，累积满防抖门限后再调权）
] as const;
export type CalibrationOutcomeState = typeof CALIBRATION_OUTCOME_STATES[number];

export const CALIBRATION_DIMENSION_KEYS = [
  'palace_clash',      // 逢冲落点（盲派宾主宫位与四库引动分流）
  'pressure_flow',     // 官杀抗压（子平流通通关与寒暖调候破局）
  'solar_term_phase',  // 交节时差（节气进气与退气体感相位 Δt）
  'wealth_capture',    // 财星得失（食伤生财/宾位合财 vs 主位暗耗防守）
] as const;
export type CalibrationDimensionKey = typeof CALIBRATION_DIMENSION_KEYS[number];

export const CALIBRATION_PALACE_ROUTES = [
  'hour_duty_vault',  // 应时柱/职责库象（项目权责、独立产出、四库开合；仅已知时辰可用）
  'career_door',      // 应事业门户宫（月令职场架构、团队更替、角色换挡）
  'migration_outer',  // 应迁移远方象（年柱跨城换场、外部平台、行业环境）
  'day_base',         // 应坐基夫妻宫（日支亲密关系、居所环境、贴身节奏）
  'natal_buffer',     // 原局合化通关缓冲（贪合忘冲或印比通关，内部平稳过渡）
] as const;
export type CalibrationPalaceRoute = typeof CALIBRATION_PALACE_ROUTES[number];

export const CALIBRATION_COPING_ROUTES = [
  'seal_mediation',       // 印星通关立界（书面边界、规则缓冲、以印化杀）
  'output_counter',       // 食伤制杀破局（专业交付、拆解难点、主动谈判）
  'peer_alliance',        // 比劫协同分压（团队分责、借力同侪、结伴推进）
  'climate_conservation', // 调候守神蓄力（稳住作息与现金流、收缩战线避耗）
] as const;
export type CalibrationCopingRoute = typeof CALIBRATION_COPING_ROUTES[number];

export const CALIBRATION_WEALTH_ROUTES = [
  'skill_monetization', // 食伤生财（靠专业产出与交付周期兑现）
  'guest_capture',      // 宾位合财（靠外部合作窗口与资源引入获益）
  'host_leakage_guard', // 主位防耗（主位逢冲易出人情垫付或预算超支，宜先锁红线）
] as const;
export type CalibrationWealthRoute = typeof CALIBRATION_WEALTH_ROUTES[number];

export type CalibrationPhaseOffsetDays = -3 | 0 | 3;

export interface CalibrationEpisodeRow {
  id: string;
  user_id: string;
  profile_id: string;
  source_kind: CalibrationSourceKind;
  source_ref_id: string;
  history_record_id: string | null;
  period_key: string;
  period_label: string;
  bazi_tags: string[];
  dimension_keys: CalibrationDimensionKey[];
  palace_route: CalibrationPalaceRoute | null;
  coping_route: CalibrationCopingRoute | null;
  wealth_route: CalibrationWealthRoute | null;
  phase_signal_days: CalibrationPhaseOffsetDays | null;
  outcome_state: CalibrationOutcomeState;
  micro_tags: string[];
  original_claim_excerpt: string | null;
  user_note: string | null;
  life_context_snapshot: Record<string, unknown>;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
}

export interface CalibrationManualOverrides {
  palace_primary_override?: CalibrationPalaceRoute | null;
  flow_coping_archived?: boolean;
  flow_coping_archived_at?: string | null;
  phase_offset_override_days?: CalibrationPhaseOffsetDays | null;
  phase_offset_reset_at?: string | null;
}

export interface CalibrationAtlasSnapshotRow {
  id: string;
  user_id: string;
  profile_id: string;
  engine_version: string;
  manual_overrides: CalibrationManualOverrides;
  atlas_payload: CalibrationAtlasDTO;
  verified_count: number;
  retrodiction_completed_at: string | null;
  created_at: string;
  updated_at: string;
}

// ============================================================
// Screen 01 & 02: Retrodiction Wave-Peak & Branching Contracts
// ============================================================

export interface RetrodictionWaveNodeDTO {
  year: number;
  gan_zhi: string;
  short_mechanism_label: string; // V1 wave-peak node caption e.g. "冲戌时库", "巳亥相冲", "刑丑·已校"
  is_calibrated: boolean;
  selected_palace_route: CalibrationPalaceRoute | null;
}

export interface RetrodictionBranchOptionDTO {
  option_id: string;
  palace_route: CalibrationPalaceRoute;
  title: string;              // Plain, concrete life description (no jargon pileup)
  palace_micro_label: string; // Restrained micro-label e.g. "应事业宫", "应迁移象", "应坐基象", "原局缓冲"
  coping_hint: CalibrationCopingRoute | null;
  wealth_hint: CalibrationWealthRoute | null;
  receipt_text: string;       // Immediate feedback shown on selection: "已记入命盘图谱：..."
}

export interface RetrodictionPeakQuestionDTO {
  peak_index: number; // 0, 1, 2
  year: number;
  gan_zhi: string;
  dayun_gan_zhi: string | null;
  activated_palace: 'year' | 'month' | 'day' | 'hour';
  mechanism_summary: string;  // Internal/provenance mechanism (NOT shown as redundant capsule below wave card!)
  prompt_headline: string;    // Plain conversational 21.5pt headline WITHOUT GanZhi jargon
  prompt_subcopy: string;
  bazi_tags: string[];
  dimension_keys: CalibrationDimensionKey[];
  options: RetrodictionBranchOptionDTO[];
  existing_answer: {
    palace_route: CalibrationPalaceRoute;
    user_note: string | null;
    updated_at: string;
  } | null;
}

export interface RetrodictionSessionDTO {
  profile_id: string;
  hour_precision: 'known' | 'unknown';
  chassis_title: string;        // e.g. "丁亥日 · 庚戌时" or "丁亥日 · 时辰待考"
  wave_badge_label: string;     // e.g. "近十年 3 处岁运波峰"
  wave_nodes: RetrodictionWaveNodeDTO[];
  peaks: RetrodictionPeakQuestionDTO[];
  atlas: CalibrationAtlasDTO;
  reveal: CalibrationRevealDTO;
}

export interface CalibrationRevealTraitDTO {
  dimension_key: CalibrationDimensionKey;
  title: string;
  conclusion: string;
  provenance_label: string; // e.g. "依据：2024 甲辰年 · 职责重整实证"
  strength: number;         // 0.0 - 1.0 mineral bar indicator
  is_calibrated: boolean;
}

export interface CurrentMonthBridgeDTO {
  liuyue_key: string;
  month_gan_zhi: string;
  solar_range_label: string;
  eyebrow: string;          // e.g. "本月重逢同类窗口 · 庚子月"
  headline: string;
  body: string;
  sync_targets_line: string; // Restrained single-line dot-separated status
  matched_bazi_tags: string[];
}

export interface CalibrationRevealDTO {
  eyebrow: string;
  headline: string;
  share_card_summary: string; // Desensitized film-slip summary (never exposes raw birth date/time or private notes)
  traits: CalibrationRevealTraitDTO[];
  current_month_bridge: CurrentMonthBridgeDTO;
}

// ============================================================
// Screen 03: Window Seal Sheet ("应期回响落印笺") Contracts
// ============================================================

export interface WindowSealMicroTagDTO {
  tag_id: string;
  label: string;
  implies_coping?: CalibrationCopingRoute;
  implies_phase_days?: CalibrationPhaseOffsetDays;
  implies_wealth?: CalibrationWealthRoute;
}

export interface WindowSealPresetDTO {
  source_kind: CalibrationSourceKind;
  source_ref_id: string;
  period_label: string;
  original_claim_excerpt: string;
  bazi_tags: string[];
  micro_tag_options: WindowSealMicroTagDTO[]; // Strictly 2×2 (4 zero-typing chips)
  existing_seal: {
    episode_id: string;
    outcome_state: CalibrationOutcomeState;
    micro_tags: string[];
    user_note: string | null;
    updated_at: string;
  } | null;
}

// ============================================================
// Screen 04 & 05: Footprints Hub & Chart Atlas ("命盘图谱")
// ============================================================

export interface AtlasDimensionOverviewItemDTO {
  key: CalibrationDimensionKey;
  short_title: string;     // "逢冲落点" | "官杀抗压" | "交节时差" | "财星得失"
  status_label: string;    // "已校准" | "前置3天" | "待印证"
  dot_summary: string;     // For Screen 04 top card strip e.g. "时库应职责"
  is_lit: boolean;
}

export interface AtlasPalaceChannelBarDTO {
  palace_route: CalibrationPalaceRoute;
  label: string;
  role_tag: 'primary' | 'secondary' | 'unobserved';
  role_label: string;      // "主落点" | "次要动象" | "未见显影"
  weight: number;          // 0.0 - 1.0 (never displayed as fake "准确率 X%")
  evidence_note: string;
}

export interface AtlasFlowCopingCardDTO {
  is_calibrated: boolean;
  is_archived: boolean;
  coping_route: CalibrationCopingRoute | null;
  climate_tag: string;     // e.g. "冬月寒凝 · 杀印相生"
  headline: string;
  mechanism_body: string;
  provenance_note: string;
}

export interface AtlasSolarPhaseCardDTO {
  offset_days: CalibrationPhaseOffsetDays;
  is_calibrated: boolean;
  is_default: boolean;
  selected_stop_label: string; // "前置约 3 天显象" | "交节正日同步" | "节后约 3 天落定"
  explanation: string;
  stops: Array<{
    offset_days: CalibrationPhaseOffsetDays;
    short_label: string;
    subtitle: string;
  }>;
}

export interface AtlasFutureWindowTeaserDTO {
  target_year: number;
  gan_zhi: string;
  eyebrow: string;         // "下一处同类换挡窗口预告"
  title: string;           // e.g. "2027 丁未年 · 丑戌未引动职责库"
  summary: string;
  matched_mechanism: string;
}

export interface CalibrationAtlasDTO {
  engine_version: typeof CALIBRATION_ATLAS_ENGINE_VERSION;
  profile_id: string;
  locale: SupportedLocale;
  hour_precision: 'known' | 'unknown';
  has_retrodiction: boolean;
  verified_episode_count: number;
  pending_window_count: number;
  /** Top card narrative on Screen 04 ("知之记住的你") */
  remembered_portrait: {
    title: string;
    narrative: string;
    updated_label: string;
  };
  /** 4-dimension overview strip (replaces redundant Four Pillars on Screen 05 & powers 4 dots on Screen 04) */
  dimensions: AtlasDimensionOverviewItemDTO[];
  /** Card 1 on Screen 05: 3-channel clash/activation distribution + Recalibrate control */
  palace_distribution: {
    title: string;
    subtitle: string;
    is_user_confirmed: boolean;
    primary_route: CalibrationPalaceRoute;
    channels: AtlasPalaceChannelBarDTO[];
    provenance_line: string;
    recalibrate_options: Array<{
      palace_route: CalibrationPalaceRoute;
      label: string;
    }>;
  };
  /** Card 2 on Screen 05: Ziping × Mangpai flow & climate coping + Archive control */
  flow_coping: AtlasFlowCopingCardDTO;
  /** Card 3 on Screen 05: Solar-term phase offset ruler + Reset control */
  solar_phase: AtlasSolarPhaseCardDTO;
  /** Bottom anchor on Screen 05: Next isomorphic annual window teaser */
  future_window_teaser: AtlasFutureWindowTeaserDTO;
  updated_at: string;
}

// ============================================================
// Screen 06: Memory-Grounded Reading & History Seal Projection
// ============================================================

export interface CalibrationMemoryEchoDTO {
  episode_id: string;
  period_label: string;
  mechanism_label: string;
  summary_text: string;
  user_note_excerpt: string | null;
  outcome_state: CalibrationOutcomeState;
}

export interface InsightGroundingHeaderDTO {
  timing_label: string;        // Left colophon: e.g. "庚子月 · 辰戌冲引动"
  target_year: number;
  context_summary: string;     // Right colophon: e.g. "产品负责人 · 已融入 6 段印证"
  verified_episode_count: number;
}

export interface InsightVerificationWindowDTO {
  source_kind: CalibrationSourceKind;
  source_ref_id: string;
  window_label: string;        // Phase-adjusted window label
  is_matured: boolean;
  outcome_state: CalibrationOutcomeState | null;
  user_note: string | null;
  micro_tags: string[];
  bazi_tags: string[];
}

export interface HistoryVerificationProjectionDTO {
  source_kind: CalibrationSourceKind;
  source_ref_id: string;
  window_status: 'active' | 'matured_pending' | 'verified';
  window_label: string | null;
  bazi_tags: string[];
  outcome_state: CalibrationOutcomeState | null;
  micro_tags: string[];
  user_note: string | null;
  learned_receipt: string | null;
  monthly_key_dates_summary?: {
    total_count: number;
    matured_count: number;
    verified_count: number;
  } | null;
}

// ============================================================
// API Request Payloads
// ============================================================

export interface SubmitRetrodictionAnswerInput {
  year: number;
  palace_route: CalibrationPalaceRoute;
  user_note?: string | null;
}

export interface SubmitRetrodictionBatchRequest {
  profile_id?: string;
  locale?: SupportedLocale;
  answers: SubmitRetrodictionAnswerInput[];
}

export interface UpsertCalibrationSealRequest {
  profile_id?: string;
  locale?: SupportedLocale;
  source_kind: CalibrationSourceKind;
  source_ref_id: string;
  history_record_id?: string | null;
  period_key?: string;
  period_label?: string;
  bazi_tags?: string[];
  outcome_state: CalibrationOutcomeState;
  micro_tags?: string[];
  original_claim_excerpt?: string | null;
  user_note?: string | null;
}

export interface UpdateAtlasControlRequest {
  profile_id?: string;
  locale?: SupportedLocale;
  action:
    | 'confirm_palace_accuracy'
    | 'override_palace_primary'
    | 'archive_flow_coping'
    | 'restore_flow_coping'
    | 'set_phase_offset'
    | 'reset_phase_offset';
  palace_route?: CalibrationPalaceRoute;
  phase_offset_days?: CalibrationPhaseOffsetDays;
}
