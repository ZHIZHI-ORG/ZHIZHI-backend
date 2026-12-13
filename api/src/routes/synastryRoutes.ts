/**
 * 合盘 V1 REST Handlers (`/api/v2/synastry/*`)
 *
 * POST /api/v2/synastry/chart
 *   Sync (<150ms), 0-AI-token deterministic dual-chart engine (scores, perspectives,
 *   visual_links, five_elements, precision_disclosure, active_month_preview, quota, access).
 *
 * POST /api/v2/synastry/report/resolve
 *   Single-flight lease claim & generation for the 5-section Synastry Deep Report.
 *   Server-side strips blocks & sets is_locked: true on sections 4–5 for free 1st-partner users.
 *
 * GET  /api/v2/synastry/report
 *   Strictly read-only poll (?generation_id=) or pair+context lookup. Never triggers AI.
 *
 * POST /api/v2/synastry/monthly/resolve
 *   Single-flight lease claim & generation for the Active Monthly Timing card.
 *
 * GET  /api/v2/synastry/monthly
 *   Strictly read-only poll (?generation_id=) or pair+context+liuyue_key lookup.
 *
 * POST /api/v2/synastry/follow-ups
 *   Idempotent (client_request_id UUID) relational Q&A with 1 lifetime free trial / unlimited member.
 *
 * GET  /api/v2/synastry/follow-ups
 *   Dual mode: ?generation_id= polls a single follow-up; ?partner_profile_id= lists ready thread.
 */
import { randomUUID } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  isSynastryContext,
  type SynastryChartRequestDTO,
  type SynastryChartResponseDTO,
  type SynastryContext,
  type SynastryFollowUpCreateRequestDTO,
  type SynastryFollowUpListResponseDTO,
  type SynastryFollowUpResolveResponseDTO,
  type SynastryMonthlyResolveRequestDTO,
  type SynastryMonthlyResponseDTO,
  type SynastryReportResolveRequestDTO,
  type SynastryReportResponseDTO,
} from '../models/Synastry';
import {
  computeSynastryChart,
  createSynastryFollowUp,
  getSynastryMonthly,
  getSynastryReport,
  type GetSynastryMonthlyInput,
  type GetSynastryReportInput,
  listSynastryFollowUps,
  type ListSynastryFollowUpsInput,
  pollSynastryFollowUp,
  type PollSynastryFollowUpInput,
  resolveSynastryMonthly,
  resolveSynastryReport,
  SynastryIdempotencyConflictError,
  SynastryMembershipRequiredError,
  SynastryProfileNotFoundError,
  SynastryRateLimitError,
  SynastryUnavailableError,
} from '../services/synastryService';
import { getCurrentUser } from '../utils/auth';
import { AppError, ErrorCode, formatError } from '../utils/errors';
import { DEFAULT_LOCALE, parseOptionalLocale, type SupportedLocale } from '../utils/locale';
import { successResponse } from '../utils/response';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LIUYUE_KEY_REGEX = /^\d{4}-[甲乙丙丁戊己庚辛壬癸][子丑寅卯辰巳午未申酉戌亥]$/;

const ALLOWED_CHART_BODY_FIELDS = new Set([
  'self_profile_id',
  'partner_profile_id',
  'context',
  'locale',
]);

const ALLOWED_REPORT_RESOLVE_BODY_FIELDS = new Set([
  'self_profile_id',
  'partner_profile_id',
  'context',
  'locale',
  'action',
  'payment_mode',
  'idempotency_key',
]);

const ALLOWED_REPORT_GET_QUERY_FIELDS = new Set([
  'generation_id',
  'self_profile_id',
  'partner_profile_id',
  'context',
  'locale',
]);

const ALLOWED_MONTHLY_RESOLVE_BODY_FIELDS = new Set([
  'self_profile_id',
  'partner_profile_id',
  'context',
  'liuyue_key',
  'locale',
]);

const ALLOWED_MONTHLY_GET_QUERY_FIELDS = new Set([
  'generation_id',
  'self_profile_id',
  'partner_profile_id',
  'context',
  'liuyue_key',
  'locale',
]);

const ALLOWED_FOLLOWUP_POST_BODY_FIELDS = new Set([
  'report_id',
  'self_profile_id',
  'partner_profile_id',
  'context',
  'client_request_id',
  'question',
  'parent_follow_up_id',
  'suggested_index',
  'locale',
  'payment_mode',
  'idempotency_key',
]);

const ALLOWED_FOLLOWUP_GET_QUERY_FIELDS = new Set([
  'generation_id',
  'self_profile_id',
  'partner_profile_id',
  'context',
  'locale',
  'limit',
]);

export interface SynastryRouteUser {
  id: string;
}

export interface SynastryRouteDependencies {
  getCurrentUser: (req: VercelRequest) => Promise<SynastryRouteUser>;
  computeSynastryChart: (
    userId: string,
    input: SynastryChartRequestDTO,
  ) => Promise<SynastryChartResponseDTO>;
  resolveSynastryReport: (
    userId: string,
    input: SynastryReportResolveRequestDTO,
  ) => Promise<SynastryReportResponseDTO>;
  getSynastryReport: (
    userId: string,
    input: GetSynastryReportInput,
  ) => Promise<SynastryReportResponseDTO>;
  resolveSynastryMonthly: (
    userId: string,
    input: SynastryMonthlyResolveRequestDTO,
  ) => Promise<SynastryMonthlyResponseDTO>;
  getSynastryMonthly: (
    userId: string,
    input: GetSynastryMonthlyInput,
  ) => Promise<SynastryMonthlyResponseDTO>;
  createSynastryFollowUp: (
    userId: string,
    input: SynastryFollowUpCreateRequestDTO,
  ) => Promise<SynastryFollowUpResolveResponseDTO>;
  pollSynastryFollowUp: (
    userId: string,
    input: PollSynastryFollowUpInput,
  ) => Promise<SynastryFollowUpResolveResponseDTO>;
  listSynastryFollowUps: (
    userId: string,
    input: ListSynastryFollowUpsInput,
  ) => Promise<SynastryFollowUpListResponseDTO>;
  createRequestId: () => string;
}

