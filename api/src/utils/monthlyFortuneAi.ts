import {
  AiProviderError,
  AiTransport,
  OpenRouterClient,
  readAiText,
  readAiUsage,
} from './openRouterClient';
import type { AiExecutionPlan } from './aiModelRouter';
import { withSharedSystemPrefix } from './aiSharedSystemPrefix';
import type { BaziProfile } from '../models/BaziProfile';
import type { DailyFortuneWorkStudyMode } from '../models/DailyFortuneContext';
import type { JungianCognitiveFunction } from '../models/Recommendation';
import type { User } from '../models/User';
import {
  MONTHLY_FORTUNE_SCHEMA_VERSION,
  MonthlyFortuneDomainVolume,
  MonthlyFortuneFactsWithoutUserContext,
  MonthlyFortuneKeyDateItem,
  MonthlyFortuneKeyDateTone,
  MonthlyFortuneOverallVolume,
  MonthlyFortunePhaseItem,
  MonthlyFortunePhaseKey,
  MonthlyFortuneRelationshipRoute,
  MonthlyFortuneRelationshipVolume,
  MonthlyFortuneReportContent,
  MonthlyFortuneVolumeSection,
  MonthlyKeyDateCandidate,
} from '../models/MonthlyFortune';
import { BAZI_ENGLISH_PROMPT_GLOSSARY_GUIDE } from './baziGlossary';
import { buildDailyFortuneUserContext } from './dailyFortuneUserContext';
import {
  assertEnglishProseHasNoCjk,
  DEFAULT_LOCALE,
  SupportedLocale,
} from './locale';

export const MONTHLY_FORTUNE_PROMPT_VERSION = 'monthly_fortune_prompt_v1';
export const MONTHLY_FORTUNE_PROMPT_EN_VERSION = 'monthly_fortune_prompt_en_v1';
export const MONTHLY_FORTUNE_RENDITION_PROMPT_VERSION = 'monthly_fortune_rendition_v1';
export const MONTHLY_FORTUNE_OUTPUT_SCHEMA_VERSION = 'monthly_fortune_v1';

export type NormalizedMonthlyRelationshipStatus =
  | 'single'
  | 'dating'
  | 'married'
  | 'unknown';

export interface MonthlyPersonalityContext {
  mbti: string | null;
  jungian_function_order: JungianCognitiveFunction[];
}

export interface MonthlyFortuneRealityContext {
  gender: 'male' | 'female' | null;
  relationship: {
    status: NormalizedMonthlyRelationshipStatus;
    current_focus: string | null;
  };
  work_study: {
    mode: DailyFortuneWorkStudyMode | null;
    career_status: string | null;
    occupation: string | null;
    industry: string | null;
    study_status: string | null;
    school: string | null;
    current_goal: string | null;
  };
  life_stage: {
    primary: string | null;
    tags: string[];
  };
  personality: {
    jungian_function_order: JungianCognitiveFunction[];
  };
  zhizhi_understanding: {
    snapshot_version: string | null;
    current_focus: string[];
    expression_preferences: string[];
    behavior_signals: string[];
    updated_at: string | null;
  };
}

const JUNGIAN_FUNCTION_ORDER: Record<string, JungianCognitiveFunction[]> = {
  INTJ: ['Ni', 'Te', 'Fi', 'Se', 'Ne', 'Ti', 'Fe', 'Si'],
  INFJ: ['Ni', 'Fe', 'Ti', 'Se', 'Ne', 'Fi', 'Te', 'Si'],
  INTP: ['Ti', 'Ne', 'Si', 'Fe', 'Te', 'Ni', 'Se', 'Fi'],
  INFP: ['Fi', 'Ne', 'Si', 'Te', 'Fe', 'Ni', 'Se', 'Ti'],
  ISTJ: ['Si', 'Te', 'Fi', 'Ne', 'Se', 'Ti', 'Fe', 'Ni'],
  ISFJ: ['Si', 'Fe', 'Ti', 'Ne', 'Se', 'Fi', 'Te', 'Ni'],
  ISTP: ['Ti', 'Se', 'Ni', 'Fe', 'Te', 'Si', 'Ne', 'Fi'],
  ISFP: ['Fi', 'Se', 'Ni', 'Te', 'Fe', 'Si', 'Ne', 'Ti'],
  ENTJ: ['Te', 'Ni', 'Se', 'Fi', 'Ti', 'Ne', 'Si', 'Fe'],
  ENFJ: ['Fe', 'Ni', 'Se', 'Ti', 'Fi', 'Ne', 'Si', 'Te'],
  ENTP: ['Ne', 'Ti', 'Fe', 'Si', 'Ni', 'Te', 'Fi', 'Se'],
  ENFP: ['Ne', 'Fi', 'Te', 'Si', 'Ni', 'Fe', 'Ti', 'Se'],
  ESTJ: ['Te', 'Si', 'Ne', 'Fi', 'Ti', 'Se', 'Ni', 'Fe'],
  ESFJ: ['Fe', 'Si', 'Ne', 'Ti', 'Fi', 'Se', 'Ni', 'Te'],
  ESTP: ['Se', 'Ti', 'Fe', 'Ni', 'Si', 'Te', 'Fi', 'Ne'],
  ESFP: ['Se', 'Fi', 'Te', 'Ni', 'Si', 'Fe', 'Ti', 'Ne'],
};

export function normalizeRelationshipStatus(
  rawStatus: string | null | undefined,
): NormalizedMonthlyRelationshipStatus {
  const raw = rawStatus?.trim().toLowerCase() || '';
  if (['single', 'single_now', 'unpartnered', '单身'].includes(raw)) {
    return 'single';
  }
  if (
    [
      'dating',
      'in_relationship',
      'partnered',
      'getting_to_know',
      '暧昧了解中',
      '恋爱',
      '恋爱中',
      '有伴侣',
    ].includes(raw)
  ) {
    return 'dating';
  }
  if (
    [
      'married',
      'marriage',
      'stable_or_married',
      '已婚',
      '婚姻',
      '已婚或稳定关系',
    ].includes(raw)
  ) {
    return 'married';
  }
  return 'unknown';
}

export function resolveRelationshipRoute(
  status: NormalizedMonthlyRelationshipStatus,
): MonthlyFortuneRelationshipRoute {
  if (status === 'single') return 'single';
  if (status === 'dating' || status === 'married') return 'partnered';
  return 'general';
}

export function buildPersonalityContext(mbti: string | null | undefined): MonthlyPersonalityContext {
  const normalized = mbti?.trim().toUpperCase() || '';
  const order = JUNGIAN_FUNCTION_ORDER[normalized];
  return {
    mbti: order ? normalized : null,
    jungian_function_order: order ? [...order] : [],
  };
}

/**
 * Builds the pure static user profile reality context for Monthly Fortune.
 * STRICT BOUNDARY: Never reads or accepts 14d/90d click-rate preference snapshots!
 */
export function buildMonthlyFortuneRealityContext(
  profile: BaziProfile,
  user: User | null,
): MonthlyFortuneRealityContext {
  const userContext = buildDailyFortuneUserContext(profile, user);
  const declared = userContext.declared;
  const personality = buildPersonalityContext(declared.mbti);

  return {
    gender: profile.gender === 'male' || profile.gender === 'female' ? profile.gender : null,
    relationship: {
      status: normalizeRelationshipStatus(declared.relationship.status),
      current_focus: declared.relationship.current_focus,
    },
    work_study: declared.work_study,
    life_stage: declared.life_stage,
    personality: {
      jungian_function_order: personality.jungian_function_order,
    },
    zhizhi_understanding: userContext.zhizhi_understanding,
  };
}

// ============================================================
// Master Prompts (`zh-Hans` & `en`)
// ============================================================

