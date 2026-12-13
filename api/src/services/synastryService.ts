import { randomInt } from 'node:crypto';
import type { BaziProfile } from '../models/BaziProfile';
import type { ContentAccess } from '../models/ContentAccess';
import {
  isSynastryContext,
  SYNASTRY_ENGINE_VERSION,
  SYNASTRY_FOLLOWUP_SCHEMA_VERSION,
  SYNASTRY_MONTHLY_SCHEMA_VERSION,
  SYNASTRY_REPORT_SCHEMA_VERSION,
  type SynastryChartRequestDTO,
  type SynastryChartResponseDTO,
  type SynastryContext,
  type SynastryFactsAST,
  type SynastryFollowUpAnswerDTO,
  type SynastryFollowUpCreateRequestDTO,
  type SynastryFollowUpItemDTO,
  type SynastryFollowUpListResponseDTO,
  type SynastryFollowUpQuotaDTO,
  type SynastryFollowUpResolveResponseDTO,
  type SynastryFollowUpRow,
  type SynastryMonthlyContentDTO,
  type SynastryMonthlyResolveRequestDTO,
  type SynastryMonthlyResponseDTO,
  type SynastryMonthlyWindowRow,
  type SynastryReportContentDTO,
  type SynastryReportEntitlementDTO,
  type SynastryReportResolveRequestDTO,
  type SynastryReportResponseDTO,
  type SynastryReportRow,
  type SynastryReportSectionMode,
} from '../models/Synastry';
import { baziProfileRepository } from '../database/repositories/BaziProfileRepository';
import {
  ContentRenditionRepository,
  contentRenditionRepository,
} from '../database/repositories/ContentRenditionRepository';
import {
  SynastryRepository,
  SynastryRepositoryError,
  synastryRepository,
} from '../repositories/synastryRepository';
import {
  allowsTestMembership,
  getContentAccess,
  isSynastryMember,
  SYNASTRY_FREE_FOLLOW_UP_LIMIT,
  type SynastryContentAccess,
  withSynastryAccess,
} from './contentAccessService';
import { calculateFullChart } from '../utils/baziCalculator';
import { AppError, ErrorCode, NotFoundError, ValidationError } from '../utils/errors';
import {
  normalizeStoredLocale,
  parseOptionalLocale,
  type SupportedLocale,
} from '../utils/locale';
import { AiProviderError } from '../utils/openRouterClient';
import { computeSynastryEngine } from '../utils/synastry';
import { resolveAiExecutionPlan } from '../utils/aiModelRouter';
import {
  buildCreditOffer,
  type CreditOfferDTO,
  withReservedCredits,
} from './creditsLedgerService';
import {
  generateSynastryBackfill3To5WithAi,
  generateSynastryFollowUpWithAi,
  generateSynastryMonthlyWithAi,
  generateSynastryReportWithAi,
  generateSynastryTrial2WithAi,
  getSynastrySectionMeta,
  parseStoredSynastryFollowUp,
  parseStoredSynastryMonthly,
  parseStoredSynastryReport,
  projectSynastryReportForEntitlement,
  renderSynastryFollowUpWithAi,
  renderSynastryMonthlyWithAi,
  renderSynastryReportWithAi,
  summarizeSynastryReportForFollowUp,
  SYNASTRY_RENDITION_PROMPT_VERSION,
  SynastryValidationError,
  type SynastryPriorFollowUpMemory,
} from '../utils/synastryAi';

// ============================================================
// Constants & Validators
// ============================================================

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LIUYUE_KEY_REGEX = /^\d{4}-[甲乙丙丁戊己庚辛壬癸][子丑寅卯辰巳午未申酉戌亥]$/;
const DEFAULT_POLL_AFTER_MS = 2_500;
const MEMBER_MONTHLY_FOLLOW_UP_LIMIT = 10;
const MIN_QUESTION_LENGTH = 2;
const MAX_QUESTION_LENGTH = 240;
const DEFAULT_FOLLOW_UP_LIST_LIMIT = 20;
const MAX_FOLLOW_UP_LIST_LIMIT = 50;

// ============================================================
// Typed Synastry Service Errors
// ============================================================

export class SynastryMembershipRequiredError extends AppError {
  public readonly access: SynastryContentAccess;
  public readonly gateReason: string;
  public readonly creditOffer?: CreditOfferDTO | null;

  constructor(
    access: SynastryContentAccess,
    gateReason: string = 'SYNASTRY_SECOND_PARTNER_LOCKED',
    message?: string,
    creditOffer?: CreditOfferDTO | null,
  ) {
    const resolvedMessage = message
      ?? (gateReason === 'SYNASTRY_FOLLOW_UP_LIMIT_REACHED'
        ? '合盘深度追问为会员或知之筹专属功能，开通会员（含每月 10 次）或使用知之筹即可继续提问'
        : gateReason === 'SYNASTRY_FREE_TRIAL_EXHAUSTED'
          ? '免费 2 篇合盘体验已使用，开通会员（每月含 2 位全本）或使用知之筹可继续解锁'
          : gateReason === 'SYNASTRY_MONTHLY_PARTNER_LIMIT'
            ? '本月 2 位新关系人会员额度已用完，可使用知之筹按会员 85 折即时解锁'
            : '开通「知之会员」或使用知之筹即可解锁完整五篇合盘深度解读');
    super(resolvedMessage, ErrorCode.FORBIDDEN, 403, {
      code: 'MEMBERSHIP_REQUIRED',
      cause: 'MEMBERSHIP_REQUIRED',
      gate_reason: gateReason,
      next_action: creditOffer ? 'UPGRADE_OR_USE_CREDITS' : 'UPGRADE_MEMBERSHIP',
      retryable: false,
      access,
      ...(creditOffer ? { credit_offer: creditOffer } : {}),
    });
    this.name = 'SynastryMembershipRequiredError';
    this.access = access;
    this.gateReason = gateReason;
    this.creditOffer = creditOffer;
    Object.setPrototypeOf(this, SynastryMembershipRequiredError.prototype);
  }
}

export class SynastryProfileNotFoundError extends AppError {
  public readonly causeCode:
    | 'OWNER_PROFILE_NOT_FOUND'
    | 'SELF_PROFILE_NOT_FOUND'
    | 'PARTNER_PROFILE_NOT_FOUND';

  constructor(
    causeCode: 'OWNER_PROFILE_NOT_FOUND' | 'SELF_PROFILE_NOT_FOUND' | 'PARTNER_PROFILE_NOT_FOUND',
    message?: string,
  ) {
    const resolvedMessage = message
      ?? (causeCode === 'OWNER_PROFILE_NOT_FOUND'
        ? '请先创建本人八字档案后再开启合盘推演'
        : causeCode === 'SELF_PROFILE_NOT_FOUND'
          ? '指定的本人八字档案不存在或无权访问'
          : '目标关系人八字档案不存在或无权访问');
    super(resolvedMessage, ErrorCode.NOT_FOUND, 404, {
      code: 'PROFILE_NOT_FOUND',
      cause: causeCode,
      retryable: false,
    });
    this.name = 'SynastryProfileNotFoundError';
    this.causeCode = causeCode;
    Object.setPrototypeOf(this, SynastryProfileNotFoundError.prototype);
  }
}

export class SynastryIdempotencyConflictError extends AppError {
  constructor(message = 'client_request_id 已用于其他合盘追问请求') {
    super(message, ErrorCode.BAD_REQUEST, 409, {
      code: 'IDEMPOTENCY_CONFLICT',
      cause: 'CLIENT_REQUEST_ID_CONFLICT',
      retryable: false,
    });
    this.name = 'SynastryIdempotencyConflictError';
    Object.setPrototypeOf(this, SynastryIdempotencyConflictError.prototype);
  }
}

export class SynastryRateLimitError extends AppError {
  public readonly retryAfterMs?: number;
  public readonly access?: SynastryContentAccess;
  public readonly causeCode: string;
  public readonly creditOffer?: CreditOfferDTO | null;

  constructor(
    message: string,
    options: {
      cause: string;
      retryAfterMs?: number;
      access?: SynastryContentAccess;
      creditOffer?: CreditOfferDTO | null;
    },
  ) {
    super(message, ErrorCode.SERVICE_UNAVAILABLE, 429, {
      code: 'RATE_LIMITED',
      cause: options.cause,
      retryable: !options.creditOffer,
      ...(options.retryAfterMs !== undefined ? { retry_after_ms: options.retryAfterMs } : {}),
      ...(options.access ? { access: options.access } : {}),
      ...(options.creditOffer ? { credit_offer: options.creditOffer } : {}),
    });
    this.name = 'SynastryRateLimitError';
    this.causeCode = options.cause;
    this.retryAfterMs = options.retryAfterMs;
    this.access = options.access;
    this.creditOffer = options.creditOffer;
    Object.setPrototypeOf(this, SynastryRateLimitError.prototype);
  }
}

export class SynastryUnavailableError extends AppError {
  public readonly retryable: boolean;
  public readonly retryAfterMs?: number;
  public readonly generationId?: string;
  public readonly artifactId?: string;
  public readonly causeCode: string;

  constructor(
    message: string,
    options: {
      cause: string;
      retryable: boolean;
      retryAfterMs?: number;
      generationId?: string;
      artifactId?: string;
    },
  ) {
    super(message, ErrorCode.SERVICE_UNAVAILABLE, 503, {
      code: 'SYNASTRY_UNAVAILABLE',
      cause: options.cause,
      retryable: options.retryable,
      ...(options.retryAfterMs !== undefined ? { retry_after_ms: options.retryAfterMs } : {}),
      ...(options.generationId ? { generation_id: options.generationId } : {}),
      ...(options.artifactId ? { artifact_id: options.artifactId } : {}),
    });
    this.name = 'SynastryUnavailableError';
    this.causeCode = options.cause;
    this.retryable = options.retryable;
    this.retryAfterMs = options.retryAfterMs;
    this.generationId = options.generationId;
    this.artifactId = options.artifactId;
    Object.setPrototypeOf(this, SynastryUnavailableError.prototype);
  }
}

// ============================================================
// Service Input / Dependencies Interfaces
// ============================================================

export interface GetSynastryReportInput {
  generation_id?: string;
  self_profile_id?: string;
  partner_profile_id?: string;
  context?: SynastryContext;
  locale?: SupportedLocale;
}

export interface GetSynastryMonthlyInput {
  generation_id?: string;
  self_profile_id?: string;
  partner_profile_id?: string;
  context?: SynastryContext;
  liuyue_key?: string;
  locale?: SupportedLocale;
}

export interface PollSynastryFollowUpInput {
  generation_id: string;
  locale?: SupportedLocale;
}

export interface ListSynastryFollowUpsInput {
  self_profile_id?: string;
  partner_profile_id: string;
  context?: SynastryContext;
  locale?: SupportedLocale;
  limit?: number;
}

export interface SynastryServiceDependencies {
  repository: Pick<
    SynastryRepository,
    | 'resolvePartnerSlot'
    | 'findPartnerSlot'
    | 'claimReport'
    | 'finalizeReport'
    | 'markReportRetryWait'
    | 'findReportById'
    | 'findReportByIdentity'
    | 'findLatestReadyReport'
    | 'listReportsForPairContext'
    | 'claimMonthlyWindow'
    | 'finalizeMonthlyWindow'
    | 'markMonthlyWindowRetryWait'
    | 'findMonthlyWindowById'
    | 'findMonthlyWindowByIdentity'
    | 'findLatestReadyMonthlyWindow'
    | 'listMonthlyWindowsForPairMonth'
    | 'claimFollowUp'
    | 'finalizeFollowUp'
    | 'markFollowUpRetryWait'
    | 'findFollowUpById'
    | 'findFollowUpByClientRequestId'
    | 'listReadyFollowUps'
    | 'listRecentReadyFollowUpsForMemory'
    | 'getFollowUpQuotaUsage'
  >;
  renditions: Pick<
    ContentRenditionRepository,
    | 'claim'
    | 'findById'
    | 'findByTarget'
    | 'finalize'
    | 'markRetryWait'
    | 'markFailed'
  >;
  findOwnedProfileById: (userId: string, profileId: string) => Promise<BaziProfile | null>;
  findOwnerProfile: (userId: string) => Promise<BaziProfile | null>;
  getAccess: (userId: string) => Promise<ContentAccess>;
  allowSandbox: (userId: string) => boolean;
  computeEngine: typeof computeSynastryEngine;
  generateReport: typeof generateSynastryReportWithAi;
  generateTrial2Report?: typeof generateSynastryTrial2WithAi;
  generateBackfill3To5Report?: typeof generateSynastryBackfill3To5WithAi;
  renderReport: typeof renderSynastryReportWithAi;
  generateMonthly: typeof generateSynastryMonthlyWithAi;
  renderMonthly: typeof renderSynastryMonthlyWithAi;
  generateFollowUp: typeof generateSynastryFollowUpWithAi;
  renderFollowUp: typeof renderSynastryFollowUpWithAi;
  hydrateChart: (profile: BaziProfile) => Promise<any>;
  now: () => Date;
  generationEnabled: () => boolean;
}

