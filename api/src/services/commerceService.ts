import { getContentAccess } from './contentAccessService';
import crypto from 'crypto';
import {
  AppStoreServerAPIClient,
  AutoRenewStatus,
  ConsumptionRequest,
  DeliveryStatus,
  Environment,
  JWSRenewalInfoDecodedPayload,
  RefundPreference,
  ResponseBodyV2DecodedPayload,
  SignedDataVerifier,
  VerificationException,
  VerificationStatus,
} from '@apple/app-store-server-library';
import { commerceRepository } from '../database/repositories/CommerceRepository';
import {
  CommerceMembership,
  CommerceMembershipStatus,
  CommercePointsConsumeInput,
  CommercePointsLedgerItem,
  CommerceTransactionSyncInput,
} from '../models/Commerce';
import { ServiceUnavailableError, ValidationError } from '../utils/errors';

const PRODUCT_CATALOG: Record<string, { type: 'membership' | 'points'; tier?: string; points?: number; legacy?: boolean }> = {
  'com.zhizhi.membership.monthly': { type: 'membership', tier: 'monthly' },
  'com.zhizhi.membership.yearly': { type: 'membership', tier: 'yearly' },
  // Launch US consumable credits packs (permanent, never expire — aligned with ASC 3.99 / 9.99 / 19.99 / 39.99 USD)
  'com.zhizhi.credits.120': { type: 'points', points: 120 },
  'com.zhizhi.credits.330': { type: 'points', points: 330 },
  'com.zhizhi.credits.720': { type: 'points', points: 720 },
  'com.zhizhi.credits.1600': { type: 'points', points: 1600 },
  // Draft/legacy SKUs retained for historical transaction fulfillment & refund reconciliation
  'com.zhizhi.credits.150': { type: 'points', points: 150, legacy: true },
  'com.zhizhi.credits.400': { type: 'points', points: 400, legacy: true },
  'com.zhizhi.credits.950': { type: 'points', points: 950, legacy: true },
  'com.zhizhi.credits.2100': { type: 'points', points: 2100, legacy: true },
  // Legacy SKUs retained for historical transaction fulfillment & refund reconciliation
  'com.zhizhi.points.small': { type: 'points', points: 60, legacy: true },
  'com.zhizhi.points.medium': { type: 'points', points: 180, legacy: true },
  'com.zhizhi.points.large': { type: 'points', points: 360, legacy: true },
};

type DecodedTransaction = Record<string, any> & {
  transactionId?: string;
  originalTransactionId?: string;
  productId?: string;
  appAccountToken?: string;
  purchaseDate?: number;
  signedDate?: number;
  expiresDate?: number;
  revocationDate?: number;
  environment?: string;
};

export type CommerceNotificationEnvironment = 'Production' | 'Sandbox';

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ValidationError(`${field} 不能为空`);
  }
  return value.trim();
}

function toIsoFromMillis(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return new Date(value).toISOString();
}

function decodeBase64UrlJson(value: string): any {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(normalized.length + ((4 - normalized.length % 4) % 4), '=');
  return JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
}

function decodeUnsignedJwsPayload<T = DecodedTransaction>(signedData: string, field = 'signed_transaction_info'): T {
  const parts = signedData.split('.');
  if (parts.length !== 3 || !parts[1]) {
    throw new ValidationError(`${field} 必须是 JWS Compact 格式`);
  }

  try {
    return decodeBase64UrlJson(parts[1]) as T;
  } catch {
    throw new ValidationError(`${field} payload 无法解析`);
  }
}

function configuredEnvironment(): Environment {
  const envValue = (process.env.APPLE_IAP_ENVIRONMENT || 'Sandbox').toLowerCase();
  return envValue === 'production' ? Environment.PRODUCTION
    : envValue === 'xcode' ? Environment.XCODE
    : envValue === 'localtesting' || envValue === 'local_testing' ? Environment.LOCAL_TESTING
    : Environment.SANDBOX;
}

