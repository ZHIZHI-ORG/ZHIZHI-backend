/**
 * 邀请码服务层（Service）
 *
 * 职责：
 *   封装所有与邀请码相关的业务逻辑，包括：
 *     - 验证邀请码是否有效（门禁校验 & 好友邀请每周 2 人上限）
 *     - 注册时关联邀请码 & 注册后 7 天内补填好友邀请码
 *     - 本人命盘建档后双边各发放 +30 点永久知之点数
 */
import { inviteCodeRepository } from '../database/repositories/InviteCodeRepository';
import { userRepository } from '../database/repositories/UserRepository';
import {
  InviteCode,
  InviteCodeCheckResult,
  RedeemFriendInviteResult,
  RedeemedInviteSummary,
  ReferralRewardStatus,
} from '../models/InviteCode';
import { ValidationError } from '../utils/errors';

export const FRIEND_INVITE_WEEKLY_LIMIT = 2;
export const FRIEND_INVITE_REWARD_POINTS = 30;
export const FRIEND_INVITE_REDEEM_WINDOW_DAYS = 7;

const HONG_KONG_OFFSET_MS = 8 * 60 * 60 * 1000;
const REDEEM_WINDOW_MS = FRIEND_INVITE_REDEEM_WINDOW_DAYS * 24 * 60 * 60 * 1000;

export interface InviteQuotaViewerContext {
  id: string;
  created_at?: string | null;
}

export interface InviteQuotaContract {
  code: string;
  used_count: number;
  max_uses: number;
  remaining_count: number | null;
  reset_policy: 'weekly' | 'none' | 'lifetime';
  reset_at: string | null;
  period_start: string | null;
  period_end: string | null;
  created_at: string;
  inviter_reward_points: number;
  invitee_reward_points: number;
  total_invited_count?: number;
  total_earned_points?: number;
  can_redeem_invite_code?: boolean;
  redeem_deadline_at?: string | null;
  redeemed_invite?: RedeemedInviteSummary | null;
}

function getHongKongWeekWindow(now = new Date()): { start: Date; nextReset: Date } {
  const hkDate = new Date(now.getTime() + HONG_KONG_OFFSET_MS);
  const day = hkDate.getUTCDay();
  const daysSinceMonday = day === 0 ? 6 : day - 1;
  const startHkMs = Date.UTC(
    hkDate.getUTCFullYear(),
    hkDate.getUTCMonth(),
    hkDate.getUTCDate() - daysSinceMonday,
    0,
    0,
    0,
    0,
  );
  const start = new Date(startHkMs - HONG_KONG_OFFSET_MS);
  const nextReset = new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000);
  return { start, nextReset };
}

