import { ContentAccess } from '../src/models/ContentAccess';
export function accessFixture(userId: string, member = true): ContentAccess {
  const quota = (limit: number) => ({ limit, used: 0, reserved: 0, remaining: limit });
  return { user_id: userId, policy_version: 'base_membership_v1', plan: member ? 'member' : 'free',
    checked_at: '2026-09-29T03:00:00.000Z', member_until: member ? '2027-01-01T00:00:00.000Z' : null,
    home_reading_count: member ? 5 : 3, home_follow_ups_enabled: member,
    product_day: '2026-09-29', reset_at: '2026-09-30T02:30:00.000Z',
    large: quota(member ? 5 : 1), medium: quota(member ? 10 : 2) };
}
