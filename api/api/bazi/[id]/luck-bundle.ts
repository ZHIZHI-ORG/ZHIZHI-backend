import { VercelRequest, VercelResponse } from '@vercel/node';
import { getCurrentUser } from '../../../src/utils/auth';
import { getBaziLuckDisplayBundle } from '../../../src/services/baziService';
import { Response } from '../../../src/utils/response';
import { formatError } from '../../../src/utils/errors';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: { message: 'Method not allowed' } });
  }

  const profileId = req.query.id as string;
  if (!profileId) {
    return res.status(400).json({ success: false, error: { message: '缺少档案 ID' } });
  }

  try {
    const startedAt = Date.now();
    const user = await getCurrentUser(req);
    const data = await getBaziLuckDisplayBundle(user.id, profileId);
    const response = Response.ok(data);
    const body = JSON.stringify(response.body);
    if (process.env.NODE_ENV === 'production') {
      console.info('[luck-bundle] response', {
        bytes: Buffer.byteLength(body), duration_ms: Date.now() - startedAt,
      });
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(response.statusCode).send(body);
  } catch (error) {
    const errorResponse = formatError(error);
    return res.status(errorResponse.statusCode).json(errorResponse.body);
  }
}
