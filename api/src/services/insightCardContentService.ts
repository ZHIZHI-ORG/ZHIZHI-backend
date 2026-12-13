import { getContentAccess } from './contentAccessService';
import { buildCreditOffer, CreditSku, withReservedCredits } from './creditsLedgerService';
import { resolveAiExecutionPlan } from '../utils/aiModelRouter';
import { InsightCardContentRepositoryError } from '../database/repositories/InsightCardContentRepository';
import { createHash } from 'node:crypto';
import {
  InsightCardContentRepository,
  InsightDetailRow,
  InsightFollowUpRow,
  insightCardContentRepository,
} from '../database/repositories/InsightCardContentRepository';
import {
  ContentRenditionRepository,
  contentRenditionRepository,
} from '../database/repositories/ContentRenditionRepository';
import {
  INSIGHT_CARD_CONTENT_CONTRACT_VERSION,
  INSIGHT_CARD_DETAIL_RENDITION_PROMPT_VERSION,
  INSIGHT_CARD_DETAIL_SCHEMA_VERSION,
  INSIGHT_CARD_FOLLOW_UP_PROMPT_EN_VERSION,
  INSIGHT_CARD_FOLLOW_UP_PROMPT_VERSION,
  INSIGHT_CARD_FOLLOW_UP_RENDITION_PROMPT_VERSION,
  INSIGHT_CARD_FOLLOW_UP_SCHEMA_VERSION,
  INSIGHT_CARD_LARGE_DETAIL_PROMPT_EN_VERSION,
  INSIGHT_CARD_LARGE_DETAIL_PROMPT_VERSION,
  INSIGHT_CARD_MEDIUM_DETAIL_PROMPT_EN_VERSION,
  INSIGHT_CARD_MEDIUM_DETAIL_PROMPT_VERSION,
  INSIGHT_SOURCE_TYPES,
  InsightDetailContent,
  InsightDetailServiceResult,
  InsightFollowUpContent,
  InsightFollowUpServiceResult,
  ResolveInsightDetailRequest,
  ResolveInsightFollowUpRequest,
} from '../models/InsightCardContent';
import { AiProviderError } from '../utils/openRouterClient';
import { NotFoundError, ValidationError } from '../utils/errors';
import {
  generateInsightDetailWithAi,
  generateInsightFollowUpWithAi,
  insightContentModelIdentity,
  InsightCardContentAiAttemptError,
  InsightCardContentValidationError,
  renderInsightDetailWithAi,
  renderInsightFollowUpWithAi,
} from '../utils/insightCardContentAi';
import {
  SupportedLocale,
  hasCjkCharacters,
  normalizeStoredLocale,
  parseOptionalLocale,
} from '../utils/locale';
import { persistReadyInsightDetailHistory } from './historyService';
import { calibrationService } from './calibrationService';
import type { CalibrationPromptGroundingBlock } from '../utils/calibrationAi';
import type {
  CalibrationMemoryEchoDTO,
  InsightGroundingHeaderDTO,
  InsightVerificationWindowDTO,
} from '../models/Calibration';

const RETRY_WAIT_SECONDS = 15;
const POLL_RETRY_MS = 1_500;

interface Dependencies {
  repository: Pick<InsightCardContentRepository,
    | 'claimDetail'
    | 'findDetail'
    | 'finalizeDetail'
    | 'claimFollowUp'
    | 'findFollowUp'
    | 'findReadyConversation'
    | 'findReadyAncestry'
    | 'finalizeFollowUp'
    | 'markRetryWait'
    | 'markFailed'>;
  renditions: Pick<ContentRenditionRepository,
    | 'claim'
    | 'findById'
    | 'findByTarget'
    | 'findReadyByTargets'
    | 'finalize'
    | 'markRetryWait'
    | 'markFailed'>;
  generateDetail: typeof generateInsightDetailWithAi;
  generateFollowUp: typeof generateInsightFollowUpWithAi;
  renderDetail: typeof renderInsightDetailWithAi;
  renderFollowUp: typeof renderInsightFollowUpWithAi;
  getAccess: typeof getContentAccess;
  now: () => Date;
  generationEnabled: () => boolean;
  persistHistory: (row: InsightDetailRow) => Promise<void>;
  resolveCalibrationEnrichment: (params: {
    userId: string;
    profileId: string;
    sourceRefId: string;
    factRefs: string[];
    sourceSnapshot?: Record<string, unknown> | null;
    locale?: SupportedLocale;
  }) => Promise<{
    groundingHeader: InsightGroundingHeaderDTO | null;
    memoryEcho: CalibrationMemoryEchoDTO | null;
    verificationWindow: InsightVerificationWindowDTO | null;
    promptGroundingBlock: CalibrationPromptGroundingBlock | null;
  }>;
}

const defaults: Dependencies = {
  repository: insightCardContentRepository,
  renditions: contentRenditionRepository,
  generateDetail: generateInsightDetailWithAi,
  generateFollowUp: generateInsightFollowUpWithAi,
  renderDetail: renderInsightDetailWithAi,
  renderFollowUp: renderInsightFollowUpWithAi,
  now: () => new Date(),
  getAccess: getContentAccess,
  generationEnabled: () => process.env.INSIGHT_CONTENT_V2_ENABLED?.trim().toLowerCase() !== 'false',
  persistHistory: async () => {},
  resolveCalibrationEnrichment: async () => ({
    groundingHeader: null,
    memoryEcho: null,
    verificationWindow: null,
    promptGroundingBlock: null,
  }),
};

export function createInsightCardContentService(overrides: Partial<Dependencies> = {}) {
  const dependencies = { ...defaults, ...overrides };
  return {
    resolveDetail: (userId: string, input: ResolveInsightDetailRequest) => (
      withDetailAccess(dependencies, userId, input.source_type, () => resolveDetail(dependencies, userId, input))
    ),
    pollDetail: (userId: string, generationId: string, locale?: SupportedLocale) => (
      withDetailAccess(dependencies, userId, undefined, () => pollDetail(dependencies, userId, generationId, locale))
    ),
    resolveFollowUp: (userId: string, input: ResolveInsightFollowUpRequest) => (
      resolveFollowUp(dependencies, userId, input)
    ),
    pollFollowUp: (userId: string, generationId: string, locale?: SupportedLocale) => (
      pollFollowUp(dependencies, userId, generationId, locale)
    ),
  };
}

async function withDetailAccess(dependencies: Dependencies, userId: string, sourceType: string | undefined,
  operation: () => Promise<InsightDetailServiceResult>): Promise<InsightDetailServiceResult> {
  try {
    const result = await operation();
    return { ...result, access: await dependencies.getAccess(userId) };
  } catch (error) {
    if (error instanceof InsightCardContentRepositoryError) {
      const access = await dependencies.getAccess(userId);
      error.access = access;
      error.sourceType = sourceType;
      if (error.databaseCode === 'P4291' && (sourceType === 'large' || sourceType === 'medium')) {
        const sku: CreditSku = sourceType === 'large' ? 'large_detail' : 'medium_detail';
        error.creditOffer = buildCreditOffer(
          sku,
          access.plan === 'member',
          access.credits?.available_balance ?? 0,
        ) as unknown as Record<string, unknown>;
      }
    }
    throw error;
  }
}

