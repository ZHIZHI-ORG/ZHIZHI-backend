import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://unit-test.supabase.co';
process.env.SUPABASE_SERVICE_KEY = 'unit-test-service-role';
process.env.SUPABASE_ANON_KEY = 'unit-test-anon';

async function invoke(
  handler: any,
  url: string,
  method: string,
  extraHeaders: Record<string, string> = {},
  query: Record<string, unknown> = {},
) {
  const headers: Record<string, unknown> = {};
  let status = 0;
  let body: unknown;
  const res: any = {
    setHeader(name: string, value: unknown) { headers[name] = value; return res; },
    status(code: number) { status = code; return res; },
    send(value: unknown) { body = value; return res; },
    json(value: unknown) { body = value; return res; },
  };
  await handler({ url, method, headers: { host: 'localhost', ...extraHeaders }, query } as any, res);
  return { status, headers, body };
}

async function main() {
  const { default: handler } = await import('../api/[...path]');
  for (const path of ['/api/legal/privacy', '/api/legal/support']) {
    for (const method of ['GET', 'HEAD', 'POST']) {
      const { status, headers, body } = await invoke(handler, path, method);
      assert.equal(status, method === 'POST' ? 405 : 200, `${method} ${path}`);
      if (method === 'HEAD') assert.equal(body, '');
      if (method === 'GET') {
        assert.match(String(headers['Content-Type']), /text\/html.*utf-8/);
        assert.equal(headers['X-Content-Type-Options'], 'nosniff');
        assert.match(String(body), /<html lang="zh-Hans">/);
        assert.match(String(body), /知之/);
        if (path.endsWith('/privacy')) {
          assert.match(String(body), /OpenRouter/);
          assert.match(String(body), /Google Gemini/);
        }
      }
    }

    const enByQuery = await invoke(handler, `${path}?locale=en`, 'GET');
    assert.equal(enByQuery.status, 200);
    assert.match(String(enByQuery.body), /<html lang="en">/);
    assert.match(String(enByQuery.body), /ZhiZhi/i);
    assert.doesNotMatch(String(enByQuery.body), /知之/);
    if (path.endsWith('/privacy')) {
      assert.match(String(enByQuery.body), /OpenRouter/);
      assert.match(String(enByQuery.body), /Google Gemini/);
    } else {
      assert.match(String(enByQuery.body), /Restore Purchases/);
      assert.match(String(enByQuery.body), /2 full-length Featured Cards and 3 Close-Read Cards per rolling 7-day window/);
      assert.match(String(enByQuery.body), /60 Featured Card unlocks, 12 card follow-ups, and 80 Close-Read unlocks per rolling 30-day window/);
    }

    const enByHeader = await invoke(handler, path, 'GET', {
      'accept-language': 'en-US,en;q=0.9,zh-CN;q=0.5',
    });
    assert.equal(enByHeader.status, 200);
    assert.match(String(enByHeader.body), /<html lang="en">/);

    const zhExplicitOverridesHeader = await invoke(
      handler,
      `${path}?locale=zh-Hans`,
      'GET',
      { 'accept-language': 'en-US,en;q=0.9' },
    );
    assert.equal(zhExplicitOverridesHeader.status, 200);
    assert.match(String(zhExplicitOverridesHeader.body), /<html lang="zh-Hans">/);
  }
  console.log('legal routes: public GET/HEAD, bilingual resolution, and method rejection passed through application router');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
