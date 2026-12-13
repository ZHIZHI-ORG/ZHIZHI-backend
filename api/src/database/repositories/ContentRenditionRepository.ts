import { supabase } from '../supabase';
import { normalizeStoredLocale, SupportedLocale } from '../../utils/locale';

export type ContentRenditionSourceKind =
  | 'daily_fortune'
  | 'medium_batch'
  | 'recommendation_batch'
  | 'insight_detail'
  | 'insight_follow_up'
  | 'monthly_fortune'
  | 'synastry_report'
  | 'synastry_monthly'
  | 'synastry_follow_up';

export type ContentRenditionStatus = 'generating' | 'retry_wait' | 'ready' | 'failed';

export type ContentRenditionClaimOutcome =
  | 'owner'
  | 'owner_takeover'
  | 'ready'
  | 'join'
  | 'wait'
  | 'failed'
  | 'busy'
  | 'daily_limit';

export interface ContentRenditionRow {
  id: string;
  user_id: string;
  source_kind: ContentRenditionSourceKind;
  source_id: string;
  source_locale: SupportedLocale;
  target_locale: SupportedLocale;
  status: ContentRenditionStatus;
  lease_token: string | null;
  lease_epoch: number;
  lease_expires_at: string | null;
  attempt_count: number;
  attempt_window_started_at: string;
  next_attempt_at: string | null;
  payload_json: Record<string, unknown> | null;
  prompt_version: string | null;
  output_schema_version: string | null;
  model_id: string | null;
  generation_metrics_json: Record<string, unknown> | null;
  last_error_code: string | null;
  ready_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ClaimContentRenditionInput {
  userId: string;
  sourceKind: ContentRenditionSourceKind;
  sourceId: string;
  sourceLocale: SupportedLocale;
  targetLocale: SupportedLocale;
  leaseTtlSeconds?: number;
  maxAttempts?: number;
  allowSandbox?: boolean;
}

export interface ContentRenditionClaimResult {
  outcome: ContentRenditionClaimOutcome;
  renditionId: string | null;
  status: ContentRenditionStatus | null;
  leaseToken: string | null;
  leaseEpoch: number;
  leaseExpiresAt: string | null;
  nextAttemptAt: string | null;
}

export interface FinalizeContentRenditionInput {
  renditionId: string;
  userId: string;
  leaseToken: string;
  leaseEpoch: number;
  payload: Record<string, unknown>;
  promptVersion: string;
  outputSchemaVersion: string;
  modelId: string;
  metrics?: Record<string, unknown>;
}

export interface MarkContentRenditionRetryWaitInput {
  renditionId: string;
  userId: string;
  leaseToken: string;
  leaseEpoch: number;
  retryAfterSeconds: number;
  errorCode?: string;
}

export interface MarkContentRenditionFailedInput {
  renditionId: string;
  userId: string;
  leaseToken: string;
  leaseEpoch: number;
  errorCode: string;
}

interface ClaimRpcRow {
  claim_outcome: ContentRenditionClaimOutcome;
  rendition_id: string | null;
  rendition_status: ContentRenditionStatus | null;
  claim_lease_token: string | null;
  claim_lease_epoch: number | string;
  claim_lease_expires_at: string | null;
  claim_next_attempt_at: string | null;
}

const RENDITION_COLUMNS = [
  'id',
  'user_id',
  'source_kind',
  'source_id',
  'source_locale',
  'target_locale',
  'status',
  'lease_token',
  'lease_epoch',
  'lease_expires_at',
  'attempt_count',
  'attempt_window_started_at',
  'next_attempt_at',
  'payload_json',
  'prompt_version',
  'output_schema_version',
  'model_id',
  'generation_metrics_json',
  'last_error_code',
  'ready_at',
  'created_at',
  'updated_at',
].join(',');

const CLAIM_OUTCOMES = new Set<ContentRenditionClaimOutcome>([
  'owner',
  'owner_takeover',
  'ready',
  'join',
  'wait',
  'failed',
  'busy',
  'daily_limit',
]);

export class ContentRenditionRepositoryError extends Error {
  constructor(
    public readonly operation: string,
    message: string,
    public readonly databaseCode?: string,
  ) {
    super(message);
    this.name = 'ContentRenditionRepositoryError';
  }
}

export class ContentRenditionRepository {
  async claim(input: ClaimContentRenditionInput): Promise<ContentRenditionClaimResult> {
    const { data, error } = await supabase.rpc('claim_content_rendition', {
      p_user_id: input.userId,
      p_source_kind: input.sourceKind,
      p_source_id: input.sourceId,
      p_source_locale: input.sourceLocale,
      p_target_locale: input.targetLocale,
      p_lease_ttl_seconds: input.leaseTtlSeconds ?? 150,
      p_max_attempts: input.maxAttempts ?? 9,
      p_allow_sandbox: input.allowSandbox ?? false,
    });

    if (error) {
      throw repositoryError('claim', error);
    }

    const row = firstRpcRow<ClaimRpcRow>(data);
    if (!row || !CLAIM_OUTCOMES.has(row.claim_outcome)) {
      throw new ContentRenditionRepositoryError('claim', '内容转写 claim RPC 返回无效结果');
    }

    const leaseEpoch = Number(row.claim_lease_epoch);
    if (!Number.isSafeInteger(leaseEpoch) || leaseEpoch < 0) {
      throw new ContentRenditionRepositoryError('claim', '内容转写 claim lease epoch 无效');
    }

    if (
      (row.claim_outcome === 'owner' || row.claim_outcome === 'owner_takeover')
      && (!row.rendition_id || !row.claim_lease_token)
    ) {
      throw new ContentRenditionRepositoryError('claim', '内容转写 owner claim 缺少 rendition 或 lease token');
    }

    return {
      outcome: row.claim_outcome,
      renditionId: row.rendition_id,
      status: row.rendition_status,
      leaseToken: row.claim_lease_token,
      leaseEpoch,
      leaseExpiresAt: row.claim_lease_expires_at,
      nextAttemptAt: row.claim_next_attempt_at,
    };
  }