const service = createInsightCardContentService({
  persistHistory: persistReadyInsightDetailHistory,
  resolveCalibrationEnrichment: calibrationService.resolveLargeCardCalibrationEnrichment,
});
export const resolveInsightCardDetail = service.resolveDetail;
export const pollInsightCardDetail = service.pollDetail;
export const resolveInsightCardFollowUp = service.resolveFollowUp;
export const pollInsightCardFollowUp = service.pollFollowUp;

async function resolveDetail(
  dependencies: Dependencies,
  userId: string,
  input: ResolveInsightDetailRequest,
): Promise<InsightDetailServiceResult> {
  const targetLocale = parseOptionalLocale(input.locale);
  validateDetailInput(userId, input);
  if (!dependencies.generationEnabled()) return unavailableDetail('GENERATION_DISABLED', false);
  const fundingSource = input.payment_mode === 'credits' ? 'credits' : 'quota';
  const accessForPlan = await dependencies.getAccess(userId).catch(() => null);
  const isMember = accessForPlan?.plan === 'member';
  const executionPlan = resolveAiExecutionPlan({
    isMember,
    module: 'insight_detail',
    fundingSource,
    locale: targetLocale,
  });
  const modelIdentity = executionPlan.model || insightContentModelIdentity();
  const canonicalPromptVersion = detailPromptVersion(input.source_type);
  const generationKey = sha256([
    INSIGHT_CARD_CONTENT_CONTRACT_VERSION,
    canonicalPromptVersion,
    INSIGHT_CARD_DETAIL_SCHEMA_VERSION,
    modelIdentity,
    input.source_type,
    userId,
    input.source_batch_id,
    input.source_item_id,
  ].join('|'));

  const runClaimAndGenerate = async (creditReservationId: string | null): Promise<InsightDetailServiceResult> => {
    const claim = await dependencies.repository.claimDetail({
      userId,
      sourceType: input.source_type,
      sourceBatchId: input.source_batch_id,
      sourceItemId: input.source_item_id,
      generationKey,
      contractVersion: INSIGHT_CARD_CONTENT_CONTRACT_VERSION,
      promptVersion: targetLocale === 'en' ? detailPromptEnVersion(input.source_type) : canonicalPromptVersion,
      outputSchemaVersion: INSIGHT_CARD_DETAIL_SCHEMA_VERSION,
      modelIdentity,
      fundingSource,
      creditReservationId,
      ...(targetLocale !== 'zh-Hans' ? { sourceLocale: targetLocale } : {}),
    });
    if (claim.outcome === 'failed') return unavailableDetail('GENERATION_FAILED', false, claim.generationId);
    if (claim.outcome === 'ready') {
      const existingRow = await requiredDetail(dependencies, userId, claim.generationId);
      return resolveReadyDetailForLocale(dependencies, userId, existingRow, targetLocale, 'already_unlocked');
    }
    if (claim.outcome === 'join' || claim.outcome === 'wait') {
      return { ...pending(claim, dependencies.now()), access_state: 'generating' } as InsightDetailServiceResult;
    }
    if (!claim.leaseToken) return unavailableDetail('CLAIM_FAILED', true, claim.generationId);

    const row = await requiredDetail(dependencies, userId, claim.generationId);
    const parentLocale = claim.outcome === 'owner_takeover'
      ? normalizeStoredLocale(row.source_locale)
      : targetLocale;
    const parentPlan = resolveAiExecutionPlan({
      isMember,
      module: 'insight_detail',
      fundingSource,
      locale: parentLocale,
    });
    try {
      const rawTitle = sourceTitle(row.source_type, row.source_item_snapshot_json);
      const rawPreview = sourcePreview(row.source_item_snapshot_json);
      const needsEnglishHeader = parentLocale === 'en'
        && (hasCjkCharacters(rawTitle) || hasCjkCharacters(rawPreview));
      const batchHeader = needsEnglishHeader
        ? await lookupLocalizedBatchHeader(
          dependencies,
          userId,
          row.source_type,
          row.source_batch_id,
          row.source_item_id,
          parentLocale,
        )
        : undefined;
      const sourceItemForAi = batchHeader
        ? {
          ...row.source_item_snapshot_json,
          ...(row.source_type === 'large' ? { question: batchHeader.title } : { title: batchHeader.title }),
          preview: batchHeader.preview,
        }
        : row.source_item_snapshot_json;
      const includeLocalizedHeader = needsEnglishHeader && !batchHeader;
      const calibration = row.source_type === 'large'
        ? await dependencies.resolveCalibrationEnrichment({
          userId,
          profileId: row.profile_id,
          sourceRefId: `${row.source_batch_id}:${row.source_item_id}`,
          factRefs: requiredFactRefs(row.fact_refs_json),
          sourceSnapshot: row.source_item_snapshot_json as Record<string, unknown>,
          locale: parentLocale,
        })
        : null;
      const groundingForAi = calibration?.promptGroundingBlock && isPlainRecord(row.grounding_context_snapshot_json)
        ? {
          ...row.grounding_context_snapshot_json,
          calibration_atlas_memory: calibration.promptGroundingBlock,
        }
        : row.grounding_context_snapshot_json;

      const generated = parentLocale === 'en'
        ? await dependencies.generateDetail({
          sourceType: row.source_type,
          sourceItem: sourceItemForAi,
          selectedFactSnapshot: row.selected_fact_snapshot_json,
          groundingContextSnapshot: groundingForAi,
          allowedFactRefs: requiredFactRefs(row.fact_refs_json),
          locale: 'en',
          executionPlan: parentPlan,
          ...(includeLocalizedHeader ? { includeLocalizedHeader: true } : {}),
        })
        : await dependencies.generateDetail({
          sourceType: row.source_type,
          sourceItem: row.source_item_snapshot_json,
          selectedFactSnapshot: row.selected_fact_snapshot_json,
          groundingContextSnapshot: groundingForAi,
          allowedFactRefs: requiredFactRefs(row.fact_refs_json),
          executionPlan: parentPlan,
        });
      const finalizedTitle = batchHeader?.title ?? generated.localizedHeader?.title ?? rawTitle;
      const finalizedPreview = batchHeader?.preview ?? generated.localizedHeader?.preview ?? rawPreview;
      const finalized = await dependencies.repository.finalizeDetail({
        detailId: row.id,
        userId,
        leaseToken: claim.leaseToken,
        leaseEpoch: claim.leaseEpoch,
        detail: {
          title: finalizedTitle,
          preview: finalizedPreview,
          ...generated.content,
          follow_ups: [],
        },
        modelId: generated.modelId,
        metrics: generated.metrics,
      });
      if (!finalized) throw new Error('DETAIL_FINALIZE_REJECTED');
      const readyRow = await requiredDetail(dependencies, userId, row.id);
      return resolveReadyDetailForLocale(dependencies, userId, readyRow, targetLocale, 'newly_unlocked');
    } catch (error) {
      return handleGenerationError(dependencies, 'detail', row.id, userId, claim, error) as Promise<InsightDetailServiceResult>;
    }
  };

  if (fundingSource === 'credits') {
    const sku: CreditSku = input.source_type === 'large' ? 'large_detail' : 'medium_detail';
    const wrapped = await withReservedCredits({
      userId,
      sku,
      isMember,
      idempotencyKey: input.idempotency_key || generationKey,
      source: sku,
      metadata: { source_batch_id: input.source_batch_id, source_item_id: input.source_item_id },
      work: (reservation) => runClaimAndGenerate(reservation.reservation_id),
      shouldCommit: (res) => res.status === 'ready' && res.access_state === 'newly_unlocked',
      resolveSourceId: (res) => (res.status === 'ready' ? res.generation_id : null),
    });
    return wrapped.result;
  }

  return runClaimAndGenerate(null);
}

