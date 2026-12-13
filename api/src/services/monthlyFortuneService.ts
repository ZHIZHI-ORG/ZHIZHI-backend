import { createHash, randomInt } from 'node:crypto';
import type { BaziProfile } from '../models/BaziProfile';
import type { ContentAccess } from '../models/ContentAccess';
import {
  MONTHLY_FORTUNE_SCHEMA_VERSION,
  MonthlyFortuneFactsWithoutUserContext,
  MonthlyFortuneReportContent,
  MonthlyFortuneSummaryDTO,
} from '../models/MonthlyFortune';
import type { User } from '../models/User';
import { baziProfileRepository } from '../database/repositories/BaziProfileRepository';
import {
  ContentRenditionRepository,
  contentRenditionRepository,
} from '../database/repositories/ContentRenditionRepository';
import { userRepository } from '../database/repositories/UserRepository';
import {
  MonthlyFortuneArtifactRow,
  MonthlyFortuneRepository,
  monthlyFortuneRepository,
} from '../repositories/monthlyFortuneRepository';
import {
  allowsTestMembership,
  getContentAccess,
  isMonthlyFortuneMember,
  withMonthlyFortuneAccess,
} from './contentAccessService';
import {
  formatMonthlyFortuneSolarRangeLabel,
  persistReadyMonthlyFortuneHistory,
} from './historyService';
import {
  buildDeterministicMonthlyBannerPreview,
  hashMonthlyFortuneFacts,
  MonthlyFortuneFactError,
  projectMonthlyFortuneFacts,
  resolveShanghaiDateString,
} from './monthlyFortuneFactProjector';
import {
  buildMonthlyFortuneRealityContext,
  generateMonthlyFortuneWithAi,
  MONTHLY_FORTUNE_OUTPUT_SCHEMA_VERSION,
  MONTHLY_FORTUNE_RENDITION_PROMPT_VERSION,
  MonthlyFortuneRealityContext,
  parseStoredMonthlyFortuneReport,
  renderMonthlyFortuneWithAi,
} from '../utils/monthlyFortuneAi';
import {
  AppError,
  ErrorCode,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from '../utils/errors';
import {
  DEFAULT_LOCALE,
  normalizeStoredLocale,
  parseOptionalLocale,
  SupportedLocale,
} from '../utils/locale';
import { AiProviderError } from '../utils/openRouterClient';
import { buildCreditOffer, withReservedCredits } from './creditsLedgerService';
import { resolveAiExecutionPlan } from '../utils/aiModelRouter';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Solar } = require('lunar-javascript') as { Solar: any };

const LIUYUE_KEY_REGEX = /^\d{4}-[甲乙丙丁戊己庚辛壬癸][子丑寅卯辰巳午未申酉戌亥]$/;
const DEFAULT_POLL_AFTER_MS = 2_500;
const MAX_RECALCULATIONS_PER_MONTH = 0;

export class MonthlyFortuneMembershipRequiredError extends AppError {
  public readonly access: ContentAccess & { monthly_fortune_enabled: boolean };
  public readonly creditOffer: Record<string, unknown>;

  constructor(
    access: ContentAccess & { monthly_fortune_enabled: boolean },
    message = '开通「知之会员」可阅读当月《流月运书》，或使用知之筹单月解锁',
  ) {
    const creditOffer = buildCreditOffer(
      'monthly_fortune',
      access.plan === 'member',
      access.credits?.available_balance ?? 0,
    ) as unknown as Record<string, unknown>;
    super(message, ErrorCode.FORBIDDEN, 403, {
      code: 'MEMBERSHIP_REQUIRED',
      cause: 'MEMBERSHIP_REQUIRED',
      retryable: false,
      access,
      credit_offer: creditOffer,
    });
    this.name = 'MonthlyFortuneMembershipRequiredError';
    this.access = access;
    this.creditOffer = creditOffer;
    Object.setPrototypeOf(this, MonthlyFortuneMembershipRequiredError.prototype);
  }
}

export class MonthlyFortuneUnavailableError extends AppError {
  public readonly retryable: boolean;
  public readonly retryAfterMs?: number;
  public readonly artifactId?: string;

  constructor(
    message: string,
    options: {
      cause: string;
      retryable: boolean;
      retryAfterMs?: number;
      artifactId?: string;
    },
  ) {
    super(message, ErrorCode.SERVICE_UNAVAILABLE, 503, {
      code: 'MONTHLY_FORTUNE_UNAVAILABLE',
      cause: options.cause,
      retryable: options.retryable,
      ...(options.retryAfterMs !== undefined ? { retry_after_ms: options.retryAfterMs } : {}),
      ...(options.artifactId ? { artifact_id: options.artifactId } : {}),
    });
    this.name = 'MonthlyFortuneUnavailableError';
    this.retryable = options.retryable;
    this.retryAfterMs = options.retryAfterMs;
    this.artifactId = options.artifactId;
    Object.setPrototypeOf(this, MonthlyFortuneUnavailableError.prototype);
  }
}

export interface GetMonthlyFortuneSummaryInput {
  bazi_profile_id?: string;
  locale?: SupportedLocale;
}

