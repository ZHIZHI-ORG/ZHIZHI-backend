import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
process.env.SUPABASE_ANON_KEY ||= 'test-anon-key';
process.env.DAILY_FORTUNE_AI_MODEL ||= 'google/gemini-test';
process.env.MEDIUM_INSIGHT_AI_MODEL ||= 'google/gemini-test';
process.env.RECOMMENDATION_AI_MODEL ||= 'google/gemini-test';
process.env.INSIGHT_CONTENT_AI_MODEL ||= 'google/gemini-test';

import {
  SUPPORTED_LOCALES,
  SupportedLocale,
  hasCjkCharacters,
  parseOptionalLocale,
  resolveLegalLocale,
} from '../src/utils/locale';
import {
  BAZI_ENGLISH_PROMPT_GLOSSARY_GUIDE,
  EARTHLY_BRANCH_GLOSSARY,
  FIVE_ELEMENT_GLOSSARY,
  HEAVENLY_STEM_GLOSSARY,
  LIFECYCLE_STAGE_GLOSSARY,
  MINGLI_RELATION_GLOSSARY,
  PILLAR_AND_PALACE_GLOSSARY,
  TEN_GOD_GLOSSARY,
  lookupBaziGlossary,
} from '../src/utils/baziGlossary';
import { buildBaziBasicInfo } from '../src/utils/baziBasicInfo';
import {
  DAILY_FORTUNE_PROMPT_EN_VERSION,
  DAILY_FORTUNE_PROMPT_VERSION,
  DAILY_FORTUNE_RENDITION_PROMPT_VERSION,
  DailyFortuneAiContent,
  DailyFortuneFactPackage,
  DailyFortuneFollowUp,
  DailyFortuneScene,
} from '../src/models/DailyFortune';
import {
  MEDIUM_INSIGHT_CONTRACT_VERSION,
  MEDIUM_INSIGHT_CONTEXT_VERSION,
  MEDIUM_INSIGHT_DOMAINS,
  MEDIUM_INSIGHT_FACT_VERSION,
  MEDIUM_INSIGHT_OUTPUT_SCHEMA_VERSION,
  MEDIUM_INSIGHT_PROMPT_EN_VERSION,
  MEDIUM_INSIGHT_PROMPT_VERSION,
  MEDIUM_INSIGHT_RENDITION_PROMPT_VERSION,
} from '../src/models/MediumInsight';
import {
  RECOMMENDATION_CANDIDATE_POOL_VERSION,
  RECOMMENDATION_CONTRACT_VERSION,
  RECOMMENDATION_PROMPT_EN_VERSION,
  RECOMMENDATION_PROMPT_VERSION,
  RECOMMENDATION_RENDITION_PROMPT_VERSION,
  RECOMMENDATION_TAXONOMY_VERSION,
} from '../src/models/Recommendation';
import {
  INSIGHT_CARD_CONTENT_CONTRACT_VERSION,
  INSIGHT_CARD_DETAIL_RENDITION_PROMPT_VERSION,
  INSIGHT_CARD_DETAIL_SCHEMA_VERSION,
  INSIGHT_CARD_FOLLOW_UP_PROMPT_EN_VERSION,
  INSIGHT_CARD_FOLLOW_UP_PROMPT_VERSION,
  INSIGHT_CARD_FOLLOW_UP_RENDITION_PROMPT_VERSION,
  INSIGHT_CARD_FOLLOW_UP_SCHEMA_VERSION,
  INSIGHT_CARD_LARGE_DETAIL_PROMPT_EN_VERSION,
  INSIGHT_CARD_LARGE_DETAIL_PROMPT_VERSION,
} from '../src/models/InsightCardContent';
import {
  generateDailyFortuneWithAi,
  renderDailyFortuneWithAi,
} from '../src/utils/dailyFortuneAi';
import {
  generateMediumInsightsWithAi,
  renderMediumInsightsWithAi,
} from '../src/utils/mediumInsightAi';
import {
  generateRecommendationCandidatesWithAi,
  renderRecommendationBatchWithAi,
} from '../src/utils/recommendationAi';
import {
  generateInsightDetailWithAi,
  generateInsightFollowUpWithAi,
  renderInsightDetailWithAi,
  renderInsightFollowUpWithAi,
} from '../src/utils/insightCardContentAi';
import {
  buildDailyFortuneFactPackage,
  createDailyFortuneService,
} from '../src/services/dailyFortuneService';
import { createMediumInsightService } from '../src/services/mediumInsightService';
import { createRecommendationService } from '../src/services/recommendationService';
import { createInsightCardContentService } from '../src/services/insightCardContentService';
import {
  persistReadyDailyFortuneHistory,
  persistReadyInsightDetailHistory,
  listHistoryRecords,
  getHistoryRecord,
} from '../src/services/historyService';
import { historyRepository } from '../src/database/repositories/HistoryRepository';
import { ContentRenditionRow, ContentRenditionSourceKind } from '../src/database/repositories/ContentRenditionRepository';
import { createDailyFortuneHandler } from '../api/v2/fortune/daily';
import { createMediumInsightDailyHandler } from '../api/v2/insights/medium/daily';
import { createRecommendationNextHandler } from '../api/v2/recommendations/next';
import { createRecommendationBatchHandler } from '../api/v2/recommendations/[batchId]';
import { createInsightDetailsHandler } from '../api/v2/insights/details';
import { createInsightFollowUpsHandler } from '../api/v2/insights/follow-ups';
import sendCodeHandler from '../api/auth/send-code';
import { ValidationError } from '../src/utils/errors';

const USER_ID = '00000000-0000-4000-8000-000000000101';
const PROFILE_ID = '00000000-0000-4000-8000-000000000102';
const ARTIFACT_ID = '00000000-0000-4000-8000-000000000103';
const MEDIUM_BATCH_ID = '00000000-0000-4000-8000-000000000104';
const LARGE_BATCH_ID = '00000000-0000-4000-8000-000000000105';
const DETAIL_ID = '00000000-0000-4000-8000-000000000106';
const FOLLOW_UP_ID = '00000000-0000-4000-8000-000000000107';
const SESSION_ID = 'bilingual-session-1';
const NOW = new Date('2026-08-13T12:00:00.000Z');

function providerJson(payload: unknown) {
  return {
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(payload) } }],
    usage: { prompt_tokens: 900, completion_tokens: 1400, total_tokens: 2300 },
  };
}

function makeEngineBundle() {
  const pillar = (position: string, stem: string, branch: string) => ({
    position,
    stem,
    branch,
    ten_god: '七杀',
    hidden_stems: [{ stem, ten_god: '七杀', element: '金' }],
  });
  const timing = (gan_zhi: string, stem: string, branch: string) => ({
    gan_zhi,
    stem,
    branch,
    hidden_stems: [{ stem, ten_god: '正印', element: '水' }],
  });
  return {
    profile: {
      id: PROFILE_ID,
      owner_user_id: USER_ID,
      is_owner: true,
      name: 'Bilingual Tester',
      gender: 'female',
      birth_year: 1995,
      birth_month: 8,
      birth_day: 12,
      birth_hour: 14,
      birth_minute: 30,
      is_lunar: false,
      birth_timezone: 'Asia/Shanghai',
      birth_country: '中国',
      birth_region: '上海',
      full_chart: {},
      daily_fortune_context: {
        mbti: 'INTJ',
        life_stage: { primary: '职业转换期', tags: ['跨国团队协作'] },
        work_study: { mode: 'career', occupation: '产品经理', current_goal: '推进新项目' },
        relationship: { status: 'single', current_focus: null },
      },
      updated_at: '2026-08-13T00:00:00.000Z',
      created_at: '2026-08-01T00:00:00.000Z',
    },
    chart: {
      day_master: '甲',
      day_master_element: '木',
      pillars: [
        pillar('year', '乙', '亥'),
        pillar('month', '甲', '申'),
        pillar('day', '甲', '戌'),
        pillar('hour', '辛', '未'),
      ],
      mingli_facts: { rule_version: 'mingli_interactions_v1', natal_interactions: [] },
    },
    timeline: {
      active_luck_context: {
        dayun: { ...timing('丁亥', '丁', '亥'), start_year: 2022, end_year: 2031 },
        liunian: { ...timing('丙午', '丙', '午'), year: 2026 },
        liuyue: { ...timing('丙申', '丙', '申'), start_date: '2026-08-07', end_date: '2026-09-07' },
        liuri: { ...timing('己丑', '己', '丑'), date: '2026-08-13' },
      },
      timing_interactions: [],
    },
    zipingStructureFacts: {
      method_version: 'ziping_structure_v2_fact_layer',
      hour_precision: 'known',
      observed_pillars: ['year', 'month', 'day', 'hour'],
      gan_zhi_effects: {
        relations: [],
        activated_elements: [],
        damaged_targets: [],
        storage_events: [{ branch: '戌', position: 'day', storage_element: '火', event: 'storage_present', evidence: ['日支见戌库'] }],
      },
      month_command: {
        month_branch: '申',
        command_stem: '庚',
        command_ten_god: '七杀',
        is_mixed_qi_month: false,
        hidden_stems: [],
        penetrations: [],
        climate_facts: { cold_sources: [], heat_sources: [], dryness_sources: [], dampness_sources: [] },
      },
      day_master_facts: {
        day_master: '甲',
        element: '木',
        season_state: { month_branch: '申', state: '绝', basis: 'fixture' },
        roots: [],
        supporting_facts: { resource_stems: [], peer_stems: [], resource_hidden_stems: [], peer_hidden_stems: [] },
        pressure_facts: { wealth: [], officer_killing: [], output: [] },
      },
      pattern_candidates: { regular: [], mixed_qi: [], auxiliary: [], usable_god_materials_for_lu_ren: [], notes: [] },
      yongshen_basis_facts: {
        tiaohou: { climate_problems: [] },
        summary_materials: {
          supporting_materials: [{ kind: 'element', value: '水', sources: ['杀印相生:fixture'] }],
          opposing_materials: [],
          conflicting_materials: [],
        },
        notes: ['fixture'],
      },
    },
  } as any;
}

function makeAccess(tier: 'free' | 'member', largeRemaining = 1) {
  return {
    user_id: USER_ID,
    tier,
    is_member: tier === 'member',
    daily_fortune_follow_ups_unlocked: tier === 'member',
    product_day: '2026-08-13',
    timezone: 'Asia/Shanghai',
    reset_at: '2026-08-14T02:30:00.000Z',
    large: { limit: tier === 'member' ? 5 : 1, used: tier === 'member' ? 5 - largeRemaining : 1 - largeRemaining, reserved: 0, remaining: largeRemaining },
    medium: { limit: tier === 'member' ? 10 : 2, used: 0, reserved: 0, remaining: tier === 'member' ? 10 : 2 },
  } as any;
}