async function pollDetail(
  dependencies: Dependencies,
  userId: string,
  generationId: string,
  locale?: SupportedLocale,
): Promise<InsightDetailServiceResult> {
  const targetLocale = parseOptionalLocale(locale);
  if (!isUuid(generationId)) throw new ValidationError('generation_id 必须是 UUID');
  const row = await dependencies.repository.findDetail(userId, generationId);
  if (!row) throw new NotFoundError('详情不存在');
  if (!isCurrentDetail(row)) return unavailableDetail('STALE_CONTRACT', false, row.id);
  if (row.status === 'ready') {
    const sourceLocale = normalizeStoredLocale(row.source_locale);
    if (sourceLocale === targetLocale) {
      return readyDetail(dependencies, userId, row, targetLocale);
    }
    const rendition = await dependencies.renditions.findByTarget(userId, 'insight_detail', row.id, targetLocale);
    if (rendition?.status === 'ready') {
      const renderedDetail = readRenderedDetail(rendition.payload_json);
      if (!renderedDetail) return unavailableDetail('READY_PAYLOAD_INVALID', false, row.id);
      return readyDetail(dependencies, userId, row, targetLocale, renderedDetail);
    }
    if (rendition?.status === 'failed') {
      return unavailableDetail('RENDITION_FAILED', false, row.id);
    }
    const nowMs = dependencies.now().getTime();
    const active = rendition?.status === 'generating'
      && Boolean(rendition.lease_expires_at)
      && Date.parse(rendition.lease_expires_at!) > nowMs;
    if (active) {
      return {
        status: 'generating',
        generation_id: row.id,
        next_action: 'poll',
        retry_after_ms: POLL_RETRY_MS,
      };
    }
    return {
      status: 'retry_wait',
      generation_id: row.id,
      next_action: 'resume_post',
      retry_after_ms: rendition?.status === 'retry_wait' && rendition.next_attempt_at
        ? Math.max(0, Date.parse(rendition.next_attempt_at) - nowMs)
        : 500,
    };
  }
  if (row.status === 'failed') return unavailableDetail('GENERATION_FAILED', false, row.id);
  return pendingFromRow(row, dependencies.now()) as InsightDetailServiceResult;
}

async function resolveReadyDetailForLocale(
  dependencies: Dependencies,
  userId: string,
  row: InsightDetailRow,
  targetLocale: SupportedLocale,
  accessState?: 'already_unlocked' | 'newly_unlocked',
): Promise<InsightDetailServiceResult> {
  if (!isCurrentDetail(row) || row.status !== 'ready' || !row.detail_json) {
    return unavailableDetail('READY_PAYLOAD_INVALID', false, row.id);
  }
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  if (sourceLocale === targetLocale) {
    const result = await readyDetail(dependencies, userId, row, targetLocale);
    return accessState ? { ...result, access_state: accessState } : result;
  }

  try {
    await dependencies.persistHistory(row);
  } catch (error) {
    console.error('[History] V2 洞察详情写入失败，继续转写目标语言:', error);
  }

  const rClaim = await dependencies.renditions.claim({
    userId,
    sourceKind: 'insight_detail',
    sourceId: row.id,
    sourceLocale,
    targetLocale,
  });

  if (rClaim.outcome === 'ready') {
    const rendition = await dependencies.renditions.findByTarget(userId, 'insight_detail', row.id, targetLocale);
    const renderedDetail = readRenderedDetail(rendition?.payload_json);
    if (!rendition || rendition.status !== 'ready' || !renderedDetail) {
      return unavailableDetail('READY_PAYLOAD_INVALID', true, row.id);
    }
    const result = await readyDetail(dependencies, userId, row, targetLocale, renderedDetail, true);
    return accessState ? { ...result, access_state: accessState } : result;
  }
  if (rClaim.outcome === 'join' || rClaim.outcome === 'wait') {
    const waitResult = pending({ ...rClaim, generationId: row.id }, dependencies.now());
    return {
      ...waitResult,
      ...(accessState ? { access_state: accessState } : {}),
    } as InsightDetailServiceResult;
  }
  if (rClaim.outcome === 'busy') {
    return unavailableDetail('GENERATION_BUSY', true, row.id);
  }
  if (rClaim.outcome === 'failed' || rClaim.outcome === 'daily_limit') {
    return unavailableDetail(
      rClaim.outcome === 'daily_limit' ? 'RENDITION_DAILY_LIMIT' : 'RENDITION_FAILED',
      false,
      row.id,
    );
  }
  if (!rClaim.renditionId || !rClaim.leaseToken) {
    return unavailableDetail('CLAIM_FAILED', true, row.id);
  }

  try {
    const localizedBatchHeader = await lookupLocalizedBatchHeader(
      dependencies,
      userId,
      row.source_type,
      row.source_batch_id,
      row.source_item_id,
      targetLocale,
    );
    const rendered = await dependencies.renderDetail({
      sourceLocale,
      targetLocale,
      sourceType: row.source_type,
      sourceDetail: row.detail_json,
      sourceItemSnapshot: row.source_item_snapshot_json,
      selectedFactSnapshot: row.selected_fact_snapshot_json,
      ...(localizedBatchHeader ? { localizedHeaderOverride: localizedBatchHeader } : {}),
    });
    const finalized = await dependencies.renditions.finalize({
      renditionId: rClaim.renditionId,
      userId,
      leaseToken: rClaim.leaseToken,
      leaseEpoch: rClaim.leaseEpoch,
      payload: rendered.content as unknown as Record<string, unknown>,
      promptVersion: rendered.promptVersion || INSIGHT_CARD_DETAIL_RENDITION_PROMPT_VERSION,
      outputSchemaVersion: rendered.schemaVersion || INSIGHT_CARD_DETAIL_SCHEMA_VERSION,
      modelId: rendered.modelId,
      metrics: rendered.metrics as unknown as Record<string, unknown>,
    });
    if (!finalized) {
      const existing = await dependencies.renditions.findByTarget(userId, 'insight_detail', row.id, targetLocale);
      const existingDetail = readRenderedDetail(existing?.payload_json);
      if (existing?.status === 'ready' && existingDetail) {
        const result = await readyDetail(dependencies, userId, row, targetLocale, existingDetail, true);
        return accessState ? { ...result, access_state: accessState } : result;
      }
      return unavailableDetail('LEASE_LOST', true, row.id);
    }
    const result = await readyDetail(dependencies, userId, row, targetLocale, rendered.content, true);
    return accessState ? { ...result, access_state: accessState } : result;
  } catch (error) {
    return handleRenditionError(
      dependencies,
      'detail',
      row.id,
      rClaim.renditionId,
      userId,
      rClaim,
      error,
      accessState,
    ) as Promise<InsightDetailServiceResult>;
  }
}

