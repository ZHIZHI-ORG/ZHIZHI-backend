import { resolveInsightProductDay, INSIGHT_TIMEZONE } from './insightProductDay';
import { randomUUID } from 'node:crypto';
import {
  MediumInsightBatchRow,
  MediumInsightRepository,
  mediumInsightRepository,
} from '../database/repositories/MediumInsightRepository';
import {
  ContentRenditionRepository,
  contentRenditionRepository,
} from '../database/repositories/ContentRenditionRepository';
import { userRepository } from '../database/repositories/UserRepository';
import {
  MEDIUM_INSIGHT_CONTRACT_VERSION,
  MEDIUM_INSIGHT_CONTEXT_VERSION,
  MEDIUM_INSIGHT_DOMAINS,
  MEDIUM_INSIGHT_EVENT_TYPES,
  MEDIUM_INSIGHT_FACT_VERSION,
  MEDIUM_INSIGHT_OUTPUT_SCHEMA_VERSION,
  MEDIUM_INSIGHT_PROMPT_EN_VERSION,
  MEDIUM_INSIGHT_PROMPT_VERSION,
  MEDIUM_INSIGHT_RENDITION_PROMPT_VERSION,
  MediumInsightBatch,
  MediumInsightDomainCards,
  MediumInsightEventRequest,
  MediumInsightRecentCard,
  MediumInsightResolveRequest,
} from '../models/MediumInsight';
import { AiProviderError } from '../utils/openRouterClient';
import {
  generateMediumInsightsWithAi,
  renderMediumInsightsWithAi,
} from '../utils/mediumInsightAi';
import {
  SupportedLocale,
  normalizeStoredLocale,
  parseOptionalLocale,
} from '../utils/locale';
import { MediumInsightContentError } from '../utils/mediumInsightValidator';
import { NotFoundError, ValidationError } from '../utils/errors';
import { allowsTestMembership, getContentAccess } from './contentAccessService';
import { buildCreditOffer, withReservedCredits } from './creditsLedgerService';
import { resolveAiExecutionPlan } from '../utils/aiModelRouter';
import { getBaziDailyFortuneEngineBundle } from './baziService';
import {
  buildDailyFortuneFactPackage,
  DailyFortuneFactError,
} from './dailyFortuneService';
import {
  hashMediumInsightFactSnapshot,
  MediumInsightFactError,
  projectMediumInsightFacts,
} from './mediumInsightFactProjector';

const GENERATOR_VERSION = 'medium_generator_v6';
const POLL_RETRY_MS = 1_500;
const RETRY_WAIT_SECONDS = 15;

export type MediumInsightServiceResult =
  | { status: 'ready'; generation_id: string; batch: MediumInsightBatch }
  | {
      status: 'generating' | 'retry_wait'; generation_id: string; effective_date: string;
      next_action: 'poll' | 'resume_post'; retry_after_ms: number;
    }
  | {
      status: 'unavailable'; cause: string; retryable: boolean;
      generation_id?: string; next_refresh_at?: string;
      credit_offer?: Record<string, unknown>;
    };

interface MediumInsightDependencies {
  batches: Pick<MediumInsightRepository,
    'claim' | 'findById' | 'findHead' | 'findRecentReady' | 'finalize' | 'markRetryWait' | 'markFailed' | 'recordEvent'>;
  renditions: Pick<ContentRenditionRepository,
    'claim' | 'findById' | 'findByTarget' | 'finalize' | 'markRetryWait' | 'markFailed'>;
  getEngineBundle: typeof getBaziDailyFortuneEngineBundle;
  getUser: typeof userRepository.findById;
  generate: typeof generateMediumInsightsWithAi;
  render: typeof renderMediumInsightsWithAi;
  getAccess?: typeof getContentAccess;
  now: () => Date;
  mode: () => 'off' | 'read_only' | 'on';
}