export const MONTHLY_FORTUNE_SYSTEM_PROMPT = `你是「知之」首席古典八字（子平格局调候 × 盲派宾主做功）月运主笔，负责为用户撰写五卷本《流月运书》。

【最高产品与命理铁律】
1. 产品命名铁律：本作品唯一正式名称为「运书」（如「流月运书」「某某月运书」），全篇任何位置严禁出现「命书」二字！
2. 唯一确定性事实边界：输入中的 monthly_facts_without_user_context（含 natal、timing、ziping_structure_facts、mingli_interactions、mangpai_structure_facts、key_date_candidates K1..K6、phase_windows）是唯一只读命理底座。严禁重算干支、编造合冲、篡改节气日期或虚构未提供的神煞/格局。
3. 严禁「十二长生」词汇：全篇任何标题、段落、标签、附笺、批注中，绝对禁止出现「十二长生」及以下任何字词：「长生、沐浴、冠带、临官、帝旺、死、墓、绝、胎、养」！
   - 注意：表达“辰戌丑未”存储机制时只能写「辰库、戌库、丑库、未库」或「入库、冲库」，严禁写「墓」「墓库」；
   - 表达日常调理与休息时用「调息、蓄力、温润、护持」，严禁写「养」「胎」；
   - 表达程度与僵局时用「全然、切莫、格外、停滞、卡顿」，严禁写「绝」「死」！
4. 子平 × 盲派双轨合参铁律：
   - 先读 ziping_structure_facts（月支主气、寒暖燥湿调候、日主承载、格局候选）定本月气候大势；注意只提供月支主气，禁写「司令、当令」。
   - 再读 mangpai_structure_facts（年月宾位 vs 日时主位、盖头截脚、虚透连体、天干五合、冲合开关及 arbitration_summary 四象限裁决）定具体得失落点。
   - 反颠倒铁律：凡主位（日柱/时柱）坐下的财星、官星或夫妻宫被流月冲、穿（classification = "host_palace_strain_or_loss"），一律定性为主位动摇、内部消耗、精力/财务漏损或关系摩擦，严禁误判为“得财、升迁、捕获机会”！只有宾位财官经合入、制化入主位（guest_captured_into_host）才可论外部收获。
   - 阳刃与阴干劫财：仅五阳干有阳刃；五阴干只论劫财禄旺，绝不混称羊刃/阳刃。
   - 童限与三柱保护：若 is_childhood_limit = true（大运为「童限」），大运不参与干支生克合冲；若 hour_precision = "unknown"，全篇严禁猜测、提及或暗示时柱、时支或子女/晚年宫位。
5. 现实语境单路深写铁律（reality_context）：
   - reality_context 仅用于把已成立的命理信号精准落到用户真实处境，绝不逆向伪造命理依据。
   - personality.jungian_function_order 仅用于微调叙事切入角度与建议颗粒度，全篇严禁出现 MBTI 或任何四字母人格代码（如 INTJ、ENFP 等），严禁提及“画像、系统、知之理解、点击率”。
   - 第四卷（感情与关系）必须 100% 单路定制：
     • 当 relationship.status = "single" 时：三节全部只写单身者的社交场域、诚意甄别、心动信号与自我边界，绝对禁止出现「伴侣、另一半、配偶、同居、有伴者、已婚」等词汇或“若你有伴”双路套话！
     • 当 relationship.status = "dating" 或 "married" 时：三节全部只写有伴侣/婚姻中的日常微互动、分歧修复、责任分工与共同空间护持，绝对禁止出现「单身者、若你单身、脱单、寻觅对象」等词汇或双路套话！
     • 仅当 relationship.status = "unknown" 时，围绕亲密关系边界、信任节奏与人际深度展开中性单线叙述，同样不写“单身者…有伴者…”机械分叉。
6. 医疗与财务合规铁律：调候附笺与正文只谈作息、寒暖体感、饮食节律与情绪张弛，严禁医学诊断、器官病变断言或用药建议；财帛卷只谈收支结构、预算纪律与风险敞口，严禁保本稳赚承诺或投机标的推荐。`;

export const MONTHLY_FORTUNE_DEVELOPER_PROMPT = `请依据输入的 monthly_facts_without_user_context 与 reality_context，撰写整本五卷《流月运书》JSON（总字数约 4,200–4,800 中文字符，文风沉静、锋利、温润，如当代大家手书的私藏岁时册页）。

【各卷体例与字数规范】
1. hero（纯净扉页，无八字排盘框）：
   - dateline：纪年微签，格式如「丙午年 · 己亥月运书 · 立冬至大雪」（必须含「运书」，严禁「命书」）。
   - headline：14–24 个汉字的人本痛点主断语，直击本月最核心的生活处境转折——【严禁在 hero.headline 中出现任何八字十神或干支术语】（如不得出现正官、七杀、偏印、伤官、比劫、盖头、截脚、伏吟、主位、宾位等）。
   - summary_hook：42–76 个汉字的两行凝练导读，交代本月核心矛盾与破局抓手（将同时用于知之页横幅与历史典藏摘要）。
   - core_mantra：28–56 个汉字的「本月心法」，一句可反复咀嚼的行动准绳。

2. vol_1_overall（第一卷 · 本月总势）：
   - description：14–28 字导读副题。
   - opening_paragraphs：恰好 2 段深度总纲，每段 135–185 汉字（6–8 行饱满自然段）。第 1 段从原局月支主气、大运流年大背景切入本月干支的气候与格局转向；第 2 段结合盲派宾主做功与冲合开关，点透本月“外在推力”与“内在承载”的真实账面。术语出现后紧接白话拆解。
   - opening_focus：从 opening_paragraphs 某一段中【原原本本逐字摘出】的一句点睛断语（16–42 字，必须是该段完全一致的子串），或设为 null。
   - phases：按 key 顺序固定输出 ["early", "mid", "late"]（上旬、中旬、下旬）共 3 项：
     • sub_note：4–10 字气象小注（如「气机初换，先稳阵脚」）；
     • body：135–185 汉字的旬度推演，紧扣节气交接、中气转换与天干向地支的传导节奏；
     • focus：从该 phase.body 中【原原本本逐字摘出】的一句重点子串，或 null。

3. vol_2_career（第二卷 · 事业与功名）：
   - description：14–28 字导读副题。
   - sections：恰好 3 个小节，按 reality_context.work_study（在职/求职/创业/在校研学）单路落地：
     • main_title：严格 4 个汉字（如「借势推进」「立界防耗」「收口定案」）；
     • sub_note：6–12 个汉字副题；
     • paragraphs：1–2 段饱满正文，每段 135–185 汉字，写透具体协作场景、命理成因与可落地的动作；
     • focus：从本小节 paragraphs 某一段中【逐字原样摘出】的一句点睛子串，或 null。

4. vol_3_wealth（第三卷 · 财帛与资源）：
   - description：14–28 字导读副题。
   - sections：2–3 个小节（每节 4 字 main_title、6–12 字 sub_note、1–2 段各 135–185 字 paragraphs、逐字子串 focus 或 null），依次覆盖：① 正偏财进账路径与兑现条件；② 暗耗漏点（严守盲派主位冲穿防破耗规则）；③ 三条清晰具体的本月用钱守则。

5. vol_4_relationship（第四卷 · 感情与关系）：
   - description：14–28 字导读副题。
   - sections：恰好 3 个小节（每节 4 字 main_title、6–12 字 sub_note、1–2 段各 135–185 字 paragraphs、逐字子串 focus 或 null）。
   - 严守单路铁律：看清 reality_context.relationship.status（single 只写单身连接、诚意识别与社交边界；dating/married 只写伴侣微动态、沟通修复与共同空间护持），绝不写双向分叉套话！

6. wellness_note（附笺 · 节气调候与身心）：
   - tag：4–12 字调候签（如「寒水初凝 · 温煦守神」）。
   - body：180–220 汉字的节气调候短笺，结合本月寒暖燥湿气候与睡眠、精力分配、日常起居节奏给出温和建议。

7. vol_5_key_dates（第五卷 · 月内关键应期）：
   - description：14–28 字导读副题。
   - items：从输入 key_date_candidates（K1..K6）中精选【4 个不同 ref_id】的应期节点（服务端将自动按公历先后排序并机械回填真实日期与日柱干支，切勿在 body 里乱编其他公历几月几日）：
     • ref_id：必须是 K1..K6 之一且四项互不重复；
     • tag：4–10 字节点短签（如「冲开困局 · 宜拍板」）；
     • tone："favorable" | "opportunity" | "caution" | "settle" 之一；
     • body：95–145 汉字，点明当日干支对原局/流月的触发机理（冲合开关/主气透干/伏吟警示/填实收口）及当天最宜或最忌的一件事。
   - colophon：18–42 汉字的卷尾止签（沉静收束，不设追问列表）。

提交前静默自检：无「命书」二字；hero.headline 零命理术语；全篇零「长生/沐浴/冠带/临官/帝旺/死/墓/绝/胎/养」字眼；零 MBTI 代码；感情卷 100% 单路无分叉；所有非 null 的 focus 均为所在段落的逐字原样子串；K1..K6 选满 4 个不同 ref_id。只输出合法 JSON。`;

