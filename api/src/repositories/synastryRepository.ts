import { supabase } from '../database/supabase';
import {
  isSynastryContext,
  SYNASTRY_ENGINE_VERSION,
  type SynastryActiveMonthTimingFacts,
  type SynastryArtifactStatus,
  type SynastryContext,
  type SynastryFactsAST,
  type SynastryFollowUpAnswerDTO,
  type SynastryFollowUpQuotaDTO,
  type SynastryFollowUpRow,
  type SynastryMonthlyContentDTO,
  type SynastryMonthlyWindowRow,
  type SynastryPartnerSlotResolution,
  type SynastryReportContentDTO,
  type SynastryReportRow,
  type SynastryReportSectionMode,
} from '../models/Synastry';
import { normalizeStoredLocale, type SupportedLocale } from '../utils/locale';

// ============================================================
// Repository Claim Outcome & Input/Output Types
// ============================================================

export type SynastryReportClaimOutcome =
  | 'owner'
  | 'owner_takeover'
  | 'ready'
  | 'ready_expired_member'
  | 'join'
  | 'wait'
  | 'busy'
  | 'membership_required'
  | 'trial_exhausted'
  | 'monthly_partner_limit';

export type SynastryMonthlyClaimOutcome = SynastryReportClaimOutcome;

export type SynastryFollowUpClaimOutcome =
  | 'owner'
  | 'owner_takeover'
  | 'ready'
  | 'join'
  | 'wait'
  | 'busy'
  | 'membership_required'
  | 'rate_limited';