const defaultDependencies: MediumInsightDependencies = {
  batches: mediumInsightRepository,
  renditions: contentRenditionRepository,
  getEngineBundle: getBaziDailyFortuneEngineBundle,
  getUser: userRepository.findById.bind(userRepository),
  generate: generateMediumInsightsWithAi,
  render: renderMediumInsightsWithAi,
  getAccess: getContentAccess,
  now: () => new Date(),
  mode: readMode,
};

export function createMediumInsightService(overrides: Partial<MediumInsightDependencies> = {}) {
  const dependencies = { ...defaultDependencies, ...overrides };
  return {
    resolveDaily: (userId: string, input: MediumInsightResolveRequest) => resolveDaily(dependencies, userId, input),
    poll: (userId: string, generationId: string, locale?: SupportedLocale) => poll(dependencies, userId, generationId, locale),
    recordEvent: (userId: string, input: MediumInsightEventRequest) => recordEvent(dependencies, userId, input),
  };
}

const service = createMediumInsightService();
export const resolveMediumInsightDaily = service.resolveDaily;
export const pollMediumInsightDaily = service.poll;
export const recordMediumInsightEvent = service.recordEvent;

async function resolveDaily(
  dependencies: MediumInsightDependencies,
  userId: string,
  input: MediumInsightResolveRequest,
): Promise<MediumInsightServiceResult> {
  try {
    return await resolveDailyOnce(dependencies, userId, input);
  } catch (error) {
    if (isTargetDateRace(error)) return resolveDailyOnce(dependencies, userId, input);
    throw error;
  }
}

