import assert from 'node:assert/strict';
import {
  MEDIUM_INSIGHT_DOMAINS,
  MEDIUM_INSIGHT_FACT_VERSION,
  MediumInsightAiOutput,
  MediumInsightFactSnapshot,
} from '../src/models/MediumInsight';
import { MEDIUM_INSIGHT_RESPONSE_SCHEMA } from '../src/utils/mediumInsightAi';
import { MediumInsightContentError, validateMediumInsightOutput } from '../src/utils/mediumInsightValidator';

const numbers = ['一', '二', '三', '四', '五', '六', '七', '八'];
const labels = { career: '事业', wealth: '财富', love: '关系', health: '身心', overall: '整体' } as const;

function snapshot(): MediumInsightFactSnapshot {
  return {
    version: MEDIUM_INSIGHT_FACT_VERSION,
    effective_date: '2026-08-13',
    profile_id: '00000000-0000-4000-8000-000000000001',
    profile_updated_at: '2026-08-13T00:00:00.000Z',
    facts: Array.from({ length: 8 }, (_, index) => ({
      ref: `F${index + 1}`,
      source: index === 0 ? 'day_master' : 'natal_pillar',
      canonical_source: `fixture.${index}`,
      canonical_text: `确定性命理事实${index + 1}`,
      relation: null,
      participants: ['甲子'],
      scope: 'natal',
      time_horizon: 'baseline',
      full_match: null,
      conditions: [],
    })),
  };
}

function validOutput(): MediumInsightAiOutput {
  return {
    domains: MEDIUM_INSIGHT_DOMAINS.map((domain) => ({
      domain,
      cards: numbers.map((number, index) => ({
        title: `${labels[domain]}视角${number}`,
        preview: `日主与月令关系显示，在${labels[domain]}场景中第${number}种稳定反应既有清晰现实优势也带来相应代价。`,
        content_type: ['pattern', 'self_explanation', 'strength', 'tension', 'fit'][index % 5] as any,
        fact_refs: [`F${index + 1}`],
      })),
    })),
  };
}

function expectCode(code: string, mutate: (value: MediumInsightAiOutput) => void): void {
  const output = structuredClone(validOutput());
  mutate(output);
  assert.throws(
    () => validateMediumInsightOutput({ output, snapshot: snapshot() }),
    (error: unknown) => error instanceof MediumInsightContentError && error.code === code,
  );
}

assert.equal(validateMediumInsightOutput({ output: validOutput(), snapshot: snapshot() }).domains.length, 5);
assert.deepEqual(MEDIUM_INSIGHT_DOMAINS, ['career', 'wealth', 'love', 'health', 'overall']);
assert.equal(validOutput().domains.flatMap((domain) => domain.cards).length, 40);
expectCode('INVALID_DOMAIN', (output) => {
  (output.domains[4] as { domain: string }).domain = 'study';
});
expectCode('INVALID_CARDINALITY', (output) => { output.domains.pop(); });

const marginalPreviewOutput = structuredClone(validOutput());
marginalPreviewOutput.domains[0].cards[0].preview = '这段卡面文字只有二十四个字符但仍然能够正常展示给用户阅读';
marginalPreviewOutput.domains[0].cards[1].preview = `月令${'乙'.repeat(62)}`;
assert.equal(
  validateMediumInsightOutput({ output: marginalPreviewOutput, snapshot: snapshot() }).domains.length,
  5,
  'minor preview length drift must not discard all 40 cards',
);

const copyDriftOutput = structuredClone(validOutput()) as any;
copyDriftOutput.review_note = 'ignored';
copyDriftOutput.domains[0].review_note = 'ignored';
copyDriftOutput.domains[0].cards[0] = {
  ...copyDriftOutput.domains[0].cards[0],
  title: '短',
  preview: '短',
  review_note: 'ignored',
};
copyDriftOutput.domains[0].cards[1].title = '这是一个明显超过原建议长度但仍然可以作为内部识别标签正常保存的标题';
copyDriftOutput.domains[0].cards[1].preview = `月令${'乙'.repeat(100)}`;
const copyDriftResult = validateMediumInsightOutput({ output: copyDriftOutput, snapshot: snapshot() });
assert.equal(copyDriftResult.domains[0].cards[0].preview, '短');
assert.equal((copyDriftResult as any).review_note, undefined);
assert.equal((copyDriftResult.domains[0].cards[0] as any).review_note, undefined);