async function defaultFindOwnerProfile(userId: string): Promise<BaziProfile | null> {
  const { items } = await baziProfileRepository.findByOwner(userId, {
    is_owner: true,
    page: 1,
    page_size: 5,
  });
  const ownerSummary = items.find((item) => item.is_owner) ?? items[0];
  if (!ownerSummary) {
    return null;
  }
  return baziProfileRepository.findOwnedById(userId, ownerSummary.id);
}

async function defaultHydrateChart(profile: BaziProfile): Promise<any> {
  if (
    profile.full_chart
    && profile.full_chart.year?.stem
    && profile.full_chart.month?.stem
    && profile.full_chart.day?.stem
  ) {
    return profile.full_chart;
  }

  // Fallback for legacy profiles missing cached full_chart JSONB.
  // Hour precision still obeys profile.birth_hour & bazi_hour_stem strictly inside engine!
  const hasKnownHour =
    profile.birth_hour !== null
    && profile.birth_hour !== undefined
    && Boolean(profile.bazi_hour_stem)
    && Boolean(profile.bazi_hour_branch);
  const chart = await calculateFullChart(
    profile.birth_year,
    profile.birth_month,
    profile.birth_day,
    hasKnownHour ? Number(profile.birth_hour) : 12,
    hasKnownHour ? Number(profile.birth_minute ?? 0) : 0,
    Boolean(profile.is_lunar),
    profile.gender === 'female' ? 2 : 1,
    1,
  );
  if (!hasKnownHour) {
    chart.calculationInfo = { hourPrecision: 'unknown', internalFallbackHour: 12 };
  }
  return chart;
}

const defaultDependencies: SynastryServiceDependencies = {
  repository: synastryRepository,
  renditions: contentRenditionRepository,
  findOwnedProfileById: baziProfileRepository.findOwnedById.bind(baziProfileRepository),
  findOwnerProfile: defaultFindOwnerProfile,
  getAccess: getContentAccess,
  allowSandbox: allowsTestMembership,
  computeEngine: computeSynastryEngine,
  generateReport: generateSynastryReportWithAi,
  generateTrial2Report: generateSynastryTrial2WithAi,
  generateBackfill3To5Report: generateSynastryBackfill3To5WithAi,
  renderReport: renderSynastryReportWithAi,
  generateMonthly: generateSynastryMonthlyWithAi,
  renderMonthly: renderSynastryMonthlyWithAi,
  generateFollowUp: generateSynastryFollowUpWithAi,
  renderFollowUp: renderSynastryFollowUpWithAi,
  hydrateChart: defaultHydrateChart,
  now: () => new Date(),
  generationEnabled: () => readBooleanFlag('SYNASTRY_V1_GENERATION_ENABLED', true),
};

export function createSynastryService(
  overrides: Partial<SynastryServiceDependencies> = {},
) {
  const dependencies: SynastryServiceDependencies = {
    ...defaultDependencies,
    ...overrides,
  };

  return {
    computeSynastryChart: (
      userId: string,
      input: SynastryChartRequestDTO,
    ): Promise<SynastryChartResponseDTO> =>
      computeSynastryChartWithDependencies(dependencies, userId, input),

    resolveSynastryReport: (
      userId: string,
      input: SynastryReportResolveRequestDTO,
    ): Promise<SynastryReportResponseDTO> =>
      resolveSynastryReportWithDependencies(dependencies, userId, input),

    getSynastryReport: (
      userId: string,
      input: GetSynastryReportInput,
    ): Promise<SynastryReportResponseDTO> =>
      getSynastryReportWithDependencies(dependencies, userId, input),

    resolveSynastryMonthly: (
      userId: string,
      input: SynastryMonthlyResolveRequestDTO,
    ): Promise<SynastryMonthlyResponseDTO> =>
      resolveSynastryMonthlyWithDependencies(dependencies, userId, input),

    getSynastryMonthly: (
      userId: string,
      input: GetSynastryMonthlyInput,
    ): Promise<SynastryMonthlyResponseDTO> =>
      getSynastryMonthlyWithDependencies(dependencies, userId, input),

    createSynastryFollowUp: (
      userId: string,
      input: SynastryFollowUpCreateRequestDTO,
    ): Promise<SynastryFollowUpResolveResponseDTO> =>
      createSynastryFollowUpWithDependencies(dependencies, userId, input),

    pollSynastryFollowUp: (
      userId: string,
      input: PollSynastryFollowUpInput,
    ): Promise<SynastryFollowUpResolveResponseDTO> =>
      pollSynastryFollowUpWithDependencies(dependencies, userId, input),

    listSynastryFollowUps: (
      userId: string,
      input: ListSynastryFollowUpsInput,
    ): Promise<SynastryFollowUpListResponseDTO> =>
      listSynastryFollowUpsWithDependencies(dependencies, userId, input),
  };
}

const defaultService = createSynastryService();

export const computeSynastryChart = defaultService.computeSynastryChart;
export const resolveSynastryReport = defaultService.resolveSynastryReport;
export const getSynastryReport = defaultService.getSynastryReport;
export const resolveSynastryMonthly = defaultService.resolveSynastryMonthly;
export const getSynastryMonthly = defaultService.getSynastryMonthly;
export const createSynastryFollowUp = defaultService.createSynastryFollowUp;
export const pollSynastryFollowUp = defaultService.pollSynastryFollowUp;
export const listSynastryFollowUps = defaultService.listSynastryFollowUps;

// ============================================================
// 1. Sync Deterministic Chart (`POST /api/v2/synastry/chart`)
// ============================================================

async function computeSynastryChartWithDependencies(
  dependencies: SynastryServiceDependencies,
  userId: string,
  input: SynastryChartRequestDTO,
): Promise<SynastryChartResponseDTO> {
  assertUserId(userId);
  const context = parseContext(input.context);
  const locale = parseOptionalLocale(input.locale);
  const now = dependencies.now();

  const { selfProfile, partnerProfile } = await resolveOwnedPair(
    dependencies,
    userId,
    input.self_profile_id,
    input.partner_profile_id,
  );

  const [rawAccess, existingSlot, selfChart, partnerChart] = await Promise.all([
    dependencies.getAccess(userId),
    withTranslatedRepoErrors(() =>
      dependencies.repository.findPartnerSlot(userId, partnerProfile.id),
    ),
    dependencies.hydrateChart(selfProfile),
    dependencies.hydrateChart(partnerProfile),
  ]);

  const access = withSynastryAccess(rawAccess);
  const isMember = isSynastryMember(access);

  const followUpQuota = await withTranslatedRepoErrors(() =>
    dependencies.repository.getFollowUpQuotaUsage(
      userId,
      isMember,
      access.synastry_free_follow_up_limit,
      now,
    ),
  );

  const { chartPayload } = dependencies.computeEngine({
    selfProfile,
    partnerProfile,
    selfChart,
    partnerChart,
    context,
    locale,
    now,
  });

  return {
    ...chartPayload,
    partner_slot_index: existingSlot?.slot_index ?? 0,
    is_free_partner_slot: existingSlot?.is_free_slot ?? true,
    follow_up_quota: followUpQuota,
    access,
  };
}

// ============================================================
// 2. Resolve 5-Section Report (`POST /api/v2/synastry/report/resolve`)
// ============================================================