export interface PollMonthlyFortuneInput {
  liuyue_key?: string;
  bazi_profile_id?: string;
  locale?: SupportedLocale;
}

export interface ResolveMonthlyFortuneInput {
  bazi_profile_id?: string;
  liuyue_key?: string;
  locale?: SupportedLocale;
  payment_mode?: 'quota' | 'credits';
  idempotency_key?: string;
}

export interface MonthlyFortuneSummaryResponseDTO extends MonthlyFortuneSummaryDTO {
  content_locale?: SupportedLocale;
  source_locale?: SupportedLocale;
}

export interface MonthlyFortuneServiceDependencies {
  artifacts: Pick<
    MonthlyFortuneRepository,
    | 'claim'
    | 'findById'
    | 'findByIdentity'
    | 'listByMonth'
    | 'findLatestReadyForMonth'
    | 'finalize'
    | 'markRetryWait'
    | 'linkHistoryRecord'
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
  resolveProfile: (userId: string, profileId?: string) => Promise<BaziProfile | null>;
  getUser: (userId: string) => Promise<User | null>;
  getAccess: (userId: string) => Promise<ContentAccess>;
  allowSandbox: (userId: string) => boolean;
  projectFacts: typeof projectMonthlyFortuneFacts;
  buildBannerPreview: typeof buildDeterministicMonthlyBannerPreview;
  generateReport: typeof generateMonthlyFortuneWithAi;
  renderReport: typeof renderMonthlyFortuneWithAi;
  persistHistory: typeof persistReadyMonthlyFortuneHistory;
  now: () => Date;
  generationEnabled: () => boolean;
}

async function defaultResolveProfile(
  userId: string,
  profileId?: string,
): Promise<BaziProfile | null> {
  if (profileId && profileId.trim()) {
    const owned = await baziProfileRepository.findOwnedById(userId, profileId.trim());
    if (!owned) {
      throw new NotFoundError('八字档案不存在');
    }
    return owned;
  }

  const { items } = await baziProfileRepository.findByOwner(userId, {
    page: 1,
    page_size: 10,
  });
  if (items.length === 0) {
    return null;
  }
  const chosen = items.find((item) => item.is_owner) ?? items[0];
  return baziProfileRepository.findOwnedById(userId, chosen.id);
}

const defaultDependencies: MonthlyFortuneServiceDependencies = {
  artifacts: monthlyFortuneRepository,
  renditions: contentRenditionRepository,
  resolveProfile: defaultResolveProfile,
  getUser: userRepository.findById.bind(userRepository),
  getAccess: getContentAccess,
  allowSandbox: allowsTestMembership,
  projectFacts: projectMonthlyFortuneFacts,
  buildBannerPreview: buildDeterministicMonthlyBannerPreview,
  generateReport: generateMonthlyFortuneWithAi,
  renderReport: renderMonthlyFortuneWithAi,
  persistHistory: persistReadyMonthlyFortuneHistory,
  now: () => new Date(),
  generationEnabled: () => readBooleanFlag('MONTHLY_FORTUNE_V1_GENERATION_ENABLED', true),
};

export function createMonthlyFortuneService(
  overrides: Partial<MonthlyFortuneServiceDependencies> = {},
) {
  const dependencies: MonthlyFortuneServiceDependencies = {
    ...defaultDependencies,
    ...overrides,
  };

  return {
    getMonthlyFortuneSummary: (
      userId: string,
      input: GetMonthlyFortuneSummaryInput = {},
    ): Promise<MonthlyFortuneSummaryResponseDTO> =>
      getMonthlyFortuneSummaryWithDependencies(dependencies, userId, input),

    getMonthlyFortune: (
      userId: string,
      input: PollMonthlyFortuneInput = {},
    ): Promise<MonthlyFortuneSummaryResponseDTO> =>
      getMonthlyFortuneWithDependencies(dependencies, userId, input),

    resolveMonthlyFortune: (
      userId: string,
      input: ResolveMonthlyFortuneInput = {},
    ): Promise<MonthlyFortuneSummaryResponseDTO> =>
      resolveMonthlyFortuneWithDependencies(dependencies, userId, input),
  };
}

const defaultService = createMonthlyFortuneService();

export const getMonthlyFortuneSummary = defaultService.getMonthlyFortuneSummary;
export const getMonthlyFortune = defaultService.getMonthlyFortune;
export const resolveMonthlyFortune = defaultService.resolveMonthlyFortune;

// ============================================================
// 1. Read-Only Summary (`GET /api/v2/fortune/monthly/summary`)
// ============================================================

