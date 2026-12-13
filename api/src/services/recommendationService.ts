import { resolveInsightProductDay, INSIGHT_TIMEZONE } from './insightProductDay';
import { createHash } from 'node:crypto';
import {
  RecommendationAggregatedInterestSignal,
  RecommendationBatchRow,
  RecommendationPreferenceSnapshot,
  RecommendationRepository,
  recommendationRepository,
} from '../database/repositories/RecommendationRepository';
import {
  ContentRenditionRepository,
  contentRenditionRepository,
} from '../database/repositories/ContentRenditionRepository';
import {
  RECOMMENDATION_CANDIDATE_POOL_VERSION,
  RECOMMENDATION_CONTRACT_VERSION,
  RECOMMENDATION_DISPLAY_DECK_COUNT,
  RECOMMENDATION_DOMAINS,
  RECOMMENDATION_ORCHESTRATOR_VERSION,
  RECOMMENDATION_PROMPT_EN_VERSION,
  RECOMMENDATION_PROMPT_VERSION,
  RECOMMENDATION_RENDITION_PROMPT_VERSION,
  RECOMMENDATION_TAXONOMY_VERSION,
  RECOMMENDATION_TOPIC_KEYS,
  RecommendationAiInput,
  RecommendationBatch,
  RecommendationBatchCards,
  RecommendationBatchResponse,
  RecommendationBehaviorEventType,
  RecommendationCandidate,
  JungianCognitiveFunction,
  RecommendationCandidatePool,
  RecommendationInterestSignal,
  RecommendationNextRequest,
  RecommendationNextResponse,
  RecommendationRelationshipStatus,
  RecommendationFactReference,
  RecommendationHardFactPackage,
  RecommendationPreferenceContext,
  RecommendationRealityContext,
  RecommendationSelectionContext,
  RecommendationTimeWindow,
} from '../models/Recommendation';
import { MediumInsightFactReference } from '../models/MediumInsight';
import { userRepository } from '../database/repositories/UserRepository';
import { getBaziDailyFortuneEngineBundle } from './baziService';
import {
  buildDailyFortuneFactPackage,
  DailyFortuneFactError,
} from './dailyFortuneService';
import { DailyFortuneFactPackage } from '../models/DailyFortune';
import { BaziProfile } from '../models/BaziProfile';
import { AiProviderError } from '../utils/openRouterClient';
import {
  generateRecommendationCandidatesWithAi,
  renderRecommendationBatchWithAi,
} from '../utils/recommendationAi';
import {
  SupportedLocale,
  normalizeStoredLocale,
  parseOptionalLocale,
} from '../utils/locale';
import { NotFoundError, ValidationError } from '../utils/errors';
import { allowsTestMembership, getContentAccess } from './contentAccessService';
import { buildCreditOffer, withReservedCredits } from './creditsLedgerService';
import { resolveAiExecutionPlan } from '../utils/aiModelRouter';
import {
  buildRecommendationTimeWindows,
  projectRecommendationInteraction,
  projectRecommendationPillar,
  RecommendationTimeWindowBudgetError,
} from './recommendationTimeWindows';
import {
  MediumInsightFactError,
  projectMediumInsightFacts,
} from './mediumInsightFactProjector';

const OUTPUT_SCHEMA_VERSION = 'recommendation_output_v5';
const LEGACY_OUTPUT_SCHEMA_VERSION = 'recommendation_output_v4';
const DEFAULT_RETRY_AFTER_SECONDS = 60;
const DEFAULT_JOIN_RETRY_MS = 1_000;
const RECOMMENDATION_GENERATION_LEASE_TTL_SECONDS = 150;

export interface ResolveRecommendationsInput extends RecommendationNextRequest {
  request_id: string;
}

export interface RecordRecommendationEventInput {
  event_id: string;
  batch_id: string;
  candidate_id: string;
  event_type: RecommendationBehaviorEventType;
  session_id: string;
  dwell_ms?: number;
}

export type RecommendationServiceResult = RecommendationNextResponse & {
  effective_date?: string;
  timezone?: string;
  next_boundary_at?: string;
  retryable?: boolean;
};

export interface RecommendationEventServiceResult {
  accepted: boolean;
  duplicate: boolean;
}

interface RecommendationServiceDependencies {
  batches: Pick<
    RecommendationRepository,
    'claim'
      | 'findById'
      | 'finalize'
      | 'markRetryWait'
      | 'release'
      | 'getPreferenceSnapshot'
      | 'recordEvent'
  > & Partial<Pick<RecommendationRepository, 'findLatestReadyWithExposureCount'>>;
  renditions: Pick<
    ContentRenditionRepository,
    'claim'
      | 'findById'
      | 'findByTarget'
      | 'finalize'
      | 'markRetryWait'
      | 'markFailed'
  >;
  getEngineBundle: typeof getBaziDailyFortuneEngineBundle;
  getUser: typeof userRepository.findById;
  generateCandidates: typeof generateRecommendationCandidatesWithAi;
  renderBatch: typeof renderRecommendationBatchWithAi;
  getAccess?: typeof getContentAccess;
  now: () => Date;
  generationEnabled: () => boolean;
}

const defaultDependencies: RecommendationServiceDependencies = {
  batches: recommendationRepository,
  renditions: contentRenditionRepository,
  getEngineBundle: getBaziDailyFortuneEngineBundle,
  getUser: userRepository.findById.bind(userRepository),
  generateCandidates: generateRecommendationCandidatesWithAi,
  renderBatch: renderRecommendationBatchWithAi,
  getAccess: getContentAccess,
  now: () => new Date(),
  // Generation is explicitly enabled per environment. Disabled means a clear
  // unavailable state; callers must not substitute mock or legacy content.
  generationEnabled: () => readBooleanFlag('RECOMMENDATIONS_V1_ENABLED', false),
};