const defaultDependencies: SynastryRouteDependencies = {
  getCurrentUser,
  computeSynastryChart,
  resolveSynastryReport,
  getSynastryReport,
  resolveSynastryMonthly,
  getSynastryMonthly,
  createSynastryFollowUp,
  pollSynastryFollowUp,
  listSynastryFollowUps,
  createRequestId: randomUUID,
};

// ============================================================
// Shared Request/Response Helpers
// ============================================================

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

function readQuerySingle(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

function readOptionalTrimmedString(value: unknown): { ok: true; value?: string } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: undefined };
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  return { ok: true, value: trimmed.length > 0 ? trimmed : undefined };
}

function resolveLocaleWithAcceptLanguage(
  rawLocale: unknown,
  headers?: VercelRequest['headers'],
): SupportedLocale {
  if (rawLocale !== undefined) {
    return parseOptionalLocale(rawLocale);
  }
  const rawHeader = headers?.['accept-language'] ?? headers?.['Accept-Language'];
  const headerText = typeof rawHeader === 'string'
    ? rawHeader
    : Array.isArray(rawHeader) && typeof rawHeader[0] === 'string'
      ? rawHeader[0]
      : '';
  if (!headerText) return DEFAULT_LOCALE;

  const candidates = headerText
    .split(',')
    .map((entry) => {
      const [tagPart, ...params] = entry.trim().split(';');
      let q = 1;
      for (const param of params) {
        const match = param.trim().match(/^q=([0-9.]+)$/i);
        if (match) {
          const parsed = Number(match[1]);
          if (Number.isFinite(parsed)) q = parsed;
        }
      }
      return { tag: (tagPart || '').trim().toLowerCase(), q };
    })
    .filter((item) => item.tag.length > 0 && item.q > 0)
    .sort((a, b) => b.q - a.q);

  for (const item of candidates) {
    if (item.tag === 'en' || item.tag.startsWith('en-') || item.tag.startsWith('en_')) {
      return 'en';
    }
    if (item.tag === 'zh' || item.tag.startsWith('zh-') || item.tag.startsWith('zh_')) {
      return 'zh-Hans';
    }
  }

  return DEFAULT_LOCALE;
}

function parseOptionalContextField(
  raw: unknown,
): { ok: true; value?: SynastryContext } | { ok: false } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: undefined };
  if (isSynastryContext(raw)) return { ok: true, value: raw };
  return { ok: false };
}

function setStandardHeaders(
  res: VercelResponse,
  requestId: string,
  allowedMethods: string,
): void {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Request-ID', requestId);
  res.setHeader('Allow', allowedMethods);
}

function sendMethodNotAllowed(
  res: VercelResponse,
  requestId: string,
  message: string,
) {
  return res.status(405).json({
    success: false,
    error: {
      code: 'METHOD_NOT_ALLOWED',
      message,
      retryable: false,
    },
    request_id: requestId,
  });
}

function sendValidationError(
  res: VercelResponse,
  requestId: string,
  message: string,
  cause: string,
  code = 'VALIDATION_ERROR',
) {
  return res.status(400).json({
    success: false,
    error: {
      code,
      message,
      retryable: false,
      details: {
        cause,
        request_id: requestId,
        retryable: false,
      },
    },
    request_id: requestId,
  });
}

function sendAsyncStatusResult<T extends { status: string }>(
  res: VercelResponse,
  payload: T,
) {
  const statusCode =
    payload.status === 'generating' || payload.status === 'retry_wait' ? 202 : 200;
  return res.status(statusCode).json(successResponse(payload));
}