async function resolveFollowUp(
  dependencies: Dependencies,
  userId: string,
  rawInput: ResolveInsightFollowUpRequest,
): Promise<InsightFollowUpServiceResult> {
  const targetLocale = parseOptionalLocale(rawInput.locale);
  const input = validateFollowUpInput(userId, rawInput);
  if (!dependencies.generationEnabled()) return unavailableFollowUp('GENERATION_DISABLED', false);
  const sourceDetail = await requiredDetail(dependencies, userId, input.detail_id);
  if (!isCurrentDetail(sourceDetail) || sourceDetail.status !== 'ready' || !sourceDetail.detail_json) {
    return unavailableFollowUp('STALE_OR_UNREADY_DETAIL', false);
  }
  let canonicalQuestionForHash = input.question;
  if (input.suggested_index === 0 || input.suggested_index === 1) {
    const canonicalSuggested = sourceDetail.detail_json.suggested_follow_ups?.[input.suggested_index];
    if (typeof canonicalSuggested !== 'string' || !canonicalSuggested.trim()) {
      throw new ValidationError('suggested_index 超出建议追问范围');
    }
    canonicalQuestionForHash = canonicalSuggested;
  }
  const normalizedQuestionHash = sha256(normalizeQuestionForIdentity(canonicalQuestionForHash));
  const modelIdentity = insightContentModelIdentity();
  const generationKey = sha256([
    INSIGHT_CARD_CONTENT_CONTRACT_VERSION,
    INSIGHT_CARD_FOLLOW_UP_PROMPT_VERSION,
    INSIGHT_CARD_FOLLOW_UP_SCHEMA_VERSION,
    modelIdentity,
    input.client_request_id,
    userId,
    input.detail_id,
    input.parent_follow_up_id ?? 'root',
    normalizedQuestionHash,
  ].join('|'));
  const fundingSource = input.payment_mode === 'credits' ? 'credits' : 'quota';
  const accessForPlan = await dependencies.getAccess(userId).catch(() => null);
  const isMember = accessForPlan?.plan === 'member';
  const followUpExecutionPlan = resolveAiExecutionPlan({
    isMember,
    module: 'insight_follow_up',
    fundingSource,
    locale: targetLocale,
  });
  const effectiveModelIdentity = followUpExecutionPlan.model || modelIdentity;

  const runFollowUpClaim = async (creditReservationId: string | null): Promise<{
    result: InsightFollowUpServiceResult;
    newlyGenerated: boolean;
  }> => {
    let claim;
    try {
      claim = await dependencies.repository.claimFollowUp({
        userId,
        detailId: input.detail_id,
        parentFollowUpId: input.parent_follow_up_id ?? null,
        clientRequestId: input.client_request_id,
        normalizedQuestionHash,
        question: input.question,
        generationKey,
        contractVersion: INSIGHT_CARD_CONTENT_CONTRACT_VERSION,
        promptVersion: targetLocale === 'en'
          ? INSIGHT_CARD_FOLLOW_UP_PROMPT_EN_VERSION
          : INSIGHT_CARD_FOLLOW_UP_PROMPT_VERSION,
        outputSchemaVersion: INSIGHT_CARD_FOLLOW_UP_SCHEMA_VERSION,
        modelIdentity: effectiveModelIdentity,
        fundingSource,
        creditReservationId,
        ...(targetLocale !== 'zh-Hans' ? { sourceLocale: targetLocale } : {}),
      });
    } catch (error) {
      if (error instanceof InsightCardContentRepositoryError
          && (error.databaseCode === 'P4031' || error.databaseCode === 'P4290')) {
        const latestAccess = accessForPlan ?? await dependencies.getAccess(userId).catch(() => null);
        if (latestAccess) {
          error.access = latestAccess;
          error.creditOffer = buildCreditOffer(
            'large_follow_up',
            latestAccess.plan === 'member',
            latestAccess.credits?.available_balance ?? 0,
          ) as unknown as Record<string, unknown>;
        }
      }
      throw error;
    }

    if (claim.outcome === 'failed') {
      return { result: unavailableFollowUp('GENERATION_FAILED', false, claim.generationId), newlyGenerated: false };
    }
    if (claim.outcome === 'ready') {
      const readyRow = await requiredFollowUp(dependencies, userId, claim.generationId);
      const res = await resolveReadyFollowUpForLocale(
        dependencies,
        userId,
        readyRow,
        sourceDetail,
        targetLocale,
        input.suggested_index !== undefined ? input.question : undefined,
      );
      return { result: res, newlyGenerated: false };
    }
    if (claim.outcome === 'join' || claim.outcome === 'wait') {
      return { result: pending(claim, dependencies.now()) as InsightFollowUpServiceResult, newlyGenerated: false };
    }
    if (!claim.leaseToken) {
      return { result: unavailableFollowUp('CLAIM_FAILED', true, claim.generationId), newlyGenerated: false };
    }

    const [row, detail] = await Promise.all([
      requiredFollowUp(dependencies, userId, claim.generationId),
      requiredDetail(dependencies, userId, input.detail_id),
    ]);
    if (detail.status !== 'ready' || !detail.detail_json) {
      return { result: await failInvalidFollowUpSource(dependencies, row, userId, claim, 'DETAIL_NOT_READY'), newlyGenerated: false };
    }
    const parentLocale = claim.outcome === 'owner_takeover'
      ? normalizeStoredLocale(row.source_locale)
      : targetLocale;
    const parentPlan = resolveAiExecutionPlan({
      isMember,
      module: 'insight_follow_up',
      fundingSource,
      locale: parentLocale,
    });
    try {
      const history = row.parent_follow_up_id
        ? await dependencies.repository.findReadyAncestry(userId, row.detail_id, row.parent_follow_up_id, 2)
        : [];
      if (row.parent_follow_up_id && !history.some((turn) => turn.follow_up_id === row.parent_follow_up_id)) {
        return { result: await failInvalidFollowUpSource(dependencies, row, userId, claim, 'PARENT_NOT_READY'), newlyGenerated: false };
      }
      const followCalibration = detail.source_type === 'large'
        ? await dependencies.resolveCalibrationEnrichment({
          userId,
          profileId: detail.profile_id,
          sourceRefId: `${detail.source_batch_id}:${detail.source_item_id}`,
          factRefs: requiredFactRefs(detail.fact_refs_json),
          sourceSnapshot: detail.source_item_snapshot_json as Record<string, unknown>,
          locale: parentLocale,
        })
        : null;
      const followGroundingForAi = followCalibration?.promptGroundingBlock && isPlainRecord(detail.grounding_context_snapshot_json)
        ? {
          ...detail.grounding_context_snapshot_json,
          calibration_atlas_memory: followCalibration.promptGroundingBlock,
        }
        : detail.grounding_context_snapshot_json;
      const generated = parentLocale === 'en'
        ? await dependencies.generateFollowUp({
          sourceItem: detail.source_item_snapshot_json,
          selectedFactSnapshot: detail.selected_fact_snapshot_json,
          groundingContextSnapshot: followGroundingForAi,
          detailContent: detail.detail_json,
          conversationHistory: history,
          question: row.question,
          allowedFactRefs: requiredFactRefs(detail.fact_refs_json),
          locale: 'en',
          executionPlan: parentPlan,
        })
        : await dependencies.generateFollowUp({
          sourceItem: detail.source_item_snapshot_json,
          selectedFactSnapshot: detail.selected_fact_snapshot_json,
          groundingContextSnapshot: followGroundingForAi,
          detailContent: detail.detail_json,
          conversationHistory: history,
          question: row.question,
          allowedFactRefs: requiredFactRefs(detail.fact_refs_json),
          executionPlan: parentPlan,
        });
      const finalized = await dependencies.repository.finalizeFollowUp({
        followUpId: row.id,
        userId,
        leaseToken: claim.leaseToken,
        leaseEpoch: claim.leaseEpoch,
        inputSnapshot: generated.inputSnapshot,
        answer: generated.content,
        modelId: generated.modelId,
        metrics: generated.metrics,
      });
      if (!finalized) return { result: unavailableFollowUp('LEASE_LOST', true, row.id), newlyGenerated: false };
      const finalizedRow = await requiredFollowUp(dependencies, userId, row.id);
      const readyRes = await resolveReadyFollowUpForLocale(
        dependencies,
        userId,
        finalizedRow,
        detail,
        targetLocale,
        input.suggested_index !== undefined ? input.question : undefined,
      );
      return { result: readyRes, newlyGenerated: readyRes.status === 'ready' };
    } catch (error) {
      return {
        result: await handleGenerationError(dependencies, 'follow_up', row.id, userId, claim, error) as InsightFollowUpServiceResult,
        newlyGenerated: false,
      };
    }
  };

  if (fundingSource === 'credits') {
    const wrapped = await withReservedCredits({
      userId,
      sku: 'large_follow_up',
      isMember,
      idempotencyKey: input.idempotency_key || input.client_request_id,
      source: 'large_follow_up',
      metadata: { detail_id: input.detail_id, client_request_id: input.client_request_id },
      work: (reservation) => runFollowUpClaim(reservation.reservation_id),
      shouldCommit: (out) => out.newlyGenerated && out.result.status === 'ready',
      resolveSourceId: (out) => (out.result.status === 'ready' ? out.result.generation_id : null),
    });
    return wrapped.result.result;
  }

  return (await runFollowUpClaim(null)).result;
}

