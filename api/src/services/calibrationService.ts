import { baziProfileRepository } from '../database/repositories/BaziProfileRepository';
import { userRepository } from '../database/repositories/UserRepository';
import type { BaziProfile } from '../models/BaziProfile';
import {
  CALIBRATION_DIMENSION_KEYS,
  CALIBRATION_OUTCOME_STATES,
  CALIBRATION_PALACE_ROUTES,
  CALIBRATION_SOURCE_KINDS,
  type CalibrationAtlasDTO,
  type CalibrationDimensionKey,
  type CalibrationEpisodeRow,
  type CalibrationManualOverrides,
  type CalibrationMemoryEchoDTO,
  type CalibrationOutcomeState,
  type CalibrationPalaceRoute,
  type CalibrationPhaseOffsetDays,
  type CalibrationSourceKind,
  type InsightGroundingHeaderDTO,
  type InsightVerificationWindowDTO,
  type RetrodictionSessionDTO,
  type SubmitRetrodictionBatchRequest,
  type UpdateAtlasControlRequest,
  type UpsertCalibrationSealRequest,
  type WindowSealPresetDTO,
} from '../models/Calibration';
import type { User } from '../models/User';
import {
  CalibrationRepository,
  calibrationRepository,
} from '../repositories/calibrationRepository';
import {
  buildCalibrationAtlas,
  buildLearnedReceiptText,
  buildMemoryEchoFromEpisode,
  buildRetrodictionSession,
  buildWindowSealMicroTags,
  extractNormalizedNatalContext,
  formatShanghaiYmd,
  getShanghaiYear,
  inferPalaceRouteFromBaziTags,
  inferRoutesFromMicroTags,
  romanizeGanZhi,
  scanTenYearWavePeaks,
  summarizeRealityContextForHeader,
} from '../utils/calibrationEngine';
import { buildCalibrationPromptGroundingBlock } from '../utils/calibrationAi';
import { normalizeStoredDailyFortuneProfileContext } from '../utils/dailyFortuneUserContext';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors';
import { DEFAULT_LOCALE, parseOptionalLocale, type SupportedLocale } from '../utils/locale';

export interface CalibrationServiceDependencies {
  repository: Pick<
    CalibrationRepository,
    | 'listEpisodes'
    | 'findEpisodesByHistoryIds'
    | 'findIsomorphicEpisodes'
    | 'upsertEpisode'
    | 'getAtlasSnapshot'
    | 'upsertAtlasSnapshot'
  >;
  findOwnerProfile: (userId: string, profileId?: string) => Promise<BaziProfile>;
  findUser: (userId: string) => Promise<User | null>;
  syncProfileUnderstanding: (
    profile: BaziProfile,
    atlas: CalibrationAtlasDTO,
  ) => Promise<void>;
  now: () => Date;
}

const defaultDependencies: CalibrationServiceDependencies = {
  repository: calibrationRepository,
  findOwnerProfile: async (userId: string, profileId?: string) => {
    if (profileId) {
      const found = await baziProfileRepository.findById(profileId);
      if (!found) throw new NotFoundError('八字档案不存在');
      if (found.owner_user_id !== userId) throw new ForbiddenError('无权访问此八字档案');
      return found;
    }
    const { items } = await baziProfileRepository.findByOwner(userId, {
      is_owner: true,
      page: 1,
      page_size: 5,
    });
    const summaryOwner = items.find((p: BaziProfile) => p.is_owner) ?? items[0];
    if (!summaryOwner) throw new NotFoundError('尚未创建本人八字档案');
    const fullOwner = await baziProfileRepository.findById(summaryOwner.id);
    return fullOwner ?? summaryOwner;
  },
  findUser: async (userId: string) => {
    try {
      return await userRepository.findById(userId);
    } catch {
      return null;
    }
  },
  // Intentionally a no-op in production defaultDependencies: calibration seals,
  // atlas controls, and retrodiction writes live in `calibration_episodes` &
  // `calibration_atlas_snapshots` and MUST NOT mutate `bazi_profiles` (which
  // bumps `bazi_profiles.updated_at` and invalidates ready Daily/Monthly/Insight caches).
  syncProfileUnderstanding: async () => {},
  now: () => new Date(),
};

