const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || 'test-service-key';

const inviteCodeService = require('../src/services/inviteCodeService');
const { inviteCodeRepository } = require('../src/database/repositories/InviteCodeRepository');
const { userRepository } = require('../src/database/repositories/UserRepository');

type AsyncFn = (...args: any[]) => Promise<any>;

const originalInviteMethods: Record<string, AsyncFn> = {
  findByCode: inviteCodeRepository.findByCode.bind(inviteCodeRepository),
  findById: inviteCodeRepository.findById.bind(inviteCodeRepository),
  findByCreator: inviteCodeRepository.findByCreator.bind(inviteCodeRepository),
  findByCreatorAndPeriod: inviteCodeRepository.findByCreatorAndPeriod.bind(inviteCodeRepository),
  createForUser: inviteCodeRepository.createForUser.bind(inviteCodeRepository),
  findUsageByUser: inviteCodeRepository.findUsageByUser.bind(inviteCodeRepository),
  findUsagesByCode: inviteCodeRepository.findUsagesByCode.bind(inviteCodeRepository),
  countUsagesByCodeSince: inviteCodeRepository.countUsagesByCodeSince.bind(inviteCodeRepository),
  redeemFriendInviteCode: inviteCodeRepository.redeemFriendInviteCode.bind(inviteCodeRepository),
};

const originalUserMethods: Record<string, AsyncFn> = {
  findByIds: userRepository.findByIds.bind(userRepository),
};

function restoreMocks(): void {
  for (const [name, fn] of Object.entries(originalInviteMethods)) {
    inviteCodeRepository[name] = fn;
  }
  for (const [name, fn] of Object.entries(originalUserMethods)) {
    userRepository[name] = fn;
  }
}

function sampleInvite(overrides: Record<string, any> = {}) {
  return {
    id: 'invite-1',
    code: 'ZZABC123',
    created_by: 'user-1',
    used_count: 0,
    max_uses: 2,
    is_active: true,
    expires_at: '2099-01-01T00:00:00.000Z',
    period_start: '2026-05-10T16:00:00.000Z',
    period_end: '2026-05-17T16:00:00.000Z',
    note: null,
    created_at: '2026-05-14T00:00:00.000Z',
    ...overrides,
  };
}

async function run(name: string, fn: () => Promise<void>): Promise<void> {
  restoreMocks();
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (error) {
    console.error(`✗ ${name}`);
    throw error;
  } finally {
    restoreMocks();
  }
}

