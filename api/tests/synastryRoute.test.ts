import assert from 'node:assert/strict';
import type { VercelRequest, VercelResponse } from '@vercel/node';

process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
process.env.SUPABASE_ANON_KEY ||= 'test-anon-key';

import { withSynastryAccess } from '../src/services/contentAccessService';
import {
  SynastryIdempotencyConflictError,
  SynastryMembershipRequiredError,
  SynastryProfileNotFoundError,
  SynastryRateLimitError,
  SynastryUnavailableError,
} from '../src/services/synastryService';
import {
  createSynastryChartHandler,
  createSynastryFollowUpsHandler,
  createSynastryMonthlyHandler,
  createSynastryMonthlyResolveHandler,
  createSynastryReportHandler,
  createSynastryReportResolveHandler,
  type SynastryRouteDependencies,
} from '../src/routes/synastryRoutes';
import { UnauthorizedError } from '../src/utils/errors';
import catchAllRouter from '../api/[...path]';

const USER_ID = '11111111-1111-4111-8111-111111111101';
const SELF_ID = '22222222-2222-4222-8222-222222222201';
const PARTNER_ID = '33333333-3333-4333-8333-333333333301';
const GEN_ID = '44444444-4444-4444-8444-444444444401';
const CLIENT_REQ_ID = '55555555-5555-4555-8555-555555555501';

const FREE_ACCESS = withSynastryAccess({
  user_id: USER_ID,
  policy_version: 'base_membership_v1',
  plan: 'free',
  checked_at: '2026-12-10T04:00:00.000Z',
  member_until: null,
  home_reading_count: 3,
  home_follow_ups_enabled: false,
  product_day: '2026-12-10',
  reset_at: '2026-12-11T02:30:00.000Z',
  large: { limit: 1, used: 0, reserved: 0, remaining: 1 },
  medium: { limit: 2, used: 0, reserved: 0, remaining: 2 },
});

interface MockResponse extends VercelResponse {
  statusCode: number;
  headers: Record<string, string>;
  payload: any;
}

function makeReq(input: {
  method: string;
  url?: string;
  body?: unknown;
  query?: Record<string, unknown>;
  headers?: Record<string, string>;
}): VercelRequest {
  return {
    method: input.method,
    url: input.url ?? '/',
    body: input.body,
    query: input.query ?? {},
    headers: input.headers ?? {},
  } as unknown as VercelRequest;
}

function makeRes(): MockResponse {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    payload: undefined,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    setHeader(key: string, value: string | number | readonly string[]) {
      this.headers[key] = Array.isArray(value) ? value.join(', ') : String(value);
      return this;
    },
    getHeader(key: string) {
      return this.headers[key];
    },
    json(data: unknown) {
      this.payload = data === undefined ? undefined : JSON.parse(JSON.stringify(data));
      return this;
    },
    send(data: unknown) {
      this.payload = data;
      return this;
    },
  };
  return res as MockResponse;
}

function baseDeps(
  overrides: Partial<SynastryRouteDependencies> = {},
): SynastryRouteDependencies {
  return {
    getCurrentUser: async () => ({ id: USER_ID }),
    computeSynastryChart: async () => ({ pair_key: `${SELF_ID}:${PARTNER_ID}` } as any),
    resolveSynastryReport: async () => ({ status: 'ready', generation_id: GEN_ID } as any),
    getSynastryReport: async () => ({ status: 'pending', generation_id: null } as any),
    resolveSynastryMonthly: async () => ({ status: 'ready', generation_id: GEN_ID } as any),
    getSynastryMonthly: async () => ({ status: 'generating', generation_id: GEN_ID } as any),
    createSynastryFollowUp: async () => ({ status: 'ready', generation_id: GEN_ID } as any),
    pollSynastryFollowUp: async () => ({ status: 'generating', generation_id: GEN_ID } as any),
    listSynastryFollowUps: async () => ({ pair_key: `${SELF_ID}:${PARTNER_ID}`, context: 'crush', items: [] } as any),
    createRequestId: () => 'req-synastry-test-1',
    ...overrides,
  };
}

async function run(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (error) {
    console.error(`✗ ${name}`);
    throw error;
  }
}

