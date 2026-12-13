import { supabase } from '../database/supabase';
import type {
  MonthlyFortuneArtifactStatus,
  MonthlyFortuneFactsWithoutUserContext,
  MonthlyFortuneReportContent,
} from '../models/MonthlyFortune';
import { normalizeStoredLocale, SupportedLocale } from '../utils/locale';

export type MonthlyFortuneClaimOutcome =
  | 'owner'
  | 'owner_takeover'
  | 'ready'
  | 'ready_capped'
  | 'ready_expired_member'
  | 'join'
  | 'wait'
  | 'busy'
  | 'membership_required'
  | 'credits_required_past_month';

export interface MonthlyFortuneArtifactRow {
  id: string;
  user_id: string;
  profile_id: string;
  liuyue_key: string;
  input_hash: string;
  source_locale: SupportedLocale;
  status: MonthlyFortuneArtifactStatus;
  lease_token: string | null;
  lease_epoch: number;
  attempt_count: number;
  lease_expires_at: string | null;
  next_retry_at: string | null;
  last_error: string | null;
  facts_snapshot: Record<string, unknown> | MonthlyFortuneFactsWithoutUserContext | null;
  report_content: MonthlyFortuneReportContent | null;
  prompt_version: string | null;
  model_used: string | null;
  history_record_id: string | null;
  created_at: string;
  updated_at: string;
  ready_at: string | null;
}

export interface ClaimMonthlyFortuneArtifactInput {
  userId: string;
  profileId: string;
  liuyueKey: string;
  inputHash: string;
  sourceLocale?: SupportedLocale;
  factsSnapshot?: Record<string, unknown> | null;
  allowSandbox?: boolean;
  leaseTtlSeconds?: number;
  maxRecalculations?: number;
  maxActiveGenerations?: number;
  currentLiuyueKey?: string | null;
  fundingSource?: 'quota' | 'credits';
  creditReservationId?: string | null;
}

export interface MonthlyFortuneClaimResult {
  outcome: MonthlyFortuneClaimOutcome;
  artifactId: string | null;
  status: MonthlyFortuneArtifactStatus | null;
  leaseToken: string | null;
  leaseEpoch: number;
  leaseExpiresAt: string | null;
  nextRetryAt: string | null;
  recalculationCount: number;
}

export interface FinalizeMonthlyFortuneArtifactInput {
  artifactId: string;
  userId: string;
  leaseToken: string;
  leaseEpoch: number;
  factsSnapshot: Record<string, unknown>;
  reportContent: MonthlyFortuneReportContent;
  promptVersion: string;
  modelUsed: string;
}

export interface MarkMonthlyFortuneRetryWaitInput {
  artifactId: string;
  userId: string;
  leaseToken: string;
  leaseEpoch: number;
  retryAfterSeconds: number;
  lastError?: string | null;
}

interface ClaimRpcRow {
  claim_outcome: MonthlyFortuneClaimOutcome;
  artifact_id: string | null;
  artifact_status: MonthlyFortuneArtifactStatus | null;
  claim_lease_token: string | null;
  claim_lease_epoch: number | string;
  claim_lease_expires_at: string | null;
  claim_next_retry_at: string | null;
  recalculation_count: number | string;
}

const ARTIFACT_COLUMNS = [
  'id',
  'user_id',
  'profile_id',
  'liuyue_key',
  'input_hash',
  'source_locale',
  'status',
  'lease_token',
  'lease_epoch',
  'attempt_count',
  'lease_expires_at',
  'next_retry_at',
  'last_error',
  'facts_snapshot',
  'report_content',
  'prompt_version',
  'model_used',
  'history_record_id',
  'created_at',
  'updated_at',
  'ready_at',
].join(',');

const CLAIM_OUTCOMES = new Set<MonthlyFortuneClaimOutcome>([
  'owner',
  'owner_takeover',
  'ready',
  'ready_capped',
  'ready_expired_member',
  'join',
  'wait',
  'busy',
  'membership_required',
  'credits_required_past_month',
]);

const ARTIFACT_STATUSES = new Set<MonthlyFortuneArtifactStatus>([
  'generating',
  'retry_wait',
  'ready',
]);

