import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { User as AuthUser } from '@supabase/supabase-js';
import { supabase } from '../database/supabase';
import { AppError, ErrorCode, ServiceUnavailableError, ValidationError } from '../utils/errors';

export type OAuthProvider = 'apple' | 'google';
export interface DeleteAuthorization {
  provider: OAuthProvider;
  authorizationCode: string;
}
interface GrantIdentity {
  user_id: string;
  provider: OAuthProvider;
  subject: string;
  client_id: string;
}
interface StoredGrant extends GrantIdentity {
  token_type: 'refresh_token' | 'access_token';
  token_ciphertext: string;
  revoked_at: string | null;
}
interface ProviderTokens {
  refresh_token?: string;
  access_token?: string;
  id_token: string;
}

function unavailable(cause: string): ServiceUnavailableError {
  return new ServiceUnavailableError('第三方授权服务暂时不可用，请稍后重试', { cause });
}
function reauthorize(provider: OAuthProvider): AppError {
  return new AppError(`请再次确认 ${provider === 'apple' ? 'Apple' : 'Google'} 身份，以撤销授权并注销账号`,
    provider === 'apple' ? ErrorCode.APPLE_REAUTH_REQUIRED : ErrorCode.GOOGLE_REAUTH_REQUIRED, 409);
}
function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw unavailable('OAUTH_CONFIGURATION_MISSING');
  return value;
}
function clientId(provider: OAuthProvider): string {
  return requiredEnv(provider === 'apple' ? 'APPLE_SIGN_IN_CLIENT_ID' : 'GOOGLE_OAUTH_CLIENT_ID');
}
function encryptionKey(): Buffer {
  const key = Buffer.from(requiredEnv('OAUTH_GRANT_ENCRYPTION_KEY'), 'base64');
  if (key.length !== 32) throw unavailable('OAUTH_ENCRYPTION_KEY_INVALID');
  return key;
}
function additionalData(identity: GrantIdentity): Buffer {
  return Buffer.from(JSON.stringify([identity.user_id, identity.provider, identity.subject, identity.client_id]));
}
export function encryptGrantToken(token: string, identity: GrantIdentity): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(additionalData(identity));
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map(part => part.toString('base64url')).join('.');
}
export function decryptGrantToken(grant: StoredGrant): string {
  try {
    const parts = grant.token_ciphertext.split('.');
    if (parts.length !== 3) throw new Error('Invalid encrypted token');
    const [iv, tag, ciphertext] = parts.map(part => Buffer.from(part, 'base64url'));
    if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid encrypted token');
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), iv);
    decipher.setAAD(additionalData(grant));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw unavailable('OAUTH_TOKEN_UNREADABLE');
  }
}
function appleClientSecret(id: string): string {
  try {
    return jwt.sign({}, requiredEnv('APPLE_SIGN_IN_PRIVATE_KEY').replace(/\\n/g, '\n'), {
      algorithm: 'ES256', keyid: requiredEnv('APPLE_SIGN_IN_KEY_ID'),
      issuer: requiredEnv('APPLE_SIGN_IN_TEAM_ID'), subject: id,
      audience: 'https://appleid.apple.com', expiresIn: '5m',
    });
  } catch {
    throw unavailable('APPLE_SIGN_IN_CONFIGURATION_INVALID');
  }
}
async function providerPost(url: string, values: Record<string, string>): Promise<Response> {
  try {
    return await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(values), redirect: 'error', signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw unavailable('OAUTH_PROVIDER_UNREACHABLE');
  }
}
function identityFor(user: AuthUser, provider: OAuthProvider): GrantIdentity {
  const subject = user.identities?.find(identity => identity.provider === provider)?.identity_data?.sub;
  if (typeof subject !== 'string' || !subject) throw new ValidationError('该第三方身份未绑定当前账号');
  return { user_id: user.id, provider, subject, client_id: clientId(provider) };
}
async function exchangeCode(identity: GrantIdentity, code: string): Promise<ProviderTokens> {
  const apple = identity.provider === 'apple';
  const response = await providerPost(apple ? 'https://appleid.apple.com/auth/token' : 'https://oauth2.googleapis.com/token', {
    client_id: identity.client_id,
    client_secret: apple ? appleClientSecret(identity.client_id) : requiredEnv('GOOGLE_OAUTH_CLIENT_SECRET'),
    code, grant_type: 'authorization_code', ...(apple ? {} : { redirect_uri: '' }),
  });
  if (!response.ok) {
    if (response.status === 400) {
      let providerError: unknown;
      try { providerError = (await response.json() as { error?: unknown }).error; } catch { /* Only a recognized provider error is actionable. */ }
      if (providerError === 'invalid_grant') throw new ValidationError('第三方授权已失效，请重新确认身份');
      console.error('[oauth] Provider configuration rejected', {
        provider: identity.provider,
        code: ['invalid_client', 'unauthorized_client', 'redirect_uri_mismatch', 'invalid_request'].includes(String(providerError))
          ? providerError : 'unrecognized_provider_error',
      });
      throw unavailable('OAUTH_PROVIDER_CONFIGURATION_INVALID');
    }
    if (response.status < 500 && response.status !== 429) throw unavailable('OAUTH_PROVIDER_CONFIGURATION_INVALID');
    throw unavailable('OAUTH_CODE_EXCHANGE_FAILED');
  }
  let tokens: ProviderTokens;
  try { tokens = await response.json() as ProviderTokens; }
  catch { throw unavailable('OAUTH_TOKEN_RESPONSE_INVALID'); }
  if (!tokens || typeof tokens !== 'object') throw unavailable('OAUTH_TOKEN_RESPONSE_INVALID');
  // This ID token comes directly from the provider's authenticated HTTPS token
  // endpoint, not the caller. The subject must match Supabase's verified identity.
  const claims = typeof tokens.id_token === 'string' ? jwt.decode(tokens.id_token) : null;
  const issuerValid = claims && typeof claims !== 'string' && (apple
    ? claims.iss === 'https://appleid.apple.com'
    : ['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss ?? ''));
  if (!claims || typeof claims === 'string' || !issuerValid || claims.sub !== identity.subject
      || claims.aud !== identity.client_id || typeof claims.exp !== 'number' || claims.exp <= Date.now() / 1000) {
    throw new ValidationError('请使用当前知之账号绑定的第三方账号确认身份');
  }
  return tokens;
}
function grantDatabaseError(error: { code?: string; message?: string }, cause: string): ServiceUnavailableError {
  const code = error.code || '';
  const transient = /^(08|53)/.test(code)
    || ['57014', '57P01', '57P02', '57P03', '40001', '40P01', 'PGRST000', 'PGRST001', 'PGRST002', 'PGRST003'].includes(code)
    || (!code && /fetch failed|network|timeout|timed out/i.test(error.message || ''));
  return unavailable(transient ? cause : 'OAUTH_STORAGE_CONFIGURATION_INVALID');
}
async function readGrants(userId: string): Promise<StoredGrant[]> {
  const { data, error } = await supabase.from('oauth_provider_grants').select('*').eq('user_id', userId);
  if (error) throw grantDatabaseError(error, 'OAUTH_GRANT_READ_FAILED');
  return (data ?? []) as StoredGrant[];
}
async function saveGrant(identity: GrantIdentity, token: string, type: StoredGrant['token_type']): Promise<void> {
  const { error } = await supabase.from('oauth_provider_grants').upsert({
    ...identity, token_type: type, token_ciphertext: encryptGrantToken(token, identity),
    revoked_at: null, updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id,provider,subject' });
  if (error) throw grantDatabaseError(error, 'OAUTH_GRANT_SAVE_FAILED');
}

export async function rememberLoginAuthorization(user: AuthUser, provider: OAuthProvider, code: string): Promise<void> {
  try {
    await storeLoginAuthorization(user, provider, code);
  } catch (error) {
    // Supabase already verified the login identity. Grant-service availability
    // is not a login requirement; invalid grants and identity mismatches still
    // throw. Account deletion separately requires successful revocation.
    if (!(error instanceof ServiceUnavailableError)) throw error;
    console.warn('[oauth] Revocation credentials not saved after verified login', {
      provider, cause: error.details.cause,
    });
  }
}

async function storeLoginAuthorization(user: AuthUser, provider: OAuthProvider, code: string): Promise<void> {
  // Check encryption configuration before redeeming a one-use code.
  encryptionKey();
  const identity = identityFor(user, provider);
  const tokens = await exchangeCode(identity, code);
  if (typeof tokens.refresh_token === 'string' && tokens.refresh_token) {
    await saveGrant(identity, tokens.refresh_token, 'refresh_token');
    return;
  }
  // Google may omit a refresh token on a repeated authorization. Retain the
  // existing grant for the same identity instead of replacing it with nothing.
  const existing = (await readGrants(user.id)).find(grant => grant.provider === provider
    && grant.subject === identity.subject && grant.client_id === identity.client_id
    && grant.token_type === 'refresh_token' && grant.revoked_at === null);
  if (!existing) throw unavailable('OAUTH_REFRESH_TOKEN_MISSING');
  decryptGrantToken(existing);
}

export async function revokeAccountAuthorizations(userId: string, authorization?: DeleteAuthorization): Promise<void> {
  const { data, error } = await supabase.auth.admin.getUserById(userId);
  if (error || !data.user) throw unavailable('OAUTH_ACCOUNT_READ_FAILED');
  const user = data.user;
  if (!Array.isArray(user.identities)) throw unavailable('OAUTH_IDENTITIES_UNAVAILABLE');
  if (authorization) {
    encryptionKey();
    const identity = identityFor(user, authorization.provider);
    const tokens = await exchangeCode(identity, authorization.authorizationCode);
    const refresh = typeof tokens.refresh_token === 'string' && tokens.refresh_token;
    const access = typeof tokens.access_token === 'string' && tokens.access_token;
    if (!refresh && !access) throw unavailable('OAUTH_TOKEN_RESPONSE_INVALID');
    // A fresh access token is sufficient for immediate revocation of an account
    // whose older native-only login never sent its authorization code to the API.
    await saveGrant(identity, refresh || access as string, refresh ? 'refresh_token' : 'access_token');
  }
  const grants = await readGrants(userId);
  for (const identity of user.identities ?? []) {
    if (identity.provider !== 'apple' && identity.provider !== 'google') continue;
    if (!grants.some(grant => grant.provider === identity.provider
      && grant.subject === identity.identity_data?.sub)) throw reauthorize(identity.provider);
  }
  for (const grant of grants) {
    if (grant.revoked_at) continue;
    const apple = grant.provider === 'apple';
    const token = decryptGrantToken(grant);
    const response = await providerPost(apple ? 'https://appleid.apple.com/auth/revoke' : 'https://oauth2.googleapis.com/revoke', {
      token, ...(apple ? { client_id: grant.client_id, client_secret: appleClientSecret(grant.client_id), token_type_hint: grant.token_type } : {}),
    });
    if (!response.ok) {
      let errorCode: unknown;
      try { errorCode = (await response.json() as { error?: string }).error; } catch { /* No secret-bearing body is logged. */ }
      if (response.status === 400 && errorCode === 'invalid_token') throw reauthorize(grant.provider);
      throw unavailable('OAUTH_REVOCATION_FAILED');
    }
    // Keep the confirmed revocation until the final account-delete transaction
    // succeeds, so a database retry need not revoke the same token again.
    const { error: saveError } = await supabase.from('oauth_provider_grants')
      .update({ revoked_at: new Date().toISOString() }).eq('user_id', userId)
      .eq('provider', grant.provider).eq('subject', grant.subject);
    if (saveError) throw unavailable('OAUTH_REVOCATION_SAVE_FAILED');
  }
}
