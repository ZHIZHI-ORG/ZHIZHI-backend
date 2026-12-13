/**
 * 邀请码数据访问层（Repository）
 * 对应数据库表：invite_codes / invite_usages
 *
 * 职责：
 *   只负责与数据库的交互（CRUD），不包含业务逻辑。
 *   业务逻辑（如"是否有效"的判断）统一放在 inviteCodeService 中。
 */
import { supabase } from '../supabase';
import { InviteCode, InviteUsage, ReferralRewardStatus } from '../../models/InviteCode';
import { AppError, ErrorCode, ServiceUnavailableError, ValidationError } from '../../utils/errors';

export class InviteCodeRepository {
  private codesTable = 'invite_codes';
  private usagesTable = 'invite_usages';

  // ─────────────────────────────────────────────
  // invite_codes 表操作
  // ─────────────────────────────────────────────

  /**
   * 根据码字符串查找邀请码
   * 注意：此处不做有效性过滤，由 Service 层判断（分离关注点）
   *
   * @param code - 邀请码字符串，如 "ZHIZHI2026"
   * @returns InviteCode | null
   */
  async findByCode(code: string): Promise<InviteCode | null> {
    const { data, error } = await supabase
      .from(this.codesTable)
      .select('*')
      .eq('code', code.toUpperCase()) // 统一转大写，避免大小写导致查不到
      .single();

    if (error || !data) {
      return null;
    }

    return data as InviteCode;
  }

  /**
   * 根据创建者用户 ID 查询该用户生成的所有邀请码
   * 用于"我的邀请码"页面展示
   *
   * @param userId - 创建者的 user.id
   * @returns InviteCode[]
   */
  async findByCreator(userId: string): Promise<InviteCode[]> {
    const { data, error } = await supabase
      .from(this.codesTable)
      .select('*')
      .eq('created_by', userId)
      .order('created_at', { ascending: false });

    if (error || !data) {
      return [];
    }

    return data as InviteCode[];
  }

  /**
   * 查询用户在某个邀请周期内的唯一邀请码。
   *
   * period_start 由业务层按香港时间自然周计算，数据库只负责精确匹配。
   */
  async findByCreatorAndPeriod(userId: string, periodStart: string): Promise<InviteCode | null> {
    const { data, error } = await supabase
      .from(this.codesTable)
      .select('*')
      .eq('created_by', userId)
      .eq('period_start', periodStart)
      .eq('is_active', true)
      .single();

    if (error || !data) {
      return null;
    }

    return data as InviteCode;
  }

  /**
   * 查询某用户是否已有邀请记录（防止重复关联）
   *
   * @param userId - user.id
   * @returns boolean
   */
  async hasUsageByUser(userId: string): Promise<boolean> {
    const usage = await this.findUsageByUser(userId);
    return !!usage;
  }

  /**
   * 查询某用户的被邀请记录（含邀请码元数据）
   */
  async findUsageByUser(userId: string): Promise<InviteUsage | null> {
    const { data, error } = await supabase
      .from(this.usagesTable)
      .select('*')
      .eq('used_by_user_id', userId)
      .maybeSingle();

    if (error || !data) {
      return null;
    }

    return data as InviteUsage;
  }

  async findById(id: string): Promise<InviteCode | null> {
    const { data, error } = await supabase
      .from(this.codesTable)
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error || !data) {
      return null;
    }