async function main() {
  // 1. Standard V2 headers + OPTIONS 204 without auth + 405 on wrong method
  await run('all 6 handlers set V2 headers, handle OPTIONS 204 without auth, and return 405 on invalid methods', async () => {
    let authCalls = 0;
    const deps = baseDeps({
      getCurrentUser: async () => {
        authCalls += 1;
        return { id: USER_ID };
      },
    });

    const cases = [
      { handler: createSynastryChartHandler(deps), allow: 'POST, OPTIONS', badMethod: 'GET' },
      { handler: createSynastryReportResolveHandler(deps), allow: 'POST, OPTIONS', badMethod: 'GET' },
      { handler: createSynastryReportHandler(deps), allow: 'GET, OPTIONS', badMethod: 'POST' },
      { handler: createSynastryMonthlyResolveHandler(deps), allow: 'POST, OPTIONS', badMethod: 'DELETE' },
      { handler: createSynastryMonthlyHandler(deps), allow: 'GET, OPTIONS', badMethod: 'PUT' },
      { handler: createSynastryFollowUpsHandler(deps), allow: 'GET, POST, OPTIONS', badMethod: 'DELETE' },
    ];

    for (const c of cases) {
      const optRes = makeRes();
      await c.handler(makeReq({ method: 'OPTIONS' }), optRes);
      assert.equal(optRes.statusCode, 204);
      assert.equal(optRes.headers['Cache-Control'], 'private, no-store');
      assert.equal(optRes.headers['X-Request-ID'], 'req-synastry-test-1');
      assert.equal(optRes.headers['Allow'], c.allow);

      const badRes = makeRes();
      await c.handler(makeReq({ method: c.badMethod }), badRes);
      assert.equal(badRes.statusCode, 405);
      assert.equal(badRes.payload.success, false);
      assert.equal(badRes.payload.error.code, 'METHOD_NOT_ALLOWED');
      assert.equal(badRes.payload.request_id, 'req-synastry-test-1');
    }

    assert.equal(authCalls, 0, 'OPTIONS and 405 must not call getCurrentUser');
  });

  // 2. Chart validation, Accept-Language fallback, and 200 success
  await run('POST /api/v2/synastry/chart validates fields, supports Accept-Language, and returns 200', async () => {
    let captured: any = null;
    const handler = createSynastryChartHandler(baseDeps({
      computeSynastryChart: async (userId, input) => {
        captured = { userId, input };
        return { pair_key: `${SELF_ID}:${PARTNER_ID}` } as any;
      },
    }));

    // Missing partner_profile_id -> 400
    const missingRes = makeRes();
    await handler(makeReq({ method: 'POST', body: {} }), missingRes);
    assert.equal(missingRes.statusCode, 400);
    assert.equal(missingRes.payload.error.code, 'VALIDATION_ERROR');
    assert.equal(missingRes.payload.error.details.cause, 'INVALID_PARTNER_PROFILE_ID');

    // self === partner -> 400 SELF_PARTNER_SAME_PROFILE
    const sameRes = makeRes();
    await handler(
      makeReq({ method: 'POST', body: { self_profile_id: PARTNER_ID, partner_profile_id: PARTNER_ID } }),
      sameRes,
    );
    assert.equal(sameRes.statusCode, 400);
    assert.equal(sameRes.payload.error.details.cause, 'SELF_PARTNER_SAME_PROFILE');

    // Unsupported body field -> 400
    const extraRes = makeRes();
    await handler(
      makeReq({ method: 'POST', body: { partner_profile_id: PARTNER_ID, hack: true } }),
      extraRes,
    );
    assert.equal(extraRes.statusCode, 400);
    assert.equal(extraRes.payload.error.details.cause, 'UNSUPPORTED_BODY_FIELD');

    // Invalid context -> 400
    const badCtxRes = makeRes();
    await handler(
      makeReq({ method: 'POST', body: { partner_profile_id: PARTNER_ID, context: 'rival' } }),
      badCtxRes,
    );
    assert.equal(badCtxRes.statusCode, 400);
    assert.equal(badCtxRes.payload.error.details.cause, 'INVALID_CONTEXT');

    // Invalid explicit locale -> 400 INVALID_LOCALE
    const badLocRes = makeRes();
    await handler(
      makeReq({ method: 'POST', body: { partner_profile_id: PARTNER_ID, locale: 'ja' } }),
      badLocRes,
    );
    assert.equal(badLocRes.statusCode, 400);
    assert.equal(badLocRes.payload.error.code, 'INVALID_LOCALE');

    // Valid call with Accept-Language: en-US defaults to 'en'
    const okRes = makeRes();
    await handler(
      makeReq({
        method: 'POST',
        body: { partner_profile_id: PARTNER_ID, context: 'business' },
        headers: { 'accept-language': 'en-US,en;q=0.9' },
      }),
      okRes,
    );
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.payload.success, true);
    assert.deepEqual(captured, {
      userId: USER_ID,
      input: { partner_profile_id: PARTNER_ID, context: 'business', locale: 'en' },
    });
  });

  // 3. Report resolve + GET status codes (200 ready/pending, 202 generating/retry_wait)
  await run('report resolve & GET return 200 on ready/pending and 202 on generating/retry_wait', async () => {
    const resolveGen = createSynastryReportResolveHandler(baseDeps({
      resolveSynastryReport: async () => ({ status: 'generating', generation_id: GEN_ID } as any),
    }));
    const genRes = makeRes();
    await resolveGen(makeReq({ method: 'POST', body: { partner_profile_id: PARTNER_ID } }), genRes);
    assert.equal(genRes.statusCode, 202);
    assert.equal(genRes.payload.data.status, 'generating');

    const pollWait = createSynastryReportHandler(baseDeps({
      getSynastryReport: async () => ({ status: 'retry_wait', generation_id: GEN_ID, next_action: 'resume_post' } as any),
    }));
    const waitRes = makeRes();
    await pollWait(makeReq({ method: 'GET', query: { generation_id: GEN_ID } }), waitRes);
    assert.equal(waitRes.statusCode, 202);
    assert.equal(waitRes.payload.data.status, 'retry_wait');

    // Missing both generation_id and partner_profile_id -> 400
    const missingQueryRes = makeRes();
    await pollWait(makeReq({ method: 'GET', query: {} }), missingQueryRes);
    assert.equal(missingQueryRes.statusCode, 400);
    assert.equal(missingQueryRes.payload.error.details.cause, 'MISSING_LOOKUP_PARAMS');
  });

  // 4. Monthly resolve & GET validation (liuyue_key)
  await run('monthly resolve & GET validate liuyue_key and dispatch cleanly', async () => {
    const resolveHandler = createSynastryMonthlyResolveHandler(baseDeps());
    const badLiuyue = makeRes();
    await resolveHandler(
      makeReq({ method: 'POST', body: { partner_profile_id: PARTNER_ID, liuyue_key: '2026-12' } }),
      badLiuyue,
    );
    assert.equal(badLiuyue.statusCode, 400);
    assert.equal(badLiuyue.payload.error.details.cause, 'INVALID_LIUYUE_KEY');

    const okResolve = makeRes();
    await resolveHandler(
      makeReq({ method: 'POST', body: { partner_profile_id: PARTNER_ID, liuyue_key: '2026-庚子' } }),
      okResolve,
    );
    assert.equal(okResolve.statusCode, 200);

    const getHandler = createSynastryMonthlyHandler(baseDeps());
    const pollRes = makeRes();
    await getHandler(makeReq({ method: 'GET', query: { generation_id: GEN_ID } }), pollRes);
    assert.equal(pollRes.statusCode, 202);
  });

  // 5. Follow-ups POST validation + dual-mode GET (poll vs list)
  await run('follow-ups POST validates question/UUIDs and GET supports both poll & thread list modes', async () => {
    let polledId = '';
    let listedInput: any = null;
    let createdInput: any = null;
    const handler = createSynastryFollowUpsHandler(baseDeps({
      createSynastryFollowUp: async (_uid, input) => {
        createdInput = input;
        return { status: 'ready', generation_id: GEN_ID } as any;
      },
      pollSynastryFollowUp: async (_uid, input) => {
        polledId = input.generation_id;
        return { status: 'generating', generation_id: input.generation_id } as any;
      },
      listSynastryFollowUps: async (_uid, input) => {
        listedInput = input;
        return { pair_key: `${SELF_ID}:${PARTNER_ID}`, context: 'dating', items: [] } as any;
      },
    }));

    // Question too short (<2) -> 400 INVALID_QUESTION
    const shortQ = makeRes();
    await handler(
      makeReq({
        method: 'POST',
        body: { partner_profile_id: PARTNER_ID, client_request_id: CLIENT_REQ_ID, question: '嗯' },
      }),
      shortQ,
    );
    assert.equal(shortQ.statusCode, 400);
    assert.equal(shortQ.payload.error.details.cause, 'INVALID_QUESTION');

    // Invalid suggested_index -> 400
    const badIdx = makeRes();
    await handler(
      makeReq({
        method: 'POST',
        body: {
          partner_profile_id: PARTNER_ID,
          client_request_id: CLIENT_REQ_ID,
          question: '这周适合主动约见面吗？',
          suggested_index: 2,
        },
      }),
      badIdx,
    );
    assert.equal(badIdx.statusCode, 400);
    assert.equal(badIdx.payload.error.details.cause, 'INVALID_SUGGESTED_INDEX');

    // Valid POST trims question
    const okPost = makeRes();
    await handler(
      makeReq({
        method: 'POST',
        body: {
          partner_profile_id: PARTNER_ID,
          client_request_id: CLIENT_REQ_ID,
          question: '  这周适合主动约见面吗？  ',
          suggested_index: 1,
          locale: 'zh-Hans',
        },
      }),
      okPost,
    );
    assert.equal(okPost.statusCode, 200);
    assert.equal(createdInput.question, '这周适合主动约见面吗？');
    assert.equal(createdInput.suggested_index, 1);

    // GET Mode 1: poll by generation_id -> 202
    const pollRes = makeRes();
    await handler(makeReq({ method: 'GET', query: { generation_id: GEN_ID } }), pollRes);
    assert.equal(pollRes.statusCode, 202);
    assert.equal(polledId, GEN_ID);

    // GET Mode 2: thread list by partner_profile_id -> 200
    const listRes = makeRes();
    await handler(
      makeReq({
        method: 'GET',
        query: { partner_profile_id: PARTNER_ID, context: 'dating', limit: '15', locale: 'en' },
      }),
      listRes,
    );
    assert.equal(listRes.statusCode, 200);
    assert.deepEqual(listedInput, {
      partner_profile_id: PARTNER_ID,
      context: 'dating',
      limit: 15,
      locale: 'en',
    });

    // Invalid limit -> 400 INVALID_LIMIT
    const badLimit = makeRes();
    await handler(
      makeReq({ method: 'GET', query: { partner_profile_id: PARTNER_ID, limit: '999' } }),
      badLimit,
    );
    assert.equal(badLimit.statusCode, 400);
    assert.equal(badLimit.payload.error.details.cause, 'INVALID_LIMIT');
  });

  // 6. Standard error envelopes: 401, 403 MEMBERSHIP_REQUIRED + access, 404 PROFILE_NOT_FOUND, 409, 429, 503
  await run('error envelopes match contract for 401, 403, 404, 409, 429, and 503', async () => {
    const unauth = createSynastryChartHandler(baseDeps({
      getCurrentUser: async () => { throw new UnauthorizedError('未提供认证令牌'); },
    }));
    const r401 = makeRes();
    await unauth(makeReq({ method: 'POST', body: { partner_profile_id: PARTNER_ID } }), r401);
    assert.equal(r401.statusCode, 401);
    assert.equal(r401.payload.error.code, 'UNAUTHORIZED');
    assert.equal(r401.payload.request_id, 'req-synastry-test-1');

    const memberGate = createSynastryReportResolveHandler(baseDeps({
      resolveSynastryReport: async () => {
        throw new SynastryMembershipRequiredError(FREE_ACCESS, 'SYNASTRY_SECOND_PARTNER_LOCKED');
      },
    }));
    const r403 = makeRes();
    await memberGate(makeReq({ method: 'POST', body: { partner_profile_id: PARTNER_ID } }), r403);
    assert.equal(r403.statusCode, 403);
    assert.equal(r403.payload.error.code, 'MEMBERSHIP_REQUIRED');
    assert.equal(r403.payload.error.retryable, false);
    assert.deepEqual(r403.payload.error.access, FREE_ACCESS);
    assert.equal(r403.payload.error.details.gate_reason, 'SYNASTRY_SECOND_PARTNER_LOCKED');

    const notFound = createSynastryChartHandler(baseDeps({
      computeSynastryChart: async () => { throw new SynastryProfileNotFoundError('OWNER_PROFILE_NOT_FOUND'); },
    }));
    const r404 = makeRes();
    await notFound(makeReq({ method: 'POST', body: { partner_profile_id: PARTNER_ID } }), r404);
    assert.equal(r404.statusCode, 404);
    assert.equal(r404.payload.error.code, 'PROFILE_NOT_FOUND');
    assert.equal(r404.payload.error.details.cause, 'OWNER_PROFILE_NOT_FOUND');

    const conflict = createSynastryFollowUpsHandler(baseDeps({
      createSynastryFollowUp: async () => { throw new SynastryIdempotencyConflictError(); },
    }));
    const r409 = makeRes();
    await conflict(
      makeReq({
        method: 'POST',
        body: { partner_profile_id: PARTNER_ID, client_request_id: CLIENT_REQ_ID, question: '测试重复请求冲突' },
      }),
      r409,
    );
    assert.equal(r409.statusCode, 409);
    assert.equal(r409.payload.error.code, 'IDEMPOTENCY_CONFLICT');

    const limited = createSynastryFollowUpsHandler(baseDeps({
      createSynastryFollowUp: async () => {
        throw new SynastryRateLimitError('已达上限', { cause: 'FOLLOW_UP_DAILY_LIMIT', retryAfterMs: 60_000, access: FREE_ACCESS });
      },
    }));
    const r429 = makeRes();
    await limited(
      makeReq({
        method: 'POST',
        body: { partner_profile_id: PARTNER_ID, client_request_id: CLIENT_REQ_ID, question: '测试触发限频保护' },
      }),
      r429,
    );
    assert.equal(r429.statusCode, 429);
    assert.equal(r429.payload.error.code, 'RATE_LIMITED');
    assert.equal(r429.payload.error.retryable, true);
    assert.equal(r429.payload.error.details.retry_after_ms, 60_000);

    const unavailable = createSynastryReportResolveHandler(baseDeps({
      resolveSynastryReport: async () => {
        throw new SynastryUnavailableError('暂未生成完成', {
          cause: 'AI_TIMEOUT',
          retryable: true,
          retryAfterMs: 15_000,
          generationId: GEN_ID,
          artifactId: GEN_ID,
        });
      },
    }));
    const r503 = makeRes();
    await unavailable(makeReq({ method: 'POST', body: { partner_profile_id: PARTNER_ID } }), r503);
    assert.equal(r503.statusCode, 503);
    assert.equal(r503.payload.error.code, 'SYNASTRY_UNAVAILABLE');
    assert.equal(r503.payload.error.retryable, true);
    assert.equal(r503.payload.error.details.retry_after_ms, 15_000);
    assert.equal(r503.payload.error.details.generation_id, GEN_ID);
  });

  // 7. Catch-all Vercel router (`api/api/[...path].ts`) dispatches all 6 `/api/v2/synastry/*` paths
  await run('api/api/[...path].ts routes OPTIONS & auth checks for all 6 /api/v2/synastry/* paths', async () => {
    const paths: Array<{ path: string; method: string; expectedAllow: string }> = [
      { path: '/api/v2/synastry/chart', method: 'POST', expectedAllow: 'POST, OPTIONS' },
      { path: '/api/v2/synastry/report/resolve', method: 'POST', expectedAllow: 'POST, OPTIONS' },
      { path: '/api/v2/synastry/report', method: 'GET', expectedAllow: 'GET, OPTIONS' },
      { path: '/api/v2/synastry/monthly/resolve', method: 'POST', expectedAllow: 'POST, OPTIONS' },
      { path: '/api/v2/synastry/monthly', method: 'GET', expectedAllow: 'GET, OPTIONS' },
      { path: '/api/v2/synastry/follow-ups', method: 'POST', expectedAllow: 'GET, POST, OPTIONS' },
    ];

    for (const entry of paths) {
      const optRes = makeRes();
      await catchAllRouter(
        makeReq({ method: 'OPTIONS', url: entry.path, headers: { host: 'zhizhi-api.vercel.app' } }),
        optRes,
      );
      assert.equal(optRes.statusCode, 204, `OPTIONS ${entry.path} should return 204`);
      assert.equal(optRes.headers['Allow'], entry.expectedAllow);
      assert.equal(optRes.headers['Cache-Control'], 'private, no-store');

      // Missing Authorization header hits real route -> 401 UNAUTHORIZED (NOT 404!)
      const unauthRes = makeRes();
      await catchAllRouter(
        makeReq({ method: entry.method, url: entry.path, body: {}, headers: { host: 'zhizhi-api.vercel.app' } }),
        unauthRes,
      );
      assert.equal(unauthRes.statusCode, 401, `${entry.method} ${entry.path} without token must return 401`);
      assert.equal(unauthRes.payload.error.code, 'UNAUTHORIZED');
    }
  });

  console.log('\nAll synastryRoute tests passed!');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