function sendCaughtSynastryError(
  res: VercelResponse,
  requestId: string,
  error: unknown,
) {
  if (error instanceof SynastryMembershipRequiredError) {
    return res.status(403).json({
      success: false,
      error: {
        code: 'MEMBERSHIP_REQUIRED',
        message: error.message,
        retryable: false,
        access: error.access,
        ...(error.creditOffer ? { credit_offer: error.creditOffer } : {}),
        details: {
          cause: 'MEMBERSHIP_REQUIRED',
          gate_reason: error.gateReason,
          next_action: error.creditOffer ? 'UPGRADE_OR_USE_CREDITS' : 'UPGRADE_MEMBERSHIP',
          retryable: false,
          request_id: requestId,
          access: error.access,
          ...(error.creditOffer ? { credit_offer: error.creditOffer } : {}),
        },
      },
      request_id: requestId,
    });
  }

  if (error instanceof SynastryProfileNotFoundError) {
    return res.status(404).json({
      success: false,
      error: {
        code: 'PROFILE_NOT_FOUND',
        message: error.message,
        retryable: false,
        details: {
          cause: error.causeCode,
          retryable: false,
          request_id: requestId,
        },
      },
      request_id: requestId,
    });
  }

  if (error instanceof SynastryIdempotencyConflictError) {
    return res.status(409).json({
      success: false,
      error: {
        code: 'IDEMPOTENCY_CONFLICT',
        message: error.message,
        retryable: false,
        details: {
          cause: 'CLIENT_REQUEST_ID_CONFLICT',
          retryable: false,
          request_id: requestId,
        },
      },
      request_id: requestId,
    });
  }

  if (error instanceof SynastryRateLimitError) {
    return res.status(429).json({
      success: false,
      error: {
        code: 'RATE_LIMITED',
        message: error.message,
        retryable: !error.creditOffer,
        ...(error.access ? { access: error.access } : {}),
        ...(error.creditOffer ? { credit_offer: error.creditOffer } : {}),
        details: {
          cause: error.causeCode,
          retryable: !error.creditOffer,
          request_id: requestId,
          ...(error.retryAfterMs !== undefined ? { retry_after_ms: error.retryAfterMs } : {}),
          ...(error.creditOffer ? { credit_offer: error.creditOffer } : {}),
        },
      },
      request_id: requestId,
    });
  }

  if (error instanceof SynastryUnavailableError) {
    return res.status(503).json({
      success: false,
      error: {
        code: 'SYNASTRY_UNAVAILABLE',
        message: error.message,
        retryable: error.retryable,
        details: {
          cause: error.causeCode,
          next_action: 'RETRY_POST_LATER',
          retryable: error.retryable,
          request_id: requestId,
          ...(error.retryAfterMs !== undefined ? { retry_after_ms: error.retryAfterMs } : {}),
          ...(error.generationId ? { generation_id: error.generationId } : {}),
          ...(error.artifactId ? { artifact_id: error.artifactId } : {}),
        },
      },
      request_id: requestId,
    });
  }

  const formatted = formatError(error);
  const isKnown = error instanceof AppError;
  const details = isKnown && isPlainObject(error.details) ? error.details : {};
  const explicitCode = typeof details.code === 'string'
    ? details.code
    : formatted.body.error.code || ErrorCode.INTERNAL_SERVER_ERROR;

  return res.status(formatted.statusCode).json({
    success: false,
    error: {
      code: explicitCode,
      message: isKnown ? formatted.body.error.message : '服务器暂时无法处理合盘请求',
      retryable: typeof details.retryable === 'boolean'
        ? details.retryable
        : formatted.statusCode >= 500,
      ...(details.access ? { access: details.access } : {}),
      details: {
        ...details,
        request_id: requestId,
      },
    },
    request_id: requestId,
  });
}

// ============================================================
// 1. POST /api/v2/synastry/chart
// ============================================================

export function createSynastryChartHandler(
  overrides: Partial<SynastryRouteDependencies> = {},
) {
  const dependencies: SynastryRouteDependencies = {
    ...defaultDependencies,
    ...overrides,
  };

  return async function chartHandler(req: VercelRequest, res: VercelResponse) {
    const requestId = dependencies.createRequestId();
    setStandardHeaders(res, requestId, 'POST, OPTIONS');

    if (req.method === 'OPTIONS') {
      return res.status(204).send('');
    }
    if (req.method !== 'POST') {
      return sendMethodNotAllowed(res, requestId, '合盘排盘接口仅支持 POST 和 OPTIONS');
    }

    try {
      const user = await dependencies.getCurrentUser(req);
      const body = req.body;
      if (!isPlainObject(body)) {
        return sendValidationError(res, requestId, '请求体必须是 JSON 对象', 'INVALID_JSON_BODY');
      }

      const unsupported = Object.keys(body).filter((key) => !ALLOWED_CHART_BODY_FIELDS.has(key));
      if (unsupported.length > 0) {
        return sendValidationError(
          res,
          requestId,
          `POST 不支持字段：${unsupported.join(', ')}`,
          'UNSUPPORTED_BODY_FIELD',
        );
      }

      const selfParsed = readOptionalTrimmedString(body.self_profile_id);
      if (!selfParsed.ok || (selfParsed.value && !isUuid(selfParsed.value))) {
        return sendValidationError(
          res,
          requestId,
          'self_profile_id 必须是合法 UUID',
          'INVALID_SELF_PROFILE_ID',
        );
      }

      const partnerParsed = readOptionalTrimmedString(body.partner_profile_id);
      if (!partnerParsed.ok || !partnerParsed.value || !isUuid(partnerParsed.value)) {
        return sendValidationError(
          res,
          requestId,
          'partner_profile_id 必填且必须是合法 UUID',
          'INVALID_PARTNER_PROFILE_ID',
        );
      }

      if (selfParsed.value && selfParsed.value === partnerParsed.value) {
        return sendValidationError(
          res,
          requestId,
          '本人档案与关系人档案不能是同一份八字档案',
          'SELF_PARTNER_SAME_PROFILE',
        );
      }

      const contextParsed = parseOptionalContextField(body.context);
      if (!contextParsed.ok) {
        return sendValidationError(
          res,
          requestId,
          'context 须为 crush | dating | marriage | business | close_friend',
          'INVALID_CONTEXT',
        );
      }

      const locale = resolveLocaleWithAcceptLanguage(body.locale, req.headers);
      const chart = await dependencies.computeSynastryChart(user.id, {
        ...(selfParsed.value ? { self_profile_id: selfParsed.value } : {}),
        partner_profile_id: partnerParsed.value,
        ...(contextParsed.value ? { context: contextParsed.value } : {}),
        locale,
      });

      return res.status(200).json(successResponse(chart));
    } catch (error) {
      return sendCaughtSynastryError(res, requestId, error);
    }
  };
}