async function getMonthlyFortuneSummaryWithDependencies(
  dependencies: MonthlyFortuneServiceDependencies,
  userId: string,
  input: GetMonthlyFortuneSummaryInput,
): Promise<MonthlyFortuneSummaryResponseDTO> {
  assertUserId(userId);
  const targetLocale = parseOptionalLocale(input.locale);
  const now = dependencies.now();

  const [profile, user, rawAccess] = await Promise.all([
    dependencies.resolveProfile(userId, input.bazi_profile_id),
    dependencies.getUser(userId),
    dependencies.getAccess(userId),
  ]);
  const access = withMonthlyFortuneAccess(rawAccess);

  if (!profile) {
    return buildProfilelessPendingSummary(now, targetLocale, access);
  }

  // Strictly pure BaZi facts + static user reality context (zero daily click-rate signals).
  const facts = projectFactsSafely(dependencies, {
    profile,
    now,
    locale: targetLocale,
  });
  const realityContext = buildMonthlyFortuneRealityContext(profile, user);
  const inputHash = computeMonthlyInputHash(facts, realityContext);
  const preview = dependencies.buildBannerPreview(facts, targetLocale);

  const monthRows = await dependencies.artifacts.listByMonth(userId, facts.liuyue_key);
  return projectReadOnlyMonthlyState(
    dependencies,
    userId,
    facts,
    preview,
    inputHash,
    monthRows,
    access,
    targetLocale,
    now,
  );
}

// ============================================================
// 2. Read-Only Poll / Fetch (`GET /api/v2/fortune/monthly`)
// ============================================================

async function getMonthlyFortuneWithDependencies(
  dependencies: MonthlyFortuneServiceDependencies,
  userId: string,
  input: PollMonthlyFortuneInput,
): Promise<MonthlyFortuneSummaryResponseDTO> {
  assertUserId(userId);
  const targetLocale = parseOptionalLocale(input.locale);
  const explicitLiuyueKey = validateOptionalLiuyueKey(input.liuyue_key);
  const now = dependencies.now();

  const [profile, user, rawAccess] = await Promise.all([
    dependencies.resolveProfile(userId, input.bazi_profile_id),
    dependencies.getUser(userId),
    dependencies.getAccess(userId),
  ]);
  const access = withMonthlyFortuneAccess(rawAccess);

  if (!profile) {
    if (explicitLiuyueKey) {
      const existingRows = await dependencies.artifacts.listByMonth(userId, explicitLiuyueKey);
      const readyRow = existingRows.find((r) => r.status === 'ready' && r.report_content);
      if (readyRow) {
        return buildReadySummaryFromRow(
          dependencies,
          userId,
          readyRow,
          access,
          targetLocale,
          now,
        );
      }
    }
    return buildProfilelessPendingSummary(now, targetLocale, access, explicitLiuyueKey);
  }

  const facts = projectFactsSafely(dependencies, {
    profile,
    now,
    liuyueKey: explicitLiuyueKey,
    locale: targetLocale,
  });
  const realityContext = buildMonthlyFortuneRealityContext(profile, user);
  const inputHash = computeMonthlyInputHash(facts, realityContext);
  const preview = dependencies.buildBannerPreview(facts, targetLocale);
  const monthRows = await dependencies.artifacts.listByMonth(userId, facts.liuyue_key);

  return projectReadOnlyMonthlyState(
    dependencies,
    userId,
    facts,
    preview,
    inputHash,
    monthRows,
    access,
    targetLocale,
    now,
  );
}

// ============================================================
// 3. Atomic Claim & Generate (`POST /api/v2/fortune/monthly`)
// ============================================================

