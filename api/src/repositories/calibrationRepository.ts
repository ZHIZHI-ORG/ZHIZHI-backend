import { supabase } from '../database/supabase';
import {
  CALIBRATION_ATLAS_ENGINE_VERSION,
  type CalibrationAtlasDTO,
  type CalibrationAtlasSnapshotRow,
  type CalibrationCopingRoute,
  type CalibrationDimensionKey,
  type CalibrationEpisodeRow,
  type CalibrationManualOverrides,
  type CalibrationOutcomeState,
  type CalibrationPalaceRoute,
  type CalibrationPhaseOffsetDays,
  type CalibrationSourceKind,
  type CalibrationWealthRoute,
} from '../models/Calibration';

export interface UpsertCalibrationEpisodeRowInput {
  userId: string;
  profileId: string;
  sourceKind: CalibrationSourceKind;
  sourceRefId: string;
  historyRecordId?: string | null;
  periodKey: string;
  periodLabel: string;
  baziTags: string[];
  dimensionKeys: CalibrationDimensionKey[];
  palaceRoute?: CalibrationPalaceRoute | null;
  copingRoute?: CalibrationCopingRoute | null;
  wealthRoute?: CalibrationWealthRoute | null;
  phaseSignalDays?: CalibrationPhaseOffsetDays | null;
  outcomeState: CalibrationOutcomeState;
  microTags?: string[];
  originalClaimExcerpt?: string | null;
  userNote?: string | null;
  lifeContextSnapshot?: Record<string, unknown>;
  isArchived?: boolean;
}

export interface UpsertCalibrationAtlasRowInput {
  userId: string;
  profileId: string;
  manualOverrides: CalibrationManualOverrides;
  atlasPayload: CalibrationAtlasDTO;
  verifiedCount: number;
  retrodictionCompletedAt?: string | null;
}

export class CalibrationRepository {
  async listEpisodes(
    userId: string,
    profileId: string,
    options: { includeArchived?: boolean; limit?: number } = {},
  ): Promise<CalibrationEpisodeRow[]> {
    const limit = Math.min(Math.max(options.limit ?? 100, 1), 250);
    let query = supabase
      .from('calibration_episodes')
      .select('*')
      .eq('user_id', userId)
      .eq('profile_id', profileId)
      .order('updated_at', { ascending: false })
      .limit(limit);

    if (!options.includeArchived) {
      query = query.eq('is_archived', false);
    }

    const { data, error } = await query;
    if (error) {
      if (isMissingRelationError(error)) return [];
      throw new Error(`读取印证记录失败: ${error.message}`);
    }
    return (data ?? []).map(normalizeEpisodeRow);
  }

  async findEpisodesByHistoryIds(
    userId: string,
    historyRecordIds: string[],
  ): Promise<CalibrationEpisodeRow[]> {
    const validIds = [...new Set(historyRecordIds.filter(Boolean))];
    if (validIds.length === 0) return [];

    const { data, error } = await supabase
      .from('calibration_episodes')
      .select('*')
      .eq('user_id', userId)
      .in('history_record_id', validIds)
      .order('updated_at', { ascending: false });

    if (error) {
      if (isMissingRelationError(error)) return [];
      throw new Error(`按历史记录查询印证状态失败: ${error.message}`);
    }
    return (data ?? []).map(normalizeEpisodeRow);
  }

  async findIsomorphicEpisodes(
    userId: string,
    profileId: string,
    baziTags: string[],
    limit = 3,
  ): Promise<CalibrationEpisodeRow[]> {
    const cleanTags = [...new Set(baziTags.map((t) => t.trim()).filter(Boolean))];
    if (cleanTags.length === 0) return [];

    const { data, error } = await supabase
      .from('calibration_episodes')
      .select('*')
      .eq('user_id', userId)
      .eq('profile_id', profileId)
      .eq('is_archived', false)
      .overlaps('bazi_tags', cleanTags)
      .order('updated_at', { ascending: false })
      .limit(Math.min(Math.max(limit, 1), 10));

    if (error) {
      if (isMissingRelationError(error)) return [];
      throw new Error(`查询同构干支印证记忆失败: ${error.message}`);
    }
    return (data ?? []).map(normalizeEpisodeRow);
  }

