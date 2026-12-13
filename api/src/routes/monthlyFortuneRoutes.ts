/**
 * 知之页 · 流月运书 V2 REST Handlers
 *
 * GET  /api/v2/fortune/monthly/summary?locale=...
 *   Read-only 0-AI-token banner summary (returns `ready` report immediately when available,
 *   `generating` when an active lease exists, or deterministic `pending` preview).
 *
 * POST /api/v2/fortune/monthly
 *   Claims and generates the 5-volume Monthly Fortune Book (`流月运书`).
 *   Non-members without an existing `ready` row for the month receive 403 `MEMBERSHIP_REQUIRED`
 *   with `error.access` payload.
 *
 * GET  /api/v2/fortune/monthly?liuyue_key=...&locale=...
 *   Read-only polling / full-book retrieval. Never claims work or invokes AI.
 */
import { randomUUID } from 'node:crypto';
import { VercelRequest, VercelResponse } from '@vercel/node';
import {
  getMonthlyFortune,
  getMonthlyFortuneSummary,
  MonthlyFortuneMembershipRequiredError,
  MonthlyFortuneSummaryResponseDTO,
  MonthlyFortuneUnavailableError,
  resolveMonthlyFortune,
} from '../services/monthlyFortuneService';
import { getCurrentUser } from '../utils/auth';
import { AppError, ErrorCode, formatError } from '../utils/errors';
import { parseOptionalLocale, SupportedLocale } from '../utils/locale';
import { successResponse } from '../utils/response';

const ALLOWED_SUMMARY_QUERY_FIELDS = new Set(['locale', 'bazi_profile_id']);
const ALLOWED_GET_QUERY_FIELDS = new Set(['liuyue_key', 'locale', 'bazi_profile_id']);
const ALLOWED_POST_BODY_FIELDS = new Set([
  'locale', 'bazi_profile_id', 'liuyue_key', 'payment_mode', 'idempotency_key',
]);

export interface MonthlyFortuneRouteUser {
  id: string;
}

export interface MonthlyFortuneRouteDependencies {
  getCurrentUser: (req: VercelRequest) => Promise<MonthlyFortuneRouteUser>;
  getMonthlyFortuneSummary: (
    userId: string,
    input: { bazi_profile_id?: string; locale?: SupportedLocale },
  ) => Promise<MonthlyFortuneSummaryResponseDTO>;
  getMonthlyFortune: (
    userId: string,
    input: { liuyue_key?: string; bazi_profile_id?: string; locale?: SupportedLocale },
  ) => Promise<MonthlyFortuneSummaryResponseDTO>;
  resolveMonthlyFortune: (
    userId: string,
    input: {
      bazi_profile_id?: string;
      liuyue_key?: string;
      locale?: SupportedLocale;
      payment_mode?: 'quota' | 'credits';
      idempotency_key?: string;
    },
  ) => Promise<MonthlyFortuneSummaryResponseDTO>;
  createRequestId: () => string;
}

