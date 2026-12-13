import 'dotenv/config';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dailyFortunePromptEvalCases } from '../evals/dailyFortunePromptCases';
import {
  MEDIUM_INSIGHT_CONTEXT_VERSION,
  MEDIUM_INSIGHT_FACT_VERSION,
} from '../src/models/MediumInsight';
import {
  RECOMMENDATION_CONTRACT_VERSION,
  RECOMMENDATION_TAXONOMY_VERSION,
} from '../src/models/Recommendation';
import { generateDailyFortuneWithAi } from '../src/utils/dailyFortuneAi';
import { OpenRouterClient } from '../src/utils/openRouterClient';
import { generateInsightDetailWithAi, generateInsightFollowUpWithAi } from '../src/utils/insightCardContentAi';
import { generateMediumInsightsWithAi } from '../src/utils/mediumInsightAi';
import { generateRecommendationCandidatesWithAi } from '../src/utils/recommendationAi';

const mediumOnly = process.argv.includes('--medium-only');
const OUTPUT_PATH = mediumOnly
  ? '/tmp/zhizhi_medium_v12_latest_samples.json'
  : '/tmp/zhizhi_prompt_vnext_latest_samples.json';
const effectiveDate = '2026-08-21';

const structureFacts = [
  {
    ref: 'S1', source: 'month_command', canonical_source: 'structure.month_command',
    canonical_text: '月令为巳，月支主气丙火为正印；这是结构起点，不等于已经裁定最终格局。',
    fact_payload: { hour_precision: 'known', value: { month_branch: '巳', command_stem: '丙', command_ten_god: '正印' } },
    relation: null, participants: ['丁巳'], scope: 'natal', time_horizon: 'baseline', full_match: null, conditions: [],
  },
  {
    ref: 'S2', source: 'day_master_capacity', canonical_source: 'structure.day_master_capacity',
    canonical_text: '日主己土生于巳月，原局同时见火土承载与金水木泄耗克制；承载需要结合全局关系判断。',
    fact_payload: { hour_precision: 'known', value: { day_master: '己', month_state: '相', support: ['巳火', '丑土'], drains_controls: ['酉金', '亥水', '乙木'] } },
    relation: null, participants: ['己土', '丁巳', '辛酉', '己亥', '乙丑'], scope: 'natal', time_horizon: 'baseline', full_match: null, conditions: [],
  },
  {
    ref: 'S3', source: 'pattern_candidates', canonical_source: 'structure.pattern_candidates',
    canonical_text: '候选材料同时包含月支主气正印、月干偏印透出、食神透出和七杀出现；这里只保留候选依据，不裁定最终格局。',
    fact_payload: { hour_precision: 'known', value: { candidates: ['月支主气正印', '月干偏印透出', '食神透出', '七杀出现'], final_verdict: null } },
    relation: null, participants: ['丙火', '辛金', '乙木'], scope: 'natal', time_horizon: 'baseline', full_match: null, conditions: ['candidate_only'],
  },
  {
    ref: 'S4', source: 'yongshen_basis', canonical_source: 'structure.yongshen_basis',
    canonical_text: '取用材料显示巳月有热燥基础，原局亥丑又补充寒湿材料；只用于调候、扶抑、病药与通关推演，不输出最终喜用结论。',
    fact_payload: { hour_precision: 'known', value: { tiaohou: { climate_problems: [{ type: 'heat', sources: ['巳月火起'] }, { type: 'dryness', sources: ['巳月燥热渐成'] }, { type: 'cold', sources: ['日支亥、时支丑补充寒湿材料'] }, { type: 'dampness', sources: ['日支亥、时支丑补充湿气材料'] }] }, methods: ['调候', '扶抑', '病药', '通关'], final_yongshen: null } },
    relation: null, participants: ['己土'], scope: 'natal', time_horizon: 'baseline', full_match: null, conditions: ['basis_only'],
  },
  {
    ref: 'S5', source: 'storage_event', canonical_source: 'structure.storage_events.hour.丑',
    canonical_text: '时支丑为金库，当前原局状态为 storage_present；只表示墓库存在。',
    fact_payload: { hour_precision: 'known', value: { branch: '丑', position: 'time', storage_element: '金', event: 'storage_present', evidence: ['时支丑为金库'] } },
    relation: null, participants: ['丑'], scope: 'natal_time_storage', time_horizon: 'baseline', full_match: null, conditions: [],
  },
] as any[];