function makeDailyContentZh(): DailyFortuneAiContent {
  const followUps = (prefix: string): [DailyFortuneFollowUp, DailyFortuneFollowUp] => [
    { question: `${prefix}今天最值得先确认哪个信号？`, answer: `${prefix}今天可先核对截止时间与关键责任人边界，用十分钟把待定事项拆成两步再推进，避免在口径未齐时反复返工。` },
    { question: `${prefix}如果节奏被打乱怎样稳住？`, answer: `${prefix}把临时插单先记入待办列表，优先守住当前最重要的一项交付，下班前再统一回复次要请求。` },
  ];
  const makeScene = (scene: DailyFortuneScene, name: string) => ({
    scene,
    headline: `${name}重在先定标准`,
    items: [
      {
        kind: 'possible_event' as const,
        title: `${name}节点收紧`,
        body: `${name}上容易遇到验收口径收紧的推进窗口。今天申月七杀压力偏明显，但水印可化压为序，提前写成三条简短清单能减少下午的往返确认。`,
        follow_up_questions: followUps(`${name}事项一`),
      },
      {
        kind: 'attention' as const,
        title: `${name}留出缓冲`,
        body: `${name}里留意群聊里临时冒出的加急请求。流日引动日支时容易为了求快而揽下额外负担，回复前留出半小时核对余量更稳妥。`,
        follow_up_questions: followUps(`${name}事项二`),
      },
    ] as [any, any],
  });
  return {
    overall: {
      headline: '先定边界再稳步推进',
      body: '今天外部节奏偏紧，申月主气七杀带来明确的时间与标准压力，好在原局有印星承接，适合把复杂任务收束成可核对的小步骤。与其同时回应所有人的催促，不如先锁定一件今天必须落地的核心事项，其余沟通留出确认窗口。',
      follow_up_questions: followUps('整体'),
    },
    selected_scenes: [
      makeScene('career', '工作推进'),
      makeScene('health', '精力作息'),
    ],
  };
}

function makeDailyContentEn(): DailyFortuneAiContent {
  const followUps = (prefix: string): [DailyFortuneFollowUp, DailyFortuneFollowUp] => [
    {
      question: `What practical signal should I check first for ${prefix} today?`,
      answer: `Start by checking whether roles and deadlines are written down clearly before you commit extra hours to ${prefix}. Under today's Seven Killings pressure channeled through Resource support, ten minutes of upfront scope clarity prevents an afternoon of avoidable back-and-forth edits and keeps your energy steady.`,
    },
    {
      question: `How can I reset my pace if ${prefix} gets interrupted mid-afternoon?`,
      answer: `Park incoming side requests on a short holding list instead of switching tasks immediately during ${prefix}. Finishing one concrete deliverable before answering non-urgent messages lets your chart's Resource pathway turn external pressure into structured momentum without draining your evening recovery window.`,
    },
  ];
  const makeScene = (scene: DailyFortuneScene, label: string) => ({
    scene,
    headline: `Steady Scope Shapes ${label} Rhythm`,
    items: [
      {
        kind: 'possible_event' as const,
        title: `Clearer ${label} Milestones`,
        body: `Review conversations around ${label} may sharpen around concrete acceptance criteria this afternoon. With Month Branch main qi Seven Killings active alongside stabilizing Resource support, writing three clear checkpoints early turns high standards into clean progress rather than late revisions.`,
        follow_up_questions: followUps(`${label} checkpoint`),
      },
      {
        kind: 'attention' as const,
        title: `Guard ${label} Margin`,
        body: `Unplanned urgent requests around ${label} could tempt you into quick same-day promises today. Because today's Day Branch activation amplifies deadline sensitivity, pausing thirty minutes to check current bandwidth protects your focus and evening rest.`,
        follow_up_questions: followUps(`${label} margin`),
      },
    ] as [any, any],
  });
  return {
    overall: {
      headline: 'Set Clear Scope Before Picking Up Speed',
      body: 'External expectations feel brisk today, yet pressure works in your favor once boundaries are explicit. Your chart pairs Month Branch main qi Seven Killings counterforce with steady Resource support, which favors turning incoming demands into a clear checklist rather than reacting to every ping at once. Pick the single deliverable that genuinely moves today forward, confirm any fuzzy assumptions in writing, and leave breathing room before evening rest.',
      follow_up_questions: followUps('overall pace'),
    },
    selected_scenes: [
      makeScene('career', 'Work'),
      makeScene('health', 'Energy'),
    ],
  };
}

function toDailyRenditionPayload(draft: DailyFortuneAiContent) {
  return {
    overall: draft.overall,
    scenes: draft.selected_scenes.map((scene) => ({
      headline: scene.headline,
      items: scene.items.map((item) => ({
        title: item.title,
        body: item.body,
        follow_up_questions: item.follow_up_questions,
      })),
    })),
  };
}

function makeInMemoryRenditionRepo() {
  const store = new Map<string, ContentRenditionRow>();
  let claimCalls = 0;
  const keyOf = (kind: ContentRenditionSourceKind, sourceId: string, targetLocale: SupportedLocale) =>
    `${kind}|${sourceId}|${targetLocale}`;

  return {
    store,
    getClaimCalls: () => claimCalls,
    repo: {
      claim: async (input: {
        userId: string;
        sourceKind: ContentRenditionSourceKind;
        sourceId: string;
        sourceLocale: SupportedLocale;
        targetLocale: SupportedLocale;
      }) => {
        claimCalls += 1;
        const key = keyOf(input.sourceKind, input.sourceId, input.targetLocale);
        const existing = store.get(key);
        if (existing) {
          if (existing.status === 'ready') {
            return {
              outcome: 'ready' as const,
              renditionId: existing.id,
              status: 'ready' as const,
              leaseToken: null,
              leaseEpoch: existing.lease_epoch,
              leaseExpiresAt: null,
              nextAttemptAt: null,
            };
          }
          if (existing.status === 'generating' && existing.lease_expires_at && Date.parse(existing.lease_expires_at) > NOW.getTime()) {
            return {
              outcome: 'join' as const,
              renditionId: existing.id,
              status: 'generating' as const,
              leaseToken: null,
              leaseEpoch: existing.lease_epoch,
              leaseExpiresAt: existing.lease_expires_at,
              nextAttemptAt: null,
            };
          }
          const nextEpoch = existing.lease_epoch + 1;
          const leaseToken = randomUUID();
          const updated: ContentRenditionRow = {
            ...existing,
            status: 'generating',
            lease_token: leaseToken,
            lease_epoch: nextEpoch,
            lease_expires_at: new Date(NOW.getTime() + 150_000).toISOString(),
            attempt_count: existing.attempt_count + 1,
            updated_at: NOW.toISOString(),
          };
          store.set(key, updated);
          return {
            outcome: 'owner_takeover' as const,
            renditionId: updated.id,
            status: 'generating' as const,
            leaseToken,
            leaseEpoch: nextEpoch,
            leaseExpiresAt: updated.lease_expires_at,
            nextAttemptAt: null,
          };
        }
        const id = randomUUID();
        const leaseToken = randomUUID();
        const created: ContentRenditionRow = {
          id,
          user_id: input.userId,
          source_kind: input.sourceKind,
          source_id: input.sourceId,
          source_locale: input.sourceLocale,
          target_locale: input.targetLocale,
          status: 'generating',
          lease_token: leaseToken,
          lease_epoch: 1,
          lease_expires_at: new Date(NOW.getTime() + 150_000).toISOString(),
          attempt_count: 1,
          attempt_window_started_at: NOW.toISOString(),
          next_attempt_at: null,
          payload_json: null,
          prompt_version: null,
          output_schema_version: null,
          model_id: null,
          generation_metrics_json: null,
          last_error_code: null,
          ready_at: null,
          created_at: NOW.toISOString(),
          updated_at: NOW.toISOString(),
        };
        store.set(key, created);
        return {
          outcome: 'owner' as const,
          renditionId: id,
          status: 'generating' as const,
          leaseToken,
          leaseEpoch: 1,
          leaseExpiresAt: created.lease_expires_at,
          nextAttemptAt: null,
        };
      },
      findById: async (userId: string, renditionId: string) => {
        for (const row of store.values()) {
          if (row.user_id === userId && row.id === renditionId) return row;
        }
        return null;
      },
      findByTarget: async (
        userId: string,
        sourceKind: ContentRenditionSourceKind,
        sourceId: string,
        targetLocale: SupportedLocale,
      ) => {
        const row = store.get(keyOf(sourceKind, sourceId, targetLocale));
        return row && row.user_id === userId ? row : null;
      },
      findReadyByTargets: async (
        userId: string,
        sourceKind: ContentRenditionSourceKind,
        sourceIds: string[],
        targetLocale: SupportedLocale,
      ) => {
        const result: ContentRenditionRow[] = [];
        for (const sourceId of sourceIds) {
          const row = store.get(keyOf(sourceKind, sourceId, targetLocale));
          if (row && row.user_id === userId && row.status === 'ready') {
            result.push(row);
          }
        }
        return result;
      },
      finalize: async (input: {
        renditionId: string;
        userId: string;
        leaseToken: string;
        leaseEpoch: number;
        payload: Record<string, unknown>;
        promptVersion: string;
        outputSchemaVersion: string;
        modelId: string;
        metrics?: Record<string, unknown>;
      }) => {
        for (const [k, row] of store.entries()) {
          if (
            row.id === input.renditionId
            && row.user_id === input.userId
            && row.status === 'generating'
            && row.lease_token === input.leaseToken
            && row.lease_epoch === input.leaseEpoch
          ) {
            store.set(k, {
              ...row,
              status: 'ready',
              lease_token: null,
              lease_expires_at: null,
              next_attempt_at: null,
              payload_json: input.payload,
              prompt_version: input.promptVersion,
              output_schema_version: input.outputSchemaVersion,
              model_id: input.modelId,
              generation_metrics_json: input.metrics ?? {},
              ready_at: NOW.toISOString(),
              updated_at: NOW.toISOString(),
            });
            return true;
          }
        }
        return false;
      },
      markRetryWait: async (input: {
        renditionId: string;
        userId: string;
        leaseToken: string;
        leaseEpoch: number;
        retryAfterSeconds: number;
        errorCode?: string;
      }) => {
        for (const [k, row] of store.entries()) {
          if (row.id === input.renditionId && row.user_id === input.userId && row.lease_token === input.leaseToken) {
            store.set(k, {
              ...row,
              status: 'retry_wait',
              lease_token: null,
              lease_expires_at: null,
              next_attempt_at: new Date(NOW.getTime() + input.retryAfterSeconds * 1000).toISOString(),
              last_error_code: input.errorCode ?? null,
              updated_at: NOW.toISOString(),
            });
            return true;
          }
        }
        return false;
      },
      markFailed: async (input: {
        renditionId: string;
        userId: string;
        leaseToken: string;
        leaseEpoch: number;
        errorCode: string;
      }) => {
        for (const [k, row] of store.entries()) {
          if (row.id === input.renditionId && row.user_id === input.userId && row.lease_token === input.leaseToken) {
            store.set(k, {
              ...row,
              status: 'failed',
              lease_token: null,
              lease_expires_at: null,
              last_error_code: input.errorCode,
              updated_at: NOW.toISOString(),
            });
            return true;
          }
        }
        return false;
      },
    },
  };
}

function mockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: any = null;
  const res: any = {
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = String(value);
      return res;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
    send(payload: unknown) {
      body = payload;
      return res;
    },
  };
  return { res, getStatus: () => statusCode, getBody: () => body, headers };
}

