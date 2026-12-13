import { VercelRequest, VercelResponse } from '@vercel/node';
import { getCurrentUser } from '../../../src/utils/auth';
import { getBaziChart } from '../../../src/services/baziService';
import { Response } from '../../../src/utils/response';
import { formatError } from '../../../src/utils/errors';
import { parseOptionalLocale } from '../../../src/utils/locale';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: { message: 'Method not allowed' } });
  }

  const profileId = req.query.id as string;
  if (!profileId) {
    return res.status(400).json({ success: false, error: { message: '缺少档案 ID' } });
  }

  try {
    const locale = parseOptionalLocale(req.query.locale);
    const user = await getCurrentUser(req);
    const data = req.query.locale !== undefined
      ? await getBaziChart(user.id, profileId, locale)
      : await getBaziChart(user.id, profileId);
    const response = Response.ok(data);
    return res.status(response.statusCode).json(response.body);
  } catch (error) {
    const errorResponse = formatError(error);
    return res.status(errorResponse.statusCode).json(errorResponse.body);
  }
}
