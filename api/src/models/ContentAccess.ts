export interface ContentQuota {
  limit: number;
  used: number;
  reserved: number;
  remaining: number;
  window?: '7d' | '30d';
}

export interface ContentAccessCredits {
  balance: number;
  reserved_balance: number;
  available_balance: number;
  refund_debt: number;
  member_discount_rate: number;
}

export interface ContentAccess {
  user_id: string;
  policy_version: 'base_membership_v1' | 'base_membership_v2';
  plan: 'free' | 'member';
  checked_at: string;
  member_until: string | null;
  home_reading_count: 3 | 5;
  home_follow_ups_enabled: boolean;
  monthly_fortune_enabled?: boolean;
  synastry_free_partner_limit?: number;
  synastry_free_follow_up_limit?: number;
  synastry_unlimited_enabled?: boolean;
  product_day: string;
  reset_at: string;
  large: ContentQuota;
  medium: ContentQuota;
  credits?: ContentAccessCredits;
  quotas_v2?: Record<string, any>;
}