async function resolveMonthlyFortuneWithDependencies(
  dependencies: MonthlyFortuneServiceDependencies,
  userId: string,
  input: ResolveMonthlyFortuneInput,
): Promise<MonthlyFortuneSummaryResponseDTO> {
  assertUserId(userId);
  const targetLocale = parseOptionalLocale(input.locale);
  const explicitLiuyueKey = validateOptionalLiuyueKey(input.liuyue_key);
  const now = dependencies.now();

  const [profile, user, rawAccess] = await Promise.all([
    dependencies.resolveProfile(userId, input.bazi_profile_id),
    dependencies.getUser(userId),
    dependencies.getAccess(userId),
  ]);
  const access = withMonthlyFortuneAccess(rawAccess);
  const isMember = isMonthlyFortuneMember(access);
  const fundingSource = input.payment_mode === 'credits' ? 'credits' : 'quota';

  // Fast pre-check for non-members on quota mode: return existing READY row or reject with 403 + credit_offer
  if (!isMember && fundingSource === 'quota') {
    const fallbackLiuyueKey = explicitLiuyueKey
      ?? (profile
        ? projectFactsSafely(dependencies, { profile, now, locale: targetLocale }).liuyue_key
        : resolveFallbackCalendarMonth(now).liuyueKey);

    const existingReady = await dependencies.artifacts.findLatestReadyForMonth(
      userId,
      fallbackLiuyueKey,
    );
    if (existingReady && existingReady.status === 'ready' && existingReady.report_content) {
      return buildReadySummaryFromRow(
        dependencies,
        userId,
        existingReady,
        access,
        targetLocale,
        now,
      );
    }

    throw new MonthlyFortuneMembershipRequiredError(access);
  }

  if (!profile) {
    throw new NotFoundError('请先创建八字档案后再开启流月运书');
  }

  const currentSolarLiuyueKey = projectFactsSafely(dependencies, {
    profile,
    now,
    locale: targetLocale,
  }).liuyue_key;

  const facts = projectFactsSafely(dependencies, {
    profile,
    now,
    liuyueKey: explicitLiuyueKey,
    locale: targetLocale,
  });
  const realityContext = buildMonthlyFortuneRealityContext(profile, user);
  const inputHash = computeMonthlyInputHash(facts, realityContext);
  const preview = dependencies.buildBannerPreview(facts, targetLocale);

  if (!dependencies.generationEnabled()) {
    const existingReady = await dependencies.artifacts.findLatestReadyForMonth(
      userId,
      facts.liuyue_key,
    );
    if (existingReady && existingReady.status === 'ready' && existingReady.report_content) {
      return buildReadySummaryFromRow(
        dependencies,
        userId,
        existingReady,
        access,
        targetLocale,
        now,
      );
    }
    throw new MonthlyFortuneUnavailableError('流月运书生成服务暂时关闭，请稍后再试', {
      cause: 'GENERATION_DISABLED',
      retryable: false,
    });
  }

  const factsSnapshotRecord = buildPersistedFactsSnapshot(facts, realityContext);

  const runClaimAndGenerate = async (creditReservationId: string | null): Promise<{
    summary: MonthlyFortuneSummaryResponseDTO;
    newlyGenerated: boolean;
  }> => {
    const claim = await dependencies.artifacts.claim({
      userId,
      profileId: profile.id,
      liuyueKey: facts.liuyue_key,
      inputHash,
      sourceLocale: targetLocale,
      factsSnapshot: factsSnapshotRecord,
      allowSandbox: dependencies.allowSandbox(userId),
      maxRecalculations: MAX_RECALCULATIONS_PER_MONTH,
      currentLiuyueKey: currentSolarLiuyueKey,
      fundingSource,
      creditReservationId,
    });

    if (claim.outcome === 'membership_required') {
      throw new MonthlyFortuneMembershipRequiredError(
        withMonthlyFortuneAccess({ ...access, plan: 'free', monthly_fortune_enabled: false }),
      );
    }
    if (claim.outcome === 'credits_required_past_month') {
      throw new MonthlyFortuneMembershipRequiredError(
        access,
        '会员免费包含当期流月运书，历史或跨期流月可使用知之筹单月解锁',
      );
    }

    if (
      claim.outcome === 'ready'
      || claim.outcome === 'ready_capped'
      || claim.outcome === 'ready_expired_member'
    ) {
      const readyRow = claim.artifactId
        ? await dependencies.artifacts.findById(userId, claim.artifactId)
        : await dependencies.artifacts.findLatestReadyForMonth(userId, facts.liuyue_key);
      if (!readyRow || readyRow.status !== 'ready' || !readyRow.report_content) {
        throw new MonthlyFortuneUnavailableError('流月运书读取未完成，请重试', {
          cause: 'PERSISTENCE_INCOMPLETE',
          retryable: true,
          retryAfterMs: 1_500,
        });
      }
      return {
        summary: await resolveReadyMonthlyFortuneForLocale(
          dependencies,
          readyRow,
          facts,
          realityContext,
          access,
          targetLocale,
        ),
        newlyGenerated: false,
      };
    }

    if (claim.outcome === 'join') {
      return {
        summary: {
          liuyue_key: facts.liuyue_key,
          status: 'generating',
          artifact_id: claim.artifactId,
          eyebrow: preview.eyebrow,
          headline: preview.headline,
          hook: preview.hook,
          solar_range_label: preview.solar_range_label,
          poll_after_ms: DEFAULT_POLL_AFTER_MS,
          access,
          report: null,
        },
        newlyGenerated: false,
      };
    }

    if (claim.outcome === 'wait') {
      const waitMs = retryDelayMs(claim.nextRetryAt, dependencies.now(), 15_000);
      throw new MonthlyFortuneUnavailableError('流月运书正在恢复重试，请稍后再试', {
        cause: 'RETRY_WAIT',
        retryable: true,
        retryAfterMs: waitMs,
        artifactId: claim.artifactId ?? undefined,
      });
    }

    if (claim.outcome === 'busy') {
      throw new MonthlyFortuneUnavailableError('当前展卷人数较多，请稍后重试', {
        cause: 'GENERATION_BUSY',
        retryable: true,
        retryAfterMs: randomInt(5_000, 12_001),
        artifactId: claim.artifactId ?? undefined,
      });
    }

    const artifactId = requiredId(claim.artifactId, 'artifactId');
    const leaseToken = requiredId(claim.leaseToken, 'leaseToken');
    const existingRow = claim.outcome === 'owner_takeover'
      ? await dependencies.artifacts.findById(userId, artifactId)
      : null;
    const parentLocale = existingRow
      ? normalizeStoredLocale(existingRow.source_locale)
      : targetLocale;
    const attemptCount = existingRow ? existingRow.attempt_count : 1;

    const executionPlan = resolveAiExecutionPlan({
      isMember,
      module: 'monthly_fortune',
      fundingSource,
      locale: parentLocale,
    });

    let generated: Awaited<ReturnType<typeof generateMonthlyFortuneWithAi>>;
    try {
      const generationFacts = parentLocale === facts.locale
        ? facts
        : projectFactsSafely(dependencies, {
            profile,
            now,
            liuyueKey: facts.liuyue_key,
            locale: parentLocale,
          });

      generated = await dependencies.generateReport({
        facts: generationFacts,
        realityContext,
        locale: parentLocale,
        executionPlan,
      });
    } catch (error) {
      const failure = classifyAiFailure(error);
      const backoffSeconds = computeRetryBackoffSeconds(attemptCount);
      await dependencies.artifacts.markRetryWait({
        artifactId,
        userId,
        leaseToken,
        leaseEpoch: claim.leaseEpoch,
        retryAfterSeconds: backoffSeconds,
        lastError: `${failure.cause}: ${failure.message}`.slice(0, 500),
      });
      throw new MonthlyFortuneUnavailableError('流月运书暂未排印完成，请稍后轻触重试', {
        cause: failure.cause,
        retryable: true,
        retryAfterMs: backoffSeconds * 1_000,
        artifactId,
      });
    }

    const finalized = await dependencies.artifacts.finalize({
      artifactId,
      userId,
      leaseToken,
      leaseEpoch: claim.leaseEpoch,
      factsSnapshot: factsSnapshotRecord,
      reportContent: generated.report,
      promptVersion: generated.promptVersion,
      modelUsed: generated.modelUsed,
    });

    const savedRow = await dependencies.artifacts.findById(userId, artifactId);
    if (!finalized && (!savedRow || savedRow.status !== 'ready' || !savedRow.report_content)) {
      throw new MonthlyFortuneUnavailableError('流月运书落库租约已切换，请稍后刷新', {
        cause: 'LEASE_LOST',
        retryable: true,
        retryAfterMs: 1_500,
        artifactId,
      });
    }
    if (!savedRow || savedRow.status !== 'ready' || !savedRow.report_content) {
      throw new MonthlyFortuneUnavailableError('流月运书保存尚未完成，请稍后重试', {
        cause: 'PERSISTENCE_INCOMPLETE',
        retryable: true,
        retryAfterMs: 1_500,
        artifactId,
      });
    }

    const summary = await resolveReadyMonthlyFortuneForLocale(
      dependencies,
      savedRow,
      facts,
      realityContext,
      access,
      targetLocale,
    );
    return { summary, newlyGenerated: true };
  };

  if (fundingSource === 'credits') {
    const wrapped = await withReservedCredits({
      userId,
      sku: 'monthly_fortune',
      isMember,
      idempotencyKey: input.idempotency_key || `monthly:${userId}:${facts.liuyue_key}:${inputHash.slice(0, 12)}`,
      source: 'monthly_fortune',
      metadata: { liuyue_key: facts.liuyue_key },
      work: (reservation) => runClaimAndGenerate(reservation.reservation_id),
      shouldCommit: (out) => out.newlyGenerated && out.summary.status === 'ready',
      resolveSourceId: (out) => out.summary.artifact_id ?? null,
    });
    return wrapped.result.summary;
  }

  return (await runClaimAndGenerate(null)).summary;
}