async function resolveSynastryReportWithDependencies(
  dependencies: SynastryServiceDependencies,
  userId: string,
  input: SynastryReportResolveRequestDTO,
): Promise<SynastryReportResponseDTO> {
  assertUserId(userId);
  const context = parseContext(input.context);
  const targetLocale = parseOptionalLocale(input.locale);
  const now = dependencies.now();

  const { selfProfile, partnerProfile } = await resolveOwnedPair(
    dependencies,
    userId,
    input.self_profile_id,
    input.partner_profile_id,
  );

  const [rawAccess, selfChart, partnerChart] = await Promise.all([
    dependencies.getAccess(userId),
    dependencies.hydrateChart(selfProfile),
    dependencies.hydrateChart(partnerProfile),
  ]);
  const access = withSynastryAccess(rawAccess);
  const isMember = isSynastryMember(access);

  const { ast } = dependencies.computeEngine({
    selfProfile,
    partnerProfile,
    selfChart,
    partnerChart,
    context,
    locale: targetLocale,
    now,
  });

  if (!dependencies.generationEnabled()) {
    const [existingReady, slot] = await Promise.all([
      withTranslatedRepoErrors(() =>
        dependencies.repository.findLatestReadyReport(
          userId,
          selfProfile.id,
          partnerProfile.id,
          context,
        ),
      ),
      withTranslatedRepoErrors(() =>
        dependencies.repository.findPartnerSlot(userId, partnerProfile.id),
      ),
    ]);
    if (existingReady && existingReady.status === 'ready' && existingReady.report_content) {
      return buildReadOnlyReadyReportResponse(
        dependencies,
        userId,
        existingReady,
        access,
        {
          slotIndex: slot?.slot_index ?? 1,
          isFreeSlot: slot?.is_free_slot ?? true,
          firstUnlockedAsMember: Boolean(slot?.first_unlocked_as_member),
        },
        targetLocale,
        now,
      );
    }
    throw new SynastryUnavailableError('合盘深度报告生成服务暂时关闭，请稍后再试', {
      cause: 'GENERATION_DISABLED',
      retryable: false,
    });
  }

  const fundingSource: 'quota' | 'credits' = input.payment_mode === 'credits' ? 'credits' : 'quota';
  const requestedAction = input.action
    ?? (fundingSource === 'credits' || isMember ? 'full_5' : 'trial_2');
  const sectionMode: SynastryReportSectionMode = requestedAction === 'trial_2' ? 'trial_2' : 'full_5';

  // Detect any prior READY trial_2 report on this pair+context so backfill generates ONLY ch 3–5
  let priorTrial2Row: SynastryReportRow | null = null;
  if (sectionMode === 'full_5' || requestedAction === 'backfill_3_to_5') {
    const existingPairRows = await withTranslatedRepoErrors(() =>
      dependencies.repository.listReportsForPairContext(
        userId,
        selfProfile.id,
        partnerProfile.id,
        context,
      ),
    );
    priorTrial2Row = existingPairRows.find(
      (r) =>
        r.status === 'ready'
        && r.report_content !== null
        && (r.section_mode === 'trial_2' || r.report_content.sections.slice(2).every((s) => s.blocks.length === 0)),
    ) ?? null;
  }

  const runReportResolve = async (
    creditReservationId: string | null,
  ): Promise<{ response: SynastryReportResponseDTO; newlyGeneratedReady: boolean }> => {
    const claim = await withTranslatedRepoErrors(() =>
      dependencies.repository.claimReport({
        userId,
        selfProfileId: selfProfile.id,
        partnerProfileId: partnerProfile.id,
        context,
        inputHash: ast.input_hash,
        engineVersion: SYNASTRY_ENGINE_VERSION,
        sourceLocale: targetLocale,
        factsSnapshot: ast,
        allowSandbox: dependencies.allowSandbox(userId),
        sectionMode,
        fundingSource,
        creditReservationId,
        trialSourceReportId: priorTrial2Row?.id ?? null,
      }),
    );

    const slotRowForFreeCheck =
      !isMember && claim.isFreeSlot
        ? await withTranslatedRepoErrors(() =>
            dependencies.repository.findPartnerSlot(userId, partnerProfile.id),
          )
        : null;

    const slotMeta: SynastrySlotEntitlementMeta = {
      slotIndex: claim.slotIndex,
      isFreeSlot: claim.isFreeSlot,
      firstUnlockedAsMember: isMember || Boolean(slotRowForFreeCheck?.first_unlocked_as_member),
    };

    if (
      claim.outcome === 'membership_required'
      || claim.outcome === 'trial_exhausted'
      || claim.outcome === 'monthly_partner_limit'
    ) {
      const offerSku = priorTrial2Row ? 'synastry_backfill_3_to_5' : 'synastry_full_5';
      const offerIsMember = claim.outcome === 'monthly_partner_limit' ? true : isMember;
      const creditOffer = buildCreditOffer(
        offerSku,
        offerIsMember,
        access.credits?.available_balance ?? 0,
      );
      const gateReason = claim.outcome === 'trial_exhausted'
        ? 'SYNASTRY_FREE_TRIAL_EXHAUSTED'
        : claim.outcome === 'monthly_partner_limit'
          ? 'SYNASTRY_MONTHLY_PARTNER_LIMIT'
          : 'SYNASTRY_SECOND_PARTNER_LOCKED';
      throw new SynastryMembershipRequiredError(
        claim.outcome === 'monthly_partner_limit' ? access : downgradeAccessToFree(access),
        gateReason,
        undefined,
        creditOffer,
      );
    }

    if (claim.outcome === 'ready' || claim.outcome === 'ready_expired_member') {
      const readyRow = claim.artifactId
        ? await withTranslatedRepoErrors(() =>
            dependencies.repository.findReportById(userId, claim.artifactId!),
          )
        : await withTranslatedRepoErrors(() =>
            dependencies.repository.findLatestReadyReport(
              userId,
              selfProfile.id,
              partnerProfile.id,
              context,
            ),
          );
      if (!readyRow || readyRow.status !== 'ready' || !readyRow.report_content) {
        throw new SynastryUnavailableError('合盘深度报告读取未完成，请重试', {
          cause: 'PERSISTENCE_INCOMPLETE',
          retryable: true,
          retryAfterMs: 1_500,
          generationId: claim.artifactId ?? undefined,
          artifactId: claim.artifactId ?? undefined,
        });
      }
      return {
        response: await resolveReadyReportForLocale(
          dependencies,
          readyRow,
          ast,
          access,
          slotMeta,
          targetLocale,
        ),
        newlyGeneratedReady: false,
      };
    }

    if (claim.outcome === 'join') {
      return {
        response: buildPendingOrAsyncReportResponse({
          status: 'generating',
          artifactId: claim.artifactId,
          pairKey: ast.pair_key,
          context,
          inputHash: ast.input_hash,
          pollAfterMs: DEFAULT_POLL_AFTER_MS,
          retryAfterMs: null,
          nextAction: 'poll',
          contentLocale: targetLocale,
          sourceLocale: targetLocale,
          access,
          slotMeta,
          isMember,
          sectionMode,
        }),
        newlyGeneratedReady: false,
      };
    }

    if (claim.outcome === 'wait') {
      const waitMs = retryDelayMs(claim.nextRetryAt, dependencies.now(), 15_000);
      return {
        response: buildPendingOrAsyncReportResponse({
          status: 'retry_wait',
          artifactId: claim.artifactId,
          pairKey: ast.pair_key,
          context,
          inputHash: ast.input_hash,
          pollAfterMs: null,
          retryAfterMs: waitMs,
          nextAction: 'resume_post',
          contentLocale: targetLocale,
          sourceLocale: targetLocale,
          access,
          slotMeta,
          isMember,
          sectionMode,
        }),
        newlyGeneratedReady: false,
      };
    }

    if (claim.outcome === 'busy') {
      throw new SynastryRateLimitError('当前合盘推演人数较多，请稍后再试', {
        cause: 'GENERATION_BUSY',
        retryAfterMs: randomInt(5_000, 12_001),
        access,
      });
    }

    // Owner or owner_takeover: generate trial_2 (ch 1–2), backfill (ch 3–5), or full_5
    const artifactId = requiredId(claim.artifactId, 'artifactId');
    const leaseToken = requiredId(claim.leaseToken, 'leaseToken');
    const existingRow = claim.outcome === 'owner_takeover'
      ? await withTranslatedRepoErrors(() => dependencies.repository.findReportById(userId, artifactId))
      : null;
    const parentLocale = existingRow
      ? normalizeStoredLocale(existingRow.source_locale)
      : targetLocale;
    const attemptCount = existingRow ? existingRow.attempt_count : 1;

    const generationAst = parentLocale === ast.locale
      ? ast
      : dependencies.computeEngine({
          selfProfile,
          partnerProfile,
          selfChart,
          partnerChart,
          context,
          locale: parentLocale,
          now,
        }).ast;

    const executionPlan = resolveAiExecutionPlan({
      isMember,
      module: 'synastry_report',
      fundingSource,
      isSynastryFreeTrial: sectionMode === 'trial_2',
      locale: parentLocale,
    });

    let generated: Awaited<ReturnType<typeof generateSynastryReportWithAi>>;
    try {
      if (sectionMode === 'trial_2') {
        const genTrial2 = dependencies.generateTrial2Report ?? generateSynastryTrial2WithAi;
        generated = await genTrial2({
          ast: generationAst,
          locale: parentLocale,
          executionPlan,
        });
      } else if (priorTrial2Row && priorTrial2Row.report_content) {
        const genBackfill = dependencies.generateBackfill3To5Report ?? generateSynastryBackfill3To5WithAi;
        generated = await genBackfill({
          ast: generationAst,
          priorTrialReport: parseStoredSynastryReport(priorTrial2Row.report_content),
          locale: parentLocale,
          executionPlan,
        });
      } else {
        generated = await dependencies.generateReport({
          ast: generationAst,
          locale: parentLocale,
          executionPlan,
        });
      }
    } catch (error) {
      const failure = classifyAiFailure(error);
      const backoffSeconds = computeRetryBackoffSeconds(attemptCount);
      try {
        await dependencies.repository.markReportRetryWait({
          artifactId,
          userId,
          leaseToken,
          leaseEpoch: claim.leaseEpoch,
          retryAfterSeconds: backoffSeconds,
          lastError: `${failure.cause}: ${failure.message}`.slice(0, 500),
        });
      } catch {
        // Secondary backoff-write error must never mask the recoverable 503 SYNASTRY_UNAVAILABLE response.
      }
      throw new SynastryUnavailableError('合盘深度报告暂未生成完成，请稍后重试', {
        cause: failure.cause,
        retryable: true,
        retryAfterMs: backoffSeconds * 1_000,
        generationId: artifactId,
        artifactId,
      });
    }

    const finalized = await withTranslatedRepoErrors(() =>
      dependencies.repository.finalizeReport({
        artifactId,
        userId,
        leaseToken,
        leaseEpoch: claim.leaseEpoch,
        factsSnapshot: generationAst,
        reportContent: generated.report,
        promptVersion: generated.promptVersion,
        modelUsed: generated.modelUsed,
      }),
    );

    const savedRow = await withTranslatedRepoErrors(() =>
      dependencies.repository.findReportById(userId, artifactId),
    );
    if (!finalized && (!savedRow || savedRow.status !== 'ready' || !savedRow.report_content)) {
      throw new SynastryUnavailableError('合盘报告落库租约已切换，请稍后刷新', {
        cause: 'LEASE_LOST',
        retryable: true,
        retryAfterMs: 1_500,
        generationId: artifactId,
        artifactId,
      });
    }
    if (!savedRow || savedRow.status !== 'ready' || !savedRow.report_content) {
      throw new SynastryUnavailableError('合盘报告保存尚未完成，请稍后重试', {
        cause: 'PERSISTENCE_INCOMPLETE',
        retryable: true,
        retryAfterMs: 1_500,
        generationId: artifactId,
        artifactId,
      });
    }

    return {
      response: await resolveReadyReportForLocale(
        dependencies,
        savedRow,
        ast,
        access,
        slotMeta,
        targetLocale,
      ),
      newlyGeneratedReady: true,
    };
  };

  if (fundingSource === 'credits') {
    const sku = priorTrial2Row ? 'synastry_backfill_3_to_5' : 'synastry_full_5';
    const { result } = await withReservedCredits({
      userId,
      sku,
      isMember,
      idempotencyKey: input.idempotency_key
        || `synastry_report:${userId}:${selfProfile.id}:${partnerProfile.id}:${context}:${sku}`,
      source: 'synastry_report',
      metadata: {
        self_profile_id: selfProfile.id,
        partner_profile_id: partnerProfile.id,
        context,
      },
      work: (reservation) => runReportResolve(reservation.reservation_id),
      shouldCommit: ({ newlyGeneratedReady }) => newlyGeneratedReady,
      resolveSourceId: ({ response }) => response.artifact_id,
    });
    return result.response;
  }

  const { response } = await runReportResolve(null);
  return response;
}

// ============================================================
// 3. Read-Only Report Poll / Lookup (`GET /api/v2/synastry/report`)
// ============================================================

async function getSynastryReportWithDependencies(
  dependencies: SynastryServiceDependencies,
  userId: string,
  input: GetSynastryReportInput,
): Promise<SynastryReportResponseDTO> {
  assertUserId(userId);
  const targetLocale = parseOptionalLocale(input.locale);
  const now = dependencies.now();
  const rawAccess = await dependencies.getAccess(userId);
  const access = withSynastryAccess(rawAccess);
  const isMember = isSynastryMember(access);

  // Mode 1: Poll by explicit generation_id
  if (input.generation_id && input.generation_id.trim()) {
    const generationId = assertUuid(input.generation_id, 'generation_id', 'INVALID_GENERATION_ID');
    const row = await withTranslatedRepoErrors(() =>
      dependencies.repository.findReportById(userId, generationId),
    );
    if (!row) {
      throw new NotFoundError('合盘报告生成记录不存在');
    }
    const slot = await withTranslatedRepoErrors(() =>
      dependencies.repository.findPartnerSlot(userId, row.partner_profile_id),
    );
    const slotMeta: SynastrySlotEntitlementMeta = {
      slotIndex: slot?.slot_index ?? 1,
      isFreeSlot: slot?.is_free_slot ?? true,
      firstUnlockedAsMember: Boolean(slot?.first_unlocked_as_member),
    };

    if (row.status === 'ready' && row.report_content) {
      return buildReadOnlyReadyReportResponse(
        dependencies,
        userId,
        row,
        access,
        slotMeta,
        targetLocale,
        now,
      );
    }

    return projectNonReadyReportRow(row, access, slotMeta, isMember, targetLocale, now);
  }

  // Mode 2: Cache lookup by (self_profile_id?, partner_profile_id, context?)
  if (!input.partner_profile_id || !input.partner_profile_id.trim()) {
    throw new ValidationError('查询合盘报告需要提供 generation_id 或 partner_profile_id', {
      code: 'VALIDATION_ERROR',
      cause: 'MISSING_LOOKUP_PARAMS',
      retryable: false,
    });
  }

  const context = parseContext(input.context);
  const { selfProfile, partnerProfile } = await resolveOwnedPair(
    dependencies,
    userId,
    input.self_profile_id,
    input.partner_profile_id,
  );
  const [selfChart, partnerChart, rows, slot] = await Promise.all([
    dependencies.hydrateChart(selfProfile),
    dependencies.hydrateChart(partnerProfile),
    withTranslatedRepoErrors(() =>
      dependencies.repository.listReportsForPairContext(
        userId,
        selfProfile.id,
        partnerProfile.id,
        context,
      ),
    ),
    withTranslatedRepoErrors(() =>
      dependencies.repository.findPartnerSlot(userId, partnerProfile.id),
    ),
  ]);

  const { ast } = dependencies.computeEngine({
    selfProfile,
    partnerProfile,
    selfChart,
    partnerChart,
    context,
    locale: targetLocale,
    now,
  });

  const slotMeta: SynastrySlotEntitlementMeta = {
    slotIndex: slot?.slot_index ?? 1,
    isFreeSlot: slot?.is_free_slot ?? true,
    firstUnlockedAsMember: Boolean(slot?.first_unlocked_as_member),
  };

  const exactRows = rows.filter((r) => r.input_hash === ast.input_hash);
  const exactFullReady = exactRows.find(
    (r) => r.status === 'ready' && r.report_content && r.section_mode !== 'trial_2',
  ) ?? null;
  const exactRow = exactFullReady
    ?? exactRows.find((r) => r.status === 'ready' && r.report_content)
    ?? exactRows[0]
    ?? null;
  if (exactRow && exactRow.status === 'ready' && exactRow.report_content) {
    return buildReadOnlyReadyReportResponse(
      dependencies,
      userId,
      exactRow,
      access,
      slotMeta,
      targetLocale,
      now,
    );
  }

  const activeGenerating = rows.find(
    (r) =>
      r.status === 'generating'
      && r.lease_expires_at !== null
      && Date.parse(r.lease_expires_at) > now.getTime(),
  ) ?? null;
  if (activeGenerating) {
    return projectNonReadyReportRow(activeGenerating, access, slotMeta, isMember, targetLocale, now);
  }

  if (exactRow && (exactRow.status === 'retry_wait' || exactRow.status === 'generating')) {
    return projectNonReadyReportRow(exactRow, access, slotMeta, isMember, targetLocale, now);
  }

  // Expired member reading a previously unlocked paid partner (2nd+ slot, or 1st slot originally unlocked while a member): serve latest READY report if present.
  const latestReady = rows.find((r) => r.status === 'ready' && r.report_content !== null) ?? null;
  if (latestReady && !isMember && (!slotMeta.isFreeSlot || Boolean(slotMeta.firstUnlockedAsMember))) {
    return buildReadOnlyReadyReportResponse(
      dependencies,
      userId,
      latestReady,
      access,
      slotMeta,
      targetLocale,
      now,
    );
  }

  return buildPendingOrAsyncReportResponse({
    status: 'pending',
    artifactId: null,
    pairKey: ast.pair_key,
    context,
    inputHash: ast.input_hash,
    pollAfterMs: null,
    retryAfterMs: null,
    nextAction: null,
    contentLocale: targetLocale,
    sourceLocale: targetLocale,
    access,
    slotMeta,
    isMember,
  });
}

