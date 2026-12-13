import { getContentAccess, projectDailyFortuneHistory } from './contentAccessService';
import {
  CreateHistoryRecordInput,
  HistoryRecord,
  HistoryRecordListQuery,
  HistoryRecordListResponse,
  HistoryRecordType,
} from '../models/HistoryRecord';
import type { MonthlyFortuneReportContent } from '../models/MonthlyFortune';
import type { MonthlyFortuneArtifactRow } from '../repositories/monthlyFortuneRepository';
import { baziProfileRepository } from '../database/repositories/BaziProfileRepository';
import { historyRepository } from '../database/repositories/HistoryRepository';
import { insightCardContentRepository, InsightDetailRow } from '../database/repositories/InsightCardContentRepository';
import { DailyFortuneArtifactRow } from '../database/repositories/DailyFortuneArtifactRepository';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors';
import { normalizeStoredLocale } from '../utils/locale';

const HISTORY_TYPES: HistoryRecordType[] = [
  'daily_fortune',
  'insight',
  'analysis',
  'drilldown',
  'bazi_chart',
];

function normalizePositiveInt(value: unknown, fallback: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

function assertDate(value: string | undefined, field: string): void {
  if (value !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new ValidationError(`${field} 必须是 YYYY-MM-DD 格式`);
  }
}

function validateDateRange(dateFrom?: string, dateTo?: string): void {
  if (dateFrom && dateTo && dateFrom > dateTo) {
    throw new ValidationError('date_from 不能晚于 date_to');
  }
}

function validateType(type: unknown): HistoryRecordType {
  if (!HISTORY_TYPES.includes(type as HistoryRecordType)) {
    throw new ValidationError('历史类型不支持');
  }
  return type as HistoryRecordType;
}

function validateFavorited(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  throw new ValidationError('favorited 必须是 true 或 false');
}

function normalizePayload(payload: Record<string, any>): Record<string, any> {
  const version = Number(payload.schema_version);
  return {
    ...payload,
    schema_version: Number.isInteger(version) && version > 0 ? version : 1,
  };
}

function buildDetailPreview(payload: Record<string, any>, resolvedImageKey?: string): Record<string, any> {
  const preview: Record<string, any> = isRecord(payload.detail_preview) ? { ...payload.detail_preview } : {
    golden_sentence: payload.golden_sentence || payload.source_advice?.golden_sentence || null,
    detailed_content: payload.detailed_content || payload.answer || null,
  };
  delete preview.source_type;
  delete preview.image_rotation_key;
  const monthlyReport = readMonthlyFortuneReport(payload);
  if (monthlyReport) {
    preview.source_type = 'monthly_fortune_v1';
    preview.golden_sentence = monthlyReport.hero.headline;
    preview.detailed_content = monthlyReport.hero.summary_hook;
    preview.liuyue_key = monthlyReport.liuyue_key;
    preview.year_gan_zhi = monthlyReport.year_gan_zhi;
    preview.month_gan_zhi = monthlyReport.month_gan_zhi;
    preview.solar_range_label = formatMonthlyFortuneSolarRangeLabel(monthlyReport);
    preview.monthly_fortune_v1 = monthlyReport;
    return preview;
  }
  const sourceType = insightHistorySourceType(payload);
  if (sourceType) {
    preview.source_type = sourceType;
    const imageKey = resolvedImageKey || persistedInsightImageKey(payload);
    if (imageKey) preview.image_rotation_key = imageKey;
  }
  return preview;
}

function toListItem(record: HistoryRecord, imageRotationKey?: string) {
  const payload = record.payload || {};
  const monthlyReport = readMonthlyFortuneReport(payload);
  return {
    id: record.id,
    type: record.type,
    title: record.title,
    subtitle: record.subtitle,
    summary: record.summary,
    occurred_at: record.occurred_at,
    source_date: record.source_date,
    source_locale: normalizeStoredLocale(record.source_locale ?? payload.source_locale),
    category: record.category,
    is_favorited: record.is_favorited,
    thumbnail_key: record.thumbnail_key,
    detail_preview: buildDetailPreview(payload, imageRotationKey),
    ...(monthlyReport ? {
      source_type: 'monthly_fortune_v1' as const,
      monthly_fortune_v1: monthlyReport,
    } : {}),
  };
}

function insightHistorySourceType(payload: Record<string, any>): 'large' | 'medium' | undefined {
  const sourceType = payload.insight_detail?.source_type;
  return sourceType === 'large' || sourceType === 'medium' ? sourceType : undefined;
}

function insightImageRotationKey(effectiveDate: unknown, sourceItemId: unknown): string | undefined {
  if (typeof effectiveDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)
    || typeof sourceItemId !== 'string' || !sourceItemId.trim() || sourceItemId.length > 128) return undefined;
  const date = new Date(`${effectiveDate}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== effectiveDate) return undefined;
  return `${effectiveDate}|${sourceItemId}`;
}

function persistedInsightImageKey(payload: Record<string, any>): string | undefined {
  const key = payload.detail_preview?.image_rotation_key;
  if (typeof key !== 'string') return undefined;
  return key === insightImageRotationKey(key.slice(0, 10), payload.insight_detail?.source_item_id)
    ? key : undefined;
}

async function resolveHistoryImageKeys(userId: string, records: HistoryRecord[]): Promise<Map<string, string>> {
  const pending = records.filter(({ payload }) => {
    const detail = payload?.insight_detail;
    return payload?.source_type === 'insight_detail_v2'
      && insightHistorySourceType(payload) && !persistedInsightImageKey(payload)
      && typeof detail?.detail_id === 'string'
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(detail.detail_id)
      && typeof detail.source_batch_id === 'string' && detail.source_batch_id.length > 0
      && typeof detail.source_item_id === 'string' && detail.source_item_id.trim().length > 0;
  });
  const imageKeys = new Map<string, string>();
  if (pending.length === 0) return imageKeys;

  try {
    const rows = await insightCardContentRepository.findReadyHistorySources(
      userId, [...new Set(pending.map(record => record.payload.insight_detail.detail_id))],
    );
    const sources = new Map(rows.map(row => [row.id, row]));
    for (const record of pending) {
      const detail = record.payload.insight_detail;
      const source = sources.get(detail.detail_id);
      if (!source || source.source_type !== detail.source_type
        || source.source_batch_id !== detail.source_batch_id || source.source_item_id !== detail.source_item_id) continue;
      const key = insightImageRotationKey(source.effective_date, source.source_item_id);
      if (key) imageKeys.set(record.id, key);
    }
  } catch (error) {
    console.error('[History] 原卡图片身份读取失败，继续返回已保存历史:', error);
  }
  return imageKeys;
}

async function assertBaziOwnership(userId: string, baziProfileId?: string | null): Promise<void> {
  if (!baziProfileId) return;

  const profile = await baziProfileRepository.findById(baziProfileId);
  if (!profile) {
    throw new NotFoundError('八字档案不存在');
  }
  if (profile.owner_user_id !== userId) {
    throw new ForbiddenError('无权使用此八字档案');
  }
}

async function getOwnedRecord(userId: string, id: string): Promise<HistoryRecord> {
  const record = await historyRepository.findById(userId, id);
  if (!record) {
    throw new NotFoundError('历史记录不存在');
  }
  return record;
}

async function createHistoryRecordFull(
  userId: string,
  input: CreateHistoryRecordInput,
): Promise<HistoryRecord> {
  validateType(input.type);
  assertDate(input.source_date || undefined, 'source_date');

  if (!input.title || input.title.trim().length === 0) {
    throw new ValidationError('历史标题不能为空');
  }
  if (Array.from(input.title).length > 200) {
    throw new ValidationError('历史标题不能超过200个字符');
  }
  if (!input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload)) {
    throw new ValidationError('payload 必须是对象');
  }

  await assertBaziOwnership(userId, input.bazi_profile_id);

  return historyRepository.create(userId, {
    ...input,
    title: input.title.trim(),
    payload: normalizePayload(input.payload),
  });
}

export async function listHistoryRecords(
  userId: string,
  rawQuery: Record<string, any>,
): Promise<HistoryRecordListResponse> {
  const page = normalizePositiveInt(rawQuery.page, 1, 100000);
  const pageSize = normalizePositiveInt(rawQuery.page_size, 20, 100);
  const type = rawQuery.type ? validateType(rawQuery.type) : undefined;
  const favorited = validateFavorited(rawQuery.favorited);
  const dateFrom = rawQuery.date_from as string | undefined;
  const dateTo = rawQuery.date_to as string | undefined;

  assertDate(dateFrom, 'date_from');
  assertDate(dateTo, 'date_to');
  validateDateRange(dateFrom, dateTo);

  const query: HistoryRecordListQuery = {
    page,
    page_size: pageSize,
    type,
    favorited,
    date_from: dateFrom,
    date_to: dateTo,
  };

  const { items, total } = await historyRepository.listByUser(userId, query);
  const imageKeys = await resolveHistoryImageKeys(userId, items);
  const access = items.some(item => item.payload?.source_type === 'daily_fortune_v2')
    ? await getContentAccess(userId) : null;
  return {
    items: items.map(item => toListItem(
      access ? { ...item, payload: projectDailyFortuneHistory(item.payload || {}, access) } : item,
      imageKeys.get(item.id),
    )),
    total,
    page,
    page_size: pageSize,
    total_pages: Math.ceil(total / pageSize),
  };
}

export async function getHistoryRecord(userId: string, id: string) {
  const record = await getOwnedRecord(userId, id);
  let payload = await hydrateInsightHistoryPayload(
    userId,
    hydrateMonthlyFortuneHistoryPayload(
      hydrateDailyFortuneHistoryPayload(record.payload),
    ),
  );
  if (payload.source_type === 'daily_fortune_v2') {
    payload = projectDailyFortuneHistory(payload, await getContentAccess(userId));
  }
  const monthlyReport = readMonthlyFortuneReport(payload);
  const resolvedSourceLocale = normalizeStoredLocale(record.source_locale ?? record.payload?.source_locale);
  return {
    id: record.id,
    type: record.type,
    title: record.title,
    subtitle: record.subtitle,
    summary: record.summary,
    source_date: record.source_date,
    source_locale: resolvedSourceLocale,
    bazi_profile_id: record.bazi_profile_id,
    category: record.category,
    is_favorited: record.is_favorited,
    payload,
    ...(monthlyReport ? {
      source_type: 'monthly_fortune_v1' as const,
      monthly_fortune_v1: monthlyReport,
    } : {}),
    occurred_at: record.occurred_at,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

export async function persistReadyDailyFortuneHistory(
  row: DailyFortuneArtifactRow,
): Promise<void> {
  if (row.status !== 'ready' || !row.content_json) return;
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  const archiveBody = dailyFortuneArchiveBody(row.content_json);
  await createOrGetSystemHistoryRecord(row.user_id, {
    type: 'daily_fortune',
    title: historyTitle(row.content_json.overall.headline),
    summary: row.content_json.overall.body,
    source_date: row.effective_date,
    source_locale: sourceLocale,
    bazi_profile_id: row.profile_id,
    category: 'overall',
    occurred_at: row.ready_at || row.created_at,
    dedupe_key: `daily-fortune-v2:${row.id}`,
    payload: {
      schema_version: 2,
      source_type: 'daily_fortune_v2',
      source_locale: sourceLocale,
      artifact_id: row.id,
      fortune_data: {
        date: row.effective_date,
        day_master_card: {
          title: row.content_json.overall.headline,
          tip: archiveBody,
        },
        daily_fortune_v2: row.content_json,
      },
      daily_fortune_v2: row.content_json,
      detail_preview: {
        golden_sentence: row.content_json.overall.headline,
        detailed_content: row.content_json.overall.body,
      },
      archive_content: {
        kind: 'daily_fortune_v2',
        title: row.content_json.overall.headline,
        preview: row.content_json.overall.body,
        body: archiveBody,
        follow_ups: [],
      },
    },
  });
}

export async function persistReadyMonthlyFortuneHistory(
  row: MonthlyFortuneArtifactRow,
): Promise<HistoryRecord | null> {
  if (row.status !== 'ready' || !row.report_content) return null;
  const report = row.report_content;
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  const archiveBody = monthlyFortuneArchiveBody(report);
  const solarRangeLabel = formatMonthlyFortuneSolarRangeLabel(report);
  return createOrGetSystemHistoryRecord(row.user_id, {
    type: 'analysis',
    category: '流月运书',
    title: historyTitle(report.hero.headline),
    subtitle: `${report.year_gan_zhi}年${report.month_gan_zhi}月 · ${solarRangeLabel}`,
    summary: report.hero.summary_hook,
    source_date: report.solar_term_start.date,
    source_locale: sourceLocale,
    bazi_profile_id: row.profile_id,
    occurred_at: row.ready_at || row.created_at,
    dedupe_key: `monthly-fortune-v1:${row.id}`,
    payload: {
      schema_version: 2,
      source_type: 'monthly_fortune_v1',
      source_locale: sourceLocale,
      artifact_id: row.id,
      liuyue_key: report.liuyue_key,
      monthly_fortune_v1: report,
      detail_preview: {
        source_type: 'monthly_fortune_v1',
        golden_sentence: report.hero.headline,
        detailed_content: report.hero.summary_hook,
        liuyue_key: report.liuyue_key,
        year_gan_zhi: report.year_gan_zhi,
        month_gan_zhi: report.month_gan_zhi,
        solar_range_label: solarRangeLabel,
        monthly_fortune_v1: report,
      },
      archive_content: {
        kind: 'monthly_fortune_v1',
        title: report.hero.headline,
        preview: report.hero.summary_hook,
        body: archiveBody,
        follow_ups: [],
      },
    },
  });
}

export async function persistReadyInsightDetailHistory(row: InsightDetailRow): Promise<void> {
  if (row.status !== 'ready' || !row.detail_json) return;
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  const category = insightSourceCategory(row.source_item_snapshot_json, row.source_type);
  const imageRotationKey = insightImageRotationKey(
    isRecord(row.selected_fact_snapshot_json) ? row.selected_fact_snapshot_json.effective_date : undefined,
    row.source_item_id,
  );
  const detail = {
    ...row.detail_json,
    detail_id: row.id,
    source_type: row.source_type,
    source_batch_id: row.source_batch_id,
    source_item_id: row.source_item_id,
    source_locale: sourceLocale,
    follow_ups: [],
  };
  await createOrGetSystemHistoryRecord(row.user_id, {
    type: 'analysis',
    title: historyTitle(detail.title),
    subtitle: detail.preview,
    summary: detail.preview,
    source_date: row.quota_day,
    source_locale: sourceLocale,
    bazi_profile_id: row.profile_id,
    category,
    occurred_at: row.ready_at || row.updated_at || row.created_at,
    dedupe_key: `insight-detail:${row.id}`,
    payload: {
      schema_version: 2,
      source_type: 'insight_detail_v2',
      source_locale: sourceLocale,
      detail_id: row.id,
      question: { text: detail.title },
      answer: detail.body,
      detail_preview: {
        golden_sentence: detail.preview,
        detailed_content: detail.body,
        source_type: row.source_type,
        ...(imageRotationKey ? { image_rotation_key: imageRotationKey } : {}),
      },
      follow_up_questions: detail.suggested_follow_ups,
      insight_detail: detail,
      archive_content: {
        kind: 'insight_detail_v2',
        title: detail.title,
        preview: detail.preview,
        body: detail.body,
        follow_ups: [],
      },
    },
  });
}

export async function createHistoryRecord(
  userId: string,
  input: CreateHistoryRecordInput,
): Promise<{ id: string; created_at: string }> {
  const record = await createHistoryRecordFull(userId, input);

  return {
    id: record.id,
    created_at: record.created_at,
  };
}

export async function createOrGetHistoryRecord(
  userId: string,
  input: CreateHistoryRecordInput,
): Promise<HistoryRecord> {
  if (input.dedupe_key) {
    const existing = await historyRepository.findByDedupeKey(userId, input.dedupe_key);
    if (existing) return existing;
  }

  return createHistoryRecordFull(userId, input);
}

async function createOrGetSystemHistoryRecord(
  userId: string,
  input: CreateHistoryRecordInput,
): Promise<HistoryRecord> {
  if (input.dedupe_key) {
    const existing = await historyRepository.findAnyByDedupeKey(userId, input.dedupe_key);
    if (existing) return existing;
  }
  return createHistoryRecordFull(userId, input);
}

export async function setHistoryFavorite(userId: string, id: string, isFavorited: boolean) {
  await getOwnedRecord(userId, id);
  const updated = await historyRepository.setFavorite(userId, id, isFavorited);
  return {
    id: updated.id,
    is_favorited: updated.is_favorited,
    updated_at: updated.updated_at,
  };
}

export async function deleteHistoryRecord(userId: string, id: string) {
  await getOwnedRecord(userId, id);
  await historyRepository.softDelete(userId, id);
  return {
    id,
    deleted: true,
  };
}

function dailyFortuneArchiveBody(content: DailyFortuneArtifactRow['content_json']): string {
  if (!content) return '';
  return [
    content.overall.body,
    ...content.selected_scenes.flatMap((scene) => [
      scene.headline,
      ...scene.items.map((item) => `${item.title}：${item.body}`),
    ]),
  ].join('\n\n');
}

async function hydrateInsightHistoryPayload(
  userId: string,
  payload: Record<string, any>,
): Promise<Record<string, any>> {
  const detailId = typeof payload.detail_id === 'string'
    ? payload.detail_id
    : typeof payload.insight_detail?.detail_id === 'string'
      ? payload.insight_detail.detail_id
      : null;
  if (!detailId) return payload;

  try {
    const turns = (await insightCardContentRepository.findReadyConversation(userId, detailId))
      .sort((left, right) => Date.parse(left.created_at) - Date.parse(right.created_at));
    return {
      ...payload,
      insight_detail: {
        ...(isRecord(payload.insight_detail) ? payload.insight_detail : {}),
        follow_ups: turns,
      },
      archive_content: {
        ...(isRecord(payload.archive_content) ? payload.archive_content : {}),
        follow_ups: turns,
      },
    };
  } catch (error) {
    console.error('[History] V2 追问读取失败，继续返回已保存详情:', error);
    return payload;
  }
}

function hydrateMonthlyFortuneHistoryPayload(payload: Record<string, any>): Record<string, any> {
  const report = readMonthlyFortuneReport(payload);
  if (!report) return payload;
  const body = monthlyFortuneArchiveBody(report);
  const solarRangeLabel = formatMonthlyFortuneSolarRangeLabel(report);
  return {
    ...payload,
    source_type: 'monthly_fortune_v1',
    monthly_fortune_v1: report,
    detail_preview: {
      ...(isRecord(payload.detail_preview) ? payload.detail_preview : {}),
      source_type: 'monthly_fortune_v1',
      golden_sentence: report.hero.headline,
      detailed_content: report.hero.summary_hook,
      liuyue_key: report.liuyue_key,
      year_gan_zhi: report.year_gan_zhi,
      month_gan_zhi: report.month_gan_zhi,
      solar_range_label: solarRangeLabel,
      monthly_fortune_v1: report,
    },
    archive_content: {
      ...(isRecord(payload.archive_content) ? payload.archive_content : {}),
      kind: 'monthly_fortune_v1',
      title: report.hero.headline,
      preview: report.hero.summary_hook,
      body,
      follow_ups: [],
    },
  };
}

function readMonthlyFortuneReport(payload: Record<string, any>): MonthlyFortuneReportContent | null {
  if (!isRecord(payload) || payload.source_type !== 'monthly_fortune_v1') return null;
  const candidate = payload.monthly_fortune_v1;
  if (!isRecord(candidate) || !isRecord(candidate.hero) || typeof candidate.hero.headline !== 'string') {
    return null;
  }
  return candidate as MonthlyFortuneReportContent;
}

export function formatMonthlyFortuneSolarRangeLabel(report: MonthlyFortuneReportContent): string {
  const startMmDd = shortMonthDay(report.solar_term_start?.date);
  const endMmDd = shortMonthDay(report.solar_term_end?.inclusive_end_date || report.solar_term_end?.date);
  const startName = report.solar_term_start?.name?.trim() || '';
  if (startName && startMmDd && endMmDd) {
    return `${startName} ${startMmDd} — ${endMmDd}`;
  }
  return [startMmDd, endMmDd].filter(Boolean).join(' — ');
}

function shortMonthDay(isoDate: string | undefined): string {
  if (typeof isoDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return '';
  return `${isoDate.slice(5, 7)}.${isoDate.slice(8, 10)}`;
}

export function monthlyFortuneArchiveBody(report: MonthlyFortuneReportContent): string {
  const blocks: string[] = [];
  if (report.hero.dateline) {
    blocks.push(report.hero.dateline);
  }
  if (report.hero.core_mantra) {
    blocks.push(report.hero.core_mantra);
  }
  blocks.push([
    `${report.vol_1_overall.volume_label} · ${report.vol_1_overall.title}`,
    ...(report.vol_1_overall.opening_paragraphs || []),
    ...(report.vol_1_overall.phases || []).map(
      (phase) => `${phase.label} · ${phase.sub_note}（${phase.date_range}）\n${phase.body}`,
    ),
  ].join('\n\n'));
  for (const volume of [report.vol_2_career, report.vol_3_wealth, report.vol_4_relationship]) {
    blocks.push([
      `${volume.volume_label} · ${volume.title}`,
      ...(volume.sections || []).map(
        (sec) => `${sec.main_title} · ${sec.sub_note}\n${(sec.paragraphs || []).join('\n\n')}`,
      ),
    ].join('\n\n'));
  }
  if (report.wellness_note?.body) {
    blocks.push(`${report.wellness_note.label} · ${report.wellness_note.tag}\n${report.wellness_note.body}`);
  }
  blocks.push([
    `${report.vol_5_key_dates.volume_label} · ${report.vol_5_key_dates.title}`,
    ...(report.vol_5_key_dates.items || []).map(
      (item) => `${item.display_date}（${item.day_gan_zhi}日）· ${item.tag}\n${item.body}`,
    ),
    ...(report.vol_5_key_dates.colophon ? [report.vol_5_key_dates.colophon] : []),
  ].join('\n\n'));
  return blocks.filter(Boolean).join('\n\n');
}

function hydrateDailyFortuneHistoryPayload(payload: Record<string, any>): Record<string, any> {
  const content = isRecord(payload.daily_fortune_v2) ? payload.daily_fortune_v2 : null;
  if (!content || !isRecord(content.overall) || !Array.isArray(content.selected_scenes)) {
    return payload;
  }
  const body = dailyFortuneArchiveBody(content as DailyFortuneArtifactRow['content_json']);
  return {
    ...payload,
    fortune_data: {
      ...(isRecord(payload.fortune_data) ? payload.fortune_data : {}),
      day_master_card: {
        title: content.overall.headline,
        tip: body,
      },
    },
    archive_content: {
      ...(isRecord(payload.archive_content) ? payload.archive_content : {}),
      kind: 'daily_fortune_v2',
      title: content.overall.headline,
      preview: content.overall.body,
      body,
      follow_ups: [],
    },
  };
}

function insightSourceCategory(snapshot: Record<string, unknown>, fallback: string): string {
  const contentProfile = isRecord(snapshot.content_profile) ? snapshot.content_profile : null;
  for (const value of [snapshot.domain, snapshot.category, contentProfile?.domain]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return fallback;
}

function historyTitle(value: string): string {
  return Array.from(value).slice(0, 200).join('');
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
