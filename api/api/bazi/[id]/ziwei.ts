import { VercelRequest, VercelResponse } from '@vercel/node';
import { getCurrentUser } from '../../../src/utils/auth';
import { getZiweiChart } from '../../../src/services/ziweiService';
import { Response } from '../../../src/utils/response';
import { formatError, ValidationError } from '../../../src/utils/errors';

function parseOptionalInt(value: unknown, fieldName: string): number | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  const str = Array.isArray(value) ? value[0] : String(value);
  if (!/^-?\d+$/.test(str.trim())) {
    throw new ValidationError(`${fieldName} 必须是整数`);
  }
  return Number.parseInt(str.trim(), 10);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: { message: 'Method not allowed' } });
  }

  const profileId = req.query.id as string;
  if (!profileId) {
    return res.status(400).json({ success: false, error: { message: '缺少档案 ID' } });
  }

  try {
    const user = await getCurrentUser(req);
    const rawDate = Array.isArray(req.query.date) ? req.query.date[0] : req.query.date;
    const timeIndex = parseOptionalInt(req.query.time_index, 'time_index');
    const hourOffset = parseOptionalInt(req.query.hour_offset, 'hour_offset');

    const data = await getZiweiChart(user.id, profileId, {
      date: typeof rawDate === 'string' && rawDate.trim() ? rawDate.trim() : undefined,
      time_index: timeIndex,
      hour_offset: hourOffset,
    });

    const response = Response.ok(data);
    return res.status(response.statusCode).json(response.body);
  } catch (error) {
    const errorResponse = formatError(error);
    return res.status(errorResponse.statusCode).json(errorResponse.body);
  }
}