    return data as InviteCode;
  }

  /**
   * 查询某邀请码的所有使用记录
   * 用于"我邀请的好友列表"功能
   *
   * @param codeId - invite_codes.id
   * @returns InviteUsage[]
   */
  async findUsagesByCode(codeId: string): Promise<InviteUsage[]> {
    const { data, error } = await supabase
      .from(this.usagesTable)
      .select('*')
      .eq('invite_code_id', codeId)
      .order('used_at', { ascending: false });

    if (error || !data) {
      return [];
    }

    return data as InviteUsage[];
  }

  async countUsagesByCodeSince(codeId: string, since: string): Promise<number> {
    const { count, error } = await supabase
      .from(this.usagesTable)
      .select('*', { count: 'exact', head: true })
      .eq('invite_code_id', codeId)
      .gte('used_at', since);

    if (error) {
      console.error('统计邀请码周期用量失败:', error.message);
      return 0;
    }

    return count || 0;
  }

  /**
   * 为用户创建专属邀请码
   * 码格式：ZZ + 随机6位大写字母+数字，如 "ZZAB12CD"
   *
   * @param userId - 码的创建者 user.id
   * @returns InviteCode
   */
  async createForUser(userId: string, periodStart: string, periodEnd: string): Promise<InviteCode> {
    // 生成唯一邀请码（带重试机制）
    let code = '';
    let attempts = 0;
    while (attempts < 5) {
      code = 'ZZ' + Math.random().toString(36).substring(2, 8).toUpperCase();
      const existing = await this.findByCode(code);
      if (!existing) break;
      attempts++;
    }

    const { data, error } = await supabase
      .from(this.codesTable)
      .insert({
        code,
        created_by: userId,
        max_uses: 2,
        is_active: true,
        expires_at: periodEnd,
        period_start: periodStart,
        period_end: periodEnd,
        note: '用户生成的好友邀请码，每周2次',
      })
      .select()
      .single();

    if (error) {
      throw new Error(`创建用户邀请码失败: ${error.message}`);
    }

    return data as InviteCode;
  }

  async redeemFriendInviteCode(userId: string, code: string): Promise<{
    redeemed: boolean;
    usage_id: string;
    invite_code: string;
    inviter_user_id: string;
    reward_status: ReferralRewardStatus;
    inviter_reward_points: number;
    invitee_reward_points: number;
    balance: number;
    available_balance: number;
  }> {
    const { data, error } = await supabase.rpc('redeem_friend_invite_code', {
      p_user_id: userId,
      p_code: code,
    });

    if (error) {
      const msg = String(error.message || '');
      if (error.code === '23505' || msg.includes('INVITE_ALREADY_REDEEMED')) {
        throw new AppError('您已绑定过好友邀请码，每个账号仅限绑定一次', ErrorCode.INVITE_ALREADY_REDEEMED, 409);
      }
      if (msg.includes('INVITE_REDEEM_WINDOW_EXPIRED')) {
        throw new ValidationError('仅支持新注册 7 天内的账号补填好友邀请码');
      }
      if (msg.includes('SELF_INVITE_FORBIDDEN')) {
        throw new ValidationError('不能填写自己的邀请码');
      }
      if (msg.includes('MUTUAL_INVITE_FORBIDDEN')) {
        throw new ValidationError('不能与已受您邀请的好友互相填写邀请码');
      }
      if (msg.includes('INVITE_WEEKLY_LIMIT_REACHED')) {
        throw new ValidationError('该好友本周邀请名额（2 位）已满');
      }
      if (msg.includes('INVITE_CODE_EXPIRED')) {
        throw new ValidationError('该邀请码已过期，请让好友分享本周最新邀请码');
      }
      if (error.code === '22023' || msg.includes('INVALID_FRIEND_INVITE_CODE')) {
        throw new ValidationError('好友邀请码无效或已失效');
      }
      throw new ServiceUnavailableError('邀请码绑定暂时不可用，请稍后重试');
    }

    return data as {
      redeemed: boolean;
      usage_id: string;
      invite_code: string;
      inviter_user_id: string;
      reward_status: ReferralRewardStatus;
      inviter_reward_points: number;
      invitee_reward_points: number;
      balance: number;
      available_balance: number;
    };
  }

  async settleReferralRewardForInvitee(inviteeUserId: string): Promise<void> {
    const { error } = await supabase.rpc('settle_referral_reward_for_invitee', {
      p_invitee_user_id: inviteeUserId,
    });
    if (error) {
      console.warn('[Referral] settle_referral_reward_for_invitee RPC warning:', error.message);
    }
  }
}

// 导出单例，整个应用共用一个实例
export const inviteCodeRepository = new InviteCodeRepository();