const verifierCache = new Map<string, SignedDataVerifier>();

export function configuredVerifier(environment = configuredEnvironment()): SignedDataVerifier | null {
  const rawRoots = (process.env.APPLE_IAP_ROOT_CERTIFICATES_BASE64 || '')
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
  const bundleId = process.env.APPLE_IAP_BUNDLE_ID?.trim();
  if (!rawRoots.length || !bundleId) return null;

  const appAppleId = process.env.APPLE_IAP_APP_APPLE_ID
    ? Number(process.env.APPLE_IAP_APP_APPLE_ID)
    : undefined;

  const rootsHash = crypto.createHash('sha256').update(rawRoots.join(',')).digest('hex');
  const cacheKey = `${environment}|${bundleId}|${appAppleId ?? ''}|${rootsHash}`;
  const cached = verifierCache.get(cacheKey);
  if (cached) return cached;

  const roots = rawRoots.map((item) => Buffer.from(item, 'base64'));
  const verifier = new SignedDataVerifier(roots, true, environment, bundleId, appAppleId);
  verifierCache.set(cacheKey, verifier);
  return verifier;
}

export function isRetryableVerificationError(error: unknown): boolean {
  if (error instanceof VerificationException) {
    return error.status === VerificationStatus.RETRYABLE_VERIFICATION_FAILURE;
  }
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: unknown; name?: unknown; message?: unknown };
  const code = typeof err.code === 'string' ? err.code.toUpperCase() : '';
  if (['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) {
    return true;
  }
  const name = typeof err.name === 'string' ? err.name : '';
  if (name === 'AbortError' || name === 'FetchError') {
    return true;
  }
  return false;
}

function requiresSignedVerification(): boolean {
  return process.env.APPLE_IAP_REQUIRE_SIGNED_VERIFICATION === 'true'
    || process.env.NODE_ENV === 'production'
    || process.env.VERCEL_ENV === 'production';
}

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production';
}