// ============================================================
// Shared Read-Only Projection & Bilingual Rendition Helpers
// ============================================================

async function projectReadOnlyMonthlyState(
  dependencies: MonthlyFortuneServiceDependencies,
  userId: string,
  facts: MonthlyFortuneFactsWithoutUserContext,
  preview: { eyebrow: string; headline: string; hook: string; solar_range_label: string },
  inputHash: string,
  monthRows: MonthlyFortuneArtifactRow[],
  access: ContentAccess & { monthly_fortune_enabled: boolean },
  targetLocale: SupportedLocale,
  now: Date,
): Promise<MonthlyFortuneSummaryResponseDTO> {
  const isMember = isMonthlyFortuneMember(access);
  const readyRows = monthRows.filter((r) => r.status === 'ready' && r.report_content !== null);
  const exactRow = monthRows.find((r) => r.input_hash === inputHash) ?? null;
  const activeGeneratingRow = monthRows.find(
    (r) =>
      r.status === 'generating'
      && r.lease_expires_at !== null
      && Date.parse(r.lease_expires_at) > now.getTime(),
  ) ?? null;

  // 1. Exact input_hash is already READY: return immediately!
  if (exactRow && exactRow.status === 'ready' && exactRow.report_content) {
    return buildReadySummaryFromRow(
      dependencies,
      userId,
      exactRow,
      access,
      targetLocale,
      now,
      preview,
    );
  }

  // 2. An active generation lease is currently running for this user & month: report 'generating'!
  if (activeGeneratingRow) {
    return {
      liuyue_key: facts.liuyue_key,
      status: 'generating',
      artifact_id: activeGeneratingRow.id,
      eyebrow: preview.eyebrow,
      headline: preview.headline,
      hook: preview.hook,
      solar_range_label: preview.solar_range_label,
      poll_after_ms: DEFAULT_POLL_AFTER_MS,
      access,
      report: null,
    };
  }

  // 3. Non-member (e.g. expired membership) OR member at recalculation cap (1 initial + 3 recalcs = 4):
  //    if an older READY row exists for this month, return that latest READY report!
  //    Only `ready` and actively leased `generating` rows count against the cap; transient `retry_wait` rows do not burn slots.
  const latestReady = readyRows[0] ?? null;
  const activeOrReadyCount = monthRows.filter(
    (r) =>
      (r.status === 'ready' && r.report_content !== null)
      || (r.status === 'generating'
        && r.lease_expires_at !== null
        && Date.parse(r.lease_expires_at) > now.getTime()),
  ).length;
  const overRecalcCap =
    readyRows.length >= 1 + MAX_RECALCULATIONS_PER_MONTH
    || activeOrReadyCount >= 1 + MAX_RECALCULATIONS_PER_MONTH;

  if (latestReady && (!isMember || overRecalcCap)) {
    return buildReadySummaryFromRow(
      dependencies,
      userId,
      latestReady,
      access,
      targetLocale,
      now,
      preview,
    );
  }

  // 4. Otherwise (no READY row yet, or member edited profile with recalc budget remaining,
  //    or a prior transient error is resting in `retry_wait` awaiting user tap): return 'pending'!
  return {
    liuyue_key: facts.liuyue_key,
    status: 'pending',
    artifact_id: exactRow?.id ?? latestReady?.id ?? null,
    eyebrow: preview.eyebrow,
    headline: preview.headline,
    hook: preview.hook,
    solar_range_label: preview.solar_range_label,
    poll_after_ms: null,
    access,
    report: null,
  };
}

