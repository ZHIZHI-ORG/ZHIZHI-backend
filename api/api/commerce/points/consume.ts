import { VercelRequest, VercelResponse } from '@vercel/node';

export default async function handler(_req: VercelRequest, res: VercelResponse) {
  return res.status(410).json({
    success: false,
    error: {
      code: 'LEGACY_ENDPOINT_RETIRED',
      message: 'Standalone points consumption endpoint is retired. Pass payment_mode: "credits" directly to the target feature API.',
    },
  });
}
