import assert from 'node:assert/strict';
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
process.env.SUPABASE_ANON_KEY = 'test-anon-key';
process.env.INVITE_CODE_REQUIRED = 'false';
const db = require('../src/database/supabase');
const { userRepository: users } = require('../src/database/repositories/UserRepository');
const { baziProfileRepository: profiles } = require('../src/database/repositories/BaziProfileRepository');
const grants = require('../src/services/oauthGrantService');
const { registerUser, socialLogin, verifyToken } = require('../src/services/authService');
const { AppError, ErrorCode, ServiceUnavailableError } = require('../src/utils/errors');
const id = '10000000-0000-4000-8000-000000000001';
const existing = { id, email: 'account@example.com', is_active: true };
let updates = 0, deletes = 0, creates = 0;
let passwordError: any = null;
db.supabase.auth.admin.deleteUser = async () => { deletes++; return { error: null }; };
db.createServiceSupabaseClient = () => ({ auth: {
  verifyOtp: async () => ({ data: { user: existing, session: { access_token: 'a', refresh_token: 'r' } }, error: null }),
  signInWithIdToken: async () => ({ data: { user: existing, session: { access_token: 'a', refresh_token: 'r' } }, error: null }),
  updateUser: async () => { updates++; return { error: passwordError }; },
} });
grants.rememberLoginAuthorization = async () => {};
const registration = { email: existing.email, password: 'StrongPass123!', verification_code: '123456' };
async function main() {
  const originalFind = users.findById.bind(users);
  let lookupError = { code: '57014', message: 'timeout' };
  db.supabase.from = () => { const q: any = { select: () => q, eq: () => q, is: () => q,
    maybeSingle: async () => ({ data: null, error: lookupError }) }; return q; };
  await assert.rejects(() => originalFind(id), (e: any) => e.statusCode === 503);
  await assert.rejects(() => profiles.findById(id), (e: any) => e.statusCode === 503);
  db.supabase.auth.getUser = async () => ({ data: { user: existing }, error: null });
  await assert.rejects(() => verifyToken('valid'), (e: any) => e.statusCode === 503);
  lookupError = { code: '22P02', message: 'malformed UUID' };
  await assert.rejects(() => profiles.findById('malformed'), (e: any) => e.statusCode === 400);
  await assert.rejects(() => profiles.findOwnedById(id, 'malformed'), (e: any) => e.statusCode === 400);
  users.findById = async () => existing;
  users.create = async () => { creates++; return existing; };
  await assert.rejects(() => registerUser(registration), (e: any) => e.statusCode === 409);
  assert.equal(updates, 0); assert.equal(creates, 0); assert.equal(deletes, 0);
  users.findById = async () => { throw new ServiceUnavailableError(); };
  await assert.rejects(() => socialLogin({ provider: 'google', social_token: 'valid', authorization_code: 'code' }), (e: any) => e.statusCode === 503);
  assert.equal(creates, 0); assert.equal(deletes, 0);
  users.findById = async () => null;
  users.create = async () => { throw new AppError('exists', ErrorCode.DUPLICATE_EMAIL, 409); };
  await assert.rejects(() => registerUser(registration), (e: any) => e.statusCode === 409);
  assert.equal(updates, 0); assert.equal(deletes, 0);
  let reads = 0;
  users.findById = async () => ++reads === 1 ? null : existing;
  const result = await socialLogin({ provider: 'google', social_token: 'valid', authorization_code: 'code' });
  assert.equal(result.status, 'ok'); assert.equal(result.data.user.id, id); assert.equal(deletes, 0);
  users.findById = async () => null;
  users.create = async () => { throw new ServiceUnavailableError(); };
  await assert.rejects(() => registerUser(registration), (e: any) => e.statusCode === 503);
  assert.equal(updates, 0); assert.equal(deletes, 0);
  passwordError = { message: 'simulated password setup failure' };
  users.findById = async () => null; users.create = async () => existing;
  await assert.rejects(() => registerUser(registration), (e: any) => e.statusCode === 503 && e.message.includes('验证码'));
  users.findById = async () => existing;
  await assert.rejects(() => registerUser(registration), (e: any) => e.statusCode === 409 && e.message.includes('验证码'));
  assert.equal(deletes, 0);
  console.log('Account safety passed: existing, concurrent, unavailable and social recovery preserve identities');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