export function createRecommendationService(
  overrides: Partial<RecommendationServiceDependencies> = {},
) {
  const dependencies = { ...defaultDependencies, ...overrides };

  return {
    resolveRecommendations: (
      userId: string,
      input: ResolveRecommendationsInput,
    ): Promise<RecommendationServiceResult> =>
      resolveRecommendationsWithDependencies(dependencies, userId, input),
    getRecommendationBatch: (
      userId: string,
      batchId: string,
      locale?: SupportedLocale,
    ): Promise<RecommendationBatchResponse> =>
      getRecommendationBatchWithDependencies(dependencies, userId, batchId, locale),
    recordRecommendationEvent: (
      userId: string,
      input: RecordRecommendationEventInput,
    ): Promise<RecommendationEventServiceResult> =>
      recordRecommendationEventWithDependencies(dependencies, userId, input),
  };
}

const defaultService = createRecommendationService();

export const resolveRecommendations = defaultService.resolveRecommendations;
export const getRecommendationBatch = defaultService.getRecommendationBatch;
export const recordRecommendationEvent = defaultService.recordRecommendationEvent;

async function resolveRecommendationsWithDependencies(
  dependencies: RecommendationServiceDependencies,
  userId: string,
  input: ResolveRecommendationsInput,
): Promise<RecommendationServiceResult> {
  const targetLocale = parseOptionalLocale(input.locale);
  validateResolveInput(userId, input);
  input = { ...input, timezone: INSIGHT_TIMEZONE };
  const dateContext = resolveInsightProductDay(dependencies.now());
  const [bundle, user] = await Promise.all([
    dependencies.getEngineBundle(userId, input.bazi_profile_id, dateContext.effectiveDate),
    dependencies.getUser(userId),
  ]);

  let facts: DailyFortuneFactPackage;
  try {
    facts = buildDailyFortuneFactPackage(
      bundle,
      dateContext.effectiveDate,
      input.timezone,
      user,
    );
  } catch (error) {
    if (error instanceof DailyFortuneFactError) {
      return unavailable('FACTS_INCOMPLETE', true);
    }
    throw error;
  }

  if (!isEffectiveDateCurrent(dependencies, input.timezone, dateContext.effectiveDate)) {
    return unavailable('DATE_ROLLED_OVER', true);
  }

  if (!dependencies.generationEnabled()) {
    return unavailable('GENERATION_DISABLED', false);
  }

  const realityContext = buildRealityContext(facts);
  let structureFacts: MediumInsightFactReference[];
  try {
    const projection = projectMediumInsightFacts({
      profile: bundle.profile,
      facts,
      zipingStructureFacts: bundle.zipingStructureFacts,
    });
    const foundationSources = new Set([
      'month_command',
      'day_master_capacity',
      'pattern_candidates',
      'yongshen_basis',
    ]);
    structureFacts = projection.snapshot.facts.filter((fact) => (
      foundationSources.has(fact.source) || fact.source === 'storage_event'
    ));
    if ([...foundationSources].some((source) => (
      structureFacts.filter((fact) => fact.source === source).length !== 1
    ))) {
      return unavailable('FACTS_INCOMPLETE', false);
    }
  } catch (error) {
    if (error instanceof MediumInsightFactError) {
      return unavailable(error.code, false);
    }
    throw error;
  }

  // This is the recommendation content identity for a profile, not merely its
  // updated_at timestamp. It changes when deterministic birth/chart facts or
  // the declared user context that AI can see changes, while harmless metadata
  // edits or volatile calibration understanding snapshots can reuse an equivalent same-day batch.
  const { saved_understanding: _volatileSavedUnderstanding, ...declaredRealityContext } = realityContext;
  const profileRevisionHash = sha256(canonicalJson({
    contract_version: RECOMMENDATION_CONTRACT_VERSION,
    output_schema_version: OUTPUT_SCHEMA_VERSION,
    prompt_version: RECOMMENDATION_PROMPT_VERSION,
    taxonomy_version: RECOMMENDATION_TAXONOMY_VERSION,
    profile: profileRevisionPayload(bundle.profile),
    structure_facts: structureFacts,
    reality_context: declaredRealityContext,
  }));
  const legacyV4ProfileRevisionHash = sha256(canonicalJson({
    contract_version: RECOMMENDATION_CONTRACT_VERSION,
    output_schema_version: LEGACY_OUTPUT_SCHEMA_VERSION,
    prompt_version: RECOMMENDATION_PROMPT_VERSION,
    taxonomy_version: RECOMMENDATION_TAXONOMY_VERSION,
    profile: profileRevisionPayload(bundle.profile),
    structure_facts: structureFacts,
    reality_context: declaredRealityContext,
  }));

  const fundingSource = input.payment_mode === 'credits' ? 'credits' : 'quota';
  const triggerReason = input.trigger_reason ?? (fundingSource === 'credits' ? 'credits' : 'initial');
  const batchSeq = input.batch_seq ?? 1;
  const access = dependencies.getAccess ? await dependencies.getAccess(userId).catch(() => null) : null;
  const isMember = access?.plan === 'member';

  // Smart day rollover: if this is an initial quota load and the user still has an
  // unfinished recent READY batch (< 10 valid exposures with dwell_ms >= 1500), reuse it.
  if (
    triggerReason === 'initial'
    && fundingSource === 'quota'
    && !input.after_batch_id
    && batchSeq === 1
    && dependencies.batches.findLatestReadyWithExposureCount
  ) {
    const latest = await dependencies.batches.findLatestReadyWithExposureCount({
      userId,
      profileId: input.bazi_profile_id,
      profileRevisionHash,
      profileRevisionHashes: [profileRevisionHash, legacyV4ProfileRevisionHash],
    }).catch(() => null);
    if (
      latest
      && latest.batch.effective_date !== dateContext.effectiveDate
      && latest.validExposureCount < 10
      && latest.batch.input_snapshot_json
    ) {
      return resolveReadyRecommendationBatchForLocale(
        dependencies,
        latest.batch,
        latest.batch.input_snapshot_json,
        targetLocale,
        dateContext.nextBoundaryAt,
      );
    }
  }

  const preferenceSnapshot = await dependencies.batches.getPreferenceSnapshot({
    userId,
    profileId: input.bazi_profile_id,
    sessionId: input.session_id,
    now: dependencies.now().toISOString(),
  });

  let timeWindows: RecommendationTimeWindow[];
  try {
    timeWindows = buildRecommendationTimeWindows({
      profile: bundle.profile,
      currentFacts: facts,
      timeWindowHistory: preferenceSnapshot.time_window_history,
    });
  } catch (error) {
    if (error instanceof RecommendationTimeWindowBudgetError) {
      return unavailable('TIME_WINDOW_BUDGET_EXCEEDED', false);
    }
    throw error;
  }

  const aiInput = buildRecommendationAiInput({
    facts,
    effectiveDate: dateContext.effectiveDate,
    timezone: input.timezone,
    timeWindows,
    structureFacts,
    realityContext,
    preferenceSnapshot,
  });
  const inputHash = sha256(canonicalJson(aiInput));
  const generationKey = sha256(canonicalJson({
    user_id: userId,
    profile_id: input.bazi_profile_id,
    effective_date: dateContext.effectiveDate,
    timezone: input.timezone,
    input_hash: inputHash,
    profile_revision_hash: profileRevisionHash,
    contract_version: RECOMMENDATION_CONTRACT_VERSION,
    prompt_version: RECOMMENDATION_PROMPT_VERSION,
    taxonomy_version: RECOMMENDATION_TAXONOMY_VERSION,
    ...(batchSeq > 1 ? { batch_seq: batchSeq } : {}),
    ...(input.after_batch_id ? { after_batch_id: input.after_batch_id } : {}),
  }));

  const runClaimAndGenerate = async (creditReservationId: string | null): Promise<RecommendationServiceResult> => {
    const claim = await dependencies.batches.claim({
      generationKey,
      userId,
      profileId: input.bazi_profile_id,
      ...(input.after_batch_id ? { afterBatchId: input.after_batch_id } : {}),
      effectiveDate: dateContext.effectiveDate,
      profileRevisionHash,
      profileUpdatedAt: bundle.profile.updated_at,
      generationTimezone: input.timezone,
      inputHash,
      validUntil: dateContext.nextBoundaryAt,
      leaseTtlSeconds: RECOMMENDATION_GENERATION_LEASE_TTL_SECONDS,
      batchSeq,
      triggerReason,
      fundingSource,
      creditReservationId,
      allowSandbox: allowsTestMembership(userId),
      ...(targetLocale !== 'zh-Hans' ? { sourceLocale: targetLocale } : {}),
    });

    if (claim.outcome === 'ready') {
      const row = await requiredBatch(dependencies, userId, claim.batchId);
      if (!isEffectiveDateCurrent(dependencies, input.timezone, dateContext.effectiveDate)) {
        return unavailable('DATE_ROLLED_OVER', true);
      }
      return resolveReadyRecommendationBatchForLocale(
        dependencies,
        row,
        aiInput,
        targetLocale,
        dateContext.nextBoundaryAt,
      );
    }

    if (claim.outcome === 'join') {
      return generatingResult(
        claim.batchId,
        dateContext.effectiveDate,
        input.timezone,
        dateContext.nextBoundaryAt,
        retryDelayMs(claim.leaseExpiresAt, dependencies.now()),
      );
    }

    if (claim.outcome === 'wait' || claim.outcome === 'cooldown') {
      return retryWaitResult(
        claim.batchId,
        dateContext.effectiveDate,
        input.timezone,
        dateContext.nextBoundaryAt,
        retryDelayMs(claim.nextAttemptAt, dependencies.now()),
        claim.outcome === 'cooldown' ? 'BATCH_COOLDOWN' : undefined,
      );
    }

    if (claim.outcome === 'busy') {
      return unavailable(
        'GENERATION_BUSY',
        true,
        claim.batchId || undefined,
        DEFAULT_JOIN_RETRY_MS,
      );
    }

    if (claim.outcome === 'daily_limit' || claim.outcome === 'quota_exhausted' || claim.outcome === 'membership_required') {
      const available = access?.credits?.available_balance ?? 0;
      return {
        ...unavailable(claim.outcome === 'membership_required' ? 'MEMBERSHIP_REQUIRED' : 'QUOTA_EXHAUSTED', false),
        credit_offer: buildCreditOffer('large_cover_batch', isMember, available) as unknown as Record<string, unknown>,
      };
    }

    if (claim.outcome === 'attempt_limit') {
      return unavailable('GENERATION_ATTEMPT_LIMIT_REACHED', false, claim.batchId || undefined);
    }

    if (claim.outcome === 'global_limit') {
      return unavailable('GLOBAL_GENERATION_BUDGET_REACHED', false, claim.batchId || undefined);
    }

    const batchId = requireText(claim.batchId, 'Recommendation owner claim 缺少 batch id');
    const leaseToken = requireText(claim.leaseToken, 'Recommendation owner claim 缺少 lease token');
    const existingParent = claim.outcome === 'owner_takeover'
      ? await dependencies.batches.findById(userId, batchId)
      : null;
    const parentLocale = existingParent
      ? normalizeStoredLocale(existingParent.source_locale)
      : targetLocale;

    const executionPlan = resolveAiExecutionPlan({
      isMember,
      module: 'recommendation_batch',
      fundingSource,
      triggerReason,
      locale: parentLocale,
    });

    let generatedPool;
    try {
      generatedPool = await dependencies.generateCandidates(
        aiInput,
        undefined,
        undefined,
        parentLocale,
        executionPlan,
      );
    } catch (error) {
      const failure = classifyAiFailure(error);
      if (process.env.NODE_ENV === 'production' && error instanceof AiProviderError) {
        console.warn('[recommendations] AI generation rejected', {
          code: error.code,
          provider_status: error.providerStatus ?? null,
          finish_reason: error.finishReason ?? null,
          provider_detail: error.providerDetail ?? null,
          error_detail: error.message.replace(/\s+/g, ' ').slice(0, 500),
        });
      } else if (process.env.NODE_ENV === 'production') {
        console.warn('[recommendations] AI generation failed with an unexpected error');
      }
      if (!failure.retryable) {
        await dependencies.batches.release({
          batchId,
          userId,
          leaseToken,
          leaseEpoch: claim.leaseEpoch,
        });
        return unavailable(failure.cause, false);
      }
      await dependencies.batches.markRetryWait({
        batchId,
        userId,
        leaseToken,
        leaseEpoch: claim.leaseEpoch,
        retryAfterSeconds: claim.leaseEpoch % 3 === 0 ? 900 : DEFAULT_RETRY_AFTER_SECONDS,
      });
      return retryWaitResult(
        batchId,
        dateContext.effectiveDate,
        input.timezone,
        dateContext.nextBoundaryAt,
        (claim.leaseEpoch % 3 === 0 ? 900 : DEFAULT_RETRY_AFTER_SECONDS) * 1_000,
        failure.cause,
      );
    }

    const candidatePool: RecommendationCandidatePool = {
      pool_version: RECOMMENDATION_CANDIDATE_POOL_VERSION,
      candidates: generatedPool.candidates,
    };
    const cards = displayCompleteDeck(candidatePool.candidates);

    const finalized = await dependencies.batches.finalize({
      batchId,
      userId,
      leaseToken,
      leaseEpoch: claim.leaseEpoch,
      inputSnapshot: aiInput,
      cards,
      candidatePool,
      selectionContext: buildSelectionContext(preferenceSnapshot),
      generationMetrics: generatedPool.generation_metrics,
      promptVersion: parentLocale === 'en'
        ? RECOMMENDATION_PROMPT_EN_VERSION
        : RECOMMENDATION_PROMPT_VERSION,
      outputSchemaVersion: OUTPUT_SCHEMA_VERSION,
      taxonomyVersion: RECOMMENDATION_TAXONOMY_VERSION,
      modelId: executionPlan.model,
    });
    const row = await dependencies.batches.findById(userId, batchId);
    if (!finalized && (!row || row.status !== 'ready')) {
      await dependencies.batches.release({
        batchId,
        userId,
        leaseToken,
        leaseEpoch: claim.leaseEpoch,
      });
      return unavailable('FINALIZE_FENCED', true, batchId, DEFAULT_JOIN_RETRY_MS);
    }
    if (!row || row.status !== 'ready') {
      return unavailable('PERSISTENCE_INCOMPLETE', true, batchId, DEFAULT_JOIN_RETRY_MS);
    }
    if (!isEffectiveDateCurrent(dependencies, input.timezone, dateContext.effectiveDate)) {
      return unavailable('DATE_ROLLED_OVER', true);
    }
    return resolveReadyRecommendationBatchForLocale(
      dependencies,
      row,
      aiInput,
      targetLocale,
      dateContext.nextBoundaryAt,
    );
  };

  if (fundingSource === 'credits') {
    const wrapped = await withReservedCredits({
      userId,
      sku: 'large_cover_batch',
      isMember,
      idempotencyKey: input.idempotency_key || generationKey,
      source: 'large_cover_batch',
      metadata: { effective_date: dateContext.effectiveDate, batch_seq: batchSeq },
      work: (reservation) => runClaimAndGenerate(reservation.reservation_id),
      shouldCommit: (res) => res.status === 'ready',
      resolveSourceId: (res) => res.batch?.batch_id ?? res.generation_id ?? null,
    });
    return wrapped.result;
  }

  return runClaimAndGenerate(null);
}