async function resolveReadyFollowUpForLocale(
  dependencies: Dependencies,
  userId: string,
  row: InsightFollowUpRow,
  sourceDetail: InsightDetailRow,
  targetLocale: SupportedLocale,
  localizedQuestionHint?: string,
): Promise<InsightFollowUpServiceResult> {
  if (!isCurrentFollowUp(row) || row.status !== 'ready' || !row.answer_json) {
    return unavailableFollowUp('READY_PAYLOAD_INVALID', false, row.id);
  }
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  if (sourceLocale === targetLocale) {
    return readyFollowUp(row, targetLocale);
  }

  const rClaim = await dependencies.renditions.claim({
    userId,
    sourceKind: 'insight_follow_up',
    sourceId: row.id,
    sourceLocale,
    targetLocale,
  });

  if (rClaim.outcome === 'ready') {
    const rendition = await dependencies.renditions.findByTarget(userId, 'insight_follow_up', row.id, targetLocale);
    const rendered = readRenderedFollowUp(rendition?.payload_json);
    if (!rendition || rendition.status !== 'ready' || !rendered) {
      return unavailableFollowUp('READY_PAYLOAD_INVALID', true, row.id);
    }
    return readyFollowUp(row, targetLocale, rendered);
  }
  if (rClaim.outcome === 'join' || rClaim.outcome === 'wait') {
    return pending({ ...rClaim, generationId: row.id }, dependencies.now()) as InsightFollowUpServiceResult;
  }
  if (rClaim.outcome === 'busy') {
    return unavailableFollowUp('GENERATION_BUSY', true, row.id);
  }
  if (rClaim.outcome === 'failed' || rClaim.outcome === 'daily_limit') {
    return unavailableFollowUp(
      rClaim.outcome === 'daily_limit' ? 'RENDITION_DAILY_LIMIT' : 'RENDITION_FAILED',
      false,
      row.id,
    );
  }
  if (!rClaim.renditionId || !rClaim.leaseToken) {
    return unavailableFollowUp('CLAIM_FAILED', true, row.id);
  }

  try {
    const safeQuestionOverride = localizedQuestionHint
      && (targetLocale !== 'en' || !hasCjkCharacters(localizedQuestionHint))
      ? localizedQuestionHint
      : undefined;
    const rendered = await dependencies.renderFollowUp({
      sourceLocale,
      targetLocale,
      sourceQuestion: row.question,
      sourceAnswer: row.answer_json,
      selectedFactSnapshot: sourceDetail.selected_fact_snapshot_json,
      ...(safeQuestionOverride ? { localizedQuestionOverride: safeQuestionOverride } : {}),
    });
    const finalized = await dependencies.renditions.finalize({
      renditionId: rClaim.renditionId,
      userId,
      leaseToken: rClaim.leaseToken,
      leaseEpoch: rClaim.leaseEpoch,
      payload: rendered.content as unknown as Record<string, unknown>,
      promptVersion: rendered.promptVersion || INSIGHT_CARD_FOLLOW_UP_RENDITION_PROMPT_VERSION,
      outputSchemaVersion: rendered.schemaVersion || INSIGHT_CARD_FOLLOW_UP_SCHEMA_VERSION,
      modelId: rendered.modelId,
      metrics: rendered.metrics as unknown as Record<string, unknown>,
    });
    if (!finalized) {
      const existing = await dependencies.renditions.findByTarget(userId, 'insight_follow_up', row.id, targetLocale);
      const existingRendered = readRenderedFollowUp(existing?.payload_json);
      if (existing?.status === 'ready' && existingRendered) {
        return readyFollowUp(row, targetLocale, existingRendered);
      }
      return unavailableFollowUp('LEASE_LOST', true, row.id);
    }
    return readyFollowUp(row, targetLocale, rendered.content);
  } catch (error) {
    return handleRenditionError(
      dependencies,
      'follow_up',
      row.id,
      rClaim.renditionId,
      userId,
      rClaim,
      error,
    ) as Promise<InsightFollowUpServiceResult>;
  }
}

