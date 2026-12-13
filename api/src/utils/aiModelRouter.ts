export type AiModuleKind =
  | 'daily_fortune'
  | 'daily_qa'
  | 'recommendation_batch'
  | 'medium_batch'
  | 'insight_detail'
  | 'insight_follow_up'
  | 'monthly_fortune'
  | 'synastry_report'
  | 'synastry_monthly'
  | 'synastry_follow_up'
  | 'bilingual_rendition'
  | 'deep_report';

export type AiFundingSource = 'quota' | 'credits' | 'cron_prewarm';
export type AiTriggerReason = 'initial' | 'watermark' | 'credits' | 'cron_prewarm';
export type AiServiceTier = 'default' | 'flex';
export type AiReasoningEffort = 'low' | 'medium' | 'high';

export interface AiExecutionPlan {
  model: string;
  serviceTier: AiServiceTier;
  enableFlexFallback: boolean;
  flexFallbackTimeoutMs?: number;
  defaultFallbackTimeoutMs?: number;
  reasoningEffort: AiReasoningEffort;
  maxOutputTokens?: number;
}

export interface ResolveAiExecutionPlanInput {
  isMember: boolean;
  module: AiModuleKind;
  fundingSource?: AiFundingSource;
  isSynastryFreeTrial?: boolean;
  triggerReason?: AiTriggerReason;
  locale?: 'zh-Hans' | 'en';
}

const DEFAULT_FREE_MODEL = 'google/gemini-3.5-flash-lite';
const DEFAULT_MEMBER_MODEL = 'google/gemini-4-hydrogen';
const DEFAULT_DEEP_REPORT_MODEL = 'google/gemini-4-carbon';

export function getFreeDefaultModel(): string {
  return process.env.AI_MODEL_FREE_DEFAULT?.trim() || DEFAULT_FREE_MODEL;
}

export function getMemberDefaultModel(): string {
  return process.env.AI_MODEL_MEMBER_DEFAULT?.trim() || DEFAULT_MEMBER_MODEL;
}

export function getDeepReportModel(): string {
  return process.env.AI_MODEL_DEEP_REPORT?.trim() || DEFAULT_DEEP_REPORT_MODEL;
}

export function isFlexTierEnabled(): boolean {
  const raw = process.env.AI_FLEX_TIER_ENABLED?.trim().toLowerCase();
  if (!raw) return true;
  return raw !== 'false' && raw !== '0' && raw !== 'off';
}

export function resolveAiModelForPlan(input: ResolveAiExecutionPlanInput): string {
  if (input.module === 'deep_report') {
    return getDeepReportModel();
  }
  if (input.isMember || input.fundingSource === 'credits' || input.isSynastryFreeTrial) {
    return getMemberDefaultModel();
  }
  return getFreeDefaultModel();
}

export function resolveAiExecutionPlan(input: ResolveAiExecutionPlanInput): AiExecutionPlan {
  const model = resolveAiModelForPlan(input);
  const flexEnabled = isFlexTierEnabled();
  const isEnglish = input.locale === 'en';

  switch (input.module) {
    case 'monthly_fortune':
      return {
        model,
        serviceTier: flexEnabled ? 'flex' : 'default',
        enableFlexFallback: flexEnabled,
        flexFallbackTimeoutMs: 120_000,
        defaultFallbackTimeoutMs: 110_000,
        reasoningEffort: 'high',
        maxOutputTokens: isEnglish ? 24_576 : 20_480,
      };

    case 'recommendation_batch': {
      const isBackground = input.triggerReason === 'watermark' || input.triggerReason === 'cron_prewarm';
      return {
        model,
        serviceTier: flexEnabled ? 'flex' : 'default',
        enableFlexFallback: flexEnabled,
        flexFallbackTimeoutMs: isBackground ? 60_000 : 25_000,
        defaultFallbackTimeoutMs: 90_000,
        reasoningEffort: 'low',
        maxOutputTokens: 20_480,
      };
    }

    case 'medium_batch': {
      const isBackground = input.triggerReason === 'watermark' || input.triggerReason === 'cron_prewarm';
      return {
        model,
        serviceTier: flexEnabled ? 'flex' : 'default',
        enableFlexFallback: flexEnabled,
        flexFallbackTimeoutMs: isBackground ? 60_000 : 25_000,
        defaultFallbackTimeoutMs: 90_000,
        reasoningEffort: 'low',
        maxOutputTokens: isEnglish ? 20_480 : 16_384,
      };
    }

    case 'daily_fortune': {
      const isPrewarm = input.fundingSource === 'cron_prewarm' || input.triggerReason === 'cron_prewarm';
      return {
        model,
        serviceTier: flexEnabled ? 'flex' : 'default',
        enableFlexFallback: flexEnabled,
        flexFallbackTimeoutMs: isPrewarm ? 60_000 : 18_000,
        defaultFallbackTimeoutMs: 90_000,
        reasoningEffort: 'low',
        maxOutputTokens: isEnglish ? 12_288 : 8_192,
      };
    }

    case 'synastry_report':
    case 'synastry_monthly':
      return {
        model,
        serviceTier: flexEnabled ? 'flex' : 'default',
        enableFlexFallback: flexEnabled,
        flexFallbackTimeoutMs: 35_000,
        defaultFallbackTimeoutMs: 90_000,
        reasoningEffort: 'low',
      };

    case 'deep_report':
      return {
        model,
        serviceTier: flexEnabled ? 'flex' : 'default',
        enableFlexFallback: flexEnabled,
        flexFallbackTimeoutMs: 120_000,
        defaultFallbackTimeoutMs: 120_000,
        reasoningEffort: 'high',
        maxOutputTokens: 24_576,
      };

    case 'daily_qa':
    case 'insight_detail':
    case 'insight_follow_up':
    case 'synastry_follow_up':
    case 'bilingual_rendition':
    default:
      return {
        model,
        serviceTier: 'default',
        enableFlexFallback: false,
        reasoningEffort: 'low',
      };
  }
}