async function main(): Promise<void> {
  await run('current week invite code is reused instead of creating duplicates', async () => {
    let createCalls = 0;
    let capturedPeriodStart = '';
    inviteCodeRepository.findByCreatorAndPeriod = async (_userId: string, periodStart: string) => {
      capturedPeriodStart = periodStart;
      return sampleInvite({ period_start: periodStart });
    };
    inviteCodeRepository.createForUser = async () => {
      createCalls += 1;
      return sampleInvite();
    };

    const invite = await inviteCodeService.getUserInviteCode('user-1');

    assert.equal(invite.code, 'ZZABC123');
    assert.match(capturedPeriodStart, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(createCalls, 0);
  });

  await run('missing current week invite creates exactly one period-owned code', async () => {
    let captured: any;
    inviteCodeRepository.findByCreatorAndPeriod = async () => null;
    inviteCodeRepository.createForUser = async (userId: string, periodStart: string, periodEnd: string) => {
      captured = { userId, periodStart, periodEnd };
      return sampleInvite({ created_by: userId, period_start: periodStart, period_end: periodEnd, expires_at: periodEnd });
    };

    const invite = await inviteCodeService.getUserInviteCode('user-1');

    assert.equal(captured.userId, 'user-1');
    assert.ok(Date.parse(captured.periodEnd) > Date.parse(captured.periodStart));
    assert.equal(invite.expires_at, captured.periodEnd);
  });

  await run('concurrent current week creation falls back to the winning code', async () => {
    let reads = 0;
    inviteCodeRepository.findByCreatorAndPeriod = async () => {
      reads += 1;
      return reads === 1 ? null : sampleInvite({ code: 'ZZWINNER' });
    };
    inviteCodeRepository.createForUser = async () => {
      throw new Error('duplicate key value violates unique constraint');
    };

    const invite = await inviteCodeService.getUserInviteCode('user-1');

    assert.equal(invite.code, 'ZZWINNER');
  });

  await run('quota contract enforces 2/week cap even on legacy max_uses=5 rows and exposes +30/+30 reward points', async () => {
    inviteCodeRepository.countUsagesByCodeSince = async (codeId: string, since: string) => {
      assert.equal(codeId, 'invite-1');
      assert.match(since, /^\d{4}-\d{2}-\d{2}T/);
      return 1;
    };

    const quota = await inviteCodeService.buildInviteQuotaContract(sampleInvite({ max_uses: 5 }));

    assert.equal(quota.used_count, 1);
    assert.equal(quota.max_uses, 2);
    assert.equal(quota.remaining_count, 1);
    assert.equal(quota.inviter_reward_points, 30);
    assert.equal(quota.invitee_reward_points, 30);
    assert.equal(quota.reset_policy, 'weekly');
    assert.match(quota.reset_at, /\+08:00$/);
  });

  await run('viewer context calculates total earned points and 7-day post-signup redeem eligibility', async () => {
    const now = new Date('2026-12-09T08:00:00.000Z');
    inviteCodeRepository.countUsagesByCodeSince = async () => 1;
    inviteCodeRepository.findByCreator = async () => [sampleInvite()];
    inviteCodeRepository.findUsagesByCode = async () => [
      {
        id: 'usage-1',
        invite_code_id: 'invite-1',
        used_by_user_id: 'user-2',
        used_at: '2026-12-08T10:00:00.000Z',
        reward_status: 'granted',
        inviter_reward_points: 30,
      },
      {
        id: 'usage-2',
        invite_code_id: 'invite-1',
        used_by_user_id: 'user-3',
        used_at: '2026-12-09T07:00:00.000Z',
        reward_status: 'pending_profile',
        inviter_reward_points: 30,
      },
    ];
    inviteCodeRepository.findUsageByUser = async () => null;
    userRepository.findByIds = async () => [
      { id: 'user-2', email: 'u2@example.com', display_name: '阿青' },
      { id: 'user-3', email: 'u3@example.com', display_name: '子墨' },
    ];

    const newViewerQuota = await inviteCodeService.buildInviteQuotaContract(
      sampleInvite(),
      { id: 'user-1', created_at: '2026-12-05T08:00:00.000Z' },
      now,
    );
    assert.equal(newViewerQuota.total_invited_count, 2);
    assert.equal(newViewerQuota.total_earned_points, 30);
    assert.equal(newViewerQuota.can_redeem_invite_code, true);
    assert.equal(newViewerQuota.redeem_deadline_at, '2026-12-12T08:00:00.000Z');
    assert.equal(newViewerQuota.redeemed_invite, null);

    const oldViewerQuota = await inviteCodeService.buildInviteQuotaContract(
      sampleInvite(),
      { id: 'user-1', created_at: '2026-11-20T08:00:00.000Z' },
      now,
    );
    assert.equal(oldViewerQuota.can_redeem_invite_code, false);
  });

  await run('checkInviteCode rejects friend code once 2 weekly uses are reached', async () => {
    inviteCodeRepository.findByCode = async () => sampleInvite({ max_uses: 5 });
    inviteCodeRepository.countUsagesByCodeSince = async () => 2;

    const result = await inviteCodeService.checkInviteCode('ZZABC123');
    assert.equal(result.valid, false);
    assert.match(result.message, /2 位/);
  });

  await run('redeemFriendInviteCode normalizes input and reports immediate dual 30-point grant', async () => {
    let redeemedArgs: any = null;
    inviteCodeRepository.redeemFriendInviteCode = async (userId: string, code: string) => {
      redeemedArgs = { userId, code };
      return {
        redeemed: true,
        usage_id: 'usage-99',
        invite_code: code,
        inviter_user_id: 'inviter-1',
        reward_status: 'granted',
        inviter_reward_points: 30,
        invitee_reward_points: 30,
        balance: 30,
        available_balance: 30,
      };
    };

    const res = await inviteCodeService.redeemFriendInviteCode('invitee-1', ' zzabc123 ');
    assert.deepEqual(redeemedArgs, { userId: 'invitee-1', code: 'ZZABC123' });
    assert.equal(res.reward_status, 'granted');
    assert.equal(res.available_balance, 30);
    assert.equal(res.inviter_reward_points, 30);
    assert.equal(res.invitee_reward_points, 30);
    assert.match(res.message, /双方各获 30 知之筹/);
  });

  await run('invitation list keeps inviter trace and enriches reward status fields', async () => {
    inviteCodeRepository.findByCreator = async () => [sampleInvite()];
    inviteCodeRepository.findUsagesByCode = async () => [
      {
        id: 'usage-1',
        invite_code_id: 'invite-1',
        used_by_user_id: 'user-2',
        used_at: '2026-05-14T06:00:00.000Z',
        reward_status: 'granted',
        inviter_reward_points: 30,
        reward_granted_at: '2026-05-14T06:01:00.000Z',
      },
    ];
    userRepository.findByIds = async (ids: string[]) => {
      assert.deepEqual(ids, ['user-2']);
      return [
        {
          id: 'user-2',
          email: 'friend@example.com',
          display_name: '好友',
        },
      ];
    };

    const records = await inviteCodeService.getUserInvitations('user-1');

    assert.equal(records.length, 1);
    assert.equal(records[0].id, 'usage-1');
    assert.equal(records[0].invite_code, 'ZZABC123');
    assert.equal(records[0].inviter_user_id, 'user-1');
    assert.equal(records[0].invited_user_id, 'user-2');
    assert.equal(records[0].email, 'friend@example.com');
    assert.equal(records[0].display_name, '好友');
    assert.equal(records[0].created_at, records[0].invited_at);
    assert.equal(records[0].reward_status, 'granted');
    assert.equal(records[0].inviter_reward_points, 30);
  });

  await run('expired weekly invite code is rejected', async () => {
    inviteCodeRepository.findByCode = async () => sampleInvite({
      expires_at: '2000-01-01T00:00:00.000Z',
    });

    const result = await inviteCodeService.checkInviteCode('ZZABC123');

    assert.equal(result.valid, false);
    assert.equal(result.message, '邀请码已过期');
  });

  await run('046 referral migration enforces referral_grant ledger type, 2/week cap, anti-loop and owner profile settlement', async () => {
    const migration = fs.readFileSync(
      path.resolve(__dirname, '../../supabase/migrations/046_referral_rewards_and_weekly_limit_2.sql'),
      'utf8',
    );
    assert.match(migration, /'referral_grant'/);
    assert.match(migration, /type IN \('purchase', 'welcome_grant', 'referral_grant'\)/);
    assert.match(migration, /SET max_uses = 2/);
    assert.match(migration, /settle_referral_reward_for_invitee/);
    assert.match(migration, /redeem_friend_invite_code/);
    assert.match(migration, /SELF_INVITE_FORBIDDEN/);
    assert.match(migration, /MUTUAL_INVITE_FORBIDDEN/);
    assert.match(migration, /INVITE_WEEKLY_LIMIT_REACHED/);
    assert.match(migration, /trg_bazi_profiles_settle_referral_reward/);
  });

  console.log('Invite code service tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