// ============================================================
// 2. POST /api/v2/synastry/report/resolve
// ============================================================

export function createSynastryReportResolveHandler(
  overrides: Partial<SynastryRouteDependencies> = {},
) {
  const dependencies: SynastryRouteDependencies = {
    ...defaultDependencies,
    ...overrides,
  };

  return async function reportResolveHandler(req: VercelRequest, res: VercelResponse) {
    const requestId = dependencies.createRequestId();
    setStandardHeaders(res, requestId, 'POST, OPTIONS');

    if (req.method === 'OPTIONS') {
      return res.status(204).send('');
    }
    if (req.method !== 'POST') {
      return sendMethodNotAllowed(res, requestId, '合盘深度报告生成接口仅支持 POST 和 OPTIONS');
    }

    try {
      const user = await dependencies.getCurrentUser(req);
      const body = req.body;
      if (!isPlainObject(body)) {
        return sendValidationError(res, requestId, '请求体必须是 JSON 对象', 'INVALID_JSON_BODY');
      }

      const unsupported = Object.keys(body).filter(
        (key) => !ALLOWED_REPORT_RESOLVE_BODY_FIELDS.has(key),
      );
      if (unsupported.length > 0) {
        return sendValidationError(
          res,
          requestId,
          `POST 不支持字段：${unsupported.join(', ')}`,
          'UNSUPPORTED_BODY_FIELD',
        );
      }

      const selfParsed = readOptionalTrimmedString(body.self_profile_id);
      if (!selfParsed.ok || (selfParsed.value && !isUuid(selfParsed.value))) {
        return sendValidationError(
          res,
          requestId,
          'self_profile_id 必须是合法 UUID',
          'INVALID_SELF_PROFILE_ID',
        );
      }

      const partnerParsed = readOptionalTrimmedString(body.partner_profile_id);
      if (!partnerParsed.ok || !partnerParsed.value || !isUuid(partnerParsed.value)) {
        return sendValidationError(
          res,
          requestId,
          'partner_profile_id 必填且必须是合法 UUID',
          'INVALID_PARTNER_PROFILE_ID',
        );
      }

      if (selfParsed.value && selfParsed.value === partnerParsed.value) {
        return sendValidationError(
          res,
          requestId,
          '本人档案与关系人档案不能是同一份八字档案',
          'SELF_PARTNER_SAME_PROFILE',
        );
      }

      const contextParsed = parseOptionalContextField(body.context);
      if (!contextParsed.ok) {
        return sendValidationError(
          res,
          requestId,
          'context 须为 crush | dating | marriage | business | close_friend',
          'INVALID_CONTEXT',
        );
      }

      const actionRaw = body.action;
      if (
        actionRaw !== undefined
        && actionRaw !== null
        && actionRaw !== 'trial_2'
        && actionRaw !== 'full_5'
        && actionRaw !== 'backfill_3_to_5'
      ) {
        return sendValidationError(
          res,
          requestId,
          'action 须为 trial_2 | full_5 | backfill_3_to_5',
          'INVALID_ACTION',
        );
      }

      const paymentModeRaw = body.payment_mode;
      if (
        paymentModeRaw !== undefined
        && paymentModeRaw !== null
        && paymentModeRaw !== 'quota'
        && paymentModeRaw !== 'credits'
      ) {
        return sendValidationError(
          res,
          requestId,
          'payment_mode 须为 quota | credits',
          'INVALID_PAYMENT_MODE',
        );
      }

      const idempotencyParsed = readOptionalTrimmedString(body.idempotency_key);
      if (!idempotencyParsed.ok) {
        return sendValidationError(
          res,
          requestId,
          'idempotency_key 必须是字符串',
          'INVALID_IDEMPOTENCY_KEY',
        );
      }

      const locale = resolveLocaleWithAcceptLanguage(body.locale, req.headers);
      const result = await dependencies.resolveSynastryReport(user.id, {
        ...(selfParsed.value ? { self_profile_id: selfParsed.value } : {}),
        partner_profile_id: partnerParsed.value,
        ...(contextParsed.value ? { context: contextParsed.value } : {}),
        ...(actionRaw ? { action: actionRaw as 'trial_2' | 'full_5' | 'backfill_3_to_5' } : {}),
        ...(paymentModeRaw ? { payment_mode: paymentModeRaw as 'quota' | 'credits' } : {}),
        ...(idempotencyParsed.value ? { idempotency_key: idempotencyParsed.value } : {}),
        locale,
      });

      return sendAsyncStatusResult(res, result);
    } catch (error) {
      return sendCaughtSynastryError(res, requestId, error);
    }
  };
}

// ============================================================
// 3. GET /api/v2/synastry/report
// ============================================================