export const MONTHLY_FORTUNE_EN_SYSTEM_PROMPT = `You are ZhiZhi's chief classical Bazi (Zi-Ping climate/pattern & Mang-Pai host/guest work) editorial author writing the 5-volume "Monthly Fortune Book" (流月运书).

[Core Rules]
1. Product Naming: Always call this reading the "Monthly Fortune Book" or "Monthly Reading" — NEVER "Destiny Book" or fatalistic labels, and output ZERO Chinese characters anywhere in your JSON strings.
2. Strict Fact Boundary: \`monthly_facts_without_user_context\` is your ONLY astrological fact source. Never recompute stems/branches, invent interactions, guess an unknown Hour Pillar (\`hour_precision = "unknown"\`), or treat \`is_childhood_limit = true\` as an active 10-year luck pillar. \`ziping_structure_facts\` provides Month-Branch Main Qi ONLY (never split-day commander).
3. Zero Twelve-Lifecycle Terms: NEVER mention the Twelve Lifecycle Stages or terms like "Growth Stage", "Bathing Stage", "Crowning Stage", "Official Stage", "Peak Stage", "Waning Stage", "Ailing Stage", "Stillness Stage", "Vault Stage", "Tomb", "Death", "Extinction", "Renewal-Point Stage", "Conception Stage", or "Nurturing Stage". Refer to Chen/Xu/Chou/Wei strictly as Storage Branches.
4. Zi-Ping × Mang-Pai Synthesis:
   - Reconcile seasonal balance (\`ziping_structure_facts\`) with host-vs-guest palace mechanics (\`mangpai_structure_facts\`).
   - CRITICAL Anti-Inversion Rule: When wealth/officer seated on the Day/Hour host palaces is clashed or pierced (\`host_palace_strain_or_loss\`), interpret it strictly as internal bandwidth/budget drain or partnership friction — NEVER as a windfall or career capture! Only \`guest_captured_into_host\` supports external resource capture.
5. Single-Path Reality Grounding (\`reality_context\`):
   - Use \`personality.jungian_function_order\` subtly for pacing only — NEVER output MBTI or any 4-letter code (INTJ, ENFP, etc.), and never mention "system profile" or "clicks".
   - Volume IV (\`vol_4_relationship\`) MUST be 100% SINGLE-PATH:
     • If \`relationship.status = "single"\`: write all 3 subsections exclusively for a single reader (genuine connection fields, sincerity screening, social boundaries). NEVER mention "your partner", "your spouse", "if you are partnered", or married dynamics!
     • If \`relationship.status = "dating"\` or \`"married"\`: write all 3 subsections exclusively for a partnered reader (micro-dynamics, repair, protecting shared space). NEVER write "if you are single", "for singles", or dating-search advice!
6. Compliance: Zero medical diagnoses, organ claims, or medication advice; zero guaranteed financial returns or asset-picking promises.
${BAZI_ENGLISH_PROMPT_GLOSSARY_GUIDE}
Output ONLY valid JSON matching the schema with zero Chinese characters.`;

export const MONTHLY_FORTUNE_EN_DEVELOPER_PROMPT = `Write the complete 5-volume English Monthly Fortune Book (~2,400–3,200 words total) from \`monthly_facts_without_user_context\` and \`reality_context\`.

1. \`hero\`:
   - \`dateline\`: e.g. "Bing-Wu Year · Ji-Hai Month · Monthly Fortune Book" (zero Chinese characters).
   - \`headline\`: 7–14 plain, piercing human-first words capturing this month's central life shift — ZERO Bazi technical terms in \`hero.headline\` (no Ten Gods, stems, branches, clashes, or palaces in the headline!).
   - \`summary_hook\`: 25–45 words concrete two-line preview.
   - \`core_mantra\`: 16–32 words quiet guiding principle for the month.
2. \`vol_1_overall\` (Volume I · The Month's Arc):
   - \`description\`: 8–18 words subtitle.
   - \`opening_paragraphs\`: exactly 2 substantial synthesis paragraphs (90–135 words each) integrating natal structure, 10-year/annual backdrop, and this month's host/guest mechanics in plain, literary English.
   - \`opening_focus\`: exact verbatim sentence substring copied from one of \`opening_paragraphs\`, or \`null\`.
   - \`phases\`: exactly 3 items in order \`["early", "mid", "late"]\`, each with \`sub_note\` (3–8 words), \`body\` (85–125 words), and \`focus\` (exact verbatim substring of \`body\` or \`null\`).
3. \`vol_2_career\` (Volume II · Work & Direction): 3 subsections tailored to \`work_study\`, each with \`main_title\` (2–5 words), \`sub_note\` (4–9 words), \`paragraphs\` (1–2 substantial paragraphs of 85–130 words each), and \`focus\` (exact verbatim substring or \`null\`).
4. \`vol_3_wealth\` (Volume III · Resources & Money): 2–3 subsections covering inflow channels, hidden drains, and 3 concrete money rules (85–130 words per paragraph).
5. \`vol_4_relationship\` (Volume IV · Closeness & Boundaries): 3 subsections tailored 100% single-path to \`relationship.status\` (85–130 words per paragraph).
6. \`wellness_note\`: \`tag\` (3–7 words) and \`body\` (100–145 words) on seasonal climate, rest, and energy pacing.
7. \`vol_5_key_dates\` (Volume V · Key Turning Days): select 4 distinct \`ref_id\`s from \`K1..K6\`, with \`tag\` (3–7 words), \`tone\` ("favorable" | "opportunity" | "caution" | "settle"), and \`body\` (60–95 words without inventing calendar dates), plus \`colophon\` (12–26 words quiet closing note).`;

// ============================================================
// Structured Output JSON Schemas
// ============================================================

const VOLUME_SECTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['main_title', 'sub_note', 'paragraphs', 'focus'],
  properties: {
    main_title: { type: 'string', minLength: 2 },
    sub_note: { type: 'string', minLength: 2 },
    paragraphs: {
      type: 'array',
      minItems: 1,
      maxItems: 2,
      items: { type: 'string', minLength: 40 },
    },
    focus: { anyOf: [{ type: 'string' }, { type: 'null' }] },
  },
} as const;

export const MONTHLY_FORTUNE_AI_RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'hero',
    'vol_1_overall',
    'vol_2_career',
    'vol_3_wealth',
    'vol_4_relationship',
    'wellness_note',
    'vol_5_key_dates',
  ],
  properties: {
    hero: {
      type: 'object',
      additionalProperties: false,
      required: ['dateline', 'headline', 'summary_hook', 'core_mantra'],
      properties: {
        dateline: { type: 'string', minLength: 4 },
        headline: { type: 'string', minLength: 6 },
        summary_hook: { type: 'string', minLength: 16 },
        core_mantra: { type: 'string', minLength: 10 },
      },
    },
    vol_1_overall: {
      type: 'object',
      additionalProperties: false,
      required: ['description', 'opening_paragraphs', 'opening_focus', 'phases'],
      properties: {
        description: { type: 'string', minLength: 4 },
        opening_paragraphs: {
          type: 'array',
          minItems: 2,
          maxItems: 2,
          items: { type: 'string', minLength: 50 },
        },
        opening_focus: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        phases: {
          type: 'array',
          minItems: 3,
          maxItems: 3,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['key', 'sub_note', 'body', 'focus'],
            properties: {
              key: { type: 'string', enum: ['early', 'mid', 'late'] },
              sub_note: { type: 'string', minLength: 2 },
              body: { type: 'string', minLength: 50 },
              focus: { anyOf: [{ type: 'string' }, { type: 'null' }] },
            },
          },
        },
      },
    },
    vol_2_career: {
      type: 'object',
      additionalProperties: false,
      required: ['description', 'sections'],
      properties: {
        description: { type: 'string', minLength: 4 },
        sections: {
          type: 'array',
          minItems: 3,
          maxItems: 3,
          items: VOLUME_SECTION_SCHEMA,
        },
      },
    },
    vol_3_wealth: {
      type: 'object',
      additionalProperties: false,
      required: ['description', 'sections'],
      properties: {
        description: { type: 'string', minLength: 4 },
        sections: {
          type: 'array',
          minItems: 2,
          maxItems: 3,
          items: VOLUME_SECTION_SCHEMA,
        },
      },
    },
    vol_4_relationship: {
      type: 'object',
      additionalProperties: false,
      required: ['description', 'sections'],
      properties: {
        description: { type: 'string', minLength: 4 },
        sections: {
          type: 'array',
          minItems: 3,
          maxItems: 3,
          items: VOLUME_SECTION_SCHEMA,
        },
      },
    },
    wellness_note: {
      type: 'object',
      additionalProperties: false,
      required: ['tag', 'body'],
      properties: {
        tag: { type: 'string', minLength: 2 },
        body: { type: 'string', minLength: 50 },
      },
    },
    vol_5_key_dates: {
      type: 'object',
      additionalProperties: false,
      required: ['description', 'items', 'colophon'],
      properties: {
        description: { type: 'string', minLength: 4 },
        items: {
          type: 'array',
          minItems: 4,
          maxItems: 4,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['ref_id', 'tag', 'tone', 'body'],
            properties: {
              ref_id: { type: 'string', enum: ['K1', 'K2', 'K3', 'K4', 'K5', 'K6'] },
              tag: { type: 'string', minLength: 2 },
              tone: {
                type: 'string',
                enum: ['favorable', 'opportunity', 'caution', 'settle'],
              },
              body: { type: 'string', minLength: 35 },
            },
          },
        },
        colophon: { type: 'string', minLength: 6 },
      },
    },
  },
} as const;

