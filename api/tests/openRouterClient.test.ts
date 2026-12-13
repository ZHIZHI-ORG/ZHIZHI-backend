import assert from 'node:assert/strict';
import {
  AiProviderError,
  AiTransportRequest,
  OpenRouterClient,
  readAiExecutionMeta,
  readAiText,
  readAiUsage,
} from '../src/utils/openRouterClient';
import { resolveAiExecutionPlan } from '../src/utils/aiModelRouter';
import { withSharedSystemPrefix, ZHIZHI_SHARED_SYSTEM_PREFIX } from '../src/utils/aiSharedSystemPrefix';
import { generateDailyFortune, generateDrilldownAnswer } from '../src/utils/fortuneAi';

const request: AiTransportRequest = {
  model: 'google/gemini-3.8-flash', timeoutMs: 2_000,
  systemPrompt: 'Only use supplied facts.', userPrompt: 'Generate one result.',
  generationConfig: {
    temperature: 0, topP: 0.9, maxOutputTokens: 16384, reasoningEffort: 'low',
    jsonSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false },
  },
};
const completion = {
  choices: [{ finish_reason: 'stop', message: { content: '{"title":"真实结果"}', reasoning: 'Private reasoning', reasoning_details: [{ text: 'Private' }] } }],
  usage: {
    prompt_tokens: 100, completion_tokens: 75, total_tokens: 175,
    prompt_tokens_details: { cached_tokens: 40 },
    completion_tokens_details: { reasoning_tokens: 25 },
  },
};

async function expectError(operation: Promise<unknown>, code: string) {
  await assert.rejects(operation, (error: unknown) => error instanceof AiProviderError && error.code === code);
}