async function pollFollowUp(
  dependencies: Dependencies,
  userId: string,
  generationId: string,
  locale?: SupportedLocale,
): Promise<InsightFollowUpServiceResult> {
  const targetLocale = parseOptionalLocale(locale);
  if (!isUuid(generationId)) throw new ValidationError('generation_id 必须是 UUID');
  const row = await dependencies.repository.findFollowUp(userId, generationId);
  if (!row) throw new NotFoundError('追问不存在');
  if (!isCurrentFollowUp(row)) return unavailableFollowUp('STALE_CONTRACT', false, row.id);
  if (row.status === 'ready') {
    const sourceLocale = normalizeStoredLocale(row.source_locale);
    if (sourceLocale === targetLocale) {
      return readyFollowUp(row, targetLocale);
    }
    const rendition = await dependencies.renditions.findByTarget(userId, 'insight_follow_up', row.id, targetLocale);
    if (rendition?.status === 'ready') {
      const rendered = readRenderedFollowUp(rendition.payload_json);
      if (!rendered) return unavailableFollowUp('READY_PAYLOAD_INVALID', false, row.id);
      return readyFollowUp(row, targetLocale, rendered);
    }
    if (rendition?.status === 'failed') {
      return unavailableFollowUp('RENDITION_FAILED', false, row.id);
    }
    const nowMs = dependencies.now().getTime();
    const active = rendition?.status === 'generating'
      && Boolean(rendition.lease_expires_at)
      && Date.parse(rendition.lease_expires_at!) > nowMs;
    if (active) {
      return {
        status: 'generating',
        generation_id: row.id,
        next_action: 'poll',
        retry_after_ms: POLL_RETRY_MS,
      };
    }
    return {
      status: 'retry_wait',
      generation_id: row.id,
      next_action: 'resume_post',
      retry_after_ms: rendition?.status === 'retry_wait' && rendition.next_attempt_at
        ? Math.max(0, Date.parse(rendition.next_attempt_at) - nowMs)
        : 500,
    };
  }
  if (row.status === 'failed') return unavailableFollowUp('GENERATION_FAILED', false, row.id);
  return pendingFromRow(row, dependencies.now()) as InsightFollowUpServiceResult;
}