async function testLocaleGlossaryBasicInfoAndMigration() {
  assert.deepEqual(SUPPORTED_LOCALES, ['zh-Hans', 'en']);
  assert.equal(parseOptionalLocale(undefined), 'zh-Hans');
  assert.equal(parseOptionalLocale('zh-Hans'), 'zh-Hans');
  assert.equal(parseOptionalLocale('en'), 'en');
  for (const invalid of [null, '', 'fr', 'zh-TW', 123, {}, []]) {
    assert.throws(
      () => parseOptionalLocale(invalid),
      (err: unknown) => err instanceof ValidationError,
      `Expected ValidationError for invalid locale: ${JSON.stringify(invalid)}`,
    );
  }
  assert.equal(resolveLegalLocale({ query: { locale: 'en' }, headers: {} }), 'en');
  assert.equal(resolveLegalLocale({ query: {}, headers: { 'accept-language': 'en-US,en;q=0.9,zh-CN;q=0.7' } }), 'en');
  assert.equal(resolveLegalLocale({ query: {}, headers: { 'accept-language': 'fr-FR,zh-CN;q=0.8' } }), 'zh-Hans');

  // Canonical glossary completeness
  assert.equal(Object.keys(HEAVENLY_STEM_GLOSSARY).length, 10);
  assert.equal(Object.keys(EARTHLY_BRANCH_GLOSSARY).length, 12);
  assert.equal(Object.keys(FIVE_ELEMENT_GLOSSARY).length, 5);
  assert.ok(Object.keys(PILLAR_AND_PALACE_GLOSSARY).length >= 4);
  assert.equal(Object.keys(TEN_GOD_GLOSSARY).length, 10);
  assert.equal(TEN_GOD_GLOSSARY['七杀'].enShort, 'Seven Killings');
  assert.ok((TEN_GOD_GLOSSARY['七杀'].forbiddenEn ?? []).some((p: string) => p.includes('Warrior')));
  assert.equal(Object.keys(LIFECYCLE_STAGE_GLOSSARY).length, 12);
  assert.equal(LIFECYCLE_STAGE_GLOSSARY['墓'].enShort, 'Vault Stage');
  assert.ok(Object.keys(MINGLI_RELATION_GLOSSARY).length >= 15);
  assert.equal(lookupBaziGlossary('七杀')?.enShort, 'Seven Killings');
  assert.ok(BAZI_ENGLISH_PROMPT_GLOSSARY_GUIDE.includes('Seven Killings'));
  assert.ok(BAZI_ENGLISH_PROMPT_GLOSSARY_GUIDE.includes('Vault Stage'));

  // buildBaziBasicInfo localized field labels without mutating canonical Chinese stems/branches
  const chartFixture = {
    gender: 'female',
    dayMaster: '甲',
    year: { stem: '乙', branch: '亥', tenGod: '劫财', hiddenStems: [{ stem: '壬', tenGod: '偏印' }], lifecycle: '长生', selfSitting: '死', naYin: '山头火', xunKong: '申酉', shenSha: ['天乙贵人'] },
    month: { stem: '甲', branch: '申', tenGod: '比肩', hiddenStems: [{ stem: '庚', tenGod: '七杀' }], lifecycle: '绝', selfSitting: '绝', naYin: '泉中水', xunKong: '午未', shenSha: [] },
    day: { stem: '甲', branch: '戌', tenGod: '日主', hiddenStems: [{ stem: '戊', tenGod: '偏财' }], lifecycle: '养', selfSitting: '养', naYin: '山头火', xunKong: '申酉', shenSha: [] },
    time: { stem: '辛', branch: '未', tenGod: '正官', hiddenStems: [{ stem: '己', tenGod: '正财' }], lifecycle: '墓', selfSitting: '衰', naYin: '路旁土', xunKong: '戌亥', shenSha: [] },
  } as any;
  const basicProfile = {
    id: PROFILE_ID,
    birth_year: 1995,
    birth_month: 8,
    birth_day: 12,
    birth_hour: 14,
    birth_minute: 30,
    gender: 'female',
    is_lunar: false,
    birth_timezone: 'Asia/Shanghai',
  } as any;
  const zhBasic = buildBaziBasicInfo({ profile: basicProfile, chart: chartFixture });
  const enBasic = buildBaziBasicInfo({ profile: basicProfile, chart: chartFixture, locale: 'en' });
  assert.deepEqual(zhBasic.field_labels, {
    gan_zhi: '干支',
    ten_gods: '十神',
    lifecycle: '星运',
    self_sitting: '自坐',
    na_yin: '纳音',
    xun_kong: '空亡',
  });
  assert.deepEqual(enBasic.field_labels, {
    gan_zhi: 'Pillar',
    ten_gods: 'Ten Gods',
    lifecycle: 'Cycle Stage',
    self_sitting: 'Self-Seated',
    na_yin: 'Na Yin',
    xun_kong: 'Void Branches',
  });
  assert.deepEqual(enBasic.pillars, zhBasic.pillars);

  // Migration 038 static contract check
  const migrationSql = fs.readFileSync(
    path.resolve(__dirname, '../../supabase/migrations/038_bilingual_content_renditions.sql'),
    'utf8',
  );
  for (const requiredToken of [
    'CREATE TABLE IF NOT EXISTS public.content_renditions',
    'protect_ready_content_rendition',
    'claim_content_rendition',
    'finalize_content_rendition',
    'mark_content_rendition_retry_wait',
    'mark_content_rendition_failed',
    'medium_insight_prompt_en_v1',
    'REVOKE ALL ON TABLE public.content_renditions FROM PUBLIC, anon, authenticated',
    'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.content_renditions TO service_role',
  ]) {
    assert.ok(migrationSql.includes(requiredToken), `Migration 038 missing ${requiredToken}`);
  }
}

async function testDirectEnglishFirstDraftGeneration() {
  // 1. Daily Fortune direct-EN AI + CJK rejection
  const bundle = makeEngineBundle();
  const facts: DailyFortuneFactPackage = buildDailyFortuneFactPackage(
    bundle,
    '2026-08-13',
    'Asia/Shanghai',
    { id: USER_ID, mbti: 'INTJ' } as any,
  );
  const enDailyDraft = makeDailyContentEn();
  let capturedDailySystemPrompt = '';
  const aiDailyEn = await generateDailyFortuneWithAi(
    facts,
    {
      generate: async (req) => {
        capturedDailySystemPrompt = req.systemPrompt;
        return providerJson(enDailyDraft) as any;
      },
    },
    'en',
  );
  assert.equal(aiDailyEn.overall.headline, enDailyDraft.overall.headline);
  assert.ok(capturedDailySystemPrompt.includes('Seven Killings'));
  assert.equal(hasCjkCharacters(JSON.stringify(aiDailyEn)), false);

  await assert.rejects(
    () => generateDailyFortuneWithAi(
      facts,
      {
        generate: async () => providerJson({
          ...enDailyDraft,
          overall: { ...enDailyDraft.overall, headline: 'English with 中文混杂' },
        }) as any,
      },
      'en',
    ),
    /CJK|Chinese|invalid_ai_output/i,
  );

  // 2. Medium Insights direct-EN AI
  const mediumSnapshot = {
    version: MEDIUM_INSIGHT_FACT_VERSION,
    effective_date: '2026-08-13',
    profile_id: PROFILE_ID,
    profile_updated_at: '2026-08-13T00:00:00.000Z',
    facts: [
      { ref: 'F1', source: 'month_command', canonical_source: 'month', canonical_text: '申月主气庚七杀', relation: null, participants: [], scope: 'natal', time_horizon: 'baseline', full_match: null, conditions: [] },
      { ref: 'F2', source: 'day_master_capacity', canonical_source: 'day', canonical_text: '甲木见亥水偏印', relation: null, participants: [], scope: 'natal', time_horizon: 'baseline', full_match: null, conditions: [] },
    ],
  } as any;
  const enMediumPayload = {
    domains: MEDIUM_INSIGHT_DOMAINS.map((domain) => ({
      domain,
      cards: Array.from({ length: 8 }, (_, idx) => ({
        title: `Steady Standards Under Pressure ${idx + 1}`,
        preview: `When expectations tighten in ${domain}, your Month Branch Seven Killings paired with Resource support helps you organize complexity cleanly, though carrying unspoken standards alone can quietly drain your bandwidth.`,
        content_type: ['pattern', 'self_explanation', 'strength', 'tension', 'fit'][idx % 5],
        fact_refs: [idx % 2 === 0 ? 'F1' : 'F2'],
      })),
    })),
  };
  const mediumEnGenerated = await generateMediumInsightsWithAi(
    {
      snapshot: mediumSnapshot,
      groundingContext: { version: MEDIUM_INSIGHT_CONTEXT_VERSION, user_context: {} as any },
      recentCards: [],
      locale: 'en',
    },
    { generate: async () => providerJson(enMediumPayload) as any },
  );
  assert.equal(mediumEnGenerated.promptVersion, MEDIUM_INSIGHT_PROMPT_EN_VERSION);
  assert.equal(mediumEnGenerated.output.domains.length, 5);
  assert.equal(hasCjkCharacters(JSON.stringify(mediumEnGenerated.output)), false);

  // 3. Large Recommendations direct-EN AI
  const recInput = {
    contract_version: RECOMMENDATION_CONTRACT_VERSION,
    taxonomy_version: RECOMMENDATION_TAXONOMY_VERSION,
    effective_date: '2026-08-13',
    timezone: 'Asia/Hong_Kong',
    fortune_facts: {
      contract_version: 'daily_fortune_ai_first_v4',
      natal: { pillars: [{ position: 'day', gan_zhi: '甲戌' }] },
      mingli_interactions: { natal: [] },
    },
    structure_facts: [
      { ref: 'S1', source: 'month_command', fact_payload: { value: { month_branch: '申' } } },
      { ref: 'S2', source: 'day_master_capacity', fact_payload: { value: { day_master: '甲' } } },
      { ref: 'S3', source: 'pattern_candidates', fact_payload: { value: { regular: [] } } },
      { ref: 'S4', source: 'yongshen_basis', fact_payload: { value: { notes: ['杀印相生'] } } },
    ],
    time_windows: [{
      window_key: 'liuyue:2026-08-07:丙申',
      kind: 'liuyue',
      bucket: 'recent_12_liuyue',
      detail_level: 'evidence',
      parent_window_keys: ['dayun:2022:丁亥', 'liunian:2026:丙午'],
      is_current: true,
      target_window: { valid_from: '2026-08-07', valid_until: '2026-09-06' },
      timing: { gan_zhi: '丙申', stem: '丙', branch: '申', hidden_stems: [] },
      interaction_rule_version: 'mingli_interactions_v1',
      interactions: [],
    }],
    available_fact_refs: [
      { ref: 'natal:pillar:day', valid_from: '1995-08-12', valid_until: null },
      { ref: 'time:liuyue:2026-08-07:丙申:timing', valid_from: '2026-08-07', valid_until: '2026-09-06' },
    ],
    reality_context: {
      personality: { mbti: 'INTJ', jungian_function_order: ['Ni', 'Te', 'Fi', 'Se', 'Ne', 'Ti', 'Fe', 'Si'] },
      life_stage: { primary: '职业转换期', tags: [] },
      work_study: { mode: 'career', career_status: null, occupation: '产品经理', industry: null, study_status: null, school: null, current_goal: '新岗位交接' },
      relationship: { status: 'single', declared_status: '单身', current_focus: null },
      saved_understanding: { snapshot_version: null, current_focus: [], expression_preferences: [], behavior_signals: [], updated_at: null },
    },
    preference_context: { recent_14d: [], long_term_90d: [], current_session_opens: [] },
    content_history: [],
    time_window_history: [],
  } as any;
  const enRecCards = {
    candidates: Array.from({ length: 20 }, (_, idx) => ({
      primary_time_window_key: 'liuyue:2026-08-07:丙申',
      content_profile: {
        domain: idx % 2 === 0 ? 'career' : 'overall',
        topic_key: idx % 2 === 0 ? 'career_direction' : 'phase_transition',
        question_job: 'forecast',
        content_horizon: 'month',
      },
      selection_role: idx === 0 ? 'p1_mingli_change' : 'p3_diversity',
      event_hypothesis: {
        event_family: 'adjustment',
        claim_mode: 'conditional',
        summary: `Active monthly Seven Killings pressure highlights scope alignment around priority ${idx + 1}.`,
        fact_refs: ['F1', 'F2'],
      },
      question: `How should you pace scope changes on priority ${idx + 1} this month?`,
      preview: `Clear written milestones turn this month's heightened accountability into steady progress on priority ${idx + 1}.`,
      body: `As this monthly window activates Seven Killings pressure alongside your natal Day Pillar, expectations around priority ${idx + 1} can tighten noticeably. Rather than absorbing open-ended requests at once, confirm concrete deliverables first and watch whether counterparts match your clarity before expanding your commitment.`,
    })),
  };
  const recEnGenerated = await generateRecommendationCandidatesWithAi(
    recInput,
    { generate: async () => providerJson(enRecCards) as any },
    (() => {
      let n = 0;
      return () => `cand-en-${++n}`;
    })(),
    'en',
  );
  assert.equal(recEnGenerated.candidates.length, 20);
  assert.equal(hasCjkCharacters(recEnGenerated.candidates[0].question), false);
  assert.equal(hasCjkCharacters(recEnGenerated.candidates[0].preview), false);
  assert.equal(hasCjkCharacters(recEnGenerated.candidates[0].body), false);

  // 4. Insight Detail & Follow-up direct-EN AI (including localized header when unlocking a Chinese source card in English)
  const enDetailGenerated = await generateInsightDetailWithAi(
    {
      sourceType: 'large',
      sourceItem: {
        question: '这个月推进新项目时该怎么稳住边界？',
        preview: '流月七杀引动下先核对权责边界比盲目提速更稳。',
        event_hypothesis: { fact_refs: ['natal:pillar:day', 'time:liuyue:2026-08-07:丙申:timing'] },
      },
      selectedFactSnapshot: { facts: [{ source: 'month_command', text: '申月主气庚七杀' }] },
      groundingContextSnapshot: { occupation: '产品经理' },
      allowedFactRefs: ['natal:pillar:day', 'time:liuyue:2026-08-07:丙申:timing'],
      locale: 'en',
      includeLocalizedHeader: true,
    },
    {
      generate: async () => providerJson({
        title: 'How Should You Hold Clear Scope Boundaries on New Projects This Month?',
        preview: 'Aligning ownership milestones upfront steadies execution while monthly Seven Killings pressure is active.',
        paragraphs: [
          {
            text: 'If you are weighing how much responsibility to take on during a project handoff right now, tightening scope definitions before accelerating will serve you far better than saying yes to every request.',
            fact_refs: ['natal:pillar:day'],
          },
          {
            text: 'This month brings active Seven Killings counterforce into contact with your natal chart, raising accountability standards while asking your Resource pathway to keep priorities ordered.',
            fact_refs: ['time:liuyue:2026-08-07:丙申:timing'],
          },
          {
            text: 'Watch for recurring moments where teammates assume unspoken ownership or compress review timelines; confirm one shared checklist first and treat clean feedback loops as your green light.',
            fact_refs: ['natal:pillar:day', 'time:liuyue:2026-08-07:丙申:timing'],
          },
        ],
        suggested_follow_ups: [
          'Which concrete signal shows my project boundary is holding steady this month?',
          'How can I push back on last-minute scope creep without stalling momentum?',
        ],
      }) as any,
    },
  );
  assert.equal(enDetailGenerated.promptVersion, INSIGHT_CARD_LARGE_DETAIL_PROMPT_EN_VERSION);
  assert.ok(enDetailGenerated.localizedHeader);
  assert.equal(hasCjkCharacters(enDetailGenerated.localizedHeader!.title), false);
  assert.equal(hasCjkCharacters(enDetailGenerated.content.body), false);

  const enFollowUpGenerated = await generateInsightFollowUpWithAi(
    {
      sourceItem: { question: 'Scope check' },
      selectedFactSnapshot: { facts: [] },
      groundingContextSnapshot: {},
      detailContent: enDetailGenerated.content,
      conversationHistory: [],
      question: '如果对方临时加需求，我第一步该确认什么？',
      allowedFactRefs: ['natal:pillar:day', 'time:liuyue:2026-08-07:丙申:timing'],
      locale: 'en',
    },
    {
      generate: async () => providerJson({
        answer: 'Ask which existing deliverable should move back before accepting the new request, because your chart handles active Seven Killings pressure best when trade-offs are explicit rather than silently absorbed.',
        fact_refs: ['time:liuyue:2026-08-07:丙申:timing'],
      }) as any,
    },
  );
  assert.equal(enFollowUpGenerated.promptVersion, INSIGHT_CARD_FOLLOW_UP_PROMPT_EN_VERSION);
  assert.equal(hasCjkCharacters(enFollowUpGenerated.content.answer), false);
}