const mediumSnapshot = {
  version: MEDIUM_INSIGHT_FACT_VERSION,
  effective_date: effectiveDate,
  profile_id: '00000000-0000-4000-8000-000000000921',
  profile_updated_at: '2026-08-21T00:00:00.000Z',
  facts: [
    ...structureFacts,
    { ref: 'F1', source: 'day_master', canonical_source: 'natal.day_master', canonical_text: '日主为己土。', relation: null, participants: ['己'], scope: 'natal', time_horizon: 'baseline', full_match: null, conditions: [] },
    { ref: 'F2', source: 'natal_pillar', canonical_source: 'natal.pillar.year', canonical_text: '年柱辛酉，天干十神食神，藏干辛(食神)。', relation: null, participants: ['辛酉'], scope: 'natal_year', time_horizon: 'baseline', full_match: null, conditions: [] },
    { ref: 'F3', source: 'natal_pillar', canonical_source: 'natal.pillar.month', canonical_text: '月柱丁巳，天干十神偏印，藏干丙(正印)、戊(劫财)、庚(伤官)。', relation: null, participants: ['丁巳'], scope: 'natal_month', time_horizon: 'baseline', full_match: null, conditions: [] },
    { ref: 'F4', source: 'natal_pillar', canonical_source: 'natal.pillar.day', canonical_text: '日柱己亥，藏干壬(正财)、甲(正官)。', relation: null, participants: ['己亥'], scope: 'natal_day', time_horizon: 'baseline', full_match: null, conditions: [] },
    { ref: 'F5', source: 'natal_pillar', canonical_source: 'natal.pillar.hour', canonical_text: '时柱乙丑，天干十神七杀，藏干己(比肩)、癸(偏财)、辛(食神)。', relation: null, participants: ['乙丑'], scope: 'natal_hour', time_horizon: 'baseline', full_match: null, conditions: [] },
    { ref: 'F6', source: 'natal_interaction', canonical_source: 'natal.interaction.month_day', canonical_text: '原局月支巳与日支亥构成地支相冲。', relation: 'branch_clash', participants: ['丁巳', '己亥'], scope: 'natal', time_horizon: 'baseline', full_match: true, conditions: ['adjacent'] },
    { ref: 'F7', source: 'dayun', canonical_source: 'timing.dayun', canonical_text: '当前大运戊子，戊为劫财，子为偏财背景；用于解释十年环境，不代表具体事件。', relation: null, participants: ['戊子'], scope: 'dayun', time_horizon: 'ten_years', full_match: null, conditions: [] },
    { ref: 'F8', source: 'dayun_interaction', canonical_source: 'dayun.interaction.three_meeting', canonical_text: '大运子与原局亥、丑成员构成子亥丑三会关系，成员齐全但现实落点仍需验证。', relation: 'branch_three_meeting', participants: ['戊子', '己亥', '乙丑'], scope: 'dayun_to_natal', time_horizon: 'ten_years', full_match: true, conditions: [] },
    { ref: 'F9', source: 'dayun_interaction', canonical_source: 'dayun.interaction.month', canonical_text: '大运子与原局月支巳存在暗合材料，长期环境与社会角色之间存在隐性牵动。', relation: 'branch_hidden_combination', participants: ['戊子', '丁巳'], scope: 'dayun_to_natal', time_horizon: 'ten_years', full_match: true, conditions: [] },
  ],
} as any;

const groundingContext = {
  version: MEDIUM_INSIGHT_CONTEXT_VERSION,
  user_context: {
    declared: {
      mbti: 'INTJ',
      life_stage: { primary: 'building', tags: ['产品上线阶段'] },
      work_study: {
        mode: 'career', career_status: 'founder', occupation: '产品负责人', industry: 'AI consumer app',
        study_status: null, school: null, current_goal: '推进产品上线并协调跨团队协作',
      },
      relationship: { status: 'prefer_not_to_say', current_focus: null },
    },
    zhizhi_understanding: {
      snapshot_version: 'sample-v1', current_focus: ['产品上线', '内容质量'],
      expression_preferences: ['具体', '直接'], behavior_signals: [], updated_at: '2026-08-21T00:00:00.000Z',
    },
  },
} as any;