async function readyDetail(
  dependencies: Dependencies,
  userId: string,
  row: InsightDetailRow,
  targetLocale?: SupportedLocale,
  renditionOverride?: {
    title: string;
    preview: string;
    body: string;
    fact_refs: string[];
    suggested_follow_ups: string[];
  },
  skipHistoryPersist = false,
): Promise<InsightDetailServiceResult> {
  if (!isCurrentDetail(row) || row.status !== 'ready' || !row.detail_json) {
    return unavailableDetail('READY_PAYLOAD_INVALID', false, row.id);
  }
  if (!skipHistoryPersist) {
    try {
      await dependencies.persistHistory(row);
    } catch (error) {
      console.error('[History] V2 洞察详情写入失败，继续返回 READY:', error);
    }
  }
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  const contentLocale = targetLocale ?? sourceLocale;
  const turns = (await dependencies.repository.findReadyConversation(userId, row.id))
    .sort((left, right) => Date.parse(left.created_at) - Date.parse(right.created_at));
  const turnsNeedingRendition = turns.filter(
    (turn) => normalizeStoredLocale(turn.source_locale ?? sourceLocale) !== contentLocale,
  );
  const turnRenditionMap = new Map<string, { question: string; answer: string }>();
  if (turnsNeedingRendition.length > 0) {
    try {
      const turnRenditions = await dependencies.renditions.findReadyByTargets(
        userId,
        'insight_follow_up',
        turnsNeedingRendition.map((turn) => turn.follow_up_id),
        contentLocale,
      );
      for (const rendition of turnRenditions) {
        const parsed = readRenderedFollowUp(rendition.payload_json);
        if (parsed) {
          turnRenditionMap.set(rendition.source_id, {
            question: parsed.question,
            answer: parsed.answer,
          });
        }
      }
    } catch {
      // Keep original conversation turns when rendition lookup is unavailable.
    }
  }
  const effectiveBody = renditionOverride ?? row.detail_json;
  const calibrationEnrichment = row.source_type === 'large'
    ? await dependencies.resolveCalibrationEnrichment({
      userId,
      profileId: row.profile_id,
      sourceRefId: `${row.source_batch_id}:${row.source_item_id}`,
      factRefs: Array.isArray(row.fact_refs_json) ? row.fact_refs_json.map(String) : [],
      sourceSnapshot: row.source_item_snapshot_json as Record<string, unknown>,
      locale: contentLocale,
    })
    : null;
  return {
    status: 'ready',
    generation_id: row.id,
    detail: {
      ...row.detail_json,
      title: effectiveBody.title,
      preview: effectiveBody.preview,
      body: effectiveBody.body,
      fact_refs: effectiveBody.fact_refs,
      suggested_follow_ups: effectiveBody.suggested_follow_ups,
      detail_id: row.id,
      source_type: row.source_type,
      source_batch_id: row.source_batch_id,
      source_item_id: row.source_item_id,
      content_locale: contentLocale,
      source_locale: sourceLocale,
      follow_ups: turns.map((turn) => {
        const localizedTurn = turnRenditionMap.get(turn.follow_up_id);
        return {
          follow_up_id: turn.follow_up_id,
          parent_follow_up_id: turn.parent_follow_up_id,
          question: localizedTurn?.question ?? turn.question,
          answer: localizedTurn?.answer ?? turn.answer,
          fact_refs: turn.fact_refs,
          created_at: turn.created_at,
        };
      }),
      ...(calibrationEnrichment?.groundingHeader ? { grounding_header: calibrationEnrichment.groundingHeader } : {}),
      ...(calibrationEnrichment?.memoryEcho ? { memory_echo: calibrationEnrichment.memoryEcho } : {}),
      ...(calibrationEnrichment?.verificationWindow ? { verification_window: calibrationEnrichment.verificationWindow } : {}),
    },
  };
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function readyFollowUp(
  row: InsightFollowUpRow,
  targetLocale?: SupportedLocale,
  renditionOverride?: { question: string; answer: string; fact_refs: string[] },
): InsightFollowUpServiceResult {
  if (!isCurrentFollowUp(row) || row.status !== 'ready' || !row.answer_json) {
    return unavailableFollowUp('READY_PAYLOAD_INVALID', false, row.id);
  }
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  const contentLocale = targetLocale ?? sourceLocale;
  return {
    status: 'ready',
    generation_id: row.id,
    follow_up: {
      ...row.answer_json,
      answer: renditionOverride?.answer ?? row.answer_json.answer,
      fact_refs: renditionOverride?.fact_refs ?? row.answer_json.fact_refs,
      follow_up_id: row.id,
      detail_id: row.detail_id,
      parent_follow_up_id: row.parent_follow_up_id,
      content_locale: contentLocale,
      source_locale: sourceLocale,
      question: renditionOverride?.question ?? row.question,
    },
  };
}

async function requiredDetail(dependencies: Dependencies, userId: string, id: string) {
  const row = await dependencies.repository.findDetail(userId, id);
  if (!row) throw new NotFoundError('详情不存在');
  return row;
}

async function requiredFollowUp(dependencies: Dependencies, userId: string, id: string) {
  const row = await dependencies.repository.findFollowUp(userId, id);
  if (!row) throw new NotFoundError('追问不存在');
  return row;
}

function pending(
  claim: { outcome: string; generationId: string; leaseExpiresAt: string | null; nextAttemptAt: string | null },
  now: Date,
) {
  const waiting = claim.outcome === 'wait';
  return {
    status: waiting ? 'retry_wait' as const : 'generating' as const,
    generation_id: claim.generationId,
    next_action: waiting ? 'resume_post' as const : 'poll' as const,
    retry_after_ms: waiting && claim.nextAttemptAt
      ? Math.max(0, Date.parse(claim.nextAttemptAt) - now.getTime())
      : POLL_RETRY_MS,
  };
}

function pendingFromRow(row: InsightDetailRow | InsightFollowUpRow, now: Date) {
  const active = row.status === 'generating'
    && Boolean(row.lease_expires_at)
    && Date.parse(row.lease_expires_at!) > now.getTime();
  const retryWait = row.status === 'retry_wait';
  return {
    status: retryWait ? 'retry_wait' as const : 'generating' as const,
    generation_id: row.id,
    next_action: active ? 'poll' as const : 'resume_post' as const,
    retry_after_ms: retryWait && row.next_attempt_at
      ? Math.max(0, Date.parse(row.next_attempt_at) - now.getTime())
      : POLL_RETRY_MS,
  };
}

async function handleGenerationError(
  dependencies: Dependencies,
  kind: 'detail' | 'follow_up',
  id: string,
  userId: string,
  claim: { leaseToken: string | null; leaseEpoch: number },
  error: unknown,
) {
  const classified = classify(error);
  const validationError = insightValidationError(error);
  if (process.env.NODE_ENV === 'production' && validationError) {
    console.warn('[insight-content] AI output structure invalid', {
      kind,
      code: validationError.code,
      error_detail: validationError.message.replace(/\s+/g, ' ').slice(0, 240),
    });
  }
  if (!claim.leaseToken) {
    return kind === 'detail'
      ? unavailableDetail('CLAIM_FAILED', true, id)
      : unavailableFollowUp('CLAIM_FAILED', true, id);
  }
  if (classified.retryable) {
    await dependencies.repository.markRetryWait({
      kind, id, userId, leaseToken: claim.leaseToken, leaseEpoch: claim.leaseEpoch,
      retryAfterSeconds: claim.leaseEpoch % 3 === 0 ? 900 : RETRY_WAIT_SECONDS, errorCode: classified.code, errorStage: 'generate',
      providerCalls: classified.providerCalls, providerInputBytes: classified.providerInputBytes,
      providerPromptTokens: classified.providerPromptTokens,
      providerBilledOutputTokens: classified.providerBilledOutputTokens,
    });
    return {
      status: 'retry_wait' as const,
      generation_id: id,
      next_action: 'resume_post' as const,
      retry_after_ms: (claim.leaseEpoch % 3 === 0 ? 900 : RETRY_WAIT_SECONDS) * 1_000,
    };
  }
  await dependencies.repository.markFailed({
    kind, id, userId, leaseToken: claim.leaseToken, leaseEpoch: claim.leaseEpoch,
    errorCode: classified.code, errorStage: 'generate',
    providerCalls: classified.providerCalls, providerInputBytes: classified.providerInputBytes,
    providerPromptTokens: classified.providerPromptTokens,
    providerBilledOutputTokens: classified.providerBilledOutputTokens,
  });
  return kind === 'detail'
    ? unavailableDetail('GENERATION_FAILED', false, id)
    : unavailableFollowUp('GENERATION_FAILED', false, id);
}

function insightValidationError(error: unknown): InsightCardContentValidationError | null {
  if (error instanceof InsightCardContentValidationError) return error;
  if (error instanceof InsightCardContentAiAttemptError) {
    return insightValidationError(error.causeError);
  }
  return null;
}

async function failInvalidFollowUpSource(
  dependencies: Dependencies,
  row: InsightFollowUpRow,
  userId: string,
  claim: { leaseToken: string | null; leaseEpoch: number },
  code: string,
): Promise<InsightFollowUpServiceResult> {
  if (claim.leaseToken) {
    await dependencies.repository.markFailed({
      kind: 'follow_up', id: row.id, userId, leaseToken: claim.leaseToken,
      leaseEpoch: claim.leaseEpoch, errorCode: code, errorStage: 'source',
      providerCalls: 0, providerInputBytes: 0,
      providerPromptTokens: 0, providerBilledOutputTokens: 0,
    });
  }
  return unavailableFollowUp(code, false, row.id);
}

function validateDetailInput(userId: string, input: ResolveInsightDetailRequest): void {
  if (!isUuid(userId) || !isUuid(input.source_batch_id)) throw new ValidationError('用户或源批次 ID 无效');
  if (!INSIGHT_SOURCE_TYPES.includes(input.source_type as never)) throw new ValidationError('source_type 无效');
  const item = input.source_item_id?.trim();
  if (!item || Array.from(item).length > 128 || Buffer.byteLength(item, 'utf8') > 512) {
    throw new ValidationError('source_item_id 无效');
  }
}

function validateFollowUpInput(
  userId: string,
  input: ResolveInsightFollowUpRequest,
): ResolveInsightFollowUpRequest {
  if (!isUuid(userId) || !isUuid(input.detail_id) || !isUuid(input.client_request_id)) {
    throw new ValidationError('用户、详情或请求 ID 无效');
  }
  if (input.parent_follow_up_id && !isUuid(input.parent_follow_up_id)) {
    throw new ValidationError('parent_follow_up_id 无效');
  }
  if (input.suggested_index !== undefined && input.suggested_index !== 0 && input.suggested_index !== 1) {
    throw new ValidationError('suggested_index 必须为 0 或 1');
  }
  if (typeof input.question !== 'string') throw new ValidationError('question 必须是文本');
  const question = input.question.trim().normalize('NFC');
  if (!question || Array.from(question).length > 200 || Buffer.byteLength(question, 'utf8') > 2_048) {
    throw new ValidationError('question 必须为1–200个字符');
  }
  return { ...input, question };
}

function normalizeQuestionForIdentity(question: string): string {
  return question.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('zh-CN');
}

function requiredFactRefs(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 12
    || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new ValidationError('源卡缺少可引用的命理事实');
  }
  return [...new Set(value as string[])];
}

function isCurrentDetail(row: InsightDetailRow): boolean {
  return row.contract_version === INSIGHT_CARD_CONTENT_CONTRACT_VERSION
    && row.output_schema_version === INSIGHT_CARD_DETAIL_SCHEMA_VERSION;
}

function isCurrentFollowUp(row: InsightFollowUpRow): boolean {
  return row.contract_version === INSIGHT_CARD_CONTENT_CONTRACT_VERSION
    && (
      row.prompt_version === INSIGHT_CARD_FOLLOW_UP_PROMPT_VERSION
      || row.prompt_version === INSIGHT_CARD_FOLLOW_UP_PROMPT_EN_VERSION
    )
    && row.output_schema_version === INSIGHT_CARD_FOLLOW_UP_SCHEMA_VERSION
    && row.model_id === insightContentModelIdentity();
}

function unavailableDetail(cause: string, retryable: boolean, generationId?: string): InsightDetailServiceResult {
  return generationId
    ? { status: 'unavailable', cause, retryable, generation_id: generationId }
    : { status: 'unavailable', cause, retryable };
}

function unavailableFollowUp(cause: string, retryable: boolean, generationId?: string): InsightFollowUpServiceResult {
  return generationId
    ? { status: 'unavailable', cause, retryable, generation_id: generationId }
    : { status: 'unavailable', cause, retryable };
}