// ============================================================
// 4. Resolve Active Monthly Window (`POST /api/v2/synastry/monthly/resolve`)
// ============================================================

async function resolveSynastryMonthlyWithDependencies(
  dependencies: SynastryServiceDependencies,
  userId: string,
  input: SynastryMonthlyResolveRequestDTO,
): Promise<SynastryMonthlyResponseDTO> {
  assertUserId(userId);
  const context = parseContext(input.context);
  const targetLocale = parseOptionalLocale(input.locale);
  const explicitLiuyueKey = validateOptionalLiuyueKey(input.liuyue_key);
  const now = dependencies.now();

  const { selfProfile, partnerProfile } = await resolveOwnedPair(
    dependencies,
    userId,
    input.self_profile_id,
    input.partner_profile_id,
  );

  const [rawAccess, selfChart, partnerChart] = await Promise.all([
    dependencies.getAccess(userId),
    dependencies.hydrateChart(selfProfile),
    dependencies.hydrateChart(partnerProfile),
  ]);
  const access = withSynastryAccess(rawAccess);

  const { ast } = dependencies.computeEngine({
    selfProfile,
    partnerProfile,
    selfChart,
    partnerChart,
    context,
    locale: targetLocale,
    now,
    liuyueKey: explicitLiuyueKey,
  });
  const liuyueKey = ast.timing.active_month_timing.liuyue_key;

  if (!dependencies.generationEnabled()) {
    const existingReady = await withTranslatedRepoErrors(() =>
      dependencies.repository.findLatestReadyMonthlyWindow(
        userId,
        selfProfile.id,
        partnerProfile.id,
        context,
        liuyueKey,
      ),
    );
    if (existingReady && existingReady.status === 'ready' && existingReady.monthly_content) {
      return buildReadOnlyReadyMonthlyResponse(
        dependencies,
        userId,
        existingReady,
        access,
        targetLocale,
        now,
      );
    }
    throw new SynastryUnavailableError('合盘流月引动生成服务暂时关闭，请稍后再试', {
      cause: 'GENERATION_DISABLED',
      retryable: false,
    });
  }

  const claim = await withTranslatedRepoErrors(() =>
    dependencies.repository.claimMonthlyWindow({
      userId,
      selfProfileId: selfProfile.id,
      partnerProfileId: partnerProfile.id,
      context,
      liuyueKey,
      inputHash: ast.input_hash,
      engineVersion: SYNASTRY_ENGINE_VERSION,
      sourceLocale: targetLocale,
      factsSnapshot: ast.timing.active_month_timing,
      allowSandbox: dependencies.allowSandbox(userId),
    }),
  );

  if (claim.outcome === 'membership_required') {
    throw new SynastryMembershipRequiredError(
      downgradeAccessToFree(access),
      'SYNASTRY_SECOND_PARTNER_LOCKED',
    );
  }

  if (claim.outcome === 'ready' || claim.outcome === 'ready_expired_member') {
    const readyRow = claim.artifactId
      ? await withTranslatedRepoErrors(() =>
          dependencies.repository.findMonthlyWindowById(userId, claim.artifactId!),
        )
      : await withTranslatedRepoErrors(() =>
          dependencies.repository.findLatestReadyMonthlyWindow(
            userId,
            selfProfile.id,
            partnerProfile.id,
            context,
            liuyueKey,
          ),
        );
    if (!readyRow || readyRow.status !== 'ready' || !readyRow.monthly_content) {
      throw new SynastryUnavailableError('合盘流月引动读取未完成，请重试', {
        cause: 'PERSISTENCE_INCOMPLETE',
        retryable: true,
        retryAfterMs: 1_500,
        generationId: claim.artifactId ?? undefined,
        artifactId: claim.artifactId ?? undefined,
      });
    }
    return resolveReadyMonthlyForLocale(dependencies, readyRow, ast, access, targetLocale);
  }

  if (claim.outcome === 'join') {
    return {
      status: 'generating',
      generation_id: claim.artifactId,
      artifact_id: claim.artifactId,
      liuyue_key: liuyueKey,
      poll_after_ms: DEFAULT_POLL_AFTER_MS,
      retry_after_ms: null,
      next_action: 'poll',
      content_locale: targetLocale,
      source_locale: targetLocale,
      access,
      monthly: null,
    };
  }

  if (claim.outcome === 'wait') {
    const waitMs = retryDelayMs(claim.nextRetryAt, dependencies.now(), 15_000);
    return {
      status: 'retry_wait',
      generation_id: claim.artifactId,
      artifact_id: claim.artifactId,
      liuyue_key: liuyueKey,
      poll_after_ms: null,
      retry_after_ms: waitMs,
      next_action: 'resume_post',
      content_locale: targetLocale,
      source_locale: targetLocale,
      access,
      monthly: null,
    };
  }

  if (claim.outcome === 'busy') {
    throw new SynastryRateLimitError('当前合盘流月推演人数较多，请稍后再试', {
      cause: 'GENERATION_BUSY',
      retryAfterMs: randomInt(5_000, 12_001),
      access,
    });
  }

  const artifactId = requiredId(claim.artifactId, 'artifactId');
  const leaseToken = requiredId(claim.leaseToken, 'leaseToken');
  const existingRow = claim.outcome === 'owner_takeover'
    ? await withTranslatedRepoErrors(() =>
        dependencies.repository.findMonthlyWindowById(userId, artifactId),
      )
    : null;
  const parentLocale = existingRow
    ? normalizeStoredLocale(existingRow.source_locale)
    : targetLocale;
  const attemptCount = existingRow ? existingRow.attempt_count : 1;

  const generationAst = parentLocale === ast.locale
    ? ast
    : dependencies.computeEngine({
        selfProfile,
        partnerProfile,
        selfChart,
        partnerChart,
        context,
        locale: parentLocale,
        now,
        liuyueKey: explicitLiuyueKey,
      }).ast;

  let generated: Awaited<ReturnType<typeof generateSynastryMonthlyWithAi>>;
  try {
    const executionPlan = resolveAiExecutionPlan({
      isMember: true,
      module: 'synastry_monthly',
      locale: parentLocale,
    });
    generated = await dependencies.generateMonthly({
      ast: generationAst,
      locale: parentLocale,
      executionPlan,
    });
  } catch (error) {
    const failure = classifyAiFailure(error);
    const backoffSeconds = computeRetryBackoffSeconds(attemptCount);
    try {
      await dependencies.repository.markMonthlyWindowRetryWait({
        artifactId,
        userId,
        leaseToken,
        leaseEpoch: claim.leaseEpoch,
        retryAfterSeconds: backoffSeconds,
        lastError: `${failure.cause}: ${failure.message}`.slice(0, 500),
      });
    } catch {
      // Secondary backoff-write error must never mask the recoverable 503 SYNASTRY_UNAVAILABLE response.
    }
    throw new SynastryUnavailableError('合盘当期流月引动暂未生成完成，请稍后重试', {
      cause: failure.cause,
      retryable: true,
      retryAfterMs: backoffSeconds * 1_000,
      generationId: artifactId,
      artifactId,
    });
  }

  const finalized = await withTranslatedRepoErrors(() =>
    dependencies.repository.finalizeMonthlyWindow({
      artifactId,
      userId,
      leaseToken,
      leaseEpoch: claim.leaseEpoch,
      factsSnapshot: generationAst.timing.active_month_timing,
      monthlyContent: generated.monthly,
      promptVersion: generated.promptVersion,
      modelUsed: generated.modelUsed,
    }),
  );

  const savedRow = await withTranslatedRepoErrors(() =>
    dependencies.repository.findMonthlyWindowById(userId, artifactId),
  );
  if (!finalized && (!savedRow || savedRow.status !== 'ready' || !savedRow.monthly_content)) {
    throw new SynastryUnavailableError('合盘流月落库租约已切换，请稍后刷新', {
      cause: 'LEASE_LOST',
      retryable: true,
      retryAfterMs: 1_500,
      generationId: artifactId,
      artifactId,
    });
  }
  if (!savedRow || savedRow.status !== 'ready' || !savedRow.monthly_content) {
    throw new SynastryUnavailableError('合盘流月保存尚未完成，请稍后重试', {
      cause: 'PERSISTENCE_INCOMPLETE',
      retryable: true,
      retryAfterMs: 1_500,
      generationId: artifactId,
      artifactId,
    });
  }

  return resolveReadyMonthlyForLocale(dependencies, savedRow, ast, access, targetLocale);
}

// ============================================================
// 5. Read-Only Monthly Poll / Lookup (`GET /api/v2/synastry/monthly`)
// ============================================================

async function getSynastryMonthlyWithDependencies(
  dependencies: SynastryServiceDependencies,
  userId: string,
  input: GetSynastryMonthlyInput,
): Promise<SynastryMonthlyResponseDTO> {
  assertUserId(userId);
  const targetLocale = parseOptionalLocale(input.locale);
  const explicitLiuyueKey = validateOptionalLiuyueKey(input.liuyue_key);
  const now = dependencies.now();
  const rawAccess = await dependencies.getAccess(userId);
  const access = withSynastryAccess(rawAccess);

  if (input.generation_id && input.generation_id.trim()) {
    const generationId = assertUuid(input.generation_id, 'generation_id', 'INVALID_GENERATION_ID');
    const row = await withTranslatedRepoErrors(() =>
      dependencies.repository.findMonthlyWindowById(userId, generationId),
    );
    if (!row) {
      throw new NotFoundError('合盘流月引动生成记录不存在');
    }
    if (row.status === 'ready' && row.monthly_content) {
      return buildReadOnlyReadyMonthlyResponse(dependencies, userId, row, access, targetLocale, now);
    }
    return projectNonReadyMonthlyRow(row, access, targetLocale, now);
  }

  if (!input.partner_profile_id || !input.partner_profile_id.trim()) {
    throw new ValidationError('查询合盘流月引动需要提供 generation_id 或 partner_profile_id', {
      code: 'VALIDATION_ERROR',
      cause: 'MISSING_LOOKUP_PARAMS',
      retryable: false,
    });
  }

  const context = parseContext(input.context);
  const { selfProfile, partnerProfile } = await resolveOwnedPair(
    dependencies,
    userId,
    input.self_profile_id,
    input.partner_profile_id,
  );
  const [selfChart, partnerChart] = await Promise.all([
    dependencies.hydrateChart(selfProfile),
    dependencies.hydrateChart(partnerProfile),
  ]);

  const { ast } = dependencies.computeEngine({
    selfProfile,
    partnerProfile,
    selfChart,
    partnerChart,
    context,
    locale: targetLocale,
    now,
    liuyueKey: explicitLiuyueKey,
  });
  const liuyueKey = ast.timing.active_month_timing.liuyue_key;

  const rows = await withTranslatedRepoErrors(() =>
    dependencies.repository.listMonthlyWindowsForPairMonth(
      userId,
      selfProfile.id,
      partnerProfile.id,
      context,
      liuyueKey,
    ),
  );

  const exactRow = rows.find((r) => r.input_hash === ast.input_hash) ?? null;
  if (exactRow && exactRow.status === 'ready' && exactRow.monthly_content) {
    return buildReadOnlyReadyMonthlyResponse(
      dependencies,
      userId,
      exactRow,
      access,
      targetLocale,
      now,
    );
  }

  const activeGenerating = rows.find(
    (r) =>
      r.status === 'generating'
      && r.lease_expires_at !== null
      && Date.parse(r.lease_expires_at) > now.getTime(),
  ) ?? null;
  if (activeGenerating) {
    return projectNonReadyMonthlyRow(activeGenerating, access, targetLocale, now);
  }

  if (exactRow && (exactRow.status === 'retry_wait' || exactRow.status === 'generating')) {
    return projectNonReadyMonthlyRow(exactRow, access, targetLocale, now);
  }

  return {
    status: 'pending',
    generation_id: null,
    artifact_id: null,
    liuyue_key: liuyueKey,
    poll_after_ms: null,
    retry_after_ms: null,
    next_action: null,
    content_locale: targetLocale,
    source_locale: targetLocale,
    access,
    monthly: null,
  };
}