async function resolveReadyRecommendationBatchForLocale(
  dependencies: RecommendationServiceDependencies,
  row: RecommendationBatchRow,
  fallbackAiInput: RecommendationAiInput,
  targetLocale: SupportedLocale,
  nextBoundaryAt: string,
): Promise<RecommendationServiceResult> {
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  if (sourceLocale === targetLocale) {
    return readyResult(row, nextBoundaryAt);
  }
  if (!row.cards_json) {
    return unavailable('PERSISTENCE_INCOMPLETE', false, row.id);
  }

  const rClaim = await dependencies.renditions.claim({
    userId: row.user_id,
    sourceKind: 'recommendation_batch',
    sourceId: row.id,
    sourceLocale,
    targetLocale,
  });

  if (rClaim.outcome === 'ready') {
    const rendition = await dependencies.renditions.findByTarget(
      row.user_id,
      'recommendation_batch',
      row.id,
      targetLocale,
    );
    const renderedCards = readRenditionCards(rendition?.payload_json);
    if (!rendition || rendition.status !== 'ready' || !renderedCards) {
      return unavailable('RENDITION_INCOMPLETE', true, row.id, DEFAULT_JOIN_RETRY_MS);
    }
    return readyResult(row, nextBoundaryAt, {
      cards: renderedCards,
      contentLocale: targetLocale,
    });
  }

  if (rClaim.outcome === 'join') {
    return generatingResult(
      row.id,
      row.effective_date,
      row.generation_timezone,
      nextBoundaryAt,
      retryDelayMs(rClaim.leaseExpiresAt, dependencies.now()),
    );
  }

  if (rClaim.outcome === 'wait') {
    return retryWaitResult(
      row.id,
      row.effective_date,
      row.generation_timezone,
      nextBoundaryAt,
      retryDelayMs(rClaim.nextAttemptAt, dependencies.now()),
    );
  }

  if (rClaim.outcome === 'busy') {
    return unavailable('GENERATION_BUSY', true, row.id, DEFAULT_JOIN_RETRY_MS);
  }

  if (rClaim.outcome === 'failed' || rClaim.outcome === 'daily_limit') {
    return unavailable(
      rClaim.outcome === 'daily_limit' ? 'RENDITION_DAILY_LIMIT' : 'RENDITION_FAILED',
      false,
      row.id,
    );
  }

  const renditionId = requireText(rClaim.renditionId, 'Recommendation rendition claim 缺少 id');
  const leaseToken = requireText(rClaim.leaseToken, 'Recommendation rendition claim 缺少 lease token');

  try {
    const rendered = await dependencies.renderBatch({
      sourceCards: row.cards_json.deck_cards,
      inputSnapshot: row.input_snapshot_json ?? fallbackAiInput,
      sourceLocale,
      targetLocale,
    });
    const finalized = await dependencies.renditions.finalize({
      renditionId,
      userId: row.user_id,
      leaseToken,
      leaseEpoch: rClaim.leaseEpoch,
      payload: rendered.cards as unknown as Record<string, unknown>,
      promptVersion: rendered.promptVersion || RECOMMENDATION_RENDITION_PROMPT_VERSION,
      outputSchemaVersion: rendered.outputSchemaVersion || OUTPUT_SCHEMA_VERSION,
      modelId: rendered.modelId || readModelId(),
      metrics: rendered.metrics,
    });
    if (!finalized) {
      const existing = await dependencies.renditions.findByTarget(
        row.user_id,
        'recommendation_batch',
        row.id,
        targetLocale,
      );
      const existingCards = readRenditionCards(existing?.payload_json);
      if (existing?.status === 'ready' && existingCards) {
        return readyResult(row, nextBoundaryAt, {
          cards: existingCards,
          contentLocale: targetLocale,
        });
      }
      return unavailable('FINALIZE_FENCED', true, row.id, DEFAULT_JOIN_RETRY_MS);
    }
    if (!isEffectiveDateCurrent(dependencies, row.generation_timezone, row.effective_date)) {
      return unavailable('DATE_ROLLED_OVER', true);
    }
    return readyResult(row, nextBoundaryAt, {
      cards: rendered.cards,
      contentLocale: targetLocale,
    });
  } catch (error) {
    const failure = classifyAiFailure(error);
    if (!failure.retryable) {
      await dependencies.renditions.markFailed({
        renditionId,
        userId: row.user_id,
        leaseToken,
        leaseEpoch: rClaim.leaseEpoch,
        errorCode: failure.cause,
      });
      return unavailable(failure.cause, false, row.id);
    }
    const retryAfterSeconds = rClaim.leaseEpoch % 3 === 0 ? 900 : DEFAULT_RETRY_AFTER_SECONDS;
    await dependencies.renditions.markRetryWait({
      renditionId,
      userId: row.user_id,
      leaseToken,
      leaseEpoch: rClaim.leaseEpoch,
      retryAfterSeconds,
      errorCode: failure.cause,
    });
    return retryWaitResult(
      row.id,
      row.effective_date,
      row.generation_timezone,
      nextBoundaryAt,
      retryAfterSeconds * 1_000,
      failure.cause,
    );
  }
}

