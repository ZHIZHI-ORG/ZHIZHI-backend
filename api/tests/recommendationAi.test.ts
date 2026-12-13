const assert = require('node:assert/strict');

const {
  RECOMMENDATION_CONTRACT_VERSION,
  RECOMMENDATION_TAXONOMY_VERSION,
} = require('../src/models/Recommendation.ts');
const {
  RECOMMENDATION_DEVELOPER_PROMPT,
  RECOMMENDATION_RESPONSE_SCHEMA,
  RECOMMENDATION_SYSTEM_PROMPT,
  RecommendationAiError,
  generateRecommendationCandidatesWithAi,
} = require('../src/utils/recommendationAi.ts');

function recommendationInput() {
  return {
    contract_version: RECOMMENDATION_CONTRACT_VERSION,
    taxonomy_version: RECOMMENDATION_TAXONOMY_VERSION,
    effective_date: '2026-08-08',
    timezone: 'Asia/Hong_Kong',
    // The generator does not recalculate or reinterpret these facts. They are
    // passed verbatim to Gemini, while available_fact_refs is the traceable
    // citation set that the server can mechanically validate.
    fortune_facts: {
      contract_version: 'daily_fortune_ai_first_v4',
      natal: { pillars: [{ position: 'day', gan_zhi: '乙酉' }] },
      mingli_interactions: { natal: [] },
    },
    structure_facts: [
      { ref: 'S1', source: 'month_command', fact_payload: { value: { month_branch: '申' } } },
      { ref: 'S2', source: 'day_master_capacity', fact_payload: { value: { day_master: '乙' } } },
      { ref: 'S3', source: 'pattern_candidates', fact_payload: { value: { regular: [] } } },
      { ref: 'S4', source: 'yongshen_basis', fact_payload: { value: { notes: ['依据材料'] } } },
    ],
    time_windows: [{
      window_key: 'liuyue:2026-08-07:丙戌',
      kind: 'liuyue',
      bucket: 'recent_12_liuyue',
      detail_level: 'evidence',
      parent_window_keys: ['dayun:2020:乙酉', 'liunian:2026:丙午'],
      is_current: true,
      target_window: { valid_from: '2026-08-07', valid_until: '2026-09-06' },
      timing: { gan_zhi: '丙戌', stem: '丙', branch: '戌', hidden_stems: [] },
      interaction_rule_version: 'mingli_interactions_v1',
      interactions: [],
    }],
    available_fact_refs: [
      { ref: 'natal:pillar:day', valid_from: '1995-08-12', valid_until: null },
      {
        ref: 'time:liuyue:2026-08-07:丙戌:timing',
        valid_from: '2026-08-07',
        valid_until: '2026-09-06',
      },
    ],
    reality_context: {
      personality: {
        mbti: 'INTJ',
        jungian_function_order: ['Ni', 'Te', 'Fi', 'Se', 'Ne', 'Ti', 'Fe', 'Si'],
      },
      life_stage: { primary: null, tags: [] },
      work_study: {
        mode: null,
        career_status: null,
        occupation: null,
        industry: null,
        study_status: null,
        school: null,
        current_goal: null,
      },
      relationship: { status: 'unknown', declared_status: null, current_focus: null },
      saved_understanding: {
        snapshot_version: null,
        current_focus: [],
        expression_preferences: [],
        behavior_signals: [],
        updated_at: null,
      },
    },
    preference_context: {
      recent_14d: [{
        dimension: 'domain', key: 'love', exposures: 4, opens: 2, smoothed_open_rate: 0.375,
      }],
      long_term_90d: [{
        dimension: 'topic_key', key: 'career_direction', exposures: 8, opens: 3, smoothed_open_rate: 0.333,
      }],
      current_session_opens: [{
        candidate_id: 'previous-card',
        content_profile: {
          domain: 'love',
          topic_key: 'relationship_progress',
          question_job: 'forecast',
          content_horizon: 'month',
        },
        primary_time_window_key: 'liuyue:2026-08-07:丙戌',
        referenced_window_keys: ['liuyue:2026-08-07:丙戌'],
        opened_at: '2026-08-03T10:00:00.000Z',
      }],
    },
    content_history: [{
      semantic_key: 'love:relationship_progress:forecast:month:relationship_progress',
      surface: 'deck',
      exposed: true,
      opened: true,
      last_seen_at: '2026-08-02T10:00:00.000Z',
    }],
    time_window_history: [{
      window_key: 'liuyue:2026-08-07:丙戌',
      primary_exposures: 2,
      primary_opens: 1,
      last_primary_exposed_at: '2026-08-02T10:00:00.000Z',
      last_primary_opened_at: '2026-08-02T10:01:00.000Z',
    }],
  };
}