async function resolveDailyOnce(
  dependencies: MediumInsightDependencies,
  userId: string,
  input: MediumInsightResolveRequest,
): Promise<MediumInsightServiceResult> {
  const targetLocale = parseOptionalLocale(input.locale);
  validateResolveInput(userId, input);
  input = { ...input, timezone: INSIGHT_TIMEZONE };
  const mode = dependencies.mode();
  if (mode === 'off') return unavailable('GENERATION_DISABLED', false);
  const date = resolveInsightProductDay(dependencies.now());
  if (mode === 'read_only') {
    const head = await dependencies.batches.findHead(userId, input.bazi_profile_id, date.effectiveDate);
    if (!head || head.effective_date !== date.effectiveDate || head.status !== 'ready' || !isCurrentReadyBatchVersion(head)) {
      return unavailable('READ_ONLY_MISS', false);
    }
    const sourceLocale = normalizeStoredLocale(head.source_locale);
    if (sourceLocale === targetLocale) {
      return ready(head, nextRefreshAt(dependencies.now(), input.timezone, head.effective_date), false);
    }
    const rendition = await dependencies.renditions.findByTarget(userId, 'medium_batch', head.id, targetLocale);
    const renderedDomains = readRenditionDomains(rendition?.payload_json);
    if (!rendition || rendition.status !== 'ready' || !renderedDomains) {
      return unavailable('READ_ONLY_MISS', false);
    }
    return ready(
      head,
      nextRefreshAt(dependencies.now(), input.timezone, head.effective_date),
      false,
      { domains: renderedDomains, contentLocale: targetLocale },
    );
  }

  const targetDate = date.effectiveDate;
  const [bundle, user] = await Promise.all([
    dependencies.getEngineBundle(userId, input.bazi_profile_id, targetDate),
    dependencies.getUser(userId),
  ]);
  if (!bundle.profile.is_owner) throw new NotFoundError('本人八字档案不存在');
  let projection;
  try {
    const facts = buildDailyFortuneFactPackage(bundle, targetDate, input.timezone, user);
    projection = projectMediumInsightFacts({
      profile: bundle.profile,
      facts,
      zipingStructureFacts: bundle.zipingStructureFacts,
    });
  } catch (error) {
    if (error instanceof MediumInsightFactError) {
      return unavailable(error.code, false);
    }
    if (error instanceof DailyFortuneFactError) {
      return unavailable('FACTS_INCOMPLETE', false);
    }
    throw error;
  }
  const { snapshot, groundingContext } = projection;
  const factHash = hashMediumInsightFactSnapshot(snapshot);
  const fundingSource = input.payment_mode === 'credits' ? 'credits' : 'quota';
  const triggerReason = input.trigger_reason ?? (fundingSource === 'credits' ? 'credits' : 'initial');
  const batchSeq = input.batch_seq ?? 1;
  const access = dependencies.getAccess ? await dependencies.getAccess(userId).catch(() => null) : null;
  const isMember = access?.plan === 'member';

  const runClaimAndGenerate = async (creditReservationId: string | null): Promise<MediumInsightServiceResult> => {
    const claim = await dependencies.batches.claim({
      userId,
      profileId: input.bazi_profile_id,
      candidateDate: date.effectiveDate,
      profileUpdatedAt: bundle.profile.updated_at,
      factHash,
      snapshot,
      groundingContext,
      timezone: input.timezone,
      sourceBoundaryAt: date.nextBoundaryAt,
      contractVersion: MEDIUM_INSIGHT_CONTRACT_VERSION,
      factProjectionVersion: MEDIUM_INSIGHT_FACT_VERSION,
      contextProjectionVersion: MEDIUM_INSIGHT_CONTEXT_VERSION,
      generatorVersion: GENERATOR_VERSION,
      promptVersion: targetLocale === 'en' ? MEDIUM_INSIGHT_PROMPT_EN_VERSION : MEDIUM_INSIGHT_PROMPT_VERSION,
      outputSchemaVersion: MEDIUM_INSIGHT_OUTPUT_SCHEMA_VERSION,
      batchSeq,
      triggerReason,
      fundingSource,
      creditReservationId,
      allowSandbox: allowsTestMembership(userId),
      ...(targetLocale !== 'zh-Hans' ? { sourceLocale: targetLocale } : {}),
    });

    if (claim.outcome === 'quota_exhausted' || claim.outcome === 'membership_required') {
      const available = access?.credits?.available_balance ?? 0;
      return {
        status: 'unavailable',
        cause: claim.outcome === 'membership_required' ? 'MEMBERSHIP_REQUIRED' : 'QUOTA_EXHAUSTED',
        retryable: false,
        ...(claim.batchId ? { generation_id: claim.batchId } : {}),
        credit_offer: buildCreditOffer('medium_cover_batch', isMember, available) as unknown as Record<string, unknown>,
      };
    }
    if (claim.outcome === 'cooldown') {
      if (claim.batchId) {
        const existingRow = await dependencies.batches.findById(userId, claim.batchId);
        if (existingRow && existingRow.status === 'ready') {
          return resolveReadyMediumBatchForLocale(
            dependencies,
            existingRow,
            targetLocale,
            claim.nextAttemptAt ?? nextRefreshAt(dependencies.now(), input.timezone, existingRow.effective_date),
            claim.timezoneChangePending,
          );
        }
      }
      return unavailable('BATCH_COOLDOWN', true, claim.batchId ?? undefined, claim.nextAttemptAt ?? undefined);
    }

    if (!claim.batchId) return unavailable(claim.outcome === 'busy' ? 'GENERATION_BUSY' : 'CLAIM_FAILED', true);
    if (claim.outcome === 'ready') {
      const row = await requiredBatch(dependencies, userId, claim.batchId);
      if (row.effective_date !== resolveInsightProductDay(dependencies.now()).effectiveDate) return unavailable('DATE_ROLLED_OVER', true, row.id);
      if (!isCurrentReadyBatchVersion(row)) return unavailable('STALE_CONTRACT', true, row.id);
      return resolveReadyMediumBatchForLocale(
        dependencies,
        row,
        targetLocale,
        nextRefreshAt(dependencies.now(), input.timezone, row.effective_date),
        claim.timezoneChangePending,
      );
    }
    if (claim.outcome === 'failed' || claim.outcome === 'fact_revision_exhausted') {
      return unavailable(
        claim.outcome === 'failed' ? 'GENERATION_FAILED_FOR_DATE' : 'FACT_REVISION_EXHAUSTED',
        false,
        claim.batchId,
        nextRefreshAt(dependencies.now(), input.timezone, claim.effectiveDate),
      );
    }
    if (claim.outcome === 'join' || claim.outcome === 'wait') {
      return pending({
        batchId: claim.batchId,
        effectiveDate: claim.effectiveDate,
        outcome: claim.outcome,
        nextAttemptAt: claim.nextAttemptAt,
      }, dependencies.now());
    }
    if ((claim.outcome !== 'owner' && claim.outcome !== 'owner_takeover') || !claim.leaseToken) {
      return unavailable('CLAIM_FAILED', true, claim.batchId);
    }

    const existingParent = claim.outcome === 'owner_takeover'
      ? await dependencies.batches.findById(userId, claim.batchId)
      : null;
    const parentLocale = existingParent
      ? normalizeStoredLocale(existingParent.source_locale)
      : targetLocale;

    const executionPlan = resolveAiExecutionPlan({
      isMember,
      module: 'medium_batch',
      fundingSource,
      triggerReason,
      locale: parentLocale,
    });

    const recentCards = recentCardsFromRows(
      await dependencies.batches.findRecentReady(userId, input.bazi_profile_id, claim.effectiveDate),
    );
    try {
      const generated = await dependencies.generate({
        snapshot,
        groundingContext,
        recentCards,
        executionPlan,
        ...(parentLocale !== 'zh-Hans' ? { locale: parentLocale } : {}),
      });
      const domains = generated.output.domains.map((domain): MediumInsightDomainCards => ({
        domain: domain.domain,
        cards: domain.cards.map((card, position) => ({
          ...card,
          content_id: randomUUID(),
          position,
        })),
      }));
      const didFinalize = await dependencies.batches.finalize({
        batchId: claim.batchId,
        userId,
        leaseToken: claim.leaseToken,
        leaseEpoch: claim.leaseEpoch,
        domains,
        promptVersion: generated.promptVersion,
        outputSchemaVersion: generated.outputSchemaVersion,
        modelId: generated.modelId,
        metrics: generated.metrics,
      });
      if (!didFinalize) return unavailable('LEASE_LOST_OR_PROFILE_CHANGED', true, claim.batchId);
      const row = await requiredBatch(dependencies, userId, claim.batchId);
      if (row.effective_date !== resolveInsightProductDay(dependencies.now()).effectiveDate) return unavailable('DATE_ROLLED_OVER', true, row.id);
      return resolveReadyMediumBatchForLocale(
        dependencies,
        row,
        targetLocale,
        nextRefreshAt(dependencies.now(), input.timezone, row.effective_date),
        claim.timezoneChangePending,
      );
    } catch (error) {
      const classification = classifyGenerationError(error);
      if (classification.retryable) {
        await dependencies.batches.markRetryWait({
          batchId: claim.batchId, userId, leaseToken: claim.leaseToken, leaseEpoch: claim.leaseEpoch,
          retryAfterSeconds: claim.leaseEpoch % 3 === 0 ? 900 : RETRY_WAIT_SECONDS, errorCode: classification.code, errorStage: 'generate',
        });
        return {
          status: 'retry_wait', generation_id: claim.batchId, effective_date: claim.effectiveDate,
          next_action: 'resume_post', retry_after_ms: (claim.leaseEpoch % 3 === 0 ? 900 : RETRY_WAIT_SECONDS) * 1_000,
        };
      }
      await dependencies.batches.markFailed({
        batchId: claim.batchId, userId, leaseToken: claim.leaseToken, leaseEpoch: claim.leaseEpoch,
        errorCode: classification.code, errorStage: 'generate',
      });
      return unavailable('GENERATION_FAILED_FOR_DATE', false, claim.batchId,
        nextRefreshAt(dependencies.now(), input.timezone, claim.effectiveDate));
    }
  };

  if (fundingSource === 'credits') {
    const wrapped = await withReservedCredits({
      userId,
      sku: 'medium_cover_batch',
      isMember,
      idempotencyKey: input.idempotency_key || `medium:${userId}:${date.effectiveDate}:${batchSeq}`,
      source: 'medium_cover_batch',
      metadata: { effective_date: date.effectiveDate, batch_seq: batchSeq },
      work: (reservation) => runClaimAndGenerate(reservation.reservation_id),
      shouldCommit: (res) => res.status === 'ready',
      resolveSourceId: (res) => (res.status === 'ready' ? res.batch.batch_id : null),
    });
    return wrapped.result;
  }

  return runClaimAndGenerate(null);
}