export interface SynastryPartnerSlotRow {
  id: string;
  user_id: string;
  partner_profile_id: string;
  slot_index: number;
  is_free_slot: boolean;
  first_unlocked_as_member: boolean;
  unlock_kind?: 'free_trial_2' | 'member_quota' | 'credits' | null;
  unlocked_month?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ResolveSynastryPartnerSlotInput {
  userId: string;
  partnerProfileId: string;
  allowSandbox?: boolean;
}

export interface ClaimSynastryReportInput {
  userId: string;
  selfProfileId: string;
  partnerProfileId: string;
  context: SynastryContext;
  inputHash: string;
  engineVersion?: string;
  sourceLocale?: SupportedLocale;
  factsSnapshot?: SynastryFactsAST | Record<string, unknown> | null;
  allowSandbox?: boolean;
  leaseTtlSeconds?: number;
  maxActiveGenerations?: number;
  sectionMode?: SynastryReportSectionMode;
  fundingSource?: 'quota' | 'credits';
  creditReservationId?: string | null;
  trialSourceReportId?: string | null;
}

export interface SynastryReportClaimResult {
  outcome: SynastryReportClaimOutcome;
  artifactId: string | null;
  status: SynastryArtifactStatus | null;
  leaseToken: string | null;
  leaseEpoch: number;
  leaseExpiresAt: string | null;
  nextRetryAt: string | null;
  slotIndex: number;
  isFreeSlot: boolean;
}

export interface FinalizeSynastryReportInput {
  artifactId: string;
  userId: string;
  leaseToken: string;
  leaseEpoch: number;
  factsSnapshot?: SynastryFactsAST | Record<string, unknown> | null;
  reportContent: SynastryReportContentDTO;
  promptVersion: string;
  modelUsed: string;
}

export interface MarkSynastryReportRetryWaitInput {
  artifactId: string;
  userId: string;
  leaseToken: string;
  leaseEpoch: number;
  retryAfterSeconds: number;
  lastError?: string | null;
}

export interface ClaimSynastryMonthlyWindowInput {
  userId: string;
  selfProfileId: string;
  partnerProfileId: string;
  context: SynastryContext;
  liuyueKey: string;
  inputHash: string;
  engineVersion?: string;
  sourceLocale?: SupportedLocale;
  factsSnapshot?: SynastryActiveMonthTimingFacts | Record<string, unknown> | null;
  allowSandbox?: boolean;
  leaseTtlSeconds?: number;
  maxActiveGenerations?: number;
}

export type SynastryMonthlyClaimResult = SynastryReportClaimResult;

export interface FinalizeSynastryMonthlyWindowInput {
  artifactId: string;
  userId: string;
  leaseToken: string;
  leaseEpoch: number;
  factsSnapshot?: SynastryActiveMonthTimingFacts | Record<string, unknown> | null;
  monthlyContent: SynastryMonthlyContentDTO;
  promptVersion: string;
  modelUsed: string;
}

export interface MarkSynastryMonthlyWindowRetryWaitInput {
  artifactId: string;
  userId: string;
  leaseToken: string;
  leaseEpoch: number;
  retryAfterSeconds: number;
  lastError?: string | null;
}

export interface ClaimSynastryFollowUpInput {
  userId: string;
  selfProfileId: string;
  partnerProfileId: string;
  context: SynastryContext;
  clientRequestId: string;
  question: string;
  reportId?: string | null;
  parentFollowUpId?: string | null;
  suggestedIndex?: 0 | 1 | null;
  sourceLocale?: SupportedLocale;
  allowSandbox?: boolean;
  leaseTtlSeconds?: number;
  freeLimit?: number;
  memberDailyLimit?: number;
  maxActiveGenerations?: number;
  fundingSource?: 'quota' | 'credits';
  creditReservationId?: string | null;
}

export interface SynastryFollowUpClaimResult {
  outcome: SynastryFollowUpClaimOutcome;
  followUpId: string | null;
  status: SynastryArtifactStatus | null;
  leaseToken: string | null;
  leaseEpoch: number;
  leaseExpiresAt: string | null;
  nextRetryAt: string | null;
  isFreeTrial: boolean;
  quota: SynastryFollowUpQuotaDTO;
  gateReason: string | null;
}

export interface FinalizeSynastryFollowUpInput {
  followUpId: string;
  userId: string;
  leaseToken: string;
  leaseEpoch: number;
  answerContent: SynastryFollowUpAnswerDTO;
  promptVersion: string;
  modelUsed: string;
}

export interface MarkSynastryFollowUpRetryWaitInput {
  followUpId: string;
  userId: string;
  leaseToken: string;
  leaseEpoch: number;
  retryAfterSeconds: number;
  lastError?: string | null;
}

// ============================================================
// Internal RPC Row Shapes & Column Constants
// ============================================================

interface PartnerSlotRpcRow {
  allowed: boolean;
  slot_index: number | string;
  is_free_slot: boolean;
  has_existing_ready: boolean;
  gate_reason: string | null;
}

interface ReportOrMonthlyClaimRpcRow {
  claim_outcome: SynastryReportClaimOutcome;
  artifact_id: string | null;
  artifact_status: SynastryArtifactStatus | null;
  claim_lease_token: string | null;
  claim_lease_epoch: number | string;
  claim_lease_expires_at: string | null;
  claim_next_retry_at: string | null;
  slot_index: number | string;
  is_free_slot: boolean;
}

interface FollowUpClaimRpcRow {
  claim_outcome: SynastryFollowUpClaimOutcome;
  follow_up_id: string | null;
  follow_up_status: SynastryArtifactStatus | null;
  claim_lease_token: string | null;
  claim_lease_epoch: number | string;
  claim_lease_expires_at: string | null;
  claim_next_retry_at: string | null;
  is_free_trial: boolean;
  is_unlimited: boolean;
  free_used: number | string;
  free_remaining: number | string;
  gate_reason: string | null;
}

const PARTNER_SLOT_COLUMNS = [
  'id',
  'user_id',
  'partner_profile_id',
  'slot_index',
  'is_free_slot',
  'first_unlocked_as_member',
  'unlock_kind',
  'unlocked_month',
  'created_at',
  'updated_at',
].join(',');

const REPORT_COLUMNS = [
  'id',
  'user_id',
  'self_profile_id',
  'partner_profile_id',
  'context',
  'input_hash',
  'engine_version',
  'source_locale',
  'section_mode',
  'trial_source_report_id',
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
  'created_at',
  'updated_at',
  'ready_at',
].join(',');

const MONTHLY_WINDOW_COLUMNS = [
  'id',
  'user_id',
  'self_profile_id',
  'partner_profile_id',
  'context',
  'liuyue_key',
  'input_hash',
  'engine_version',
  'source_locale',
  'status',
  'lease_token',
  'lease_epoch',
  'attempt_count',
  'lease_expires_at',
  'next_retry_at',
  'last_error',
  'facts_snapshot',
  'monthly_content',
  'prompt_version',
  'model_used',
  'created_at',
  'updated_at',
  'ready_at',
].join(',');

const FOLLOW_UP_COLUMNS = [
  'id',
  'user_id',
  'report_id',
  'self_profile_id',
  'partner_profile_id',
  'context',
  'client_request_id',
  'parent_follow_up_id',
  'suggested_index',
  'question',
  'source_locale',
  'is_free_trial',
  'status',
  'lease_token',
  'lease_epoch',
  'attempt_count',
  'lease_expires_at',
  'next_retry_at',
  'last_error',
  'answer_content',
  'prompt_version',
  'model_used',
  'created_at',
  'updated_at',
  'ready_at',
].join(',');

const REPORT_CLAIM_OUTCOMES = new Set<SynastryReportClaimOutcome>([
  'owner',
  'owner_takeover',
  'ready',
  'ready_expired_member',
  'join',
  'wait',
  'busy',
  'membership_required',
  'trial_exhausted',
  'monthly_partner_limit',
]);

const FOLLOW_UP_CLAIM_OUTCOMES = new Set<SynastryFollowUpClaimOutcome>([
  'owner',
  'owner_takeover',
  'ready',
  'join',
  'wait',
  'busy',
  'membership_required',
  'rate_limited',
]);

const ARTIFACT_STATUSES = new Set<SynastryArtifactStatus>([
  'generating',
  'retry_wait',
  'ready',
]);

// ============================================================
// Repository Error & Class
// ============================================================

export class SynastryRepositoryError extends Error {
  constructor(
    public readonly operation: string,
    message: string,
    public readonly databaseCode?: string,
  ) {
    super(message);
    this.name = 'SynastryRepositoryError';
    Object.setPrototypeOf(this, SynastryRepositoryError.prototype);
  }
}

export class SynastryRepository {
  // ----------------------------------------------------------
  // Partner Slots
  // ----------------------------------------------------------

