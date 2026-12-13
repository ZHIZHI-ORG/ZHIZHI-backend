import type { DailyFortuneUserContext } from './DailyFortuneContext';

export const DAILY_FORTUNE_CONTRACT_VERSION = 'daily_fortune_ai_first_v4' as const;
export const DAILY_FORTUNE_PROMPT_VERSION = 'daily_fortune_prompt_v20' as const;
export const DAILY_FORTUNE_PROMPT_EN_VERSION = 'daily_fortune_prompt_en_v1' as const;
export const DAILY_FORTUNE_RENDITION_PROMPT_VERSION = 'daily_fortune_rendition_v1' as const;

export const DAILY_METRICS_VERSION = 'daily_metrics_v2' as const;

export const DAILY_METRICS_FLOW_BANDS = [
  'high',
  'steady',
  'recharge',
] as const;

export const DAILY_METRICS_DIMENSION_KEYS = [
  'work',
  'wealth',
  'love',
  'social',
  'mind',
] as const;

export type DailyMetricsFlowBand = typeof DAILY_METRICS_FLOW_BANDS[number];
export type DailyMetricsDimensionKey = typeof DAILY_METRICS_DIMENSION_KEYS[number];

export interface DailyMetricsDimension {
  key: DailyMetricsDimensionKey;
  label: string;
  score: number;
}

export interface DailyMetricsResult {
  version: typeof DAILY_METRICS_VERSION;
  effective_date: string;
  flow_index: number;
  flow_band: DailyMetricsFlowBand;
  flow_label: string;
  delta_vs_yesterday: number;
  yesterday_flow_index: number;
  hour_precision: 'known' | 'unknown';
  dimensions: [
    DailyMetricsDimension,
    DailyMetricsDimension,
    DailyMetricsDimension,
    DailyMetricsDimension,
    DailyMetricsDimension,
  ];
}

export const DAILY_FORTUNE_SCENES = [
  'career',
  'love',
  'health',
  'wealth',
] as const;

export const DAILY_FORTUNE_ITEM_KINDS = [
  'possible_event',
  'attention',
] as const;

export type DailyFortuneScene = typeof DAILY_FORTUNE_SCENES[number];
export type DailyFortuneItemKind = typeof DAILY_FORTUNE_ITEM_KINDS[number];
export type DailyFortunePillarPosition = 'year' | 'month' | 'day' | 'hour';

export type DailyFortuneJsonPrimitive = string | number | boolean | null;
export type DailyFortuneJsonValue =
  | DailyFortuneJsonPrimitive
  | DailyFortuneJsonValue[]
  | { [key: string]: DailyFortuneJsonValue };

export interface DailyFortuneHiddenStem {
  stem: string;
  ten_god: string;
  element: string;
}

export interface DailyFortunePillar {
  position: DailyFortunePillarPosition;
  gan_zhi: string;
  stem?: string;
  branch?: string;
  ten_god?: string;
  stem_element?: string;
  branch_element?: string;
  hidden_stems: DailyFortuneHiddenStem[];
  lifecycle?: string;
  self_sitting?: string;
  void_info?: string;
  na_yin?: string;
  shen_sha?: DailyFortuneJsonValue;
}

export interface DailyFortuneProfileFacts {
  gender?: string;
  birth_date: string;
  birth_place?: string;
  birth_timezone: string;
}

export interface DailyFortuneNatalFacts {
  pillars: DailyFortunePillar[];
  day_master: string;
  day_master_element?: string;
}

export interface DailyFortuneTimingPillar {
  gan_zhi: string;
  stem: string | null;
  branch: string | null;
  ten_god?: string;
  ten_god_top?: string;
  ten_god_bottom?: string;
  stem_element?: string;
  branch_element?: string;
  hidden_stems: DailyFortuneHiddenStem[];
  lifecycle?: string;
  self_sitting?: string;
  na_yin?: string;
  date?: string;
  year?: number;
  month?: number;
  start_date?: string | null;
  end_date?: string | null;
  start_year?: number;
  end_year?: number;
  age_start?: number;
  age_end?: number;
  label?: string | null;
  solar_term?: string | null;
}