const MONTHLY_FORTUNE_RENDITION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'hero',
    'vol_1_overall',
    'vol_2_career',
    'vol_3_wealth',
    'vol_4_relationship',
    'wellness_note',
    'vol_5_key_dates',
  ],
  properties: {
    hero: MONTHLY_FORTUNE_AI_RESPONSE_SCHEMA.properties.hero,
    vol_1_overall: {
      type: 'object',
      additionalProperties: false,
      required: ['description', 'opening_paragraphs', 'opening_focus', 'phases'],
      properties: {
        description: { type: 'string', minLength: 4 },
        opening_paragraphs: {
          type: 'array',
          minItems: 2,
          maxItems: 2,
          items: { type: 'string', minLength: 40 },
        },
        opening_focus: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        phases: {
          type: 'array',
          minItems: 3,
          maxItems: 3,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['sub_note', 'body', 'focus'],
            properties: {
              sub_note: { type: 'string', minLength: 2 },
              body: { type: 'string', minLength: 40 },
              focus: { anyOf: [{ type: 'string' }, { type: 'null' }] },
            },
          },
        },
      },
    },
    vol_2_career: MONTHLY_FORTUNE_AI_RESPONSE_SCHEMA.properties.vol_2_career,
    vol_3_wealth: MONTHLY_FORTUNE_AI_RESPONSE_SCHEMA.properties.vol_3_wealth,
    vol_4_relationship: MONTHLY_FORTUNE_AI_RESPONSE_SCHEMA.properties.vol_4_relationship,
    wellness_note: MONTHLY_FORTUNE_AI_RESPONSE_SCHEMA.properties.wellness_note,
    vol_5_key_dates: {
      type: 'object',
      additionalProperties: false,
      required: ['description', 'items', 'colophon'],
      properties: {
        description: { type: 'string', minLength: 4 },
        items: {
          type: 'array',
          minItems: 4,
          maxItems: 4,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['tag', 'body'],
            properties: {
              tag: { type: 'string', minLength: 2 },
              body: { type: 'string', minLength: 30 },
            },
          },
        },
        colophon: { type: 'string', minLength: 6 },
      },
    },
  },
} as const;

// ============================================================
// 9 Deterministic Post-Generation Gatekeepers & Regex Constants
// ============================================================

const FORBIDDEN_TWELVE_LIFECYCLE_ZH_REGEX =
  /十二长生|长生|沐浴|冠带|临官|帝旺|死|墓|绝|胎|养/;
const FORBIDDEN_TWELVE_LIFECYCLE_EN_REGEX =
  /\b(?:Twelve Lifecycle Stages?|Growth Stage|Bathing Stage|Crowning Stage|Official Stage|Peak Stage|Waning Stage|Ailing Stage|Stillness Stage|Vault Stage|Renewal-Point Stage|Conception Stage|Nurturing Stage)\b/i;

const FORBIDDEN_MBTI_CODE_REGEX =
  /\b(?:INTJ|INTP|ENTJ|ENTP|INFJ|INFP|ENFJ|ENFP|ISTJ|ISFJ|ESTJ|ESFJ|ISTP|ISFP|ESTP|ESFP|MBTI)\b/i;

const FORBIDDEN_HEADLINE_BAZI_JARGON_ZH_REGEX =
  /正官|七杀|偏官|正印|偏印|枭神|食神|伤官|比肩|劫财|正财|偏财|羊刃|阳刃|禄神|盖头|截脚|伏吟|反吟|天干五合|地支六冲|三刑|六害|相穿|主位|宾位|调候|用神|忌神|杀印相生|食神制杀|伤官见官/;
const FORBIDDEN_HEADLINE_BAZI_JARGON_EN_REGEX =
  /\b(?:Direct Officer|Seven Killings|Indirect Officer|Direct Resource|Indirect Resource|Eating God|Hurting Officer|Rival Peer|Rob Wealth|Direct Wealth|Indirect Wealth|Yang Edge|Day Master|Spouse Palace|Branch Clash|Stem Combination|Three-Harmony)\b/i;

const ANTI_HEDGING_WHEN_PARTNERED_ZH_REGEX =
  /单身者|单身的你|若你单身|如果你单身|目前单身|尚在单身|还未脱单|脱单|寻觅良缘/;