// ============================================================
// 6. Idempotent Relational Follow-Up (`POST /api/v2/synastry/follow-ups`)
// ============================================================

async function createSynastryFollowUpWithDependencies(
  dependencies: SynastryServiceDependencies,
  userId: string,
  input: SynastryFollowUpCreateRequestDTO,
): Promise<SynastryFollowUpResolveResponseDTO> {
  assertUserId(userId);
  const context = parseContext(input.context);
  const targetLocale = parseOptionalLocale(input.locale);
  const clientRequestId = assertUuid(
    input.client_request_id,
    'client_request_id',
    'INVALID_CLIENT_REQUEST_ID',
  );
  const question = validateFollowUpQuestion(input.question);
  const reportId = input.report_id
    ? assertUuid(input.report_id, 'report_id', 'INVALID_ID')
    : null;
  const parentFollowUpId = input.parent_follow_up_id
    ? assertUuid(input.parent_follow_up_id, 'parent_follow_up_id', 'INVALID_ID')
    : null;
  const suggestedIndex = parseSuggestedIndex(input.suggested_index);
  const now = dependencies.now();

  const { selfProfile, partnerProfile } = await resolveOwnedPair(
    dependencies,
    userId,
    input.self_profile_id,
    input.partner_profile_id,
  );

  // Guard strict client_request_id idempotency before calling claim RPC.
  const existingByClientReq = await withTranslatedRepoErrors(() =>
    dependencies.repository.findFollowUpByClientRequestId(userId, clientRequestId),
  );
  if (
    existingByClientReq
    && (
      existingByClientReq.self_profile_id !== selfProfile.id
      || existingByClientReq.partner_profile_id !== partnerProfile.id
      || existingByClientReq.context !== context
      || existingByClientReq.question.trim() !== question
    )
  ) {
    throw new SynastryIdempotencyConflictError();
  }

  const [rawAccess, selfChart, partnerChart] = await Promise.all([
    dependencies.getAccess(userId),
    dependencies.hydrateChart(selfProfile),
    dependencies.hydrateChart(partnerProfile),
  ]);
  const access = withSynastryAccess(rawAccess);
  const isMember = isSynastryMember(access);

  const { ast } = dependencies.computeEngine({
    selfProfile,
    partnerProfile,
    selfChart,
    partnerChart,
    context,
    locale: targetLocale,
    now,
  });

  if (!dependencies.generationEnabled()) {
    if (existingByClientReq && existingByClientReq.status === 'ready' && existingByClientReq.answer_content) {
      const quota = await withTranslatedRepoErrors(() =>
        dependencies.repository.getFollowUpQuotaUsage(
          userId,
          isMember,
          access.synastry_free_follow_up_limit,
          now,
        ),
      );
      return buildReadOnlyReadyFollowUpResponse(
        dependencies,
        userId,
        existingByClientReq,
        quota,
        access,
        targetLocale,
        now,
      );
    }
    throw new SynastryUnavailableError('合盘关系追问服务暂时关闭，请稍后再试', {
      cause: 'GENERATION_DISABLED',
      retryable: false,
    });
  }

  // Link to the latest READY report if client did not supply an explicit report_id.
  let effectiveReportId = reportId;
  let linkedReportRow: SynastryReportRow | null = null;
  if (effectiveReportId) {
    linkedReportRow = await withTranslatedRepoErrors(() =>
      dependencies.repository.findReportById(userId, effectiveReportId!),
    );
    if (
      !linkedReportRow
      || linkedReportRow.self_profile_id !== selfProfile.id
      || linkedReportRow.partner_profile_id !== partnerProfile.id
      || linkedReportRow.context !== context
    ) {
      throw new NotFoundError('关联的合盘报告不存在或不属于当前合盘关系');
    }
  } else {
    linkedReportRow = await withTranslatedRepoErrors(() =>
      dependencies.repository.findLatestReadyReport(
        userId,
        selfProfile.id,
        partnerProfile.id,
        context,
      ),
    );
    effectiveReportId = linkedReportRow?.id ?? null;
  }

  const fundingSource: 'quota' | 'credits' = input.payment_mode === 'credits' ? 'credits' : 'quota';

  const runFollowUpResolve = async (
    creditReservationId: string | null,
  ): Promise<{ response: SynastryFollowUpResolveResponseDTO; newlyGeneratedReady: boolean }> => {
    const claim = await withTranslatedRepoErrors(() =>
      dependencies.repository.claimFollowUp({
        userId,
        selfProfileId: selfProfile.id,
        partnerProfileId: partnerProfile.id,
        context,
        clientRequestId,
        question,
        reportId: effectiveReportId,
        parentFollowUpId,
        suggestedIndex,
        sourceLocale: targetLocale,
        allowSandbox: dependencies.allowSandbox(userId),
        freeLimit: access.synastry_free_follow_up_limit ?? SYNASTRY_FREE_FOLLOW_UP_LIMIT,
        memberDailyLimit: MEMBER_MONTHLY_FOLLOW_UP_LIMIT,
        fundingSource,
        creditReservationId,
      }),
    );

    if (claim.outcome === 'membership_required') {
      throw new SynastryMembershipRequiredError(
        downgradeAccessToFree(access),
        claim.gateReason || 'SYNASTRY_FOLLOW_UP_LIMIT_REACHED',
        undefined,
        buildCreditOffer('synastry_follow_up', false, access.credits?.available_balance ?? 0),
      );
    }

    if (claim.outcome === 'rate_limited') {
      throw new SynastryRateLimitError('近 30 天关系追问会员额度（10 次）已用完，可使用知之筹继续提问', {
        cause: claim.gateReason || 'SYNASTRY_FOLLOW_UP_MONTHLY_LIMIT',
        retryAfterMs: 60_000,
        access,
        creditOffer: buildCreditOffer('synastry_follow_up', isMember, access.credits?.available_balance ?? 0),
      });
    }

    if (claim.outcome === 'busy') {
      throw new SynastryRateLimitError('当前合盘追问请求较多，请稍后再试', {
        cause: claim.gateReason || 'GENERATION_BUSY',
        retryAfterMs: randomInt(5_000, 12_001),
        access,
      });
    }

    if (claim.outcome === 'ready') {
      const readyRow = claim.followUpId
        ? await withTranslatedRepoErrors(() =>
            dependencies.repository.findFollowUpById(userId, claim.followUpId!),
          )
        : existingByClientReq;
      if (!readyRow || readyRow.status !== 'ready' || !readyRow.answer_content) {
        throw new SynastryUnavailableError('合盘追问读取未完成，请重试', {
          cause: 'PERSISTENCE_INCOMPLETE',
          retryable: true,
          retryAfterMs: 1_500,
          generationId: claim.followUpId ?? undefined,
        });
      }
      return {
        response: await resolveReadyFollowUpForLocale(
          dependencies,
          readyRow,
          ast,
          claim.quota,
          access,
          targetLocale,
        ),
        newlyGeneratedReady: false,
      };
    }

    if (claim.outcome === 'join') {
      return {
        response: {
          status: 'generating',
          generation_id: requiredId(claim.followUpId, 'followUpId'),
          retry_after_ms: DEFAULT_POLL_AFTER_MS,
          next_action: 'poll',
          follow_up_quota: claim.quota,
          access,
          follow_up: null,
        },
        newlyGeneratedReady: false,
      };
    }

    if (claim.outcome === 'wait') {
      return {
        response: {
          status: 'retry_wait',
          generation_id: requiredId(claim.followUpId, 'followUpId'),
          retry_after_ms: retryDelayMs(claim.nextRetryAt, dependencies.now(), 15_000),
          next_action: 'resume_post',
          follow_up_quota: claim.quota,
          access,
          follow_up: null,
        },
        newlyGeneratedReady: false,
      };
    }

    // Owner or owner_takeover: generate relational follow-up answer
    const followUpId = requiredId(claim.followUpId, 'followUpId');
    const leaseToken = requiredId(claim.leaseToken, 'leaseToken');
    const existingRow = claim.outcome === 'owner_takeover'
      ? await withTranslatedRepoErrors(() =>
          dependencies.repository.findFollowUpById(userId, followUpId),
        )
      : null;
    const parentLocale = existingRow
      ? normalizeStoredLocale(existingRow.source_locale)
      : targetLocale;
    const attemptCount = existingRow ? existingRow.attempt_count : 1;

    const generationAst = parentLocale === ast.locale
      ? ast
      : dependencies.computeEngine({
          selfProfile,
          partnerProfile,
          selfChart,
          partnerChart,
          context,
          locale: parentLocale,
          now,
        }).ast;

    const recentRows = await withTranslatedRepoErrors(() =>
      dependencies.repository.listRecentReadyFollowUpsForMemory(
        userId,
        selfProfile.id,
        partnerProfile.id,
        context,
        6,
      ),
    );
    const priorFollowUps: SynastryPriorFollowUpMemory[] = recentRows
      .filter((row) => row.id !== followUpId && row.answer_content)
      .map((row) => ({
        question: row.question,
        direct_answer: row.answer_content!.direct_answer,
        action_tip: row.answer_content!.action_tip,
      }));

    const reportSummary = summarizeSynastryReportForFollowUp(linkedReportRow?.report_content);
    const executionPlan = resolveAiExecutionPlan({
      isMember,
      module: 'synastry_follow_up',
      fundingSource,
      locale: parentLocale,
    });

    let generated: Awaited<ReturnType<typeof generateSynastryFollowUpWithAi>>;
    try {
      generated = await dependencies.generateFollowUp({
        ast: generationAst,
        question,
        reportSummary,
        priorFollowUps,
        locale: parentLocale,
        executionPlan,
      });
    } catch (error) {
      const failure = classifyAiFailure(error);
      const backoffSeconds = computeRetryBackoffSeconds(attemptCount);
      try {
        await dependencies.repository.markFollowUpRetryWait({
          followUpId,
          userId,
          leaseToken,
          leaseEpoch: claim.leaseEpoch,
          retryAfterSeconds: backoffSeconds,
          lastError: `${failure.cause}: ${failure.message}`.slice(0, 500),
        });
      } catch {
        // Secondary backoff-write error must never mask the recoverable 503 SYNASTRY_UNAVAILABLE response.
      }
      throw new SynastryUnavailableError('关系追问暂未生成完成，请稍后重试', {
        cause: failure.cause,
        retryable: true,
        retryAfterMs: backoffSeconds * 1_000,
        generationId: followUpId,
      });
    }

    const finalized = await withTranslatedRepoErrors(() =>
      dependencies.repository.finalizeFollowUp({
        followUpId,
        userId,
        leaseToken,
        leaseEpoch: claim.leaseEpoch,
        answerContent: generated.answer,
        promptVersion: generated.promptVersion,
        modelUsed: generated.modelUsed,
      }),
    );

    const savedRow = await withTranslatedRepoErrors(() =>
      dependencies.repository.findFollowUpById(userId, followUpId),
    );
    if (!finalized && (!savedRow || savedRow.status !== 'ready' || !savedRow.answer_content)) {
      throw new SynastryUnavailableError('合盘追问落库租约已切换，请稍后刷新', {
        cause: 'LEASE_LOST',
        retryable: true,
        retryAfterMs: 1_500,
        generationId: followUpId,
      });
    }
    if (!savedRow || savedRow.status !== 'ready' || !savedRow.answer_content) {
      throw new SynastryUnavailableError('合盘追问保存尚未完成，请稍后重试', {
        cause: 'PERSISTENCE_INCOMPLETE',
        retryable: true,
        retryAfterMs: 1_500,
        generationId: followUpId,
      });
    }

    return {
      response: await resolveReadyFollowUpForLocale(
        dependencies,
        savedRow,
        ast,
        claim.quota,
        access,
        targetLocale,
      ),
      newlyGeneratedReady: true,
    };
  };

  if (fundingSource === 'credits') {
    const { result } = await withReservedCredits({
      userId,
      sku: 'synastry_follow_up',
      isMember,
      idempotencyKey: input.idempotency_key || `synastry_fu:${clientRequestId}`,
      source: 'synastry_follow_up',
      metadata: {
        client_request_id: clientRequestId,
        partner_profile_id: partnerProfile.id,
        context,
      },
      work: (reservation) => runFollowUpResolve(reservation.reservation_id),
      shouldCommit: ({ newlyGeneratedReady }) => newlyGeneratedReady,
      resolveSourceId: ({ response }) => response.generation_id,
    });
    return result.response;
  }

  const { response } = await runFollowUpResolve(null);
  return response;
}