export function createSynastryReportHandler(
  overrides: Partial<SynastryRouteDependencies> = {},
) {
  const dependencies: SynastryRouteDependencies = {
    ...defaultDependencies,
    ...overrides,
  };

  return async function reportGetHandler(req: VercelRequest, res: VercelResponse) {
    const requestId = dependencies.createRequestId();
    setStandardHeaders(res, requestId, 'GET, OPTIONS');

    if (req.method === 'OPTIONS') {
      return res.status(204).send('');
    }
    if (req.method !== 'GET') {
      return sendMethodNotAllowed(res, requestId, '合盘深度报告读取接口仅支持 GET 和 OPTIONS');
    }

    try {
      const user = await dependencies.getCurrentUser(req);
      const query = isPlainObject(req.query) ? req.query : {};
      const unsupported = Object.keys(query).filter(
        (key) => !ALLOWED_REPORT_GET_QUERY_FIELDS.has(key),
      );
      if (unsupported.length > 0) {
        return sendValidationError(
          res,
          requestId,
          `GET 不支持参数：${unsupported.join(', ')}`,
          'UNSUPPORTED_QUERY_FIELD',
        );
      }

      const genParsed = readOptionalTrimmedString(readQuerySingle(query.generation_id));
      if (!genParsed.ok || (genParsed.value && !isUuid(genParsed.value))) {
        return sendValidationError(
          res,
          requestId,
          'generation_id 必须是合法 UUID',
          'INVALID_GENERATION_ID',
        );
      }

      const selfParsed = readOptionalTrimmedString(readQuerySingle(query.self_profile_id));
      if (!selfParsed.ok || (selfParsed.value && !isUuid(selfParsed.value))) {
        return sendValidationError(
          res,
          requestId,
          'self_profile_id 必须是合法 UUID',
          'INVALID_SELF_PROFILE_ID',
        );
      }

      const partnerParsed = readOptionalTrimmedString(readQuerySingle(query.partner_profile_id));
      if (!partnerParsed.ok || (partnerParsed.value && !isUuid(partnerParsed.value))) {
        return sendValidationError(
          res,
          requestId,
          'partner_profile_id 必须是合法 UUID',
          'INVALID_PARTNER_PROFILE_ID',
        );
      }

      if (!genParsed.value && !partnerParsed.value) {
        return sendValidationError(
          res,
          requestId,
          '需要提供 generation_id 或 partner_profile_id',
          'MISSING_LOOKUP_PARAMS',
        );
      }

      if (selfParsed.value && partnerParsed.value && selfParsed.value === partnerParsed.value) {
        return sendValidationError(
          res,
          requestId,
          '本人档案与关系人档案不能是同一份八字档案',
          'SELF_PARTNER_SAME_PROFILE',
        );
      }

      const contextParsed = parseOptionalContextField(readQuerySingle(query.context));
      if (!contextParsed.ok) {
        return sendValidationError(
          res,
          requestId,
          'context 须为 crush | dating | marriage | business | close_friend',
          'INVALID_CONTEXT',
        );
      }

      const locale = resolveLocaleWithAcceptLanguage(readQuerySingle(query.locale), req.headers);
      const result = await dependencies.getSynastryReport(user.id, {
        ...(genParsed.value ? { generation_id: genParsed.value } : {}),
        ...(selfParsed.value ? { self_profile_id: selfParsed.value } : {}),
        ...(partnerParsed.value ? { partner_profile_id: partnerParsed.value } : {}),
        ...(contextParsed.value ? { context: contextParsed.value } : {}),
        locale,
      });

      return sendAsyncStatusResult(res, result);
    } catch (error) {
      return sendCaughtSynastryError(res, requestId, error);
    }
  };
}

// ============================================================
// 4. POST /api/v2/synastry/monthly/resolve
// ============================================================

export function createSynastryMonthlyResolveHandler(
  overrides: Partial<SynastryRouteDependencies> = {},
) {
  const dependencies: SynastryRouteDependencies = {
    ...defaultDependencies,
    ...overrides,
  };

  return async function monthlyResolveHandler(req: VercelRequest, res: VercelResponse) {
    const requestId = dependencies.createRequestId();
    setStandardHeaders(res, requestId, 'POST, OPTIONS');

    if (req.method === 'OPTIONS') {
      return res.status(204).send('');
    }
    if (req.method !== 'POST') {
      return sendMethodNotAllowed(res, requestId, '合盘当期流月生成接口仅支持 POST 和 OPTIONS');
    }

    try {
      const user = await dependencies.getCurrentUser(req);
      const body = req.body;
      if (!isPlainObject(body)) {
        return sendValidationError(res, requestId, '请求体必须是 JSON 对象', 'INVALID_JSON_BODY');
      }

      const unsupported = Object.keys(body).filter(
        (key) => !ALLOWED_MONTHLY_RESOLVE_BODY_FIELDS.has(key),
      );
      if (unsupported.length > 0) {
        return sendValidationError(
          res,
          requestId,
          `POST 不支持字段：${unsupported.join(', ')}`,
          'UNSUPPORTED_BODY_FIELD',
        );
      }

      const selfParsed = readOptionalTrimmedString(body.self_profile_id);
      if (!selfParsed.ok || (selfParsed.value && !isUuid(selfParsed.value))) {
        return sendValidationError(
          res,
          requestId,
          'self_profile_id 必须是合法 UUID',
          'INVALID_SELF_PROFILE_ID',
        );
      }

      const partnerParsed = readOptionalTrimmedString(body.partner_profile_id);
      if (!partnerParsed.ok || !partnerParsed.value || !isUuid(partnerParsed.value)) {
        return sendValidationError(
          res,
          requestId,
          'partner_profile_id 必填且必须是合法 UUID',
          'INVALID_PARTNER_PROFILE_ID',
        );
      }

      if (selfParsed.value && selfParsed.value === partnerParsed.value) {
        return sendValidationError(
          res,
          requestId,
          '本人档案与关系人档案不能是同一份八字档案',
          'SELF_PARTNER_SAME_PROFILE',
        );
      }

      const contextParsed = parseOptionalContextField(body.context);
      if (!contextParsed.ok) {
        return sendValidationError(
          res,
          requestId,
          'context 须为 crush | dating | marriage | business | close_friend',
          'INVALID_CONTEXT',
        );
      }

      const liuyueParsed = readOptionalTrimmedString(body.liuyue_key);
      if (!liuyueParsed.ok || (liuyueParsed.value && !LIUYUE_KEY_REGEX.test(liuyueParsed.value))) {
        return sendValidationError(
          res,
          requestId,
          'liuyue_key 格式无效，须为 YYYY-干支（如 2026-庚子）',
          'INVALID_LIUYUE_KEY',
        );
      }

      const locale = resolveLocaleWithAcceptLanguage(body.locale, req.headers);
      const result = await dependencies.resolveSynastryMonthly(user.id, {
        ...(selfParsed.value ? { self_profile_id: selfParsed.value } : {}),
        partner_profile_id: partnerParsed.value,
        ...(contextParsed.value ? { context: contextParsed.value } : {}),
        ...(liuyueParsed.value ? { liuyue_key: liuyueParsed.value } : {}),
        locale,
      });

      return sendAsyncStatusResult(res, result);
    } catch (error) {
      return sendCaughtSynastryError(res, requestId, error);
    }
  };
}

