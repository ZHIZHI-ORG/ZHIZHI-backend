import { supabase } from '../supabase';
import {
  CommerceAccount,
  CommerceMembership,
  CommercePointsLedgerItem,
  CommerceTransaction,
  CommerceTransactionProcessInput,
  CommerceTransactionProcessResult,
} from '../../models/Commerce';

export class CommerceRepository {
  async findAccountByUser(userId: string): Promise<CommerceAccount | null> {
    const { data, error } = await supabase
      .from('commerce_accounts')
      .select('*')
      .eq('user_id', userId)
      .single();

    if (error || !data) return null;
    return data as CommerceAccount;
  }

  async findAccountByToken(appAccountToken: string): Promise<CommerceAccount | null> {
    const { data, error } = await supabase
      .from('commerce_accounts')
      .select('*')
      .eq('app_account_token', appAccountToken)
      .single();

    if (error || !data) return null;
    return data as CommerceAccount;
  }

  async upsertAccountToken(userId: string, appAccountToken: string): Promise<CommerceAccount> {
    const { data, error } = await supabase
      .from('commerce_accounts')
      .upsert({
        user_id: userId,
        app_account_token: appAccountToken,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_id' })
      .select()
      .single();

    if (error) {
      throw new Error(`保存 App Account Token 失败: ${error.message}`);
    }

    return data as CommerceAccount;
  }

  async findTransactionById(transactionId: string): Promise<CommerceTransaction | null> {
    const { data, error } = await supabase
      .from('commerce_transactions')
      .select('*')
      .eq('transaction_id', transactionId)
      .single();

    if (error || !data) return null;
    return data as CommerceTransaction;
  }

  async findTransactionByOriginalId(originalTransactionId: string): Promise<CommerceTransaction | null> {
    const { data, error } = await supabase
      .from('commerce_transactions')
      .select('*')
      .eq('original_transaction_id', originalTransactionId)
      .order('purchase_date', { ascending: false })
      .limit(1)
      .single();

    if (error || !data) return null;
    return data as CommerceTransaction;
  }

  async createTransaction(input: Omit<CommerceTransaction, 'processed_at' | 'created_at'>): Promise<CommerceTransaction> {
    const { data, error } = await supabase
      .from('commerce_transactions')
      .insert(input)
      .select()
      .single();

    if (error) {
      throw new Error(`保存交易失败: ${error.message}`);
    }

    return data as CommerceTransaction;
  }

  async processTransaction(input: CommerceTransactionProcessInput): Promise<CommerceTransactionProcessResult> {
    const { data, error } = await supabase.rpc('process_commerce_transaction', {
      p_user_id: input.user_id,
      p_transaction_id: input.transaction_id,
      p_original_transaction_id: input.original_transaction_id,
      p_product_id: input.product_id,
      p_product_type: input.product_type,
      p_app_account_token: input.app_account_token,
      p_purchase_date: input.purchase_date,
      p_environment: input.environment,
      p_signed_transaction_info: input.signed_transaction_info,
      p_verification_source: input.verification_source,
      p_raw_payload: input.raw_payload,
      p_membership_status: input.membership_status,
      p_membership_tier: input.membership_tier,
      p_expires_at: input.expires_at,
      p_revoked_at: input.revoked_at,
      p_will_auto_renew: input.will_auto_renew,
      p_grace_period_expires_at: input.grace_period_expires_at,
      p_points_delta: input.points_delta,
    });

    if (error) {
      throw new Error(`原子处理商业交易失败: ${error.message}`);
    }

    if (!data || typeof data !== 'object') {
      throw new Error('原子处理商业交易失败: 数据库未返回处理结果');
    }

    return data as CommerceTransactionProcessResult;
  }

  async getLatestMembership(userId: string): Promise<CommerceMembership | null> {
    const { data, error } = await supabase
      .from('commerce_memberships')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) throw new Error('读取会员状态失败');
    if (!data) return null;
    return data as CommerceMembership;
  }

  async upsertMembership(input: Omit<CommerceMembership, 'created_at' | 'updated_at'>): Promise<CommerceMembership> {
    const { data, error } = await supabase
      .from('commerce_memberships')
      .upsert({
        ...input,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_id' })
      .select()
      .single();

    if (error) {
      throw new Error(`保存会员权益失败: ${error.message}`);
    }

    return data as CommerceMembership;
  }

  async getPointsBalance(userId: string): Promise<{
    balance: number;
    reserved_balance: number;
    available_balance: number;
    refund_debt: number;
    updated_at: string | null;
  }> {
    const [{ data, error }, { data: debtRow }] = await Promise.all([
      supabase
        .from('commerce_points_balances')
        .select('balance, reserved_balance, updated_at')
        .eq('user_id', userId)
        .maybeSingle(),
      supabase
        .from('commerce_points_refund_debts')
        .select('points_owed')
        .eq('user_id', userId)
        .maybeSingle(),
    ]);

    const refundDebt = Number(debtRow?.points_owed || 0);
    if (error || !data) {
      return {
        balance: 0,
        reserved_balance: 0,
        available_balance: 0,
        refund_debt: refundDebt,
        updated_at: null,
      };
    }

    const balance = Number(data.balance || 0);
    const reservedBalance = Number((data as any).reserved_balance || 0);
    return {
      balance,
      reserved_balance: reservedBalance,
      available_balance: Math.max(0, balance - reservedBalance),
      refund_debt: refundDebt,
      updated_at: data.updated_at || null,
    };
  }

  async reservePoints(input: {
    userId: string;
    idempotencyKey: string;
    sku: string;
    amount: number;
    ttlSeconds?: number;
    metadata?: Record<string, unknown>;
  }): Promise<any> {
    const { data, error } = await supabase.rpc('reserve_commerce_points', {
      p_user_id: input.userId,
      p_idempotency_key: input.idempotencyKey,
      p_sku: input.sku,
      p_amount: input.amount,
      p_ttl_seconds: input.ttlSeconds ?? 300,
      p_metadata: input.metadata ?? {},
    });
    if (error) {
      throw new Error(`预扣点数失败: ${error.message}`);
    }
    return data;
  }

  async commitPointsReservation(input: {
    userId: string;
    reservationId: string;
    source: string;
    sourceId?: string | null;
  }): Promise<any> {
    const { data, error } = await supabase.rpc('commit_commerce_points_reservation', {
      p_user_id: input.userId,
      p_reservation_id: input.reservationId,
      p_source: input.source,
      p_source_id: input.sourceId ?? null,
    });
    if (error) {
      throw new Error(`结算点数预扣失败: ${error.message}`);
    }
    return data;
  }

  async releasePointsReservation(input: {
    userId: string;
    reservationId: string;
    reason?: string;
  }): Promise<any> {
    const { data, error } = await supabase.rpc('release_commerce_points_reservation', {
      p_user_id: input.userId,
      p_reservation_id: input.reservationId,
      p_reason: input.reason ?? 'generation_failed',
    });
    if (error) {
      throw new Error(`释放点数预扣失败: ${error.message}`);
    }
    return data;
  }

  async reapExpiredReservations(limit = 100): Promise<number> {
    const { data, error } = await supabase.rpc('reap_expired_commerce_reservations', {
      p_limit: limit,
    });
    if (error) {
      throw new Error(`清理过期点数预扣失败: ${error.message}`);
    }
    return Number(data || 0);
  }

  async computeTransactionConsumptionMilliunits(userId: string, transactionId: string): Promise<number> {
    const { data, error } = await supabase.rpc('compute_transaction_consumption_milliunits', {
      p_user_id: userId,
      p_transaction_id: transactionId,
    });
    if (error) {
      throw new Error(`计算交易消耗比例失败: ${error.message}`);
    }
    return Number(data || 0);
  }

  async logAppleConsumption(entry: {
    user_id: string | null;
    transaction_id: string;
    notification_uuid: string | null;
    environment: string;
    consumption_milliunits: number;
    request_payload: Record<string, unknown>;
    status: 'sent' | 'skipped' | 'failed';
    error_message?: string | null;
  }): Promise<void> {
    const { error } = await supabase
      .from('commerce_apple_consumption_logs')
      .insert({
        ...entry,
        error_message: entry.error_message ?? null,
      });
    if (error) {
      console.warn('[CommerceRepository] Failed to write apple consumption log:', error.message);
    }
  }

  async applyPointsDelta(input: {
    userId: string;
    type: 'purchase' | 'consume' | 'refund' | 'adjustment' | 'welcome_grant' | 'referral_grant';
    delta: number;
    source: string;
    sourceId?: string | null;
    idempotencyKey: string;
    metadata?: Record<string, any>;
  }): Promise<CommercePointsLedgerItem> {
    const { data, error } = await supabase.rpc('apply_commerce_points_delta', {
      p_user_id: input.userId,
      p_type: input.type,
      p_delta: input.delta,
      p_source: input.source,
      p_source_id: input.sourceId || null,
      p_idempotency_key: input.idempotencyKey,
      p_metadata: input.metadata || {},
    });

    if (error) {
      throw new Error(`更新积分账本失败: ${error.message}`);
    }

    return data as CommercePointsLedgerItem;
  }

  async listPointsLedger(
    userId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: CommercePointsLedgerItem[]; total: number }> {
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;
    const { data, error, count } = await supabase
      .from('commerce_points_ledger')
      .select('*', { count: 'exact' })
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .range(from, to);

    if (error) {
      throw new Error(`查询积分账本失败: ${error.message}`);
    }

    return {
      items: (data || []) as CommercePointsLedgerItem[],
      total: count || 0,
    };
  }
}

export const commerceRepository = new CommerceRepository();