export class MonthlyFortuneRepositoryError extends Error {
  constructor(
    public readonly operation: string,
    message: string,
    public readonly databaseCode?: string,
  ) {
    super(message);
    this.name = 'MonthlyFortuneRepositoryError';
    Object.setPrototypeOf(this, MonthlyFortuneRepositoryError.prototype);
  }
}

export class MonthlyFortuneRepository {
  async claim(input: ClaimMonthlyFortuneArtifactInput): Promise<MonthlyFortuneClaimResult> {
    const leaseTtlSeconds = input.leaseTtlSeconds ?? 240;
    const maxRecalculations = input.maxRecalculations ?? 0;
    const maxActiveGenerations = input.maxActiveGenerations
      ?? configuredPositiveInt('MONTHLY_FORTUNE_MAX_ACTIVE_GENERATIONS', 30);

    const { data, error } = await supabase.rpc('claim_monthly_fortune_artifact', {
      p_user_id: input.userId,
      p_profile_id: input.profileId,
      p_liuyue_key: input.liuyueKey,
      p_input_hash: input.inputHash,
      p_source_locale: input.sourceLocale ?? 'zh-Hans',
      p_facts_snapshot: input.factsSnapshot ?? null,
      p_allow_sandbox: input.allowSandbox ?? false,
      p_lease_ttl_seconds: leaseTtlSeconds,
      p_max_recalculations: maxRecalculations,
      p_max_active_generations: maxActiveGenerations,
      p_current_liuyue_key: input.currentLiuyueKey ?? null,
      p_funding_source: input.fundingSource ?? 'quota',
      p_credit_reservation_id: input.creditReservationId ?? null,
    });

    if (error) {
      throw repositoryError('claim', error);
    }

    const row = firstRpcRow<ClaimRpcRow>(data);
    if (!row || !CLAIM_OUTCOMES.has(row.claim_outcome)) {
      throw new MonthlyFortuneRepositoryError('claim', '流月运书 claim RPC 返回了无效结果');
    }

    const leaseEpoch = Number(row.claim_lease_epoch);
    const recalculationCount = Number(row.recalculation_count ?? 0);
    if (!Number.isSafeInteger(leaseEpoch) || leaseEpoch < 0) {
      throw new MonthlyFortuneRepositoryError('claim', '流月运书 claim RPC 返回了无效 lease epoch');
    }

    if (
      (row.claim_outcome === 'owner' || row.claim_outcome === 'owner_takeover')
      && (!row.artifact_id || !row.claim_lease_token)
    ) {
      throw new MonthlyFortuneRepositoryError(
        'claim',
        '流月运书 owner claim 缺少 artifact_id 或 lease_token',
      );
    }

    return {
      outcome: row.claim_outcome,
      artifactId: row.artifact_id,
      status: row.artifact_status,
      leaseToken: row.claim_lease_token,
      leaseEpoch,
      leaseExpiresAt: row.claim_lease_expires_at,
      nextRetryAt: row.claim_next_retry_at,
      recalculationCount: Number.isFinite(recalculationCount) ? recalculationCount : 0,
    };
  }

  async findById(userId: string, artifactId: string): Promise<MonthlyFortuneArtifactRow | null> {
    const { data, error } = await supabase
      .from('monthly_fortune_artifacts')
      .select(ARTIFACT_COLUMNS)
      .eq('user_id', userId)
      .eq('id', artifactId)
      .maybeSingle();

    if (error) {
      throw repositoryError('findById', error);
    }

    return data ? toArtifactRow(data as unknown as Record<string, unknown>) : null;
  }

  async findByIdentity(
    userId: string,
    liuyueKey: string,
    inputHash: string,
  ): Promise<MonthlyFortuneArtifactRow | null> {
    const { data, error } = await supabase
      .from('monthly_fortune_artifacts')
      .select(ARTIFACT_COLUMNS)
      .eq('user_id', userId)
      .eq('liuyue_key', liuyueKey)
      .eq('input_hash', inputHash)
      .maybeSingle();

    if (error) {
      throw repositoryError('findByIdentity', error);
    }

    return data ? toArtifactRow(data as unknown as Record<string, unknown>) : null;
  }