async function testChineseFirstToEnglishFaithfulRenditionsAndZeroDoubleCharge() {
  const bundle = makeEngineBundle();
  const zhDaily = makeDailyContentZh();
  const enDaily = makeDailyContentEn();

  // --- A. Daily Fortune: zh-Hans first -> switch to en (preserving scenes, free projection, single history row) ---
  const dailyRenditions = makeInMemoryRenditionRepo();
  let storedArtifact: any = null;
  const dailyHistoryRows: any[] = [];
  let parentAiCalls = 0;
  let renditionAiCalls = 0;

  const dailyService = createDailyFortuneService({
    now: () => NOW,
    generationEnabled: () => true,
    getEngineBundle: async () => bundle,
    getUser: async () => ({ id: USER_ID, mbti: 'INTJ' } as any),
    getAccess: async () => makeAccess('free', 0),
    persistHistory: async (row) => {
      if (!dailyHistoryRows.some((r) => r.id === row.id)) {
        dailyHistoryRows.push({ id: row.id, source_locale: row.source_locale ?? 'zh-Hans' });
      }
    },
    artifacts: {
      claim: async (input) => {
        if (storedArtifact?.status === 'ready') {
          return { outcome: 'ready', artifactId: storedArtifact.id, status: 'ready', leaseToken: null, leaseEpoch: 1, leaseExpiresAt: null, nextAttemptAt: null };
        }
        storedArtifact = {
          id: ARTIFACT_ID,
          user_id: USER_ID,
          profile_id: PROFILE_ID,
          effective_date: input.effectiveDate,
          generation_timezone: input.generationTimezone,
          profile_updated_at: input.profileUpdatedAt,
          source_locale: input.sourceLocale ?? 'zh-Hans',
          status: 'generating',
        };
        return { outcome: 'owner', artifactId: ARTIFACT_ID, status: 'generating', leaseToken: 'lease-1', leaseEpoch: 1, leaseExpiresAt: '2026-08-13T12:03:00.000Z', nextAttemptAt: null };
      },
      finalize: async (input) => {
        storedArtifact = {
          ...storedArtifact,
          status: 'ready',
          fact_contract_version: input.factContractVersion,
          fact_snapshot_json: input.factSnapshot,
          day_context_json: input.dayContext,
          content_json: input.content,
          prompt_version: input.promptVersion,
          output_schema_version: input.outputSchemaVersion,
          ready_at: NOW.toISOString(),
          created_at: NOW.toISOString(),
        };
        return true;
      },
      findById: async () => storedArtifact,
      findReadyByIdentity: async () => storedArtifact,
      markRetryWait: async () => true,
    },
    renditions: dailyRenditions.repo,
    generateContent: async () => {
      parentAiCalls += 1;
      return zhDaily;
    },
    renderContent: async (input) => {
      renditionAiCalls += 1;
      return renderDailyFortuneWithAi(input, {
        generate: async () => providerJson(toDailyRenditionPayload(enDaily)) as any,
      });
    },
  });

  const zhDailyRes = await dailyService.resolveDailyFortune(USER_ID, {
    bazi_profile_id: PROFILE_ID,
    timezone: 'Asia/Shanghai',
    request_id: 'req-zh-1',
  });
  assert.equal(zhDailyRes.status, 'ready');
  if (zhDailyRes.status === 'ready') {
    assert.equal(zhDailyRes.content_locale, 'zh-Hans');
    assert.equal(zhDailyRes.source_locale, 'zh-Hans');
    assert.deepEqual(zhDailyRes.content.selected_scenes.map((s) => s.scene), ['career', 'health']);
    assert.equal(zhDailyRes.content.overall.follow_up_questions.length, 0, 'Free tier locks follow-up answers');
    assert.equal(zhDailyRes.content.overall.locked_follow_up_questions.length, 2);
  }

  const enDailyRes = await dailyService.resolveDailyFortune(USER_ID, {
    bazi_profile_id: PROFILE_ID,
    timezone: 'Asia/Shanghai',
    request_id: 'req-en-1',
    locale: 'en',
  });
  assert.equal(enDailyRes.status, 'ready');
  if (enDailyRes.status === 'ready' && zhDailyRes.status === 'ready') {
    assert.equal(enDailyRes.artifact_id, zhDailyRes.artifact_id);
    assert.equal(enDailyRes.content_locale, 'en');
    assert.equal(enDailyRes.source_locale, 'zh-Hans');
    assert.deepEqual(
      enDailyRes.content.selected_scenes.map((s) => s.scene),
      zhDailyRes.content.selected_scenes.map((s) => s.scene),
    );
    assert.equal(
      enDailyRes.content.selected_scenes[0].items[0].kind,
      zhDailyRes.content.selected_scenes[0].items[0].kind,
    );
    assert.equal(
      enDailyRes.content.selected_scenes[0].items[1].kind,
      zhDailyRes.content.selected_scenes[0].items[1].kind,
    );
    assert.equal(enDailyRes.content.overall.follow_up_questions.length, 0, 'Free tier still locks follow-up answers on English rendition');
    assert.equal(enDailyRes.content.overall.locked_follow_up_questions.length, 2);
    assert.equal(hasCjkCharacters(enDailyRes.content.overall.headline), false);
    assert.equal(hasCjkCharacters(enDailyRes.content.overall.body), false);
  }
  assert.equal(parentAiCalls, 1, 'Parent generated only once');
  assert.equal(renditionAiCalls, 1, 'Rendition generated once');
  assert.equal(dailyHistoryRows.length, 1, 'Zero duplicate history rows when switching locale');
  assert.equal(dailyHistoryRows[0].source_locale, 'zh-Hans');

  // Repeat read in English hits cached rendition with zero extra AI calls
  const enDailyCached = await dailyService.resolveDailyFortune(USER_ID, {
    bazi_profile_id: PROFILE_ID,
    timezone: 'Asia/Shanghai',
    request_id: 'req-en-2',
    locale: 'en',
  });
  assert.equal(enDailyCached.status, 'ready');
  assert.equal(renditionAiCalls, 1);

  // --- B. Medium Insights: zh-Hans first -> switch to en (preserving 40 content_ids, order, fact_refs) ---
  const sharedRenditions = makeInMemoryRenditionRepo();
  let storedMediumRow: any = null;
  const mediumService = createMediumInsightService({
    now: () => NOW,
    mode: () => 'on',
    getEngineBundle: async () => bundle,
    getUser: async () => ({ id: USER_ID, mbti: 'INTJ' } as any),
    batches: {
      claim: async (input) => {
        if (storedMediumRow?.status === 'ready') {
          return {
            outcome: 'ready',
            batchId: storedMediumRow.id,
            status: 'ready',
            effectiveDate: '2026-08-13',
            timezoneChangePending: false,
            leaseToken: null,
            leaseEpoch: 1,
            leaseExpiresAt: null,
            nextAttemptAt: null,
          };
        }
        storedMediumRow = {
          id: MEDIUM_BATCH_ID,
          generation_key: 'm-key',
          user_id: USER_ID,
          profile_id: PROFILE_ID,
          effective_date: '2026-08-13',
          batch_revision: 0,
          supersedes_batch_id: null,
          generation_timezone: input.timezone,
          source_boundary_at: input.sourceBoundaryAt,
          profile_updated_at: input.profileUpdatedAt,
          fact_hash: input.factHash,
          fact_snapshot_json: input.snapshot,
          soft_context_snapshot_json: input.groundingContext,
          source_locale: input.sourceLocale ?? 'zh-Hans',
          status: 'generating',
          lease_token: 'm-lease',
          lease_epoch: 1,
          lease_expires_at: '2026-08-13T12:03:00.000Z',
          attempt_count: 1,
          next_attempt_at: null,
          cards_json: null,
          contract_version: MEDIUM_INSIGHT_CONTRACT_VERSION,
          fact_projection_version: MEDIUM_INSIGHT_FACT_VERSION,
          context_projection_version: MEDIUM_INSIGHT_CONTEXT_VERSION,
          generator_version: 'medium_generator_v6',
          prompt_version: null,
          output_schema_version: null,
          model_id: null,
          generation_metrics_json: null,
          last_error_code: null,
          last_error_stage: null,
          ready_at: null,
          created_at: NOW.toISOString(),
          updated_at: NOW.toISOString(),
        };
        return {
          outcome: 'owner',
          batchId: MEDIUM_BATCH_ID,
          status: 'generating',
          effectiveDate: '2026-08-13',
          timezoneChangePending: false,
          leaseToken: 'm-lease',
          leaseEpoch: 1,
          leaseExpiresAt: '2026-08-13T12:03:00.000Z',
          nextAttemptAt: null,
        };
      },
      finalize: async (input) => {
        storedMediumRow = {
          ...storedMediumRow,
          status: 'ready',
          cards_json: { domains: input.domains },
          prompt_version: input.promptVersion,
          output_schema_version: input.outputSchemaVersion,
          model_id: input.modelId,
          ready_at: NOW.toISOString(),
        };
        return true;
      },
      findById: async () => storedMediumRow,
      findHead: async () => storedMediumRow,
      findRecentReady: async () => [],
      markRetryWait: async () => true,
      markFailed: async () => true,
      recordEvent: async () => 'recorded',
    },
    renditions: sharedRenditions.repo,
    generate: async ({ snapshot }) => ({
      output: {
        domains: MEDIUM_INSIGHT_DOMAINS.map((domain) => ({
          domain,
          cards: Array.from({ length: 8 }, (_, idx) => ({
            title: `中文模式标题${idx + 1}`,
            preview: `结合月令与日主结构来看，你在${domain}场景下既能保持清晰标准，也容易因独自承担过多细节而消耗精力。`,
            content_type: (['pattern', 'self_explanation', 'strength', 'tension', 'fit'] as const)[idx % 5],
            fact_refs: [snapshot.facts[0].ref],
          })),
        })),
      },
      promptVersion: MEDIUM_INSIGHT_PROMPT_VERSION,
      outputSchemaVersion: MEDIUM_INSIGHT_OUTPUT_SCHEMA_VERSION,
      modelId: 'gemini-test',
      metrics: { provider_calls: 1, input_bytes: 1000, duration_ms: 50, prompt_tokens: 100, output_tokens: 200, total_tokens: 300, provider_response_bytes: 500, repaired_cards: 0 },
    }),
    render: async (input) => renderMediumInsightsWithAi(input, {
      generate: async () => providerJson({
        domains: input.sourceDomains.map((d) => ({
          cards: d.cards.map((_, idx) => ({
            title: `Clear Standards Under Load ${idx + 1}`,
            preview: `In ${d.domain}, your Month Branch Seven Killings paired with Resource support brings reliable structure, though holding unspoken standards alone can tax your recovery.`,
          })),
        })),
      }) as any,
    }),
  });

  const mediumZh = await mediumService.resolveDaily(USER_ID, { bazi_profile_id: PROFILE_ID, timezone: 'Asia/Shanghai' });
  const mediumEn = await mediumService.resolveDaily(USER_ID, { bazi_profile_id: PROFILE_ID, timezone: 'Asia/Shanghai', locale: 'en' });
  assert.equal(mediumZh.status, 'ready');
  assert.equal(mediumEn.status, 'ready');
  if (mediumZh.status === 'ready' && mediumEn.status === 'ready') {
    assert.equal(mediumEn.batch.batch_id, mediumZh.batch.batch_id);
    assert.equal(mediumEn.batch.content_locale, 'en');
    assert.equal(mediumEn.batch.source_locale, 'zh-Hans');
    assert.deepEqual(
      mediumEn.batch.domains.flatMap((d) => d.cards.map((c) => c.content_id)),
      mediumZh.batch.domains.flatMap((d) => d.cards.map((c) => c.content_id)),
      'All 40 medium card IDs and positions preserved 1-for-1',
    );
    assert.deepEqual(
      mediumEn.batch.domains.flatMap((d) => d.cards.map((c) => c.fact_refs)),
      mediumZh.batch.domains.flatMap((d) => d.cards.map((c) => c.fact_refs)),
      'All 40 medium card fact_refs preserved verbatim',
    );
  }

  // --- C. Large Recommendations: zh-Hans first -> switch to en (preserving 30 candidate_ids, order, fact_refs) ---
  let storedRecRow: any = null;
  const recService = createRecommendationService({
    now: () => NOW,
    generationEnabled: () => true,
    getEngineBundle: async () => bundle,
    getUser: async () => ({ id: USER_ID, mbti: 'INTJ' } as any),
    batches: {
      getPreferenceSnapshot: async () => ({ recent_14d: [], long_term_90d: [], current_session_opens: [], content_history: [], time_window_history: [] }),
      claim: async (input) => {
        if (storedRecRow?.status === 'ready') {
          return { outcome: 'ready', batchId: storedRecRow.id, status: 'ready', leaseToken: null, leaseEpoch: 1, leaseExpiresAt: null, nextAttemptAt: null };
        }
        storedRecRow = {
          id: LARGE_BATCH_ID,
          user_id: USER_ID,
          profile_id: PROFILE_ID,
          effective_date: input.effectiveDate,
          generation_timezone: input.generationTimezone,
          source_locale: input.sourceLocale ?? 'zh-Hans',
          status: 'generating',
          created_at: NOW.toISOString(),
        };
        return { outcome: 'owner', batchId: LARGE_BATCH_ID, status: 'generating', leaseToken: 'r-lease', leaseEpoch: 1, leaseExpiresAt: '2026-08-13T12:03:00.000Z', nextAttemptAt: null };
      },
      finalize: async (input) => {
        storedRecRow = {
          ...storedRecRow,
          status: 'ready',
          input_snapshot_json: input.inputSnapshot,
          cards_json: input.cards,
          candidate_pool_json: input.candidatePool,
          prompt_version: input.promptVersion,
          output_schema_version: input.outputSchemaVersion,
          taxonomy_version: input.taxonomyVersion,
          model_id: input.modelId,
        };
        return true;
      },
      findById: async () => storedRecRow,
      markRetryWait: async () => true,
      release: async () => true,
      recordEvent: async () => 'recorded',
    },
    renditions: sharedRenditions.repo,
    generateCandidates: async (aiInput) => ({
      candidates: Array.from({ length: 20 }, (_, idx) => ({
        candidate_id: `large-card-${idx + 1}`,
        pool_position: idx,
        semantic_key: `career:career_direction:forecast:month:adjustment:${idx}`,
        primary_time_window_key: aiInput.time_windows[0].window_key,
        referenced_window_keys: [aiInput.time_windows[0].window_key],
        content_profile: { domain: 'career', topic_key: 'career_direction', question_job: 'forecast', content_horizon: 'month' },
        selection_role: idx === 0 ? 'p1_mingli_change' : 'p3_diversity',
        event_hypothesis: {
          event_family: 'adjustment',
          claim_mode: 'conditional',
          summary: `流月七杀引动带来边界核对窗口 ${idx + 1}`,
          fact_refs: [aiInput.available_fact_refs[0].ref, aiInput.available_fact_refs.find((r: any) => r.ref.startsWith('time:'))!.ref],
        },
        validity: { valid_from: '2026-08-07', valid_until: '2026-09-06' },
        question: `这个月推进事项${idx + 1}时如何稳住权责边界？`,
        preview: `流月压力抬头时先把事项${idx + 1}的交付标准对齐会更稳妥。`,
        body: `当前流月与原局互动使事项${idx + 1}的标准与时限更受关注，先用书面清单对齐边界再推进，可避免返工。`,
      })),
      generation_metrics: { model_id: 'gemini-test', outcome: 'success', input_json_bytes: 1000, request_bytes: 1200, provider_response_bytes: 2000, output_text_bytes: 1800, prompt_token_count: 200, cached_content_token_count: 0, candidates_token_count: 500, thoughts_token_count: 50, total_token_count: 750, latency_ms: 80, finish_reason: 'stop' },
    }),
    renderBatch: async (input) => renderRecommendationBatchWithAi(input, {
      generate: async () => providerJson({
        cards: input.sourceCards.map((_, idx) => ({
          question: `How can you hold clear ownership boundaries on priority ${idx + 1} this month?`,
          preview: `Written milestone alignment keeps priority ${idx + 1} steady as monthly expectations tighten.`,
          body: `With active monthly Seven Killings counterforce engaging your natal chart, standards around priority ${idx + 1} sharpen noticeably; confirm scope in writing before committing extra bandwidth.`,
          summary: `Monthly Seven Killings window highlights explicit scope alignment on priority ${idx + 1}.`,
        })),
      }) as any,
    }),
  });

  const recZh = await recService.resolveRecommendations(USER_ID, {
    bazi_profile_id: PROFILE_ID,
    timezone: 'Asia/Shanghai',
    session_id: SESSION_ID,
    request_id: 'rec-zh',
  });
  const recEn = await recService.resolveRecommendations(USER_ID, {
    bazi_profile_id: PROFILE_ID,
    timezone: 'Asia/Shanghai',
    session_id: SESSION_ID,
    request_id: 'rec-en',
    locale: 'en',
  });
  assert.equal(recZh.status, 'ready');
  assert.equal(recEn.status, 'ready');
  assert.equal(recEn.batch?.batch_id, recZh.batch?.batch_id);
  assert.equal(recEn.batch?.content_locale, 'en');
  assert.equal(recEn.batch?.source_locale, 'zh-Hans');
  assert.deepEqual(
    recEn.batch?.deck_cards.map((c) => c.candidate_id),
    recZh.batch?.deck_cards.map((c) => c.candidate_id),
    'All 30 recommendation candidate_ids preserved in exact order',
  );
  assert.deepEqual(
    recEn.batch?.deck_cards.map((c) => c.event_hypothesis.fact_refs),
    recZh.batch?.deck_cards.map((c) => c.event_hypothesis.fact_refs),
    'All 30 recommendation fact_refs preserved verbatim',
  );

  // --- D. Insight Detail + Zero-Quota Reread + Suggested Follow-up Identity (suggested_index: 0) ---
  const firstZhCard = recZh.batch!.deck_cards[0];
  const firstEnCard = recEn.batch!.deck_cards[0];
  let quotaRemaining = 1;
  let quotaCharges = 0;
  let storedDetailRow: any = null;
  const followUpByHash = new Map<string, any>();
  const detailHistoryWrites: any[] = [];

  const contentService = createInsightCardContentService({
    now: () => NOW,
    generationEnabled: () => true,
    getAccess: async () => makeAccess('free', quotaRemaining),
    persistHistory: async (row) => {
      if (!detailHistoryWrites.some((w) => w.id === row.id)) {
        detailHistoryWrites.push({ id: row.id, source_locale: row.source_locale ?? 'zh-Hans' });
      }
    },
    repository: {
      claimDetail: async (input) => {
        if (storedDetailRow?.status === 'ready') {
          return { outcome: 'ready', generationId: storedDetailRow.id, status: 'ready', leaseToken: null, leaseEpoch: 1, leaseExpiresAt: null, nextAttemptAt: null };
        }
        quotaCharges += 1;
        quotaRemaining = Math.max(0, quotaRemaining - 1);
        storedDetailRow = {
          id: DETAIL_ID,
          generation_key: input.generationKey,
          user_id: USER_ID,
          profile_id: PROFILE_ID,
          source_type: 'large',
          source_batch_id: LARGE_BATCH_ID,
          source_item_id: firstZhCard.candidate_id,
          quota_day: '2026-08-13',
          source_item_snapshot_json: firstZhCard as unknown as Record<string, unknown>,
          selected_fact_snapshot_json: { effective_date: '2026-08-13', facts: [{ source: 'month_command' }] },
          grounding_context_snapshot_json: {},
          fact_refs_json: firstZhCard.event_hypothesis.fact_refs,
          source_locale: input.sourceLocale ?? 'zh-Hans',
          status: 'generating',
          lease_token: 'd-lease',
          lease_epoch: 1,
          lease_expires_at: '2026-08-13T12:03:00.000Z',
          attempt_count: 1,
          provider_attempt_count: 0,
          provider_input_bytes: 0,
          provider_prompt_tokens: 0,
          provider_billed_output_tokens: 0,
          next_attempt_at: null,
          detail_json: null,
          contract_version: INSIGHT_CARD_CONTENT_CONTRACT_VERSION,
          prompt_version: input.promptVersion,
          output_schema_version: INSIGHT_CARD_DETAIL_SCHEMA_VERSION,
          model_id: 'google/gemini-test',
          generation_metrics_json: null,
          last_error_code: null,
          last_error_stage: null,
          ready_at: null,
          created_at: NOW.toISOString(),
          updated_at: NOW.toISOString(),
        };
        return { outcome: 'owner', generationId: DETAIL_ID, status: 'generating', leaseToken: 'd-lease', leaseEpoch: 1, leaseExpiresAt: '2026-08-13T12:03:00.000Z', nextAttemptAt: null };
      },
      finalizeDetail: async (input) => {
        storedDetailRow = {
          ...storedDetailRow,
          status: 'ready',
          detail_json: input.detail,
          model_id: input.modelId,
          ready_at: NOW.toISOString(),
        };
        return true;
      },
      findDetail: async () => storedDetailRow,
      claimFollowUp: async (input) => {
        const existing = followUpByHash.get(input.normalizedQuestionHash);
        if (existing) {
          return { outcome: 'ready', generationId: existing.id, status: existing.status, leaseToken: null, leaseEpoch: 1, leaseExpiresAt: null, nextAttemptAt: null };
        }
        const row = {
          id: FOLLOW_UP_ID,
          generation_key: input.generationKey,
          user_id: USER_ID,
          detail_id: input.detailId,
          parent_follow_up_id: input.parentFollowUpId,
          client_request_id: input.clientRequestId,
          normalized_question_hash: input.normalizedQuestionHash,
          question: input.question,
          source_locale: input.sourceLocale ?? 'zh-Hans',
          status: 'generating',
          lease_token: 'f-lease',
          lease_epoch: 1,
          lease_expires_at: '2026-08-13T12:03:00.000Z',
          attempt_count: 1,
          provider_attempt_count: 0,
          provider_input_bytes: 0,
          provider_prompt_tokens: 0,
          provider_billed_output_tokens: 0,
          next_attempt_at: null,
          input_snapshot_json: null,
          answer_json: null,
          contract_version: INSIGHT_CARD_CONTENT_CONTRACT_VERSION,
          prompt_version: input.promptVersion,
          output_schema_version: INSIGHT_CARD_FOLLOW_UP_SCHEMA_VERSION,
          model_id: 'google/gemini-test',
          generation_metrics_json: null,
          last_error_code: null,
          last_error_stage: null,
          ready_at: null,
          created_at: NOW.toISOString(),
          updated_at: NOW.toISOString(),
        };
        followUpByHash.set(input.normalizedQuestionHash, row);
        return { outcome: 'owner', generationId: FOLLOW_UP_ID, status: 'generating', leaseToken: 'f-lease', leaseEpoch: 1, leaseExpiresAt: '2026-08-13T12:03:00.000Z', nextAttemptAt: null };
      },
      finalizeFollowUp: async (input) => {
        for (const [hash, row] of followUpByHash.entries()) {
          if (row.id === input.followUpId) {
            followUpByHash.set(hash, {
              ...row,
              status: 'ready',
              input_snapshot_json: input.inputSnapshot,
              answer_json: input.answer,
              model_id: input.modelId,
              ready_at: NOW.toISOString(),
            });
            return true;
          }
        }
        return false;
      },
      findFollowUp: async (_u, id) => {
        for (const row of followUpByHash.values()) {
          if (row.id === id) return row;
        }
        return null;
      },
      findReadyConversation: async () => [...followUpByHash.values()]
        .filter((r) => r.status === 'ready')
        .map((r) => ({
          follow_up_id: r.id,
          parent_follow_up_id: r.parent_follow_up_id,
          source_locale: r.source_locale,
          question: r.question,
          answer: r.answer_json.answer,
          fact_refs: r.answer_json.fact_refs,
          created_at: r.created_at,
        })),
      findReadyAncestry: async () => [],
      markRetryWait: async () => true,
      markFailed: async () => true,
    },
    renditions: sharedRenditions.repo,
    generateDetail: async () => ({
      content: {
        body: '第一段说明流月七杀压力下最值得先对齐权责。\n\n第二段结合申月主气与日支解释原因。\n\n第三段给出可观察信号与下一步小动作。',
        fact_refs: [...firstZhCard.event_hypothesis.fact_refs],
        suggested_follow_ups: [
          '我接下来三天先观察哪个具体信号验证边界有效？',
          '如果协作方临时加急，我怎样回应更稳妥？',
        ],
      },
      metrics: { provider_calls: 1, input_bytes: 900, duration_ms: 40, prompt_tokens: 100, output_tokens: 200, thinking_tokens: 0, billed_output_tokens: 200, total_tokens: 300, provider_response_bytes: 600 },
      modelId: 'google/gemini-test',
      promptVersion: INSIGHT_CARD_LARGE_DETAIL_PROMPT_VERSION,
      schemaVersion: INSIGHT_CARD_DETAIL_SCHEMA_VERSION,
    }),
    renderDetail: async (input) => renderInsightDetailWithAi(input, {
      generate: async () => providerJson({
        title: 'Fallback English Title',
        preview: 'Fallback English Preview',
        paragraphs: [
          'Paragraph one explains why clarifying ownership upfront eases pressure during this monthly shift.',
          'Paragraph two connects Month Branch Seven Killings counterforce with your natal Day Pillar.',
          'Paragraph three names concrete signals to watch and one small alignment step to try first.',
        ],
        suggested_follow_ups: [
          'Which concrete signal over the next three days confirms my scope boundary is holding?',
          'How can I respond steadily if a collaborator adds urgent last-minute requests?',
        ],
      }) as any,
    }),
    generateFollowUp: async (input) => ({
      content: {
        answer: '接下来三天先看对方是否在书面清单内确认优先级；若不再口头追加范围，说明边界已经生效。',
        fact_refs: [input.allowedFactRefs[0]],
      },
      inputSnapshot: { question: input.question },
      metrics: { provider_calls: 1, input_bytes: 700, duration_ms: 30, prompt_tokens: 80, output_tokens: 120, thinking_tokens: 0, billed_output_tokens: 120, total_tokens: 200, provider_response_bytes: 400 },
      modelId: 'google/gemini-test',
      promptVersion: INSIGHT_CARD_FOLLOW_UP_PROMPT_VERSION,
      schemaVersion: INSIGHT_CARD_FOLLOW_UP_SCHEMA_VERSION,
    }),
    renderFollowUp: async (input) => renderInsightFollowUpWithAi(input, {
      generate: async () => providerJson({
        question: 'Which concrete signal over the next three days confirms my scope boundary is holding?',
        answer: 'Over the next three days, check whether collaborators confirm priorities inside your written checklist instead of adding verbal side requests; that steady rhythm shows your boundary is holding.',
      }) as any,
    }),
  });

  // Unlock in Chinese -> consumes the 1 free large quota (quotaRemaining becomes 0)
  const detailZh = await contentService.resolveDetail(USER_ID, {
    source_type: 'large',
    source_batch_id: LARGE_BATCH_ID,
    source_item_id: firstZhCard.candidate_id,
  });
  assert.equal(detailZh.status, 'ready');
  assert.equal(detailZh.access_state, 'newly_unlocked');
  assert.equal(quotaCharges, 1);
  assert.equal(quotaRemaining, 0);

  // Switch to English while remaining quota === 0 -> MUST succeed with already_unlocked and ZERO extra quota charge!
  const detailEn = await contentService.resolveDetail(USER_ID, {
    source_type: 'large',
    source_batch_id: LARGE_BATCH_ID,
    source_item_id: firstZhCard.candidate_id,
    locale: 'en',
  });
  assert.equal(detailEn.status, 'ready');
  assert.equal(detailEn.access_state, 'already_unlocked');
  assert.equal(detailEn.access?.large.remaining, 0);
  assert.equal(quotaCharges, 1, 'Zero double-charging when switching an unlocked card to English at 0 remaining quota');
  assert.equal(detailHistoryWrites.length, 1, 'Zero duplicate history rows for detail rendition');
  if (detailEn.status === 'ready' && detailZh.status === 'ready') {
    assert.equal(detailEn.detail.detail_id, detailZh.detail.detail_id);
    assert.equal(detailEn.detail.content_locale, 'en');
    assert.equal(detailEn.detail.source_locale, 'zh-Hans');
    assert.equal(detailEn.detail.title, firstEnCard.question, 'Detail title matches localized English batch card');
    assert.equal(detailEn.detail.preview, firstEnCard.preview, 'Detail preview matches localized English batch card');
    assert.deepEqual(detailEn.detail.fact_refs, detailZh.detail.fact_refs);
    assert.equal(hasCjkCharacters(detailEn.detail.body), false);
  }

  // Click suggested question #0 in Chinese, then click suggested question #0 in English -> same logical follow_up_id!
  const followZh = await contentService.resolveFollowUp(USER_ID, {
    detail_id: DETAIL_ID,
    client_request_id: '00000000-0000-4000-8000-000000000201',
    question: '我接下来三天先观察哪个具体信号验证边界有效？',
    suggested_index: 0,
  });
  assert.equal(followZh.status, 'ready');

  const englishChipText = detailEn.status === 'ready' ? detailEn.detail.suggested_follow_ups[0] : 'Which concrete signal?';
  const followEn = await contentService.resolveFollowUp(USER_ID, {
    detail_id: DETAIL_ID,
    client_request_id: '00000000-0000-4000-8000-000000000202',
    question: englishChipText,
    locale: 'en',
    suggested_index: 0,
  });
  assert.equal(followEn.status, 'ready');
  if (followZh.status === 'ready' && followEn.status === 'ready') {
    assert.equal(followEn.follow_up.follow_up_id, followZh.follow_up.follow_up_id, 'suggested_index=0 shares exact same logical follow_up_id across locales');
    assert.equal(followEn.follow_up.content_locale, 'en');
    assert.equal(followEn.follow_up.source_locale, 'zh-Hans');
    assert.equal(followEn.follow_up.question, englishChipText);
    assert.equal(hasCjkCharacters(followEn.follow_up.answer), false);
    assert.deepEqual(followEn.follow_up.fact_refs, followZh.follow_up.fact_refs);
  }

  // Re-polling detail in English returns localized follow_ups turn!
  const detailEnWithTurn = await contentService.pollDetail(USER_ID, DETAIL_ID, 'en');
  assert.equal(detailEnWithTurn.status, 'ready');
  if (detailEnWithTurn.status === 'ready') {
    assert.equal(detailEnWithTurn.detail.follow_ups.length, 1);
    assert.equal(hasCjkCharacters(detailEnWithTurn.detail.follow_ups[0].question), false);
    assert.equal(hasCjkCharacters(detailEnWithTurn.detail.follow_ups[0].answer), false);
  }
}