async function getRecommendationBatchWithDependencies(
  dependencies: RecommendationServiceDependencies,
  userId: string,
  batchId: string,
  locale?: SupportedLocale,
): Promise<RecommendationBatchResponse> {
  const targetLocale = parseOptionalLocale(locale);
  if (!userId.trim() || !batchId.trim()) {
    throw new ValidationError('batch_id 是必填参数');
  }
  const row = await dependencies.batches.findById(userId, batchId);
  if (!row) {
    return { status: 'missing', generation_id: batchId };
  }
  const dateContext = resolveInsightProductDay(dependencies.now());
  if (dateContext.effectiveDate !== row.effective_date) {
    return { status: 'missing', generation_id: row.id };
  }
  if (row.status === 'ready') {
    if (
      row.taxonomy_version !== RECOMMENDATION_TAXONOMY_VERSION
      || (row.output_schema_version !== OUTPUT_SCHEMA_VERSION && row.output_schema_version !== LEGACY_OUTPUT_SCHEMA_VERSION)
    ) {
      return { status: 'missing', generation_id: row.id };
    }
    const sourceLocale = normalizeStoredLocale(row.source_locale);
    if (sourceLocale === targetLocale) {
      return {
        status: 'ready',
        generation_id: row.id,
        batch: { ...toBatch(row), product_day: row.effective_date, next_refresh_at: resolveInsightProductDay(dependencies.now()).nextBoundaryAt },
      };
    }

    const rendition = await dependencies.renditions.findByTarget(
      userId,
      'recommendation_batch',
      row.id,
      targetLocale,
    );
    if (rendition?.status === 'ready') {
      const renderedCards = readRenditionCards(rendition.payload_json);
      if (!renderedCards) {
        return { status: 'missing', generation_id: row.id };
      }
      return {
        status: 'ready',
        generation_id: row.id,
        batch: {
          ...toBatch(row, { cards: renderedCards, contentLocale: targetLocale }),
          product_day: row.effective_date,
          next_refresh_at: resolveInsightProductDay(dependencies.now()).nextBoundaryAt,
        },
      };
    }
    if (rendition?.status === 'failed') {
      return { status: 'missing', generation_id: row.id };
    }
    if (
      rendition?.status === 'generating'
      && rendition.lease_expires_at
      && new Date(rendition.lease_expires_at) > dependencies.now()
    ) {
      return {
        status: 'generating',
        generation_id: row.id,
        retry_after_ms: retryDelayMs(rendition.lease_expires_at, dependencies.now()),
        next_action: 'poll',
      };
    }
    return {
      status: 'retry_wait',
      generation_id: row.id,
      retry_after_ms: rendition?.status === 'retry_wait' && rendition.next_attempt_at
        ? retryDelayMs(rendition.next_attempt_at, dependencies.now())
        : 500,
      next_action: 'resume_post',
    };
  }
  if (row.status === 'retry_wait') {
    return {
      status: 'retry_wait',
      generation_id: row.id,
      retry_after_ms: retryDelayMs(row.next_attempt_at, dependencies.now()),
    };
  }
  if (!row.lease_expires_at || new Date(row.lease_expires_at) <= dependencies.now()) {
    // The persisted same-day task still exists. POST resumes its fenced lease; GET never generates.
    return { status: 'generating', generation_id: row.id, retry_after_ms: 0 };
  }
  return {
    status: 'generating',
    generation_id: row.id,
    retry_after_ms: retryDelayMs(row.lease_expires_at, dependencies.now()),
  };
}