expectCode('INVALID_PREVIEW', (output) => { output.domains[0].cards[0].preview = '   '; });
expectCode('INVALID_TITLE', (output) => { output.domains[0].cards[0].title = '   '; });
expectCode('INVALID_CARDINALITY', (output) => { output.domains[0].cards.pop(); });
expectCode('UNKNOWN_FACT_REF', (output) => { output.domains[0].cards[0].fact_refs = ['F99']; });

const softQualityOutput = structuredClone(validOutput());
softQualityOutput.domains[0].cards[0].preview = '这段文字长度符合展示要求，即使暂时没有写出可见命理词，也不应阻断整批内容正常返回。';
softQualityOutput.domains[0].cards[1] = { ...softQualityOutput.domains[0].cards[0] };
assert.equal(
  validateMediumInsightOutput({ output: softQualityOutput, snapshot: snapshot() }).domains.length,
  5,
  'missing visible terminology and duplicate copy are prompt-quality issues, not batch blockers',
);

const similarButDistinct = structuredClone(validOutput());
similarButDistinct.domains[0].cards[0].preview = '日主关系显示，在合作压力上升时会先收集足够信息再表达判断并持续观察对方反馈。';
similarButDistinct.domains[0].cards[1].preview = '日主关系显示，在合作压力上升时会先收集足够信息再表达判断并持续观察对方反应。';
assert.equal(
  validateMediumInsightOutput({ output: similarButDistinct, snapshot: snapshot() }).domains.length,
  5,
  'near-duplicate wording is a soft quality issue and must not hide all 40 cards',
);

const conditionalOutput = structuredClone(validOutput());
conditionalOutput.domains[0].cards[0].preview = '日主材料只支持稳定倾向，不必把它当成固定结果，仍要继续放回现实条件中反复核对。';
conditionalOutput.domains[0].cards[1].preview = '月令材料不支持固定结果，不必因为这种倾向分手或辞职，仍应继续结合真实关系验证。';
assert.equal(validateMediumInsightOutput({ output: conditionalOutput, snapshot: snapshot() }).domains.length, 5);

const groupedTenGodOutput = structuredClone(validOutput());
groupedTenGodOutput.domains[1].cards[0].preview = '面对现实资源分配时更愿意预留余地，财星的牵动让机会意识更强，也会增加取舍压力。';
assert.equal(
  validateMediumInsightOutput({ output: groupedTenGodOutput, snapshot: snapshot() }).domains.length,
  5,
  'grouped traditional terms such as 财星 must count as visible Mingli grounding',
);

const multipleViolations = structuredClone(validOutput());
multipleViolations.domains[1].cards[0].preview = '偏财透出意味着明天一定会得到巨额收益，并从此彻底解决所有个人财务问题与现实压力。';
multipleViolations.domains[3].cards[2].preview = '月令组合可以确诊疾病，并给出明确药物与长期治疗方案，完全不需要任何现实检查。';
const promptOwnedOutput = validateMediumInsightOutput({
  output: multipleViolations,
  snapshot: snapshot(),
});
assert.ok(promptOwnedOutput.domains[1].cards[0].preview.includes('一定会'));
assert.ok(promptOwnedOutput.domains[3].cards[2].preview.includes('确诊疾病'));

const schemaText = JSON.stringify(MEDIUM_INSIGHT_RESPONSE_SCHEMA);
assert.equal(schemaText.includes('minItems'), false);
assert.equal(schemaText.includes('maxItems'), false);
console.log('✓ medium insight validator keeps hard 5×8/fact contracts without rejecting reviewable copy quality');
