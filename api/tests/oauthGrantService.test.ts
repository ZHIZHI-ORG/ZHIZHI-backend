import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import jwt from 'jsonwebtoken';

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
process.env.OAUTH_GRANT_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.APPLE_SIGN_IN_CLIENT_ID = 'com.example.test';
process.env.APPLE_SIGN_IN_TEAM_ID = 'TESTTEAM01';
process.env.APPLE_SIGN_IN_KEY_ID = 'TESTKEY001';
process.env.APPLE_SIGN_IN_PRIVATE_KEY = generateKeyPairSync('ec', {
  namedCurve: 'prime256v1', privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
}).privateKey;
process.env.GOOGLE_OAUTH_CLIENT_ID = 'test-server.apps.googleusercontent.com';
process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'test-only-client-secret';

const { supabase } = require('../src/database/supabase');
const service = require('../src/services/oauthGrantService');
const { deleteAccount, socialLogin } = require('../src/services/authService');
const supabaseModule = require('../src/database/supabase');
const { userRepository } = require('../src/database/repositories/UserRepository');
const originals = { from: supabase.from, getUserById: supabase.auth.admin.getUserById,
  rpc: supabase.rpc, fetch: globalThis.fetch, createClient: supabaseModule.createServiceSupabaseClient,
  findUser: userRepository.findById, lastLogin: userRepository.updateLastLogin, profile: userRepository.toProfile };
const userId = '12345678-1234-4234-8234-123456789012';
let user: any;
let grants: any[];
let requests: { url: string; form: URLSearchParams }[];
let events: string[];
let nextTokens: any;
let revokeStatus: number;
let revokeError: string;
let failDelete: boolean;
let failStore: boolean;