async function testEnglishFirstToChineseFaithfulRenditionAndHistoryLocale() {
  const bundle = makeEngineBundle();
  const enDaily = makeDailyContentEn();
  const zhDaily = makeDailyContentZh();
  const renditions = makeInMemoryRenditionRepo();
  let storedArtifact: any = null;

  const dailyService = createDailyFortuneService({
    now: () => NOW,
    generationEnabled: () => true,
    getEngineBundle: async () => bundle,
    getUser: async () => ({ id: USER_ID, mbti: 'INTJ' } as any),
    getAccess: async () => makeAccess('member', 5),
    artifacts: {
      claim: async (input) => {
        if (storedArtifact?.status === 'ready') {
          return { outcome: 'ready', artifactId: storedArtifact.id, status: 'ready', leaseToken: null, leaseEpoch: 1, leaseExpiresAt: null, nextAttemptAt: null };
        }
        storedArtifact = {
          id: ARTIFACT_ID,
          user_id: USER_ID,
          profile_id: PROFILE_ID,
          effective_date: input.effectiveDate,
          generation_timezone: input.generationTimezone,
          profile_updated_at: input.profileUpdatedAt,
          source_locale: input.sourceLocale ?? 'zh-Hans',
          status: 'generating',
        };
        return { outcome: 'owner', artifactId: ARTIFACT_ID, status: 'generating', leaseToken: 'en-lease', leaseEpoch: 1, leaseExpiresAt: '2026-08-13T12:03:00.000Z', nextAttemptAt: null };
      },
      finalize: async (input) => {
        storedArtifact = {
          ...storedArtifact,
          status: 'ready',
          fact_contract_version: input.factContractVersion,
          fact_snapshot_json: input.factSnapshot,
          day_context_json: input.dayContext,
          content_json: input.content,
          prompt_version: input.promptVersion,
          output_schema_version: input.outputSchemaVersion,
          ready_at: NOW.toISOString(),
          created_at: NOW.toISOString(),
        };
        return true;
      },
      findById: async () => storedArtifact,
      findReadyByIdentity: async () => storedArtifact,
      markRetryWait: async () => true,
    },
    renditions: renditions.repo,
    generateContent: async (_facts, _transport, locale) => {
      assert.equal(locale, 'en');
      return enDaily;
    },
    renderContent: async (input) => {
      assert.equal(input.sourceLocale, 'en');
      assert.equal(input.targetLocale, 'zh-Hans');
      return renderDailyFortuneWithAi(input, {
        generate: async () => providerJson(toDailyRenditionPayload(zhDaily)) as any,
      });
    },
  });

  const firstEn = await dailyService.resolveDailyFortune(USER_ID, {
    bazi_profile_id: PROFILE_ID,
    timezone: 'Asia/Shanghai',
    request_id: 'en-first-1',
    locale: 'en',
  });
  assert.equal(firstEn.status, 'ready');
  assert.equal(storedArtifact.prompt_version, DAILY_FORTUNE_PROMPT_EN_VERSION);
  if (firstEn.status === 'ready') {
    assert.equal(firstEn.content_locale, 'en');
    assert.equal(firstEn.source_locale, 'en');
  }

  const switchedZh = await dailyService.resolveDailyFortune(USER_ID, {
    bazi_profile_id: PROFILE_ID,
    timezone: 'Asia/Shanghai',
    request_id: 'en-to-zh-1',
    locale: 'zh-Hans',
  });
  assert.equal(switchedZh.status, 'ready');
  if (switchedZh.status === 'ready' && firstEn.status === 'ready') {
    assert.equal(switchedZh.artifact_id, firstEn.artifact_id);
    assert.equal(switchedZh.content_locale, 'zh-Hans');
    assert.equal(switchedZh.source_locale, 'en');
    assert.deepEqual(
      switchedZh.content.selected_scenes.map((s) => s.scene),
      firstEn.content.selected_scenes.map((s) => s.scene),
    );
    assert.equal(switchedZh.content.overall.headline, zhDaily.overall.headline);
  }

  // Verify historyService persists and returns source_locale='en' for English-origin artifacts & details
  const origFindAnyByDedupe = historyRepository.findAnyByDedupeKey;
  const origCreate = historyRepository.create;
  const origListByUser = historyRepository.listByUser;
  const origFindById = historyRepository.findById;
  const savedHistory: any[] = [];
  try {
    historyRepository.findAnyByDedupeKey = async (_uId: string, dedupeKey: string) =>
      savedHistory.find((r) => r.dedupe_key === dedupeKey) ?? null;
    historyRepository.create = async (uId: string, input: any) => {
      const rec = {
        id: `hist-${savedHistory.length + 1}`,
        user_id: uId,
        ...input,
        is_favorited: false,
        occurred_at: input.occurred_at || NOW.toISOString(),
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
      };
      savedHistory.push(rec);
      return rec as any;
    };
    historyRepository.listByUser = async () => ({ items: savedHistory as any, total: savedHistory.length });
    historyRepository.findById = async (_u, id) => savedHistory.find((r) => r.id === id) ?? null;

    const baziRepoModule = require('../src/database/repositories/BaziProfileRepository');
    const origFindProfileById = baziRepoModule.baziProfileRepository.findById;
    baziRepoModule.baziProfileRepository.findById = async () => ({ id: PROFILE_ID, owner_user_id: USER_ID });
    const accessModule = require('../src/services/contentAccessService');
    const origGetContentAccess = accessModule.getContentAccess;
    accessModule.getContentAccess = async () => makeAccess('member', 5);
    const origFindReadyConversation = require('../src/database/repositories/InsightCardContentRepository').insightCardContentRepository.findReadyConversation;
    require('../src/database/repositories/InsightCardContentRepository').insightCardContentRepository.findReadyConversation = async () => [];

    try {
      await persistReadyDailyFortuneHistory(storedArtifact);
      await persistReadyInsightDetailHistory({
        id: DETAIL_ID,
        user_id: USER_ID,
        profile_id: PROFILE_ID,
        source_type: 'medium',
        source_batch_id: MEDIUM_BATCH_ID,
        source_item_id: 'card-en-1',
        quota_day: '2026-08-13',
        source_locale: 'en',
        status: 'ready',
        source_item_snapshot_json: { domain: 'career', title: 'Clear Standards', preview: 'Steady pace' },
        selected_fact_snapshot_json: { effective_date: '2026-08-13' },
        grounding_context_snapshot_json: {},
        fact_refs_json: ['F1'],
        detail_json: {
          title: 'Clear Standards',
          preview: 'Steady pace',
          body: 'Paragraph one.\n\nParagraph two.',
          fact_refs: ['F1'],
          suggested_follow_ups: ['Q1?', 'Q2?'],
          follow_ups: [],
        } as any,
        ready_at: NOW.toISOString(),
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
      } as any);

      assert.equal(savedHistory.length, 2);
      assert.equal(savedHistory[0].source_locale, 'en');
      assert.equal(savedHistory[1].source_locale, 'en');

      const listed = await listHistoryRecords(USER_ID, {});
      assert.equal(listed.items[0].source_locale, 'en');
      assert.equal(listed.items[1].source_locale, 'en');
      const single = await getHistoryRecord(USER_ID, savedHistory[1].id);
      assert.equal(single.source_locale, 'en');
    } finally {
      baziRepoModule.baziProfileRepository.findById = origFindProfileById;
      accessModule.getContentAccess = origGetContentAccess;
      require('../src/database/repositories/InsightCardContentRepository').insightCardContentRepository.findReadyConversation = origFindReadyConversation;
    }
  } finally {
    historyRepository.findAnyByDedupeKey = origFindAnyByDedupe;
    historyRepository.create = origCreate;
    historyRepository.listByUser = origListByUser;
    historyRepository.findById = origFindById;
  }
}