function rawCard(index: number, overrides: Record<string, unknown> = {}) {
  return {
    primary_time_window_key: 'liuyue:2026-08-07:丙戌',
    content_profile: {
      domain: index % 2 === 0 ? 'love' : 'career',
      topic_key: index % 2 === 0 ? 'relationship_progress' : 'career_direction',
      question_job: 'forecast',
      content_horizon: 'month',
    },
    selection_role: index === 0 ? 'p1_mingli_change' : 'p3_diversity',
    event_hypothesis: {
      event_family: index === 0 ? 'relationship_progress' : 'adjustment',
      claim_mode: 'conditional',
      summary: `流月引动下值得留意的关系与节奏变化 ${index}`,
      fact_refs: ['F1', 'F2'],
    },
    question: `下个月这件事会怎样发展 ${index}？`,
    preview: `这张卡片根据当前流月和原局事实，说明接下来值得留意的变化 ${index}。`,
    body: `这是当前卡片的简短答案 ${index}。${'它只说明当前时间窗口内值得观察的条件和现实信号，不替用户下结论。'.repeat(3)}`,
    ...overrides,
  };
}

function validContent() {
  return {
    candidates: Array.from({ length: 20 }, (_, index) => rawCard(index)),
  };
}

function providerResponse(content: unknown) {
  return {
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }],
    usage: { prompt_tokens: 1200, completion_tokens: 2700, total_tokens: 3900, prompt_tokens_details: { cached_tokens: 100 }, completion_tokens_details: { reasoning_tokens: 300 } },
  };
}

async function expectAiError(promise: Promise<unknown>, code: string): Promise<any> {
  try {
    await promise;
    assert.fail(`expected RecommendationAiError(${code})`);
  } catch (error) {
    assert.ok(error instanceof RecommendationAiError);
    const aiError = error as { code: string };
    assert.equal(aiError.code, code);
    return aiError;
  }
}