function identity(provider = 'apple') {
  return { user_id: userId, provider, subject: `${provider}-subject`,
    client_id: provider === 'apple' ? process.env.APPLE_SIGN_IN_CLIENT_ID! : process.env.GOOGLE_OAUTH_CLIENT_ID! };
}
function seed(provider = 'apple') {
  const key = identity(provider);
  grants.push({ ...key, token_type: 'refresh_token',
    token_ciphertext: service.encryptGrantToken(`${provider}-refresh`, key), revoked_at: null });
}
function tokenResponse(provider: string, overrides: Record<string, unknown> = {}) {
  return { refresh_token: `${provider}-refresh`, access_token: `${provider}-access`,
    id_token: jwt.sign({ sub: `${provider}-subject`,
      aud: identity(provider).client_id,
      iss: provider === 'apple' ? 'https://appleid.apple.com' : 'https://accounts.google.com',
      ...overrides }, 'fake-provider-transport-response', { expiresIn: '1h' }) };
}
function reset() {
  grants = []; requests = []; events = []; nextTokens = null; revokeStatus = 200;
  revokeError = ''; failDelete = false; failStore = false;
  supabaseModule.createServiceSupabaseClient = originals.createClient;
  userRepository.findById = originals.findUser;
  userRepository.updateLastLogin = originals.lastLogin;
  userRepository.toProfile = originals.profile;
  user = { id: userId, identities: [{ provider: 'apple', identity_data: { sub: 'apple-subject' } }] };
  supabase.auth.admin.getUserById = async (id: string) => {
    assert.equal(id, userId); return { data: { user }, error: null };
  };
  supabase.from = (table: string) => {
    assert.equal(table, 'oauth_provider_grants');
    let updates: any; const filters: [string, unknown][] = [];
    const query: any = {
      select() { return query; },
      eq(key: string, value: unknown) { filters.push([key, value]); return query; },
      update(value: unknown) { updates = value; return query; },
      async upsert(value: any) {
        if (failStore) return { error: { code: '08006', message: 'simulated unavailable database' } };
        grants = grants.filter(row => row.provider !== value.provider || row.subject !== value.subject);
        grants.push(value); events.push('save-grant'); return { error: null };
      },
      then(resolve: any, reject: any) {
        const rows = grants.filter(row => filters.every(([k, v]) => row[k] === v));
        if (updates) { rows.forEach(row => Object.assign(row, updates)); events.push('mark-revoked'); }
        return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      },
    };
    return query;
  };
  supabase.rpc = async (name: string) => {
    assert.equal(name, 'delete_user_account_v1'); events.push('delete-account');
    return { data: !failDelete, error: failDelete ? { message: 'simulated database retry' } : null };
  };
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const form = new URLSearchParams(String(init.body)); requests.push({ url, form });
    assert.equal(init.redirect, 'error');
    if (url.endsWith('/token')) {
      events.push('exchange');
      return Response.json(nextTokens ?? tokenResponse(url.includes('appleid') ? 'apple' : 'google'));
    }
    events.push('revoke');
    return revokeStatus === 200 ? new Response(null, { status: 200 }) : Response.json({ error: revokeError }, { status: revokeStatus });
  }) as typeof fetch;
}
function mockVerifiedLogin(provider: 'apple' | 'google') {
  user.identities = [{ provider, identity_data: { sub: `${provider}-subject` } }];
  supabaseModule.createServiceSupabaseClient = () => ({ auth: { signInWithIdToken: async (input: any) => {
    assert.equal(input.provider, provider);
    assert.equal(input.token, 'verified-by-supabase');
    return { data: { user, session: { access_token: 'app-session', refresh_token: 'app-refresh' } }, error: null };
  } } });
  userRepository.findById = async () => ({ id: userId, is_active: true });
  userRepository.updateLastLogin = async (id: string) => { assert.equal(id, userId); events.push('login'); };
  userRepository.toProfile = (value: any) => value;
}
async function run(name: string, test: () => Promise<void> | void) {
  reset(); await test(); console.log(`✓ ${name}`);
}
async function main() {
  await run('ciphertext cannot be reused for another account or provider', () => {
    const key = identity(); const ciphertext = service.encryptGrantToken('private-token', key);
    assert.ok(!ciphertext.includes('private-token'));
    const grant = { ...key, token_ciphertext: ciphertext };
    assert.equal(service.decryptGrantToken(grant), 'private-token');
    for (const changed of [{ user_id: 'another-user' }, { provider: 'google' }, { subject: 'other' }, { client_id: 'other' }]) {
      assert.throws(() => service.decryptGrantToken({ ...grant, ...changed }));
    }
    assert.throws(() => service.decryptGrantToken({ ...grant, token_ciphertext: `${ciphertext.slice(0, -8)}AAAAAAAA` }));
  });
  await run('a login exchanges the native code and stores only encrypted refresh credentials', async () => {
    await service.rememberLoginAuthorization(user, 'apple', 'one-use-code');
    assert.equal(requests[0].form.get('code'), 'one-use-code');
    const secret = jwt.decode(requests[0].form.get('client_secret')!, { complete: true }) as any;
    assert.equal(secret.header.alg, 'ES256'); assert.equal(secret.payload.sub, 'com.example.test');
    assert.equal(secret.payload.iss, 'TESTTEAM01');
    assert.equal(service.decryptGrantToken(grants[0]), 'apple-refresh');
    assert.equal(grants[0].token_type, 'refresh_token');
    assert.equal(JSON.stringify(grants).includes('one-use-code'), false);
  });
  await run('subject and client binding reject a code from another identity before any write', async () => {
    for (const mismatch of [{ sub: 'other-person' }, { aud: 'another-client' }, { iss: 'https://untrusted.example' }]) {
      nextTokens = tokenResponse('apple', mismatch);
      await assert.rejects(() => service.rememberLoginAuthorization(user, 'apple', 'wrong-code'));
      assert.equal(grants.length, 0);
    }
  });
  await run('repeated Google login preserves its existing refresh token when omitted upstream', async () => {
    user.identities = [{ provider: 'google', identity_data: { sub: 'google-subject' } }]; seed('google');
    nextTokens = tokenResponse('google'); delete nextTokens.refresh_token;
    const before = grants[0].token_ciphertext;
    await service.rememberLoginAuthorization(user, 'google', 'repeat-code');
    assert.equal(grants[0].token_ciphertext, before);
    assert.equal(requests[0].form.get('redirect_uri'), '');
  });
  await run('missing historical provider credentials require reauthorization without deleting data', async () => {
    await assert.rejects(() => deleteAccount(userId), (error: any) => error.code === 'APPLE_REAUTH_REQUIRED');
    assert.equal(events.includes('delete-account'), false);
  });
  await run('deletion reauthorization binds to the existing identity, revokes, then deletes', async () => {
    nextTokens = tokenResponse('apple'); delete nextTokens.refresh_token;
    await deleteAccount(userId, { provider: 'apple', authorizationCode: 'delete-code' });
    assert.deepEqual(events, ['exchange', 'save-grant', 'revoke', 'mark-revoked', 'delete-account']);
    assert.equal(requests[1].form.get('token'), 'apple-access');
    assert.equal(requests[1].form.get('token_type_hint'), 'access_token');
  });
  await run('Google without a prior refresh grant can log in but deletion still requires reauthorization', async () => {
    user.identities = [{ provider: 'google', identity_data: { sub: 'google-subject' } }];
    nextTokens = tokenResponse('google'); delete nextTokens.refresh_token;
    await service.rememberLoginAuthorization(user, 'google', 'fresh-code');
    assert.equal(grants.length, 0);
    await assert.rejects(() => deleteAccount(userId), (e: any) => e.code === 'GOOGLE_REAUTH_REQUIRED');
  });
  const missingConfigurations: ['apple' | 'google', string][] = [
    ['apple', 'OAUTH_GRANT_ENCRYPTION_KEY'],
    ['apple', 'APPLE_SIGN_IN_CLIENT_ID'],
    ['apple', 'APPLE_SIGN_IN_TEAM_ID'],
    ['apple', 'APPLE_SIGN_IN_KEY_ID'],
    ['apple', 'APPLE_SIGN_IN_PRIVATE_KEY'],
    ['google', 'OAUTH_GRANT_ENCRYPTION_KEY'],
    ['google', 'GOOGLE_OAUTH_CLIENT_ID'],
    ['google', 'GOOGLE_OAUTH_CLIENT_SECRET'],
  ];
  for (const [provider, setting] of missingConfigurations) {
    await run(`verified ${provider} login survives missing ${setting}; deletion remains strict`, async () => {
      mockVerifiedLogin(provider);
      const value = process.env[setting]; delete process.env[setting];
      try {
        const result = await socialLogin({ provider, social_token: 'verified-by-supabase', authorization_code: 'login-code' });
        assert.equal(result.status, 'ok');
        assert.equal(result.data.access_token, 'app-session');
        assert.equal(result.data.user.id, userId);
        assert.deepEqual(events, ['login']);
        assert.equal(requests.length, 0, 'Missing configuration must not consume the one-use code');
        assert.equal(grants.length, 0);
        await assert.rejects(() => deleteAccount(userId, { provider, authorizationCode: 'delete-code' }),
          (e: any) => e.code === 'SERVICE_UNAVAILABLE');
        assert.equal(events.includes('delete-account'), false);
      } finally { process.env[setting] = value; }
    });
  }
  await run('invalid local signing or encryption configuration defers grant storage', async () => {
    for (const setting of ['OAUTH_GRANT_ENCRYPTION_KEY', 'APPLE_SIGN_IN_PRIVATE_KEY']) {
      const value = process.env[setting]; process.env[setting] = 'invalid-test-configuration';
      try {
        await service.rememberLoginAuthorization(user, 'apple', 'login-code');
        assert.equal(requests.length, 0);
        assert.equal(grants.length, 0);
        await assert.rejects(() => deleteAccount(userId, { provider: 'apple', authorizationCode: 'delete-code' }),
          (e: any) => e.code === 'SERVICE_UNAVAILABLE');
        assert.equal(events.includes('delete-account'), false);
      } finally { process.env[setting] = value; }
    }
  });
  await run('provider credential rejection defers login grant capture but blocks deletion', async () => {
    globalThis.fetch = (async () => Response.json({ error: 'invalid_client' }, { status: 401 })) as typeof fetch;
    await service.rememberLoginAuthorization(user, 'apple', 'code');
    assert.equal(grants.length, 0);
    await assert.rejects(() => deleteAccount(userId, { provider: 'apple', authorizationCode: 'delete-code' }),
      (e: any) => e.details?.cause === 'OAUTH_PROVIDER_CONFIGURATION_INVALID');
    assert.equal(events.includes('delete-account'), false);
  });
  await run('a missing grant table defers storage without inventing saved credentials', async () => {
    supabase.from = () => ({ upsert: async () => ({ error: { code: '42P01', message: 'missing relation' } }) });
    await service.rememberLoginAuthorization(user, 'apple', 'code');
    assert.equal(grants.length, 0);
  });
  await run('expired grants still reject login while provider configuration errors defer capture', async () => {
    for (const provider of ['apple', 'google']) {
      user.identities = [{ provider, identity_data: { sub: `${provider}-subject` } }];
      for (const code of ['invalid_grant', 'invalid_client', 'redirect_uri_mismatch', 'unauthorized_client']) {
        globalThis.fetch = (async () => Response.json({ error: code }, { status: 400 })) as typeof fetch;
        if (code === 'invalid_grant') {
          await assert.rejects(() => service.rememberLoginAuthorization(user, provider, 'code'),
            (e: any) => e.code === 'VALIDATION_ERROR');
        } else {
          await service.rememberLoginAuthorization(user, provider, 'code');
        }
        assert.equal(grants.length, 0);
      }
    }
  });
  await run('missing grant configuration never bypasses failed Supabase identity verification', async () => {
    mockVerifiedLogin('google');
    supabaseModule.createServiceSupabaseClient = () => ({ auth: { signInWithIdToken: async () => ({
      data: { user: null, session: null }, error: { status: 400, message: 'invalid identity token' },
    }) } });
    const value = process.env.GOOGLE_OAUTH_CLIENT_SECRET; delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
    try {
      await assert.rejects(() => socialLogin({ provider: 'google', social_token: 'invalid-token', authorization_code: 'code' }),
        (e: any) => e.code === 'UNAUTHORIZED');
      assert.deepEqual(events, []);
      assert.equal(requests.length, 0);
      assert.equal(grants.length, 0);
    } finally { process.env.GOOGLE_OAUTH_CLIENT_SECRET = value; }
  });
  await run('verified identity does not permit storing another account authorization', async () => {
    mockVerifiedLogin('apple');
    nextTokens = tokenResponse('apple', { sub: 'another-person' });
    await assert.rejects(() => socialLogin({ provider: 'apple', social_token: 'verified-by-supabase', authorization_code: 'wrong-code' }),
      (e: any) => e.code === 'VALIDATION_ERROR');
    assert.equal(grants.length, 0);
    assert.equal(events.includes('login'), false);
  });
  await run('all linked grants are revoked, even when another provider initiated the session', async () => {
    user.identities.push({ provider: 'google', identity_data: { sub: 'google-subject' } });
    seed('apple'); seed('google'); await deleteAccount(userId);
    assert.equal(requests.filter(request => request.url.endsWith('/revoke')).length, 2);
    assert.equal(events.at(-1), 'delete-account');
    assert.ok(grants.every(row => row.revoked_at));
  });
  await run('provider outages leave the account active and retryable', async () => {
    seed(); revokeStatus = 503; revokeError = 'unavailable';
    await assert.rejects(() => deleteAccount(userId), (error: any) => error.code === 'SERVICE_UNAVAILABLE');
    assert.equal(events.includes('delete-account'), false); assert.equal(grants[0].revoked_at, null);
  });
  await run('confirmed revocation is not repeated after an account-delete transaction fails', async () => {
    seed(); failDelete = true; await assert.rejects(() => deleteAccount(userId));
    failDelete = false; await deleteAccount(userId);
    assert.equal(requests.length, 1);
    assert.equal(events.filter(event => event === 'delete-account').length, 2);
  });
  await run('an invalid stored token asks for fresh authorization instead of claiming revocation', async () => {
    seed(); revokeStatus = 400; revokeError = 'invalid_token';
    await assert.rejects(() => deleteAccount(userId), (error: any) => error.code === 'APPLE_REAUTH_REQUIRED');
    assert.equal(events.includes('delete-account'), false);
  });
  await run('email-only deletion needs no OAuth configuration or provider request', async () => {
    user.identities = [{ provider: 'email', identity_data: { sub: userId } }];
    await deleteAccount(userId); assert.deepEqual(events, ['delete-account']); assert.equal(requests.length, 0);
  });
  await run('missing identity metadata is not mistaken for an email-only account', async () => {
    delete user.identities;
    await assert.rejects(() => deleteAccount(userId), (error: any) => error.code === 'SERVICE_UNAVAILABLE');
    assert.equal(events.includes('delete-account'), false);
  });
  await run('a verified social login survives transient grant storage failure', async () => {
    supabaseModule.createServiceSupabaseClient = () => ({ auth: { signInWithIdToken: async () => ({
      data: { user, session: { access_token: 'app-session', refresh_token: 'app-refresh' } }, error: null,
    }) } });
    userRepository.findById = async () => ({ id: userId, is_active: true });
    userRepository.updateLastLogin = async () => { assert.equal(grants.length, 1); };
    userRepository.toProfile = (value: any) => value;
    const result = await socialLogin({ provider: 'apple', social_token: 'verified-by-supabase', authorization_code: 'login-code' });
    assert.equal(result.status, 'ok');
    failStore = true;
    const retry = await socialLogin({ provider: 'apple', social_token: 'verified-by-supabase', authorization_code: 'new-code' });
    assert.equal(retry.status, 'ok');
  });
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  supabase.from = originals.from; supabase.rpc = originals.rpc;
  supabase.auth.admin.getUserById = originals.getUserById; globalThis.fetch = originals.fetch;
  supabaseModule.createServiceSupabaseClient = originals.createClient;
  userRepository.findById = originals.findUser; userRepository.updateLastLogin = originals.lastLogin;
  userRepository.toProfile = originals.profile;
});