async function testConcurrentTwoDeviceCrossLocaleAndReadOnlyGetHandoff() {
  const bundle = makeEngineBundle();
  const zhDaily = makeDailyContentZh();
  const enDaily = makeDailyContentEn();
  const renditions = makeInMemoryRenditionRepo();
  let artifactRow: any = null;
  let aiCalls = 0;

  const dailyService = createDailyFortuneService({
    now: () => NOW,
    generationEnabled: () => true,
    getEngineBundle: async () => bundle,
    getUser: async () => ({ id: USER_ID } as any),
    getAccess: async () => makeAccess('member', 5),
    artifacts: {
      claim: async (input) => {
        if (!artifactRow) {
          artifactRow = {
            id: ARTIFACT_ID,
            user_id: USER_ID,
            profile_id: PROFILE_ID,
            effective_date: input.effectiveDate,
            generation_timezone: input.generationTimezone,
            profile_updated_at: input.profileUpdatedAt,
            source_locale: 'zh-Hans',
            status: 'generating',
            lease_expires_at: '2026-08-13T12:02:30.000Z',
          };
          return { outcome: 'join', artifactId: ARTIFACT_ID, status: 'generating', leaseToken: null, leaseEpoch: 1, leaseExpiresAt: artifactRow.lease_expires_at, nextAttemptAt: null };
        }
        if (artifactRow.status === 'generating') {
          return { outcome: 'join', artifactId: ARTIFACT_ID, status: 'generating', leaseToken: null, leaseEpoch: 1, leaseExpiresAt: artifactRow.lease_expires_at, nextAttemptAt: null };
        }
        return { outcome: 'ready', artifactId: ARTIFACT_ID, status: 'ready', leaseToken: null, leaseEpoch: 1, leaseExpiresAt: null, nextAttemptAt: null };
      },
      finalize: async () => true,
      findById: async () => artifactRow,
      findReadyByIdentity: async () => artifactRow,
      markRetryWait: async () => true,
    },
    renditions: renditions.repo,
    generateContent: async () => {
      aiCalls += 1;
      return zhDaily;
    },
    renderContent: async (input) => {
      aiCalls += 1;
      return renderDailyFortuneWithAi(input, {
        generate: async () => providerJson(toDailyRenditionPayload(enDaily)) as any,
      });
    },
  });

  const dailyHandler = createDailyFortuneHandler({
    getCurrentUser: async () => ({ id: USER_ID }),
    resolveDailyFortune: dailyService.resolveDailyFortune,
    getDailyFortuneGeneration: dailyService.getDailyFortuneGeneration,
    createRequestId: () => 'req-concurrent',
  });

  // Step 1: Device A is generating parent ('zh-Hans'); Device B POSTs with locale='en' -> joins parent (202 generating, 0 AI calls)
  const postJoin = mockRes();
  await dailyHandler(
    { method: 'POST', body: { bazi_profile_id: PROFILE_ID, timezone: 'Asia/Shanghai', locale: 'en' } } as any,
    postJoin.res,
  );
  assert.equal(postJoin.getStatus(), 202);
  assert.equal(postJoin.getBody().data.status, 'generating');
  assert.equal(aiCalls, 0);

  // Step 2: Device B polls GET ?generation_id=...&locale=en while parent is generating -> 202 generating, 0 AI calls
  const getWhileGenerating = mockRes();
  await dailyHandler(
    { method: 'GET', query: { generation_id: ARTIFACT_ID, locale: 'en' } } as any,
    getWhileGenerating.res,
  );
  assert.equal(getWhileGenerating.getStatus(), 202);
  assert.equal(getWhileGenerating.getBody().data.status, 'generating');
  assert.equal(aiCalls, 0);
  assert.equal(renditions.getClaimCalls(), 0, 'GET never claims renditions');

  // Step 3: Device A finishes parent in 'zh-Hans' (English rendition not yet created).
  artifactRow = {
    ...artifactRow,
    status: 'ready',
    fact_contract_version: 'daily_fortune_ai_first_v4',
    output_schema_version: 'daily_fortune_output_v2',
    fact_snapshot_json: buildDailyFortuneFactPackage(bundle, '2026-08-13', 'Asia/Shanghai', { id: USER_ID } as any),
    day_context_json: { dayun: '丁亥', liunian: '丙午', liuyue: '丙申', liuri: '己丑' },
    content_json: zhDaily,
    ready_at: NOW.toISOString(),
    created_at: NOW.toISOString(),
  };

  // Device B polls GET ?generation_id=...&locale=en -> MUST NOT call AI, returns HTTP 202 retry_wait + next_action: 'resume_post'!
  const getMissingRendition = mockRes();
  await dailyHandler(
    { method: 'GET', query: { generation_id: ARTIFACT_ID, locale: 'en' } } as any,
    getMissingRendition.res,
  );
  assert.equal(getMissingRendition.getStatus(), 202);
  assert.equal(getMissingRendition.getBody().data.status, 'retry_wait');
  assert.equal(getMissingRendition.getBody().data.next_action, 'resume_post');
  assert.equal(aiCalls, 0, 'GET never calls AI even when parent is ready and rendition is missing');
  assert.equal(renditions.getClaimCalls(), 0, 'GET never claims rendition');

  // Step 4: Device B follows resume_post -> POST with locale='en' claims & renders English rendition!
  const postResume = mockRes();
  await dailyHandler(
    { method: 'POST', body: { bazi_profile_id: PROFILE_ID, timezone: 'Asia/Shanghai', locale: 'en' } } as any,
    postResume.res,
  );
  assert.equal(postResume.getStatus(), 200);
  assert.equal(postResume.getBody().data.status, 'ready');
  assert.equal(postResume.getBody().data.content_locale, 'en');
  assert.equal(postResume.getBody().data.source_locale, 'zh-Hans');
  assert.equal(aiCalls, 1);
  assert.equal(renditions.getClaimCalls(), 1);

  // Subsequent GET ?generation_id=...&locale=en returns 200 ready without calling AI!
  const getReadyEn = mockRes();
  await dailyHandler(
    { method: 'GET', query: { generation_id: ARTIFACT_ID, locale: 'en' } } as any,
    getReadyEn.res,
  );
  assert.equal(getReadyEn.getStatus(), 200);
  assert.equal(getReadyEn.getBody().data.status, 'ready');
  assert.equal(getReadyEn.getBody().data.content_locale, 'en');
  assert.equal(aiCalls, 1);
}