async function resolveReadyMediumBatchForLocale(
  dependencies: MediumInsightDependencies,
  row: MediumInsightBatchRow,
  targetLocale: SupportedLocale,
  refreshAt: string,
  timezoneChangePending: boolean,
): Promise<MediumInsightServiceResult> {
  if (!row.cards_json) return unavailable('READY_PAYLOAD_INVALID', false, row.id);
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  if (sourceLocale === targetLocale) {
    return ready(row, refreshAt, timezoneChangePending);
  }

  const rClaim = await dependencies.renditions.claim({
    userId: row.user_id,
    sourceKind: 'medium_batch',
    sourceId: row.id,
    sourceLocale,
    targetLocale,
  });

  if (rClaim.outcome === 'ready') {
    const rendition = await dependencies.renditions.findByTarget(row.user_id, 'medium_batch', row.id, targetLocale);
    const renderedDomains = readRenditionDomains(rendition?.payload_json);
    if (!rendition || rendition.status !== 'ready' || !renderedDomains) {
      return unavailable('READY_PAYLOAD_INVALID', true, row.id);
    }
    return ready(row, refreshAt, timezoneChangePending, {
      domains: renderedDomains,
      contentLocale: targetLocale,
    });
  }
  if (rClaim.outcome === 'join' || rClaim.outcome === 'wait') {
    return pending({
      batchId: row.id,
      effectiveDate: row.effective_date,
      outcome: rClaim.outcome,
      nextAttemptAt: rClaim.nextAttemptAt,
    }, dependencies.now());
  }
  if (rClaim.outcome === 'busy') {
    return unavailable('GENERATION_BUSY', true, row.id);
  }
  if (rClaim.outcome === 'failed' || rClaim.outcome === 'daily_limit') {
    return unavailable(
      rClaim.outcome === 'daily_limit' ? 'RENDITION_DAILY_LIMIT' : 'RENDITION_FAILED',
      false,
      row.id,
      refreshAt,
    );
  }
  if (!rClaim.renditionId || !rClaim.leaseToken) {
    return unavailable('CLAIM_FAILED', true, row.id);
  }

  try {
    const rendered = await dependencies.render({
      sourceDomains: row.cards_json.domains,
      snapshot: row.fact_snapshot_json,
      groundingContext: row.soft_context_snapshot_json,
      sourceLocale,
      targetLocale,
    });
    const didFinalize = await dependencies.renditions.finalize({
      renditionId: rClaim.renditionId,
      userId: row.user_id,
      leaseToken: rClaim.leaseToken,
      leaseEpoch: rClaim.leaseEpoch,
      payload: { domains: rendered.domains },
      promptVersion: rendered.promptVersion || MEDIUM_INSIGHT_RENDITION_PROMPT_VERSION,
      outputSchemaVersion: rendered.outputSchemaVersion || MEDIUM_INSIGHT_OUTPUT_SCHEMA_VERSION,
      modelId: rendered.modelId,
      metrics: rendered.metrics as unknown as Record<string, unknown>,
    });
    if (!didFinalize) {
      const existing = await dependencies.renditions.findByTarget(row.user_id, 'medium_batch', row.id, targetLocale);
      const existingDomains = readRenditionDomains(existing?.payload_json);
      if (existing?.status === 'ready' && existingDomains) {
        return ready(row, refreshAt, timezoneChangePending, {
          domains: existingDomains,
          contentLocale: targetLocale,
        });
      }
      return unavailable('LEASE_LOST_OR_PROFILE_CHANGED', true, row.id);
    }
    if (row.effective_date !== resolveInsightProductDay(dependencies.now()).effectiveDate) {
      return unavailable('DATE_ROLLED_OVER', true, row.id);
    }
    return ready(row, refreshAt, timezoneChangePending, {
      domains: rendered.domains,
      contentLocale: targetLocale,
    });
  } catch (error) {
    const classification = classifyGenerationError(error);
    if (classification.retryable) {
      await dependencies.renditions.markRetryWait({
        renditionId: rClaim.renditionId,
        userId: row.user_id,
        leaseToken: rClaim.leaseToken,
        leaseEpoch: rClaim.leaseEpoch,
        retryAfterSeconds: rClaim.leaseEpoch % 3 === 0 ? 900 : RETRY_WAIT_SECONDS,
        errorCode: classification.code,
      });
      return {
        status: 'retry_wait',
        generation_id: row.id,
        effective_date: row.effective_date,
        next_action: 'resume_post',
        retry_after_ms: (rClaim.leaseEpoch % 3 === 0 ? 900 : RETRY_WAIT_SECONDS) * 1_000,
      };
    }
    await dependencies.renditions.markFailed({
      renditionId: rClaim.renditionId,
      userId: row.user_id,
      leaseToken: rClaim.leaseToken,
      leaseEpoch: rClaim.leaseEpoch,
      errorCode: classification.code,
    });
    return unavailable('RENDITION_FAILED', false, row.id, refreshAt);
  }
}