  async resolvePartnerSlot(
    input: ResolveSynastryPartnerSlotInput,
  ): Promise<SynastryPartnerSlotResolution> {
    const { data, error } = await supabase.rpc('resolve_synastry_partner_slot', {
      p_user_id: input.userId,
      p_partner_profile_id: input.partnerProfileId,
      p_allow_sandbox: input.allowSandbox ?? false,
    });

    if (error) {
      throw repositoryError('resolvePartnerSlot', error);
    }

    const row = firstRpcRow<PartnerSlotRpcRow>(data);
    if (!row || typeof row.allowed !== 'boolean') {
      throw new SynastryRepositoryError('resolvePartnerSlot', '合盘关系人席位 RPC 返回了无效结果');
    }

    const slotIndex = Number(row.slot_index);
    if (!Number.isSafeInteger(slotIndex) || slotIndex < 1) {
      throw new SynastryRepositoryError('resolvePartnerSlot', '合盘关系人席位序号无效');
    }

    return {
      allowed: row.allowed,
      slot_index: slotIndex,
      is_free_slot: Boolean(row.is_free_slot),
      has_existing_ready: Boolean(row.has_existing_ready),
      gate_reason: row.gate_reason ?? null,
    };
  }

  async findPartnerSlot(
    userId: string,
    partnerProfileId: string,
  ): Promise<SynastryPartnerSlotRow | null> {
    const { data, error } = await supabase
      .from('synastry_partner_slots')
      .select(PARTNER_SLOT_COLUMNS)
      .eq('user_id', userId)
      .eq('partner_profile_id', partnerProfileId)
      .maybeSingle();

    if (error) {
      throw repositoryError('findPartnerSlot', error);
    }

    return data ? decodePartnerSlotRow(data as unknown as Record<string, unknown>) : null;
  }

  async listPartnerSlots(userId: string): Promise<SynastryPartnerSlotRow[]> {
    const { data, error } = await supabase
      .from('synastry_partner_slots')
      .select(PARTNER_SLOT_COLUMNS)
      .eq('user_id', userId)
      .order('slot_index', { ascending: true });

    if (error) {
      throw repositoryError('listPartnerSlots', error);
    }

    return (data ?? []).map((item) => decodePartnerSlotRow(item as unknown as Record<string, unknown>));
  }

  // ----------------------------------------------------------
  // Synastry 5-Section Reports
  // ----------------------------------------------------------

  async claimReport(input: ClaimSynastryReportInput): Promise<SynastryReportClaimResult> {
    const maxActiveGenerations = input.maxActiveGenerations
      ?? configuredPositiveInt('SYNASTRY_MAX_ACTIVE_GENERATIONS', 30);

    const { data, error } = await supabase.rpc('claim_synastry_report', {
      p_user_id: input.userId,
      p_self_profile_id: input.selfProfileId,
      p_partner_profile_id: input.partnerProfileId,
      p_context: input.context,
      p_input_hash: input.inputHash,
      p_engine_version: input.engineVersion ?? SYNASTRY_ENGINE_VERSION,
      p_source_locale: input.sourceLocale ?? 'zh-Hans',
      p_facts_snapshot: input.factsSnapshot ?? null,
      p_allow_sandbox: input.allowSandbox ?? false,
      p_lease_ttl_seconds: input.leaseTtlSeconds ?? 180,
      p_max_active_generations: maxActiveGenerations,
      p_section_mode: input.sectionMode ?? 'full_5',
      p_funding_source: input.fundingSource ?? 'quota',
      p_credit_reservation_id: input.creditReservationId ?? null,
      p_trial_source_report_id: input.trialSourceReportId ?? null,
    });

    if (error) {
      throw repositoryError('claimReport', error);
    }

    return decodeReportOrMonthlyClaim('claimReport', firstRpcRow<ReportOrMonthlyClaimRpcRow>(data));
  }