async function main() {
  const oldKey = process.env.OPENROUTER_API_KEY;
  const oldModel = process.env.DAILY_FORTUNE_AI_MODEL;
  process.env.OPENROUTER_API_KEY = 'test-openrouter-key';
  process.env.DAILY_FORTUNE_AI_MODEL = request.model;
  try {
    let calls = 0;
    const client = new OpenRouterClient(async (url, init) => {
      calls++;
      assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-openrouter-key');
      assert.equal(new Headers(init.headers).has('x-goog-api-key'), false);
      const payload = JSON.parse(String(init.body));
      assert.equal(payload.model, request.model);
      assert.equal(payload.service_tier, 'default');
      assert.equal(payload.stream, false);
      assert.equal(payload.provider.require_parameters, true);
      assert.equal(payload.max_tokens, 16384);
      assert.deepEqual(payload.reasoning, { effort: 'low', exclude: true });
      assert.deepEqual(payload.messages, [{ role: 'system', content: request.systemPrompt }, { role: 'user', content: request.userPrompt }]);
      assert.deepEqual(payload.response_format, { type: 'json_schema', json_schema: { name: 'zhizhi_content', strict: true, schema: request.generationConfig.jsonSchema } });
      assert.equal(payload.models, undefined, 'Never silently substitute a different model');
      assert.equal(payload.generationConfig, undefined);
      assert.equal(payload.contents, undefined);
      return new Response(JSON.stringify(completion));
    });
    const response = await client.generate(request);
    assert.equal(calls, 1);
    assert.equal(readAiText(response), '{"title":"真实结果"}');
    assert.deepEqual(readAiUsage(response), { prompt: 100, output: 50, thinking: 25, billedOutput: 75, total: 175, cached: 40 });
    assert.equal(readAiUsage({ usage: { completion_tokens: 75 } }).billedOutput, 75);
    assert.equal(readAiUsage({ usage: { completion_tokens: 75 } }).output, null, 'Missing reasoning breakdown must not be invented');
    assert.equal(readAiUsage({}).total, null);
    console.log('✓ OpenRouter native request, strict schema, standard tier, final text and non-duplicated reasoning usage');

    for (const [status, code] of [[400, 'provider_request'], [401, 'provider_auth'], [403, 'provider_auth'], [402, 'provider_payment'], [429, 'provider_rate_limit']] as const) {
      let count = 0;
      await expectError(new OpenRouterClient(async () => {
        count++;
        return new Response(JSON.stringify({ error: { message: 'rejected', code: status } }), { status });
      }).generate(request), code);
      assert.equal(count, 1, `HTTP ${status} must not create a retry loop`);
    }
    await expectError(new OpenRouterClient(async () => new Response(JSON.stringify({ error: { code: 402, message: 'credits exhausted' } }))).generate(request), 'provider_payment');
    let attempts = 0;
    await new OpenRouterClient(async () => ++attempts === 1
      ? new Response('{"error":{"message":"upstream busy"}}', { status: 503 })
      : new Response(JSON.stringify(completion))).generate(request);
    assert.equal(attempts, 2);
    let failures = 0;
    await expectError(new OpenRouterClient(async () => {
      failures++; throw new TypeError('fetch failed');
    }).generate(request), 'network');
    assert.equal(failures, 3);
    await expectError(new OpenRouterClient(async (_, init) => new Promise((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    })).generate({ ...request, timeoutMs: 5 }), 'timeout');
    console.log('✓ HTTP/embedded errors, authentication, billing, rate limits, bounded retries and timeout');

    for (const finish of ['length', 'error', 'tool_calls']) {
      assert.throws(() => readAiText({ choices: [{ finish_reason: finish, message: { content: 'partial' } }] }), (e: unknown) => e instanceof AiProviderError && e.code === 'finish_reason');
    }
    for (const value of [
      { choices: [{ finish_reason: 'content_filter', message: { content: null } }] },
      { choices: [{ finish_reason: 'stop', message: { refusal: 'Refused', content: null } }] },
    ]) {
      assert.throws(() => readAiText(value), (e: unknown) => e instanceof AiProviderError && e.code === 'provider_blocked');
    }
    for (const value of [{}, { choices: [] }, { choices: [...completion.choices, ...completion.choices] }, { choices: [{ finish_reason: 'stop', message: { reasoning: 'not an answer' } }] }]) {
      assert.throws(() => readAiText(value), (e: unknown) => e instanceof AiProviderError && e.code === 'candidate');
    }
    await expectError(new OpenRouterClient(async () => new Response('not JSON')).generate(request), 'invalid_json');
    await expectError(new OpenRouterClient(async () => new Response('x'.repeat(200))).generate({ ...request, maxProviderResponseBytes: 100 }), 'response_too_large');
    await expectError(new OpenRouterClient(async () => new Response('{}', { headers: { 'content-length': '201' } })).generate({ ...request, maxProviderResponseBytes: 100 }), 'response_too_large');
    await expectError(client.generate({ ...request, model: 'gemini-3.8-flash' }), 'configuration');
    await expectError(client.generate({ ...request, model: 'google/gemini-3.8-flash:floor' }), 'configuration');
    delete process.env.OPENROUTER_API_KEY;
    await expectError(client.generate(request), 'configuration');
    console.log('✓ Truncated/refused/missing content and oversized responses cannot become successful artifacts');

    const rejected = { generate: async () => { throw new AiProviderError('provider_payment', 'credits exhausted', false, 402); } };
    const profile = { name: '测试', gender: 'unknown', day_master: '庚', day_master_element: '金' } as any;
    await expectError(generateDailyFortune(profile, [], rejected), 'provider_payment');
    await expectError(generateDrilldownAnswer(profile, '测试问题', '测试语境', rejected), 'provider_payment');
    const answer = await generateDrilldownAnswer(profile, '测试问题', '测试语境', { generate: async () => ({ choices: [{ finish_reason: 'stop', message: { content: '真实服务返回的正文' } }] }) });
    assert.equal(answer, '真实服务返回的正文');
    console.log('✓ Existing fortune routes use the shared transport and never turn failures into sample answers');

    // Flex -> default automatic fallback & execution metadata
    process.env.OPENROUTER_API_KEY = 'test-openrouter-key';
    const seenTiers: string[] = [];
    const flexFallbackClient = new OpenRouterClient(async (_url, init) => {
      const payload = JSON.parse(String(init.body));
      seenTiers.push(payload.service_tier);
      if (payload.service_tier === 'flex') {
        return new Response(JSON.stringify({ error: { message: 'flex overloaded' } }), { status: 503 });
      }
      return new Response(JSON.stringify(completion));
    });
    const flexRes = await flexFallbackClient.generate({
      ...request,
      serviceTier: 'flex',
      enableFlexFallback: true,
      flexFallbackTimeoutMs: 50,
      defaultFallbackTimeoutMs: 500,
    });
    assert.deepEqual(seenTiers, ['flex', 'default']);
    assert.equal(readAiText(flexRes), '{"title":"真实结果"}');
    assert.deepEqual(readAiExecutionMeta(flexRes), {
      service_tier_requested: 'flex',
      service_tier_actual: 'default',
      flex_fallback_triggered: true,
    });

    // Model router checks
    const freeDaily = resolveAiExecutionPlan({ module: 'daily_fortune', isMember: false });
    assert.equal(freeDaily.model, 'google/gemini-3.5-flash-lite');
    assert.equal(freeDaily.reasoningEffort, 'low');
    assert.equal(freeDaily.serviceTier, 'flex');

    const memberMonthly = resolveAiExecutionPlan({ module: 'monthly_fortune', isMember: true, locale: 'en' });
    assert.equal(memberMonthly.model, 'google/gemini-4-hydrogen');
    assert.equal(memberMonthly.reasoningEffort, 'high');
    assert.equal(memberMonthly.serviceTier, 'flex');
    assert.equal(memberMonthly.maxOutputTokens, 24_576);

    const freeSynastryTrial = resolveAiExecutionPlan({
      module: 'synastry_report',
      isMember: false,
      isSynastryFreeTrial: true,
    });
    assert.equal(freeSynastryTrial.model, 'google/gemini-4-hydrogen');

    const creditDetail = resolveAiExecutionPlan({
      module: 'insight_detail',
      isMember: false,
      fundingSource: 'credits',
    });
    assert.equal(creditDetail.model, 'google/gemini-4-hydrogen');
    assert.equal(creditDetail.serviceTier, 'default');

    assert.ok(withSharedSystemPrefix('Task prompt').startsWith(ZHIZHI_SHARED_SYSTEM_PREFIX));
    console.log('✓ Flex fallback, execution metadata, model router, and shared prefix verified');
  } finally {
    if (oldKey === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = oldKey;
    if (oldModel === undefined) delete process.env.DAILY_FORTUNE_AI_MODEL; else process.env.DAILY_FORTUNE_AI_MODEL = oldModel;
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