async function poll(
  dependencies: MediumInsightDependencies,
  userId: string,
  generationId: string,
  locale?: SupportedLocale,
): Promise<MediumInsightServiceResult> {
  const targetLocale = parseOptionalLocale(locale);
  if (!isUuid(generationId)) throw new ValidationError('generation_id 必须是 UUID');
  const row = await dependencies.batches.findById(userId, generationId);
  if (!row) throw new NotFoundError('中卡批次不存在');
  if (!isCurrentBatchBaseVersion(row)) return unavailable('STALE_CONTRACT', false, row.id);
  const head = await dependencies.batches.findHead(userId, row.profile_id, resolveInsightProductDay(dependencies.now()).effectiveDate);
  if (row.effective_date !== resolveInsightProductDay(dependencies.now()).effectiveDate) return unavailable('STALE_GENERATION', true, row.id);
  if (!head || head.id !== row.id) return unavailable('STALE_GENERATION', true, row.id);
  const now = dependencies.now().getTime();
  if (row.status === 'ready') {
    const sourceLocale = normalizeStoredLocale(row.source_locale);
    if (sourceLocale === targetLocale) {
      return ready(row, nextRefreshAt(dependencies.now(), row.generation_timezone, row.effective_date), false);
    }
    const rendition = await dependencies.renditions.findByTarget(userId, 'medium_batch', row.id, targetLocale);
    if (rendition?.status === 'ready') {
      const renderedDomains = readRenditionDomains(rendition.payload_json);
      if (!renderedDomains) return unavailable('READY_PAYLOAD_INVALID', false, row.id);
      return ready(
        row,
        nextRefreshAt(dependencies.now(), row.generation_timezone, row.effective_date),
        false,
        { domains: renderedDomains, contentLocale: targetLocale },
      );
    }
    if (rendition?.status === 'failed') {
      return unavailable(
        'RENDITION_FAILED',
        false,
        row.id,
        nextRefreshAt(dependencies.now(), row.generation_timezone, row.effective_date),
      );
    }
    const renditionActive = rendition?.status === 'generating'
      && rendition.lease_expires_at !== null
      && Date.parse(rendition.lease_expires_at) > now;
    if (renditionActive) {
      return {
        status: 'generating',
        generation_id: row.id,
        effective_date: row.effective_date,
        next_action: 'poll',
        retry_after_ms: POLL_RETRY_MS,
      };
    }
    const renditionResumeAt = rendition?.status === 'retry_wait' && rendition.next_attempt_at
      ? Math.max(0, Date.parse(rendition.next_attempt_at) - now)
      : 500;
    return {
      status: 'retry_wait',
      generation_id: row.id,
      effective_date: row.effective_date,
      next_action: 'resume_post',
      retry_after_ms: renditionResumeAt,
    };
  }
  if (row.status === 'failed') {
    return unavailable('GENERATION_FAILED_FOR_DATE', false, row.id,
      nextRefreshAt(dependencies.now(), row.generation_timezone, row.effective_date));
  }
  const active = row.status === 'generating'
    && row.lease_expires_at !== null
    && Date.parse(row.lease_expires_at) > now;
  const resumeAt = row.status === 'retry_wait' && row.next_attempt_at
    ? Math.max(0, Date.parse(row.next_attempt_at) - now)
    : 0;
  return {
    status: row.status,
    generation_id: row.id,
    effective_date: row.effective_date,
    next_action: active ? 'poll' : 'resume_post',
    retry_after_ms: active ? POLL_RETRY_MS : resumeAt,
  };
}