async function testInvalidLocaleRejectedWith400AcrossRoutes() {
  const dailyHandler = createDailyFortuneHandler({
    getCurrentUser: async () => ({ id: USER_ID }),
    resolveDailyFortune: async () => { throw new Error('must not be called'); },
    getDailyFortuneGeneration: async () => { throw new Error('must not be called'); },
  });
  const mediumHandler = createMediumInsightDailyHandler({
    authenticate: async () => ({ id: USER_ID } as any),
    resolve: async () => { throw new Error('must not be called'); },
    poll: async () => { throw new Error('must not be called'); },
  });
  const recNextHandler = createRecommendationNextHandler({
    getCurrentUser: async () => ({ id: USER_ID }),
    resolveRecommendations: async () => { throw new Error('must not be called'); },
  });
  const recBatchHandler = createRecommendationBatchHandler({
    getCurrentUser: async () => ({ id: USER_ID }),
    getRecommendationBatch: async () => { throw new Error('must not be called'); },
  });
  const detailsHandler = createInsightDetailsHandler({
    authenticate: async () => ({ id: USER_ID } as any),
    resolve: async () => { throw new Error('must not be called'); },
    poll: async () => { throw new Error('must not be called'); },
  });
  const followUpsHandler = createInsightFollowUpsHandler({
    authenticate: async () => ({ id: USER_ID } as any),
    resolve: async () => { throw new Error('must not be called'); },
    poll: async () => { throw new Error('must not be called'); },
  });

  for (const badLocale of [null, '', 'fr', 123]) {
    const r1 = mockRes();
    await dailyHandler({ method: 'POST', body: { bazi_profile_id: PROFILE_ID, timezone: 'Asia/Shanghai', locale: badLocale } } as any, r1.res);
    assert.equal(r1.getStatus(), 400);

    const r2 = mockRes();
    await dailyHandler({ method: 'GET', query: { generation_id: ARTIFACT_ID, locale: badLocale } } as any, r2.res);
    assert.equal(r2.getStatus(), 400);

    const r3 = mockRes();
    await mediumHandler({ method: 'POST', body: { bazi_profile_id: PROFILE_ID, timezone: 'Asia/Shanghai', locale: badLocale } } as any, r3.res);
    assert.equal(r3.getStatus(), 400);

    const r4 = mockRes();
    await mediumHandler({ method: 'GET', query: { generation_id: MEDIUM_BATCH_ID, locale: badLocale } } as any, r4.res);
    assert.equal(r4.getStatus(), 400);

    const r5 = mockRes();
    await recNextHandler({ method: 'POST', body: { bazi_profile_id: PROFILE_ID, timezone: 'Asia/Shanghai', session_id: SESSION_ID, locale: badLocale } } as any, r5.res);
    assert.equal(r5.getStatus(), 400);

    const r6 = mockRes();
    await recBatchHandler({ method: 'GET', query: { batchId: LARGE_BATCH_ID, locale: badLocale } } as any, r6.res);
    assert.equal(r6.getStatus(), 400);

    const r7 = mockRes();
    await detailsHandler({ method: 'POST', body: { source_type: 'large', source_batch_id: LARGE_BATCH_ID, source_item_id: 'item-1', locale: badLocale } } as any, r7.res);
    assert.equal(r7.getStatus(), 400);

    const r8 = mockRes();
    await detailsHandler({ method: 'GET', query: { generation_id: DETAIL_ID, locale: badLocale } } as any, r8.res);
    assert.equal(r8.getStatus(), 400);

    const r9 = mockRes();
    await followUpsHandler({ method: 'POST', body: { detail_id: DETAIL_ID, client_request_id: FOLLOW_UP_ID, question: 'Why?', locale: badLocale } } as any, r9.res);
    assert.equal(r9.getStatus(), 400);

    const r10 = mockRes();
    await followUpsHandler({ method: 'GET', query: { generation_id: FOLLOW_UP_ID, locale: badLocale } } as any, r10.res);
    assert.equal(r10.getStatus(), 400);

    const r11 = mockRes();
    await sendCodeHandler({ method: 'POST', body: { email: 'user@example.com', locale: badLocale } } as any, r11.res);
    assert.equal(r11.getStatus(), 400);
  }

  // Invalid suggested_index on follow-ups is also rejected with 400
  const badSuggested = mockRes();
  await followUpsHandler(
    { method: 'POST', body: { detail_id: DETAIL_ID, client_request_id: FOLLOW_UP_ID, question: 'Why?', locale: 'en', suggested_index: 2 } } as any,
    badSuggested.res,
  );
  assert.equal(badSuggested.getStatus(), 400);

  // Confirm prompt constants are exported cleanly
  assert.equal(DAILY_FORTUNE_RENDITION_PROMPT_VERSION, 'daily_fortune_rendition_v1');
  assert.equal(MEDIUM_INSIGHT_RENDITION_PROMPT_VERSION, 'medium_insight_rendition_v1');
  assert.equal(RECOMMENDATION_RENDITION_PROMPT_VERSION, 'recommendation_rendition_v1');
  assert.equal(INSIGHT_CARD_DETAIL_RENDITION_PROMPT_VERSION, 'insight_card_detail_rendition_v1');
  assert.equal(INSIGHT_CARD_FOLLOW_UP_RENDITION_PROMPT_VERSION, 'insight_card_follow_up_rendition_v1');
  assert.equal(DAILY_FORTUNE_PROMPT_VERSION.length > 0, true);
  assert.equal(RECOMMENDATION_PROMPT_VERSION.length > 0, true);
  assert.equal(RECOMMENDATION_PROMPT_EN_VERSION.length > 0, true);
  assert.equal(RECOMMENDATION_CANDIDATE_POOL_VERSION.length > 0, true);
  assert.equal(createHash('sha256').update('ok').digest('hex').length, 64);
}