async function buildReadySummaryFromRow(
  dependencies: MonthlyFortuneServiceDependencies,
  userId: string,
  row: MonthlyFortuneArtifactRow,
  access: ContentAccess & { monthly_fortune_enabled: boolean },
  targetLocale: SupportedLocale,
  now: Date,
  previewFallback?: { eyebrow: string; solar_range_label: string },
): Promise<MonthlyFortuneSummaryResponseDTO> {
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  const sourceReport = parseStoredMonthlyFortuneReport(row.report_content);

  await archiveMonthlyArtifactOnce(dependencies, row);

  if (sourceLocale !== targetLocale) {
    const rendition = await dependencies.renditions.findByTarget(
      userId,
      'monthly_fortune',
      row.id,
      targetLocale,
    );
    if (rendition?.status === 'ready' && rendition.payload_json) {
      try {
        const renderedReport = parseStoredMonthlyFortuneReport(rendition.payload_json);
        return formatReadySummaryDTO(
          row.id,
          renderedReport,
          access,
          targetLocale,
          sourceLocale,
          previewFallback,
        );
      } catch {
        // Fall through to canonical source report if stored rendition is malformed.
      }
    }
    if (
      rendition?.status === 'generating'
      && rendition.lease_expires_at
      && Date.parse(rendition.lease_expires_at) > now.getTime()
    ) {
      return {
        liuyue_key: sourceReport.liuyue_key,
        status: 'generating',
        artifact_id: row.id,
        eyebrow: previewFallback?.eyebrow || buildReportEyebrow(sourceReport, targetLocale),
        headline: sourceReport.hero.headline,
        hook: sourceReport.hero.summary_hook,
        solar_range_label:
          previewFallback?.solar_range_label || formatMonthlyFortuneSolarRangeLabel(sourceReport),
        poll_after_ms: DEFAULT_POLL_AFTER_MS,
        access,
        report: null,
        content_locale: sourceLocale,
        source_locale: sourceLocale,
      };
    }
  }

  return formatReadySummaryDTO(
    row.id,
    sourceReport,
    access,
    sourceLocale,
    sourceLocale,
    previewFallback,
  );
}

