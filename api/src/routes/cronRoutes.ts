import { VercelRequest, VercelResponse } from '@vercel/node';
import { reapExpiredCreditsReservations } from '../services/creditsLedgerService';

export async function handleReapCreditsReservations(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' } });
  }

  const secret = process.env.CRON_SECRET?.trim();
  const authHeader = String(req.headers.authorization || '').trim();
  if (!secret || authHeader !== `Bearer ${secret}`) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid cron secret' } });
  }

  try {
    const reaped = await reapExpiredCreditsReservations(200);
    return res.status(200).json({
      success: true,
      data: { reaped },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: error instanceof Error ? error.message : 'Failed to reap reservations',
      },
    });
  }
}