async function recordRecommendationEventWithDependencies(
  dependencies: RecommendationServiceDependencies,
  userId: string,
  input: RecordRecommendationEventInput,
): Promise<RecommendationEventServiceResult> {
  validateEventInput(userId, input);
  const outcome = await dependencies.batches.recordEvent({
    eventId: input.event_id,
    userId,
    batchId: input.batch_id,
    sessionId: input.session_id,
    candidateId: input.candidate_id,
    eventType: input.event_type,
    ...(input.dwell_ms !== undefined ? { dwellMs: input.dwell_ms } : {}),
  });
  return {
    accepted: true,
    duplicate: outcome === 'duplicate',
  };
}

function buildRecommendationAiInput(input: {
  facts: DailyFortuneFactPackage;
  effectiveDate: string;
  timezone: string;
  timeWindows: RecommendationTimeWindow[];
  structureFacts: MediumInsightFactReference[];
  realityContext: RecommendationRealityContext;
  preferenceSnapshot: RecommendationPreferenceSnapshot;
}): RecommendationAiInput {
  const hardFacts = projectRecommendationHardFacts(input.facts);
  const availableFactRefs = [
    ...buildNatalFactReferences(hardFacts),
    ...input.timeWindows.flatMap(buildTimeWindowFactReferences),
  ];
  return {
    contract_version: RECOMMENDATION_CONTRACT_VERSION,
    taxonomy_version: RECOMMENDATION_TAXONOMY_VERSION,
    effective_date: input.effectiveDate,
    timezone: input.timezone,
    fortune_facts: hardFacts,
    structure_facts: input.structureFacts,
    time_windows: input.timeWindows,
    available_fact_refs: availableFactRefs,
    reality_context: input.realityContext,
    preference_context: buildPreferenceContext(input.preferenceSnapshot),
    content_history: input.preferenceSnapshot.content_history,
    time_window_history: input.preferenceSnapshot.time_window_history.filter((item) => (
      input.timeWindows.some((window) => window.window_key === item.window_key)
    )),
  };
}