async function resolveReadyMonthlyFortuneForLocale(
  dependencies: MonthlyFortuneServiceDependencies,
  row: MonthlyFortuneArtifactRow,
  facts: MonthlyFortuneFactsWithoutUserContext,
  realityContext: MonthlyFortuneRealityContext,
  access: ContentAccess & { monthly_fortune_enabled: boolean },
  targetLocale: SupportedLocale,
): Promise<MonthlyFortuneSummaryResponseDTO> {
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  const sourceReport = parseStoredMonthlyFortuneReport(row.report_content);
  const preview = dependencies.buildBannerPreview(facts, targetLocale);

  await archiveMonthlyArtifactOnce(dependencies, row);

  if (sourceLocale === targetLocale) {
    return formatReadySummaryDTO(
      row.id,
      sourceReport,
      access,
      sourceLocale,
      sourceLocale,
      preview,
    );
  }

  const rClaim = await dependencies.renditions.claim({
    userId: row.user_id,
    sourceKind: 'monthly_fortune',
    sourceId: row.id,
    sourceLocale,
    targetLocale,
  });

  if (rClaim.outcome === 'ready') {
    const existing = await dependencies.renditions.findByTarget(
      row.user_id,
      'monthly_fortune',
      row.id,
      targetLocale,
    );
    if (existing?.status === 'ready' && existing.payload_json) {
      const renderedReport = parseStoredMonthlyFortuneReport(existing.payload_json);
      return formatReadySummaryDTO(
        row.id,
        renderedReport,
        access,
        targetLocale,
        sourceLocale,
        preview,
      );
    }
  }

  if (rClaim.outcome === 'join') {
    return {
      liuyue_key: sourceReport.liuyue_key,
      status: 'generating',
      artifact_id: row.id,
      eyebrow: preview.eyebrow,
      headline: preview.headline,
      hook: preview.hook,
      solar_range_label: preview.solar_range_label,
      poll_after_ms: DEFAULT_POLL_AFTER_MS,
      access,
      report: null,
      content_locale: sourceLocale,
      source_locale: sourceLocale,
    };
  }

  if (
    rClaim.outcome === 'wait'
    || rClaim.outcome === 'busy'
    || rClaim.outcome === 'failed'
    || rClaim.outcome === 'daily_limit'
  ) {
    // Graceful fallback: return the canonical READY report with source_locale metadata
    // rather than blocking the reader from opening their book!
    return formatReadySummaryDTO(
      row.id,
      sourceReport,
      access,
      sourceLocale,
      sourceLocale,
      preview,
    );
  }

  const renditionId = requiredId(rClaim.renditionId, 'renditionId');
  const leaseToken = requiredId(rClaim.leaseToken, 'renditionLeaseToken');

  try {
    const rendered = await dependencies.renderReport({
      sourceReport,
      facts,
      relationshipStatus: realityContext.relationship.status,
      sourceLocale,
      targetLocale,
    });

    await dependencies.renditions.finalize({
      renditionId,
      userId: row.user_id,
      leaseToken,
      leaseEpoch: rClaim.leaseEpoch,
      payload: rendered.report as unknown as Record<string, unknown>,
      promptVersion: rendered.promptVersion || MONTHLY_FORTUNE_RENDITION_PROMPT_VERSION,
      outputSchemaVersion: rendered.outputSchemaVersion || MONTHLY_FORTUNE_OUTPUT_SCHEMA_VERSION,
      modelId: rendered.modelId,
      metrics: rendered.metrics,
    });

    return formatReadySummaryDTO(
      row.id,
      rendered.report,
      access,
      targetLocale,
      sourceLocale,
      preview,
    );
  } catch (error) {
    const failure = classifyAiFailure(error);
    await dependencies.renditions.markRetryWait({
      renditionId,
      userId: row.user_id,
      leaseToken,
      leaseEpoch: rClaim.leaseEpoch,
      retryAfterSeconds: 45,
      errorCode: failure.cause,
    });
    // Return canonical READY source report so user is never locked out of reading.
    return formatReadySummaryDTO(
      row.id,
      sourceReport,
      access,
      sourceLocale,
      sourceLocale,
      preview,
    );
  }
}

async function archiveMonthlyArtifactOnce(
  dependencies: MonthlyFortuneServiceDependencies,
  row: MonthlyFortuneArtifactRow,
): Promise<void> {
  if (row.status !== 'ready' || !row.report_content || row.history_record_id) return;
  try {
    const historyRecord = await dependencies.persistHistory(row);
    if (historyRecord) {
      await dependencies.artifacts.linkHistoryRecord(row.id, row.user_id, historyRecord.id);
      row.history_record_id = historyRecord.id;
    }
  } catch (error) {
    console.error('[History] 流月运书归档写入失败，不影响主响应:', error);
  }
}

function formatReadySummaryDTO(
  artifactId: string,
  report: MonthlyFortuneReportContent,
  access: ContentAccess & { monthly_fortune_enabled: boolean },
  contentLocale: SupportedLocale,
  sourceLocale: SupportedLocale,
  previewFallback?: { eyebrow: string; solar_range_label: string },
): MonthlyFortuneSummaryResponseDTO {
  const eyebrow = contentLocale === 'en'
    ? (previewFallback?.eyebrow || buildReportEyebrow(report, 'en'))
    : buildReportEyebrow(report, 'zh-Hans');
  const solarRangeLabel = previewFallback?.solar_range_label
    || formatMonthlyFortuneSolarRangeLabel(report);

  return {
    liuyue_key: report.liuyue_key,
    status: 'ready',
    artifact_id: artifactId,
    eyebrow,
    headline: report.hero.headline,
    hook: report.hero.summary_hook,
    solar_range_label: solarRangeLabel,
    poll_after_ms: null,
    access,
    report,
    content_locale: contentLocale,
    source_locale: sourceLocale,
  };
}

function buildReportEyebrow(
  report: MonthlyFortuneReportContent,
  locale: SupportedLocale,
): string {
  if (locale === 'en') {
    return `Monthly Fortune Book · ${report.liuyue_key.slice(0, 4)}`;
  }
  return `流月运书 · ${report.year_gan_zhi}年${report.month_gan_zhi}月`;
}

