const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || 'test-service-key';
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'test-anon-key';

const supabaseModule = require('../src/database/supabase');
const { supabase, checkDatabaseHealth } = supabaseModule;
const { userRepository } = require('../src/database/repositories/UserRepository');
const { registerUser, resetPassword, logoutUser, deleteAccount } = require('../src/services/authService');
const oauthGrantService = require('../src/services/oauthGrantService');
const originalRevokeAuthorizations = oauthGrantService.revokeAccountAuthorizations;
const { formatError, ServiceUnavailableError } = require('../src/utils/errors');

const originalFrom = supabase.from.bind(supabase);
const originalCreateServiceSupabaseClient = supabaseModule.createServiceSupabaseClient;
const originalCreateUserSupabaseClient = supabaseModule.createUserSupabaseClient;
const originalUserFind = userRepository.findById.bind(userRepository);
const originalUserCreate = userRepository.create.bind(userRepository);
const originalUserSoftDelete = userRepository.softDelete.bind(userRepository);
const originalRpc = supabase.rpc.bind(supabase);

function restoreMocks(): void {
  supabase.from = originalFrom;
  supabaseModule.createServiceSupabaseClient = originalCreateServiceSupabaseClient;
  supabaseModule.createUserSupabaseClient = originalCreateUserSupabaseClient;
  userRepository.create = originalUserCreate;
  userRepository.findById = originalUserFind;
  userRepository.softDelete = originalUserSoftDelete;
  supabase.rpc = originalRpc;
  oauthGrantService.revokeAccountAuthorizations = originalRevokeAuthorizations;
}