function member(layer: string, ganZhi: string) {
  const [stem, branch] = Array.from(ganZhi);
  return { layer, gan_zhi: ganZhi, stem, branch };
}

function interaction(id: string, scope: string, relation: string, members: any[], fullMatch: boolean | null = true) {
  return {
    id, scope, relation, members, center_branch: null, time_horizon: scope.startsWith('liuyue') ? 'month' : scope.startsWith('liunian') ? 'year' : 'ten_years',
    adjacent: null, full_match: fullMatch, missing_branch: null, seen_stem: null,
  };
}

const timeWindows = [
  {
    window_key: 'dayun:2024:戊子', kind: 'dayun', bucket: 'current_or_parent_dayun', detail_level: 'evidence',
    parent_window_keys: [], is_current: true, target_window: { valid_from: '2024-01-01', valid_until: '2033-12-31' },
    timing: { gan_zhi: '戊子', stem: '戊', branch: '子', hidden_stems: [{ stem: '癸', ten_god: '偏财' }] },
    interaction_rule_version: 'mingli_interactions_v1', interactions: [
      interaction('dayun_to_natal:branch_three_meeting:子亥丑', 'dayun_to_natal', 'branch_three_meeting', [member('dayun', '戊子'), member('natal_day', '己亥'), member('natal_hour', '乙丑')]),
      interaction('dayun_to_natal:branch_hidden_combination:子巳', 'dayun_to_natal', 'branch_hidden_combination', [member('dayun', '戊子'), member('natal_month', '丁巳')]),
    ],
  },
  {
    window_key: 'liunian:2026:丙午', kind: 'liunian', bucket: 'parent_liunian', detail_level: 'evidence',
    parent_window_keys: ['dayun:2024:戊子'], is_current: true, target_window: { valid_from: '2026-01-01', valid_until: '2026-12-31' },
    timing: { gan_zhi: '丙午', stem: '丙', branch: '午', hidden_stems: [{ stem: '丁', ten_god: '偏印' }, { stem: '己', ten_god: '比肩' }] },
    interaction_rule_version: 'mingli_interactions_v1', interactions: [
      interaction('liunian_to_dayun:branch_clash:午子', 'liunian_to_dayun', 'branch_clash', [member('liunian', '丙午'), member('dayun', '戊子')]),
      interaction('liunian_to_natal:branch_hidden_combination:午亥', 'liunian_to_natal', 'branch_hidden_combination', [member('liunian', '丙午'), member('natal_day', '己亥')]),
    ],
  },
  {
    window_key: 'liuyue:2026-08:甲申', kind: 'liuyue', bucket: 'recent_12_liuyue', detail_level: 'evidence',
    parent_window_keys: ['dayun:2024:戊子', 'liunian:2026:丙午'], is_current: true, target_window: { valid_from: '2026-08-07', valid_until: '2026-09-06' },
    timing: { gan_zhi: '甲申', stem: '甲', branch: '申', hidden_stems: [{ stem: '庚', ten_god: '伤官' }, { stem: '壬', ten_god: '正财' }, { stem: '戊', ten_god: '劫财' }] },
    interaction_rule_version: 'mingli_interactions_v1', interactions: [
      interaction('liuyue_to_natal:stem_five_combination:甲己', 'liuyue_to_natal', 'stem_five_combination', [member('liuyue', '甲申'), member('natal_day', '己亥')]),
      interaction('liuyue_to_natal:branch_break:申巳', 'liuyue_to_natal', 'branch_break', [member('liuyue', '甲申'), member('natal_month', '丁巳')]),
      interaction('liuyue_to_natal:branch_punishment:申巳', 'liuyue_to_natal', 'branch_punishment', [member('liuyue', '甲申'), member('natal_month', '丁巳')]),
      interaction('liuyue_to_natal:branch_six_combination:申巳', 'liuyue_to_natal', 'branch_six_combination', [member('liuyue', '甲申'), member('natal_month', '丁巳')]),
      interaction('liuyue_to_natal:branch_piercing:申亥', 'liuyue_to_natal', 'branch_piercing', [member('liuyue', '甲申'), member('natal_day', '己亥')]),
      interaction('liuyue_to_natal:branch_half_meeting:申酉', 'liuyue_to_natal', 'branch_half_meeting', [member('liuyue', '甲申'), member('natal_year', '辛酉')], false),
      interaction('liuyue_to_dayun:branch_half_harmony:申子', 'liuyue_to_dayun', 'branch_half_harmony', [member('liuyue', '甲申'), member('dayun', '戊子')], false),
      interaction('liuyue_to_dayun:stem_control_clash:甲戊', 'liuyue_to_dayun', 'stem_control_clash', [member('liuyue', '甲申'), member('dayun', '戊子')]),
    ],
  },
] as any[];

