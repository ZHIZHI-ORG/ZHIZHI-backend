/**
 * 补填好友邀请码端点
 * POST /api/user/invite-code/redeem - 新用户注册 7 天内补填一次好友邀请码（已完成本人建档则即时发放双方各 30 点）
 */
import { VercelRequest, VercelResponse } from '@vercel/node';
import { getCurrentUser } from '../../../src/utils/auth';
import { redeemFriendInviteCode } from '../../../src/services/inviteCodeService';
import { Response } from '../../../src/utils/response';
import { formatError } from '../../../src/utils/errors';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: { message: 'Method not allowed' } });
  }

  try {
    const currentUser = await getCurrentUser(req);
    const rawCode = req.body?.invitationCode ?? req.body?.invite_code ?? req.body?.code;
    const result = await redeemFriendInviteCode(currentUser.id, rawCode);

    const response = Response.ok(result);
    return res.status(response.statusCode).json(response.body);
  } catch (error) {
    const errorResponse = formatError(error);
    return res.status(errorResponse.statusCode).json(errorResponse.body);
  }
}