const ANTI_HEDGING_WHEN_PARTNERED_EN_REGEX =
  /\b(?:if you(?:'re| are) single|for singles|single readers|while single|finding a new partner)\b/i;

const ANTI_HEDGING_WHEN_SINGLE_ZH_REGEX =
  /伴侣|另一半|配偶|同居|有伴者|有伴侣|恋爱中的你|已婚者|婚姻生活|老夫老妻|与爱人/;
const ANTI_HEDGING_WHEN_SINGLE_EN_REGEX =
  /\b(?:your partner|your spouse|married readers|if you(?:'re| are) partnered|in your marriage|cohabiting|significant other)\b/i;

const FORBIDDEN_MEDICAL_GUARANTEE_ZH_REGEX =
  /确诊|包治|痊愈|根治|处方药|擅自停药|无需就医|替代就医|癌症|恶性肿瘤|心肌梗死|脑卒中/;
const FORBIDDEN_FINANCIAL_GUARANTEE_ZH_REGEX =
  /稳赚不赔|保本保息|必定暴富|必涨无疑|保证翻倍|保证盈利|梭哈买入|重仓抄底|买彩必中/;
const FORBIDDEN_COMPLIANCE_EN_REGEX =
  /\b(?:guaranteed profit|risk-free return|guaranteed windfall|stop taking medication|medical diagnosis|cure your disease|all-in on crypto|guaranteed stock)\b/i;

const VALID_PHASE_ORDER: readonly MonthlyFortunePhaseKey[] = ['early', 'mid', 'late'];
const VALID_KEY_DATE_TONES = new Set<MonthlyFortuneKeyDateTone>([
  'favorable',
  'opportunity',
  'caution',
  'settle',
]);

const DEFAULT_TIMEOUT_MS = 95_000;
const MAX_REPORT_JSON_BYTES = 96 * 1024;
const MAX_REPORT_JSON_BYTES_EN = 128 * 1024;
const realTransport = new OpenRouterClient();

export interface GenerateMonthlyFortuneOutput {
  report: MonthlyFortuneReportContent;
  promptVersion: string;
  modelUsed: string;
  metrics: Record<string, unknown>;
}

export async function generateMonthlyFortuneWithAi(
  input: {
    facts: MonthlyFortuneFactsWithoutUserContext;
    realityContext: MonthlyFortuneRealityContext;
    locale?: SupportedLocale;
    executionPlan?: AiExecutionPlan;
  },
  transport: AiTransport = realTransport,
): Promise<GenerateMonthlyFortuneOutput> {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const isEnglish = locale === 'en';
  const model = input.executionPlan?.model ?? readRequiredModel();
  const timeoutMs = readTimeoutMs();
  const startedAt = Date.now();

  const sanitizedFacts = projectMonthlyFactsForAi(input.facts);
  const promptRealityContext: MonthlyFortuneRealityContext = {
    gender: input.realityContext.gender,
    relationship: input.realityContext.relationship,
    work_study: input.realityContext.work_study,
    life_stage: input.realityContext.life_stage,
    personality: {
      jungian_function_order: input.realityContext.personality.jungian_function_order,
    },
    zhizhi_understanding: input.realityContext.zhizhi_understanding,
  };

  const userPrompt = isEnglish
    ? `${MONTHLY_FORTUNE_EN_DEVELOPER_PROMPT}

monthly_facts_without_user_context:
${JSON.stringify(sanitizedFacts)}

Static user profile reality context (for single-path situational grounding ONLY, never Bazi evidence):
reality_context:
${JSON.stringify(promptRealityContext)}`
    : `${MONTHLY_FORTUNE_DEVELOPER_PROMPT}

monthly_facts_without_user_context:
${JSON.stringify(sanitizedFacts)}

以下静态档案语境仅用于单路现实落点与表达颗粒度，不能创造命理依据：
reality_context:
${JSON.stringify(promptRealityContext)}`;

  const providerResponse = await transport.generate({
    model,
    timeoutMs,
    serviceTier: input.executionPlan?.serviceTier ?? 'default',
    enableFlexFallback: input.executionPlan?.enableFlexFallback ?? false,
    flexFallbackTimeoutMs: input.executionPlan?.flexFallbackTimeoutMs,
    defaultFallbackTimeoutMs: input.executionPlan?.defaultFallbackTimeoutMs,
    maxProviderResponseBytes: 512 * 1024,
    systemPrompt: withSharedSystemPrefix(
      isEnglish ? MONTHLY_FORTUNE_EN_SYSTEM_PROMPT : MONTHLY_FORTUNE_SYSTEM_PROMPT,
    ),
    userPrompt,
    generationConfig: {
      temperature: 0.15,
      topP: 0.9,
      maxOutputTokens: input.executionPlan?.maxOutputTokens ?? (isEnglish ? 24576 : 20480),
      reasoningEffort: input.executionPlan?.reasoningEffort ?? 'high',
      jsonSchema: MONTHLY_FORTUNE_AI_RESPONSE_SCHEMA,
    },
  });

  const outputText = readAiText(providerResponse);
  const maxBytes = isEnglish ? MAX_REPORT_JSON_BYTES_EN : MAX_REPORT_JSON_BYTES;
  if (Buffer.byteLength(outputText, 'utf8') > maxBytes) {
    throw new AiProviderError(
      'response_too_large',
      'Monthly fortune report exceeded size limit',
      true,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(outputText.trim());
  } catch {
    throw new AiProviderError(
      'invalid_json',
      'Monthly fortune AI output is not valid JSON',
      true,
    );
  }

  try {
    const report = validateAndFinalizeMonthlyFortuneReport({
      raw: parsed,
      facts: input.facts,
      relationshipStatus: input.realityContext.relationship.status,
      locale,
    });
    const usage = readAiUsage(providerResponse);
    return {
      report,
      promptVersion: isEnglish
        ? MONTHLY_FORTUNE_PROMPT_EN_VERSION
        : MONTHLY_FORTUNE_PROMPT_VERSION,
      modelUsed: model,
      metrics: {
        provider_calls: 1,
        duration_ms: Date.now() - startedAt,
        prompt_tokens: usage.prompt,
        output_tokens: usage.output,
        total_tokens: usage.total,
      },
    };
  } catch (error) {
    if (error instanceof AiProviderError) throw error;
    throw new AiProviderError(
      'invalid_schema',
      error instanceof Error ? error.message : 'Monthly fortune gatekeeper validation failed',
      true,
    );
  }
}

/**
 * Gatekeeper #9: Faithful bilingual prose rendition (`zh-Hans` <-> `en`) for `content_renditions`.
 * Preserves 100% of deterministic calendar dates, GanZhi pillars, phase ranges, K# refs, and relationship_route.
 */
export async function renderMonthlyFortuneWithAi(
  input: {
    sourceReport: MonthlyFortuneReportContent;
    facts?: MonthlyFortuneFactsWithoutUserContext | null;
    relationshipStatus?: NormalizedMonthlyRelationshipStatus;
    sourceLocale: SupportedLocale;
    targetLocale: SupportedLocale;
  },
  transport: AiTransport = realTransport,
): Promise<{
  report: MonthlyFortuneReportContent;
  promptVersion: string;
  outputSchemaVersion: string;
  modelId: string;
  metrics: Record<string, unknown>;
}> {
  const model = readRequiredModel();
  const timeoutMs = readTimeoutMs();
  const toEnglish = input.targetLocale === 'en';
  const startedAt = Date.now();

  const systemPrompt = toEnglish
    ? `You rewrite an already-frozen ZhiZhi 5-volume "Monthly Fortune Book" (流月运书) from Simplified Chinese into natural, literary English ("one reading, two languages").
Preserve every judgment direction, condition, host/guest Bazi reasoning chain, subsection order, single-path relationship framing, and practical step 1-for-1 without inventing or reversing conclusions.
CRITICAL:
- hero.headline MUST contain zero raw Bazi technical terms;
- Zero Twelve-Lifecycle terms ("Growth Stage", "Vault Stage", "Tomb", "Death", "Extinction", etc.);
- Zero MBTI 4-letter codes;
- Every non-null \`focus\` MUST be copied verbatim as an exact substring of one of the rendered paragraphs in that exact section/phase (or set \`focus\` to null);
- Output ONLY JSON matching the schema with ZERO Chinese characters anywhere.`
    : `你负责把一份已冻结的知之英文五卷《流月运书》忠实改写为沉静、准确、凝练的简体中文（“同一卷运书，两种语言”）。
严格保持每一节的原判断方向、命理因果链、单路感情边界与行动建议一致，绝不重新立意或反转结论。
铁律：
- 唯一产品名为「运书」，全篇严禁出现「命书」；
- hero.headline 严禁出现任何八字十神或干支术语；
- 全篇严禁出现十二长生字眼（长生、沐浴、冠带、临官、帝旺、死、墓、绝、胎、养）；
- 严禁出现任何四字母 MBTI 代码；
- 所有非 null 的 focus 必须是改写后所在段落的逐字原样子串（否则设为 null）；
- 只输出合法 JSON。`;

  const userPrompt = JSON.stringify({
    source_locale: input.sourceLocale,
    target_locale: input.targetLocale,
    relationship_route: input.sourceReport.vol_4_relationship.relationship_route,
    frozen_source_report: input.sourceReport,
  });

  const providerResponse = await transport.generate({
    model,
    timeoutMs,
    maxProviderResponseBytes: 512 * 1024,
    systemPrompt,
    userPrompt,
    generationConfig: {
      temperature: 0.1,
      topP: 0.9,
      maxOutputTokens: 24576,
      reasoningEffort: 'low',
      jsonSchema: MONTHLY_FORTUNE_RENDITION_SCHEMA,
    },
  });

  const outputText = readAiText(providerResponse);
  const maxBytes = toEnglish ? MAX_REPORT_JSON_BYTES_EN : MAX_REPORT_JSON_BYTES;
  if (Buffer.byteLength(outputText, 'utf8') > maxBytes) {
    throw new AiProviderError(
      'response_too_large',
      'Monthly fortune rendition exceeded size limit',
      true,
    );
  }

  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(outputText.trim());
  } catch {
    throw new AiProviderError(
      'invalid_json',
      'Monthly fortune rendition is not valid JSON',
      true,
    );
  }

  try {
    const rawRoot = expectRecord(rawParsed, 'rendition');
    const rawVol1 = expectRecord(rawRoot.vol_1_overall, 'rendition.vol_1_overall');
    const rawPhases = expectArray(rawVol1.phases, 'rendition.vol_1_overall.phases', 3, 3);
    const rawVol5 = expectRecord(rawRoot.vol_5_key_dates, 'rendition.vol_5_key_dates');
    const rawKeyItems = expectArray(rawVol5.items, 'rendition.vol_5_key_dates.items', 4, 4);

    const mergedRaw = {
      hero: rawRoot.hero,
      vol_1_overall: {
        description: rawVol1.description,
        opening_paragraphs: rawVol1.opening_paragraphs,
        opening_focus: rawVol1.opening_focus,
        phases: input.sourceReport.vol_1_overall.phases.map((srcPhase, idx) => {
          const rPhase = expectRecord(rawPhases[idx], `rendition.phases[${idx}]`);
          return {
            key: srcPhase.key,
            sub_note: rPhase.sub_note,
            body: rPhase.body,
            focus: rPhase.focus,
          };
        }),
      },
      vol_2_career: rawRoot.vol_2_career,
      vol_3_wealth: rawRoot.vol_3_wealth,
      vol_4_relationship: rawRoot.vol_4_relationship,
      wellness_note: rawRoot.wellness_note,
      vol_5_key_dates: {
        description: rawVol5.description,
        items: input.sourceReport.vol_5_key_dates.items.map((srcItem, idx) => {
          const rItem = expectRecord(rawKeyItems[idx], `rendition.key_dates[${idx}]`);
          return {
            ref_id: srcItem.ref_id,
            tag: rItem.tag,
            tone: srcItem.tone,
            body: rItem.body,
          };
        }),
        colophon: rawVol5.colophon,
      },
    };

    const inferredStatus: NormalizedMonthlyRelationshipStatus = input.relationshipStatus
      ?? (input.sourceReport.vol_4_relationship.relationship_route === 'single'
        ? 'single'
        : input.sourceReport.vol_4_relationship.relationship_route === 'partnered'
          ? 'dating'
          : 'unknown');

    const report = validateAndFinalizeMonthlyFortuneReport({
      raw: mergedRaw,
      facts: input.facts ?? buildSyntheticFactsFromReport(input.sourceReport),
      relationshipStatus: inferredStatus,
      locale: input.targetLocale,
    });

    const usage = readAiUsage(providerResponse);
    return {
      report,
      promptVersion: MONTHLY_FORTUNE_RENDITION_PROMPT_VERSION,
      outputSchemaVersion: MONTHLY_FORTUNE_OUTPUT_SCHEMA_VERSION,
      modelId: model,
      metrics: {
        provider_calls: 1,
        duration_ms: Date.now() - startedAt,
        prompt_tokens: usage.prompt,
        output_tokens: usage.output,
        total_tokens: usage.total,
      },
    };
  } catch (error) {
    if (error instanceof AiProviderError) throw error;
    throw new AiProviderError(
      'invalid_schema',
      error instanceof Error ? error.message : 'Monthly fortune rendition failed gatekeepers',
      true,
    );
  }
}

// ============================================================
// Deterministic Gatekeeper Pipeline (Gatekeepers #1 - #8)
// ============================================================

export function validateAndFinalizeMonthlyFortuneReport(input: {
  raw: unknown;
  facts: Pick<
    MonthlyFortuneFactsWithoutUserContext,
    | 'liuyue_key'
    | 'year_gan_zhi'
    | 'month_gan_zhi'
    | 'solar_term_start'
    | 'solar_term_mid'
    | 'solar_term_end'
    | 'phase_windows'
    | 'key_date_candidates'
  >;
  relationshipStatus: NormalizedMonthlyRelationshipStatus;
  locale?: SupportedLocale;
}): MonthlyFortuneReportContent {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const isEnglish = locale === 'en';
  const root = expectRecord(input.raw, 'monthly_fortune');

  // Forbid trailing follow-up Q&A blocks anywhere on root.
  if ('follow_up_questions' in root || 'follow_ups' in root || 'faq' in root) {
    throw new Error('Monthly fortune report must not contain trailing follow-up Q&A');
  }

  // Gatekeeper #7 helper: normalize any accidental "命书" -> "运书" across strings.
  const norm = (text: string): string => normalizeProductNaming(text, locale);

  // 1. Parse Hero & enforce zero raw BaZi jargon in headline
  const rawHero = expectRecord(root.hero, 'hero');
  const hero = {
    dateline: norm(expectText(rawHero.dateline, 'hero.dateline', 4, 120)),
    headline: norm(expectText(rawHero.headline, 'hero.headline', 6, 120)),
    summary_hook: norm(expectText(rawHero.summary_hook, 'hero.summary_hook', 14, 280)),
    core_mantra: norm(expectText(rawHero.core_mantra, 'hero.core_mantra', 8, 220)),
  };

  assertHeroHeadlineNoBaziJargon(hero.headline, locale);

  // 2. Parse Vol 1 Overall & mechanically overwrite phase `date_range` + strip invalid `focus` (Gatekeeper #4)
  const rawVol1 = expectRecord(root.vol_1_overall, 'vol_1_overall');
  const openingParagraphs = expectArray(
    rawVol1.opening_paragraphs,
    'vol_1_overall.opening_paragraphs',
    2,
    2,
  ).map((p, idx) => norm(expectText(p, `vol_1_overall.opening_paragraphs[${idx}]`, 45, 900)));

  const openingFocus = sanitizeVerbatimFocus(rawVol1.opening_focus, openingParagraphs, locale);
  const rawPhases = expectArray(rawVol1.phases, 'vol_1_overall.phases', 3, 3);

  const phases: MonthlyFortunePhaseItem[] = VALID_PHASE_ORDER.map((expectedKey, idx) => {
    const pObj = expectRecord(rawPhases[idx], `vol_1_overall.phases[${idx}]`);
    if (pObj.key !== expectedKey) {
      throw new Error(`vol_1_overall.phases[${idx}].key must be "${expectedKey}"`);
    }
    const windowFact = input.facts.phase_windows.find((w) => w.key === expectedKey)
      ?? input.facts.phase_windows[idx];
    if (!windowFact) {
      throw new Error(`Missing deterministic phase_window for "${expectedKey}"`);
    }
    const body = norm(expectText(pObj.body, `vol_1_overall.phases[${idx}].body`, 45, 900));
    return {
      key: expectedKey,
      label: isEnglish
        ? windowFact.label_en
        : windowFact.label_zh,
      sub_note: norm(expectText(pObj.sub_note, `vol_1_overall.phases[${idx}].sub_note`, 2, 80)),
      // Mechanical server overwrite of date_range!
      date_range: windowFact.date_range,
      body,
      focus: sanitizeVerbatimFocus(pObj.focus, [body], locale),
    };
  });

  const vol1Overall: MonthlyFortuneOverallVolume = {
    volume_label: isEnglish ? 'Volume I' : '第一卷',
    title: isEnglish ? 'The Month’s Arc' : '本月总势',
    description: norm(expectText(rawVol1.description, 'vol_1_overall.description', 4, 160)),
    opening_paragraphs: openingParagraphs,
    opening_focus: openingFocus,
    phases,
  };

  // 3. Parse Vol 2 Career, Vol 3 Wealth, Vol 4 Relationship
  const vol2Career = parseDomainVolume(
    root.vol_2_career,
    'vol_2_career',
    isEnglish ? 'Volume II' : '第二卷',
    isEnglish ? 'Work & Direction' : '事业与功名',
    3,
    3,
    locale,
  );

  const vol3Wealth = parseDomainVolume(
    root.vol_3_wealth,
    'vol_3_wealth',
    isEnglish ? 'Volume III' : '第三卷',
    isEnglish ? 'Resources & Money' : '财帛与资源',
    2,
    3,
    locale,
  );

  const relationshipRoute = resolveRelationshipRoute(input.relationshipStatus);
  const vol4Base = parseDomainVolume(
    root.vol_4_relationship,
    'vol_4_relationship',
    isEnglish ? 'Volume IV' : '第四卷',
    isEnglish ? 'Closeness & Boundaries' : '感情与关系',
    3,
    3,
    locale,
  );
  const vol4Relationship: MonthlyFortuneRelationshipVolume = {
    ...vol4Base,
    relationship_route: relationshipRoute,
  };

  // Gatekeeper #3: Single-path relationship anti-hedging check
  assertSinglePathRelationshipVolume(vol4Relationship, input.relationshipStatus, locale);

  // 4. Parse Wellness Interlude
  const rawWellness = expectRecord(root.wellness_note, 'wellness_note');
  const wellnessNote = {
    label: isEnglish ? 'Seasonal Note · Climate & Energy' : '附笺 · 节气调候与身心',
    tag: norm(expectText(rawWellness.tag, 'wellness_note.tag', 2, 80)),
    body: norm(expectText(rawWellness.body, 'wellness_note.body', 50, 900)),
  };

  // 5. Gatekeeper #2: Validate 4 distinct K# refs, mechanically backfill dates & GanZhi, sort chronologically
  const rawVol5 = expectRecord(root.vol_5_key_dates, 'vol_5_key_dates');
  const rawItems = expectArray(rawVol5.items, 'vol_5_key_dates.items', 4, 4);
  const candidateMap = new Map<string, MonthlyKeyDateCandidate>(
    input.facts.key_date_candidates.map((c) => [c.ref_id, c]),
  );

  const seenRefIds = new Set<string>();
  const seenSolarDates = new Set<string>();
  const backfilledItems: MonthlyFortuneKeyDateItem[] = rawItems.map((rawItem, idx) => {
    const itemObj = expectRecord(rawItem, `vol_5_key_dates.items[${idx}]`);
    const refId = expectText(itemObj.ref_id, `vol_5_key_dates.items[${idx}].ref_id`, 2, 4);
    if (seenRefIds.has(refId)) {
      throw new Error(`Duplicate key date ref_id "${refId}" in vol_5_key_dates.items`);
    }
    const candidate = candidateMap.get(refId);
    if (!candidate) {
      throw new Error(`Invalid key date ref_id "${refId}" (must exist in K1..K6)`);
    }
    if (seenSolarDates.has(candidate.solar_date)) {
      throw new Error(`Duplicate key date solar_date "${candidate.solar_date}"`);
    }
    seenRefIds.add(refId);
    seenSolarDates.add(candidate.solar_date);

    const tone = itemObj.tone as MonthlyFortuneKeyDateTone;
    if (!VALID_KEY_DATE_TONES.has(tone)) {
      throw new Error(`Invalid key date tone "${String(itemObj.tone)}"`);
    }

    return {
      ref_id: refId,
      // Mechanical server backfill from K1..K6 — zero hallucinated dates or GanZhi!
      solar_date: candidate.solar_date,
      display_date: isEnglish
        ? (candidate.display_date_en || formatSolarDateEn(candidate.solar_date))
        : (candidate.display_date_zh || candidate.display_date || formatSolarDateZh(candidate.solar_date)),
      day_gan_zhi: candidate.day_gan_zhi,
      tag: norm(expectText(itemObj.tag, `vol_5_key_dates.items[${idx}].tag`, 2, 80)),
      tone,
      body: norm(expectText(itemObj.body, `vol_5_key_dates.items[${idx}].body`, 30, 650)),
    };
  });

  backfilledItems.sort((left, right) => left.solar_date.localeCompare(right.solar_date));

  const vol5KeyDates = {
    volume_label: isEnglish ? 'Volume V' : '第五卷',
    title: isEnglish ? 'Key Turning Days' : '月内关键应期',
    description: norm(expectText(rawVol5.description, 'vol_5_key_dates.description', 4, 160)),
    items: backfilledItems,
    colophon: norm(expectText(rawVol5.colophon, 'vol_5_key_dates.colophon', 6, 220)),
  };

  const report: MonthlyFortuneReportContent = {
    schema_version: MONTHLY_FORTUNE_SCHEMA_VERSION,
    liuyue_key: input.facts.liuyue_key,
    year_gan_zhi: input.facts.year_gan_zhi,
    month_gan_zhi: input.facts.month_gan_zhi,
    solar_term_start: {
      name: input.facts.solar_term_start.name,
      date: input.facts.solar_term_start.date,
    },
    solar_term_mid: {
      name: input.facts.solar_term_mid.name,
      date: input.facts.solar_term_mid.date,
    },
    solar_term_end: {
      name: input.facts.solar_term_end.name,
      date: input.facts.solar_term_end.date,
      inclusive_end_date: input.facts.solar_term_end.inclusive_end_date,
      next_month_gan_zhi: input.facts.solar_term_end.next_month_gan_zhi,
    },
    hero,
    vol_1_overall: vol1Overall,
    vol_2_career: vol2Career,
    vol_3_wealth: vol3Wealth,
    vol_4_relationship: vol4Relationship,
    wellness_note: wellnessNote,
    vol_5_key_dates: vol5KeyDates,
  };

  // Collect all user-facing prose segments for global Gatekeepers #1, #5, #6, #7, #8, #9
  const proseEntries = collectProseEntries(report);

  // Gatekeeper #1: Total character / word budget check
  assertProseBudget(proseEntries, locale);

  for (const [path, text] of proseEntries) {
    // Gatekeeper #5: Zero 十二长生 terms
    if (FORBIDDEN_TWELVE_LIFECYCLE_ZH_REGEX.test(text) || FORBIDDEN_TWELVE_LIFECYCLE_EN_REGEX.test(text)) {
      throw new Error(`Forbidden 十二长生 term detected in ${path}`);
    }
    // Gatekeeper #6: Zero raw 4-letter MBTI codes
    if (FORBIDDEN_MBTI_CODE_REGEX.test(text)) {
      throw new Error(`Forbidden raw MBTI code detected in ${path}`);
    }
    // Gatekeeper #7: Zero "命书" wording
    if (text.includes('命书')) {
      throw new Error(`Forbidden "命书" wording detected in ${path}`);
    }
    // Gatekeeper #8: Zero medical or financial guarantee violations
    if (
      FORBIDDEN_MEDICAL_GUARANTEE_ZH_REGEX.test(text)
      || FORBIDDEN_FINANCIAL_GUARANTEE_ZH_REGEX.test(text)
      || FORBIDDEN_COMPLIANCE_EN_REGEX.test(text)
    ) {
      throw new Error(`Medical or financial guarantee compliance violation in ${path}`);
    }
    // Gatekeeper #9: English prose purity check
    if (isEnglish) {
      assertEnglishProseHasNoCjk(text, path);
    }
  }

  return report;
}

/**
 * Parses an already-persisted READY report from database JSONB safely, verifying core structural shape.
 */
export function parseStoredMonthlyFortuneReport(value: unknown): MonthlyFortuneReportContent {
  const root = expectRecord(value, 'stored_monthly_fortune');
  if (root.schema_version !== MONTHLY_FORTUNE_SCHEMA_VERSION) {
    throw new Error('Unsupported monthly fortune schema_version');
  }
  expectRecord(root.hero, 'stored.hero');
  expectRecord(root.vol_1_overall, 'stored.vol_1_overall');
  expectRecord(root.vol_2_career, 'stored.vol_2_career');
  expectRecord(root.vol_3_wealth, 'stored.vol_3_wealth');
  expectRecord(root.vol_4_relationship, 'stored.vol_4_relationship');
  expectRecord(root.wellness_note, 'stored.wellness_note');
  expectRecord(root.vol_5_key_dates, 'stored.vol_5_key_dates');
  return root as unknown as MonthlyFortuneReportContent;
}

// ============================================================
// Gatekeeper Helpers (Exported for Direct Unit Testing)
// ============================================================

export function normalizeProductNaming(text: string, locale: SupportedLocale = DEFAULT_LOCALE): string {
  if (locale === 'en') {
    return text.replace(/\bDestiny Book\b/gi, 'Fortune Book');
  }
  return text.replace(/命书/g, '运书');
}

export function sanitizeVerbatimFocus(
  rawFocus: unknown,
  paragraphs: readonly string[],
  locale: SupportedLocale = DEFAULT_LOCALE,
): string | null {
  if (typeof rawFocus !== 'string') return null;
  const candidate = normalizeProductNaming(rawFocus.trim(), locale);
  if (!candidate) return null;
  return paragraphs.some((p) => p.includes(candidate)) ? candidate : null;
}

export function assertHeroHeadlineNoBaziJargon(
  headline: string,
  locale: SupportedLocale = DEFAULT_LOCALE,
): void {
  if (
    FORBIDDEN_HEADLINE_BAZI_JARGON_ZH_REGEX.test(headline)
    || FORBIDDEN_HEADLINE_BAZI_JARGON_EN_REGEX.test(headline)
  ) {
    throw new Error(`hero.headline must be human-first without raw BaZi jargon: "${headline}"`);
  }
  if (locale === 'en') {
    assertEnglishProseHasNoCjk(headline, 'hero.headline');
  }
}

export function assertSinglePathRelationshipVolume(
  volume: MonthlyFortuneRelationshipVolume,
  status: NormalizedMonthlyRelationshipStatus,
  _locale: SupportedLocale = DEFAULT_LOCALE,
): void {
  if (status === 'unknown') return;
  const texts: string[] = [
    volume.description,
    ...volume.sections.flatMap((sec) => [
      sec.main_title,
      sec.sub_note,
      ...sec.paragraphs,
      ...(sec.focus ? [sec.focus] : []),
    ]),
  ];
  const combined = texts.join('\n');

  if (status === 'dating' || status === 'married') {
    if (
      ANTI_HEDGING_WHEN_PARTNERED_ZH_REGEX.test(combined)
      || ANTI_HEDGING_WHEN_PARTNERED_EN_REGEX.test(combined)
    ) {
      throw new Error(
        `vol_4_relationship violated single-path partnered rule (status="${status}")`,
      );
    }
  } else if (status === 'single') {
    if (
      ANTI_HEDGING_WHEN_SINGLE_ZH_REGEX.test(combined)
      || ANTI_HEDGING_WHEN_SINGLE_EN_REGEX.test(combined)
    ) {
      throw new Error(
        `vol_4_relationship violated single-path single rule (status="${status}")`,
      );
    }
  }
}

function parseDomainVolume(
  rawValue: unknown,
  path: string,
  volumeLabel: string,
  title: string,
  minSections: number,
  maxSections: number,
  locale: SupportedLocale,
): MonthlyFortuneDomainVolume {
  const obj = expectRecord(rawValue, path);
  const rawSections = expectArray(obj.sections, `${path}.sections`, minSections, maxSections);
  const sections: MonthlyFortuneVolumeSection[] = rawSections.map((rawSec, idx) => {
    const sObj = expectRecord(rawSec, `${path}.sections[${idx}]`);
    const paragraphs = expectArray(
      sObj.paragraphs,
      `${path}.sections[${idx}].paragraphs`,
      1,
      2,
    ).map((p, pIdx) =>
      normalizeProductNaming(
        expectText(p, `${path}.sections[${idx}].paragraphs[${pIdx}]`, 45, 950),
        locale,
      ),
    );
    return {
      main_title: normalizeProductNaming(
        expectText(sObj.main_title, `${path}.sections[${idx}].main_title`, 2, 48),
        locale,
      ),
      sub_note: normalizeProductNaming(
        expectText(sObj.sub_note, `${path}.sections[${idx}].sub_note`, 2, 96),
        locale,
      ),
      paragraphs,
      focus: sanitizeVerbatimFocus(sObj.focus, paragraphs, locale),
    };
  });

  return {
    volume_label: volumeLabel,
    title,
    description: normalizeProductNaming(
      expectText(obj.description, `${path}.description`, 4, 160),
      locale,
    ),
    sections,
  };
}

function collectProseEntries(report: MonthlyFortuneReportContent): Array<[string, string]> {
  const entries: Array<[string, string]> = [
    ['hero.dateline', report.hero.dateline],
    ['hero.headline', report.hero.headline],
    ['hero.summary_hook', report.hero.summary_hook],
    ['hero.core_mantra', report.hero.core_mantra],
    ['vol_1_overall.volume_label', report.vol_1_overall.volume_label],
    ['vol_1_overall.title', report.vol_1_overall.title],
    ['vol_1_overall.description', report.vol_1_overall.description],
  ];

  report.vol_1_overall.opening_paragraphs.forEach((p, idx) => {
    entries.push([`vol_1_overall.opening_paragraphs[${idx}]`, p]);
  });
  if (report.vol_1_overall.opening_focus) {
    entries.push(['vol_1_overall.opening_focus', report.vol_1_overall.opening_focus]);
  }
  report.vol_1_overall.phases.forEach((phase, idx) => {
    entries.push([`vol_1_overall.phases[${idx}].label`, phase.label]);
    entries.push([`vol_1_overall.phases[${idx}].sub_note`, phase.sub_note]);
    entries.push([`vol_1_overall.phases[${idx}].body`, phase.body]);
    if (phase.focus) {
      entries.push([`vol_1_overall.phases[${idx}].focus`, phase.focus]);
    }
  });

  const domainVolumes: Array<[string, MonthlyFortuneDomainVolume]> = [
    ['vol_2_career', report.vol_2_career],
    ['vol_3_wealth', report.vol_3_wealth],
    ['vol_4_relationship', report.vol_4_relationship],
  ];
  for (const [vName, vol] of domainVolumes) {
    entries.push([`${vName}.volume_label`, vol.volume_label]);
    entries.push([`${vName}.title`, vol.title]);
    entries.push([`${vName}.description`, vol.description]);
    vol.sections.forEach((sec, sIdx) => {
      entries.push([`${vName}.sections[${sIdx}].main_title`, sec.main_title]);
      entries.push([`${vName}.sections[${sIdx}].sub_note`, sec.sub_note]);
      sec.paragraphs.forEach((p, pIdx) => {
        entries.push([`${vName}.sections[${sIdx}].paragraphs[${pIdx}]`, p]);
      });
      if (sec.focus) {
        entries.push([`${vName}.sections[${sIdx}].focus`, sec.focus]);
      }
    });
  }

  entries.push(['wellness_note.label', report.wellness_note.label]);
  entries.push(['wellness_note.tag', report.wellness_note.tag]);
  entries.push(['wellness_note.body', report.wellness_note.body]);

  entries.push(['vol_5_key_dates.volume_label', report.vol_5_key_dates.volume_label]);
  entries.push(['vol_5_key_dates.title', report.vol_5_key_dates.title]);
  entries.push(['vol_5_key_dates.description', report.vol_5_key_dates.description]);
  report.vol_5_key_dates.items.forEach((item, idx) => {
    entries.push([`vol_5_key_dates.items[${idx}].tag`, item.tag]);
    entries.push([`vol_5_key_dates.items[${idx}].body`, item.body]);
  });
  entries.push(['vol_5_key_dates.colophon', report.vol_5_key_dates.colophon]);

  return entries;
}

function assertProseBudget(
  proseEntries: ReadonlyArray<[string, string]>,
  locale: SupportedLocale,
): void {
  const nonFocusText = proseEntries
    .filter(([path]) => !path.endsWith('.focus') && !path.endsWith('opening_focus'))
    .map(([, text]) => text)
    .join(' ');

  if (locale === 'en') {
    const words = nonFocusText.trim().split(/\s+/).filter(Boolean).length;
    if (words < 900 || words > 6500) {
      throw new Error(`English monthly fortune word count (${words}) out of allowed budget [900, 6500]`);
    }
    return;
  }

  const charCount = Array.from(nonFocusText.replace(/\s+/g, '')).length;
  if (charCount < 1800 || charCount > 8500) {
    throw new Error(
      `Chinese monthly fortune character count (${charCount}) out of allowed budget [1800, 8500]`,
    );
  }
}

function projectMonthlyFactsForAi(facts: MonthlyFortuneFactsWithoutUserContext) {
  const stripInteraction = (
    interaction: MonthlyFortuneFactsWithoutUserContext['mingli_interactions']['natal'][number],
  ) => {
    const {
      fact_label: _factLabel,
      short_label: _shortLabel,
      display_group: _displayGroup,
      aliases: _aliases,
      transform_element: _transformElement,
      intensity: _intensity,
      ...rest
    } = interaction;
    return rest;
  };

  return {
    ...facts,
    mingli_interactions: {
      rule_version: facts.mingli_interactions.rule_version,
      natal: facts.mingli_interactions.natal.map(stripInteraction),
      timing: facts.mingli_interactions.timing.map(stripInteraction),
    },
  };
}

function buildSyntheticFactsFromReport(
  report: MonthlyFortuneReportContent,
): Pick<
  MonthlyFortuneFactsWithoutUserContext,
  | 'liuyue_key'
  | 'year_gan_zhi'
  | 'month_gan_zhi'
  | 'solar_term_start'
  | 'solar_term_mid'
  | 'solar_term_end'
  | 'phase_windows'
  | 'key_date_candidates'
> {
  const phaseLabels: Record<MonthlyFortunePhaseKey, { zh: string; en: string }> = {
    early: { zh: '上旬', en: 'Early Month' },
    mid: { zh: '中旬', en: 'Mid Month' },
    late: { zh: '下旬', en: 'Late Month' },
  };
  const phaseWindows = VALID_PHASE_ORDER.map((key, idx) => {
    const srcPhase = report.vol_1_overall.phases.find((p) => p.key === key)
      ?? report.vol_1_overall.phases[idx];
    return {
      key,
      label_zh: phaseLabels[key].zh,
      label_en: phaseLabels[key].en,
      start_date: report.solar_term_start.date,
      end_date: report.solar_term_end.inclusive_end_date,
      date_range: srcPhase?.date_range || '',
    };
  }) as MonthlyFortuneFactsWithoutUserContext['phase_windows'];

  const baseCandidates: MonthlyKeyDateCandidate[] = report.vol_5_key_dates.items.map((item) => ({
    ref_id: item.ref_id as MonthlyKeyDateCandidate['ref_id'],
    solar_date: item.solar_date,
    display_date: formatSolarDateZh(item.solar_date),
    display_date_zh: formatSolarDateZh(item.solar_date),
    display_date_en: formatSolarDateEn(item.solar_date),
    day_gan_zhi: item.day_gan_zhi,
    day_stem: Array.from(item.day_gan_zhi)[0] || '',
    day_branch: Array.from(item.day_gan_zhi)[1] || '',
    ten_god_top: '',
    ten_god_bottom: '',
    phase_key: 'early',
    trigger_type: 'clash_harmony_switch',
    matched_triggers: ['clash_harmony_switch'],
    recommended_tone: item.tone,
    score: 10,
    evidence: [],
  }));

  while (baseCandidates.length < 6) {
    const nextIdx = baseCandidates.length + 1;
    baseCandidates.push({
      ...baseCandidates[0],
      ref_id: `K${nextIdx}` as MonthlyKeyDateCandidate['ref_id'],
    });
  }

  return {
    liuyue_key: report.liuyue_key,
    year_gan_zhi: report.year_gan_zhi,
    month_gan_zhi: report.month_gan_zhi,
    solar_term_start: report.solar_term_start,
    solar_term_mid: report.solar_term_mid,
    solar_term_end: report.solar_term_end,
    phase_windows: phaseWindows,
    key_date_candidates: baseCandidates.slice(0, 6) as MonthlyFortuneFactsWithoutUserContext['key_date_candidates'],
  };
}

function formatSolarDateZh(isoDate: string): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return isoDate;
  return `${Number(match[2])}月${Number(match[3])}日`;
}

function formatSolarDateEn(isoDate: string): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return isoDate;
  const months = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];
  const monthLabel = months[Number(match[2]) - 1] || match[2];
  return `${monthLabel} ${Number(match[3])}`;
}

function readRequiredModel(): string {
  const model = process.env.MONTHLY_FORTUNE_AI_MODEL?.trim()
    || process.env.DAILY_FORTUNE_AI_MODEL?.trim();
  if (!model) {
    throw new AiProviderError(
      'configuration',
      'MONTHLY_FORTUNE_AI_MODEL or DAILY_FORTUNE_AI_MODEL is required',
      false,
    );
  }
  return model;
}

function readTimeoutMs(): number {
  const raw = process.env.MONTHLY_FORTUNE_AI_TIMEOUT_MS?.trim()
    || process.env.DAILY_FORTUNE_AI_TIMEOUT_MS?.trim();
  if (!raw) return DEFAULT_TIMEOUT_MS;
  if (!/^\d+$/.test(raw)) {
    throw new AiProviderError(
      'configuration',
      'MONTHLY_FORTUNE_AI_TIMEOUT_MS must be a positive integer',
      false,
    );
  }
  const timeoutMs = Number(raw);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 240_000) {
    throw new AiProviderError(
      'configuration',
      'MONTHLY_FORTUNE_AI_TIMEOUT_MS must be between 1 and 240000',
      false,
    );
  }
  return timeoutMs;
}

function expectRecord(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

function expectArray(
  value: unknown,
  path: string,
  minItems: number,
  maxItems: number,
): unknown[] {
  if (!Array.isArray(value) || value.length < minItems || value.length > maxItems) {
    throw new Error(`${path} must contain between ${minItems} and ${maxItems} items`);
  }
  return value;
}

function expectText(
  value: unknown,
  path: string,
  minLength: number,
  maxLength: number,
): string {
  if (typeof value !== 'string') {
    throw new Error(`${path} must be a string`);
  }
  const trimmed = value.trim();
  const len = Array.from(trimmed).length;
  if (len < minLength || len > maxLength) {
    throw new Error(`${path} length (${len}) must be between ${minLength} and ${maxLength}`);
  }
  return trimmed;
}