const defaultDependencies: MonthlyFortuneRouteDependencies = {
  getCurrentUser,
  getMonthlyFortuneSummary,
  getMonthlyFortune,
  resolveMonthlyFortune,
  createRequestId: randomUUID,
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readOptionalTrimmedString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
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

function sendSummaryResult(
  res: VercelResponse,
  requestId: string,
  summary: MonthlyFortuneSummaryResponseDTO,
) {
  const statusCode = summary.status === 'generating' ? 202 : 200;
  return res.status(statusCode).json(successResponse(summary));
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

function sendCaughtMonthlyError(
  res: VercelResponse,
  requestId: string,
  error: unknown,
) {
  if (error instanceof MonthlyFortuneMembershipRequiredError) {
    return res.status(403).json({
      success: false,
      error: {
        code: 'MEMBERSHIP_REQUIRED',
        message: error.message,
        retryable: false,
        access: error.access,
        credit_offer: error.creditOffer,
        details: {
          cause: 'MEMBERSHIP_REQUIRED',
          next_action: 'UPGRADE_MEMBERSHIP',
          retryable: false,
          request_id: requestId,
          access: error.access,
          credit_offer: error.creditOffer,
        },
      },
      request_id: requestId,
    });
  }

  if (error instanceof MonthlyFortuneUnavailableError) {
    return res.status(503).json({
      success: false,
      error: {
        code: 'MONTHLY_FORTUNE_UNAVAILABLE',
        message: error.message,
        retryable: error.retryable,
        details: {
          cause: error.details?.cause ?? 'MONTHLY_FORTUNE_UNAVAILABLE',
          next_action: 'RETRY_POST_LATER',
          retryable: error.retryable,
          request_id: requestId,
          ...(error.retryAfterMs !== undefined ? { retry_after_ms: error.retryAfterMs } : {}),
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
      message: isKnown ? formatted.body.error.message : '服务器暂时无法处理流月运书请求',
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

export function createMonthlyFortuneSummaryHandler(
  overrides: Partial<MonthlyFortuneRouteDependencies> = {},
) {
  const dependencies: MonthlyFortuneRouteDependencies = {
    ...defaultDependencies,
    ...overrides,
  };

  return async function summaryHandler(req: VercelRequest, res: VercelResponse) {
    const requestId = dependencies.createRequestId();
    setStandardHeaders(res, requestId, 'GET, OPTIONS');

    if (req.method === 'OPTIONS') {
      return res.status(204).send('');
    }

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: {
          code: 'METHOD_NOT_ALLOWED',
          message: '流月运书摘要接口仅支持 GET 和 OPTIONS',
          retryable: false,
        },
        request_id: requestId,
      });
    }

    try {
      const user = await dependencies.getCurrentUser(req);
      const query = isPlainObject(req.query) ? req.query : {};
      const unsupported = Object.keys(query).filter(
        (key) => !ALLOWED_SUMMARY_QUERY_FIELDS.has(key),
      );
      if (unsupported.length > 0) {
        return sendValidationError(
          res,
          requestId,
          `GET 不支持参数：${unsupported.join(', ')}`,
          'UNSUPPORTED_QUERY_FIELD',
        );
      }

      if (query.bazi_profile_id !== undefined && typeof query.bazi_profile_id !== 'string') {
        return sendValidationError(
          res,
          requestId,
          'bazi_profile_id 必须是字符串',
          'INVALID_BAZI_PROFILE_ID',
        );
      }

      const locale = parseOptionalLocale(query.locale);
      const baziProfileId = readOptionalTrimmedString(query.bazi_profile_id);
      const summary = await dependencies.getMonthlyFortuneSummary(user.id, {
        ...(baziProfileId ? { bazi_profile_id: baziProfileId } : {}),
        ...(query.locale !== undefined ? { locale } : {}),
      });
      return sendSummaryResult(res, requestId, summary);
    } catch (error) {
      return sendCaughtMonthlyError(res, requestId, error);
    }
  };
}

export function createMonthlyFortuneHandler(
  overrides: Partial<MonthlyFortuneRouteDependencies> = {},
) {
  const dependencies: MonthlyFortuneRouteDependencies = {
    ...defaultDependencies,
    ...overrides,
  };

  return async function monthlyHandler(req: VercelRequest, res: VercelResponse) {
    const requestId = dependencies.createRequestId();
    setStandardHeaders(res, requestId, 'GET, POST, OPTIONS');

    if (req.method === 'OPTIONS') {
      return res.status(204).send('');
    }

    if (req.method !== 'GET' && req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: {
          code: 'METHOD_NOT_ALLOWED',
          message: '流月运书接口仅支持 GET、POST 和 OPTIONS',
          retryable: false,
        },
        request_id: requestId,
      });
    }

    try {
      const user = await dependencies.getCurrentUser(req);

      if (req.method === 'GET') {
        const query = isPlainObject(req.query) ? req.query : {};
        const unsupported = Object.keys(query).filter(
          (key) => !ALLOWED_GET_QUERY_FIELDS.has(key),
        );
        if (unsupported.length > 0) {
          return sendValidationError(
            res,
            requestId,
            `GET 不支持参数：${unsupported.join(', ')}`,
            'UNSUPPORTED_QUERY_FIELD',
          );
        }

        if (query.liuyue_key !== undefined && typeof query.liuyue_key !== 'string') {
          return sendValidationError(
            res,
            requestId,
            'liuyue_key 必须是字符串',
            'INVALID_LIUYUE_KEY',
          );
        }
        if (query.bazi_profile_id !== undefined && typeof query.bazi_profile_id !== 'string') {
          return sendValidationError(
            res,
            requestId,
            'bazi_profile_id 必须是字符串',
            'INVALID_BAZI_PROFILE_ID',
          );
        }

        const locale = parseOptionalLocale(query.locale);
        const liuyueKey = readOptionalTrimmedString(query.liuyue_key);
        const baziProfileId = readOptionalTrimmedString(query.bazi_profile_id);

        const summary = await dependencies.getMonthlyFortune(user.id, {
          ...(liuyueKey ? { liuyue_key: liuyueKey } : {}),
          ...(baziProfileId ? { bazi_profile_id: baziProfileId } : {}),
          ...(query.locale !== undefined ? { locale } : {}),
        });
        return sendSummaryResult(res, requestId, summary);
      }

      // POST /api/v2/fortune/monthly
      const body = req.body === undefined || req.body === null ? {} : req.body;
      if (!isPlainObject(body)) {
        return sendValidationError(
          res,
          requestId,
          '请求体必须是 JSON 对象',
          'INVALID_JSON_BODY',
        );
      }

      const unsupported = Object.keys(body).filter(
        (key) => !ALLOWED_POST_BODY_FIELDS.has(key),
      );
      if (unsupported.length > 0) {
        return sendValidationError(
          res,
          requestId,
          `POST 不支持字段：${unsupported.join(', ')}`,
          'UNSUPPORTED_BODY_FIELD',
        );
      }

      if (body.bazi_profile_id !== undefined && typeof body.bazi_profile_id !== 'string') {
        return sendValidationError(
          res,
          requestId,
          'bazi_profile_id 必须是字符串',
          'INVALID_BAZI_PROFILE_ID',
        );
      }
      if (body.liuyue_key !== undefined && typeof body.liuyue_key !== 'string') {
        return sendValidationError(
          res,
          requestId,
          'liuyue_key 必须是字符串',
          'INVALID_LIUYUE_KEY',
        );
      }

      const locale = parseOptionalLocale(body.locale);
      const baziProfileId = readOptionalTrimmedString(body.bazi_profile_id);
      const liuyueKey = readOptionalTrimmedString(body.liuyue_key);
      const paymentMode = body.payment_mode;
      if (paymentMode !== undefined && paymentMode !== 'quota' && paymentMode !== 'credits') {
        return sendValidationError(res, requestId, 'payment_mode 只能是 quota 或 credits', 'INVALID_PAYMENT_MODE');
      }
      const idempotencyKey = readOptionalTrimmedString(body.idempotency_key);

      const summary = await dependencies.resolveMonthlyFortune(user.id, {
        ...(baziProfileId ? { bazi_profile_id: baziProfileId } : {}),
        ...(liuyueKey ? { liuyue_key: liuyueKey } : {}),
        ...(body.locale !== undefined ? { locale } : {}),
        ...(paymentMode ? { payment_mode: paymentMode as 'quota' | 'credits' } : {}),
        ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
      });
      return sendSummaryResult(res, requestId, summary);
    } catch (error) {
      return sendCaughtMonthlyError(res, requestId, error);
    }
  };
}

export const monthlyFortuneSummaryHandler = createMonthlyFortuneSummaryHandler();
export const monthlyFortuneHandler = createMonthlyFortuneHandler();
export default monthlyFortuneHandler;