// ============================================================
// 7. Read-Only Follow-Up Poll & Thread List (`GET /api/v2/synastry/follow-ups`)
// ============================================================

async function pollSynastryFollowUpWithDependencies(
  dependencies: SynastryServiceDependencies,
  userId: string,
  input: PollSynastryFollowUpInput,
): Promise<SynastryFollowUpResolveResponseDTO> {
  assertUserId(userId);
  const generationId = assertUuid(input.generation_id, 'generation_id', 'INVALID_GENERATION_ID');
  const targetLocale = parseOptionalLocale(input.locale);
  const now = dependencies.now();

  const [row, rawAccess] = await Promise.all([
    withTranslatedRepoErrors(() => dependencies.repository.findFollowUpById(userId, generationId)),
    dependencies.getAccess(userId),
  ]);

  if (!row) {
    throw new NotFoundError('合盘追问记录不存在');
  }

  const access = withSynastryAccess(rawAccess);
  const isMember = isSynastryMember(access);
  const quota = await withTranslatedRepoErrors(() =>
    dependencies.repository.getFollowUpQuotaUsage(
      userId,
      isMember,
      access.synastry_free_follow_up_limit,
      now,
    ),
  );

  if (row.status === 'ready' && row.answer_content) {
    return buildReadOnlyReadyFollowUpResponse(
      dependencies,
      userId,
      row,
      quota,
      access,
      targetLocale,
      now,
    );
  }

  if (
    row.status === 'generating'
    && row.lease_expires_at
    && Date.parse(row.lease_expires_at) > now.getTime()
  ) {
    return {
      status: 'generating',
      generation_id: row.id,
      retry_after_ms: DEFAULT_POLL_AFTER_MS,
      next_action: 'poll',
      follow_up_quota: quota,
      access,
      follow_up: null,
    };
  }

  return {
    status: 'retry_wait',
    generation_id: row.id,
    retry_after_ms: retryDelayMs(row.next_retry_at, now, 1_000),
    next_action: 'resume_post',
    follow_up_quota: quota,
    access,
    follow_up: null,
  };
}

async function listSynastryFollowUpsWithDependencies(
  dependencies: SynastryServiceDependencies,
  userId: string,
  input: ListSynastryFollowUpsInput,
): Promise<SynastryFollowUpListResponseDTO> {
  assertUserId(userId);
  const context = parseContext(input.context);
  const targetLocale = parseOptionalLocale(input.locale);
  const limit = parseFollowUpLimit(input.limit);
  const now = dependencies.now();

  const { selfProfile, partnerProfile } = await resolveOwnedPair(
    dependencies,
    userId,
    input.self_profile_id,
    input.partner_profile_id,
  );

  const [rawAccess, rows] = await Promise.all([
    dependencies.getAccess(userId),
    withTranslatedRepoErrors(() =>
      dependencies.repository.listReadyFollowUps(
        userId,
        selfProfile.id,
        partnerProfile.id,
        context,
        { limit, ascending: true },
      ),
    ),
  ]);
  const access = withSynastryAccess(rawAccess);
  const isMember = isSynastryMember(access);
  const quota = await withTranslatedRepoErrors(() =>
    dependencies.repository.getFollowUpQuotaUsage(
      userId,
      isMember,
      access.synastry_free_follow_up_limit,
      now,
    ),
  );

  const items: SynastryFollowUpItemDTO[] = [];
  for (const row of rows) {
    if (!row.answer_content) continue;
    const sourceLocale = normalizeStoredLocale(row.source_locale);
    let answer = parseStoredSynastryFollowUp(row.answer_content);
    let contentLocale: SupportedLocale = sourceLocale;

    if (sourceLocale !== targetLocale) {
      const rendition = await dependencies.renditions.findByTarget(
        userId,
        'synastry_follow_up',
        row.id,
        targetLocale,
      );
      if (rendition?.status === 'ready' && rendition.payload_json) {
        try {
          answer = parseStoredSynastryFollowUp(rendition.payload_json);
          contentLocale = targetLocale;
        } catch {
          // Keep canonical source answer when stored rendition payload is malformed.
        }
      }
    }

    items.push(formatFollowUpItemDTO(row, answer, contentLocale, sourceLocale));
  }

  return {
    pair_key: `${selfProfile.id}:${partnerProfile.id}`,
    context,
    follow_up_quota: quota,
    items,
    access,
  };
}

// ============================================================
// Bilingual Rendition & Entitlement Projection Helpers
// ============================================================

async function buildReadOnlyReadyReportResponse(
  dependencies: SynastryServiceDependencies,
  userId: string,
  row: SynastryReportRow,
  access: SynastryContentAccess,
  slotMeta: SynastrySlotEntitlementMeta,
  targetLocale: SupportedLocale,
  now: Date,
): Promise<SynastryReportResponseDTO> {
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  const sourceReport = parseStoredSynastryReport(row.report_content);
  const isMember = isSynastryMember(access);

  if (sourceLocale !== targetLocale) {
    const rendition = await dependencies.renditions.findByTarget(
      userId,
      'synastry_report',
      row.id,
      targetLocale,
    );
    if (rendition?.status === 'ready' && rendition.payload_json) {
      try {
        const renderedReport = parseStoredSynastryReport(rendition.payload_json);
        return formatReadyReportResponseDTO(
          row,
          renderedReport,
          access,
          slotMeta,
          isMember,
          targetLocale,
          sourceLocale,
        );
      } catch {
        // Fall through to canonical source report.
      }
    }
    if (
      rendition?.status === 'generating'
      && rendition.lease_expires_at
      && Date.parse(rendition.lease_expires_at) > now.getTime()
    ) {
      return buildPendingOrAsyncReportResponse({
        status: 'generating',
        artifactId: row.id,
        pairKey: `${row.self_profile_id}:${row.partner_profile_id}`,
        context: row.context,
        inputHash: row.input_hash,
        pollAfterMs: DEFAULT_POLL_AFTER_MS,
        retryAfterMs: null,
        nextAction: 'poll',
        contentLocale: sourceLocale,
        sourceLocale,
        access,
        slotMeta,
        isMember,
      });
    }
  }

  return formatReadyReportResponseDTO(
    row,
    sourceReport,
    access,
    slotMeta,
    isMember,
    sourceLocale,
    sourceLocale,
  );
}

async function resolveReadyReportForLocale(
  dependencies: SynastryServiceDependencies,
  row: SynastryReportRow,
  ast: SynastryFactsAST,
  access: SynastryContentAccess,
  slotMeta: SynastrySlotEntitlementMeta,
  targetLocale: SupportedLocale,
): Promise<SynastryReportResponseDTO> {
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  const sourceReport = parseStoredSynastryReport(row.report_content);
  const isMember = isSynastryMember(access);

  if (sourceLocale === targetLocale) {
    return formatReadyReportResponseDTO(
      row,
      sourceReport,
      access,
      slotMeta,
      isMember,
      sourceLocale,
      sourceLocale,
    );
  }

  const rClaim = await dependencies.renditions.claim({
    userId: row.user_id,
    sourceKind: 'synastry_report',
    sourceId: row.id,
    sourceLocale,
    targetLocale,
    allowSandbox: dependencies.allowSandbox(row.user_id),
  });

  if (rClaim.outcome === 'ready') {
    const existing = await dependencies.renditions.findByTarget(
      row.user_id,
      'synastry_report',
      row.id,
      targetLocale,
    );
    if (existing?.status === 'ready' && existing.payload_json) {
      try {
        const rendered = parseStoredSynastryReport(existing.payload_json);
        return formatReadyReportResponseDTO(
          row,
          rendered,
          access,
          slotMeta,
          isMember,
          targetLocale,
          sourceLocale,
        );
      } catch {
        // Fallback to canonical source report below.
      }
    }
  }

  if (rClaim.outcome === 'join') {
    return buildPendingOrAsyncReportResponse({
      status: 'generating',
      artifactId: row.id,
      pairKey: `${row.self_profile_id}:${row.partner_profile_id}`,
      context: row.context,
      inputHash: row.input_hash,
      pollAfterMs: DEFAULT_POLL_AFTER_MS,
      retryAfterMs: null,
      nextAction: 'poll',
      contentLocale: sourceLocale,
      sourceLocale,
      access,
      slotMeta,
      isMember,
    });
  }

  if (
    rClaim.outcome === 'wait'
    || rClaim.outcome === 'busy'
    || rClaim.outcome === 'failed'
    || rClaim.outcome === 'daily_limit'
  ) {
    return formatReadyReportResponseDTO(
      row,
      sourceReport,
      access,
      slotMeta,
      isMember,
      sourceLocale,
      sourceLocale,
    );
  }

  const renditionId = requiredId(rClaim.renditionId, 'renditionId');
  const leaseToken = requiredId(rClaim.leaseToken, 'renditionLeaseToken');

  try {
    const rendered = await dependencies.renderReport({
      sourceReport,
      ast,
      sourceLocale,
      targetLocale,
    });

    await dependencies.renditions.finalize({
      renditionId,
      userId: row.user_id,
      leaseToken,
      leaseEpoch: rClaim.leaseEpoch,
      payload: rendered.report as unknown as Record<string, unknown>,
      promptVersion: rendered.promptVersion || SYNASTRY_RENDITION_PROMPT_VERSION,
      outputSchemaVersion: rendered.outputSchemaVersion || SYNASTRY_REPORT_SCHEMA_VERSION,
      modelId: rendered.modelId,
      metrics: rendered.metrics,
    });

    return formatReadyReportResponseDTO(
      row,
      rendered.report,
      access,
      slotMeta,
      isMember,
      targetLocale,
      sourceLocale,
    );
  } catch (error) {
    const failure = classifyAiFailure(error);
    try {
      await dependencies.renditions.markRetryWait({
        renditionId,
        userId: row.user_id,
        leaseToken,
        leaseEpoch: rClaim.leaseEpoch,
        retryAfterSeconds: 45,
        errorCode: failure.cause,
      });
    } catch {
      // Preserve canonical source-locale report fallback even if rendition backoff write fails.
    }
    return formatReadyReportResponseDTO(
      row,
      sourceReport,
      access,
      slotMeta,
      isMember,
      sourceLocale,
      sourceLocale,
    );
  }
}

function formatReadyReportResponseDTO(
  row: SynastryReportRow,
  fullReport: SynastryReportContentDTO,
  access: SynastryContentAccess,
  slotMeta: SynastrySlotEntitlementMeta,
  isMember: boolean,
  contentLocale: SupportedLocale,
  sourceLocale: SupportedLocale,
): SynastryReportResponseDTO {
  // Paid-member unlocked READY reports (2nd+ partner slots, or 1st slot originally unlocked under active membership)
  // preserve full 5-section readback after membership expiry while continuing to strip sections 4–5 for free 1st-partner users.
  const projected = projectSynastryReportForEntitlement(fullReport, {
    unlockAll: isMember || !slotMeta.isFreeSlot || Boolean(slotMeta.firstUnlockedAsMember),
    context: row.context,
    locale: contentLocale,
    sectionMode: row.section_mode,
  });

  const entitlement: SynastryReportEntitlementDTO = {
    partner_slot_index: slotMeta.slotIndex,
    is_free_partner_slot: slotMeta.isFreeSlot,
    total_sections: projected.total_sections,
    unlocked_sections: projected.unlocked_sections,
    has_locked_sections: projected.has_locked_sections,
    locked_section_titles: projected.locked_section_titles,
    unlock_cta_label: projected.unlock_cta_label,
  };

  return {
    status: 'ready',
    generation_id: row.id,
    artifact_id: row.id,
    pair_key: `${row.self_profile_id}:${row.partner_profile_id}`,
    context: row.context,
    input_hash: row.input_hash,
    poll_after_ms: null,
    retry_after_ms: null,
    next_action: null,
    content_locale: contentLocale,
    source_locale: sourceLocale,
    section_mode: row.section_mode ?? (projected.has_locked_sections ? 'trial_2' : 'full_5'),
    access,
    entitlement,
    report: projected.report,
  };
}