function buildNatalFactReferences(
  facts: RecommendationHardFactPackage,
): RecommendationFactReference[] {
  return [
    ...facts.natal.pillars.map((pillar) => ({
      ref: `natal:pillar:${pillar.position}`,
      valid_from: facts.profile.birth_date,
      valid_until: null,
    })),
    ...facts.mingli_interactions.natal.map((interaction) => ({
      ref: `natal:interaction:${interaction.id}`,
      valid_from: facts.profile.birth_date,
      valid_until: null,
    })),
  ];
}

function buildTimeWindowFactReferences(
  window: RecommendationTimeWindow,
): RecommendationFactReference[] {
  const validity = {
    valid_from: window.target_window.valid_from,
    valid_until: window.target_window.valid_until,
  };
  return [
    {
      ref: `time:${window.window_key}:timing`,
      ...validity,
    },
    ...window.interactions.map((interaction) => ({
      ref: `time:${window.window_key}:interaction:${interaction.id}`,
      ...validity,
    })),
  ];
}

function projectRecommendationHardFacts(
  facts: DailyFortuneFactPackage,
): RecommendationHardFactPackage {
  return {
    contract_version: facts.contract_version,
    effective_date: facts.effective_date,
    timezone: facts.timezone,
    day_boundary: facts.day_boundary,
    profile: facts.profile,
    natal: {
      pillars: facts.natal.pillars.map(projectRecommendationPillar),
      day_master: facts.natal.day_master,
    },
    mingli_interactions: {
      rule_version: facts.mingli_interactions.rule_version,
      natal: facts.mingli_interactions.natal.map(projectRecommendationInteraction),
    },
  };
}

function addSmoothedOpenRates(
  signals: RecommendationAggregatedInterestSignal[],
): RecommendationInterestSignal[] {
  return signals.filter((signal) => (
    (signal.dimension !== 'domain' || RECOMMENDATION_DOMAINS.some((domain) => domain === signal.key))
    && (signal.dimension !== 'topic_key' || RECOMMENDATION_TOPIC_KEYS.some((topic) => topic === signal.key))
  )).map((signal) => ({
    ...signal,
    // This is an AI input feature, not a server-side recommendation score. A
    // first open therefore remains a weak clue until it has enough exposure.
    smoothed_open_rate: roundSignal(
      (1 + signal.opens) / (4 + Math.max(signal.exposures, signal.opens)),
    ),
  }));
}

function buildPreferenceContext(
  snapshot: RecommendationPreferenceSnapshot,
): RecommendationPreferenceContext {
  return {
    recent_14d: addSmoothedOpenRates(snapshot.recent_14d),
    long_term_90d: addSmoothedOpenRates(snapshot.long_term_90d),
    current_session_opens: snapshot.current_session_opens.filter((open) => (
      RECOMMENDATION_DOMAINS.includes(open.content_profile.domain)
      && RECOMMENDATION_TOPIC_KEYS.includes(open.content_profile.topic_key)
    )).map((open) => ({
      ...open,
      primary_time_window_key: open.primary_time_window_key ?? null,
      referenced_window_keys: open.referenced_window_keys || [],
    })),
  };
}

function buildSelectionContext(
  snapshot: RecommendationPreferenceSnapshot,
): RecommendationSelectionContext {
  return {
    orchestrator_version: RECOMMENDATION_ORCHESTRATOR_VERSION,
    source: 'ai_generation',
    preference_context: buildPreferenceContext(snapshot),
  };
}

function displayCompleteDeck(candidates: RecommendationCandidate[]): RecommendationBatchCards {
  if (candidates.length !== RECOMMENDATION_DISPLAY_DECK_COUNT) {
    throw new Error('推荐批次必须包含完整的30张卡片');
  }
  return {
    deck_cards: [...candidates].sort((left, right) => left.pool_position - right.pool_position)
      .map((candidate, position) => ({ ...candidate, position, surface: 'deck' })),
    center_cards: [],
  };
}

