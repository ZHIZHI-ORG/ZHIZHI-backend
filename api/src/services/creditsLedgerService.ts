import { commerceRepository } from '../database/repositories/CommerceRepository';
import { AppError, ErrorCode, ValidationError } from '../utils/errors';

export type CreditSku =
  | 'large_cover_batch'
  | 'medium_cover_batch'
  | 'large_detail'
  | 'medium_detail'
  | 'large_follow_up'
  | 'monthly_fortune'
  | 'synastry_full_5'
  | 'synastry_backfill_3_to_5'
  | 'synastry_follow_up';

export interface CreditSkuPrice {
  readonly base: number;
  readonly member: number;
}

/**
 * Explicit integer SKU pricing table (Member = 85% / 15% off).
 * Never compute via runtime floats so client & server always agree to the exact credit.
 */
export const CREDIT_SKU_PRICES: Record<CreditSku, CreditSkuPrice> = {
  large_cover_batch: { base: 15, member: 13 },
  medium_cover_batch: { base: 15, member: 13 },
  large_detail: { base: 20, member: 17 },
  medium_detail: { base: 10, member: 8 },
  large_follow_up: { base: 20, member: 17 },
  monthly_fortune: { base: 100, member: 85 },
  synastry_full_5: { base: 120, member: 102 },
  synastry_backfill_3_to_5: { base: 80, member: 68 },
  synastry_follow_up: { base: 20, member: 17 },
};

export interface CreditOfferDTO {
  sku: CreditSku;
  cost: number;
  base_cost: number;
  member_cost: number;
  is_member_price: boolean;
  available_balance: number;
  can_afford: boolean;
}

export interface CreditReservation {
  reservation_id: string;
  status: 'reserved' | 'committed' | 'released' | 'expired';
  amount: number;
  sku: CreditSku;
  idempotent: boolean;
  balance: number;
  reserved_balance: number;
  available_balance: number;
  ledger_entry_id: string | null;
}

export function getCreditCost(sku: CreditSku, isMember: boolean): number {
  const entry = CREDIT_SKU_PRICES[sku];
  return isMember ? entry.member : entry.base;
}

export function buildCreditOffer(
  sku: CreditSku,
  isMember: boolean,
  availableBalance: number,
): CreditOfferDTO {
  const entry = CREDIT_SKU_PRICES[sku];
  const cost = isMember ? entry.member : entry.base;
  return {
    sku,
    cost,
    base_cost: entry.base,
    member_cost: entry.member,
    is_member_price: isMember,
    available_balance: availableBalance,
    can_afford: availableBalance >= cost,
  };
}

export class InsufficientCreditsError extends AppError {
  readonly sku: CreditSku;
  readonly requiredCredits: number;
  readonly availableCredits: number;

  constructor(sku: CreditSku, requiredCredits: number, availableCredits: number) {
    super(
      `知之筹不足：本次需要 ${requiredCredits} 筹，当前可用 ${availableCredits} 筹`,
      ErrorCode.INSUFFICIENT_CREDITS,
      402,
      {
        sku,
        required_credits: requiredCredits,
        available_credits: availableCredits,
      },
    );
    this.sku = sku;
    this.requiredCredits = requiredCredits;
    this.availableCredits = availableCredits;
  }
}

export class PointsRefundDebtError extends AppError {
  constructor() {
    super(
      '账号存在未清偿的退款知之筹差额，请先补足后再继续使用知之筹消费',
      ErrorCode.POINTS_REFUND_DEBT,
      402,
    );
  }
}

export async function reserveCreditsForSku(input: {
  userId: string;
  sku: CreditSku;
  isMember: boolean;
  idempotencyKey: string;
  ttlSeconds?: number;
  metadata?: Record<string, unknown>;
}): Promise<CreditReservation> {
  const key = input.idempotencyKey?.trim();
  if (!key) {
    throw new ValidationError('使用知之筹支付时必须提供 idempotency_key');
  }
  const amount = getCreditCost(input.sku, input.isMember);
  try {
    return await commerceRepository.reservePoints({
      userId: input.userId,
      idempotencyKey: key,
      sku: input.sku,
      amount,
      ttlSeconds: input.ttlSeconds ?? 300,
      metadata: {
        ...(input.metadata ?? {}),
        is_member_price: input.isMember,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('POINTS_REFUND_DEBT')) {
      throw new PointsRefundDebtError();
    }
    if (message.includes('INSUFFICIENT_POINTS')) {
      const bal = await commerceRepository.getPointsBalance(input.userId);
      throw new InsufficientCreditsError(input.sku, amount, bal.available_balance);
    }
    throw error;
  }
}

export async function commitCreditsReservation(input: {
  userId: string;
  reservationId: string;
  source: string;
  sourceId?: string | null;
}) {
  return commerceRepository.commitPointsReservation(input);
}

export async function releaseCreditsReservation(input: {
  userId: string;
  reservationId: string;
  reason?: string;
}) {
  return commerceRepository.releasePointsReservation(input);
}

export async function reapExpiredCreditsReservations(limit = 100): Promise<number> {
  return commerceRepository.reapExpiredReservations(limit);
}

/**
 * Two-phase atomic wrapper:
 * 1. Reserve credits under caller's idempotencyKey.
 * 2. Run work(reservation).
 * 3. Commit ONLY when shouldCommit(result) returns true; otherwise release immediately.
 */
export async function withReservedCredits<T>(input: {
  userId: string;
  sku: CreditSku;
  isMember: boolean;
  idempotencyKey: string;
  source: string;
  ttlSeconds?: number;
  metadata?: Record<string, unknown>;
  work: (reservation: CreditReservation) => Promise<T>;
  shouldCommit: (result: T) => boolean;
  resolveSourceId?: (result: T) => string | null;
}): Promise<{ result: T; reservation: CreditReservation; committed: boolean }> {
  const reservation = await reserveCreditsForSku({
    userId: input.userId,
    sku: input.sku,
    isMember: input.isMember,
    idempotencyKey: input.idempotencyKey,
    ttlSeconds: input.ttlSeconds,
    metadata: input.metadata,
  });

  if (reservation.status === 'committed') {
    const result = await input.work(reservation);
    return { result, reservation, committed: true };
  }

  let committed = false;
  try {
    const result = await input.work(reservation);
    if (input.shouldCommit(result)) {
      await commitCreditsReservation({
        userId: input.userId,
        reservationId: reservation.reservation_id,
        source: input.source,
        sourceId: input.resolveSourceId ? input.resolveSourceId(result) : null,
      });
      committed = true;
    } else {
      await releaseCreditsReservation({
        userId: input.userId,
        reservationId: reservation.reservation_id,
        reason: 'no_billable_output',
      }).catch((err) => {
        console.warn('[CreditsLedger] Failed to release reservation on non-billable outcome:', err);
      });
    }
    return { result, reservation, committed };
  } catch (error) {
    if (!committed) {
      await releaseCreditsReservation({
        userId: input.userId,
        reservationId: reservation.reservation_id,
        reason: error instanceof Error ? error.message.slice(0, 120) : 'execution_error',
      }).catch((releaseErr) => {
        console.warn('[CreditsLedger] Failed to release reservation after error:', releaseErr);
      });
    }
    throw error;
  }
}