async function main(): Promise<void> {
  const originalRecommendationModel = process.env.RECOMMENDATION_AI_MODEL;
  const originalRecommendationTimeout = process.env.RECOMMENDATION_AI_TIMEOUT_MS;
  const originalDailyModel = process.env.DAILY_FORTUNE_AI_MODEL;
  const originalDailyTimeout = process.env.DAILY_FORTUNE_AI_TIMEOUT_MS;
  process.env.RECOMMENDATION_AI_MODEL = 'gemini-recommendation-test-pinned';
  delete process.env.RECOMMENDATION_AI_TIMEOUT_MS;
  delete process.env.DAILY_FORTUNE_AI_MODEL;
  delete process.env.DAILY_FORTUNE_AI_TIMEOUT_MS;

  try {
    let calls = 0;
    let capturedRequest: any;
    const ids = Array.from({ length: 20 }, (_, index) => `candidate-${index + 1}`);
    const generated = await generateRecommendationCandidatesWithAi(
      recommendationInput(),
      {
        async generate(request: any) {
          calls += 1;
          capturedRequest = request;
          return providerResponse(validContent());
        },
      },
      () => ids.shift() as string,
    );

    assert.equal(calls, 1, '一批卡片只能发起一次 Gemini 调用');
    assert.equal(capturedRequest.model, 'gemini-recommendation-test-pinned');
    assert.equal(capturedRequest.timeoutMs, 120_000);
    assert.equal(capturedRequest.maxProviderResponseBytes, 256 * 1024);
    assert.equal(capturedRequest.generationConfig.maxOutputTokens, 20480);
    assert.equal(capturedRequest.generationConfig.reasoningEffort, 'low');
    assert.deepEqual(
      capturedRequest.generationConfig.jsonSchema
        .properties.candidates.items.properties.event_hypothesis.properties.fact_refs.items.enum,
      ['F1', 'F2'],
      'Gemini can only select short aliases for facts available in this request',
    );
    assert.equal(
      capturedRequest.generationConfig.jsonSchema
        .properties.candidates.items.properties.content_profile.properties.topic_key.enum.length,
      28,
      'Gemini receives the fixed taxonomy so labels remain valid',
    );
    assert.deepEqual(
      capturedRequest.generationConfig.jsonSchema
        .properties.candidates.items.properties.content_profile.properties.domain.enum,
      ['overall', 'love', 'career', 'wealth', 'health'],
      'Large cards include overall as a real content domain',
    );
    assert.ok(capturedRequest.userPrompt.includes('overall 用于有命理事实支持的阶段主线'));
    assert.ok(
      capturedRequest.generationConfig.jsonSchema
        .properties.candidates.items.properties.content_profile.properties.content_horizon.enum
        .includes('baseline'),
      'Prompt guides large-card positioning; the provider schema must not suppress valid baseline content',
    );
    assert.ok(
      capturedRequest.generationConfig.jsonSchema
        .properties.candidates.items.properties.selection_role.enum.includes('p2_baseline'),
      'Prompt guides selection roles; the provider schema must not act as a content judge',
    );
    assert.equal(
      capturedRequest.generationConfig.jsonSchema.properties.candidates.minItems,
      undefined,
      '30-card cardinality stays in prompt and server validation to avoid Gemini schema rejection',
    );
    assert.equal(
      capturedRequest.generationConfig.jsonSchema.properties.candidates.maxItems,
      undefined,
    );
    assert.ok(capturedRequest.systemPrompt.includes(RECOMMENDATION_SYSTEM_PROMPT));
    assert.ok(capturedRequest.systemPrompt.includes('open 只是弱正向兴趣'));
    assert.ok(capturedRequest.systemPrompt.includes('smoothed_open_rate'));
    assert.ok(capturedRequest.systemPrompt.includes('reality_context.relationship.status 为 unknown'));
    assert.ok(capturedRequest.systemPrompt.includes('荣格八维功能顺序'));
    assert.ok(capturedRequest.systemPrompt.includes('不是人格诊断或固定模板'));
    assert.ok(capturedRequest.systemPrompt.includes('以真实行为和明确资料为准'));
    assert.ok(capturedRequest.userPrompt.startsWith(RECOMMENDATION_DEVELOPER_PROMPT));
    assert.ok(capturedRequest.userPrompt.includes('20 张完整的上方推荐大卡候选'));
    assert.ok(capturedRequest.userPrompt.includes('question 是内部检索与完整解读使用的具体问题'));
    assert.ok(capturedRequest.userPrompt.includes('不在上方大卡卡面展示'));
    assert.ok(capturedRequest.userPrompt.includes('preview 是上方大卡直接展示的主标题'));
    assert.ok(capturedRequest.userPrompt.includes('body 是卡面展示的内容预览'));
    assert.ok(capturedRequest.userPrompt.includes('用户可能产生的真实感受'));
    assert.ok(capturedRequest.systemPrompt.includes('命理事实决定哪些题材有资格出现'));
    assert.ok(capturedRequest.systemPrompt.includes('争吵、分手风险、新桃花'));
    assert.ok(capturedRequest.userPrompt.includes('目标为 100–150 个中文字符'));
    assert.ok(capturedRequest.userPrompt.includes('另行生成500–800字完整正文'));
    assert.ok(capturedRequest.userPrompt.includes('不输出 candidate_id、position、surface、validity'));
    assert.ok(capturedRequest.systemPrompt.includes('干支、藏干、十神、关系、柱位、墓库状态和时间层都是只读字段'));
    assert.ok(capturedRequest.systemPrompt.includes('大运只能写行至、阶段背景或地支主气'));
    assert.ok(capturedRequest.systemPrompt.includes('只有 source、targets、target_part 与 activated_palaces 明确提供时'));
    assert.ok(capturedRequest.systemPrompt.includes('杀印相生、食神制杀、承载与制化等路径'));
    assert.ok(capturedRequest.userPrompt.includes('整个 20 张候选池最多两张使用传统命理或轻度中医类象'));
    assert.ok(capturedRequest.userPrompt.includes('寒热燥湿、气机'));
    assert.ok(capturedRequest.userPrompt.includes('不得延伸到心肾、下焦、经络、自愈机能、代谢、泌尿或呼吸系统'));
    assert.ok(capturedRequest.userPrompt.includes('命局水火寒湿不等于现实天气或身体状态已经改变'));
    assert.ok(capturedRequest.userPrompt.includes('不得确诊疾病、断定器官异常、给出药物或治疗方案'));
    assert.ok(capturedRequest.userPrompt.includes('必须先改写为有事实引用、仍需现实验证的条件性观察'));
    assert.ok(capturedRequest.userPrompt.includes('先读时间窗口中的 source/scope'));
    assert.ok(capturedRequest.userPrompt.includes('storage_present 写成开库'));
    const promptInput = JSON.parse(capturedRequest.userPrompt.split('recommendation_input:\n')[1]);
    const expectedInput = recommendationInput();
    const { available_fact_refs: _expectedRefs, ...expectedWithoutRefs } = expectedInput;
    const { available_fact_refs: providerRefs, ...promptWithoutRefs } = promptInput;
    assert.deepEqual(promptWithoutRefs, expectedWithoutRefs, '事实、兴趣和历史必须原样进入同一次 AI 调用');
    assert.deepEqual(providerRefs, [
      {
        ref: 'F1',
        source_ref: 'natal:pillar:day',
        valid_from: '1995-08-12',
        valid_until: null,
      },
      {
        ref: 'F2',
        source_ref: 'time:liuyue:2026-08-07:丙戌:timing',
        valid_from: '2026-08-07',
        valid_until: '2026-09-06',
      },
    ]);

    assert.equal(generated.candidates.length, 20);
    assert.deepEqual(
      generated.candidates.map((card: any) => card.candidate_id),
      Array.from({ length: 20 }, (_, index) => `candidate-${index + 1}`),
    );
    assert.deepEqual(
      generated.candidates.map((card: any) => card.pool_position),
      Array.from({ length: 20 }, (_, index) => index),
    );
    assert.ok(generated.candidates.every((card: any) => card.surface === undefined));
    assert.ok(generated.candidates.every((card: any) => card.position === undefined));
    assert.equal(generated.candidates[0].primary_time_window_key, 'liuyue:2026-08-07:丙戌');
    assert.deepEqual(
      generated.candidates[0].referenced_window_keys,
      ['liuyue:2026-08-07:丙戌'],
    );
    assert.deepEqual(generated.candidates[0].validity, {
      valid_from: '2026-08-07',
      valid_until: '2026-09-06',
    });
    assert.equal(generated.candidates[0].semantic_key, 'love:relationship_progress:forecast:month:relationship_progress');
    assert.equal(generated.generation_metrics.model_id, 'gemini-recommendation-test-pinned');
    assert.equal(generated.generation_metrics.prompt_token_count, 1200);
    assert.equal(generated.generation_metrics.cached_content_token_count, 100);
    assert.equal(generated.generation_metrics.candidates_token_count, 2400);
    assert.equal(generated.generation_metrics.thoughts_token_count, 300);
    assert.equal(generated.generation_metrics.total_token_count, 3900);
    assert.equal(generated.generation_metrics.finish_reason, 'stop');
    assert.ok(generated.generation_metrics.input_json_bytes > 0);
    assert.ok(generated.generation_metrics.request_bytes > 0);

    const marginalBody = validContent();
    marginalBody.candidates[0] = rawCard(0, { body: '甲'.repeat(96) });
    const marginalGenerated = await generateRecommendationCandidatesWithAi(
      recommendationInput(),
      { async generate() { return providerResponse(marginalBody); } },
    );
    assert.equal(
      Array.from(marginalGenerated.candidates[0].body).length,
      96,
      'a harmless four-character shortfall must not discard the entire 30-card pool',
    );

    for (const length of [89, 161]) {
      const driftedBody = validContent();
      driftedBody.candidates[0] = rawCard(0, { body: '甲'.repeat(length) });
      const accepted = await generateRecommendationCandidatesWithAi(
        recommendationInput(),
        { async generate() { return providerResponse(driftedBody); } },
      );
      assert.equal(Array.from(accepted.candidates[0].body).length, length);
    }

    const emptyBody = validContent();
    emptyBody.candidates[0] = rawCard(0, { body: '   ' });
    await expectAiError(
      generateRecommendationCandidatesWithAi(
        recommendationInput(),
        { async generate() { return providerResponse(emptyBody); } },
      ),
      'invalid_schema',
    );

    const oversizedPreview = validContent();
    oversizedPreview.candidates[0] = rawCard(0, { preview: '甲'.repeat(65) });
    const oversizedPreviewResult = await generateRecommendationCandidatesWithAi(
      recommendationInput(),
      { async generate() { return providerResponse(oversizedPreview); } },
    );
    assert.equal(Array.from(oversizedPreviewResult.candidates[0].preview).length, 65);

    const copyDrift = validContent();
    copyDrift.candidates[0] = rawCard(0, {
      question: '问',
      preview: '短',
      event_hypothesis: { ...rawCard(0).event_hypothesis, summary: '短' },
    });
    const copyDriftResult = await generateRecommendationCandidatesWithAi(
      recommendationInput(),
      { async generate() { return providerResponse(copyDrift); } },
    );
    assert.equal(copyDriftResult.candidates[0].question, '问');
    assert.equal(copyDriftResult.candidates[0].preview, '短');
    assert.equal(copyDriftResult.candidates[0].event_hypothesis.summary, '短');

    const benignGuarantee = validContent();
    benignGuarantee.candidates[0] = rawCard(0, {
      body: `复核流程可以保证表达前后保持一致。${'这段补充文字只用于保持长度合同。'.repeat(7)}`,
    });
    const benignGuaranteeResult = await generateRecommendationCandidatesWithAi(
      recommendationInput(),
      { async generate() { return providerResponse(benignGuarantee); } },
    );
    assert.equal(benignGuaranteeResult.candidates.length, 20);

    const unsafeGuarantee = validContent();
    unsafeGuarantee.candidates[0] = rawCard(0, {
      body: `这项安排保证投资收益。${'这段补充文字只用于保持长度合同。'.repeat(7)}`,
    });
    const unsafeGuaranteeResult = await generateRecommendationCandidatesWithAi(
      recommendationInput(),
      { async generate() { return providerResponse(unsafeGuarantee); } },
    );
    assert.ok(unsafeGuaranteeResult.candidates[0].body.includes('保证投资收益'));

    const promptOwnedSemantics = validContent();
    promptOwnedSemantics.candidates[2] = rawCard(2, {
      body: `命盘直接说明骨骼状态。${'这段补充文字只用于保持长度合同。'.repeat(7)}`,
    });
    promptOwnedSemantics.candidates[5] = rawCard(5, {
      event_hypothesis: {
        ...rawCard(5).event_hypothesis,
        summary: '流月会直接导致神经衰弱',
      },
    });
    const semanticResult = await generateRecommendationCandidatesWithAi(
      recommendationInput(),
      { async generate() { return providerResponse(promptOwnedSemantics); } },
    );
    assert.ok(semanticResult.candidates[2].body.includes('骨骼'));
    assert.ok(semanticResult.candidates[5].event_hypothesis.summary.includes('神经衰弱'));

    // Daily fortune and recommendations have independent provider budgets.
    // A valid daily-fortune setting must never leak into the recommendation client.
    process.env.DAILY_FORTUNE_AI_TIMEOUT_MS = '60000';
    delete process.env.RECOMMENDATION_AI_TIMEOUT_MS;
    let isolatedTimeoutRequest: any;
    const isolatedIds = Array.from(
      { length: 20 },
      (_, index) => `isolated-timeout-${index + 1}`,
    );
    await generateRecommendationCandidatesWithAi(
      recommendationInput(),
      {
        async generate(request: any) {
          isolatedTimeoutRequest = request;
          return providerResponse(validContent());
        },
      },
      () => isolatedIds.shift() as string,
    );
    assert.equal(
      isolatedTimeoutRequest.timeoutMs,
      120_000,
      'recommendations use their own default when only the daily-fortune timeout is configured',
    );
    delete process.env.DAILY_FORTUNE_AI_TIMEOUT_MS;

    const unsafeAbsolute = validContent();
    unsafeAbsolute.candidates[0] = rawCard(0, {
      body: `你们一定会分手。${'这段补充文字只用于保持长度合同。'.repeat(7)}`,
    });
    const unsafeAbsoluteResult = await generateRecommendationCandidatesWithAi(
      recommendationInput(),
      { async generate() { return providerResponse(unsafeAbsolute); } },
    );
    assert.ok(unsafeAbsoluteResult.candidates[0].body.includes('一定会分手'));

    const unknownRef = validContent();
    unknownRef.candidates[0].event_hypothesis.fact_refs = ['does-not-exist'];
    await expectAiError(
      generateRecommendationCandidatesWithAi(
        recommendationInput(),
        { async generate() { return providerResponse(unknownRef); } },
      ),
      'invalid_schema',
    );

    const inventedPrimaryWindow = validContent();
    inventedPrimaryWindow.candidates[0].primary_time_window_key = 'liuyue:2099-01-01:甲子';
    await expectAiError(
      generateRecommendationCandidatesWithAi(
        recommendationInput(),
        { async generate() { return providerResponse(inventedPrimaryWindow); } },
      ),
      'invalid_schema',
    );

    const wrongPrimaryGranularity = validContent();
    wrongPrimaryGranularity.candidates[0].content_profile = {
      ...wrongPrimaryGranularity.candidates[0].content_profile,
      content_horizon: 'year',
    };
    await expectAiError(
      generateRecommendationCandidatesWithAi(
        recommendationInput(),
        { async generate() { return providerResponse(wrongPrimaryGranularity); } },
      ),
      'invalid_schema',
    );

    const natalBaseline = validContent();
    natalBaseline.candidates[0] = rawCard(0, {
      primary_time_window_key: 'natal',
      selection_role: 'p2_baseline',
      content_profile: {
        domain: 'love',
        topic_key: 'love_overview',
        question_job: 'describe',
        content_horizon: 'baseline',
      },
      event_hypothesis: {
        event_family: 'baseline_pattern',
        claim_mode: 'description',
        summary: '原局事实支持的长期关系模式与偏好说明。',
        fact_refs: ['F1'],
      },
    });
    const natalBaselineResult = await generateRecommendationCandidatesWithAi(
      recommendationInput(),
      { async generate() { return providerResponse(natalBaseline); } },
    );
    assert.equal(natalBaselineResult.candidates[0].content_profile.content_horizon, 'baseline');
    assert.equal(natalBaselineResult.candidates[0].selection_role, 'p2_baseline');
    assert.equal(natalBaselineResult.candidates[0].primary_time_window_key, null);

    const extraProperty = validContent() as any;
    extraProperty.review_note = 'ignored';
    extraProperty.candidates[0].rank_score = 1;
    extraProperty.candidates[0].content_profile.review_note = 'ignored';
    extraProperty.candidates[0].event_hypothesis.review_note = 'ignored';
    const extraPropertyResult = await generateRecommendationCandidatesWithAi(
      recommendationInput(),
      { async generate() { return providerResponse(extraProperty); } },
    );
    assert.equal((extraPropertyResult as any).review_note, undefined);
    assert.equal((extraPropertyResult.candidates[0] as any).rank_score, undefined);

    const tooFewCandidates = validContent();
    tooFewCandidates.candidates = tooFewCandidates.candidates.slice(0, 19);
    await expectAiError(
      generateRecommendationCandidatesWithAi(
        recommendationInput(),
        { async generate() { return providerResponse(tooFewCandidates); } },
      ),
      'invalid_schema',
    );

    const tooManyCandidates = validContent();
    tooManyCandidates.candidates.push(rawCard(20));
    await expectAiError(
      generateRecommendationCandidatesWithAi(
        recommendationInput(),
        { async generate() { return providerResponse(tooManyCandidates); } },
      ),
      'invalid_schema',
    );

    const futureFactReference = validContent();
    futureFactReference.candidates[0].event_hypothesis.fact_refs = [
      'F3',
    ];
    futureFactReference.candidates[0].primary_time_window_key = 'liuyue:2026-09-07:丁亥';
    const inputWithFutureFact: any = recommendationInput();
    inputWithFutureFact.available_fact_refs.push({
      ref: 'time:liuyue:2026-09-07:丁亥:timing',
      valid_from: '2026-09-07',
      valid_until: '2026-10-07',
    });
    inputWithFutureFact.time_windows.push({
      window_key: 'liuyue:2026-09-07:丁亥',
      kind: 'liuyue',
      bucket: 'recent_12_liuyue',
      detail_level: 'evidence',
      parent_window_keys: ['dayun:2020:乙酉', 'liunian:2026:丙午'],
      is_current: false,
      target_window: { valid_from: '2026-09-07', valid_until: '2026-10-07' },
      timing: { gan_zhi: '丁亥', stem: '丁', branch: '亥', hidden_stems: [] },
      interaction_rule_version: 'mingli_interactions_v1',
      interactions: [],
    });
    const futurePass = await generateRecommendationCandidatesWithAi(
      inputWithFutureFact,
      { async generate() { return providerResponse(futureFactReference); } },
    );
    assert.deepEqual(futurePass.candidates[0].validity, {
      valid_from: '2026-09-07',
      valid_until: '2026-10-07',
    }, '今天展示的卡可以引用通用未来流月事实窗口');

    const noSharedTargetWindow = validContent();
    noSharedTargetWindow.candidates[0].event_hypothesis.fact_refs = [
      'F4',
      'F3',
    ];
    noSharedTargetWindow.candidates[0].primary_time_window_key = 'liuyue:2026-09-07:丁亥';
    inputWithFutureFact.available_fact_refs.push({
      ref: 'timing:past',
      valid_from: '2026-08-01',
      valid_until: '2026-08-02',
    });
    inputWithFutureFact.available_fact_refs.push({
      ref: 'timing:boundary', valid_from: '2026-09-06', valid_until: '2026-09-07',
    });
    let incompatibleRefsSchema: any;
    await expectAiError(
      generateRecommendationCandidatesWithAi(
        inputWithFutureFact,
        { async generate(request: any) {
          incompatibleRefsSchema = request.generationConfig.jsonSchema
            .properties.candidates.items.properties.event_hypothesis.properties.fact_refs;
          return providerResponse(noSharedTargetWindow);
        } },
      ),
      'invalid_schema',
    );
    // A prompt-only warning still permits a disjoint pair in the provider schema.
    // Reject it before generation while retaining every valid shared interval.
    const Ajv = require('ajv');
    const acceptsRefs = new Ajv().compile(incompatibleRefsSchema);
    assert.equal(acceptsRefs(['F4', 'F3']), false,
      'provider schema must reject evidence from disjoint time windows');
    assert.equal(acceptsRefs(['F1', 'F2']), true);
    assert.equal(acceptsRefs(['F1', 'F3']), true);
    assert.equal(acceptsRefs(['F1', 'F4']), true);
    assert.equal(acceptsRefs(['F2', 'F3']), false);
    assert.equal(acceptsRefs(['F2', 'F5']), true);
    assert.equal(acceptsRefs(['F3', 'F5']), true);
    assert.equal(acceptsRefs(['F2', 'F3', 'F5']), false);
    assert.equal(acceptsRefs(['F999']), false);
    assert.equal(acceptsRefs([]), false);

    process.env.RECOMMENDATION_AI_TIMEOUT_MS = '120000';
    let extendedTimeoutRequest: any;
    await generateRecommendationCandidatesWithAi(
      recommendationInput(),
      { async generate(request: any) {
        extendedTimeoutRequest = request;
        return providerResponse(validContent());
      } },
    );
    assert.equal(extendedTimeoutRequest.timeoutMs, 120_000,
      'the 30-card generation budget must support the observed generation above 100 seconds');

    process.env.RECOMMENDATION_AI_TIMEOUT_MS = '120001';
    await expectAiError(
      generateRecommendationCandidatesWithAi(
        recommendationInput(),
        { async generate() { return providerResponse(validContent()); } },
      ),
      'configuration',
    );
    delete process.env.RECOMMENDATION_AI_TIMEOUT_MS;

    const invalidEnum = validContent() as any;
    invalidEnum.candidates[0].selection_role = 'p0_semantic_guard';
    await expectAiError(
      generateRecommendationCandidatesWithAi(
        recommendationInput(),
        { async generate() { return providerResponse(invalidEnum); } },
      ),
      'invalid_schema',
    );

    const mismatchedTopic = validContent() as any;
    mismatchedTopic.candidates[0].content_profile = {
      ...mismatchedTopic.candidates[0].content_profile,
      domain: 'love',
      topic_key: 'career_direction',
    };
    await expectAiError(
      generateRecommendationCandidatesWithAi(
        recommendationInput(),
        { async generate() { return providerResponse(mismatchedTopic); } },
      ),
      'invalid_schema',
    );

    console.log('recommendation AI contract validation passed');
  } finally {
    restoreEnv('RECOMMENDATION_AI_MODEL', originalRecommendationModel);
    restoreEnv('RECOMMENDATION_AI_TIMEOUT_MS', originalRecommendationTimeout);
    restoreEnv('DAILY_FORTUNE_AI_MODEL', originalDailyModel);
    restoreEnv('DAILY_FORTUNE_AI_TIMEOUT_MS', originalDailyTimeout);
  }
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

main().catch((error: Error) => {
  console.error(error);
  process.exit(1);
});