export function computeMonthlyInputHash(
  facts: MonthlyFortuneFactsWithoutUserContext,
  realityContext: MonthlyFortuneRealityContext,
): string {
  // Exclude volatile `zhizhi_understanding` (calibration timestamps, counts, behavior signals)
  // so routine seals or atlas toggles never invalidate an already-READY Monthly Fortune Book
  // or burn a user's monthly recalculation slot.
  const { zhizhi_understanding: _volatileUnderstanding, ...declaredRealityContext } = realityContext;
  const payload = {
    schema_version: MONTHLY_FORTUNE_SCHEMA_VERSION,
    fact_hash: hashMonthlyFortuneFacts(facts),
    reality_context: declaredRealityContext,
  };
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

function buildPersistedFactsSnapshot(
  facts: MonthlyFortuneFactsWithoutUserContext,
  realityContext: MonthlyFortuneRealityContext,
): Record<string, unknown> {
  return {
    monthly_facts_without_user_context: facts,
    reality_context: realityContext,
  };
}

function projectFactsSafely(
  dependencies: MonthlyFortuneServiceDependencies,
  input: Parameters<typeof projectMonthlyFortuneFacts>[0],
): MonthlyFortuneFactsWithoutUserContext {
  try {
    return dependencies.projectFacts(input);
  } catch (error) {
    if (error instanceof MonthlyFortuneFactError) {
      if (error.code === 'INVALID_LIUYUE_KEY' || error.code === 'LIUYUE_NOT_FOUND') {
        throw new ValidationError(error.message, {
          code: error.code,
          cause: error.code,
          retryable: false,
        });
      }
      throw new ServiceUnavailableError(`流月排盘事实暂不可用：${error.message}`, {
        code: 'MONTHLY_FORTUNE_UNAVAILABLE',
        cause: error.code,
        retryable: false,
      });
    }
    throw error;
  }
}

function buildProfilelessPendingSummary(
  now: Date,
  locale: SupportedLocale = DEFAULT_LOCALE,
  access: ContentAccess & { monthly_fortune_enabled: boolean },
  explicitLiuyueKey?: string,
): MonthlyFortuneSummaryResponseDTO {
  const cal = resolveFallbackCalendarMonth(now, explicitLiuyueKey);
  if (locale === 'en') {
    return {
      liuyue_key: cal.liuyueKey,
      status: 'pending',
      artifact_id: null,
      eyebrow: 'Monthly Fortune Book',
      headline: 'Complete your birth chart to open this month’s five-volume reading',
      hook: 'Once your birth profile is saved, ZhiZhi projects your personal solar-term pacing, career, resources, relationships, and four key turning days.',
      solar_range_label: cal.solarRangeLabelEn,
      poll_after_ms: null,
      access,
      report: null,
    };
  }
  return {
    liuyue_key: cal.liuyueKey,
    status: 'pending',
    artifact_id: null,
    eyebrow: `流月运书 · ${cal.yearGanZhi}年${cal.monthGanZhi}月`,
    headline: '补全生辰档案，展卷开启本月五卷运书',
    hook: '保存本人八字档案后，即可按节气交接推演本月总势、事业、财帛、感情单路指引与四个关键应期节点。',
    solar_range_label: cal.solarRangeLabelZh,
    poll_after_ms: null,
    access,
    report: null,
  };
}

const STEMS_10 = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'] as const;
const BRANCHES_12 = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'] as const;

function yearGanZhiFromBaziYear(baziYear: number): string {
  const offset = (((baziYear - 4) % 60) + 60) % 60;
  return `${STEMS_10[offset % 10]}${BRANCHES_12[offset % 12]}`;
}

export function resolveFallbackCalendarMonth(now: Date, explicitLiuyueKey?: string) {
  const ymd = resolveShanghaiDateString(now);
  const [y, m, d] = ymd.split('-').map(Number);
  // Use day-level solar-term month/year (`getMonthInGanZhi` + `getYearInGanZhiByLiChun` at Shanghai noon)
  // so solar-term transition days (`交节日`) match `projectMonthlyFortuneFacts` and `ganzhi-calendar-2025-2030.json` 100%.
  const lunar = Solar.fromYmdHms(y, m, d, 12, 0, 0).getLunar();
  const monthGanZhi = explicitLiuyueKey
    ? explicitLiuyueKey.slice(5)
    : String(lunar.getMonthInGanZhi() || '己亥');
  const baziYear = explicitLiuyueKey
    ? Number(explicitLiuyueKey.slice(0, 4))
    : (m <= 2 && (monthGanZhi.endsWith('丑') || monthGanZhi.endsWith('子')) ? y - 1 : y);
  const yearGanZhi = explicitLiuyueKey
    ? yearGanZhiFromBaziYear(baziYear)
    : String(lunar.getYearInGanZhiByLiChun?.() || yearGanZhiFromBaziYear(baziYear));
  const liuyueKey = explicitLiuyueKey || `${baziYear}-${monthGanZhi}`;
  return {
    liuyueKey,
    yearGanZhi,
    monthGanZhi,
    solarRangeLabelZh: `${String(m).padStart(2, '0')}月节气月`,
    solarRangeLabelEn: `${ymd.slice(0, 7)} Solar Month`,
  };
}

function assertUserId(userId: string): void {
  if (!userId || !userId.trim()) {
    throw new ValidationError('缺少有效用户身份');
  }
}

function validateOptionalLiuyueKey(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!LIUYUE_KEY_REGEX.test(trimmed)) {
    throw new ValidationError('liuyue_key 格式无效，须为 YYYY-干支（如 2026-己亥）', {
      code: 'INVALID_LIUYUE_KEY',
      cause: 'INVALID_LIUYUE_KEY',
      retryable: false,
    });
  }
  return trimmed;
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
    throw new MonthlyFortuneUnavailableError(`流月运书缺少 ${label}`, {
      cause: 'INVALID_CLAIM_RESULT',
      retryable: true,
    });
  }
  return value;
}

function readBooleanFlag(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return fallback;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    return `{${Object.keys(rec)
      .filter((key) => rec[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(rec[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