function formatHongKongIso(date: Date): string {
  const hkDate = new Date(date.getTime() + HONG_KONG_OFFSET_MS);
  const y = hkDate.getUTCFullYear();
  const m = String(hkDate.getUTCMonth() + 1).padStart(2, '0');
  const d = String(hkDate.getUTCDate()).padStart(2, '0');
  const hh = String(hkDate.getUTCHours()).padStart(2, '0');
  const mm = String(hkDate.getUTCMinutes()).padStart(2, '0');
  const ss = String(hkDate.getUTCSeconds()).padStart(2, '0');
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}+08:00`;
}

function toDatabaseIso(date: Date): string {
  return date.toISOString();
}

export function getEffectiveMaxUses(inviteCode: InviteCode): number {
  if (inviteCode.created_by) {
    if (inviteCode.max_uses === -1 || inviteCode.max_uses <= 0) {
      return FRIEND_INVITE_WEEKLY_LIMIT;
    }
    return Math.min(inviteCode.max_uses, FRIEND_INVITE_WEEKLY_LIMIT);
  }
  return inviteCode.max_uses;
}

async function getEffectiveUsedCount(inviteCode: InviteCode): Promise<number> {
  if (!inviteCode.created_by) {
    return inviteCode.used_count;
  }

  const { start } = getHongKongWeekWindow();
  return inviteCodeRepository.countUsagesByCodeSince(inviteCode.id, start.toISOString());
}

async function resolveViewerRedemptionSummary(userId: string): Promise<RedeemedInviteSummary | null> {
  const usage = await inviteCodeRepository.findUsageByUser(userId);
  if (!usage) {
    return null;
  }

  const sourceCode = await inviteCodeRepository.findById(usage.invite_code_id);
  const inviterUserId = usage.inviter_user_id ?? sourceCode?.created_by ?? null;
  let inviterDisplayName: string | null = null;
  if (inviterUserId) {
    const inviterUsers = await userRepository.findByIds([inviterUserId]);
    const inviter = inviterUsers[0];
    inviterDisplayName = inviter?.display_name ?? null;
  }

  const rewardStatus: ReferralRewardStatus = usage.reward_status
    ?? (inviterUserId ? 'not_applicable' : 'not_applicable');
  const rewardPoints = typeof usage.invitee_reward_points === 'number'
    ? usage.invitee_reward_points
    : 0;

  return {
    invite_code: sourceCode?.code ?? '',
    inviter_user_id: inviterUserId,
    inviter_display_name: inviterDisplayName,
    reward_status: rewardStatus,
    reward_points: rewardPoints,
    redeemed_at: usage.used_at,
  };
}

export async function buildInviteQuotaContract(
  inviteCode: InviteCode,
  viewer?: InviteQuotaViewerContext,
  now = new Date(),
): Promise<InviteQuotaContract> {
  const maxUses = getEffectiveMaxUses(inviteCode);
  const usedCount = await getEffectiveUsedCount(inviteCode);
  const isUnlimited = maxUses === -1;
  const { nextReset } = getHongKongWeekWindow(now);

  const base: InviteQuotaContract = {
    code: inviteCode.code,
    used_count: usedCount,
    max_uses: maxUses,
    remaining_count: isUnlimited ? null : Math.max(0, maxUses - usedCount),
    reset_policy: inviteCode.created_by ? 'weekly' : isUnlimited ? 'none' : 'lifetime',
    reset_at: inviteCode.created_by ? formatHongKongIso(nextReset) : null,
    period_start: inviteCode.period_start,
    period_end: inviteCode.period_end,
    created_at: inviteCode.created_at,
    inviter_reward_points: FRIEND_INVITE_REWARD_POINTS,
    invitee_reward_points: FRIEND_INVITE_REWARD_POINTS,
  };

  if (!viewer) {
    return base;
  }

  const [invitations, redeemedInvite] = await Promise.all([
    getUserInvitations(viewer.id),
    resolveViewerRedemptionSummary(viewer.id),
  ]);

  const inviterEarnedPoints = invitations.reduce(
    (sum, item) => sum + (item.reward_status === 'granted' ? item.inviter_reward_points : 0),
    0,
  );
  const inviteeEarnedPoints = redeemedInvite?.reward_status === 'granted'
    ? redeemedInvite.reward_points
    : 0;

  const createdAtMs = viewer.created_at ? Date.parse(viewer.created_at) : NaN;
  const deadlineMs = Number.isFinite(createdAtMs) ? createdAtMs + REDEEM_WINDOW_MS : NaN;
  const withinWindow = Number.isFinite(deadlineMs) && now.getTime() <= deadlineMs;
  const canRedeem = !redeemedInvite && withinWindow;

  return {
    ...base,
    total_invited_count: invitations.length,
    total_earned_points: inviterEarnedPoints + inviteeEarnedPoints,
    can_redeem_invite_code: canRedeem,
    redeem_deadline_at: !redeemedInvite && Number.isFinite(deadlineMs)
      ? new Date(deadlineMs).toISOString()
      : null,
    redeemed_invite: redeemedInvite,
  };
}

/**
 * 校验邀请码是否有效（只读校验，不消耗使用次数）
 */
export async function checkInviteCode(code: string): Promise<InviteCodeCheckResult> {
  if (!code || code.trim().length === 0) {
    return { valid: false, message: '邀请码不能为空' };
  }

  const inviteCode = await inviteCodeRepository.findByCode(code.trim());

  if (!inviteCode) {
    return { valid: false, message: '邀请码无效或已失效' };
  }

  if (!inviteCode.is_active) {
    return { valid: false, message: '邀请码已失效' };
  }

  if (inviteCode.expires_at && new Date(inviteCode.expires_at) < new Date()) {
    return { valid: false, message: '邀请码已过期' };
  }

  const maxUses = getEffectiveMaxUses(inviteCode);
  const usedCount = await getEffectiveUsedCount(inviteCode);

  if (maxUses !== -1 && usedCount >= maxUses) {
    return {
      valid: false,
      message: inviteCode.created_by
        ? `该好友本周邀请名额（${FRIEND_INVITE_WEEKLY_LIMIT} 位）已满`
        : '邀请码已被使用完毕',
    };
  }

  return {
    valid: true,
    message: inviteCode.created_by
      ? `邀请码有效，完成建档后双方各得 ${FRIEND_INVITE_REWARD_POINTS} 筹`
      : '欢迎加入知之',
  };
}

/**
 * 获取有效邀请码实体（用于注册流程关联）
 */
export async function getValidInviteCode(code: string): Promise<InviteCode> {
  const result = await checkInviteCode(code);
  if (!result.valid) {
    throw new ValidationError(result.message);
  }

  const inviteCode = await inviteCodeRepository.findByCode(code.trim());
  return inviteCode!;
}

/**
 * 获取用户当周专属邀请码（不存在则按香港自然周自动创建，上限每周 2 位）
 */
export async function getUserInviteCode(userId: string): Promise<InviteCode> {
  const { start, nextReset } = getHongKongWeekWindow();
  const periodStart = toDatabaseIso(start);
  const periodEnd = toDatabaseIso(nextReset);

  const existing = await inviteCodeRepository.findByCreatorAndPeriod(userId, periodStart);
  if (existing) {
    return existing;
  }

  try {
    return await inviteCodeRepository.createForUser(userId, periodStart, periodEnd);
  } catch (error) {
    const raced = await inviteCodeRepository.findByCreatorAndPeriod(userId, periodStart);
    if (raced) {
      return raced;
    }
    throw error;
  }
}

/**
 * 注册后 7 天内补填好友邀请码（若已完成本人八字建档则即时发放双方 +30 点）
 */
export async function redeemFriendInviteCode(
  userId: string,
  rawCode: unknown,
): Promise<RedeemFriendInviteResult> {
  const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
  if (!code) {
    throw new ValidationError('请输入好友邀请码');
  }

  const rpcResult = await inviteCodeRepository.redeemFriendInviteCode(userId, code);
  const message = rpcResult.reward_status === 'granted'
    ? `邀请码绑定成功，双方各获 ${rpcResult.invitee_reward_points} 知之筹`
    : `邀请码已绑定，完成首次本人命盘建档后双方各获 ${rpcResult.invitee_reward_points} 知之筹`;

  return {
    ...rpcResult,
    message,
  };
}

/**
 * 本人八字档案创建成功后触发邀请奖励结算（数据库触发器幂等双保险）
 */
export async function settleReferralRewardOnOwnerProfileCreated(userId: string): Promise<void> {
  await inviteCodeRepository.settleReferralRewardForInvitee(userId);
}

/**
 * 获取用户的邀请记录列表
 */
export async function getUserInvitations(userId: string): Promise<InvitationRecord[]> {
  const codes = await inviteCodeRepository.findByCreator(userId);
  if (codes.length === 0) {
    return [];
  }

  const allUsages: InvitationRecord[] = [];
  const invitedUserIds = new Set<string>();
  for (const code of codes) {
    const usages = await inviteCodeRepository.findUsagesByCode(code.id);
    for (const usage of usages) {
      invitedUserIds.add(usage.used_by_user_id);
      const rewardStatus: ReferralRewardStatus = usage.reward_status ?? 'not_applicable';
      const inviterRewardPoints = typeof usage.inviter_reward_points === 'number'
        ? usage.inviter_reward_points
        : (rewardStatus === 'granted' || rewardStatus === 'pending_profile' ? FRIEND_INVITE_REWARD_POINTS : 0);
      allUsages.push({
        id: usage.id,
        invite_code: code.code,
        inviter_user_id: userId,
        invited_user_id: usage.used_by_user_id,
        invited_at: usage.used_at,
        created_at: usage.used_at,
        email: null,
        display_name: null,
        reward_status: rewardStatus,
        inviter_reward_points: inviterRewardPoints,
        reward_granted_at: usage.reward_granted_at ?? null,
      });
    }
  }

  const invitedUsers = await userRepository.findByIds(Array.from(invitedUserIds));
  const usersById = new Map(invitedUsers.map((user) => [user.id, user]));
  for (const record of allUsages) {
    const invitedUser = usersById.get(record.invited_user_id);
    if (invitedUser) {
      record.email = invitedUser.email;
      record.display_name = invitedUser.display_name ?? null;
    }
  }

  allUsages.sort((a, b) => new Date(b.invited_at).getTime() - new Date(a.invited_at).getTime());
  return allUsages;
}

export interface InvitationRecord {
  id: string;
  invite_code: string;
  inviter_user_id: string;
  invited_user_id: string;
  invited_at: string;
  created_at: string;
  email: string | null;
  display_name: string | null;
  reward_status: ReferralRewardStatus;
  inviter_reward_points: number;
  reward_granted_at: string | null;
}