function canDeliverSandboxTransaction(userId: string): boolean {
  if (!isProductionRuntime()) return true;
  if (process.env.COMMERCE_SANDBOX_DELIVERY_ENABLED !== 'true') return false;

  const allowedUserIds = new Set(
    (process.env.COMMERCE_SANDBOX_TEST_USER_IDS || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  );
  return allowedUserIds.has('*') || allowedUserIds.has(userId);
}

async function verifyOrDecodeTransaction(
  signedTransactionInfo: string,
  explicitEnvironment?: Environment,
): Promise<{
  payload: DecodedTransaction;
  source: string;
}> {
  const configured = configuredEnvironment();
  const environments = explicitEnvironment
    ? [explicitEnvironment]
    : configured === Environment.PRODUCTION
      ? [Environment.PRODUCTION, Environment.SANDBOX]
      : [configured];
  let hasVerifier = false;
  let lastVerificationError: unknown = null;

  for (const environment of environments) {
    const verifier = configuredVerifier(environment);
    if (!verifier) continue;
    hasVerifier = true;
    try {
      const payload = await verifier.verifyAndDecodeTransaction(signedTransactionInfo);
      return {
        payload: payload as DecodedTransaction,
        source: `apple_server_library:${environment}`,
      };
    } catch (error) {
      lastVerificationError = error;
    }
  }

  if (requiresSignedVerification()) {
    if (!hasVerifier) {
      throw new ValidationError('缺少 Apple IAP 服务端校验配置');
    }
    if (isRetryableVerificationError(lastVerificationError)) {
      throw new ServiceUnavailableError('Apple 交易签名在线校验暂时不可用，请稍后重试');
    }
    throw new ValidationError('Apple 交易签名校验失败');
  }
  if (lastVerificationError) {
    console.warn('[Commerce] Apple JWS verification failed, falling back to local decode:', lastVerificationError);
  }

  return {
    payload: decodeUnsignedJwsPayload(signedTransactionInfo),
    source: 'decoded_jws_unverified',
  };
}

async function verifyOrDecodeNotification(
  signedPayload: string,
  environment: Environment,
): Promise<ResponseBodyV2DecodedPayload> {
  const verifier = configuredVerifier(environment);
  if (verifier) {
    try {
      return await verifier.verifyAndDecodeNotification(signedPayload);
    } catch (error) {
      if (requiresSignedVerification()) {
        if (isRetryableVerificationError(error)) {
          throw new ServiceUnavailableError('Apple Server Notification 在线校验暂时不可用，请稍后重试');
        }
        throw new ValidationError('Apple Server Notification 签名校验失败');
      }
      console.warn('[Commerce] Apple notification verification failed, falling back to local decode:', error);
    }
  } else if (requiresSignedVerification()) {
    throw new ValidationError('缺少 Apple IAP 服务端校验配置');
  }

  return decodeUnsignedJwsPayload<ResponseBodyV2DecodedPayload>(signedPayload, 'signedPayload');
}

async function verifyOrDecodeRenewalInfo(
  signedRenewalInfo: string,
  environment: Environment,
): Promise<JWSRenewalInfoDecodedPayload> {
  const verifier = configuredVerifier(environment);
  if (verifier) {
    try {
      return await verifier.verifyAndDecodeRenewalInfo(signedRenewalInfo);
    } catch (error) {
      if (requiresSignedVerification()) {
        if (isRetryableVerificationError(error)) {
          throw new ServiceUnavailableError('Apple 续订信息在线校验暂时不可用，请稍后重试');
        }
        throw new ValidationError('Apple 续订信息签名校验失败');
      }
      console.warn('[Commerce] Apple renewal verification failed, falling back to local decode:', error);
    }
  } else if (requiresSignedVerification()) {
    throw new ValidationError('缺少 Apple IAP 服务端校验配置');
  }

  return decodeUnsignedJwsPayload<JWSRenewalInfoDecodedPayload>(signedRenewalInfo, 'signedRenewalInfo');
}

function validateDecodedTransaction(input: CommerceTransactionSyncInput, decoded: DecodedTransaction) {
  if (!decoded.transactionId || !decoded.originalTransactionId || !decoded.productId) {
    throw new ValidationError('signed_transaction_info 缺少交易标识或商品标识');
  }
  if (decoded.transactionId !== input.transaction_id) {
    throw new ValidationError('transaction_id 与 signed_transaction_info 不一致');
  }
  if (decoded.originalTransactionId !== input.original_transaction_id) {
    throw new ValidationError('original_transaction_id 与 signed_transaction_info 不一致');
  }
  if (decoded.productId !== input.product_id) {
    throw new ValidationError('product_id 与 signed_transaction_info 不一致');
  }
  if (!decoded.appAccountToken) {
    throw new ValidationError('signed_transaction_info 缺少 appAccountToken');
  }
  if (decoded.appAccountToken.toLowerCase() !== input.app_account_token.toLowerCase()) {
    throw new ValidationError('app_account_token 与 signed_transaction_info 不一致');
  }
  if (!toIsoFromMillis(decoded.purchaseDate)) {
    throw new ValidationError('signed_transaction_info 缺少有效 purchaseDate');
  }
}

function membershipStatus(
  decoded: DecodedTransaction,
  renewalInfo?: JWSRenewalInfoDecodedPayload | null,
): CommerceMembershipStatus {
  if (decoded.revocationDate) return 'revoked';

  const gracePeriodExpiresAt = toIsoFromMillis(renewalInfo?.gracePeriodExpiresDate);
  if (gracePeriodExpiresAt && new Date(gracePeriodExpiresAt).getTime() > Date.now()) {
    return 'grace_period';
  }
  if (renewalInfo?.isInBillingRetryPeriod) return 'billing_retry';

  const expiresAt = toIsoFromMillis(decoded.expiresDate);
  if (!expiresAt) return 'inactive';
  return new Date(expiresAt).getTime() > Date.now() ? 'active' : 'inactive';
}

function formatMembership(record: CommerceMembership | null) {
  if (!record) return null;
  return {
    status: record.status,
    tier: record.tier,
    product_id: record.product_id,
    original_transaction_id: record.original_transaction_id,
    expires_at: record.expires_at,
    environment: record.environment,
    will_auto_renew: record.will_auto_renew,
    grace_period_expires_at: record.grace_period_expires_at,
  };
}

function formatLedgerItem(item: CommercePointsLedgerItem) {
  return {
    id: item.id,
    type: item.type,
    delta: item.delta,
    balance_after: item.balance_after,
    source: item.source,
    source_id: item.source_id,
    created_at: item.created_at,
  };
}

function configuredApiClient(environment: Environment): AppStoreServerAPIClient | null {
  const issuerId = process.env.APPLE_IAP_ISSUER_ID?.trim();
  const keyId = process.env.APPLE_IAP_KEY_ID?.trim();
  const rawPrivateKey = process.env.APPLE_IAP_PRIVATE_KEY_P8?.trim();
  const bundleId = process.env.APPLE_IAP_BUNDLE_ID?.trim();
  if (!issuerId || !keyId || !rawPrivateKey || !bundleId) return null;
  const signingKey = rawPrivateKey.includes('BEGIN PRIVATE KEY')
    ? rawPrivateKey.replace(/\\n/g, '\n')
    : Buffer.from(rawPrivateKey, 'base64').toString('utf8');
  return new AppStoreServerAPIClient(signingKey, keyId, issuerId, bundleId, environment);
}

async function currentStatus(userId: string) {
  const account = await commerceRepository.findAccountByUser(userId)
    || await commerceRepository.upsertAccountToken(userId, crypto.randomUUID());
  const membership = await commerceRepository.getLatestMembership(userId);
  const points = await commerceRepository.getPointsBalance(userId);

  return {
    membership: formatMembership(membership),
    access: await getContentAccess(userId),
    points: {
      balance: points.balance,
      reserved_balance: points.reserved_balance,
      available_balance: points.available_balance,
      refund_debt: points.refund_debt,
      updated_at: points.updated_at,
    },
    store: {
      app_account_token: account.app_account_token,
      purchases_enabled: process.env.COMMERCE_PURCHASES_ENABLED === 'true',
    },
  };
}

export async function getCommerceStatus(userId: string) {
  return currentStatus(userId);
}

async function deliverCommerceTransaction(input: CommerceTransactionSyncInput, userId: string, options: {
  decoded: DecodedTransaction;
  source: string;
  renewalInfo?: JWSRenewalInfoDecodedPayload | null;
}) {
  const { decoded, source, renewalInfo } = options;
  if (String(decoded.environment || '').toLowerCase() === 'sandbox'
      && !canDeliverSandboxTransaction(userId)) {
    throw new ValidationError('Sandbox 交易只允许显式配置的测试账号');
  }
  const catalogItem = PRODUCT_CATALOG[input.product_id];
  if (!catalogItem) {
    throw new ValidationError('不支持的商品 ID');
  }

  validateDecodedTransaction(input, decoded);
  if (catalogItem.type === 'membership' && !toIsoFromMillis(decoded.expiresDate)) {
    throw new ValidationError('订阅交易缺少有效 expiresDate');
  }

  const purchaseDate = toIsoFromMillis(decoded.purchaseDate)!;
  const revokedAt = toIsoFromMillis(decoded.revocationDate);
  const resolvedMembershipStatus = catalogItem.type === 'membership'
    ? membershipStatus(decoded, renewalInfo)
    : null;

  let resolvedWillAutoRenew = false;
  if (catalogItem.type === 'membership') {
    if (renewalInfo != null) {
      resolvedWillAutoRenew = renewalInfo.autoRenewStatus === AutoRenewStatus.ON;
    } else if (resolvedMembershipStatus === 'revoked' || resolvedMembershipStatus === 'inactive' || revokedAt != null) {
      resolvedWillAutoRenew = false;
    } else {
      const existingMembership = await commerceRepository.getLatestMembership(userId);
      if (existingMembership && existingMembership.original_transaction_id === input.original_transaction_id) {
        resolvedWillAutoRenew = existingMembership.will_auto_renew;
      } else {
        resolvedWillAutoRenew = true;
      }
    }
  }

  const processed = await commerceRepository.processTransaction({
    transaction_id: input.transaction_id,
    original_transaction_id: input.original_transaction_id,
    user_id: userId,
    product_id: input.product_id,
    product_type: catalogItem.type,
    app_account_token: input.app_account_token,
    purchase_date: purchaseDate,
    environment: decoded.environment || null,
    signed_transaction_info: input.signed_transaction_info,
    verification_source: source,
    raw_payload: decoded,
    membership_status: resolvedMembershipStatus,
    membership_tier: catalogItem.type === 'membership' ? catalogItem.tier || null : null,
    expires_at: catalogItem.type === 'membership' ? toIsoFromMillis(decoded.expiresDate) : null,
    revoked_at: catalogItem.type === 'membership' ? revokedAt : null,
    will_auto_renew: resolvedWillAutoRenew,
    grace_period_expires_at: catalogItem.type === 'membership'
      ? toIsoFromMillis(renewalInfo?.gracePeriodExpiresDate)
      : null,
    points_delta: catalogItem.type === 'points'
      ? (revokedAt ? -(catalogItem.points || 0) : catalogItem.points || 0)
      : null,
  });

  if (catalogItem.type === 'membership') {
    const welcome = processed.welcome_grant ?? null;
    return {
      accepted: true,
      duplicate: processed.duplicate,
      membership: formatMembership(processed.membership),
      access: await getContentAccess(userId),
      points: welcome
        ? {
            delta: welcome.delta,
            balance: welcome.balance_after,
            ledger_entry_id: welcome.id,
          }
        : null,
    };
  }

  if (!processed.points) {
    throw new Error('积分交易处理完成但缺少账本结果');
  }

  return {
    accepted: true,
    duplicate: processed.duplicate,
    access: await getContentAccess(userId),
    membership: null,
    points: {
      delta: processed.duplicate && !revokedAt ? null : processed.points.delta,
      balance: processed.points.balance_after,
      ledger_entry_id: processed.points.id,
    },
  };
}

export async function syncCommerceTransaction(userId: string, rawInput: any) {
  const input: CommerceTransactionSyncInput = {
    transaction_id: requiredString(rawInput?.transaction_id, 'transaction_id'),
    original_transaction_id: requiredString(rawInput?.original_transaction_id, 'original_transaction_id'),
    product_id: requiredString(rawInput?.product_id, 'product_id'),
    purchase_date: requiredString(rawInput?.purchase_date, 'purchase_date'),
    app_account_token: requiredString(rawInput?.app_account_token, 'app_account_token'),
    signed_transaction_info: requiredString(rawInput?.signed_transaction_info, 'signed_transaction_info'),
  };

  if (!isUuid(input.app_account_token)) {
    throw new ValidationError('app_account_token 必须是 UUID');
  }

  // Stop new points offers in the storefront, while fulfilling already-paid unfinished transactions.
  const { payload, source } = await verifyOrDecodeTransaction(input.signed_transaction_info);
  return deliverCommerceTransaction(input, userId, { decoded: payload, source });
}

function notificationEnvironment(value: CommerceNotificationEnvironment): Environment {
  return value === 'Production' ? Environment.PRODUCTION : Environment.SANDBOX;
}

async function resolveNotificationIdentity(decoded: DecodedTransaction): Promise<{
  userId: string;
  appAccountToken: string;
}> {
  if (decoded.appAccountToken) {
    const account = await commerceRepository.findAccountByToken(decoded.appAccountToken);
    if (account) {
      return { userId: account.user_id, appAccountToken: account.app_account_token };
    }
  }

  if (decoded.transactionId) {
    const transaction = await commerceRepository.findTransactionById(decoded.transactionId);
    if (transaction) {
      return { userId: transaction.user_id, appAccountToken: transaction.app_account_token };
    }
  }

  if (decoded.originalTransactionId) {
    const transaction = await commerceRepository.findTransactionByOriginalId(decoded.originalTransactionId);
    if (transaction) {
      return { userId: transaction.user_id, appAccountToken: transaction.app_account_token };
    }
  }

  throw new ServiceUnavailableError('暂时无法把 Apple 通知关联到用户，等待客户端首次同步', {
    code: 'COMMERCE_NOTIFICATION_USER_UNRESOLVED',
  });
}

export async function processAppStoreNotification(
  rawInput: any,
  expectedEnvironment: CommerceNotificationEnvironment,
) {
  const signedPayload = requiredString(rawInput?.signedPayload, 'signedPayload');
  const environment = notificationEnvironment(expectedEnvironment);
  const notification = await verifyOrDecodeNotification(signedPayload, environment);
  const notificationType = String(notification.notificationType || 'UNKNOWN');
  const subtype = notification.subtype ? String(notification.subtype) : null;
  const notificationUUID = notification.notificationUUID || null;
  const actualEnvironment = notification.data?.environment
    ? String(notification.data.environment).toLowerCase()
    : null;

  if (actualEnvironment && actualEnvironment !== expectedEnvironment.toLowerCase()) {
    throw new ValidationError('Apple 通知环境与接收端点不一致');
  }

  if (notificationType === 'TEST') {
    return {
      accepted: true,
      ignored: true,
      notification_uuid: notificationUUID,
      notification_type: notificationType,
      subtype,
    };
  }

  if (notificationType === 'CONSUMPTION_REQUEST') {
    const signedTx = notification.data?.signedTransactionInfo;
    if (!signedTx) {
      return {
        accepted: true,
        ignored: true,
        notification_uuid: notificationUUID,
        notification_type: notificationType,
        subtype,
        reason: 'consumption_request_missing_transaction',
      };
    }

    const { payload: decodedTx } = await verifyOrDecodeTransaction(signedTx, environment);
    const txId = requiredString(decodedTx.transactionId, 'transactionId');
    let resolvedUserId: string | null = null;
    try {
      const identity = await resolveNotificationIdentity(decodedTx);
      resolvedUserId = identity.userId;
    } catch {
      resolvedUserId = null;
    }

    const milliunits = resolvedUserId
      ? await commerceRepository.computeTransactionConsumptionMilliunits(resolvedUserId, txId)
      : 0;
    const refundPreference = milliunits >= 50_000
      ? RefundPreference.DECLINE
      : milliunits > 0
        ? RefundPreference.GRANT_PRORATED
        : RefundPreference.GRANT_FULL;

    const consumptionRequest: ConsumptionRequest = {
      customerConsented: true,
      consumptionPercentage: milliunits,
      deliveryStatus: DeliveryStatus.DELIVERED,
      refundPreference,
      sampleContentProvided: true,
    };

    const apiClient = configuredApiClient(environment);
    if (!apiClient) {
      await commerceRepository.logAppleConsumption({
        user_id: resolvedUserId,
        transaction_id: txId,
        notification_uuid: notificationUUID,
        environment: expectedEnvironment,
        consumption_milliunits: milliunits,
        request_payload: consumptionRequest as unknown as Record<string, unknown>,
        status: 'skipped',
        error_message: 'Apple App Store Server API credentials not configured',
      });
      return {
        accepted: true,
        ignored: false,
        notification_uuid: notificationUUID,
        notification_type: notificationType,
        subtype,
        consumption_reported: false,
        consumption_milliunits: milliunits,
        reason: 'apple_api_client_not_configured',
      };
    }

    try {
      await apiClient.sendConsumptionInformation(txId, consumptionRequest);
      await commerceRepository.logAppleConsumption({
        user_id: resolvedUserId,
        transaction_id: txId,
        notification_uuid: notificationUUID,
        environment: expectedEnvironment,
        consumption_milliunits: milliunits,
        request_payload: consumptionRequest as unknown as Record<string, unknown>,
        status: 'sent',
      });
      return {
        accepted: true,
        ignored: false,
        notification_uuid: notificationUUID,
        notification_type: notificationType,
        subtype,
        consumption_reported: true,
        consumption_milliunits: milliunits,
      };
    } catch (error) {
      await commerceRepository.logAppleConsumption({
        user_id: resolvedUserId,
        transaction_id: txId,
        notification_uuid: notificationUUID,
        environment: expectedEnvironment,
        consumption_milliunits: milliunits,
        request_payload: consumptionRequest as unknown as Record<string, unknown>,
        status: 'failed',
        error_message: error instanceof Error ? error.message.slice(0, 500) : String(error),
      });
      throw new ServiceUnavailableError('上报 Apple 消费证明失败，等待重试');
    }
  }

  const signedTransactionInfo = notification.data?.signedTransactionInfo;
  if (!signedTransactionInfo) {
    return {
      accepted: true,
      ignored: true,
      notification_uuid: notificationUUID,
      notification_type: notificationType,
      subtype,
      reason: 'notification_has_no_transaction',
    };
  }

  const { payload: decoded, source } = await verifyOrDecodeTransaction(
    signedTransactionInfo,
    environment,
  );
  const renewalInfo = notification.data?.signedRenewalInfo
    ? await verifyOrDecodeRenewalInfo(notification.data.signedRenewalInfo, environment)
    : null;

  const identity = await resolveNotificationIdentity(decoded);
  const notificationContext = {
    signedDate: notification.signedDate || null,
    notificationUUID,
    notificationType,
    subtype,
  };
  const decodedWithAccountToken: DecodedTransaction = {
    ...decoded,
    appAccountToken: decoded.appAccountToken || identity.appAccountToken,
    notificationContext,
  };
  const input: CommerceTransactionSyncInput = {
    transaction_id: requiredString(decoded.transactionId, 'transactionId'),
    original_transaction_id: requiredString(decoded.originalTransactionId, 'originalTransactionId'),
    product_id: requiredString(decoded.productId, 'productId'),
    purchase_date: requiredString(toIsoFromMillis(decoded.purchaseDate), 'purchaseDate'),
    app_account_token: identity.appAccountToken,
    signed_transaction_info: signedTransactionInfo,
  };
  if (!isUuid(input.app_account_token)) {
    throw new ValidationError('Apple 通知中的 appAccountToken 必须是 UUID');
  }

  const delivery = await deliverCommerceTransaction(input, identity.userId, {
    decoded: decodedWithAccountToken,
    source: `apple_server_notification:${source}`,
    renewalInfo,
  });

  return {
    accepted: true,
    ignored: false,
    notification_uuid: notificationUUID,
    notification_type: notificationType,
    subtype,
    duplicate: delivery.duplicate,
  };
}

export async function listCommercePointsLedger(userId: string, rawQuery: Record<string, any>) {
  const page = Math.max(1, Number(rawQuery.page || 1));
  const pageSize = Math.min(50, Math.max(1, Number(rawQuery.page_size || 20)));
  const { items, total } = await commerceRepository.listPointsLedger(userId, page, pageSize);

  return {
    items: items.map(formatLedgerItem),
    total,
    page,
    page_size: pageSize,
    total_pages: Math.ceil(total / pageSize),
  };
}

export async function consumeCommercePoints(_userId: string, _rawInput: any) {
  throw new ValidationError('本版本不启用积分消费');
}