export function createCalibrationService(
  overrides: Partial<CalibrationServiceDependencies> = {},
) {
  const deps: CalibrationServiceDependencies = {
    ...defaultDependencies,
    ...overrides,
  };

  async function getRetrodictionSession(
    userId: string,
    input: { profileId?: string; locale?: SupportedLocale } = {},
  ): Promise<RetrodictionSessionDTO> {
    const locale = parseOptionalLocale(input.locale);
    const [profile, user] = await Promise.all([
      deps.findOwnerProfile(userId, input.profileId),
      deps.findUser(userId),
    ]);
    const [episodes, snapshot] = await Promise.all([
      deps.repository.listEpisodes(userId, profile.id, { includeArchived: false }),
      deps.repository.getAtlasSnapshot(userId, profile.id),
    ]);

    return buildRetrodictionSession({
      profile,
      user,
      episodes,
      manualOverrides: snapshot?.manual_overrides ?? {},
      locale,
      now: deps.now(),
    });
  }

  async function submitRetrodictionAnswers(
    userId: string,
    request: SubmitRetrodictionBatchRequest,
  ): Promise<RetrodictionSessionDTO> {
    const locale = parseOptionalLocale(request.locale);
    if (!Array.isArray(request.answers) || request.answers.length === 0 || request.answers.length > 5) {
      throw new ValidationError('answers 必须包含 1–5 条前事核验选择');
    }

    const [profile, user] = await Promise.all([
      deps.findOwnerProfile(userId, request.profile_id),
      deps.findUser(userId),
    ]);
    const natal = extractNormalizedNatalContext(profile);
    const peaks = scanTenYearWavePeaks(natal, profile.birth_year || 1996, deps.now());
    const peakByYear = new Map(peaks.map((p) => [p.year, p]));
    const contextSnapshot = normalizeStoredDailyFortuneProfileContext(profile.daily_fortune_context);

    const maxRetroYear = getShanghaiYear(deps.now());
    const validatedAnswers = request.answers.map((answer) => {
      const year = Number(answer.year);
      if (!Number.isInteger(year) || year < 1940 || year > maxRetroYear) {
        throw new ValidationError(`无效的前事年份: ${answer.year}`);
      }
      if (!CALIBRATION_PALACE_ROUTES.includes(answer.palace_route)) {
        throw new ValidationError(`不支持的宫位落点: ${answer.palace_route}`);
      }
      if (natal.hourPrecision === 'unknown' && answer.palace_route === 'hour_duty_vault') {
        throw new ValidationError('未知出生时辰档案不可选择时柱库位落点');
      }
      const trimmedNote = typeof answer.user_note === 'string' ? answer.user_note.trim() : '';
      if (trimmedNote && Array.from(trimmedNote).length > 80) {
        throw new ValidationError('当年经历注脚最长不超过 80 字');
      }
      return {
        year,
        palaceRoute: answer.palace_route,
        userNote: trimmedNote || null,
      };
    });

    for (const answer of validatedAnswers) {
      const { year, palaceRoute, userNote } = answer;
      const matchedPeak = peakByYear.get(year);
      const gz = matchedPeak?.ganZhi ?? `${year}`;
      const periodLabel = locale === 'en' ? `${year} (${romanizeGanZhi(gz)})` : `${year} ${gz}年`;
      const baziTags = matchedPeak
        ? [...matchedPeak.baziTags, `palace_route:${palaceRoute}`]
        : [`year:${year}`, `palace_route:${palaceRoute}`];
      const dimensionKeys: CalibrationDimensionKey[] = matchedPeak?.dimensionKeys ?? ['palace_clash'];

      const copingRoute: 'seal_mediation' | 'output_counter' | 'climate_conservation' =
        palaceRoute === 'day_base'
          ? 'climate_conservation'
          : palaceRoute === 'migration_outer'
            ? 'output_counter'
            : 'seal_mediation';

      const wealthRoute =
        palaceRoute === 'migration_outer'
          ? 'guest_capture'
          : palaceRoute === 'day_base'
            ? 'host_leakage_guard'
            : matchedPeak?.isHostStrain
              ? 'host_leakage_guard'
              : 'skill_monetization';

      await deps.repository.upsertEpisode({
        userId,
        profileId: profile.id,
        sourceKind: 'retrodiction_peak',
        sourceRefId: `retrodiction:${year}`,
        periodKey: String(year),
        periodLabel,
        baziTags,
        dimensionKeys,
        palaceRoute,
        copingRoute,
        wealthRoute,
        outcomeState: 'verified',
        microTags: [`palace:${palaceRoute}`],
        originalClaimExcerpt: matchedPeak?.mechanismSummaryZh ?? null,
        userNote,
        lifeContextSnapshot: contextSnapshot as Record<string, unknown>,
      });
    }

    const [episodes, existingSnapshot] = await Promise.all([
      deps.repository.listEpisodes(userId, profile.id, { includeArchived: false }),
      deps.repository.getAtlasSnapshot(userId, profile.id),
    ]);
    const manualOverrides = existingSnapshot?.manual_overrides ?? {};

    const session = buildRetrodictionSession({
      profile,
      user,
      episodes,
      manualOverrides,
      locale,
      now: deps.now(),
    });

    await deps.repository.upsertAtlasSnapshot({
      userId,
      profileId: profile.id,
      manualOverrides,
      atlasPayload: session.atlas,
      verifiedCount: session.atlas.verified_episode_count,
      retrodictionCompletedAt: deps.now().toISOString(),
    });

    await deps.syncProfileUnderstanding(profile, session.atlas);
    return session;
  }

  async function getCalibrationAtlas(
    userId: string,
    input: { profileId?: string; locale?: SupportedLocale } = {},
  ): Promise<{ atlas: CalibrationAtlasDTO; episodes: CalibrationEpisodeRow[] }> {
    const locale = parseOptionalLocale(input.locale);
    const [profile, user] = await Promise.all([
      deps.findOwnerProfile(userId, input.profileId),
      deps.findUser(userId),
    ]);
    const [episodes, snapshot] = await Promise.all([
      deps.repository.listEpisodes(userId, profile.id, { includeArchived: false }),
      deps.repository.getAtlasSnapshot(userId, profile.id),
    ]);

    const atlas = buildCalibrationAtlas({
      profile,
      user,
      episodes,
      manualOverrides: snapshot?.manual_overrides ?? {},
      locale,
      now: deps.now(),
    });

    return { atlas, episodes };
  }

  async function updateAtlasControl(
    userId: string,
    request: UpdateAtlasControlRequest,
  ): Promise<{ atlas: CalibrationAtlasDTO }> {
    const locale = parseOptionalLocale(request.locale);
    const [profile, user] = await Promise.all([
      deps.findOwnerProfile(userId, request.profile_id),
      deps.findUser(userId),
    ]);
    const natal = extractNormalizedNatalContext(profile);
    const [episodes, existingSnapshot] = await Promise.all([
      deps.repository.listEpisodes(userId, profile.id, { includeArchived: false }),
      deps.repository.getAtlasSnapshot(userId, profile.id),
    ]);

    const nextOverrides: CalibrationManualOverrides = {
      ...(existingSnapshot?.manual_overrides ?? {}),
    };

    switch (request.action) {
      case 'confirm_palace_accuracy': {
        const currentAtlas = buildCalibrationAtlas({
          profile,
          user,
          natal,
          episodes,
          manualOverrides: nextOverrides,
          locale,
          now: deps.now(),
        });
        nextOverrides.palace_primary_override = currentAtlas.palace_distribution.primary_route;
        break;
      }
      case 'override_palace_primary': {
        if (!request.palace_route || !CALIBRATION_PALACE_ROUTES.includes(request.palace_route)) {
          throw new ValidationError('缺少有效的重校宫位落点');
        }
        if (natal.hourPrecision === 'unknown' && request.palace_route === 'hour_duty_vault') {
          throw new ValidationError('未知出生时辰档案不可选择时柱库位落点');
        }
        nextOverrides.palace_primary_override = request.palace_route;
        break;
      }
      case 'archive_flow_coping': {
        nextOverrides.flow_coping_archived = true;
        nextOverrides.flow_coping_archived_at = deps.now().toISOString();
        break;
      }
      case 'restore_flow_coping': {
        nextOverrides.flow_coping_archived = false;
        nextOverrides.flow_coping_archived_at = null;
        break;
      }
      case 'set_phase_offset': {
        if (
          request.phase_offset_days !== -3
          && request.phase_offset_days !== 0
          && request.phase_offset_days !== 3
        ) {
          throw new ValidationError('phase_offset_days 仅支持 -3、0、3');
        }
        nextOverrides.phase_offset_override_days = request.phase_offset_days;
        nextOverrides.phase_offset_reset_at = null;
        break;
      }
      case 'reset_phase_offset': {
        nextOverrides.phase_offset_override_days = null;
        nextOverrides.phase_offset_reset_at = deps.now().toISOString();
        break;
      }
      default:
        throw new ValidationError('不支持的图谱控制动作');
    }

    const atlas = buildCalibrationAtlas({
      profile,
      user,
      natal,
      episodes,
      manualOverrides: nextOverrides,
      locale,
      now: deps.now(),
    });

    await deps.repository.upsertAtlasSnapshot({
      userId,
      profileId: profile.id,
      manualOverrides: nextOverrides,
      atlasPayload: atlas,
      verifiedCount: atlas.verified_episode_count,
    });

    await deps.syncProfileUnderstanding(profile, atlas);
    return { atlas };
  }

  async function getWindowSealPreset(
    userId: string,
    input: {
      profileId?: string;
      sourceKind: CalibrationSourceKind;
      sourceRefId: string;
      periodLabel?: string;
      originalClaimExcerpt?: string;
      baziTags?: string[];
      locale?: SupportedLocale;
    },
  ): Promise<WindowSealPresetDTO> {
    if (!CALIBRATION_SOURCE_KINDS.includes(input.sourceKind)) {
      throw new ValidationError('不支持的印证来源类型');
    }
    const sourceRefId = (input.sourceRefId || '').trim();
    if (!sourceRefId) throw new ValidationError('缺少 source_ref_id');

    const locale = parseOptionalLocale(input.locale);
    const profile = await deps.findOwnerProfile(userId, input.profileId);
    const episodes = await deps.repository.listEpisodes(userId, profile.id, { includeArchived: false });
    const existing = episodes.find(
      (e) => e.source_kind === input.sourceKind && e.source_ref_id === sourceRefId,
    );

    const baziTags = input.baziTags ?? existing?.bazi_tags ?? [];
    const microTagOptions = buildWindowSealMicroTags(input.sourceKind, baziTags, locale);

    return {
      source_kind: input.sourceKind,
      source_ref_id: sourceRefId,
      period_label:
        input.periodLabel?.trim()
        || existing?.period_label
        || (locale === 'en' ? 'Current Window' : '当期应期回响'),
      original_claim_excerpt:
        input.originalClaimExcerpt?.trim()
        || existing?.original_claim_excerpt
        || '',
      bazi_tags: baziTags,
      micro_tag_options: microTagOptions,
      existing_seal: existing
        ? {
            episode_id: existing.id,
            outcome_state: existing.outcome_state,
            micro_tags: existing.micro_tags,
            user_note: existing.user_note,
            updated_at: existing.updated_at,
          }
        : null,
    };
  }

  async function upsertWindowSeal(
    userId: string,
    request: UpsertCalibrationSealRequest,
  ): Promise<{
    episode: CalibrationEpisodeRow;
    learned_receipt: string;
    atlas: CalibrationAtlasDTO;
  }> {
    if (!CALIBRATION_SOURCE_KINDS.includes(request.source_kind)) {
      throw new ValidationError('不支持的印证来源类型');
    }
    if (!CALIBRATION_OUTCOME_STATES.includes(request.outcome_state)) {
      throw new ValidationError('outcome_state 必须是 verified、mitigated 或 diverged');
    }
    const sourceRefId = (request.source_ref_id || '').trim();
    if (!sourceRefId || sourceRefId.length > 160) {
      throw new ValidationError('source_ref_id 长度无效');
    }
    if (typeof request.user_note === 'string' && Array.from(request.user_note.trim()).length > 80) {
      throw new ValidationError('私密注脚最长不超过 80 字');
    }

    const locale = parseOptionalLocale(request.locale);
    const [profile, user] = await Promise.all([
      deps.findOwnerProfile(userId, request.profile_id),
      deps.findUser(userId),
    ]);
    const natal = extractNormalizedNatalContext(profile);

    const hasExplicitMicroTags = Array.isArray(request.micro_tags);
    const microTags = hasExplicitMicroTags
      ? request.micro_tags!.map((t) => String(t).trim()).filter(Boolean).slice(0, 4)
      : [];
    const normalizedUserNote: string | null | undefined =
      request.user_note === undefined
        ? undefined
        : request.user_note === null
          ? null
          : (request.user_note.trim() || null);

    const baziTags = Array.isArray(request.bazi_tags)
      ? request.bazi_tags
          .map((t) => String(t).trim())
          .filter((t) => Boolean(t) && (natal.hourPrecision === 'known' || (t !== 'palace:hour' && t !== 'natal:pillar:hour')))
          .slice(0, 20)
      : [];

    const inferred = inferRoutesFromMicroTags(microTags);
    const inferredPalace = inferPalaceRouteFromBaziTags(baziTags, microTags, natal.hourPrecision);
    const dimensionKeys = new Set<CalibrationDimensionKey>(['palace_clash']);
    if (inferred.copingRoute || request.outcome_state === 'mitigated') {
      dimensionKeys.add('pressure_flow');
    }
    if (inferred.phaseSignalDays !== null) {
      dimensionKeys.add('solar_term_phase');
    }
    if (inferred.wealthRoute) {
      dimensionKeys.add('wealth_capture');
    }

    const todayKey = formatShanghaiYmd(deps.now());
    const periodKey = request.period_key?.trim() || todayKey;
    const periodLabel =
      request.period_label?.trim()
      || (locale === 'en' ? `Window · ${periodKey}` : `${periodKey} 应期`);
    const contextSnapshot = normalizeStoredDailyFortuneProfileContext(profile.daily_fortune_context);

    const episode = await deps.repository.upsertEpisode({
      userId,
      profileId: profile.id,
      sourceKind: request.source_kind,
      sourceRefId,
      historyRecordId: isOptionalUuid(request.history_record_id) ? request.history_record_id : undefined,
      periodKey,
      periodLabel,
      baziTags,
      dimensionKeys: [...dimensionKeys].filter((d) => CALIBRATION_DIMENSION_KEYS.includes(d)),
      palaceRoute: inferredPalace ?? undefined,
      copingRoute: inferred.copingRoute ?? undefined,
      wealthRoute: inferred.wealthRoute ?? undefined,
      phaseSignalDays: inferred.phaseSignalDays ?? undefined,
      outcomeState: request.outcome_state,
      microTags: hasExplicitMicroTags ? microTags : undefined,
      originalClaimExcerpt: request.original_claim_excerpt?.trim() || undefined,
      userNote: normalizedUserNote,
      lifeContextSnapshot: contextSnapshot as Record<string, unknown>,
    });

    const [episodes, existingSnapshot] = await Promise.all([
      deps.repository.listEpisodes(userId, profile.id, { includeArchived: false }),
      deps.repository.getAtlasSnapshot(userId, profile.id),
    ]);
    const manualOverrides = existingSnapshot?.manual_overrides ?? {};

    const atlas = buildCalibrationAtlas({
      profile,
      user,
      natal,
      episodes,
      manualOverrides,
      locale,
      now: deps.now(),
    });

    await deps.repository.upsertAtlasSnapshot({
      userId,
      profileId: profile.id,
      manualOverrides,
      atlasPayload: atlas,
      verifiedCount: atlas.verified_episode_count,
    });

    await deps.syncProfileUnderstanding(profile, atlas);

    const learnedReceipt = buildLearnedReceiptText(
      request.outcome_state,
      episode.micro_tags,
      locale,
    );

    return {
      episode,
      learned_receipt: learnedReceipt,
      atlas,
    };
  }

  /**
   * Resolves Screen 06 calibration enrichments (`grounding_header`, `memory_echo`,
   * `verification_window`, plus prompt grounding block) for a Large Insight Card.
   * Never throws on missing tables or non-calibrated users.
   */
  async function resolveLargeCardCalibrationEnrichment(params: {
    userId: string;
    profileId: string;
    sourceRefId: string;
    factRefs: string[];
    sourceSnapshot?: Record<string, unknown> | null;
    locale?: SupportedLocale;
  }): Promise<{
    groundingHeader: InsightGroundingHeaderDTO | null;
    memoryEcho: CalibrationMemoryEchoDTO | null;
    verificationWindow: InsightVerificationWindowDTO | null;
    promptGroundingBlock: ReturnType<typeof buildCalibrationPromptGroundingBlock>;
  }> {
    try {
      const locale = params.locale ?? DEFAULT_LOCALE;
      const isEn = locale === 'en';
      const [profile, user] = await Promise.all([
        deps.findOwnerProfile(params.userId, params.profileId),
        deps.findUser(params.userId),
      ]);
      const [episodes, snapshot] = await Promise.all([
        deps.repository.listEpisodes(params.userId, profile.id, { includeArchived: false }),
        deps.repository.getAtlasSnapshot(params.userId, profile.id),
      ]);

      const natal = extractNormalizedNatalContext(profile);
      const atlas = buildCalibrationAtlas({
        profile,
        user,
        natal,
        episodes,
        manualOverrides: snapshot?.manual_overrides ?? {},
        locale,
        now: deps.now(),
      });

      const candidateTags = extractSearchableBaziTags(
        params.factRefs,
        params.sourceSnapshot,
        natal.hourPrecision,
      );
      let matchedEpisode: CalibrationEpisodeRow | undefined;

      if (candidateTags.length > 0) {
        const candidateTagSet = new Set(candidateTags);
        matchedEpisode = episodes.find(
          (e) =>
            e.source_ref_id !== params.sourceRefId
            && e.outcome_state !== 'diverged'
            && e.bazi_tags.some((t) => candidateTagSet.has(t)),
        );
      }
      if (!matchedEpisode) {
        matchedEpisode = episodes.find(
          (e) => e.source_ref_id !== params.sourceRefId && e.source_kind === 'retrodiction_peak',
        );
      }

      const memoryEcho = matchedEpisode
        ? buildMemoryEchoFromEpisode(matchedEpisode, locale)
        : null;

      const nowYear = getShanghaiYear(deps.now());
      const validity = (params.sourceSnapshot as any)?.validity;
      const validUntil = typeof validity?.valid_until === 'string' ? validity.valid_until : null;
      const validFrom = typeof validity?.valid_from === 'string' ? validity.valid_from : null;
      const todayYmd = formatShanghaiYmd(deps.now());
      const isMatured = validUntil ? todayYmd >= validUntil.slice(0, 10) : false;

      const phaseDelta = atlas.solar_phase.offset_days;
      const phaseSuffix =
        phaseDelta === -3
          ? (isEn ? ' (pre-shifted 3d for your chart)' : '（已按体感前置3天）')
          : phaseDelta === 3
            ? (isEn ? ' (post-shifted 3d for your chart)' : '（已按体感顺延3天）')
            : '';

      const rawRange = validFrom && validUntil
        ? `${validFrom.slice(5, 10).replace('-', '.')} — ${validUntil.slice(5, 10).replace('-', '.')}`
        : (isEn ? 'Active Timing Window' : '当期应期窗口');

      const existingSeal = episodes.find(
        (e) => e.source_kind === 'large_card' && e.source_ref_id === params.sourceRefId,
      );

      const timingLabel = isEn
        ? `Timing Chart · ${nowYear}`
        : `应期盘面 · ${atlas.palace_distribution.channels[0]?.label.slice(0, 6) || '流月引动'}`;

      const groundingHeader: InsightGroundingHeaderDTO = {
        timing_label: timingLabel,
        target_year: nowYear,
        context_summary: summarizeRealityContextForHeader(
          profile,
          user,
          atlas.verified_episode_count,
          locale,
        ),
        verified_episode_count: atlas.verified_episode_count,
      };

      const verificationWindow: InsightVerificationWindowDTO = {
        source_kind: 'large_card',
        source_ref_id: params.sourceRefId,
        window_label: `${rawRange}${phaseSuffix}`,
        is_matured: isMatured || Boolean(existingSeal),
        outcome_state: existingSeal?.outcome_state ?? null,
        user_note: existingSeal?.user_note ?? null,
        micro_tags: existingSeal?.micro_tags ?? [],
        bazi_tags: candidateTags,
      };

      const promptGroundingBlock = buildCalibrationPromptGroundingBlock({
        atlas,
        memoryEcho,
        locale,
      });

      return {
        groundingHeader,
        memoryEcho,
        verificationWindow,
        promptGroundingBlock,
      };
    } catch {
      return {
        groundingHeader: null,
        memoryEcho: null,
        verificationWindow: null,
        promptGroundingBlock: null,
      };
    }
  }

  return {
    getRetrodictionSession,
    submitRetrodictionAnswers,
    getCalibrationAtlas,
    updateAtlasControl,
    getWindowSealPreset,
    upsertWindowSeal,
    resolveLargeCardCalibrationEnrichment,
  };
}