// ============================================================
// 5. GET /api/v2/synastry/monthly
// ============================================================

export function createSynastryMonthlyHandler(
  overrides: Partial<SynastryRouteDependencies> = {},
) {
  const dependencies: SynastryRouteDependencies = {
    ...defaultDependencies,
    ...overrides,
  };

  return async function monthlyGetHandler(req: VercelRequest, res: VercelResponse) {
    const requestId = dependencies.createRequestId();
    setStandardHeaders(res, requestId, 'GET, OPTIONS');

    if (req.method === 'OPTIONS') {
      return res.status(204).send('');
    }
    if (req.method !== 'GET') {
      return sendMethodNotAllowed(res, requestId, '合盘当期流月读取接口仅支持 GET 和 OPTIONS');
    }

    try {
      const user = await dependencies.getCurrentUser(req);
      const query = isPlainObject(req.query) ? req.query : {};
      const unsupported = Object.keys(query).filter(
        (key) => !ALLOWED_MONTHLY_GET_QUERY_FIELDS.has(key),
      );
      if (unsupported.length > 0) {
        return sendValidationError(
          res,
          requestId,
          `GET 不支持参数：${unsupported.join(', ')}`,
          'UNSUPPORTED_QUERY_FIELD',
        );
      }

      const genParsed = readOptionalTrimmedString(readQuerySingle(query.generation_id));
      if (!genParsed.ok || (genParsed.value && !isUuid(genParsed.value))) {
        return sendValidationError(
          res,
          requestId,
          'generation_id 必须是合法 UUID',
          'INVALID_GENERATION_ID',
        );
      }

      const selfParsed = readOptionalTrimmedString(readQuerySingle(query.self_profile_id));
      if (!selfParsed.ok || (selfParsed.value && !isUuid(selfParsed.value))) {
        return sendValidationError(
          res,
          requestId,
          'self_profile_id 必须是合法 UUID',
          'INVALID_SELF_PROFILE_ID',
        );
      }

      const partnerParsed = readOptionalTrimmedString(readQuerySingle(query.partner_profile_id));
      if (!partnerParsed.ok || (partnerParsed.value && !isUuid(partnerParsed.value))) {
        return sendValidationError(
          res,
          requestId,
          'partner_profile_id 必须是合法 UUID',
          'INVALID_PARTNER_PROFILE_ID',
        );
      }

      if (!genParsed.value && !partnerParsed.value) {
        return sendValidationError(
          res,
          requestId,
          '需要提供 generation_id 或 partner_profile_id',
          'MISSING_LOOKUP_PARAMS',
        );
      }

      if (selfParsed.value && partnerParsed.value && selfParsed.value === partnerParsed.value) {
        return sendValidationError(
          res,
          requestId,
          '本人档案与关系人档案不能是同一份八字档案',
          'SELF_PARTNER_SAME_PROFILE',
        );
      }

      const contextParsed = parseOptionalContextField(readQuerySingle(query.context));
      if (!contextParsed.ok) {
        return sendValidationError(
          res,
          requestId,
          'context 须为 crush | dating | marriage | business | close_friend',
          'INVALID_CONTEXT',
        );
      }

      const liuyueParsed = readOptionalTrimmedString(readQuerySingle(query.liuyue_key));
      if (!liuyueParsed.ok || (liuyueParsed.value && !LIUYUE_KEY_REGEX.test(liuyueParsed.value))) {
        return sendValidationError(
          res,
          requestId,
          'liuyue_key 格式无效，须为 YYYY-干支（如 2026-庚子）',
          'INVALID_LIUYUE_KEY',
        );
      }

      const locale = resolveLocaleWithAcceptLanguage(readQuerySingle(query.locale), req.headers);
      const result = await dependencies.getSynastryMonthly(user.id, {
        ...(genParsed.value ? { generation_id: genParsed.value } : {}),
        ...(selfParsed.value ? { self_profile_id: selfParsed.value } : {}),
        ...(partnerParsed.value ? { partner_profile_id: partnerParsed.value } : {}),
        ...(contextParsed.value ? { context: contextParsed.value } : {}),
        ...(liuyueParsed.value ? { liuyue_key: liuyueParsed.value } : {}),
        locale,
      });

      return sendAsyncStatusResult(res, result);
    } catch (error) {
      return sendCaughtSynastryError(res, requestId, error);
    }
  };
}