function normalizeRelationshipStatus(
  facts: DailyFortuneFactPackage,
): RecommendationRelationshipStatus {
  const raw = facts.user_context.declared.relationship.status?.trim().toLowerCase() || '';
  // "未婚" is marital status, not proof that the user currently has no
  // partner. Only an explicit present-tense relationship statement is safe.
  if (['single', 'single_now', 'unpartnered', '单身'].includes(raw)) return 'single';
  if (['dating', 'in_relationship', 'partnered', 'getting_to_know', '暧昧了解中', '恋爱', '恋爱中', '有伴侣'].includes(raw)) return 'dating';
  if (['married', 'marriage', 'stable_or_married', '已婚', '婚姻', '已婚或稳定关系'].includes(raw)) return 'married';
  return 'unknown';
}

const JUNGIAN_FUNCTION_ORDER: Record<string, JungianCognitiveFunction[]> = {
  INTJ: ['Ni', 'Te', 'Fi', 'Se', 'Ne', 'Ti', 'Fe', 'Si'],
  INFJ: ['Ni', 'Fe', 'Ti', 'Se', 'Ne', 'Fi', 'Te', 'Si'],
  INTP: ['Ti', 'Ne', 'Si', 'Fe', 'Te', 'Ni', 'Se', 'Fi'],
  INFP: ['Fi', 'Ne', 'Si', 'Te', 'Fe', 'Ni', 'Se', 'Ti'],
  ISTJ: ['Si', 'Te', 'Fi', 'Ne', 'Se', 'Ti', 'Fe', 'Ni'],
  ISFJ: ['Si', 'Fe', 'Ti', 'Ne', 'Se', 'Fi', 'Te', 'Ni'],
  ISTP: ['Ti', 'Se', 'Ni', 'Fe', 'Te', 'Si', 'Ne', 'Fi'],
  ISFP: ['Fi', 'Se', 'Ni', 'Te', 'Fe', 'Si', 'Ne', 'Ti'],
  ENTJ: ['Te', 'Ni', 'Se', 'Fi', 'Ti', 'Ne', 'Si', 'Fe'],
  ENFJ: ['Fe', 'Ni', 'Se', 'Ti', 'Fi', 'Ne', 'Si', 'Te'],
  ENTP: ['Ne', 'Ti', 'Fe', 'Si', 'Ni', 'Te', 'Fi', 'Se'],
  ENFP: ['Ne', 'Fi', 'Te', 'Si', 'Ni', 'Fe', 'Ti', 'Se'],
  ESTJ: ['Te', 'Si', 'Ne', 'Fi', 'Ti', 'Se', 'Ni', 'Fe'],
  ESFJ: ['Fe', 'Si', 'Ne', 'Ti', 'Fi', 'Se', 'Ni', 'Te'],
  ESTP: ['Se', 'Ti', 'Fe', 'Ni', 'Si', 'Te', 'Fi', 'Ne'],
  ESFP: ['Se', 'Fi', 'Te', 'Ni', 'Si', 'Fe', 'Ti', 'Ne'],
};

function buildPersonalityContext(mbti: string | null) {
  const normalized = mbti?.trim().toUpperCase() || '';
  const functionOrder = JUNGIAN_FUNCTION_ORDER[normalized];
  return {
    mbti: functionOrder ? normalized : null,
    jungian_function_order: functionOrder ? [...functionOrder] : [],
  };
}

function buildRealityContext(
  facts: DailyFortuneFactPackage,
): RecommendationRealityContext {
  const declared = facts.user_context.declared;
  const understanding = facts.user_context.zhizhi_understanding;
  return {
    personality: buildPersonalityContext(declared.mbti),
    life_stage: declared.life_stage,
    work_study: declared.work_study,
    relationship: {
      status: normalizeRelationshipStatus(facts),
      declared_status: declared.relationship.status,
      current_focus: declared.relationship.current_focus,
    },
    saved_understanding: {
      snapshot_version: understanding.snapshot_version,
      current_focus: understanding.current_focus,
      expression_preferences: understanding.expression_preferences,
      behavior_signals: understanding.behavior_signals,
      updated_at: understanding.updated_at,
    },
  };
}

function readyResult(
  row: RecommendationBatchRow,
  nextBoundaryAt: string,
  renditionOverride?: { cards: RecommendationBatchCards; contentLocale: SupportedLocale },
): RecommendationServiceResult {
  return {
    status: 'ready',
    batch: {
      ...toBatch(row, renditionOverride),
      product_day: row.effective_date,
      next_refresh_at: nextBoundaryAt,
    },
    generation_id: row.id,
    effective_date: row.effective_date,
    timezone: row.generation_timezone,
    next_boundary_at: nextBoundaryAt,
  };
}

function generatingResult(
  batchId: string | null,
  effectiveDate: string,
  timezone: string,
  nextBoundaryAt: string,
  retryAfterMs: number,
): RecommendationServiceResult {
  return {
    status: 'generating',
    generation_id: requireText(batchId, 'Recommendation join 缺少 batch id'),
    effective_date: effectiveDate,
    timezone,
    next_boundary_at: nextBoundaryAt,
    retry_after_ms: retryAfterMs,
  };
}

function retryWaitResult(
  batchId: string | null,
  effectiveDate: string,
  timezone: string,
  nextBoundaryAt: string,
  retryAfterMs: number,
  cause?: string,
): RecommendationServiceResult {
  return {
    status: 'retry_wait',
    generation_id: requireText(batchId, 'Recommendation retry wait 缺少 batch id'),
    effective_date: effectiveDate,
    timezone,
    next_boundary_at: nextBoundaryAt,
    retry_after_ms: retryAfterMs,
    ...(cause ? { cause } : {}),
  };
}