  async findById(userId: string, renditionId: string): Promise<ContentRenditionRow | null> {
    const { data, error } = await supabase
      .from('content_renditions')
      .select(RENDITION_COLUMNS)
      .eq('user_id', userId)
      .eq('id', renditionId)
      .maybeSingle();

    if (error) {
      throw repositoryError('findById', error);
    }

    return data ? decodeRenditionRow(data as unknown as Record<string, unknown>) : null;
  }

  async findByTarget(
    userId: string,
    sourceKind: ContentRenditionSourceKind,
    sourceId: string,
    targetLocale: SupportedLocale,
  ): Promise<ContentRenditionRow | null> {
    const { data, error } = await supabase
      .from('content_renditions')
      .select(RENDITION_COLUMNS)
      .eq('user_id', userId)
      .eq('source_kind', sourceKind)
      .eq('source_id', sourceId)
      .eq('target_locale', targetLocale)
      .maybeSingle();

    if (error) {
      throw repositoryError('findByTarget', error);
    }

    return data ? decodeRenditionRow(data as unknown as Record<string, unknown>) : null;
  }

  async findReadyByTargets(
    userId: string,
    sourceKind: ContentRenditionSourceKind,
    sourceIds: string[],
    targetLocale: SupportedLocale,
  ): Promise<ContentRenditionRow[]> {
    if (sourceIds.length === 0) return [];
    const { data, error } = await supabase
      .from('content_renditions')
      .select(RENDITION_COLUMNS)
      .eq('user_id', userId)
      .eq('source_kind', sourceKind)
      .eq('target_locale', targetLocale)
      .eq('status', 'ready')
      .in('source_id', sourceIds);

    if (error) {
      throw repositoryError('findReadyByTargets', error);
    }

    return (data ?? []).map((item) => decodeRenditionRow(item as unknown as Record<string, unknown>));
  }

  async finalize(input: FinalizeContentRenditionInput): Promise<boolean> {
    const { data, error } = await supabase.rpc('finalize_content_rendition', {
      p_rendition_id: input.renditionId,
      p_user_id: input.userId,
      p_lease_token: input.leaseToken,
      p_lease_epoch: input.leaseEpoch,
      p_payload_json: input.payload,
      p_prompt_version: input.promptVersion,
      p_output_schema_version: input.outputSchemaVersion,
      p_model_id: input.modelId,
      p_generation_metrics_json: input.metrics ?? {},
    });

    if (error) {
      throw repositoryError('finalize', error);
    }

    return data === true;
  }

  async markRetryWait(input: MarkContentRenditionRetryWaitInput): Promise<boolean> {
    const { data, error } = await supabase.rpc('mark_content_rendition_retry_wait', {
      p_rendition_id: input.renditionId,
      p_user_id: input.userId,
      p_lease_token: input.leaseToken,
      p_lease_epoch: input.leaseEpoch,
      p_retry_after_seconds: input.retryAfterSeconds,
      p_error_code: input.errorCode ?? null,
    });

    if (error) {
      throw repositoryError('markRetryWait', error);
    }

    return data === true;
  }

  async markFailed(input: MarkContentRenditionFailedInput): Promise<boolean> {
    const { data, error } = await supabase.rpc('mark_content_rendition_failed', {
      p_rendition_id: input.renditionId,
      p_user_id: input.userId,
      p_lease_token: input.leaseToken,
      p_lease_epoch: input.leaseEpoch,
      p_error_code: input.errorCode,
    });

    if (error) {
      throw repositoryError('markFailed', error);
    }

    return data === true;
  }
}

export const contentRenditionRepository = new ContentRenditionRepository();

function firstRpcRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) return data.length > 0 ? data[0] as T : null;
  return data && typeof data === 'object' ? data as T : null;
}

function decodeRenditionRow(data: Record<string, unknown>): ContentRenditionRow {
  const leaseEpoch = Number(data.lease_epoch);
  const attemptCount = Number(data.attempt_count);
  if (!Number.isSafeInteger(leaseEpoch) || !Number.isSafeInteger(attemptCount)) {
    throw new ContentRenditionRepositoryError('decode', '内容转写计数字段无效');
  }
  return {
    ...(data as unknown as ContentRenditionRow),
    source_locale: normalizeStoredLocale(data.source_locale),
    target_locale: normalizeStoredLocale(data.target_locale),
    lease_epoch: leaseEpoch,
    attempt_count: attemptCount,
  };
}

function repositoryError(operation: string, error: { message?: string; code?: string }): ContentRenditionRepositoryError {
  return new ContentRenditionRepositoryError(
    operation,
    `内容转写 ${operation} 失败: ${error.message || 'unknown error'}`,
    error.code,
  );
}