function buildPendingOrAsyncReportResponse(params: {
  status: 'pending' | 'generating' | 'retry_wait';
  artifactId: string | null;
  pairKey: string;
  context: SynastryContext;
  inputHash: string;
  pollAfterMs: number | null;
  retryAfterMs: number | null;
  nextAction: 'poll' | 'resume_post' | null;
  contentLocale: SupportedLocale;
  sourceLocale: SupportedLocale;
  access: SynastryContentAccess;
  slotMeta: SynastrySlotEntitlementMeta;
  isMember: boolean;
  sectionMode?: SynastryReportSectionMode;
}): SynastryReportResponseDTO {
  const isTrial2Pending = params.sectionMode === 'trial_2' || (!params.isMember && !params.sectionMode);
  const lockedTitles = !isTrial2Pending
    ? []
    : [
        getSynastrySectionMeta('sweet_and_landmines', params.context, params.contentLocale).section_title,
        getSynastrySectionMeta('practical_complement', params.context, params.contentLocale).section_title,
        getSynastrySectionMeta('long_term_guidance', params.context, params.contentLocale).section_title,
      ];
  const entitlement: SynastryReportEntitlementDTO = {
    partner_slot_index: params.slotMeta.slotIndex,
    is_free_partner_slot: params.slotMeta.isFreeSlot,
    total_sections: 5,
    unlocked_sections: isTrial2Pending ? 2 : 5,
    has_locked_sections: isTrial2Pending,
    locked_section_titles: lockedTitles,
    unlock_cta_label: !isTrial2Pending
      ? null
      : (params.contentLocale === 'en'
        ? 'Unlock all 5 sections with Membership or Credits'
        : '开通会员或使用知之筹解锁全本 5 篇解读'),
  };

  return {
    status: params.status,
    generation_id: params.artifactId,
    artifact_id: params.artifactId,
    pair_key: params.pairKey,
    context: params.context,
    input_hash: params.inputHash,
    poll_after_ms: params.pollAfterMs,
    retry_after_ms: params.retryAfterMs,
    next_action: params.nextAction,
    content_locale: params.contentLocale,
    source_locale: params.sourceLocale,
    section_mode: params.sectionMode ?? (isTrial2Pending ? 'trial_2' : 'full_5'),
    access: params.access,
    entitlement,
    report: null,
  };
}

function projectNonReadyReportRow(
  row: SynastryReportRow,
  access: SynastryContentAccess,
  slotMeta: SynastrySlotEntitlementMeta,
  isMember: boolean,
  targetLocale: SupportedLocale,
  now: Date,
): SynastryReportResponseDTO {
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  if (
    row.status === 'generating'
    && row.lease_expires_at
    && Date.parse(row.lease_expires_at) > now.getTime()
  ) {
    return buildPendingOrAsyncReportResponse({
      status: 'generating',
      artifactId: row.id,
      pairKey: `${row.self_profile_id}:${row.partner_profile_id}`,
      context: row.context,
      inputHash: row.input_hash,
      pollAfterMs: DEFAULT_POLL_AFTER_MS,
      retryAfterMs: null,
      nextAction: 'poll',
      contentLocale: targetLocale,
      sourceLocale,
      access,
      slotMeta,
      isMember,
    });
  }

  return buildPendingOrAsyncReportResponse({
    status: 'retry_wait',
    artifactId: row.id,
    pairKey: `${row.self_profile_id}:${row.partner_profile_id}`,
    context: row.context,
    inputHash: row.input_hash,
    pollAfterMs: null,
    retryAfterMs: retryDelayMs(row.next_retry_at, now, 1_000),
    nextAction: 'resume_post',
    contentLocale: targetLocale,
    sourceLocale,
    access,
    slotMeta,
    isMember,
  });
}

async function buildReadOnlyReadyMonthlyResponse(
  dependencies: SynastryServiceDependencies,
  userId: string,
  row: SynastryMonthlyWindowRow,
  access: SynastryContentAccess,
  targetLocale: SupportedLocale,
  now: Date,
): Promise<SynastryMonthlyResponseDTO> {
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  const sourceMonthly = parseStoredSynastryMonthly(row.monthly_content);

  if (sourceLocale !== targetLocale) {
    const rendition = await dependencies.renditions.findByTarget(
      userId,
      'synastry_monthly',
      row.id,
      targetLocale,
    );
    if (rendition?.status === 'ready' && rendition.payload_json) {
      try {
        const rendered = parseStoredSynastryMonthly(rendition.payload_json);
        return formatReadyMonthlyResponseDTO(row, rendered, access, targetLocale, sourceLocale);
      } catch {
        // Fallback to canonical source monthly.
      }
    }
    if (
      rendition?.status === 'generating'
      && rendition.lease_expires_at
      && Date.parse(rendition.lease_expires_at) > now.getTime()
    ) {
      return {
        status: 'generating',
        generation_id: row.id,
        artifact_id: row.id,
        liuyue_key: row.liuyue_key,
        poll_after_ms: DEFAULT_POLL_AFTER_MS,
        retry_after_ms: null,
        next_action: 'poll',
        content_locale: sourceLocale,
        source_locale: sourceLocale,
        access,
        monthly: null,
      };
    }
  }

  return formatReadyMonthlyResponseDTO(row, sourceMonthly, access, sourceLocale, sourceLocale);
}

async function resolveReadyMonthlyForLocale(
  dependencies: SynastryServiceDependencies,
  row: SynastryMonthlyWindowRow,
  ast: SynastryFactsAST,
  access: SynastryContentAccess,
  targetLocale: SupportedLocale,
): Promise<SynastryMonthlyResponseDTO> {
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  const sourceMonthly = parseStoredSynastryMonthly(row.monthly_content);

  if (sourceLocale === targetLocale) {
    return formatReadyMonthlyResponseDTO(row, sourceMonthly, access, sourceLocale, sourceLocale);
  }

  const rClaim = await dependencies.renditions.claim({
    userId: row.user_id,
    sourceKind: 'synastry_monthly',
    sourceId: row.id,
    sourceLocale,
    targetLocale,
    allowSandbox: dependencies.allowSandbox(row.user_id),
  });

  if (rClaim.outcome === 'ready') {
    const existing = await dependencies.renditions.findByTarget(
      row.user_id,
      'synastry_monthly',
      row.id,
      targetLocale,
    );
    if (existing?.status === 'ready' && existing.payload_json) {
      try {
        const rendered = parseStoredSynastryMonthly(existing.payload_json);
        return formatReadyMonthlyResponseDTO(row, rendered, access, targetLocale, sourceLocale);
      } catch {
        // Fallback to canonical source monthly.
      }
    }
  }

  if (rClaim.outcome === 'join') {
    return {
      status: 'generating',
      generation_id: row.id,
      artifact_id: row.id,
      liuyue_key: row.liuyue_key,
      poll_after_ms: DEFAULT_POLL_AFTER_MS,
      retry_after_ms: null,
      next_action: 'poll',
      content_locale: sourceLocale,
      source_locale: sourceLocale,
      access,
      monthly: null,
    };
  }

  if (
    rClaim.outcome === 'wait'
    || rClaim.outcome === 'busy'
    || rClaim.outcome === 'failed'
    || rClaim.outcome === 'daily_limit'
  ) {
    return formatReadyMonthlyResponseDTO(row, sourceMonthly, access, sourceLocale, sourceLocale);
  }

  const renditionId = requiredId(rClaim.renditionId, 'renditionId');
  const leaseToken = requiredId(rClaim.leaseToken, 'renditionLeaseToken');

  try {
    const rendered = await dependencies.renderMonthly({
      sourceMonthly,
      ast,
      sourceLocale,
      targetLocale,
    });

    await dependencies.renditions.finalize({
      renditionId,
      userId: row.user_id,
      leaseToken,
      leaseEpoch: rClaim.leaseEpoch,
      payload: rendered.monthly as unknown as Record<string, unknown>,
      promptVersion: rendered.promptVersion || SYNASTRY_RENDITION_PROMPT_VERSION,
      outputSchemaVersion: rendered.outputSchemaVersion || SYNASTRY_MONTHLY_SCHEMA_VERSION,
      modelId: rendered.modelId,
      metrics: rendered.metrics,
    });

    return formatReadyMonthlyResponseDTO(row, rendered.monthly, access, targetLocale, sourceLocale);
  } catch (error) {
    const failure = classifyAiFailure(error);
    try {
      await dependencies.renditions.markRetryWait({
        renditionId,
        userId: row.user_id,
        leaseToken,
        leaseEpoch: rClaim.leaseEpoch,
        retryAfterSeconds: 45,
        errorCode: failure.cause,
      });
    } catch {
      // Preserve canonical source-locale monthly fallback even if rendition backoff write fails.
    }
    return formatReadyMonthlyResponseDTO(row, sourceMonthly, access, sourceLocale, sourceLocale);
  }
}

function formatReadyMonthlyResponseDTO(
  row: SynastryMonthlyWindowRow,
  monthly: SynastryMonthlyContentDTO,
  access: SynastryContentAccess,
  contentLocale: SupportedLocale,
  sourceLocale: SupportedLocale,
): SynastryMonthlyResponseDTO {
  return {
    status: 'ready',
    generation_id: row.id,
    artifact_id: row.id,
    liuyue_key: row.liuyue_key,
    poll_after_ms: null,
    retry_after_ms: null,
    next_action: null,
    content_locale: contentLocale,
    source_locale: sourceLocale,
    access,
    monthly,
  };
}

function projectNonReadyMonthlyRow(
  row: SynastryMonthlyWindowRow,
  access: SynastryContentAccess,
  targetLocale: SupportedLocale,
  now: Date,
): SynastryMonthlyResponseDTO {
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  if (
    row.status === 'generating'
    && row.lease_expires_at
    && Date.parse(row.lease_expires_at) > now.getTime()
  ) {
    return {
      status: 'generating',
      generation_id: row.id,
      artifact_id: row.id,
      liuyue_key: row.liuyue_key,
      poll_after_ms: DEFAULT_POLL_AFTER_MS,
      retry_after_ms: null,
      next_action: 'poll',
      content_locale: targetLocale,
      source_locale: sourceLocale,
      access,
      monthly: null,
    };
  }

  return {
    status: 'retry_wait',
    generation_id: row.id,
    artifact_id: row.id,
    liuyue_key: row.liuyue_key,
    poll_after_ms: null,
    retry_after_ms: retryDelayMs(row.next_retry_at, now, 1_000),
    next_action: 'resume_post',
    content_locale: targetLocale,
    source_locale: sourceLocale,
    access,
    monthly: null,
  };
}

async function buildReadOnlyReadyFollowUpResponse(
  dependencies: SynastryServiceDependencies,
  userId: string,
  row: SynastryFollowUpRow,
  quota: SynastryFollowUpQuotaDTO,
  access: SynastryContentAccess,
  targetLocale: SupportedLocale,
  now: Date,
): Promise<SynastryFollowUpResolveResponseDTO> {
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  const sourceAnswer = parseStoredSynastryFollowUp(row.answer_content);

  if (sourceLocale !== targetLocale) {
    const rendition = await dependencies.renditions.findByTarget(
      userId,
      'synastry_follow_up',
      row.id,
      targetLocale,
    );
    if (rendition?.status === 'ready' && rendition.payload_json) {
      try {
        const rendered = parseStoredSynastryFollowUp(rendition.payload_json);
        return {
          status: 'ready',
          generation_id: row.id,
          retry_after_ms: null,
          next_action: null,
          follow_up_quota: quota,
          access,
          follow_up: formatFollowUpItemDTO(row, rendered, targetLocale, sourceLocale),
        };
      } catch {
        // Fallback to source answer.
      }
    }
    if (
      rendition?.status === 'generating'
      && rendition.lease_expires_at
      && Date.parse(rendition.lease_expires_at) > now.getTime()
    ) {
      return {
        status: 'generating',
        generation_id: row.id,
        retry_after_ms: DEFAULT_POLL_AFTER_MS,
        next_action: 'poll',
        follow_up_quota: quota,
        access,
        follow_up: null,
      };
    }
  }

  return {
    status: 'ready',
    generation_id: row.id,
    retry_after_ms: null,
    next_action: null,
    follow_up_quota: quota,
    access,
    follow_up: formatFollowUpItemDTO(row, sourceAnswer, sourceLocale, sourceLocale),
  };
}