  async findEpisodeBySource(
    userId: string,
    profileId: string,
    sourceKind: CalibrationSourceKind,
    sourceRefId: string,
  ): Promise<CalibrationEpisodeRow | null> {
    const cleanRef = sourceRefId.trim();
    if (!cleanRef) return null;
    try {
      const { data, error } = await supabase
        .from('calibration_episodes')
        .select('*')
        .eq('user_id', userId)
        .eq('profile_id', profileId)
        .eq('source_kind', sourceKind)
        .eq('source_ref_id', cleanRef)
        .maybeSingle();

      if (error) {
        if (isMissingRelationError(error)) return null;
        return null;
      }
      return data ? normalizeEpisodeRow(data) : null;
    } catch {
      return null;
    }
  }

  async upsertEpisode(input: UpsertCalibrationEpisodeRowInput): Promise<CalibrationEpisodeRow> {
    const cleanSourceRefId = input.sourceRefId.trim();
    // Only query existing row when quick-seal omits microTags or userNote
    const existing =
      input.microTags === undefined || input.userNote === undefined
        ? await this.findEpisodeBySource(
            input.userId,
            input.profileId,
            input.sourceKind,
            cleanSourceRefId,
          )
        : null;

    const cleanBaziTags = [...new Set(input.baziTags.map((t) => t.trim()).filter(Boolean))].slice(0, 24);
    const mergedBaziTags = cleanBaziTags.length > 0 ? cleanBaziTags : (existing?.bazi_tags ?? []);

    const mergedDimensionKeys = [...new Set([
      ...(existing?.dimension_keys ?? []),
      ...input.dimensionKeys,
    ])].slice(0, 4);

    const mergedMicroTags = input.microTags !== undefined
      ? [...new Set(input.microTags.map((t) => t.trim()).filter(Boolean))].slice(0, 8)
      : (existing?.micro_tags ?? []);

    const mergedUserNote = input.userNote !== undefined
      ? (input.userNote === null
          ? null
          : Array.from(input.userNote.trim()).slice(0, 120).join('') || null)
      : (existing?.user_note ?? null);

    const mergedExcerpt = input.originalClaimExcerpt?.trim()
      ? Array.from(input.originalClaimExcerpt.trim()).slice(0, 400).join('')
      : (existing?.original_claim_excerpt ?? null);

    const rowPayload = {
      user_id: input.userId,
      profile_id: input.profileId,
      source_kind: input.sourceKind,
      source_ref_id: cleanSourceRefId,
      history_record_id: input.historyRecordId ?? existing?.history_record_id ?? null,
      period_key: input.periodKey.trim(),
      period_label: input.periodLabel.trim(),
      bazi_tags: mergedBaziTags,
      dimension_keys: mergedDimensionKeys,
      palace_route: input.palaceRoute !== undefined ? input.palaceRoute : (existing?.palace_route ?? null),
      coping_route: input.copingRoute !== undefined ? input.copingRoute : (existing?.coping_route ?? null),
      wealth_route: input.wealthRoute !== undefined ? input.wealthRoute : (existing?.wealth_route ?? null),
      phase_signal_days:
        input.phaseSignalDays !== undefined ? input.phaseSignalDays : (existing?.phase_signal_days ?? null),
      outcome_state: input.outcomeState,
      micro_tags: mergedMicroTags,
      original_claim_excerpt: mergedExcerpt,
      user_note: mergedUserNote,
      life_context_snapshot: input.lifeContextSnapshot ?? existing?.life_context_snapshot ?? {},
      is_archived: input.isArchived ?? existing?.is_archived ?? false,
    };

    const { data, error } = await supabase
      .from('calibration_episodes')
      .upsert(rowPayload, {
        onConflict: 'user_id,profile_id,source_kind,source_ref_id',
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(`保存印证记录失败: ${error?.message || '未知数据库错误'}`);
    }
    return normalizeEpisodeRow(data);
  }

  async getAtlasSnapshot(
    userId: string,
    profileId: string,
  ): Promise<CalibrationAtlasSnapshotRow | null> {
    const { data, error } = await supabase
      .from('calibration_atlas_snapshots')
      .select('*')
      .eq('user_id', userId)
      .eq('profile_id', profileId)
      .maybeSingle();

    if (error) {
      if (isMissingRelationError(error)) return null;
      throw new Error(`读取命盘图谱快照失败: ${error.message}`);
    }
    return data ? normalizeAtlasSnapshotRow(data) : null;
  }

  async upsertAtlasSnapshot(
    input: UpsertCalibrationAtlasRowInput,
  ): Promise<CalibrationAtlasSnapshotRow> {
    const payload: Record<string, unknown> = {
      user_id: input.userId,
      profile_id: input.profileId,
      engine_version: CALIBRATION_ATLAS_ENGINE_VERSION,
      manual_overrides: input.manualOverrides ?? {},
      atlas_payload: input.atlasPayload,
      verified_count: Math.max(0, Math.floor(input.verifiedCount)),
    };
    if (input.retrodictionCompletedAt !== undefined) {
      payload.retrodiction_completed_at = input.retrodictionCompletedAt;
    }

    const { data, error } = await supabase
      .from('calibration_atlas_snapshots')
      .upsert(payload, { onConflict: 'user_id,profile_id' })
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(`保存命盘图谱快照失败: ${error?.message || '未知数据库错误'}`);
    }
    return normalizeAtlasSnapshotRow(data);
  }
}