async function recordEvent(
  dependencies: MediumInsightDependencies,
  userId: string,
  input: MediumInsightEventRequest,
): Promise<{ accepted: true; duplicate: boolean }> {
  validateEvent(input);
  const result = await dependencies.batches.recordEvent(userId, input);
  return { accepted: true, duplicate: result === 'duplicate' };
}

function ready(
  row: MediumInsightBatchRow,
  refreshAt: string,
  timezoneChangePending: boolean,
  renditionOverride?: { domains: MediumInsightDomainCards[]; contentLocale: SupportedLocale },
): MediumInsightServiceResult {
  if (!row.cards_json) return unavailable('READY_PAYLOAD_INVALID', false, row.id);
  if (!isCurrentReadyBatchVersion(row)) return unavailable('STALE_CONTRACT', false, row.id);
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  const contentLocale = renditionOverride?.contentLocale ?? sourceLocale;
  return {
    status: 'ready',
    generation_id: row.id,
    batch: {
      batch_id: row.id,
      bazi_profile_id: row.profile_id,
      effective_date: row.effective_date,
      timezone: row.generation_timezone,
      next_refresh_at: refreshAt,
      timezone_change_pending: timezoneChangePending,
      contract_version: row.contract_version as typeof MEDIUM_INSIGHT_CONTRACT_VERSION,
      content_locale: contentLocale,
      source_locale: sourceLocale,
      domains: renditionOverride?.domains ?? row.cards_json.domains,
    },
  };
}

