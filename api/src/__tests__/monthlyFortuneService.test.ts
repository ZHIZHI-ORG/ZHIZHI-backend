import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { VercelRequest, VercelResponse } from '@vercel/node';

process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
process.env.SUPABASE_ANON_KEY ||= 'test-anon-key';
process.env.DAILY_FORTUNE_AI_MODEL ||= 'google/gemini-test';

import { Gender, type BaziProfile } from '../models/BaziProfile';
import type { ContentAccess } from '../models/ContentAccess';
import type { HistoryRecord } from '../models/HistoryRecord';
import {
  MONTHLY_FORTUNE_SCHEMA_VERSION,
  type MonthlyFortuneFactsWithoutUserContext,
  type MonthlyFortuneReportContent,
} from '../models/MonthlyFortune';
import type {
  ContentRenditionRow,
  ContentRenditionSourceKind,
} from '../database/repositories/ContentRenditionRepository';
import { historyRepository } from '../database/repositories/HistoryRepository';
import { baziProfileRepository } from '../database/repositories/BaziProfileRepository';
import type {
  ClaimMonthlyFortuneArtifactInput,
  MonthlyFortuneArtifactRow,
  MonthlyFortuneClaimResult,
} from '../repositories/monthlyFortuneRepository';
import {
  createMonthlyFortuneHandler,
  createMonthlyFortuneSummaryHandler,
} from '../routes/monthlyFortuneRoutes';
import {
  isMonthlyFortuneMember,
  withMonthlyFortuneAccess,
} from '../services/contentAccessService';
import {
  getHistoryRecord,
  listHistoryRecords,
  persistReadyMonthlyFortuneHistory,
} from '../services/historyService';
import {
  buildDeterministicMonthlyBannerPreview,
  projectMonthlyFortuneFacts,
} from '../services/monthlyFortuneFactProjector';
import {
  computeMonthlyInputHash,
  createMonthlyFortuneService,
  resolveFallbackCalendarMonth,
} from '../services/monthlyFortuneService';
import { calculateFullChart } from '../utils/baziCalculator';
import { hasCjkCharacters, type SupportedLocale } from '../utils/locale';
import {
  buildMonthlyFortuneRealityContext,
  buildPersonalityContext,
  generateMonthlyFortuneWithAi,
  normalizeRelationshipStatus,
  renderMonthlyFortuneWithAi,
  validateAndFinalizeMonthlyFortuneReport,
} from '../utils/monthlyFortuneAi';
import { AiProviderError } from '../utils/openRouterClient';

const USER_ID = '11111111-1111-4111-8111-111111111101';
const PROFILE_ID = '22222222-2222-4222-8222-222222222202';
const NOW = new Date('2026-11-15T04:00:00.000Z');

function makeAccess(member: boolean): ContentAccess {
  return withMonthlyFortuneAccess({
    user_id: USER_ID,
    policy_version: 'base_membership_v1',
    plan: member ? 'member' : 'free',
    checked_at: '2026-11-15T04:00:00.000Z',
    member_until: member ? '2027-02-01T00:00:00.000Z' : null,
    home_reading_count: member ? 5 : 3,
    home_follow_ups_enabled: member,
    product_day: '2026-11-15',
    reset_at: '2026-11-16T02:30:00.000Z',
    large: { limit: member ? 5 : 1, used: 0, reserved: 0, remaining: member ? 5 : 1 },
    medium: { limit: member ? 10 : 2, used: 0, reserved: 0, remaining: member ? 10 : 2 },
  });
}