  async finalizeReport(input: FinalizeSynastryReportInput): Promise<boolean> {
    const { data, error } = await supabase.rpc('finalize_synastry_report', {
      p_artifact_id: input.artifactId,
      p_user_id: input.userId,
      p_lease_token: input.leaseToken,
      p_lease_epoch: input.leaseEpoch,
      p_facts_snapshot: input.factsSnapshot ?? null,
      p_report_content: input.reportContent,
      p_prompt_version: input.promptVersion,
      p_model_used: input.modelUsed,
    });

    if (error) {
      throw repositoryError('finalizeReport', error);
    }

    return data === true;
  }

  async markReportRetryWait(input: MarkSynastryReportRetryWaitInput): Promise<boolean> {
    const { data, error } = await supabase.rpc('mark_synastry_report_retry_wait', {
      p_artifact_id: input.artifactId,
      p_user_id: input.userId,
      p_lease_token: input.leaseToken,
      p_lease_epoch: input.leaseEpoch,
      p_retry_after_seconds: input.retryAfterSeconds,
      p_last_error: input.lastError ?? null,
    });

    if (error) {
      throw repositoryError('markReportRetryWait', error);
    }

    return data === true;
  }

  async findReportById(userId: string, artifactId: string): Promise<SynastryReportRow | null> {
    const { data, error } = await supabase
      .from('synastry_reports')
      .select(REPORT_COLUMNS)
      .eq('user_id', userId)
      .eq('id', artifactId)
      .maybeSingle();

    if (error) {
      throw repositoryError('findReportById', error);
    }

    return data ? decodeReportRow(data as unknown as Record<string, unknown>) : null;
  }

  async findReportByIdentity(
    userId: string,
    selfProfileId: string,
    partnerProfileId: string,
    context: SynastryContext,
    inputHash: string,
  ): Promise<SynastryReportRow | null> {
    const { data, error } = await supabase
      .from('synastry_reports')
      .select(REPORT_COLUMNS)
      .eq('user_id', userId)
      .eq('self_profile_id', selfProfileId)
      .eq('partner_profile_id', partnerProfileId)
      .eq('context', context)
      .eq('input_hash', inputHash)
      .maybeSingle();

    if (error) {
      throw repositoryError('findReportByIdentity', error);
    }

    return data ? decodeReportRow(data as unknown as Record<string, unknown>) : null;
  }

  async findLatestReadyReport(
    userId: string,
    selfProfileId: string,
    partnerProfileId: string,
    context: SynastryContext,
  ): Promise<SynastryReportRow | null> {
    const { data, error } = await supabase
      .from('synastry_reports')
      .select(REPORT_COLUMNS)
      .eq('user_id', userId)
      .eq('self_profile_id', selfProfileId)
      .eq('partner_profile_id', partnerProfileId)
      .eq('context', context)
      .eq('status', 'ready')
      .order('ready_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw repositoryError('findLatestReadyReport', error);
    }

    return data ? decodeReportRow(data as unknown as Record<string, unknown>) : null;
  }