export const calibrationRepository = new CalibrationRepository();

function isMissingRelationError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  const msg = (error.message || '').toLowerCase();
  return msg.includes('calibration_episodes') || msg.includes('calibration_atlas_snapshots');
}

function normalizeEpisodeRow(raw: any): CalibrationEpisodeRow {
  return {
    id: String(raw.id),
    user_id: String(raw.user_id),
    profile_id: String(raw.profile_id),
    source_kind: raw.source_kind,
    source_ref_id: String(raw.source_ref_id),
    history_record_id: raw.history_record_id ? String(raw.history_record_id) : null,
    period_key: String(raw.period_key),
    period_label: String(raw.period_label),
    bazi_tags: Array.isArray(raw.bazi_tags) ? raw.bazi_tags.map(String) : [],
    dimension_keys: Array.isArray(raw.dimension_keys) ? raw.dimension_keys : [],
    palace_route: raw.palace_route ?? null,
    coping_route: raw.coping_route ?? null,
    wealth_route: raw.wealth_route ?? null,
    phase_signal_days:
      raw.phase_signal_days === -3 || raw.phase_signal_days === 0 || raw.phase_signal_days === 3
        ? raw.phase_signal_days
        : null,
    outcome_state: raw.outcome_state,
    micro_tags: Array.isArray(raw.micro_tags) ? raw.micro_tags.map(String) : [],
    original_claim_excerpt: raw.original_claim_excerpt ? String(raw.original_claim_excerpt) : null,
    user_note: raw.user_note ? String(raw.user_note) : null,
    life_context_snapshot:
      raw.life_context_snapshot && typeof raw.life_context_snapshot === 'object'
        ? raw.life_context_snapshot
        : {},
    is_archived: Boolean(raw.is_archived),
    created_at: String(raw.created_at),
    updated_at: String(raw.updated_at),
  };
}

function normalizeAtlasSnapshotRow(raw: any): CalibrationAtlasSnapshotRow {
  return {
    id: String(raw.id),
    user_id: String(raw.user_id),
    profile_id: String(raw.profile_id),
    engine_version: String(raw.engine_version || CALIBRATION_ATLAS_ENGINE_VERSION),
    manual_overrides:
      raw.manual_overrides && typeof raw.manual_overrides === 'object'
        ? raw.manual_overrides
        : {},
    atlas_payload: raw.atlas_payload as CalibrationAtlasDTO,
    verified_count: Number(raw.verified_count || 0),
    retrodiction_completed_at: raw.retrodiction_completed_at
      ? String(raw.retrodiction_completed_at)
      : null,
    created_at: String(raw.created_at),
    updated_at: String(raw.updated_at),
  };
}