const recommendationInput = {
  contract_version: RECOMMENDATION_CONTRACT_VERSION,
  taxonomy_version: RECOMMENDATION_TAXONOMY_VERSION,
  effective_date: effectiveDate,
  timezone: 'Asia/Hong_Kong',
  fortune_facts: {
    contract_version: 'daily_fortune_ai_first_v4', effective_date: effectiveDate, timezone: 'Asia/Hong_Kong',
    natal: {
      day_master: '己',
      pillars: [
        { position: 'year', gan_zhi: '辛酉', stem: '辛', branch: '酉', ten_god: '食神', hidden_stems: [{ stem: '辛', ten_god: '食神' }] },
        { position: 'month', gan_zhi: '丁巳', stem: '丁', branch: '巳', ten_god: '偏印', hidden_stems: [{ stem: '丙', ten_god: '正印' }, { stem: '戊', ten_god: '劫财' }, { stem: '庚', ten_god: '伤官' }] },
        { position: 'day', gan_zhi: '己亥', stem: '己', branch: '亥', ten_god: '日主', hidden_stems: [{ stem: '壬', ten_god: '正财' }, { stem: '甲', ten_god: '正官' }] },
        { position: 'hour', gan_zhi: '乙丑', stem: '乙', branch: '丑', ten_god: '七杀', hidden_stems: [{ stem: '己', ten_god: '比肩' }, { stem: '癸', ten_god: '偏财' }, { stem: '辛', ten_god: '食神' }] },
      ],
    },
    mingli_interactions: { rule_version: 'mingli_interactions_v1', natal: [interaction('natal:branch_clash:巳亥', 'natal', 'branch_clash', [member('natal_month', '丁巳'), member('natal_day', '己亥')])] },
  },
  structure_facts: structureFacts,
  time_windows: timeWindows,
  available_fact_refs: [
    { ref: 'natal:pillar:year', valid_from: '1995-01-01', valid_until: null },
    { ref: 'natal:pillar:month', valid_from: '1995-01-01', valid_until: null },
    { ref: 'natal:pillar:day', valid_from: '1995-01-01', valid_until: null },
    { ref: 'natal:pillar:hour', valid_from: '1995-01-01', valid_until: null },
    ...timeWindows.flatMap((window) => [
      { ref: `time:${window.window_key}:timing`, valid_from: window.target_window.valid_from, valid_until: window.target_window.valid_until },
      ...window.interactions.map((item: any) => ({ ref: `time:${window.window_key}:interaction:${item.id}`, valid_from: window.target_window.valid_from, valid_until: window.target_window.valid_until })),
    ]),
  ],
  reality_context: {
    personality: { mbti: 'INTJ', jungian_function_order: ['Ni', 'Te', 'Fi', 'Se', 'Ne', 'Ti', 'Fe', 'Si'] },
    life_stage: { primary: 'building', tags: ['产品上线阶段'] },
    work_study: { mode: 'career', career_status: 'founder', occupation: '产品负责人', industry: 'AI consumer app', study_status: null, school: null, current_goal: '推进产品上线并协调跨团队协作' },
    relationship: { status: 'unknown', declared_status: 'prefer_not_to_say', current_focus: null },
    saved_understanding: { snapshot_version: 'sample-v1', current_focus: ['产品上线', '内容质量'], expression_preferences: ['具体', '直接'], behavior_signals: [], updated_at: '2026-08-21T00:00:00.000Z' },
  },
  preference_context: { recent_14d: [], long_term_90d: [], current_session_opens: [] },
  content_history: [],
  time_window_history: [],
} as any;

const output: Record<string, any> = {
  requested_model: process.env.DAILY_FORTUNE_AI_MODEL,
  generated_at: new Date().toISOString(),
  fixture: { effective_date: effectiveDate, pillars: ['辛酉', '丁巳', '己亥', '乙丑'], dayun: '戊子', liunian: '丙午', liuyue: '甲申' },
};