  async listReportsForPairContext(
    userId: string,
    selfProfileId: string,
    partnerProfileId: string,
    context: SynastryContext,
  ): Promise<SynastryReportRow[]> {
    const { data, error } = await supabase
      .from('synastry_reports')
      .select(REPORT_COLUMNS)
      .eq('user_id', userId)
      .eq('self_profile_id', selfProfileId)
      .eq('partner_profile_id', partnerProfileId)
      .eq('context', context)
      .order('ready_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false });

    if (error) {
      throw repositoryError('listReportsForPairContext', error);
    }

    return (data ?? []).map((item) => decodeReportRow(item as unknown as Record<string, unknown>));
  }

  async hasAnyReadyReportForPartner(
    userId: string,
    partnerProfileId: string,
  ): Promise<boolean> {
    const { data, error } = await supabase
      .from('synastry_reports')
      .select('id')
      .eq('user_id', userId)
      .eq('partner_profile_id', partnerProfileId)
      .eq('status', 'ready')
      .limit(1)
      .maybeSingle();

    if (error) {
      throw repositoryError('hasAnyReadyReportForPartner', error);
    }

    return Boolean(data);
  }

  // ----------------------------------------------------------
  // Synastry Active Monthly Windows
  // ----------------------------------------------------------

  async claimMonthlyWindow(
    input: ClaimSynastryMonthlyWindowInput,
  ): Promise<SynastryMonthlyClaimResult> {
    const maxActiveGenerations = input.maxActiveGenerations
      ?? configuredPositiveInt('SYNASTRY_MAX_ACTIVE_GENERATIONS', 30);

    const { data, error } = await supabase.rpc('claim_synastry_monthly_window', {
      p_user_id: input.userId,
      p_self_profile_id: input.selfProfileId,
      p_partner_profile_id: input.partnerProfileId,
      p_context: input.context,
      p_liuyue_key: input.liuyueKey,
      p_input_hash: input.inputHash,
      p_engine_version: input.engineVersion ?? SYNASTRY_ENGINE_VERSION,
      p_source_locale: input.sourceLocale ?? 'zh-Hans',
      p_facts_snapshot: input.factsSnapshot ?? null,
      p_allow_sandbox: input.allowSandbox ?? false,
      p_lease_ttl_seconds: input.leaseTtlSeconds ?? 180,
      p_max_active_generations: maxActiveGenerations,
    });

    if (error) {
      throw repositoryError('claimMonthlyWindow', error);
    }

    return decodeReportOrMonthlyClaim(
      'claimMonthlyWindow',
      firstRpcRow<ReportOrMonthlyClaimRpcRow>(data),
    );
  }

  async finalizeMonthlyWindow(input: FinalizeSynastryMonthlyWindowInput): Promise<boolean> {
    const { data, error } = await supabase.rpc('finalize_synastry_monthly_window', {
      p_artifact_id: input.artifactId,
      p_user_id: input.userId,
      p_lease_token: input.leaseToken,
      p_lease_epoch: input.leaseEpoch,
      p_facts_snapshot: input.factsSnapshot ?? null,
      p_monthly_content: input.monthlyContent,
      p_prompt_version: input.promptVersion,
      p_model_used: input.modelUsed,
    });

    if (error) {
      throw repositoryError('finalizeMonthlyWindow', error);
    }

    return data === true;
  }

  async markMonthlyWindowRetryWait(
    input: MarkSynastryMonthlyWindowRetryWaitInput,
  ): Promise<boolean> {
    const { data, error } = await supabase.rpc('mark_synastry_monthly_window_retry_wait', {
      p_artifact_id: input.artifactId,
      p_user_id: input.userId,
      p_lease_token: input.leaseToken,
      p_lease_epoch: input.leaseEpoch,
      p_retry_after_seconds: input.retryAfterSeconds,
      p_last_error: input.lastError ?? null,
    });

    if (error) {
      throw repositoryError('markMonthlyWindowRetryWait', error);
    }

    return data === true;
  }

  async findMonthlyWindowById(
    userId: string,
    artifactId: string,
  ): Promise<SynastryMonthlyWindowRow | null> {
    const { data, error } = await supabase
      .from('synastry_monthly_windows')
      .select(MONTHLY_WINDOW_COLUMNS)
      .eq('user_id', userId)
      .eq('id', artifactId)
      .maybeSingle();

    if (error) {
      throw repositoryError('findMonthlyWindowById', error);
    }

    return data ? decodeMonthlyWindowRow(data as unknown as Record<string, unknown>) : null;
  }

  async findMonthlyWindowByIdentity(
    userId: string,
    selfProfileId: string,
    partnerProfileId: string,
    context: SynastryContext,
    liuyueKey: string,
    inputHash: string,
  ): Promise<SynastryMonthlyWindowRow | null> {
    const { data, error } = await supabase
      .from('synastry_monthly_windows')
      .select(MONTHLY_WINDOW_COLUMNS)
      .eq('user_id', userId)
      .eq('self_profile_id', selfProfileId)
      .eq('partner_profile_id', partnerProfileId)
      .eq('context', context)
      .eq('liuyue_key', liuyueKey)
      .eq('input_hash', inputHash)
      .maybeSingle();

    if (error) {
      throw repositoryError('findMonthlyWindowByIdentity', error);
    }

    return data ? decodeMonthlyWindowRow(data as unknown as Record<string, unknown>) : null;
  }

  async findLatestReadyMonthlyWindow(
    userId: string,
    selfProfileId: string,
    partnerProfileId: string,
    context: SynastryContext,
    liuyueKey: string,
  ): Promise<SynastryMonthlyWindowRow | null> {
    const { data, error } = await supabase
      .from('synastry_monthly_windows')
      .select(MONTHLY_WINDOW_COLUMNS)
      .eq('user_id', userId)
      .eq('self_profile_id', selfProfileId)
      .eq('partner_profile_id', partnerProfileId)
      .eq('context', context)
      .eq('liuyue_key', liuyueKey)
      .eq('status', 'ready')
      .order('ready_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw repositoryError('findLatestReadyMonthlyWindow', error);
    }

    return data ? decodeMonthlyWindowRow(data as unknown as Record<string, unknown>) : null;
  }

  async listMonthlyWindowsForPairMonth(
    userId: string,
    selfProfileId: string,
    partnerProfileId: string,
    context: SynastryContext,
    liuyueKey: string,
  ): Promise<SynastryMonthlyWindowRow[]> {
    const { data, error } = await supabase
      .from('synastry_monthly_windows')
      .select(MONTHLY_WINDOW_COLUMNS)
      .eq('user_id', userId)
      .eq('self_profile_id', selfProfileId)
      .eq('partner_profile_id', partnerProfileId)
      .eq('context', context)
      .eq('liuyue_key', liuyueKey)
      .order('ready_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false });

    if (error) {
      throw repositoryError('listMonthlyWindowsForPairMonth', error);
    }

    return (data ?? []).map((item) =>
      decodeMonthlyWindowRow(item as unknown as Record<string, unknown>),
    );
  }

  // ----------------------------------------------------------
  // Synastry Relational Follow-Ups
  // ----------------------------------------------------------

  async claimFollowUp(input: ClaimSynastryFollowUpInput): Promise<SynastryFollowUpClaimResult> {
    const freeLimit = input.freeLimit ?? 0;
    const memberMonthlyLimit = input.memberDailyLimit ?? 10;
    const maxActiveGenerations = input.maxActiveGenerations
      ?? configuredPositiveInt('SYNASTRY_MAX_ACTIVE_GENERATIONS', 30);

    const { data, error } = await supabase.rpc('claim_synastry_follow_up', {
      p_user_id: input.userId,
      p_self_profile_id: input.selfProfileId,
      p_partner_profile_id: input.partnerProfileId,
      p_context: input.context,
      p_client_request_id: input.clientRequestId,
      p_question: input.question,
      p_report_id: input.reportId ?? null,
      p_parent_follow_up_id: input.parentFollowUpId ?? null,
      p_suggested_index: input.suggestedIndex ?? null,
      p_source_locale: input.sourceLocale ?? 'zh-Hans',
      p_allow_sandbox: input.allowSandbox ?? false,
      p_lease_ttl_seconds: input.leaseTtlSeconds ?? 150,
      p_free_limit: freeLimit,
      p_member_monthly_limit: memberMonthlyLimit,
      p_max_active_generations: maxActiveGenerations,
      p_funding_source: input.fundingSource ?? 'quota',
      p_credit_reservation_id: input.creditReservationId ?? null,
    });

    if (error) {
      throw repositoryError('claimFollowUp', error);
    }

    const row = firstRpcRow<FollowUpClaimRpcRow>(data);
    if (!row || !FOLLOW_UP_CLAIM_OUTCOMES.has(row.claim_outcome)) {
      throw new SynastryRepositoryError('claimFollowUp', '合盘追问 claim RPC 返回了无效结果');
    }

    const leaseEpoch = Number(row.claim_lease_epoch);
    const freeUsed = Number(row.free_used ?? 0);
    const freeRemaining = Number(row.free_remaining ?? 0);
    if (!Number.isSafeInteger(leaseEpoch) || leaseEpoch < 0) {
      throw new SynastryRepositoryError('claimFollowUp', '合盘追问 claim RPC 返回了无效 lease epoch');
    }

    if (
      (row.claim_outcome === 'owner' || row.claim_outcome === 'owner_takeover')
      && (!row.follow_up_id || !row.claim_lease_token)
    ) {
      throw new SynastryRepositoryError(
        'claimFollowUp',
        '合盘追问 owner claim 缺少 follow_up_id 或 lease_token',
      );
    }

    return {
      outcome: row.claim_outcome,
      followUpId: row.follow_up_id,
      status: row.follow_up_status,
      leaseToken: row.claim_lease_token,
      leaseEpoch,
      leaseExpiresAt: row.claim_lease_expires_at,
      nextRetryAt: row.claim_next_retry_at,
      isFreeTrial: Boolean(row.is_free_trial),
      quota: {
        is_unlimited: Boolean(row.is_unlimited),
        free_limit: freeLimit,
        free_used: Number.isFinite(freeUsed) ? freeUsed : 0,
        free_remaining: Number.isFinite(freeRemaining) ? Math.max(0, freeRemaining) : 0,
      },
      gateReason: row.gate_reason ?? null,
    };
  }

  async finalizeFollowUp(input: FinalizeSynastryFollowUpInput): Promise<boolean> {
    const { data, error } = await supabase.rpc('finalize_synastry_follow_up', {
      p_follow_up_id: input.followUpId,
      p_user_id: input.userId,
      p_lease_token: input.leaseToken,
      p_lease_epoch: input.leaseEpoch,
      p_answer_content: input.answerContent,
      p_prompt_version: input.promptVersion,
      p_model_used: input.modelUsed,
    });

    if (error) {
      throw repositoryError('finalizeFollowUp', error);
    }

    return data === true;
  }

  async markFollowUpRetryWait(input: MarkSynastryFollowUpRetryWaitInput): Promise<boolean> {
    const { data, error } = await supabase.rpc('mark_synastry_follow_up_retry_wait', {
      p_follow_up_id: input.followUpId,
      p_user_id: input.userId,
      p_lease_token: input.leaseToken,
      p_lease_epoch: input.leaseEpoch,
      p_retry_after_seconds: input.retryAfterSeconds,
      p_last_error: input.lastError ?? null,
    });

    if (error) {
      throw repositoryError('markFollowUpRetryWait', error);
    }

    return data === true;
  }

  async findFollowUpById(userId: string, followUpId: string): Promise<SynastryFollowUpRow | null> {
    const { data, error } = await supabase
      .from('synastry_follow_ups')
      .select(FOLLOW_UP_COLUMNS)
      .eq('user_id', userId)
      .eq('id', followUpId)
      .maybeSingle();

    if (error) {
      throw repositoryError('findFollowUpById', error);
    }

    return data ? decodeFollowUpRow(data as unknown as Record<string, unknown>) : null;
  }

  async findFollowUpByClientRequestId(
    userId: string,
    clientRequestId: string,
  ): Promise<SynastryFollowUpRow | null> {
    const { data, error } = await supabase
      .from('synastry_follow_ups')
      .select(FOLLOW_UP_COLUMNS)
      .eq('user_id', userId)
      .eq('client_request_id', clientRequestId)
      .maybeSingle();

    if (error) {
      throw repositoryError('findFollowUpByClientRequestId', error);
    }

    return data ? decodeFollowUpRow(data as unknown as Record<string, unknown>) : null;
  }

  async listReadyFollowUps(
    userId: string,
    selfProfileId: string,
    partnerProfileId: string,
    context: SynastryContext,
    options: { limit?: number; ascending?: boolean } = {},
  ): Promise<SynastryFollowUpRow[]> {
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    const ascending = options.ascending ?? false;

    const { data, error } = await supabase
      .from('synastry_follow_ups')
      .select(FOLLOW_UP_COLUMNS)
      .eq('user_id', userId)
      .eq('self_profile_id', selfProfileId)
      .eq('partner_profile_id', partnerProfileId)
      .eq('context', context)
      .eq('status', 'ready')
      .order('created_at', { ascending })
      .limit(limit);

    if (error) {
      throw repositoryError('listReadyFollowUps', error);
    }

    return (data ?? []).map((item) => decodeFollowUpRow(item as unknown as Record<string, unknown>));
  }

  async listRecentReadyFollowUpsForMemory(
    userId: string,
    selfProfileId: string,
    partnerProfileId: string,
    context: SynastryContext,
    limit = 6,
  ): Promise<SynastryFollowUpRow[]> {
    const recentDesc = await this.listReadyFollowUps(
      userId,
      selfProfileId,
      partnerProfileId,
      context,
      { limit, ascending: false },
    );
    return recentDesc.reverse();
  }

  async getFollowUpQuotaUsage(
    userId: string,
    isUnlimited: boolean,
    freeLimit = 1,
    now: Date = new Date(),
  ): Promise<SynastryFollowUpQuotaDTO> {
    const { data, error } = await supabase
      .from('synastry_follow_ups')
      .select('status,lease_expires_at')
      .eq('user_id', userId)
      .eq('is_free_trial', true);

    if (error) {
      throw repositoryError('getFollowUpQuotaUsage', error);
    }

    const nowMs = now.getTime();
    let freeUsed = 0;
    for (const raw of (data ?? []) as Array<{ status?: unknown; lease_expires_at?: unknown }>) {
      if (raw.status === 'ready') {
        freeUsed += 1;
      } else if (
        raw.status === 'generating'
        && typeof raw.lease_expires_at === 'string'
        && Date.parse(raw.lease_expires_at) > nowMs
      ) {
        freeUsed += 1;
      }
    }

    return {
      is_unlimited: isUnlimited,
      free_limit: freeLimit,
      free_used: freeUsed,
      free_remaining: Math.max(0, freeLimit - freeUsed),
    };
  }
}

export const synastryRepository = new SynastryRepository();

// ============================================================
// Decoding & Error Helpers
// ============================================================

function firstRpcRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) return data.length > 0 ? (data[0] as T) : null;
  return data && typeof data === 'object' ? (data as T) : null;
}

function decodeReportOrMonthlyClaim(
  operation: string,
  row: ReportOrMonthlyClaimRpcRow | null,
): SynastryReportClaimResult {
  if (!row || !REPORT_CLAIM_OUTCOMES.has(row.claim_outcome)) {
    throw new SynastryRepositoryError(operation, `合盘 ${operation} RPC 返回了无效结果`);
  }

  const leaseEpoch = Number(row.claim_lease_epoch);
  const slotIndex = Number(row.slot_index ?? 1);
  if (!Number.isSafeInteger(leaseEpoch) || leaseEpoch < 0) {
    throw new SynastryRepositoryError(operation, `合盘 ${operation} RPC 返回了无效 lease epoch`);
  }
  if (!Number.isSafeInteger(slotIndex) || slotIndex < 1) {
    throw new SynastryRepositoryError(operation, `合盘 ${operation} RPC 返回了无效 slot_index`);
  }

  if (
    (row.claim_outcome === 'owner' || row.claim_outcome === 'owner_takeover')
    && (!row.artifact_id || !row.claim_lease_token)
  ) {
    throw new SynastryRepositoryError(
      operation,
      `合盘 ${operation} owner claim 缺少 artifact_id 或 lease_token`,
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
    slotIndex,
    isFreeSlot: Boolean(row.is_free_slot),
  };
}

function decodePartnerSlotRow(data: Record<string, unknown>): SynastryPartnerSlotRow {
  const slotIndex = Number(data.slot_index);
  if (!Number.isSafeInteger(slotIndex) || slotIndex < 1) {
    throw new SynastryRepositoryError('decodePartnerSlotRow', '合盘席位记录 slot_index 无效');
  }
  return {
    ...(data as unknown as SynastryPartnerSlotRow),
    slot_index: slotIndex,
    is_free_slot: Boolean(data.is_free_slot),
    first_unlocked_as_member: Boolean(data.first_unlocked_as_member),
  };
}

function decodeReportRow(data: Record<string, unknown>): SynastryReportRow {
  const leaseEpoch = Number(data.lease_epoch);
  const attemptCount = Number(data.attempt_count);
  const status = data.status as SynastryArtifactStatus;
  if (
    !Number.isSafeInteger(leaseEpoch)
    || !Number.isSafeInteger(attemptCount)
    || !ARTIFACT_STATUSES.has(status)
    || !isSynastryContext(data.context)
  ) {
    throw new SynastryRepositoryError('decodeReportRow', '合盘报告记录字段无效');
  }
  return {
    ...(data as unknown as SynastryReportRow),
    context: data.context,
    source_locale: normalizeStoredLocale(data.source_locale),
    status,
    lease_epoch: leaseEpoch,
    attempt_count: attemptCount,
  };
}

function decodeMonthlyWindowRow(data: Record<string, unknown>): SynastryMonthlyWindowRow {
  const leaseEpoch = Number(data.lease_epoch);
  const attemptCount = Number(data.attempt_count);
  const status = data.status as SynastryArtifactStatus;
  if (
    !Number.isSafeInteger(leaseEpoch)
    || !Number.isSafeInteger(attemptCount)
    || !ARTIFACT_STATUSES.has(status)
    || !isSynastryContext(data.context)
  ) {
    throw new SynastryRepositoryError('decodeMonthlyWindowRow', '合盘流月记录字段无效');
  }
  return {
    ...(data as unknown as SynastryMonthlyWindowRow),
    context: data.context,
    source_locale: normalizeStoredLocale(data.source_locale),
    status,
    lease_epoch: leaseEpoch,
    attempt_count: attemptCount,
  };
}

function decodeFollowUpRow(data: Record<string, unknown>): SynastryFollowUpRow {
  const leaseEpoch = Number(data.lease_epoch);
  const attemptCount = Number(data.attempt_count);
  const status = data.status as SynastryArtifactStatus;
  const rawSuggested = data.suggested_index;
  const suggestedIndex: 0 | 1 | null = rawSuggested === 0 || rawSuggested === 1 ? rawSuggested : null;
  if (
    !Number.isSafeInteger(leaseEpoch)
    || !Number.isSafeInteger(attemptCount)
    || !ARTIFACT_STATUSES.has(status)
    || !isSynastryContext(data.context)
  ) {
    throw new SynastryRepositoryError('decodeFollowUpRow', '合盘追问记录字段无效');
  }
  return {
    ...(data as unknown as SynastryFollowUpRow),
    context: data.context,
    suggested_index: suggestedIndex,
    source_locale: normalizeStoredLocale(data.source_locale),
    is_free_trial: Boolean(data.is_free_trial),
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
    throw new SynastryRepositoryError('configuration', `${name} 必须是正整数`);
  }
  return parsed;
}

function repositoryError(
  operation: string,
  error: { message?: string; code?: string },
): SynastryRepositoryError {
  return new SynastryRepositoryError(
    operation,
    `合盘数据操作 ${operation} 失败: ${error.message || 'unknown error'}`,
    error.code,
  );
}