async function resolveReadyFollowUpForLocale(
  dependencies: SynastryServiceDependencies,
  row: SynastryFollowUpRow,
  ast: SynastryFactsAST,
  quota: SynastryFollowUpQuotaDTO,
  access: SynastryContentAccess,
  targetLocale: SupportedLocale,
): Promise<SynastryFollowUpResolveResponseDTO> {
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  const sourceAnswer = parseStoredSynastryFollowUp(row.answer_content);

  if (sourceLocale === targetLocale) {
    return {
      status: 'ready',
      generation_id: row.id,
      retry_after_ms: null,
      next_action: null,
      follow_up_quota: quota,
      access,
      follow_up: formatFollowUpItemDTO(row, sourceAnswer, sourceLocale, sourceLocale),
    };
  }

  const rClaim = await dependencies.renditions.claim({
    userId: row.user_id,
    sourceKind: 'synastry_follow_up',
    sourceId: row.id,
    sourceLocale,
    targetLocale,
    allowSandbox: dependencies.allowSandbox(row.user_id),
  });

  if (rClaim.outcome === 'ready') {
    const existing = await dependencies.renditions.findByTarget(
      row.user_id,
      'synastry_follow_up',
      row.id,
      targetLocale,
    );
    if (existing?.status === 'ready' && existing.payload_json) {
      try {
        const rendered = parseStoredSynastryFollowUp(existing.payload_json);
        return {
          status: 'ready',
          generation_id: row.id,
          retry_after_ms: null,
          next_action: null,
          follow_up_quota: quota,
          access,
          follow_up: formatFollowUpItemDTO(row, rendered, targetLocale, sourceLocale),
        };
      } catch {
        // Fallback to source answer.
      }
    }
  }

  if (rClaim.outcome === 'join') {
    return {
      status: 'generating',
      generation_id: row.id,
      retry_after_ms: DEFAULT_POLL_AFTER_MS,
      next_action: 'poll',
      follow_up_quota: quota,
      access,
      follow_up: null,
    };
  }

  if (
    rClaim.outcome === 'wait'
    || rClaim.outcome === 'busy'
    || rClaim.outcome === 'failed'
    || rClaim.outcome === 'daily_limit'
  ) {
    return {
      status: 'ready',
      generation_id: row.id,
      retry_after_ms: null,
      next_action: null,
      follow_up_quota: quota,
      access,
      follow_up: formatFollowUpItemDTO(row, sourceAnswer, sourceLocale, sourceLocale),
    };
  }

  const renditionId = requiredId(rClaim.renditionId, 'renditionId');
  const leaseToken = requiredId(rClaim.leaseToken, 'renditionLeaseToken');

  try {
    const rendered = await dependencies.renderFollowUp({
      sourceAnswer,
      ast,
      sourceLocale,
      targetLocale,
    });

    await dependencies.renditions.finalize({
      renditionId,
      userId: row.user_id,
      leaseToken,
      leaseEpoch: rClaim.leaseEpoch,
      payload: rendered.answer as unknown as Record<string, unknown>,
      promptVersion: rendered.promptVersion || SYNASTRY_RENDITION_PROMPT_VERSION,
      outputSchemaVersion: rendered.outputSchemaVersion || SYNASTRY_FOLLOWUP_SCHEMA_VERSION,
      modelId: rendered.modelId,
      metrics: rendered.metrics,
    });

    return {
      status: 'ready',
      generation_id: row.id,
      retry_after_ms: null,
      next_action: null,
      follow_up_quota: quota,
      access,
      follow_up: formatFollowUpItemDTO(row, rendered.answer, targetLocale, sourceLocale),
    };
  } catch (error) {
    const failure = classifyAiFailure(error);
    try {
      await dependencies.renditions.markRetryWait({
        renditionId,
        userId: row.user_id,
        leaseToken,
        leaseEpoch: rClaim.leaseEpoch,
        retryAfterSeconds: 45,
        errorCode: failure.cause,
      });
    } catch {
      // Preserve canonical source-locale answer fallback even if rendition backoff write fails.
    }
    return {
      status: 'ready',
      generation_id: row.id,
      retry_after_ms: null,
      next_action: null,
      follow_up_quota: quota,
      access,
      follow_up: formatFollowUpItemDTO(row, sourceAnswer, sourceLocale, sourceLocale),
    };
  }
}

function formatFollowUpItemDTO(
  row: SynastryFollowUpRow,
  answer: SynastryFollowUpAnswerDTO,
  contentLocale: SupportedLocale,
  sourceLocale: SupportedLocale,
): SynastryFollowUpItemDTO {
  return {
    follow_up_id: row.id,
    report_id: row.report_id,
    client_request_id: row.client_request_id,
    parent_follow_up_id: row.parent_follow_up_id,
    suggested_index: row.suggested_index,
    question: row.question,
    answer,
    created_at: row.created_at,
    ready_at: row.ready_at ?? row.updated_at ?? row.created_at,
    content_locale: contentLocale,
    source_locale: sourceLocale,
  };
}

interface SynastrySlotEntitlementMeta {
  slotIndex: number;
  isFreeSlot: boolean;
  firstUnlockedAsMember?: boolean;
}

// ============================================================
// Ownership, Validation & Utility Helpers
// ============================================================

async function resolveOwnedPair(
  dependencies: SynastryServiceDependencies,
  userId: string,
  rawSelfProfileId: string | undefined,
  rawPartnerProfileId: string,
): Promise<{ selfProfile: BaziProfile; partnerProfile: BaziProfile }> {
  const partnerId = assertUuid(
    rawPartnerProfileId,
    'partner_profile_id',
    'INVALID_PARTNER_PROFILE_ID',
  );
  const explicitSelfId = rawSelfProfileId && rawSelfProfileId.trim()
    ? assertUuid(rawSelfProfileId, 'self_profile_id', 'INVALID_SELF_PROFILE_ID')
    : undefined;

  if (explicitSelfId && explicitSelfId === partnerId) {
    throw new ValidationError('本人档案与关系人档案不能是同一份八字档案', {
      code: 'VALIDATION_ERROR',
      cause: 'SELF_PARTNER_SAME_PROFILE',
      retryable: false,
    });
  }

  const [selfProfile, partnerProfile] = await Promise.all([
    explicitSelfId
      ? dependencies.findOwnedProfileById(userId, explicitSelfId)
      : dependencies.findOwnerProfile(userId),
    dependencies.findOwnedProfileById(userId, partnerId),
  ]);

  if (!selfProfile) {
    throw new SynastryProfileNotFoundError(
      explicitSelfId ? 'SELF_PROFILE_NOT_FOUND' : 'OWNER_PROFILE_NOT_FOUND',
    );
  }
  if (!partnerProfile) {
    throw new SynastryProfileNotFoundError('PARTNER_PROFILE_NOT_FOUND');
  }
  if (selfProfile.id === partnerProfile.id) {
    throw new ValidationError('本人档案与关系人档案不能是同一份八字档案', {
      code: 'VALIDATION_ERROR',
      cause: 'SELF_PARTNER_SAME_PROFILE',
      retryable: false,
    });
  }
  if (!selfProfile.is_owner) {
    throw new ValidationError('合盘本人档案必须是账号主档案', {
      code: 'VALIDATION_ERROR',
      cause: 'SELF_PROFILE_NOT_OWNER',
      retryable: false,
    });
  }
  if (partnerProfile.is_owner) {
    throw new ValidationError('合盘关系人档案不能使用本人主档案', {
      code: 'VALIDATION_ERROR',
      cause: 'PARTNER_PROFILE_IS_OWNER',
      retryable: false,
    });
  }

  return { selfProfile, partnerProfile };
}

function assertUserId(userId: string): void {
  if (!userId || !userId.trim()) {
    throw new ValidationError('缺少有效用户身份', {
      code: 'VALIDATION_ERROR',
      cause: 'INVALID_USER_ID',
      retryable: false,
    });
  }
}

function assertUuid(raw: unknown, fieldName: string, cause: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed || !UUID_REGEX.test(trimmed)) {
    throw new ValidationError(`${fieldName} 必须是合法 UUID`, {
      code: 'VALIDATION_ERROR',
      cause,
      retryable: false,
    });
  }
  return trimmed;
}

function parseContext(raw: unknown): SynastryContext {
  if (raw === undefined || raw === null || raw === '') {
    return 'crush';
  }
  if (isSynastryContext(raw)) {
    return raw;
  }
  throw new ValidationError(
    'context 无效，须为 crush | dating | marriage | business | close_friend',
    {
      code: 'VALIDATION_ERROR',
      cause: 'INVALID_CONTEXT',
      retryable: false,
    },
  );
}

function validateOptionalLiuyueKey(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!LIUYUE_KEY_REGEX.test(trimmed)) {
    throw new ValidationError('liuyue_key 格式无效，须为 YYYY-干支（如 2026-庚子）', {
      code: 'VALIDATION_ERROR',
      cause: 'INVALID_LIUYUE_KEY',
      retryable: false,
    });
  }
  return trimmed;
}

function validateFollowUpQuestion(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new ValidationError('question 必须是字符串', {
      code: 'VALIDATION_ERROR',
      cause: 'INVALID_QUESTION',
      retryable: false,
    });
  }
  const trimmed = raw.trim();
  if (trimmed.length < MIN_QUESTION_LENGTH || trimmed.length > MAX_QUESTION_LENGTH) {
    throw new ValidationError(
      `question 长度须在 ${MIN_QUESTION_LENGTH}–${MAX_QUESTION_LENGTH} 字符之间`,
      {
        code: 'VALIDATION_ERROR',
        cause: 'INVALID_QUESTION',
        retryable: false,
      },
    );
  }
  return trimmed;
}

function parseSuggestedIndex(raw: unknown): 0 | 1 | null {
  if (raw === undefined || raw === null) return null;
  if (raw === 0 || raw === 1) return raw;
  throw new ValidationError('suggested_index 必须为 0、1 或 null', {
    code: 'VALIDATION_ERROR',
    cause: 'INVALID_SUGGESTED_INDEX',
    retryable: false,
  });
}

function parseFollowUpLimit(raw: unknown): number {
  if (raw === undefined || raw === null) return DEFAULT_FOLLOW_UP_LIST_LIMIT;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > MAX_FOLLOW_UP_LIST_LIMIT) {
    throw new ValidationError(`limit 必须是 1–${MAX_FOLLOW_UP_LIST_LIMIT} 之间的整数`, {
      code: 'VALIDATION_ERROR',
      cause: 'INVALID_LIMIT',
      retryable: false,
    });
  }
  return raw;
}

function downgradeAccessToFree(access: SynastryContentAccess): SynastryContentAccess {
  return withSynastryAccess({
    ...access,
    plan: 'free',
    monthly_fortune_enabled: false,
    synastry_unlimited_enabled: false,
  });
}

function computeRetryBackoffSeconds(attemptCount: number): number {
  if (attemptCount <= 1) return 15;
  if (attemptCount === 2) return 45;
  return 120;
}

function retryDelayMs(iso: string | null, now: Date, fallbackMs: number): number {
  if (!iso) return fallbackMs;
  const target = Date.parse(iso);
  if (!Number.isFinite(target)) return fallbackMs;
  return Math.max(1_000, target - now.getTime());
}

function classifyAiFailure(error: unknown): { cause: string; message: string } {
  if (error instanceof SynastryValidationError) {
    return {
      cause: `VALIDATION_${error.gate}`,
      message: error.message,
    };
  }
  if (error instanceof AiProviderError) {
    return {
      cause: `AI_${error.code.toUpperCase()}`,
      message: error.message,
    };
  }
  return {
    cause: 'AI_UNEXPECTED_ERROR',
    message: error instanceof Error ? error.message : 'unexpected error',
  };
}

function requiredId(value: string | null | undefined, label: string): string {
  if (!value || !value.trim()) {
    throw new SynastryUnavailableError(`合盘服务缺少 ${label}`, {
      cause: 'INVALID_CLAIM_RESULT',
      retryable: true,
    });
  }
  return value;
}

async function withTranslatedRepoErrors<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof SynastryRepositoryError) {
      if (error.databaseCode === '42501') {
        throw new NotFoundError('关联的合盘档案或引用记录不存在');
      }
      if (error.databaseCode === '23505') {
        throw new SynastryIdempotencyConflictError();
      }
      if (error.databaseCode === '22P02' || error.databaseCode === '22023') {
        throw new ValidationError('合盘请求参数格式无效', {
          code: 'VALIDATION_ERROR',
          cause: 'INVALID_DB_PARAMETER',
          retryable: false,
        });
      }
      throw new SynastryUnavailableError('合盘数据服务暂时不可用，请稍后重试', {
        cause: `DB_${error.operation.toUpperCase()}`,
        retryable: true,
        retryAfterMs: 3_000,
      });
    }
    throw error;
  }
}

function readBooleanFlag(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return fallback;
}