function save() {
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(output, null, 2));
}

async function resolveModelVersion(): Promise<string | null> {
  const model = process.env.DAILY_FORTUNE_AI_MODEL?.trim();
  if (!model) return null;
  const response = await new OpenRouterClient().generate({
    model, timeoutMs: 30_000, systemPrompt: 'Answer briefly.', userPrompt: 'Reply with exactly OK.',
    generationConfig: { temperature: 0, topP: 1, maxOutputTokens: 64, reasoningEffort: 'low' },
  }) as { model?: string };
  return response.model ?? null;
}

async function main() {
  output.resolved_model_version = await resolveModelVersion();
  console.log(`model=${output.requested_model} resolved=${output.resolved_model_version}`);

  if (mediumOnly) {
    output.medium = await generateMediumInsightsWithAi({ snapshot: mediumSnapshot, groundingContext, recentCards: [] });
    save();
    console.log(`medium=ready output=${OUTPUT_PATH}`);
    return;
  }

  const dailyCase = dailyFortunePromptEvalCases.find((item) => item.id === 'four-pillar-hour-included');
  if (!dailyCase) throw new Error('daily fixture missing');
  output.daily = { case_id: dailyCase.id, title: dailyCase.title, content: await generateDailyFortuneWithAi(dailyCase.facts) };
  save();
  console.log('daily=ready');

  const medium = await generateMediumInsightsWithAi({ snapshot: mediumSnapshot, groundingContext, recentCards: [] });
  output.medium = medium;
  save();
  console.log('medium=ready');

  const recommendation = await generateRecommendationCandidatesWithAi(recommendationInput, undefined, randomUUID);
  output.recommendation = recommendation;
  save();
  console.log('recommendation=ready');

  const mediumCards = medium.output.domains.flatMap((domain) => domain.cards.map((card) => ({ ...card, domain: domain.domain })));
  const selectedMedium = mediumCards.find((card) => card.domain === 'career' && card.content_type === 'self_explanation')
    ?? mediumCards.find((card) => card.domain === 'career' && card.content_type === 'tension')
    ?? mediumCards[0];
  const selectedLarge = recommendation.candidates.find((card) => (
    card.content_profile.domain === 'career'
    && card.content_profile.content_horizon === 'month'
  )) ?? recommendation.candidates[0];
  if (!selectedMedium || !selectedLarge) throw new Error('source card selection failed');

  const mediumDetail = await generateInsightDetailWithAi({
    sourceType: 'medium', sourceItem: selectedMedium, selectedFactSnapshot: mediumSnapshot,
    groundingContextSnapshot: groundingContext, allowedFactRefs: mediumSnapshot.facts.map((fact: any) => fact.ref),
  });
  const largeDetail = await generateInsightDetailWithAi({
    sourceType: 'large', sourceItem: selectedLarge as unknown as Record<string, unknown>,
    selectedFactSnapshot: { structure_facts: structureFacts, fortune_facts: recommendationInput.fortune_facts, time_windows: timeWindows },
    groundingContextSnapshot: recommendationInput.reality_context,
    allowedFactRefs: [...structureFacts.map((fact) => fact.ref), ...recommendationInput.available_fact_refs.map((fact: any) => fact.ref)],
  });
  output.details = {
    medium: { source: selectedMedium, generated: mediumDetail },
    large: { source: selectedLarge, generated: largeDetail },
  };
  save();
  console.log('details=ready');

  output.follow_up = await generateInsightFollowUpWithAi({
    sourceItem: selectedLarge as unknown as Record<string, unknown>,
    selectedFactSnapshot: { structure_facts: structureFacts, fortune_facts: recommendationInput.fortune_facts, time_windows: timeWindows },
    groundingContextSnapshot: recommendationInput.reality_context,
    detailContent: largeDetail.content,
    conversationHistory: [],
    question: largeDetail.content.suggested_follow_ups[0],
    allowedFactRefs: [...structureFacts.map((fact) => fact.ref), ...recommendationInput.available_fact_refs.map((fact: any) => fact.ref)],
  });
  save();
  console.log(`output=${OUTPUT_PATH}`);
}

void main().catch((error) => {
  output.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  save();
  console.error(output.error);
  process.exitCode = 1;
});