async function run(name: string, fn: () => Promise<void> | void): Promise<void> {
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
  await run('database health checks a real users column', async () => {
    supabase.from = (tableName: string) => {
      assert.equal(tableName, 'users');
      return {
        select(columns: string) {
          assert.equal(columns, 'id');
          return {
            async limit(limit: number) {
              assert.equal(limit, 1);
              return { data: [], error: null };
            },
          };
        },
      };
    };

    const healthy = await checkDatabaseHealth();

    assert.equal(healthy, true);
  });

  await run('database health reports false on query errors', async () => {
    supabase.from = () => ({
      select() {
        return {
          async limit() {
            return { data: null, error: { message: 'fetch failed' } };
          },
        };
      },
    });

    const healthy = await checkDatabaseHealth();

    assert.equal(healthy, false);
  });

  await run('service unavailable errors map to 503 responses', () => {
    const response = formatError(new ServiceUnavailableError('认证服务暂时不可用，请稍后重试'));

    assert.equal(response.statusCode, 503);
    assert.equal(response.body.error.code, 'SERVICE_UNAVAILABLE');
    assert.equal(response.body.error.message, '认证服务暂时不可用，请稍后重试');
  });

  await run('unknown errors never expose internal messages to clients', () => {
    const response = formatError(new Error('password column does not exist'));

    assert.equal(response.statusCode, 500);
    assert.equal(response.body.error.code, 'INTERNAL_SERVER_ERROR');
    assert.equal(response.body.error.message, '服务器内部错误');
  });

  await run('verified registration reserves the business user before setting its password', async () => {
    const userId = '12345678-1234-4234-8234-123456789012';
    const accessToken = 'verified-otp-access-token';
    const password = 'StrongPass123!';
    let persistedPassword: string | undefined;
    userRepository.findById = async () => null;

    supabaseModule.createServiceSupabaseClient = () => ({
      auth: {
        async verifyOtp() {
          return {
            data: {
              user: { id: userId },
              session: {
                access_token: accessToken,
                refresh_token: 'refresh-token',
              },
            },
            error: null,
          };
        },
        async updateUser(input: { password?: string }) {
          persistedPassword = input.password;
          return { data: {}, error: null };
        },
      },
    });
    userRepository.create = async (input: {
      id: string;
      email: string;
      display_name?: string;
      is_email_verified?: boolean;
    }) => {
      assert.equal(persistedPassword, undefined);
      assert.equal(input.is_email_verified, true);
      return {
        ...input,
        is_active: true,
        is_email_verified: true,
        bazi_profile_count: 0,
        created_at: '2026-08-09T00:00:00.000Z',
        updated_at: '2026-08-09T00:00:00.000Z',
      };
    };

    const result = await registerUser({
      email: 'registration-test@zhizhi.app',
      password,
      verification_code: '123456',
    });

    assert.equal(result.user.is_email_verified, true);
    assert.equal(persistedPassword, password);
  });

  await run('password recovery updates the password on the OTP-verified client', async () => {
    const password = 'RecoveredPass123!';
    let persistedPassword: string | undefined;

    supabaseModule.createServiceSupabaseClient = () => ({
      auth: {
        async verifyOtp() {
          return {
            data: {
              session: {
                access_token: 'recovery-access-token',
                refresh_token: 'recovery-refresh-token',
              },
            },
            error: null,
          };
        },
        async updateUser(input: { password?: string }) {
          persistedPassword = input.password;
          return { data: {}, error: null };
        },
      },
    });

    await resetPassword({
      email: 'password-recovery-test@zhizhi.app',
      verification_code: '654321',
      new_password: password,
    });

    assert.equal(persistedPassword, password);
  });

  await run('ordinary logout revokes only the current device session', async () => {
    const accessToken = 'current-device-access-token';
    let receivedAccessToken: string | undefined;
    let receivedScope: string | undefined;

    supabaseModule.createUserSupabaseClient = (token: string) => {
      receivedAccessToken = token;
      return {
        auth: {
          async signOut(options: { scope?: string }) {
            receivedScope = options.scope;
            return { error: null };
          },
        },
      };
    };

    await logoutUser(accessToken);

    assert.equal(receivedAccessToken, accessToken);
    assert.equal(receivedScope, 'local');
  });

  await run('account deletion uses the atomic service-role RPC and never pre-deactivates the account', async () => {
    oauthGrantService.revokeAccountAuthorizations = async () => {};
    const userId = '12345678-1234-4234-8234-123456789012';
    let rpcName: string | undefined;
    let rpcUserId: string | undefined;
    userRepository.softDelete = async () => {
      throw new Error('public user must not be soft-deleted before auth deletion');
    };
    supabase.rpc = async (name: string, input: { p_user_id?: string }) => {
      rpcName = name;
      rpcUserId = input.p_user_id;
      return { data: true, error: null } as any;
    };

    await deleteAccount(userId);

    assert.equal(rpcName, 'delete_user_account_v1');
    assert.equal(rpcUserId, userId);
  });

  await run('failed atomic deletion remains retryable instead of leaving a half-deleted account', async () => {
    oauthGrantService.revokeAccountAuthorizations = async () => {};
    let softDeleteCalls = 0;
    userRepository.softDelete = async () => {
      softDeleteCalls += 1;
      return true;
    };
    supabase.rpc = async () => ({
      data: null,
      error: { message: 'upstream unavailable' },
    } as any);

    await assert.rejects(
      () => deleteAccount('12345678-1234-4234-8234-123456789012'),
      (error: any) => error?.code === 'SERVICE_UNAVAILABLE',
    );
    assert.equal(softDeleteCalls, 0);
  });

  await run('missing atomic deletion target is not reported as success', async () => {
    oauthGrantService.revokeAccountAuthorizations = async () => {};
    supabase.rpc = async () => ({ data: false, error: null } as any);

    await assert.rejects(
      () => deleteAccount('12345678-1234-4234-8234-123456789012'),
      (error: any) => error?.code === 'SERVICE_UNAVAILABLE',
    );
  });

  await run('auth user deletion migration enforces the production cascade', () => {
    const migration = fs.readFileSync(
      path.resolve(__dirname, '../../supabase/migrations/027_auth_user_delete_cascade.sql'),
      'utf8',
    );

    assert.match(migration, /public\.users/);
    assert.match(migration, /REFERENCES auth\.users\s*\(id\)/i);
    assert.match(migration, /ON DELETE CASCADE/i);
  });

  await run('V2 history migration backfills content without coupling READY to a trigger', () => {
    const migration = fs.readFileSync(
      path.resolve(__dirname, '../../supabase/migrations/028_insight_detail_history_persistence.sql'),
      'utf8',
    );

    assert.match(migration, /DROP TRIGGER IF EXISTS persist_ready_insight_detail_history_trigger/i);
    assert.doesNotMatch(migration, /CREATE TRIGGER persist_ready_insight_detail_history_trigger/i);
    assert.match(migration, /'insight-detail:'\s*\|\|\s*detail\.id::text/i);
    assert.match(migration, /'daily-fortune-v2:'\s*\|\|\s*artifact\.id::text/i);
    assert.match(migration, /ON CONFLICT DO NOTHING/i);
    assert.match(migration, /WHERE detail\.status = 'ready'/i);
    assert.match(migration, /WHERE artifact\.status = 'ready'/i);
    assert.match(migration, /NOT EXISTS[\s\S]*existing\.dedupe_key = 'insight-detail:'/i);
    assert.match(migration, /NOT EXISTS[\s\S]*existing\.dedupe_key = 'daily-fortune-v2:'/i);
  });

  await run('atomic account deletion RPC is service-role-only and deletes auth users', () => {
    const migration = fs.readFileSync(
      path.resolve(__dirname, '../../supabase/migrations/029_atomic_account_deletion_rpc.sql'),
      'utf8',
    );

    assert.match(migration, /SECURITY DEFINER/i);
    assert.match(migration, /DELETE FROM auth\.users/i);
    assert.match(migration, /REVOKE ALL[\s\S]*FROM PUBLIC/i);
    assert.match(migration, /REVOKE ALL[\s\S]*FROM authenticated/i);
    assert.match(migration, /GRANT EXECUTE[\s\S]*TO service_role/i);
  });

  console.log('Auth infrastructure tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