function readRenditionDomains(payload: Record<string, unknown> | null | undefined): MediumInsightDomainCards[] | null {
  if (!payload || !Array.isArray(payload.domains)) return null;
  return payload.domains as MediumInsightDomainCards[];
}

function pending(
  claim: { batchId: string; effectiveDate: string; outcome: 'join' | 'wait'; nextAttemptAt: string | null },
  now: Date,
): MediumInsightServiceResult {
  const waitMs = claim.outcome === 'wait' && claim.nextAttemptAt
    ? Math.max(0, Date.parse(claim.nextAttemptAt) - now.getTime())
    : POLL_RETRY_MS;
  return {
    status: claim.outcome === 'wait' ? 'retry_wait' : 'generating',
    generation_id: claim.batchId,
    effective_date: claim.effectiveDate,
    next_action: claim.outcome === 'wait' ? 'resume_post' : 'poll',
    retry_after_ms: waitMs,
  };
}

function unavailable(
  cause: string,
  retryable: boolean,
  generationId?: string,
  nextRefreshAt?: string,
): MediumInsightServiceResult {
  return { status: 'unavailable', cause, retryable, generation_id: generationId, next_refresh_at: nextRefreshAt };
}

async function requiredBatch(
  dependencies: MediumInsightDependencies,
  userId: string,
  batchId: string,
): Promise<MediumInsightBatchRow> {
  const row = await dependencies.batches.findById(userId, batchId);
  if (!row) throw new NotFoundError('中卡批次不存在');
  return row;
}