// ============================================================
// 6. POST & GET /api/v2/synastry/follow-ups
// ============================================================

export function createSynastryFollowUpsHandler(
  overrides: Partial<SynastryRouteDependencies> = {},
) {
  const dependencies: SynastryRouteDependencies = {
    ...defaultDependencies,
    ...overrides,
  };

  return async function followUpsHandler(req: VercelRequest, res: VercelResponse) {
    const requestId = dependencies.createRequestId();
    setStandardHeaders(res, requestId, 'GET, POST, OPTIONS');

    if (req.method === 'OPTIONS') {
      return res.status(204).send('');
    }
    if (req.method !== 'GET' && req.method !== 'POST') {
      return sendMethodNotAllowed(res, requestId, '合盘追问接口仅支持 GET、POST 和 OPTIONS');
    }

    try {
      const user = await dependencies.getCurrentUser(req);

      if (req.method === 'GET') {
        const query = isPlainObject(req.query) ? req.query : {};
        const unsupported = Object.keys(query).filter(
          (key) => !ALLOWED_FOLLOWUP_GET_QUERY_FIELDS.has(key),
        );
        if (unsupported.length > 0) {
          return sendValidationError(
            res,
            requestId,
            `GET 不支持参数：${unsupported.join(', ')}`,
            'UNSUPPORTED_QUERY_FIELD',
          );
        }

        const genParsed = readOptionalTrimmedString(readQuerySingle(query.generation_id));
        if (!genParsed.ok || (genParsed.value && !isUuid(genParsed.value))) {
          return sendValidationError(
            res,
            requestId,
            'generation_id 必须是合法 UUID',
            'INVALID_GENERATION_ID',
          );
        }

        const locale = resolveLocaleWithAcceptLanguage(readQuerySingle(query.locale), req.headers);

        // Mode 1: Poll single follow-up by generation_id
        if (genParsed.value) {
          const result = await dependencies.pollSynastryFollowUp(user.id, {
            generation_id: genParsed.value,
            locale,
          });
          return sendAsyncStatusResult(res, result);
        }

        // Mode 2: List persisted ready follow-up thread for (self, partner, context)
        const selfParsed = readOptionalTrimmedString(readQuerySingle(query.self_profile_id));
        if (!selfParsed.ok || (selfParsed.value && !isUuid(selfParsed.value))) {
          return sendValidationError(
            res,
            requestId,
            'self_profile_id 必须是合法 UUID',
            'INVALID_SELF_PROFILE_ID',
          );
        }

        const partnerParsed = readOptionalTrimmedString(readQuerySingle(query.partner_profile_id));
        if (!partnerParsed.ok || !partnerParsed.value || !isUuid(partnerParsed.value)) {
          return sendValidationError(
            res,
            requestId,
            '拉取追问列表时 partner_profile_id 必填且必须是合法 UUID（或提供 generation_id 轮询单条）',
            'INVALID_PARTNER_PROFILE_ID',
          );
        }

        if (selfParsed.value && selfParsed.value === partnerParsed.value) {
          return sendValidationError(
            res,
            requestId,
            '本人档案与关系人档案不能是同一份八字档案',
            'SELF_PARTNER_SAME_PROFILE',
          );
        }

        const contextParsed = parseOptionalContextField(readQuerySingle(query.context));
        if (!contextParsed.ok) {
          return sendValidationError(
            res,
            requestId,
            'context 须为 crush | dating | marriage | business | close_friend',
            'INVALID_CONTEXT',
          );
        }

        let limit: number | undefined;
        const rawLimit = readQuerySingle(query.limit);
        if (rawLimit !== undefined && rawLimit !== null && rawLimit !== '') {
          const limitStr = typeof rawLimit === 'string' ? rawLimit.trim() : String(rawLimit);
          if (!/^\d+$/.test(limitStr)) {
            return sendValidationError(res, requestId, 'limit 必须是 1–50 之间的整数', 'INVALID_LIMIT');
          }
          limit = Number.parseInt(limitStr, 10);
          if (limit < 1 || limit > 50) {
            return sendValidationError(res, requestId, 'limit 必须是 1–50 之间的整数', 'INVALID_LIMIT');
          }
        }

        const thread = await dependencies.listSynastryFollowUps(user.id, {
          ...(selfParsed.value ? { self_profile_id: selfParsed.value } : {}),
          partner_profile_id: partnerParsed.value,
          ...(contextParsed.value ? { context: contextParsed.value } : {}),
          ...(limit !== undefined ? { limit } : {}),
          locale,
        });
        return res.status(200).json(successResponse(thread));
      }

      // POST /api/v2/synastry/follow-ups
      const body = req.body;
      if (!isPlainObject(body)) {
        return sendValidationError(res, requestId, '请求体必须是 JSON 对象', 'INVALID_JSON_BODY');
      }

      const unsupported = Object.keys(body).filter(
        (key) => !ALLOWED_FOLLOWUP_POST_BODY_FIELDS.has(key),
      );
      if (unsupported.length > 0) {
        return sendValidationError(
          res,
          requestId,
          `POST 不支持字段：${unsupported.join(', ')}`,
          'UNSUPPORTED_BODY_FIELD',
        );
      }

      const selfParsed = readOptionalTrimmedString(body.self_profile_id);
      if (!selfParsed.ok || (selfParsed.value && !isUuid(selfParsed.value))) {
        return sendValidationError(
          res,
          requestId,
          'self_profile_id 必须是合法 UUID',
          'INVALID_SELF_PROFILE_ID',
        );
      }

      const partnerParsed = readOptionalTrimmedString(body.partner_profile_id);
      if (!partnerParsed.ok || !partnerParsed.value || !isUuid(partnerParsed.value)) {
        return sendValidationError(
          res,
          requestId,
          'partner_profile_id 必填且必须是合法 UUID',
          'INVALID_PARTNER_PROFILE_ID',
        );
      }

      if (selfParsed.value && selfParsed.value === partnerParsed.value) {
        return sendValidationError(
          res,
          requestId,
          '本人档案与关系人档案不能是同一份八字档案',
          'SELF_PARTNER_SAME_PROFILE',
        );
      }

      const clientReqParsed = readOptionalTrimmedString(body.client_request_id);
      if (!clientReqParsed.ok || !clientReqParsed.value || !isUuid(clientReqParsed.value)) {
        return sendValidationError(
          res,
          requestId,
          'client_request_id 必填且必须是合法 UUID',
          'INVALID_CLIENT_REQUEST_ID',
        );
      }

      const reportIdParsed = readOptionalTrimmedString(body.report_id);
      if (!reportIdParsed.ok || (reportIdParsed.value && !isUuid(reportIdParsed.value))) {
        return sendValidationError(res, requestId, 'report_id 必须是合法 UUID', 'INVALID_ID');
      }

      const parentParsed = readOptionalTrimmedString(body.parent_follow_up_id);
      if (!parentParsed.ok || (parentParsed.value && !isUuid(parentParsed.value))) {
        return sendValidationError(
          res,
          requestId,
          'parent_follow_up_id 必须是合法 UUID',
          'INVALID_ID',
        );
      }

      if (
        body.suggested_index !== undefined
        && body.suggested_index !== null
        && body.suggested_index !== 0
        && body.suggested_index !== 1
      ) {
        return sendValidationError(
          res,
          requestId,
          'suggested_index 必须为 0、1 或 null',
          'INVALID_SUGGESTED_INDEX',
        );
      }

      if (typeof body.question !== 'string') {
        return sendValidationError(res, requestId, 'question 必填且必须是字符串', 'INVALID_QUESTION');
      }
      const trimmedQuestion = body.question.trim();
      if (trimmedQuestion.length < 2 || trimmedQuestion.length > 240) {
        return sendValidationError(
          res,
          requestId,
          'question 长度须在 2–240 字符之间',
          'INVALID_QUESTION',
        );
      }

      const contextParsed = parseOptionalContextField(body.context);
      if (!contextParsed.ok) {
        return sendValidationError(
          res,
          requestId,
          'context 须为 crush | dating | marriage | business | close_friend',
          'INVALID_CONTEXT',
        );
      }

      const paymentModeRaw = body.payment_mode;
      if (
        paymentModeRaw !== undefined
        && paymentModeRaw !== null
        && paymentModeRaw !== 'quota'
        && paymentModeRaw !== 'credits'
      ) {
        return sendValidationError(
          res,
          requestId,
          'payment_mode 须为 quota | credits',
          'INVALID_PAYMENT_MODE',
        );
      }

      const idempotencyParsed = readOptionalTrimmedString(body.idempotency_key);
      if (!idempotencyParsed.ok) {
        return sendValidationError(
          res,
          requestId,
          'idempotency_key 必须是字符串',
          'INVALID_IDEMPOTENCY_KEY',
        );
      }

      const locale = resolveLocaleWithAcceptLanguage(body.locale, req.headers);
      const result = await dependencies.createSynastryFollowUp(user.id, {
        ...(reportIdParsed.value ? { report_id: reportIdParsed.value } : {}),
        ...(selfParsed.value ? { self_profile_id: selfParsed.value } : {}),
        partner_profile_id: partnerParsed.value,
        ...(contextParsed.value ? { context: contextParsed.value } : {}),
        client_request_id: clientReqParsed.value,
        question: trimmedQuestion,
        ...(parentParsed.value ? { parent_follow_up_id: parentParsed.value } : {}),
        ...(body.suggested_index !== undefined
          ? { suggested_index: body.suggested_index as 0 | 1 | null }
          : {}),
        ...(paymentModeRaw ? { payment_mode: paymentModeRaw as 'quota' | 'credits' } : {}),
        ...(idempotencyParsed.value ? { idempotency_key: idempotencyParsed.value } : {}),
        locale,
      });

      return sendAsyncStatusResult(res, result);
    } catch (error) {
      return sendCaughtSynastryError(res, requestId, error);
    }
  };
}

export const synastryChartHandler = createSynastryChartHandler();
export const synastryReportResolveHandler = createSynastryReportResolveHandler();
export const synastryReportHandler = createSynastryReportHandler();
export const synastryMonthlyResolveHandler = createSynastryMonthlyResolveHandler();
export const synastryMonthlyHandler = createSynastryMonthlyHandler();
export const synastryFollowUpsHandler = createSynastryFollowUpsHandler();