function classify(error: unknown): {
  code: string;
  retryable: boolean;
  providerCalls: number;
  providerInputBytes: number;
  providerPromptTokens: number;
  providerBilledOutputTokens: number;
} {
  if (error instanceof InsightCardContentAiAttemptError) {
    const cause = classify(error.causeError);
    return {
      ...cause,
      providerCalls: error.providerCalls,
      providerInputBytes: error.inputBytes,
      providerPromptTokens: error.metrics?.prompt_tokens ?? 0,
      providerBilledOutputTokens: error.metrics?.billed_output_tokens ?? 0,
    };
  }
  if (error instanceof AiProviderError) {
    return {
      code: error.code.toUpperCase(),
      retryable: error.retryable,
      providerCalls: error.code === 'configuration' || error.code === 'input_too_large' ? 0 : 1,
      providerInputBytes: 0,
      providerPromptTokens: 0,
      providerBilledOutputTokens: 0,
    };
  }
  if (error instanceof InsightCardContentValidationError) {
    const terminal = new Set([
      'SOURCE_FACTS_INCOMPLETE',
      'TIME_FACTS_INCOMPLETE',
    ]);
    return {
      code: error.code,
      retryable: !terminal.has(error.code),
      providerCalls: 1,
      providerInputBytes: 0,
      providerPromptTokens: 0,
      providerBilledOutputTokens: 0,
    };
  }
  return {
    code: 'INTERNAL', retryable: true, providerCalls: 0, providerInputBytes: 0,
    providerPromptTokens: 0, providerBilledOutputTokens: 0,
  };
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function detailPromptVersion(sourceType: 'large' | 'medium'): string {
  return sourceType === 'large'
    ? INSIGHT_CARD_LARGE_DETAIL_PROMPT_VERSION
    : INSIGHT_CARD_MEDIUM_DETAIL_PROMPT_VERSION;
}

function detailPromptEnVersion(sourceType: 'large' | 'medium'): string {
  return sourceType === 'large'
    ? INSIGHT_CARD_LARGE_DETAIL_PROMPT_EN_VERSION
    : INSIGHT_CARD_MEDIUM_DETAIL_PROMPT_EN_VERSION;
}

function sourceTitle(sourceType: 'large' | 'medium', source: Record<string, unknown>): string {
  const value = sourceType === 'large' ? source.question : source.title;
  if (typeof value !== 'string' || !value.trim()) {
    throw new ValidationError('源卡标题无效');
  }
  return value.trim().normalize('NFC');
}

function sourcePreview(source: Record<string, unknown>): string {
  if (typeof source.preview !== 'string' || !source.preview.trim()) {
    throw new ValidationError('源卡预览无效');
  }
  return source.preview.trim().normalize('NFC');
}

async function handleRenditionError(
  dependencies: Dependencies,
  kind: 'detail' | 'follow_up',
  sourceId: string,
  renditionId: string,
  userId: string,
  claim: { leaseToken: string | null; leaseEpoch: number },
  error: unknown,
  accessState?: 'already_unlocked' | 'newly_unlocked',
) {
  const classified = classify(error);
  if (!claim.leaseToken) {
    return kind === 'detail'
      ? unavailableDetail('CLAIM_FAILED', true, sourceId)
      : unavailableFollowUp('CLAIM_FAILED', true, sourceId);
  }
  if (classified.retryable) {
    const retryAfterSeconds = claim.leaseEpoch % 3 === 0 ? 900 : RETRY_WAIT_SECONDS;
    await dependencies.renditions.markRetryWait({
      renditionId,
      userId,
      leaseToken: claim.leaseToken,
      leaseEpoch: claim.leaseEpoch,
      retryAfterSeconds,
      errorCode: classified.code,
    });
    return {
      status: 'retry_wait' as const,
      generation_id: sourceId,
      next_action: 'resume_post' as const,
      retry_after_ms: retryAfterSeconds * 1_000,
      ...(kind === 'detail' && accessState ? { access_state: accessState } : {}),
    };
  }
  await dependencies.renditions.markFailed({
    renditionId,
    userId,
    leaseToken: claim.leaseToken,
    leaseEpoch: claim.leaseEpoch,
    errorCode: classified.code,
  });
  return kind === 'detail'
    ? unavailableDetail('RENDITION_FAILED', false, sourceId)
    : unavailableFollowUp('RENDITION_FAILED', false, sourceId);
}

async function lookupLocalizedBatchHeader(
  dependencies: Dependencies,
  userId: string,
  sourceType: 'large' | 'medium',
  sourceBatchId: string,
  sourceItemId: string,
  targetLocale: SupportedLocale,
): Promise<{ title: string; preview: string } | undefined> {
  try {
    const batchKind = sourceType === 'large' ? 'recommendation_batch' : 'medium_batch';
    const rendition = await dependencies.renditions.findByTarget(userId, batchKind, sourceBatchId, targetLocale);
    if (!rendition || rendition.status !== 'ready' || !rendition.payload_json) return undefined;
    if (sourceType === 'large') {
      const deckCards = Array.isArray(rendition.payload_json.deck_cards)
        ? rendition.payload_json.deck_cards as Array<Record<string, unknown>>
        : [];
      const found = deckCards.find((card) => card.candidate_id === sourceItemId);
      if (found && typeof found.question === 'string' && typeof found.preview === 'string') {
        const title = found.question.trim().normalize('NFC');
        const preview = found.preview.trim().normalize('NFC');
        if (title && preview) return { title, preview };
      }
      return undefined;
    }
    const domains = Array.isArray(rendition.payload_json.domains)
      ? rendition.payload_json.domains as Array<{ cards?: Array<Record<string, unknown>> }>
      : [];
    for (const domain of domains) {
      const cards = Array.isArray(domain.cards) ? domain.cards : [];
      const found = cards.find((card) => card.content_id === sourceItemId);
      if (found && typeof found.title === 'string' && typeof found.preview === 'string') {
        const title = found.title.trim().normalize('NFC');
        const preview = found.preview.trim().normalize('NFC');
        if (title && preview) return { title, preview };
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function readRenderedDetail(payload: Record<string, unknown> | null | undefined): {
  title: string;
  preview: string;
  body: string;
  fact_refs: string[];
  suggested_follow_ups: string[];
} | null {
  if (!payload) return null;
  if (
    typeof payload.title !== 'string'
    || typeof payload.preview !== 'string'
    || typeof payload.body !== 'string'
    || !Array.isArray(payload.fact_refs)
    || !Array.isArray(payload.suggested_follow_ups)
  ) {
    return null;
  }
  return {
    title: payload.title,
    preview: payload.preview,
    body: payload.body,
    fact_refs: payload.fact_refs as string[],
    suggested_follow_ups: payload.suggested_follow_ups as string[],
  };
}

function readRenderedFollowUp(payload: Record<string, unknown> | null | undefined): {
  question: string;
  answer: string;
  fact_refs: string[];
} | null {
  if (!payload) return null;
  if (
    typeof payload.question !== 'string'
    || typeof payload.answer !== 'string'
    || !Array.isArray(payload.fact_refs)
  ) {
    return null;
  }
  return {
    question: payload.question,
    answer: payload.answer,
    fact_refs: payload.fact_refs as string[],
  };
}