async function main() {
  await testLocaleGlossaryBasicInfoAndMigration();
  console.log('✓ 1. locale contract, canonical Bazi glossary, localized baziBasicInfo labels, and migration 038 contract passed');

  await testDirectEnglishFirstDraftGeneration();
  console.log('✓ 2. direct English first-draft generation & CJK-leakage rejection across Daily Fortune, Medium, Recommendations, Detail & Follow-up passed');

  await testChineseFirstToEnglishFaithfulRenditionsAndZeroDoubleCharge();
  console.log('✓ 3. Chinese-first -> English frozen-skeleton renditions (exact IDs/scenes/fact_refs, 0-quota reread, 0 duplicate history, suggested_index=0 identity) passed');

  await testEnglishFirstToChineseFaithfulRenditionAndHistoryLocale();
  console.log('✓ 4. English-first -> Chinese faithful rendition & history source_locale preservation passed');

  await testConcurrentTwoDeviceCrossLocaleAndReadOnlyGetHandoff();
  console.log('✓ 5. concurrent two-device cross-locale single-flight, read-only GET polling, and resume_post rendition handoff passed');

  await testInvalidLocaleRejectedWith400AcrossRoutes();
  console.log('✓ 6. invalid locale & suggested_index parameters rejected with HTTP 400 across all v2 & auth routes passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