async function makeProfile(
  overrides: Partial<BaziProfile> = {},
): Promise<BaziProfile> {
  const chart = await calculateFullChart(1995, 8, 12, 14, 30, false, 2, 1);
  return {
    id: PROFILE_ID,
    owner_user_id: USER_ID,
    is_owner: true,
    name: '流月测试档案',
    gender: Gender.FEMALE,
    birth_year: 1995,
    birth_month: 8,
    birth_day: 12,
    birth_hour: 14,
    birth_minute: 30,
    is_lunar: false,
    birth_timezone: 'Asia/Shanghai',
    birth_country: '中国',
    birth_region: '上海',
    mbti: 'INTJ',
    daily_fortune_context: {
      life_stage: { primary: '事业进阶期', tags: ['独立负责核心模块'] },
      work_study: {
        mode: 'career',
        career_status: '在职深耕',
        occupation: '产品设计负责人',
        industry: '互联网科技',
        current_goal: '顺利完成年度关键改版',
      },
      relationship: {
        status: 'single',
        current_focus: '保持清醒社交边界',
      },
      zhizhi_understanding: {
        snapshot_version: 'v1',
        current_focus: ['节奏收束'],
        expression_preferences: ['直接克制'],
        behavior_signals: [],
        updated_at: '2026-11-01T00:00:00.000Z',
      },
    },
    day_master: chart.dayMaster,
    day_master_element: chart.dayMasterElement,
    full_chart: chart,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

/**
 * Generates clean ~2,800+ zh char 5-volume raw AI payload with zero 十二长生 words,
 * zero MBTI codes, zero 命书, and single-path relationship prose.
 */
function makeValidRawAiReportZh(
  facts: MonthlyFortuneFactsWithoutUserContext,
  relationshipMode: 'single' | 'partnered' = 'single',
) {
  const open1Focus = '把有限的心力优先收拢在自己真正能拍板的核心事务上，远比四面出击更有胜算。';
  const open1 =
    `进入${facts.year_gan_zhi}年${facts.month_gan_zhi}月，水木气机在初冬时节渐次铺展，原局日主在月支主气的承托下既有向外推进的意愿，也面临外部事务密集叠加的考验。${open1Focus}尤其在项目交接与重要协作窗口里，先理清轻重缓急、确认权责边界，能让后续每一步都踩在扎实的落点上。`;
  const open2 =
    '从宾主结构合参来看，年月外部带来的议题看似热闹繁多，实则需要经过日支与日常执行节律的耐心过滤，才能真正沉淀为可兑现的成果。凡遇临时插单或口头催促，不妨先核对既有排期与底线预算，用清晰沉稳的书面记录代替仓促拍板，既护住近身秩序，也让关键交付稳步落地。';

  const earlyFocus = '上旬重在理清口径与排期，先把底盘稳住再发力。';
  const earlyBody =
    `交节之初气机尚在切换，外部协作需求与信息流转明显加快。${earlyFocus}面对多方同步涌入的沟通事项，宜先把手头待办拆成清晰的优先级清单，不急于在第一周就把所有承诺满额排满，给中旬的深度攻坚留出充足缓冲。`;
  const midBody =
    '行至中气前后，月内天干与原局的联动进入实处，此前铺垫的方案评审、资源协调与核心任务迎来集中推进窗口。此时宜趁思路清朗把最难啃的一两项关键节点率先闭环，遇到不同意见时拿客观数据与阶段结果说话，少做无谓的情绪拉扯。';
  const lateBody =
    '临近换月交节前夕，外部节奏逐步由快转缓，正适合做整月复盘、账目核对与文档归档。把尚未收尾的细枝末节逐一清点落袋，同时为下一节气月的工作重心留出干净整洁的起跑空间，让身心在平稳有序中完成过渡。';

  const careerSec = (title: string, sub: string, focusLine: string) => {
    const p1 =
      `在当前产品与项目推进节奏中，外部协作方容易提出跨界配合或临时修改诉求，若不加筛选地全盘承接，极易稀释核心改版的专注度。${focusLine}提前把评审标准、交付边界与验收节点写进共识文档，能大幅减少返工摩擦。`;
    return {
      main_title: title,
      sub_note: sub,
      paragraphs: [p1],
      focus: focusLine,
    };
  };

  const wealthSec = (title: string, sub: string, focusLine: string) => {
    const p1 =
      `本月正偏财通道以既有主业深耕与阶段成果兑现最为稳健，凡涉及账期结算、预算审批或资源置换，均宜以白纸黑字确认细则。${focusLine}对人情消费、冲动添置大件或跟风式高波动投入保持克制，方能守住全年辛苦积累的现金厚度。`;
    return {
      main_title: title,
      sub_note: sub,
      paragraphs: [p1],
      focus: focusLine,
    };
  };

  const relationshipSections =
    relationshipMode === 'single'
      ? [
          {
            main_title: '观人于微',
            sub_note: '在自然社交里看清行动诚意',
            paragraphs: [
              '本月在行业交流、朋友聚会或共同兴趣场域中容易遇到聊得投缘的新面孔，初期互动气氛轻松自然。比起对方一时的密集寒暄或漂亮许诺，更值得留意其在时间守信、情绪稳定度与日常细节里展现出的真实分寸，慢半拍观察反而更容易筛出真正同频的人。',
            ],
            focus: '慢半拍观察反而更容易筛出真正同频的人。',
          },
          {
            main_title: '守住边界',
            sub_note: '不为填补疲惫而仓促迎合',
            paragraphs: [
              '工作节奏偏紧时，人偶尔会在晚间生出想要即时倾诉的念头，但越是此时越宜分清短暂陪伴与深层契合的区别。遇到边界模糊或节奏推进过急的试探，温和而笃定地表达自己的作息与社交步调，不必为了顾全面子而勉强赴约。',
            ],
            focus: null,
          },
          {
            main_title: '自洽生香',
            sub_note: '把生活秩序经营得丰盈清朗',
            paragraphs: [
              '当你把居住空间、运动习惯与个人阅读时光打理得井井有条时，整个人散发出的从容气场自然会吸引懂得尊重独立空间的良性连接。顺其自然地保持开放心态，不设硬性进度表，反而能让真正舒服的关系在合适的时点自然生长。',
            ],
            focus: null,
          },
        ]
      : [
          {
            main_title: '同频商量',
            sub_note: '把家务与日程摊开温和对齐',
            paragraphs: [
              '本月双方在各自工作与日常事务上都容易遇到忙碌时段，若仅靠默契猜测彼此安排，难免在小事上产生错位感。不妨在周末留出二十分钟一起核对近期出行、开支与家庭待办，把期待直接说清，能让日常相处少许多无心摩擦。',
            ],
            focus: '把期待直接说清，能让日常相处少许多无心摩擦。',
          },
          {
            main_title: '留白降噪',
            sub_note: '疲惫时不把职场压力带进门',
            paragraphs: [
              '傍晚回到共同生活空间前，先给自己留十分钟转换呼吸，避免在身心俱疲时顺口讨论棘手分歧。哪怕只是一句温和的提前告知“今天略累，想先安静歇会儿”，也能有效护住两人之间的松弛感与信任温度。',
            ],
            focus: null,
          },
          {
            main_title: '细水共暖',
            sub_note: '在平凡小事里积累踏实默契',
            paragraphs: [
              '与其追求隆重却费神的安排，本月更适合通过一顿热腾腾的家常晚餐或晚间散步来巩固亲密连接。在具体生活细节里互相搭一把手、及时肯定对方的付出，这份稳稳落地的暖意正是关系最坚实的护城河。',
            ],
            focus: null,
          },
        ];

  return {
    hero: {
      dateline: `${facts.year_gan_zhi}年 · ${facts.month_gan_zhi}月运书 · ${facts.solar_term_start.name}至${facts.solar_term_end.name}`,
      headline: '外事渐繁更见定力，把核心进展稳稳收进手里',
      summary_hook:
        '本月外部协作与推进窗口同步打开，先在近身日程与预算上立好清晰边界，中旬集中火力攻克关键事项即可见实效。',
      core_mantra: '事繁先减枝蔓，账清方见从容；守住手边秩序，顺势落子无悔。',
    },
    vol_1_overall: {
      description: '岁时交接处的气机走向与三旬推进节奏',
      opening_paragraphs: [open1, open2],
      opening_focus: open1Focus,
      phases: [
        { key: 'early', sub_note: '气机初换，先稳阵脚', body: earlyBody, focus: earlyFocus },
        { key: 'mid', sub_note: '集中攻坚，顺势落槌', body: midBody, focus: null },
        { key: 'late', sub_note: '盘点归仓，从容收口', body: lateBody, focus: null },
      ],
    },
    vol_2_career: {
      description: '聚焦核心改版交付与跨方协作边界',
      sections: [
        careerSec('聚焦主线', '守住年度核心改版优先级', '把最核心的一件事做深做透，胜过同时铺开五条半成品战线。'),
        careerSec('明晰权责', '用书面共识降低沟通损耗', '每一次关键口径对齐都留存简明记录，是对团队效率最好的保护。'),
        careerSec('稳步收口', '在中下旬把阶段成果落袋', '按周复盘关键里程碑，让实际产出成为最有说服力的名片。'),
      ],
    },
    vol_3_wealth: {
      description: '理顺主业回款节奏与日常开支防线',
      sections: [
        wealthSec('稳健进账', '依靠扎实交付兑现确定回报', '看得清条款与回款周期的收入，才值得投入主力时间。'),
        wealthSec('严控暗耗', '警惕人情垫付与情绪性添置', '凡遇非计划内的大额支出，先搁置四十八小时再做决定。'),
        wealthSec('三条守则', '先储蓄后分配的月度财务纪律', '月初先锁住固定储备比例，账目清明自能心安气定。'),
      ],
    },
    vol_4_relationship: {
      description:
        relationshipMode === 'single'
          ? '清醒甄别社交诚意与护持自在边界'
          : '细处对齐日常步调与护持共同空间',
      sections: relationshipSections,
    },
    wellness_note: {
      label: '附笺 · 节气调候与身心',
      tag: '寒水初凝 · 温煦守神',
      body: '入冬后早晚寒意渐深，命局水木气机偏动时尤宜留意肩颈保暖与晚间入睡节律。工作间隙不妨起身舒展筋骨、饮一杯温热茶水，晚十一点前逐步收拢屏幕光线，让心神在温润规律的作息里自然蓄满元气。',
    },
    vol_5_key_dates: {
      description: '从全月三十日干支推演精选出的四处关键节点',
      // Deliberately out-of-order K4, K1, K6, K2 to test chronological sort + mechanical server backfill!
      items: [
        {
          ref_id: 'K4',
          tag: '协同破局 · 宜推进',
          tone: 'opportunity',
          body: '当日干支引动协作气机，适合推进方案评审、跨团队对齐或敲定悬而未决的执行细则，事前备好一页纸要点效果尤佳。',
        },
        {
          ref_id: 'K1',
          tag: '立规清表 · 宜定调',
          tone: 'favorable',
          body: '月初关键气机落位，适宜梳理全月优先级清单、核对预算口径并把核心工作排入整块专注时段，起好稳健开局。',
        },
        {
          ref_id: 'K6',
          tag: '归档盘点 · 宜收束',
          tone: 'settle',
          body: '交节前夕气机趋于沉静，适合清点本月成果、核对账单尾款并整理桌面与文档，不急于在当天临时开启全新战线。',
        },
        {
          ref_id: 'K2',
          tag: '缓步核验 · 防疏漏',
          tone: 'caution',
          body: '当日节奏易受临时消息打断，签署文件、转账汇款或对外发声前宜多做一遍复核，留出余量便能平稳化解小插曲。',
        },
      ],
      colophon: '岁时流转自有章法，愿此五卷运书陪你清朗度月。',
    },
  };
}

function makeValidRenditionEnPayload() {
  const open1Focus =
    'Protecting your attention for the few decisions only you can make will outperform scattering energy across every incoming request.';
  const open1 =
    `As this solar month unfolds, shifting seasonal currents bring brisk external momentum alongside tighter demands on your daily bandwidth. ${open1Focus} By clarifying scope early and anchoring shared expectations in writing, you give your most meaningful work room to land cleanly without unnecessary friction.`;
  const open2 =
    'Reading seasonal climate alongside host-and-guest palace mechanics shows that outward invitations look lively on the surface, yet require steady filtering before they turn into durable progress. Whenever urgent side tasks appear, pause to check your existing commitments and core budget first so your personal rhythm stays unhurried and intact.';

  const earlyFocus = 'Use the opening ten days to align scope and protect your baseline schedule.';
  const earlyBody =
    `As the solar term turns, communication picks up noticeably across projects and daily routines. ${earlyFocus} Break incoming requests into a clear priority list rather than overbooking your first week, preserving clean bandwidth for deeper execution ahead.`;
  const midBody =
    'Around the mid-month solar term, the month pillar connects directly with your core chart structure, opening the clearest window for substantive reviews, negotiations, and milestone delivery. Lean into calm, evidence-backed conversations and close one or two high-impact tasks while focus is sharp.';
  const lateBody =
    'Approaching the next solar term boundary, outward urgency naturally tapers off, making the final stretch ideal for financial reconciliation, documentation, and quiet review. Wrapping up loose ends cleanly now sets a poised, uncluttered stage for the coming month.';

  const sectionEn = (title: string, sub: string, focusLine: string) => ({
    main_title: title,
    sub_note: sub,
    paragraphs: [
      `Across your ongoing responsibilities, well-meaning collaborators may introduce last-minute scope shifts that test your calendar boundaries. ${focusLine} Capturing agreed milestones, owners, and trade-offs in a concise note keeps momentum steady and prevents avoidable rework.`,
    ],
    focus: focusLine,
  });

  return {
    hero: {
      dateline: 'Bing-Wu Year · Ji-Hai Month · Monthly Fortune Book',
      headline: 'Steady your core priorities as outer momentum gathers pace',
      summary_hook:
        'Collaboration windows open alongside busier demands this month; set clear schedule and budget boundaries early so mid-month execution lands cleanly.',
      core_mantra:
        'Prune side branches early, keep accounts clear, and let steady daily order carry your key work home.',
    },
    vol_1_overall: {
      description: 'Seasonal shift synthesis and three ten-day pacing windows',
      opening_paragraphs: [open1, open2],
      opening_focus: open1Focus,
      phases: [
        { sub_note: 'Settle footing as currents shift', body: earlyBody, focus: earlyFocus },
        { sub_note: 'Deliver core milestones cleanly', body: midBody, focus: null },
        { sub_note: 'Reconcile accounts and close loops', body: lateBody, focus: null },
      ],
    },
    vol_2_career: {
      description: 'Focused execution and clean collaboration boundaries',
      sections: [
        sectionEn('Guard Core Scope', 'Keep flagship deliverables first', 'Finishing one high-leverage milestone cleanly outweighs juggling five half-built threads.'),
        sectionEn('Clarify Ownership', 'Put key agreements in writing', 'A brief written recap after alignment meetings protects everyone’s focus and timeline.'),
        sectionEn('Close With Care', 'Lock in results before month end', 'Reviewing weekly progress calmly turns steady craft into unmistakable credibility.'),
      ],
    },
    vol_3_wealth: {
      description: 'Steady resource inflows and disciplined spending guardrails',
      sections: [
        sectionEn('Grounded Inflows', 'Prioritize clear terms and timelines', 'Commit your best hours to work with transparent scope and reliable settlement dates.'),
        sectionEn('Plug Quiet Drains', 'Pause before unplanned outlays', 'Giving non-essential purchases a forty-eight-hour pause prevents impulse leaks.'),
        sectionEn('Three Money Rules', 'Reserve first and track weekly', 'Setting aside your core reserve at the start of the month keeps every decision calm.'),
      ],
    },
    vol_4_relationship: {
      description: 'Sincerity discernment and unhurried personal boundaries',
      sections: [
        sectionEn('Read Quiet Signals', 'Value consistency over quick charm', 'How someone honors time and small promises reveals far more than polished opening words.'),
        sectionEn('Hold Clear Pace', 'Decline rushed social pressure', 'Sharing your honest schedule boundaries warmly keeps new connections respectful and light.'),
        sectionEn('Cultivate Ease', 'Let grounded routines invite rapport', 'A well-tended personal life naturally draws genuine rapport without forced timelines.'),
      ],
    },
    wellness_note: {
      tag: 'Early Winter Warmth & Rest',
      body: 'As cooler air settles in, steady warmth around your neck and shoulders and a consistent wind-down hour make a noticeable difference in daytime clarity. Step away from screens a little earlier in the evening, sip warm tea between deep-focus blocks, and pace your stamina gently.',
    },
    vol_5_key_dates: {
      description: 'Four chart-triggered turning days across the solar month',
      items: [
        {
          tag: 'Set Clear Priorities',
          body: 'An ideal opening window to organize your monthly roadmap, confirm budget guardrails, and block uninterrupted focus hours for flagship work.',
        },
        {
          tag: 'Double-Check Details',
          body: 'Unexpected messages can interrupt pacing today; review terms, transfers, and outgoing notes twice before sending so small snags pass harmlessly.',
        },
        {
          tag: 'Advance Key Reviews',
          body: 'Supportive alignment favors presenting structured proposals, resolving cross-team bottlenecks, and locking practical next steps into place.',
        },
        {
          tag: 'Settle & Archive',
          body: 'Quiet closing momentum suits reconciling expenses, archiving finished deliverables, and clearing space before the next solar term begins.',
        },
      ],
      colophon: 'Composed along the solar terms to accompany a clear, steady month.',
    },
  };
}

function createInMemoryStores() {
  const artifactMap = new Map<string, MonthlyFortuneArtifactRow>();
  const renditionMap = new Map<string, ContentRenditionRow>();
  let idSeq = 1;

  const nextUuid = (prefix: string) =>
    `${prefix}000000-0000-4000-8000-${String(idSeq++).padStart(12, '0')}`;

  const artifacts = {
    rows: artifactMap,
    async claim(input: ClaimMonthlyFortuneArtifactInput): Promise<MonthlyFortuneClaimResult> {
      const monthRows = [...artifactMap.values()].filter(
        (r) => r.user_id === input.userId && r.liuyue_key === input.liuyueKey,
      );
      const readyRows = monthRows
        .filter((r) => r.status === 'ready' && r.report_content !== null)
        .sort((a, b) => (b.ready_at || '').localeCompare(a.ready_at || ''));
      const exact = monthRows.find((r) => r.input_hash === input.inputHash) ?? null;
      const recalcUsed = Math.max(0, readyRows.length - 1);

      if (exact && exact.status === 'ready') {
        return {
          outcome: 'ready',
          artifactId: exact.id,
          status: 'ready',
          leaseToken: null,
          leaseEpoch: exact.lease_epoch,
          leaseExpiresAt: null,
          nextRetryAt: null,
          recalculationCount: recalcUsed,
        };
      }

      const activeOther = monthRows.find(
        (r) =>
          r.status === 'generating'
          && r.lease_expires_at !== null
          && Date.parse(r.lease_expires_at) > NOW.getTime()
          && (!exact || r.id !== exact.id),
      );
      if (activeOther) {
        return {
          outcome: 'join',
          artifactId: activeOther.id,
          status: 'generating',
          leaseToken: null,
          leaseEpoch: activeOther.lease_epoch,
          leaseExpiresAt: activeOther.lease_expires_at,
          nextRetryAt: null,
          recalculationCount: recalcUsed,
        };
      }

      const maxRecalcs = input.maxRecalculations ?? 3;
      if (!exact && readyRows.length >= 1 + maxRecalcs) {
        return {
          outcome: 'ready_capped',
          artifactId: readyRows[0].id,
          status: 'ready',
          leaseToken: null,
          leaseEpoch: readyRows[0].lease_epoch,
          leaseExpiresAt: null,
          nextRetryAt: null,
          recalculationCount: recalcUsed,
        };
      }

      if (exact) {
        if (
          exact.status === 'generating'
          && exact.lease_expires_at
          && Date.parse(exact.lease_expires_at) > NOW.getTime()
        ) {
          return {
            outcome: 'join',
            artifactId: exact.id,
            status: 'generating',
            leaseToken: null,
            leaseEpoch: exact.lease_epoch,
            leaseExpiresAt: exact.lease_expires_at,
            nextRetryAt: null,
            recalculationCount: recalcUsed,
          };
        }
        const token = nextUuid('aa');
        exact.status = 'generating';
        exact.lease_token = token;
        exact.lease_epoch += 1;
        exact.attempt_count += 1;
        exact.lease_expires_at = new Date(NOW.getTime() + 180_000).toISOString();
        exact.next_retry_at = null;
        exact.updated_at = NOW.toISOString();
        return {
          outcome: 'owner',
          artifactId: exact.id,
          status: 'generating',
          leaseToken: token,
          leaseEpoch: exact.lease_epoch,
          leaseExpiresAt: exact.lease_expires_at,
          nextRetryAt: null,
          recalculationCount: recalcUsed,
        };
      }

      const id = nextUuid('bb');
      const token = nextUuid('cc');
      const row: MonthlyFortuneArtifactRow = {
        id,
        user_id: input.userId,
        profile_id: input.profileId,
        liuyue_key: input.liuyueKey,
        input_hash: input.inputHash,
        source_locale: input.sourceLocale ?? 'zh-Hans',
        status: 'generating',
        lease_token: token,
        lease_epoch: 1,
        attempt_count: 1,
        lease_expires_at: new Date(NOW.getTime() + 180_000).toISOString(),
        next_retry_at: null,
        last_error: null,
        facts_snapshot: input.factsSnapshot ?? null,
        report_content: null,
        prompt_version: null,
        model_used: null,
        history_record_id: null,
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
        ready_at: null,
      };
      artifactMap.set(id, row);
      return {
        outcome: 'owner',
        artifactId: id,
        status: 'generating',
        leaseToken: token,
        leaseEpoch: 1,
        leaseExpiresAt: row.lease_expires_at,
        nextRetryAt: null,
        recalculationCount: recalcUsed,
      };
    },
    async findById(userId: string, artifactId: string) {
      const row = artifactMap.get(artifactId);
      return row && row.user_id === userId ? { ...row } : null;
    },
    async findByIdentity(userId: string, liuyueKey: string, inputHash: string) {
      const found = [...artifactMap.values()].find(
        (r) => r.user_id === userId && r.liuyue_key === liuyueKey && r.input_hash === inputHash,
      );
      return found ? { ...found } : null;
    },
    async listByMonth(userId: string, liuyueKey: string) {
      return [...artifactMap.values()]
        .filter((r) => r.user_id === userId && r.liuyue_key === liuyueKey)
        .sort((a, b) => (b.ready_at || b.created_at).localeCompare(a.ready_at || a.created_at))
        .map((r) => ({ ...r }));
    },
    async findLatestReadyForMonth(userId: string, liuyueKey: string) {
      const ready = [...artifactMap.values()]
        .filter((r) => r.user_id === userId && r.liuyue_key === liuyueKey && r.status === 'ready')
        .sort((a, b) => (b.ready_at || '').localeCompare(a.ready_at || ''));
      return ready[0] ? { ...ready[0] } : null;
    },
    async finalize(input: {
      artifactId: string;
      userId: string;
      leaseToken: string;
      leaseEpoch: number;
      factsSnapshot: Record<string, unknown>;
      reportContent: MonthlyFortuneReportContent;
      promptVersion: string;
      modelUsed: string;
    }) {
      const row = artifactMap.get(input.artifactId);
      if (
        !row
        || row.user_id !== input.userId
        || row.status !== 'generating'
        || row.lease_token !== input.leaseToken
        || row.lease_epoch !== input.leaseEpoch
      ) {
        return false;
      }
      row.status = 'ready';
      row.lease_token = null;
      row.lease_expires_at = null;
      row.next_retry_at = null;
      row.last_error = null;
      row.facts_snapshot = input.factsSnapshot;
      row.report_content = input.reportContent;
      row.prompt_version = input.promptVersion;
      row.model_used = input.modelUsed;
      row.ready_at = new Date(NOW.getTime() + idSeq * 1_000).toISOString();
      row.updated_at = row.ready_at;
      return true;
    },
    async markRetryWait(input: {
      artifactId: string;
      userId: string;
      leaseToken: string;
      leaseEpoch: number;
      retryAfterSeconds: number;
      lastError?: string | null;
    }) {
      const row = artifactMap.get(input.artifactId);
      if (!row || row.user_id !== input.userId || row.lease_token !== input.leaseToken) {
        return false;
      }
      row.status = 'retry_wait';
      row.lease_token = null;
      row.lease_expires_at = null;
      row.next_retry_at = new Date(NOW.getTime() + input.retryAfterSeconds * 1_000).toISOString();
      row.last_error = input.lastError ?? null;
      return true;
    },
    async linkHistoryRecord(artifactId: string, userId: string, historyRecordId: string) {
      const row = artifactMap.get(artifactId);
      if (!row || row.user_id !== userId || row.status !== 'ready' || row.history_record_id) {
        return false;
      }
      row.history_record_id = historyRecordId;
      return true;
    },
  };

  const renditions = {
    async claim(input: {
      userId: string;
      sourceKind: ContentRenditionSourceKind;
      sourceId: string;
      sourceLocale: SupportedLocale;
      targetLocale: SupportedLocale;
    }) {
      const key = `${input.sourceKind}|${input.sourceId}|${input.targetLocale}`;
      const existing = renditionMap.get(key);
      if (existing?.status === 'ready') {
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
      const id = nextUuid('dd');
      const token = nextUuid('ee');
      const row: ContentRenditionRow = {
        id,
        user_id: input.userId,
        source_kind: input.sourceKind,
        source_id: input.sourceId,
        source_locale: input.sourceLocale,
        target_locale: input.targetLocale,
        status: 'generating',
        lease_token: token,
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
      renditionMap.set(key, row);
      return {
        outcome: 'owner' as const,
        renditionId: id,
        status: 'generating' as const,
        leaseToken: token,
        leaseEpoch: 1,
        leaseExpiresAt: row.lease_expires_at,
        nextAttemptAt: null,
      };
    },
    async findById(userId: string, renditionId: string) {
      const found = [...renditionMap.values()].find(
        (r) => r.user_id === userId && r.id === renditionId,
      );
      return found ?? null;
    },
    async findByTarget(
      userId: string,
      sourceKind: ContentRenditionSourceKind,
      sourceId: string,
      targetLocale: SupportedLocale,
    ) {
      const found = renditionMap.get(`${sourceKind}|${sourceId}|${targetLocale}`);
      return found && found.user_id === userId ? found : null;
    },
    async finalize(input: {
      renditionId: string;
      userId: string;
      leaseToken: string;
      leaseEpoch: number;
      payload: Record<string, unknown>;
      promptVersion: string;
      outputSchemaVersion: string;
      modelId: string;
      metrics?: Record<string, unknown>;
    }) {
      const row = [...renditionMap.values()].find((r) => r.id === input.renditionId);
      if (!row) return false;
      row.status = 'ready';
      row.lease_token = null;
      row.lease_expires_at = null;
      row.payload_json = input.payload;
      row.prompt_version = input.promptVersion;
      row.output_schema_version = input.outputSchemaVersion;
      row.model_id = input.modelId;
      row.ready_at = NOW.toISOString();
      return true;
    },
    async markRetryWait() {
      return true;
    },
    async markFailed() {
      return true;
    },
  };

  return { artifacts, renditions };
}

function mockRes() {
  let statusCode = 200;
  let jsonBody: any = null;
  const headers: Record<string, string> = {};
  const res = {
    setHeader(k: string, v: string) {
      headers[k] = v;
      return this;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(body: any) {
      jsonBody = body;
      return this;
    },
    send(body: any) {
      jsonBody = body;
      return this;
    },
  } as unknown as VercelResponse;
  return {
    res,
    get statusCode() {
      return statusCode;
    },
    get body() {
      return jsonBody;
    },
    headers,
  };
}

async function main() {
  // ───────────────────────────────────────────────────────────────────────────
  // 1. SQL 039 Migration & Strict Boundary Audit
  // ───────────────────────────────────────────────────────────────────────────
  const sqlPath = path.resolve(
    __dirname,
    '../../../supabase/migrations/039_monthly_fortune_reports.sql',
  );
  const sql = fs.readFileSync(sqlPath, 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.monthly_fortune_artifacts/);
  assert.match(sql, /status TEXT NOT NULL CHECK \(status IN \('generating', 'retry_wait', 'ready'\)\)/);
  const sqlWithoutComments = sql.replace(/--.*$/gm, '');
  assert.doesNotMatch(
    sqlWithoutComments.slice(0, sqlWithoutComments.indexOf('public.claim_content_rendition')),
    /'failed'/,
    'monthly_fortune_artifacts must NOT have a terminal failed status',
  );
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.claim_monthly_fortune_artifact/);
  assert.match(sql, /p_max_recalculations INTEGER DEFAULT 3/);
  assert.match(sql, /protect_ready_monthly_fortune_artifact/);
  assert.match(sql, /'monthly_fortune_enabled'/);
  assert.match(sql, /'monthly_fortune'/);

  // Confirm getPreferenceSnapshot is NEVER referenced in monthlyFortuneAi.ts or monthlyFortuneService.ts
  const aiSource = fs.readFileSync(path.resolve(__dirname, '../utils/monthlyFortuneAi.ts'), 'utf8');
  const svcSource = fs.readFileSync(path.resolve(__dirname, '../services/monthlyFortuneService.ts'), 'utf8');
  assert.doesNotMatch(aiSource, /getPreferenceSnapshot/);
  assert.doesNotMatch(svcSource, /getPreferenceSnapshot/);

  // ───────────────────────────────────────────────────────────────────────────
  // 2. Reality Context & Relationship Normalization + Jungian Function Order
  // ───────────────────────────────────────────────────────────────────────────
  assert.equal(normalizeRelationshipStatus('单身'), 'single');
  assert.equal(normalizeRelationshipStatus('恋爱中'), 'dating');
  assert.equal(normalizeRelationshipStatus('已婚'), 'married');
  assert.equal(normalizeRelationshipStatus('未婚'), 'unknown');

  const personality = buildPersonalityContext('intj');
  assert.equal(personality.mbti, 'INTJ');
  assert.deepEqual(personality.jungian_function_order.slice(0, 4), ['Ni', 'Te', 'Fi', 'Se']);

  const baseProfile = await makeProfile();
  const realitySingle = buildMonthlyFortuneRealityContext(baseProfile, null);
  assert.equal(realitySingle.relationship.status, 'single');
  assert.equal('mbti' in realitySingle.personality, false, 'Prompt reality_context omits raw 4-letter MBTI string');
  assert.deepEqual(realitySingle.personality.jungian_function_order.slice(0, 4), ['Ni', 'Te', 'Fi', 'Se']);

  // ───────────────────────────────────────────────────────────────────────────
  // 3. All 9 Deterministic Gatekeepers & Mechanical Server Backfill
  // ───────────────────────────────────────────────────────────────────────────
  const facts = projectMonthlyFortuneFacts({
    profile: baseProfile,
    now: NOW,
    locale: 'zh-Hans',
  });
  const validRawZh = makeValidRawAiReportZh(facts, 'single');

  const validatedReport = validateAndFinalizeMonthlyFortuneReport({
    raw: validRawZh,
    facts,
    relationshipStatus: 'single',
    locale: 'zh-Hans',
  });
  assert.equal(validatedReport.schema_version, MONTHLY_FORTUNE_SCHEMA_VERSION);
  assert.equal(validatedReport.liuyue_key, facts.liuyue_key);
  assert.equal(validatedReport.vol_4_relationship.relationship_route, 'single');

  // Gatekeeper #2: Chronological sorting & mechanical server backfill of K1, K2, K4, K6 dates + GanZhi + phase date_range
  assert.deepEqual(
    validatedReport.vol_1_overall.phases.map((p) => p.date_range),
    facts.phase_windows.map((w) => w.date_range),
  );
  const keyDates = validatedReport.vol_5_key_dates.items;
  assert.equal(keyDates.length, 4);
  for (let i = 1; i < keyDates.length; i += 1) {
    assert.ok(
      keyDates[i - 1].solar_date < keyDates[i].solar_date,
      'vol_5_key_dates.items must be sorted chronologically after backfill',
    );
  }
  for (const item of keyDates) {
    const expectedCandidate = facts.key_date_candidates.find((c) => c.ref_id === item.ref_id)!;
    assert.equal(item.solar_date, expectedCandidate.solar_date);
    assert.equal(item.day_gan_zhi, expectedCandidate.day_gan_zhi);
    assert.equal(item.display_date, expectedCandidate.display_date_zh);
  }

  // Gatekeeper #4: Non-verbatim `focus` is stripped to `null` rather than failing!
  const nonVerbatimRaw = JSON.parse(JSON.stringify(validRawZh));
  nonVerbatimRaw.vol_1_overall.opening_focus = '这句并不在原文段落里出现过';
  nonVerbatimRaw.vol_2_career.sections[0].focus = '这句也不是原文逐字子串';
  const strippedFocusReport = validateAndFinalizeMonthlyFortuneReport({
    raw: nonVerbatimRaw,
    facts,
    relationshipStatus: 'single',
    locale: 'zh-Hans',
  });
  assert.equal(strippedFocusReport.vol_1_overall.opening_focus, null);
  assert.equal(strippedFocusReport.vol_2_career.sections[0].focus, null);
  assert.ok(strippedFocusReport.vol_2_career.sections[1].focus !== null);

  // Gatekeeper #7: Accidental `命书` is auto-normalized to `运书` with 0 `命书` remaining
  const mingshuRaw = JSON.parse(JSON.stringify(validRawZh));
  mingshuRaw.hero.dateline = '丙午年 · 己亥月命书';
  mingshuRaw.vol_5_key_dates.colophon = '愿此五卷流月命书伴你前行。';
  const normalizedNamingReport = validateAndFinalizeMonthlyFortuneReport({
    raw: mingshuRaw,
    facts,
    relationshipStatus: 'single',
    locale: 'zh-Hans',
  });
  assert.doesNotMatch(JSON.stringify(normalizedNamingReport), /命书/);
  assert.match(normalizedNamingReport.hero.dateline, /运书/);
  assert.match(normalizedNamingReport.vol_5_key_dates.colophon, /运书/);

  // Gatekeeper #1 (headline jargon): Rejects raw BaZi jargon in hero.headline
  const jargonHeadlineRaw = JSON.parse(JSON.stringify(validRawZh));
  jargonHeadlineRaw.hero.headline = '偏印盖头遇七杀攻身，本月宜稳守主位';
  assert.throws(
    () =>
      validateAndFinalizeMonthlyFortuneReport({
        raw: jargonHeadlineRaw,
        facts,
        relationshipStatus: 'single',
      }),
    /hero\.headline/,
  );

  // Gatekeeper #2 (duplicate K# ref): Rejects duplicate K# references
  const dupRefRaw = JSON.parse(JSON.stringify(validRawZh));
  dupRefRaw.vol_5_key_dates.items[1].ref_id = dupRefRaw.vol_5_key_dates.items[0].ref_id;
  assert.throws(
    () =>
      validateAndFinalizeMonthlyFortuneReport({
        raw: dupRefRaw,
        facts,
        relationshipStatus: 'single',
      }),
    /Duplicate key date ref_id/,
  );

  // Gatekeeper #3 (anti-hedging): Rejects partnered terms when single & single terms when dating/married
  const singleHedgingRaw = JSON.parse(JSON.stringify(validRawZh));
  singleHedgingRaw.vol_4_relationship.sections[0].paragraphs[0] += ' 若你有伴侣或另一半，也要多商量。';
  assert.throws(
    () =>
      validateAndFinalizeMonthlyFortuneReport({
        raw: singleHedgingRaw,
        facts,
        relationshipStatus: 'single',
      }),
    /single-path single rule/,
  );

  const partneredRaw = makeValidRawAiReportZh(facts, 'partnered');
  const validPartnered = validateAndFinalizeMonthlyFortuneReport({
    raw: partneredRaw,
    facts,
    relationshipStatus: 'married',
  });
  assert.equal(validPartnered.vol_4_relationship.relationship_route, 'partnered');

  const partneredHedgingRaw = JSON.parse(JSON.stringify(partneredRaw));
  partneredHedgingRaw.vol_4_relationship.sections[1].paragraphs[0] += ' 单身者本月则容易脱单。';
  assert.throws(
    () =>
      validateAndFinalizeMonthlyFortuneReport({
        raw: partneredHedgingRaw,
        facts,
        relationshipStatus: 'dating',
      }),
    /single-path partnered rule/,
  );

  // Gatekeeper #5: Rejects 十二长生 terms
  const twelveStageRaw = JSON.parse(JSON.stringify(validRawZh));
  twelveStageRaw.vol_1_overall.opening_paragraphs[0] += ' 此处见帝旺之气。';
  assert.throws(
    () =>
      validateAndFinalizeMonthlyFortuneReport({
        raw: twelveStageRaw,
        facts,
        relationshipStatus: 'single',
      }),
    /十二长生/,
  );

  // Gatekeeper #6: Rejects raw 4-letter MBTI codes
  const mbtiLeakRaw = JSON.parse(JSON.stringify(validRawZh));
  mbtiLeakRaw.vol_2_career.sections[0].paragraphs[0] += ' 作为典型的 INTJ，你擅长规划。';
  assert.throws(
    () =>
      validateAndFinalizeMonthlyFortuneReport({
        raw: mbtiLeakRaw,
        facts,
        relationshipStatus: 'single',
      }),
    /MBTI/,
  );

  // Gatekeeper #8: Rejects medical/financial guarantees
  const complianceRaw = JSON.parse(JSON.stringify(validRawZh));
  complianceRaw.vol_3_wealth.sections[0].paragraphs[0] += ' 本月跟进必涨无疑、稳赚不赔。';
  assert.throws(
    () =>
      validateAndFinalizeMonthlyFortuneReport({
        raw: complianceRaw,
        facts,
        relationshipStatus: 'single',
      }),
    /compliance violation/,
  );

  // Gatekeeper #9: Bilingual prose rendition (`zh-Hans` -> `en`) via mock AiTransport
  const renderedEn = await renderMonthlyFortuneWithAi(
    {
      sourceReport: validatedReport,
      facts,
      relationshipStatus: 'single',
      sourceLocale: 'zh-Hans',
      targetLocale: 'en',
    },
    {
      generate: async () => ({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: JSON.stringify(makeValidRenditionEnPayload()) },
          },
        ],
        usage: { prompt_tokens: 1200, completion_tokens: 1800, total_tokens: 3000 },
      }),
    },
  );
  assert.equal(renderedEn.report.liuyue_key, validatedReport.liuyue_key);
  assert.equal(renderedEn.report.year_gan_zhi, validatedReport.year_gan_zhi);
  assert.equal(renderedEn.report.month_gan_zhi, validatedReport.month_gan_zhi);
  assert.equal(hasCjkCharacters(renderedEn.report.hero.headline), false);
  assert.equal(hasCjkCharacters(renderedEn.report.vol_1_overall.opening_paragraphs[0]), false);
  assert.equal(renderedEn.report.vol_5_key_dates.items[0].day_gan_zhi.length, 2);

  // ───────────────────────────────────────────────────────────────────────────
  // 4. Service State Machine, Membership Gate, <= 3 Recalc Cap & REST Routes
  // ───────────────────────────────────────────────────────────────────────────
  const stores = createInMemoryStores();
  let currentProfile = baseProfile;
  let currentIsMember = false;
  let aiCallCount = 0;
  let shouldFailNextAi = false;
  const archivedArtifacts: string[] = [];

  const service = createMonthlyFortuneService({
    artifacts: stores.artifacts,
    renditions: stores.renditions,
    resolveProfile: async () => currentProfile,
    getUser: async () => null,
    getAccess: async () => makeAccess(currentIsMember),
    allowSandbox: () => true,
    projectFacts: projectMonthlyFortuneFacts,
    buildBannerPreview: buildDeterministicMonthlyBannerPreview,
    generateReport: async ({ facts: f, realityContext: rc, locale }) => {
      aiCallCount += 1;
      if (shouldFailNextAi) {
        shouldFailNextAi = false;
        throw new AiProviderError('timeout', 'Simulated provider timeout', true);
      }
      return generateMonthlyFortuneWithAi(
        { facts: f, realityContext: rc, locale },
        {
          generate: async () => ({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify(
                    makeValidRawAiReportZh(
                      f,
                      rc.relationship.status === 'single' ? 'single' : 'partnered',
                    ),
                  ),
                },
              },
            ],
            usage: { prompt_tokens: 1500, completion_tokens: 2400, total_tokens: 3900 },
          }),
        },
      );
    },
    renderReport: async (input) =>
      renderMonthlyFortuneWithAi(input, {
        generate: async () => ({
          choices: [
            {
              finish_reason: 'stop',
              message: { content: JSON.stringify(makeValidRenditionEnPayload()) },
            },
          ],
          usage: { prompt_tokens: 1200, completion_tokens: 1800, total_tokens: 3000 },
        }),
      }),
    persistHistory: async (row) => {
      archivedArtifacts.push(row.id);
      return {
        id: `99999999-9999-4999-8999-${String(archivedArtifacts.length).padStart(12, '0')}`,
        user_id: row.user_id,
        type: 'analysis',
        category: '流月运书',
        title: row.report_content!.hero.headline,
        summary: row.report_content!.hero.summary_hook,
        payload: {},
        is_favorited: false,
        occurred_at: NOW.toISOString(),
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
      };
    },
    now: () => NOW,
    generationEnabled: () => true,
  });

  const summaryRoute = createMonthlyFortuneSummaryHandler({
    getCurrentUser: async () => ({ id: USER_ID }),
    getMonthlyFortuneSummary: service.getMonthlyFortuneSummary,
    getMonthlyFortune: service.getMonthlyFortune,
    resolveMonthlyFortune: service.resolveMonthlyFortune,
    createRequestId: () => 'req-test-1',
  });
  const monthlyRoute = createMonthlyFortuneHandler({
    getCurrentUser: async () => ({ id: USER_ID }),
    getMonthlyFortuneSummary: service.getMonthlyFortuneSummary,
    getMonthlyFortune: service.getMonthlyFortune,
    resolveMonthlyFortune: service.resolveMonthlyFortune,
    createRequestId: () => 'req-test-2',
  });

  // 4.1 Free user GET /api/v2/fortune/monthly/summary -> 200 pending, 0 AI calls, monthly_fortune_enabled=false
  {
    const r = mockRes();
    await summaryRoute(
      { method: 'GET', query: { locale: 'zh-Hans' } } as unknown as VercelRequest,
      r.res,
    );
    assert.equal(r.statusCode, 200);
    assert.equal(r.body.success, true);
    assert.equal(r.body.data.status, 'pending');
    assert.equal(r.body.data.access.monthly_fortune_enabled, false);
    assert.equal(r.body.data.report, null);
    assert.equal(aiCallCount, 0);
  }

  // 4.2 Free user POST /api/v2/fortune/monthly -> 403 MEMBERSHIP_REQUIRED with access payload
  {
    const r = mockRes();
    await monthlyRoute(
      { method: 'POST', body: { locale: 'zh-Hans' }, query: {} } as unknown as VercelRequest,
      r.res,
    );
    assert.equal(r.statusCode, 403);
    assert.equal(r.body.success, false);
    assert.equal(r.body.error.code, 'MEMBERSHIP_REQUIRED');
    assert.equal(r.body.error.access.policy_version, 'base_membership_v1');
    assert.equal(r.body.error.access.monthly_fortune_enabled, false);
    assert.equal(aiCallCount, 0);
  }

  // 4.3 Member transient failure -> marks `retry_wait` (NEVER `'failed'`), GET returns `'pending'`, retry POST succeeds!
  currentIsMember = true;
  shouldFailNextAi = true;
  {
    const rFail = mockRes();
    await monthlyRoute(
      { method: 'POST', body: { locale: 'zh-Hans' }, query: {} } as unknown as VercelRequest,
      rFail.res,
    );
    assert.equal(rFail.statusCode, 503);
    assert.equal(rFail.body.error.code, 'MONTHLY_FORTUNE_UNAVAILABLE');
    assert.equal(rFail.body.error.retryable, true);
    assert.equal(aiCallCount, 1);

    const storedRows = [...stores.artifacts.rows.values()];
    assert.equal(storedRows.length, 1);
    assert.equal(storedRows[0].status, 'retry_wait');

    const rPollAfterRetryWait = mockRes();
    await summaryRoute(
      { method: 'GET', query: { locale: 'zh-Hans' } } as unknown as VercelRequest,
      rPollAfterRetryWait.res,
    );
    assert.equal(rPollAfterRetryWait.statusCode, 200);
    assert.equal(rPollAfterRetryWait.body.data.status, 'pending');

    // Retry POST recovers the `retry_wait` row and finalizes to `ready`!
    const rSuccess = mockRes();
    await monthlyRoute(
      { method: 'POST', body: { locale: 'zh-Hans' }, query: {} } as unknown as VercelRequest,
      rSuccess.res,
    );
    assert.equal(rSuccess.statusCode, 200);
    assert.equal(rSuccess.body.success, true);
    assert.equal(rSuccess.body.data.status, 'ready');
    assert.equal(rSuccess.body.data.access.monthly_fortune_enabled, true);
    assert.ok(rSuccess.body.data.report !== null);
    assert.equal(aiCallCount, 2);
    assert.equal(archivedArtifacts.length, 1);
  }

  // 4.4 Bilingual rendition on POST { locale: 'en' } reuses parent artifact (0 extra parent recalculations!)
  {
    const rEn = mockRes();
    await monthlyRoute(
      { method: 'POST', body: { locale: 'en' }, query: {} } as unknown as VercelRequest,
      rEn.res,
    );
    assert.equal(rEn.statusCode, 200);
    assert.equal(rEn.body.data.status, 'ready');
    assert.equal(rEn.body.data.content_locale, 'en');
    assert.equal(rEn.body.data.source_locale, 'zh-Hans');
    assert.equal(hasCjkCharacters(rEn.body.data.report.hero.headline), false);
    assert.equal(aiCallCount, 2, 'Rendition does not trigger parent BaZi report regeneration');
  }

  // 4.5 Expired member WITH an older `ready` row for the month can still read it!
  currentIsMember = false;
  assert.equal(isMonthlyFortuneMember(makeAccess(false)), false);
  {
    const rExpiredSummary = mockRes();
    await summaryRoute(
      { method: 'GET', query: { locale: 'zh-Hans' } } as unknown as VercelRequest,
      rExpiredSummary.res,
    );
    assert.equal(rExpiredSummary.statusCode, 200);
    assert.equal(rExpiredSummary.body.data.status, 'ready');
    assert.ok(rExpiredSummary.body.data.report !== null);

    const rExpiredPost = mockRes();
    await monthlyRoute(
      { method: 'POST', body: { locale: 'zh-Hans' }, query: {} } as unknown as VercelRequest,
      rExpiredPost.res,
    );
    assert.equal(rExpiredPost.statusCode, 200);
    assert.equal(rExpiredPost.body.data.status, 'ready');
    assert.ok(rExpiredPost.body.data.report !== null);
  }

  // 4.6 Enforce 0 free recalculations per month: editing profile context returns existing READY row with ZERO extra AI calls!
  currentIsMember = true;
  const initialArtifactId = [...stores.artifacts.rows.values()][0].id;
  assert.ok(initialArtifactId);
  const aiCallsBeforeEdit = aiCallCount;

  currentProfile = await makeProfile({
    daily_fortune_context: {
      ...baseProfile.daily_fortune_context,
      work_study: {
        ...baseProfile.daily_fortune_context?.work_study,
        current_goal: '改资料后应直接返回本月已冻结的 READY 运书',
      },
    },
  });
  const latestReadyBeforeCap = (await stores.artifacts.findLatestReadyForMonth(
    USER_ID,
    facts.liuyue_key,
  ))!;
  assert.equal(stores.artifacts.rows.size, 1, '1 initial frozen monthly row (0 free recalculations)');

  const cappedSummary = await service.getMonthlyFortuneSummary(USER_ID, { locale: 'zh-Hans' });
  assert.equal(cappedSummary.status, 'ready');
  assert.equal(cappedSummary.artifact_id, latestReadyBeforeCap.id);

  const cappedResolve = await service.resolveMonthlyFortune(USER_ID, { locale: 'zh-Hans' });
  assert.equal(cappedResolve.status, 'ready');
  assert.equal(cappedResolve.artifact_id, latestReadyBeforeCap.id);
  assert.equal(aiCallCount, aiCallsBeforeEdit, 'Profile edit must NOT invoke free recalculation AI');

  // Ensure computeMonthlyInputHash changes when static reality_context changes,
  // while volatile `zhizhi_understanding` updates NEVER change inputHash or burn recalculation slots!
  const h1 = computeMonthlyInputHash(facts, realitySingle);
  const h2 = computeMonthlyInputHash(facts, {
    ...realitySingle,
    relationship: { status: 'married', current_focus: '共同置业' },
  });
  assert.notEqual(h1, h2);

  const hUnderstandingMutated = computeMonthlyInputHash(facts, {
    ...realitySingle,
    zhizhi_understanding: {
      snapshot_version: 'calibration_atlas_v1',
      current_focus: ['印证新增焦点'],
      expression_preferences: ['克制直白'],
      behavior_signals: ['累计印证 12 条', '点击率回流'],
      updated_at: '2026-12-08T15:30:00.000Z',
    },
  });
  assert.equal(
    hUnderstandingMutated,
    h1,
    'Volatile zhizhi_understanding mutations must NEVER invalidate ready Monthly Fortune inputHash',
  );

  // Verify failed `retry_wait` rows do NOT consume monthly recalculation slots
  {
    const retryTestUserId = '11111111-1111-4111-8111-111111111199';
    const retryTestProfile = await makeProfile({ id: '22222222-2222-4222-8222-222222222299', owner_user_id: retryTestUserId });
    let activeRetryProfile = retryTestProfile;
    let shouldFailRetryAi = false;
    let retryAiCalls = 0;

    const retryService = createMonthlyFortuneService({
      artifacts: stores.artifacts,
      renditions: stores.renditions,
      resolveProfile: async () => activeRetryProfile,
      getUser: async () => null,
      getAccess: async () => makeAccess(true),
      allowSandbox: () => true,
      generateReport: async ({ facts: f, realityContext: rc, locale }) => {
        retryAiCalls += 1;
        if (shouldFailRetryAi) {
          throw new AiProviderError('timeout', 'Upstream timeout', true);
        }
        return generateMonthlyFortuneWithAi(
          { facts: f, realityContext: rc, locale },
          {
            generate: async () => ({
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    content: JSON.stringify(
                      makeValidRawAiReportZh(
                        f,
                        rc.relationship.status === 'single' ? 'single' : 'partnered',
                      ),
                    ),
                  },
                },
              ],
              usage: { prompt_tokens: 1500, completion_tokens: 2400, total_tokens: 3900 },
            }),
          },
        );
      },
      now: () => NOW,
      persistHistory: async () => null,
      generationEnabled: () => true,
    });

    // 3 transient AI failures on initial generation enter retry_wait (never burning the monthly slot)
    shouldFailRetryAi = true;
    for (let failIdx = 1; failIdx <= 3; failIdx += 1) {
      activeRetryProfile = await makeProfile({
        id: retryTestProfile.id,
        owner_user_id: retryTestUserId,
        daily_fortune_context: {
          ...retryTestProfile.daily_fortune_context,
          work_study: {
            ...retryTestProfile.daily_fortune_context?.work_study,
            current_goal: `失败重试目标 #${failIdx}`,
          },
        },
      });
      await assert.rejects(
        () => retryService.resolveMonthlyFortune(retryTestUserId, { locale: 'zh-Hans' }),
      );
    }

    // 4th attempt MUST still show `pending` on summary and succeed on resolve (not capped by retry_wait!)
    shouldFailRetryAi = false;
    activeRetryProfile = await makeProfile({
      id: retryTestProfile.id,
      owner_user_id: retryTestUserId,
      daily_fortune_context: {
        ...retryTestProfile.daily_fortune_context,
        work_study: {
          ...retryTestProfile.daily_fortune_context?.work_study,
          current_goal: '恢复正常后的真正首次成功生成',
        },
      },
    });
    const summaryAfterFailedEdits = await retryService.getMonthlyFortuneSummary(retryTestUserId, { locale: 'zh-Hans' });
    assert.equal(summaryAfterFailedEdits.status, 'pending', 'Failed retry_wait rows must not trigger overRecalcCap');
    const resolvedAfterFailedEdits = await retryService.resolveMonthlyFortune(retryTestUserId, { locale: 'zh-Hans' });
    assert.equal(resolvedAfterFailedEdits.status, 'ready');
    assert.equal(retryAiCalls, 4);
  }

  // Verify solar-term transition days (`交节日`) match 100% between `resolveFallbackCalendarMonth` and `projectMonthlyFortuneFacts`
  for (const transitionIso of [
    '2025-02-03T01:00:00.000Z', // 2025-02-03 立春 (before astronomical instant)
    '2026-02-04T00:30:00.000Z', // 2026-02-04 立春
    '2026-11-07T01:00:00.000Z', // 2026-11-07 立冬
    '2027-01-05T01:00:00.000Z', // 2027-01-05 小寒 (2026-辛丑)
    '2027-02-04T01:00:00.000Z', // 2027-02-04 立春 (2027-壬寅)
    '2029-02-03T01:00:00.000Z', // 2029-02-03 立春 (2029-丙寅)
  ]) {
    const dt = new Date(transitionIso);
    const projected = projectMonthlyFortuneFacts({ profile: baseProfile, now: dt, locale: 'zh-Hans' });
    const fallbackCal = resolveFallbackCalendarMonth(dt);
    assert.equal(fallbackCal.liuyueKey, projected.liuyue_key, `Transition day parity failed on ${transitionIso}`);
    assert.equal(fallbackCal.yearGanZhi, projected.year_gan_zhi, `Transition year GanZhi parity failed on ${transitionIso}`);
  }

  // 4.7 Cross-Lichun January (`小寒 -> 立春`, e.g. 2027-01-15) profileless & expired-member parity (`2026-辛丑`)
  {
    const jan2027Now = new Date('2027-01-15T04:00:00.000Z');
    const janFacts = projectMonthlyFortuneFacts({
      profile: baseProfile,
      now: jan2027Now,
      locale: 'zh-Hans',
    });
    assert.equal(janFacts.liuyue_key, '2026-辛丑');

    const janReport = validateAndFinalizeMonthlyFortuneReport({
      raw: makeValidRawAiReportZh(janFacts, 'single'),
      facts: janFacts,
      relationshipStatus: 'single',
      locale: 'zh-Hans',
    });
    const janRowId = 'ff000000-0000-4000-8000-000000000099';
    stores.artifacts.rows.set(janRowId, {
      id: janRowId,
      user_id: USER_ID,
      profile_id: PROFILE_ID,
      liuyue_key: '2026-辛丑',
      input_hash: 'jan-2026-xinchou-hash-0001',
      source_locale: 'zh-Hans',
      status: 'ready',
      lease_token: null,
      lease_epoch: 1,
      attempt_count: 1,
      lease_expires_at: null,
      next_retry_at: null,
      last_error: null,
      facts_snapshot: null,
      report_content: janReport,
      prompt_version: 'monthly_fortune_prompt_v1',
      model_used: 'google/gemini-test',
      history_record_id: '77777777-7777-4777-8777-777777777799',
      created_at: jan2027Now.toISOString(),
      updated_at: jan2027Now.toISOString(),
      ready_at: jan2027Now.toISOString(),
    });

    const profilelessJanService = createMonthlyFortuneService({
      artifacts: stores.artifacts,
      renditions: stores.renditions,
      resolveProfile: async () => null,
      getUser: async () => null,
      getAccess: async () => makeAccess(false),
      allowSandbox: () => true,
      now: () => jan2027Now,
    });

    const janSummary = await profilelessJanService.getMonthlyFortuneSummary(USER_ID, {
      locale: 'zh-Hans',
    });
    assert.equal(janSummary.liuyue_key, '2026-辛丑');
    assert.equal(janSummary.eyebrow, '流月运书 · 丙午年辛丑月');

    // Expired/profileless POST in January finds the `2026-辛丑` READY row via `resolveFallbackCalendarMonth`!
    const janExpiredPost = await profilelessJanService.resolveMonthlyFortune(USER_ID, {
      locale: 'zh-Hans',
    });
    assert.equal(janExpiredPost.status, 'ready');
    assert.equal(janExpiredPost.liuyue_key, '2026-辛丑');
    assert.equal(janExpiredPost.artifact_id, janRowId);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 5. History Persistence & Build 15 (`archive_content`) + New iOS Compatibility
  // ───────────────────────────────────────────────────────────────────────────
  const origFindAnyByDedupe = historyRepository.findAnyByDedupeKey.bind(historyRepository);
  const origCreate = historyRepository.create.bind(historyRepository);
  const origListByUser = historyRepository.listByUser.bind(historyRepository);
  const origFindById = historyRepository.findById.bind(historyRepository);
  const origBaziFindById = baziProfileRepository.findById.bind(baziProfileRepository);

  let savedHistoryRecord: HistoryRecord | null = null;
  try {
    baziProfileRepository.findById = async () => baseProfile;
    historyRepository.findAnyByDedupeKey = async () => savedHistoryRecord;
    historyRepository.create = async (uid, input) => {
      savedHistoryRecord = {
        id: '77777777-7777-4777-8777-777777777777',
        user_id: uid,
        bazi_profile_id: input.bazi_profile_id,
        type: input.type,
        category: input.category,
        title: input.title,
        subtitle: input.subtitle,
        summary: input.summary,
        source_date: input.source_date,
        source_locale: input.source_locale,
        payload: input.payload,
        thumbnail_key: null,
        is_favorited: false,
        occurred_at: input.occurred_at || NOW.toISOString(),
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
        deleted_at: null,
        dedupe_key: input.dedupe_key,
      };
      return savedHistoryRecord;
    };
    historyRepository.listByUser = async () => ({
      items: savedHistoryRecord ? [savedHistoryRecord] : [],
      total: savedHistoryRecord ? 1 : 0,
    });
    historyRepository.findById = async () => savedHistoryRecord;

    const persisted = await persistReadyMonthlyFortuneHistory(latestReadyBeforeCap);
    assert.ok(persisted !== null);
    assert.equal(persisted!.type, 'analysis');
    assert.equal(persisted!.category, '流月运书');
    assert.equal(persisted!.title, latestReadyBeforeCap.report_content!.hero.headline);
    assert.equal(persisted!.summary, latestReadyBeforeCap.report_content!.hero.summary_hook);
    assert.equal(persisted!.source_date, latestReadyBeforeCap.report_content!.solar_term_start.date);
    assert.equal(persisted!.payload.source_type, 'monthly_fortune_v1');
    assert.deepEqual(persisted!.payload.archive_content.follow_ups, []);
    assert.equal(persisted!.payload.archive_content.kind, 'monthly_fortune_v1');
    assert.ok(persisted!.payload.archive_content.body.includes('第一卷'));
    assert.ok(persisted!.payload.archive_content.body.includes('第五卷'));

    const listed = await listHistoryRecords(USER_ID, { page: 1, page_size: 20 });
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].detail_preview.source_type, 'monthly_fortune_v1');
    assert.equal(
      listed.items[0].detail_preview.monthly_fortune_v1.liuyue_key,
      facts.liuyue_key,
    );

    const detail = await getHistoryRecord(USER_ID, persisted!.id);
    assert.equal(detail.payload.source_type, 'monthly_fortune_v1');
    assert.equal(detail.payload.monthly_fortune_v1.liuyue_key, facts.liuyue_key);
    assert.deepEqual(detail.payload.archive_content.follow_ups, []);
    assert.ok(detail.payload.archive_content.body.length > 500);
  } finally {
    historyRepository.findAnyByDedupeKey = origFindAnyByDedupe;
    historyRepository.create = origCreate;
    historyRepository.listByUser = origListByUser;
    historyRepository.findById = origFindById;
    baziProfileRepository.findById = origBaziFindById;
  }

  console.log(
    '✓ monthlyFortuneService.test.ts passed: SQL 039, input boundary, 9 gatekeepers, bilingual rendition, <=3 recalcs, membership gate, and Build 15 history compatibility verified!',
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