function recentCardsFromRows(rows: MediumInsightBatchRow[]): MediumInsightRecentCard[] {
  const seenDates = new Set<string>();
  const cards: MediumInsightRecentCard[] = [];
  for (const row of rows) {
    if (!row.cards_json || seenDates.has(row.effective_date)) continue;
    seenDates.add(row.effective_date);
    for (const domain of row.cards_json.domains) {
      for (const card of domain.cards) cards.push({ domain: domain.domain, title: card.title, preview: card.preview });
    }
  }
  return cards;
}

function nextRefreshAt(now: Date, _timezone: string, _latestDate: string): string {
  return resolveInsightProductDay(now).nextBoundaryAt;
}

function validateResolveInput(userId: string, input: MediumInsightResolveRequest): void {
  if (!isUuid(userId) || !isUuid(input.bazi_profile_id)) throw new ValidationError('用户或档案 ID 无效');
  if (!input.timezone || input.timezone.length > 128) throw new ValidationError('timezone 无效');
}

function validateEvent(input: MediumInsightEventRequest): void {
  if (!isUuid(input.event_id) || !isUuid(input.profile_id)) throw new ValidationError('事件或档案 ID 无效');
  if (!MEDIUM_INSIGHT_EVENT_TYPES.includes(input.event_type as never)) throw new ValidationError('事件类型无效');
  if (!input.session_id || input.session_id.length > 128) throw new ValidationError('session_id 无效');
  if (Number.isNaN(Date.parse(input.occurred_at))) throw new ValidationError('occurred_at 无效');
  const cardEvent = input.event_type === 'exposure' || input.event_type === 'open';
  if (cardEvent && (!input.batch_id || !input.content_id || !isUuid(input.batch_id) || !isUuid(input.content_id))) {
    throw new ValidationError('卡片事件缺少 batch_id 或 content_id');
  }
  if (input.event_type === 'batch_ready_presented' && (!input.batch_id || !isUuid(input.batch_id))) {
    throw new ValidationError('READY 呈现事件缺少 batch_id');
  }
}

function classifyGenerationError(error: unknown): { code: string; retryable: boolean } {
  if (error instanceof AiProviderError) return { code: error.code.toUpperCase(), retryable: error.retryable };
  if (error instanceof MediumInsightContentError) return { code: error.code, retryable: error.code !== 'INVALID_FACT_SNAPSHOT' };
  return { code: 'GENERATION_INTERNAL', retryable: true };
}

function readMode(): 'off' | 'read_only' | 'on' {
  const mode = process.env.MEDIUM_INSIGHTS_V1_MODE?.trim();
  return mode === 'read_only' || mode === 'on' ? mode : 'off';
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isTargetDateRace(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === 'object'
    && 'databaseCode' in error
    && (error as { databaseCode?: string }).databaseCode === '40001',
  );
}

function isCurrentBatchBaseVersion(row: MediumInsightBatchRow): boolean {
  return row.contract_version === MEDIUM_INSIGHT_CONTRACT_VERSION
    && row.fact_projection_version === MEDIUM_INSIGHT_FACT_VERSION
    && row.context_projection_version === MEDIUM_INSIGHT_CONTEXT_VERSION
    && row.generator_version === GENERATOR_VERSION
    && row.soft_context_snapshot_json?.version === MEDIUM_INSIGHT_CONTEXT_VERSION;
}

function isCurrentReadyBatchVersion(row: MediumInsightBatchRow): boolean {
  return isCurrentBatchBaseVersion(row)
    && row.output_schema_version === MEDIUM_INSIGHT_OUTPUT_SCHEMA_VERSION;
}
