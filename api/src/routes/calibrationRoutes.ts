import { randomUUID } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import type {
  CalibrationSourceKind,
  SubmitRetrodictionBatchRequest,
  UpdateAtlasControlRequest,
  UpsertCalibrationSealRequest,
} from '../models/Calibration';
import { calibrationService } from '../services/calibrationService';
import { getCurrentUser } from '../utils/auth';
import { formatError, ValidationError } from '../utils/errors';
import { parseOptionalLocale } from '../utils/locale';
import { successResponse } from '../utils/response';

export interface CalibrationRouteDependencies {
  getCurrentUser: (req: VercelRequest) => Promise<{ id: string }>;
  service: Pick<
    typeof calibrationService,
    | 'getRetrodictionSession'
    | 'submitRetrodictionAnswers'
    | 'getCalibrationAtlas'
    | 'updateAtlasControl'
    | 'getWindowSealPreset'
    | 'upsertWindowSeal'
  >;
  createRequestId: () => string;
}

const defaultDependencies: CalibrationRouteDependencies = {
  getCurrentUser,
  service: calibrationService,
  createRequestId: randomUUID,
};

function setHeaders(res: VercelResponse, requestId: string, allow: string): void {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Request-ID', requestId);
  res.setHeader('Allow', allow);
}

function readOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function createCalibrationHandlers(
  overrides: Partial<CalibrationRouteDependencies> = {},
) {
  const deps: CalibrationRouteDependencies = { ...defaultDependencies, ...overrides };

  const retrodictionHandler = async (req: VercelRequest, res: VercelResponse) => {
    const requestId = deps.createRequestId();
    setHeaders(res, requestId, 'GET, POST');

    try {
      const user = await deps.getCurrentUser(req);

      if (req.method === 'GET') {
        const locale = parseOptionalLocale(readOptionalString(req.query?.locale));
        const profileId = readOptionalString(req.query?.profile_id);
        const session = await deps.service.getRetrodictionSession(user.id, {
          profileId,
          locale,
        });
        return res.status(200).json(successResponse(session));
      }

      if (req.method === 'POST') {
        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
        const payload: SubmitRetrodictionBatchRequest = {
          profile_id: readOptionalString(body.profile_id),
          locale: parseOptionalLocale(readOptionalString(body.locale)),
          answers: Array.isArray(body.answers) ? (body.answers as any) : [],
        };
        const session = await deps.service.submitRetrodictionAnswers(user.id, payload);
        return res.status(200).json(successResponse(session));
      }

      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' },
      });
    } catch (error) {
      const formatted = formatError(error);
      return res.status(formatted.statusCode).json(formatted.body);
    }
  };

  const atlasHandler = async (req: VercelRequest, res: VercelResponse) => {
    const requestId = deps.createRequestId();
    setHeaders(res, requestId, 'GET, PUT');

    try {
      const user = await deps.getCurrentUser(req);

      if (req.method === 'GET') {
        const locale = parseOptionalLocale(readOptionalString(req.query?.locale));
        const profileId = readOptionalString(req.query?.profile_id);
        const result = await deps.service.getCalibrationAtlas(user.id, {
          profileId,
          locale,
        });
        return res.status(200).json(successResponse(result));
      }

      if (req.method === 'PUT') {
        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
        if (typeof body.action !== 'string') {
          throw new ValidationError('缺少 action 字段');
        }
        const payload: UpdateAtlasControlRequest = {
          profile_id: readOptionalString(body.profile_id),
          locale: parseOptionalLocale(readOptionalString(body.locale)),
          action: body.action as UpdateAtlasControlRequest['action'],
          palace_route: body.palace_route as any,
          phase_offset_days:
            typeof body.phase_offset_days === 'number'
              ? (body.phase_offset_days as any)
              : undefined,
        };
        const result = await deps.service.updateAtlasControl(user.id, payload);
        return res.status(200).json(successResponse(result));
      }

      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' },
      });
    } catch (error) {
      const formatted = formatError(error);
      return res.status(formatted.statusCode).json(formatted.body);
    }
  };

  const sealsHandler = async (req: VercelRequest, res: VercelResponse) => {
    const requestId = deps.createRequestId();
    setHeaders(res, requestId, 'GET, POST');

    try {
      const user = await deps.getCurrentUser(req);

      if (req.method === 'GET') {
        const sourceKind = readOptionalString(req.query?.source_kind) as CalibrationSourceKind | undefined;
        const sourceRefId = readOptionalString(req.query?.source_ref_id);
        if (!sourceKind || !sourceRefId) {
          throw new ValidationError('缺少 source_kind 或 source_ref_id');
        }
        const rawTags = readOptionalString(req.query?.bazi_tags);
        const baziTags = rawTags ? rawTags.split(',').map((t) => t.trim()).filter(Boolean) : undefined;
        const preset = await deps.service.getWindowSealPreset(user.id, {
          profileId: readOptionalString(req.query?.profile_id),
          sourceKind,
          sourceRefId,
          periodLabel: readOptionalString(req.query?.period_label),
          originalClaimExcerpt: readOptionalString(req.query?.original_claim_excerpt),
          baziTags,
          locale: parseOptionalLocale(readOptionalString(req.query?.locale)),
        });
        return res.status(200).json(successResponse(preset));
      }

      if (req.method === 'POST') {
        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
        const payload: UpsertCalibrationSealRequest = {
          profile_id: readOptionalString(body.profile_id),
          locale: parseOptionalLocale(readOptionalString(body.locale)),
          source_kind: body.source_kind as any,
          source_ref_id: String(body.source_ref_id || ''),
          history_record_id: readOptionalString(body.history_record_id) ?? null,
          period_key: readOptionalString(body.period_key),
          period_label: readOptionalString(body.period_label),
          bazi_tags: Array.isArray(body.bazi_tags) ? body.bazi_tags.map(String) : undefined,
          outcome_state: body.outcome_state as any,
          micro_tags: Array.isArray(body.micro_tags) ? body.micro_tags.map(String) : undefined,
          original_claim_excerpt: readOptionalString(body.original_claim_excerpt) ?? null,
          user_note: readOptionalString(body.user_note) ?? null,
        };
        const result = await deps.service.upsertWindowSeal(user.id, payload);
        return res.status(200).json(successResponse(result));
      }

      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' },
      });
    } catch (error) {
      const formatted = formatError(error);
      return res.status(formatted.statusCode).json(formatted.body);
    }
  };

  return {
    retrodictionHandler,
    atlasHandler,
    sealsHandler,
  };
}

const defaultHandlers = createCalibrationHandlers();
export const calibrationRetrodictionHandler = defaultHandlers.retrodictionHandler;
export const calibrationAtlasHandler = defaultHandlers.atlasHandler;
export const calibrationSealsHandler = defaultHandlers.sealsHandler;