  async listByMonth(
    userId: string,
    liuyueKey: string,
  ): Promise<MonthlyFortuneArtifactRow[]> {
    const { data, error } = await supabase
      .from('monthly_fortune_artifacts')
      .select(ARTIFACT_COLUMNS)
      .eq('user_id', userId)
      .eq('liuyue_key', liuyueKey)
      .order('ready_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false });

    if (error) {
      throw repositoryError('listByMonth', error);
    }

    return (data ?? []).map((item) => toArtifactRow(item as unknown as Record<string, unknown>));
  }

  async findLatestReadyForMonth(
    userId: string,
    liuyueKey: string,
  ): Promise<MonthlyFortuneArtifactRow | null> {
    const { data, error } = await supabase
      .from('monthly_fortune_artifacts')
      .select(ARTIFACT_COLUMNS)
      .eq('user_id', userId)
      .eq('liuyue_key', liuyueKey)
      .eq('status', 'ready')
      .order('ready_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw repositoryError('findLatestReadyForMonth', error);
    }

    return data ? toArtifactRow(data as unknown as Record<string, unknown>) : null;
  }

  async finalize(input: FinalizeMonthlyFortuneArtifactInput): Promise<boolean> {
    const { data, error } = await supabase.rpc('finalize_monthly_fortune_artifact', {
      p_artifact_id: input.artifactId,
      p_user_id: input.userId,
      p_lease_token: input.leaseToken,
      p_lease_epoch: input.leaseEpoch,
      p_facts_snapshot: input.factsSnapshot,
      p_report_content: input.reportContent,
      p_prompt_version: input.promptVersion,
      p_model_used: input.modelUsed,
    });

    if (error) {
      throw repositoryError('finalize', error);
    }

    return data === true;
  }

  async markRetryWait(input: MarkMonthlyFortuneRetryWaitInput): Promise<boolean> {
    const { data, error } = await supabase.rpc('mark_monthly_fortune_retry_wait', {
      p_artifact_id: input.artifactId,
      p_user_id: input.userId,
      p_lease_token: input.leaseToken,
      p_lease_epoch: input.leaseEpoch,
      p_retry_after_seconds: input.retryAfterSeconds,
      p_last_error: input.lastError ?? null,
    });

    if (error) {
      throw repositoryError('markRetryWait', error);
    }

    return data === true;
  }

  async linkHistoryRecord(
    artifactId: string,
    userId: string,
    historyRecordId: string,
  ): Promise<boolean> {
    const { data, error } = await supabase.rpc('link_monthly_fortune_history_record', {
      p_artifact_id: artifactId,
      p_user_id: userId,
      p_history_record_id: historyRecordId,
    });

    if (error) {
      throw repositoryError('linkHistoryRecord', error);
    }

    return data === true;
  }
}

export const monthlyFortuneRepository = new MonthlyFortuneRepository();

function firstRpcRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) return data.length > 0 ? (data[0] as T) : null;
  return data && typeof data === 'object' ? (data as T) : null;
}

function toArtifactRow(data: Record<string, unknown>): MonthlyFortuneArtifactRow {
  const leaseEpoch = Number(data.lease_epoch);
  const attemptCount = Number(data.attempt_count);
  const status = data.status as MonthlyFortuneArtifactStatus;
  if (
    !Number.isSafeInteger(leaseEpoch)
    || !Number.isSafeInteger(attemptCount)
    || !ARTIFACT_STATUSES.has(status)
  ) {
    throw new MonthlyFortuneRepositoryError('decode', '流月运书 artifact 字段无效');
  }
  return {
    ...(data as unknown as MonthlyFortuneArtifactRow),
    source_locale: normalizeStoredLocale(data.source_locale),
    status,
    lease_epoch: leaseEpoch,
    attempt_count: attemptCount,
  };
}

function configuredPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new MonthlyFortuneRepositoryError('configuration', `${name} 必须是正整数`);
  }
  return parsed;
}

function repositoryError(
  operation: string,
  error: { message?: string; code?: string },
): MonthlyFortuneRepositoryError {
  return new MonthlyFortuneRepositoryError(
    operation,
    `流月运书 artifact ${operation} 失败: ${error.message || 'unknown error'}`,
    error.code,
  );
}