function unavailable(
  cause: string,
  retryable: boolean,
  generationId?: string,
  retryAfterMs?: number,
): RecommendationServiceResult {
  return {
    status: 'unavailable',
    cause,
    retryable,
    ...(generationId ? { generation_id: generationId } : {}),
    ...(retryAfterMs === undefined ? {} : { retry_after_ms: retryAfterMs }),
  };
}

function toBatch(
  row: RecommendationBatchRow,
  renditionOverride?: { cards: RecommendationBatchCards; contentLocale: SupportedLocale },
): RecommendationBatch {
  const cards = renditionOverride?.cards ?? row.cards_json;
  if (!cards || row.output_schema_version !== OUTPUT_SCHEMA_VERSION
      || cards.deck_cards.length !== RECOMMENDATION_DISPLAY_DECK_COUNT
      || !row.prompt_version || !row.taxonomy_version || !row.model_id) {
    throw new Error('READY 推荐批次缺少完整内容');
  }
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  const contentLocale = renditionOverride?.contentLocale ?? sourceLocale;
  return {
    batch_id: row.id,
    status: 'ready',
    bazi_profile_id: row.profile_id,
    effective_date: row.effective_date,
    timezone: row.generation_timezone,
    content_locale: contentLocale,
    source_locale: sourceLocale,
    deck_cards: cards.deck_cards,
    center_cards: cards.center_cards,
    prompt_version: row.prompt_version,
    taxonomy_version: row.taxonomy_version,
    model_id: row.model_id,
    created_at: row.created_at,
  };
}

function readRenditionCards(
  payload: Record<string, unknown> | null | undefined,
): RecommendationBatchCards | null {
  if (!payload || !Array.isArray(payload.deck_cards)) return null;
  return {
    deck_cards: payload.deck_cards as RecommendationBatchCards['deck_cards'],
    center_cards: Array.isArray(payload.center_cards)
      ? payload.center_cards as RecommendationBatchCards['center_cards']
      : [],
  };
}

async function requiredBatch(
  dependencies: RecommendationServiceDependencies,
  userId: string,
  batchId: string | null,
): Promise<RecommendationBatchRow> {
  const row = await dependencies.batches.findById(userId, requireText(batchId, 'Recommendation claim 缺少 batch id'));
  if (!row || row.status !== 'ready') {
    throw new Error('READY 推荐批次无法读取');
  }
  return row;
}

function classifyAiFailure(error: unknown): { cause: string; retryable: boolean } {
  if (error instanceof AiProviderError) {
    return {
      cause: `AI_${error.code.toUpperCase()}`,
      retryable: error.retryable,
    };
  }
  return { cause: 'AI_UNEXPECTED_ERROR', retryable: true };
}

function validateResolveInput(userId: string, input: ResolveRecommendationsInput): void {
  if (!userId.trim()) throw new ValidationError('用户 ID 无效');
  if (!input.bazi_profile_id?.trim()) throw new ValidationError('bazi_profile_id 是必填字段');
  if (!input.session_id?.trim() || input.session_id.trim().length > 128) {
    throw new ValidationError('session_id 是必填字段且最长 128 个字符');
  }
  validateTimeZone(input.timezone);
}

function validateEventInput(userId: string, input: RecordRecommendationEventInput): void {
  if (!userId.trim()) throw new ValidationError('用户 ID 无效');
  for (const [field, value] of Object.entries({
    event_id: input.event_id,
    batch_id: input.batch_id,
    candidate_id: input.candidate_id,
    session_id: input.session_id,
  })) {
    if (!value?.trim() || value.trim().length > 128) {
      throw new ValidationError(`${field} 是必填字段且最长 128 个字符`);
    }
  }
  if (input.event_type !== 'exposure' && input.event_type !== 'open') {
    throw new ValidationError('event_type 只能是 exposure 或 open');
  }
}

function validateTimeZone(timezone: string): void {
  if (!timezone?.trim()) throw new ValidationError('timezone 是必填字段');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format();
  } catch {
    throw new ValidationError('timezone 必须是有效的 IANA 时区');
  }
}

function isEffectiveDateCurrent(
  dependencies: RecommendationServiceDependencies,
  timezone: string,
  expectedDate: string,
): boolean {
  return resolveInsightProductDay(dependencies.now()).effectiveDate === expectedDate;
}



function requireText(value: string | null, message: string): string {
  if (!value) throw new Error(message);
  return value;
}

function readModelId(): string {
  return process.env.RECOMMENDATION_AI_MODEL?.trim()
    || process.env.DAILY_FORTUNE_AI_MODEL?.trim()
    || 'unconfigured';
}

function readBooleanFlag(name: string, fallback: boolean): boolean {
  const value = process.env[name]?.trim().toLowerCase();
  if (!value) return fallback;
  return value === '1' || value === 'true' || value === 'yes' || value === 'on';
}

function retryDelayMs(value: string | null, now: Date): number {
  if (!value) return DEFAULT_JOIN_RETRY_MS;
  const delay = new Date(value).getTime() - now.getTime();
  return Number.isFinite(delay) ? Math.max(250, delay) : DEFAULT_JOIN_RETRY_MS;
}

function roundSignal(value: number): number {
  return Math.round(value * 1_000) / 1_000;
}

function profileRevisionPayload(profile: BaziProfile): unknown {
  return {
    birth_year: profile.birth_year,
    birth_month: profile.birth_month,
    birth_day: profile.birth_day,
    birth_hour: profile.birth_hour ?? null,
    birth_minute: profile.birth_minute ?? null,
    gender: profile.gender ?? null,
    is_lunar: profile.is_lunar,
    birth_timezone: profile.birth_timezone,
    birth_country: profile.birth_country ?? null,
    birth_region: profile.birth_region ?? null,
    birth_latitude: profile.birth_latitude ?? null,
    birth_longitude: profile.birth_longitude ?? null,
    time_basis: profile.time_basis ?? null,
    true_solar_time: profile.true_solar_time ?? null,
    true_solar_correction_minutes: profile.true_solar_correction_minutes ?? null,
    full_chart: profile.full_chart ?? null,
  };
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalize(item)]),
    );
  }
  return value;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