export const calibrationService = createCalibrationService();

function isOptionalUuid(val: string | null | undefined): val is string {
  if (!val) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim());
}

function extractSearchableBaziTags(
  factRefs: string[],
  sourceSnapshot?: Record<string, unknown> | null,
  hourPrecision: 'known' | 'unknown' = 'known',
): string[] {
  const tags = new Set<string>();
  for (const ref of factRefs || []) {
    if (typeof ref === 'string' && ref.trim()) {
      const trimmed = ref.trim().slice(0, 64);
      if (hourPrecision === 'unknown' && (trimmed === 'palace:hour' || trimmed === 'natal:pillar:hour')) {
        continue;
      }
      tags.add(trimmed);
    }
  }
  const eventFamily = (sourceSnapshot as any)?.event_hypothesis?.event_family;
  if (typeof eventFamily === 'string' && eventFamily.trim()) {
    tags.add(`event_family:${eventFamily.trim()}`);
  }
  const domain = (sourceSnapshot as any)?.domain;
  if (typeof domain === 'string' && domain.trim()) {
    tags.add(`domain:${domain.trim()}`);
    if (domain === 'career') {
      if (hourPrecision === 'known') {
        tags.add('palace:hour');
      }
      tags.add('palace:month');
      tags.add('mechanism:officer_killing_pressure');
    } else if (domain === 'wealth') {
      tags.add('mechanism:wealth_movement');
    } else if (domain === 'love') {
      tags.add('palace:day');
    }
  }
  return [...tags].slice(0, 16);
}