export interface DailyFortuneTimingFacts {
  dayun: DailyFortuneTimingPillar;
  liunian: DailyFortuneTimingPillar;
  liuyue: DailyFortuneTimingPillar;
  liuri: DailyFortuneTimingPillar;
}

export interface DailyFortuneInteractionParticipant {
  type: string;
  pillar: string | null;
  label: string;
  stem: string;
  branch: string;
  gan_zhi: string;
  ten_gods: string[];
}

export interface DailyFortuneMingliInteraction {
  id: string;
  scope: string;
  relation: string;
  relation_name: string;
  fact_label: string;
  short_label: string;
  display_group: string;
  aliases: string[];
  participants: DailyFortuneInteractionParticipant[];
  source: DailyFortuneInteractionParticipant | null;
  targets: DailyFortuneInteractionParticipant[];
  transform_element: string | null;
  center_branch: string | null;
  activated_palaces: string[];
  target_part: 'stem' | 'branch';
  intensity: number;
  time_horizon: string;
  adjacent: boolean;
  full_match: boolean;
  missing_branch: string | null;
  seen_stem: string | null;
  compared_against: string;
  rule_version: string;
}

export interface DailyFortuneMingliInteractions {
  rule_version: string;
  natal: DailyFortuneMingliInteraction[];
  timing: DailyFortuneMingliInteraction[];
}

export interface DailyFortuneStorageEvent {
  branch: string;
  position: 'year' | 'month' | 'day' | 'time';
  storage_element: string;
  event: 'storage_present' | 'storage_clashed';
  evidence: string[];
}

export interface DailyFortuneStructureBrief {
  month_structure: string;
  day_master_capacity: string;
  pattern_candidates: Array<{ name: string; confidence: string }>;
  yongshen_arbitration_facts: string;
  storage_events: DailyFortuneStorageEvent[];
  hour_precision: 'known' | 'unknown';
}

export interface DailyFortuneFactPackage {
  contract_version: typeof DAILY_FORTUNE_CONTRACT_VERSION;
  effective_date: string;
  timezone: string;
  day_boundary: 'zi_chu_23_local';
  profile: DailyFortuneProfileFacts;
  natal: DailyFortuneNatalFacts;
  structure_brief: DailyFortuneStructureBrief;
  timing: DailyFortuneTimingFacts;
  mingli_interactions: DailyFortuneMingliInteractions;
  user_context: DailyFortuneUserContext;
}

export interface DailyFortuneFollowUp {
  question: string;
  answer: string;
}

export interface DailyFortuneOverall {
  headline: string;
  body: string;
  follow_up_questions: [DailyFortuneFollowUp, DailyFortuneFollowUp];
}

export interface DailyFortuneItem {
  kind: DailyFortuneItemKind;
  title: string;
  body: string;
  follow_up_questions: [DailyFortuneFollowUp, DailyFortuneFollowUp];
}

export interface DailyFortuneSelectedScene {
  scene: DailyFortuneScene;
  headline: string;
  items: [DailyFortuneItem, DailyFortuneItem];
}

export interface DailyFortuneAiContent {
  overall: DailyFortuneOverall;
  selected_scenes: [DailyFortuneSelectedScene, DailyFortuneSelectedScene];
}

/** Public delivery shape; the stored AI artifact remains the strict five-reading contract. */
export interface DailyFortuneLockedFollowUp {
  question: string;
}

export interface DailyFortuneDeliveryContent {
  overall: Omit<DailyFortuneOverall, 'follow_up_questions'> & {
    follow_up_questions: DailyFortuneFollowUp[];
    locked_follow_up_questions: DailyFortuneLockedFollowUp[];
  };
  selected_scenes: Array<Omit<DailyFortuneSelectedScene, 'items'> & {
    items: Array<Omit<DailyFortuneItem, 'follow_up_questions'> & {
      is_locked?: boolean;
      follow_up_questions: DailyFortuneFollowUp[];
      locked_follow_up_questions: DailyFortuneLockedFollowUp[];
    }>;
  }>;
  unlocked_items?: string[];
}
