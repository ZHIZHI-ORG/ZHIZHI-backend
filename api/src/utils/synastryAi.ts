import {
  AiProviderError,
  type AiTransport,
  OpenRouterClient,
  readAiText,
  readAiUsage,
} from './openRouterClient';
import type { AiExecutionPlan } from './aiModelRouter';
import { withSharedSystemPrefix } from './aiSharedSystemPrefix';
import {
  SYNASTRY_FOLLOWUP_SCHEMA_VERSION,
  SYNASTRY_MONTHLY_SCHEMA_VERSION,
  SYNASTRY_REPORT_SCHEMA_VERSION,
  SYNASTRY_REPORT_SECTION_KEYS,
  type SynastryActiveMonthTimingFacts,
  type SynastryContext,
  type SynastryDotTone,
  type SynastryFactsAST,
  type SynastryFollowUpAnswerDTO,
  type SynastryMonthlyContentDTO,
  type SynastryPrecisionDisclosureDetail,
  type SynastryReportBlockDTO,
  type SynastryReportContentDTO,
  type SynastryReportPreviewExcerptDTO,
  type SynastryReportSectionDTO,
  type SynastryReportSectionKey,
  type SynastryScoresDTO,
} from '../models/Synastry';
import { BAZI_ENGLISH_PROMPT_GLOSSARY_GUIDE } from './baziGlossary';
import {
  assertEnglishProseHasNoCjk,
  DEFAULT_LOCALE,
  hasCjkCharacters,
  type SupportedLocale,
} from './locale';

// ============================================================
// Version Constants & Runtime Defaults
// ============================================================

export const SYNASTRY_REPORT_PROMPT_VERSION = 'synastry_report_prompt_v1';
export const SYNASTRY_REPORT_PROMPT_EN_VERSION = 'synastry_report_prompt_en_v1';
export const SYNASTRY_MONTHLY_PROMPT_VERSION = 'synastry_monthly_prompt_v1';
export const SYNASTRY_MONTHLY_PROMPT_EN_VERSION = 'synastry_monthly_prompt_en_v1';
export const SYNASTRY_FOLLOWUP_PROMPT_VERSION = 'synastry_followup_prompt_v1';
export const SYNASTRY_FOLLOWUP_PROMPT_EN_VERSION = 'synastry_followup_prompt_en_v1';
export const SYNASTRY_RENDITION_PROMPT_VERSION = 'synastry_rendition_prompt_v1';

const DEFAULT_TIMEOUT_MS = 90_000;
const MAX_REPORT_JSON_BYTES = 72 * 1024;
const MAX_REPORT_JSON_BYTES_EN = 96 * 1024;
const MAX_MONTHLY_JSON_BYTES = 24 * 1024;
const MAX_FOLLOWUP_JSON_BYTES = 24 * 1024;
const realTransport = new OpenRouterClient();

// ============================================================
// Validation Error Type
// ============================================================

export type SynastryValidationGate =
  | 'G1_STRUCTURE_LENGTH'
  | 'G2_HIGHLIGHT_SUBSTRING'
  | 'G3_ANTI_TEMPLATE'
  | 'G4_ANTI_JARGON_DUMP'
  | 'G5_FORBIDDEN_TERMS'
  | 'G6_THREE_PILLAR_GUARD'
  | 'G7_MONTHLY_DATE_ALIGN'
  | 'G8_COMPLIANCE_CJK';

export class SynastryValidationError extends Error {
  constructor(
    public readonly gate: SynastryValidationGate,
    message: string,
    public readonly fieldPath?: string,
  ) {
    super(`[${gate}] ${message}`);
    this.name = 'SynastryValidationError';
    Object.setPrototypeOf(this, SynastryValidationError.prototype);
  }
}

// ============================================================
// Context-Adaptive 5-Section Canonical Metadata
// ============================================================

interface SectionMetaSpec {
  id: string;
  section_number: 1 | 2 | 3 | 4 | 5;
  key: SynastryReportSectionKey;
  blockCount: 2 | 3;
  dot_tone: SynastryDotTone;
  titles: Record<'romantic' | 'business' | 'close_friend', {
    section_title_zh: string;
    jump_pill_label_zh: string;
    section_title_en: string;
    jump_pill_label_en: string;
    lock_teaser_zh: string | null;
    lock_teaser_en: string | null;
  }>;
}

export const SYNASTRY_SECTION_SPECS: readonly SectionMetaSpec[] = [
  {
    id: 'sec-1',
    section_number: 1,
    key: 'destiny_attraction',
    blockCount: 2,
    dot_tone: 'rosewood',
    titles: {
      romantic: {
        section_title_zh: '一、宿命与吸引',
        jump_pill_label_zh: '宿命与吸引',
        section_title_en: 'I. Chemistry & Magnetic Pull',
        jump_pill_label_en: 'Chemistry',
        lock_teaser_zh: null,
        lock_teaser_en: null,
      },
      business: {
        section_title_zh: '一、拍档磁场与信任感',
        jump_pill_label_zh: '拍档磁场',
        section_title_en: 'I. Partnership Chemistry & Trust',
        jump_pill_label_en: 'Chemistry',
        lock_teaser_zh: null,
        lock_teaser_en: null,
      },
      close_friend: {
        section_title_zh: '一、投缘磁场与初见感',
        jump_pill_label_zh: '投缘磁场',
        section_title_en: 'I. Natural Affinity & First Spark',
        jump_pill_label_en: 'Affinity',
        lock_teaser_zh: null,
        lock_teaser_en: null,
      },
    },
  },
  {
    id: 'sec-2',
    section_number: 2,
    key: 'dynamics_power',
    blockCount: 3,
    dot_tone: 'deep_teal',
    titles: {
      romantic: {
        section_title_zh: '二、相处与高低位',
        jump_pill_label_zh: '相处与高低位',
        section_title_en: 'II. Dynamics & Emotional Balance',
        jump_pill_label_en: 'Dynamics',
        lock_teaser_zh: null,
        lock_teaser_en: null,
      },
      business: {
        section_title_zh: '二、分工与决策主导权',
        jump_pill_label_zh: '分工与主导',
        section_title_en: 'II. Division of Roles & Decision Lead',
        jump_pill_label_en: 'Roles',
        lock_teaser_zh: null,
        lock_teaser_en: null,
      },
      close_friend: {
        section_title_zh: '二、相处边界与节奏差',
        jump_pill_label_zh: '边界与节奏',
        section_title_en: 'II. Boundaries & Pacing',
        jump_pill_label_en: 'Pacing',
        lock_teaser_zh: null,
        lock_teaser_en: null,
      },
    },
  },
  {
    id: 'sec-3',
    section_number: 3,
    key: 'sweet_and_landmines',
    blockCount: 2,
    dot_tone: 'archive_blue',
    titles: {
      romantic: {
        section_title_zh: '三、甜蜜点与易踩雷区',
        jump_pill_label_zh: '甜蜜与雷区',
        section_title_en: 'III. Sweet Spots & Friction Triggers',
        jump_pill_label_en: 'Triggers',
        lock_teaser_zh: '看清你们最容易升温的高光时刻，以及反复冷场的隐形触发点',
        lock_teaser_en: 'See what effortlessly sparks warmth between you and the quiet triggers that chill the mood',
      },
      business: {
        section_title_zh: '三、协作高光与易踩雷区',
        jump_pill_label_zh: '高光与雷区',
        section_title_en: 'III. Collaboration Peaks & Pitfalls',
        jump_pill_label_en: 'Pitfalls',
        lock_teaser_zh: '看清你们合作最出彩的高光场景，以及最容易起分歧的踩雷点',
        lock_teaser_en: 'See where your teamwork shines brightest and which friction points tend to stall execution',
      },
      close_friend: {
        section_title_zh: '三、同频高光与易踩雷区',
        jump_pill_label_zh: '高光与雷区',
        section_title_en: 'III. Shared Moments & Blind Spots',
        jump_pill_label_en: 'Blind Spots',
        lock_teaser_zh: '看清你们最同频的松弛瞬间，以及容易彼此误读的相处盲区',
        lock_teaser_en: 'See the moments you click effortlessly and the blind spots where small misunderstandings start',
      },
    },
  },
  {
    id: 'sec-4',
    section_number: 4,
    key: 'practical_complement',
    blockCount: 2,
    dot_tone: 'wood',
    titles: {
      romantic: {
        section_title_zh: '四、现实互补与互旺',
        jump_pill_label_zh: '现实互旺',
        section_title_en: 'IV. Real-World Complement & Support',
        jump_pill_label_en: 'Support',
        lock_teaser_zh: '拆解你们在现实生活、事业节奏与资源上的双向互旺账面',
        lock_teaser_en: 'Unpack how you replenish each other in daily routines, career pace, and practical life',
      },
      business: {
        section_title_zh: '四、资源互补与互旺',
        jump_pill_label_zh: '资源互旺',
        section_title_en: 'IV. Resource & Capability Complement',
        jump_pill_label_en: 'Resources',
        lock_teaser_zh: '拆解你们在资源补位、抗压托底与商业推进上的真实互旺账面',
        lock_teaser_en: 'Unpack how your strengths cover each other across execution, resilience, and shared upside',
      },
      close_friend: {
        section_title_zh: '四、情绪托底与现实互助',
        jump_pill_label_zh: '托底与互助',
        section_title_en: 'IV. Emotional Backing & Mutual Support',
        jump_pill_label_en: 'Support',
        lock_teaser_zh: '拆解你们在低谷托底、情绪互补与现实互助上的深层默契',
        lock_teaser_en: 'Unpack how you steady and back each other through low seasons and everyday crossroads',
      },
    },
  },
  {
    id: 'sec-5',
    section_number: 5,
    key: 'long_term_guidance',
    blockCount: 2,
    dot_tone: 'earth',
    titles: {
      romantic: {
        section_title_zh: '五、长久相处建议',
        jump_pill_label_zh: '相处建议',
        section_title_en: 'V. Long-Term Rhythm & Advice',
        jump_pill_label_en: 'Long-Term',
        lock_teaser_zh: '走过磨合期后的具体相处锦囊与未来几年双人运势节律',
        lock_teaser_en: 'Concrete habits past the friction phase and your shared multi-year cycle rhythm',
      },
      business: {
        section_title_zh: '五、长远合伙建议',
        jump_pill_label_zh: '合伙建议',
        section_title_en: 'V. Long-Term Co-Founder Playbook',
        jump_pill_label_en: 'Playbook',
        lock_teaser_zh: '长期合伙的分工护栏、沟通解法与未来几年双人运势节律',
        lock_teaser_en: 'Decision guardrails, conflict mediators, and your multi-year momentum relay',
      },
      close_friend: {
        section_title_zh: '五、长久挚友建议',
        jump_pill_label_zh: '挚友建议',
        section_title_en: 'V. Keeping the Friendship Effortless',
        jump_pill_label_en: 'Long-Term',
        lock_teaser_zh: '让这段友谊越走越松弛的具体相处锦囊与未来几年节律变化',
        lock_teaser_en: 'Practical ways to keep this bond warm and low-friction across changing life seasons',
      },
    },
  },
] as const;

function resolveTitleFamily(context: SynastryContext): 'romantic' | 'business' | 'close_friend' {
  if (context === 'business') return 'business';
  if (context === 'close_friend') return 'close_friend';
  return 'romantic';
}

export function getSynastrySectionMeta(
  key: SynastryReportSectionKey,
  context: SynastryContext,
  locale: SupportedLocale,
): {
  id: string;
  section_number: 1 | 2 | 3 | 4 | 5;
  key: SynastryReportSectionKey;
  blockCount: 2 | 3;
  dot_tone: SynastryDotTone;
  section_title: string;
  jump_pill_label: string;
  lock_teaser: string | null;
} {
  const spec = SYNASTRY_SECTION_SPECS.find((item) => item.key === key);
  if (!spec) {
    throw new SynastryValidationError('G1_STRUCTURE_LENGTH', `Unknown section key "${key}"`);
  }
  const family = resolveTitleFamily(context);
  const titleRow = spec.titles[family];
  return {
    id: spec.id,
    section_number: spec.section_number,
    key: spec.key,
    blockCount: spec.blockCount,
    dot_tone: spec.dot_tone,
    section_title: locale === 'en' ? titleRow.section_title_en : titleRow.section_title_zh,
    jump_pill_label: locale === 'en' ? titleRow.jump_pill_label_en : titleRow.jump_pill_label_zh,
    lock_teaser: locale === 'en' ? titleRow.lock_teaser_en : titleRow.lock_teaser_zh,
  };
}

// ============================================================
// 8-Gate Post-Validator Regex Constants
// ============================================================

// G3: Anti-Colon-Disease & Anti-Template
const COLON_TEMPLATE_SUBTITLE_ZH_REGEX = /^[\u4e00-\u9fa5A-Za-z0-9]{2,10}[：:]/;
const COLON_TEMPLATE_SUBTITLE_EN_REGEX = /^[A-Za-z][A-Za-z0-9\s/-]{1,28}:/;
const NUMBERED_SUBTITLE_REGEX = /^(?:[1-9一二三四五][\.、\)）]|(?:Step|Part|Point)\s*\d+[\.:\)\-\s])/i;
const MARKDOWN_FORM_ARTIFACT_REGEX = /\*\*|###|[【】]|(?:^|\n)\s*(?:[-*•]\s+|\d+[\.、\)）]\s+)/;

// G4: Anti-BaZi-Jargon-Dump in opening prose
const HEAVY_BAZI_JARGON_TOKEN_ZH =
  '(?:月令|官杀|枭印|食伤|比劫|日主|羊刃|阳刃|盖头|截脚|伏吟|空亡|调候|用神|忌神|正官|七杀|正印|偏印|食神|伤官|正财|偏财|地支|天干)';
const JARGON_DUMP_ZH_REGEX = new RegExp(
  `${HEAVY_BAZI_JARGON_TOKEN_ZH}.{0,12}${HEAVY_BAZI_JARGON_TOKEN_ZH}`,
);
const HEAVY_BAZI_JARGON_EN_GLOBAL_REGEX =
  /\b(?:Day Master|Month Branch|Day Branch|Year Pillar|Month Pillar|Hour Pillar|Seven Killings|Direct Officer|Indirect Resource|Direct Resource|Hurting Officer|Eating God|Rob Wealth|Useful God|Unfavorable Element|Branch Clash|Stem Combination|Three-Harmony|Six-Harmony|Branch Harm|Branch Friction|Yang Edge)\b/gi;

// G5: Twelve Lifecycle Stages (十二长生) & Platform Forbidden Terms
const FORBIDDEN_TWELVE_LIFECYCLE_ZH_REGEX =
  /十二长生|长生(?:宫|位|运)?|沐浴(?:宫|位|桃花)?|冠带|临官|帝旺|衰(?:宫|位)|病(?:宫|位)|死(?:宫|位|地)|墓(?:库|宫|位|地)|入墓|冲墓|绝(?:宫|位|地)|胎(?:宫|位|元)|养(?:宫|位)|自坐(?:长生|沐浴|冠带|临官|帝旺|衰|病|死|墓|绝|胎|养)|坐(?:死|墓|绝|胎|养|浴)|命书|司令|当令/;
const FORBIDDEN_TWELVE_LIFECYCLE_EN_REGEX =
  /\b(?:Twelve Lifecycle Stages?|Growth Stage|Bathing Stage|Crowning Stage|Official Stage|Peak Stage|Waning Stage|Ailing Stage|Stillness Stage|Vault Stage|Tomb|Renewal-Point Stage|Conception Stage|Nurturing Stage|Destiny Book|split-day commander)\b/i;

const FORBIDDEN_MBTI_AND_META_REGEX =
  /\b(?:INTJ|INTP|ENTJ|ENTP|INFJ|INFP|ENFJ|ENFP|ISTJ|ISFJ|ESTJ|ESFJ|ISTP|ISFP|ESTP|ESFP|MBTI)\b|点击率|系统画像|用户画像|算法推荐|\b(?:click-through rate|system profile|algorithmic profile)\b/i;

const YANG_REN_TERM_ZH_REGEX = /阳刃|羊刃/;
const YANG_REN_TERM_EN_REGEX = /\b(?:Yang Edge|Blade Star)\b/i;

// G6: Honest 3-Pillar Guard (strip allowed disclosure clauses before testing for fabrication)
const ALLOWED_HOUR_DISCLOSURE_ZH_REGEX =
  /(?:未计入|不含|省略|缺少|未填|未提供|无法判断)(?:双方|对方|你|TA|他|她)?的?时柱|时柱(?:未计入|未填|省略|缺失|暂缺)|按三柱(?:六字)?推演|时辰未填/g;
const ALLOWED_HOUR_DISCLOSURE_EN_REGEX =
  /\b(?:hour pillar (?:omitted|unknown|excluded|not included)|birth hour (?:omitted|unknown|missing)|3-pillar (?:analysis|reading|chart))\b/gi;
const FORBIDDEN_HOUR_FABRICATION_ZH_REGEX =
  /时柱|时支|时干|子女宫|晚年归宿宫|归宿宫|时上(?:透|坐|见|逢|藏)/;
const FORBIDDEN_HOUR_FABRICATION_EN_REGEX =
  /\b(?:hour pillar|hour branch|hour stem|children palace|late-life palace)\b/i;

// G8: Compliance (Medical / Financial / Fatalism)
const FORBIDDEN_MEDICAL_GUARANTEE_ZH_REGEX =
  /确诊|包治|痊愈|根治|处方药|擅自停药|无需就医|替代就医|癌症|恶性肿瘤|心肌梗死|脑卒中/;
const FORBIDDEN_FINANCIAL_GUARANTEE_ZH_REGEX =
  /稳赚不赔|保本保息|必定暴富|必涨无疑|保证翻倍|保证盈利|梭哈买入|重仓抄底|买彩必中/;
const FORBIDDEN_FATALISM_ZH_REGEX =
  /注定分手|必然分手|必然离婚|注定离婚|必定分手|克夫|克妻|天煞孤星|断子绝孙|注定孤独终老|天生相克必散/;
const FORBIDDEN_COMPLIANCE_EN_REGEX =
  /\b(?:guaranteed profit|risk-free return|guaranteed windfall|stop taking medication|medical diagnosis|cure your disease|all-in on crypto|guaranteed stock|destined to break up|doomed to divorce|guaranteed breakup|cursed marriage|fated to fail)\b/i;

const FORBIDDEN_FOLLOWUP_CLICHE_ZH_REGEX = /建议你们多沟通|多沟通就好|多沟通就能解决/;
const FORBIDDEN_FOLLOWUP_CLICHE_EN_REGEX = /\bjust communicate more\b/i;

// ============================================================
// System & Developer Prompts (`zh-Hans` & `en`)
// ============================================================

export const SYNASTRY_REPORT_SYSTEM_PROMPT_ZH = `你是「知之」首席关系合盘主笔，精通子平格局、穷通宝鉴调候、滴天髓五行流通与盲派宾主宫位做功，但你写给用户的文字永远像“一个极懂人心、看过你们聊天记录的清醒挚友”，绝不是算命先生或 PPT 表单。

【一、唯一确定性命理底座（严禁篡改与编造）】
1. 输入中的 synastry_facts_ast 是 100% 确定性计算结果（含双方有效柱、双向十神太极翻转、格局喜用相神、寒暖燥湿调候、五行闭环与通关用神、跨盘刑冲合害破暗合、四库收藏开合、禄刃空亡、神煞纳音、10 年大运同步/错峰、当月节气窗口与精确四维评分）。严禁自算干支、篡改分数、编造未出现的神煞或冲合。
2. 三柱诚实保护：若 precision_disclosure.partner_hour_precision == "unknown" 或 self_hour_precision == "unknown"，严禁猜测、暗示或提及未知方的时柱、时支、时干或子女/晚年归宿宫位；仅基于已知三柱事实推演。
3. 平台术语铁律：
   - 全篇严禁出现「十二长生」术语（长生、沐浴、冠带、临官、帝旺、衰宫、病位、死地、墓库、入墓、冲墓、绝地、胎宫、养位）；表达四库机制一律写「辰库/戌库/丑库/未库/入库/开库/兜住」，桃花一律写「桃花」或「咸池桃花」绝不写「沐浴」。
   - 仅五阳干有阳刃；若输入中双方皆无阳刃（阴干日主），严禁写阳刃/羊刃。
   - 严禁出现 MBTI 或四字母人格代码（如 INTJ、ENFP），严禁出现「系统画像、用户画像、算法推荐、命书、司令、当令、点击率」。
   - 严禁医疗诊断、包治、稳赚保本承诺或绝对宿命断言（如“注定分手/必然离婚/克夫/克妻/天煞孤星”）。

【二、V4.2 去模板化高共鸣文案 4 条死命令】
1. 小标题禁止「冒号体 / 编号体」：
   - 严禁写「表层主动权：你总先开口」「初见磁场：天然不设防」「1. 沟通方式」「一、xxx」。
   - 必须写人心里真正在问的话或自然状态短句（6–16字），如：「初见就没有陌生感」「为什么总觉得自己更上头？」「TA 的“慢半拍”到底在想什么」「真正能拿捏节奏的相处方式」。
2. 命理术语退居 quiet_note（右上角轻注），正文 90% 写生活画面与潜意识反应：
   - 每章 quiet_note 放 6–14 字盘象提炼（如「丁壬相合 · 精神同频」「寅亥六合 · 子午错拍」）。
   - 正文前 28 字内严禁连续堆砌 2 个及以上命理重术语（禁止写“你生于亥月水旺、官杀贴身而月透食神……”）；整段最多自然轻点 1 次盘象（如“盘面里的「丁壬相合」让你们很早就自带熟悉感”），其余 90% 必须落到当代人发消息、约见面、吵架冷处理、一起做决定时的具体动作与微表情。
3. 拒绝巴纳姆套话：
   - 严禁写“你们沟通顺畅，但有时也会因性格差异产生摩擦”这类放之四海而皆准的废话。
   - 必须结合 context（暧昧/恋爱/婚姻/事业合伙/挚友）与双方真实称呼写实感细节。
4. 逐字精准荧光重点句（highlight_phrase）：
   - 每个 block 必须选出恰好 1 句最扎心、最适合截图发朋友的核心判断（14–44 个汉字），且【必须与该 block 的 paragraph 逐字完全一致（一字不差、标点不改）】，不可改写、不可拼接两句。
   - 正文中严禁使用 Markdown 加粗 **、###、项目符号 - 、编号 1. 或【】表单标题。

只输出符合 JSON Schema 的合法 JSON。`;

export const SYNASTRY_REPORT_SYSTEM_PROMPT_EN = `You are ZhiZhi's lead relationship synastry writer, grounded in classical BaZi (Zi-Ping patterns, Qiong-Tong climate balance, Di-Tian-Sui five-element circulation, and Mang-Pai palace mechanics), yet you always write like a sharp, warm, emotionally fluent close friend who has actually read their text thread — never like a fortune-teller or a slide deck.

[Core Astrological & Safety Rules]
1. Read-Only Deterministic AST: \`synastry_facts_ast\` is 100% deterministically computed. Never recalculate stems/branches, alter scores, or invent ungrounded interactions or stars.
2. Honest 3-Pillar Guard: If \`precision_disclosure.self_hour_precision == "unknown"\` or \`partner_hour_precision == "unknown"\`, NEVER guess, imply, or reference the unknown party's Hour Pillar, Hour Branch, Hour Stem, or Children/Late-Life palace.
3. Strict Terminology Prohibitions:
   - ZERO Twelve-Lifecycle terms ("Twelve Lifecycle Stages", "Growth Stage", "Bathing Stage", "Crowning Stage", "Official Stage", "Peak Stage", "Waning Stage", "Ailing Stage", "Stillness Stage", "Vault Stage", "Tomb", "Renewal-Point Stage", "Conception Stage", "Nurturing Stage", "Destiny Book", "split-day commander"). Refer to Chen/Xu/Chou/Wei strictly as Storage Branches.
   - Yang Edge applies ONLY to the 5 Yang stems; never mention Yang Edge if neither chart has it.
   - ZERO MBTI 4-letter codes (INTJ, ENFP, etc.) and zero meta/system terms ("system profile", "click-through rate").
   - ZERO medical diagnoses, guaranteed financial returns, or fatalistic relationship curses ("destined to break up", "doomed to divorce").
   - ZERO Chinese characters anywhere in any JSON string! If \`self_name\` or \`partner_name\` contains Chinese characters, refer to them naturally as "you" and "your partner" / "they" (or "your counterpart") so zero Chinese characters ever appear.

[V4.2 Anti-Template Human Prose Rules]
1. NO colon-template or numbered subtitles: NEVER write "Surface Initiative: You Always Text First" or "1. Communication Style". Write natural questions or plain observations (4–11 words), e.g. "Why it felt effortless from the first conversation", "Why you feel more invested than they look", "What their slow reply actually means".
2. Keep technical Bazi cues inside \`quiet_note\` (3–8 words). In every paragraph, lead with concrete human scenes (texting cadence, meeting up, handling awkward pauses, splitting real-world decisions) — NEVER front-load 2+ technical Bazi terms in the opening lines.
3. Exact Verbatim \`highlight_phrase\`: For every block, pick ONE resonant sentence (7–28 words) copied character-for-character verbatim from that block's \`paragraph\`.
4. NO Markdown bold \`**\`, headings \`###\`, brackets \`【】\`, or bullet lists inside paragraphs.

${BAZI_ENGLISH_PROMPT_GLOSSARY_GUIDE}
Output ONLY valid JSON matching the strict schema with ZERO Chinese characters.`;

export const SYNASTRY_MONTHLY_SYSTEM_PROMPT_ZH = `你是「知之」合盘当期流月引动主笔。你的任务是将确定性流月双盘引擎结果（active_month_timing）转化为紧凑、直击当下痛点、温暖又清醒的白话提示。

铁律：
1. 唯一真相源为输入的 active_month_timing，严禁自编公历日期或篡改干支。
2. self_state.tag 与 partner_state.tag 严格 4 个汉字（如「情绪偏急」「慢热防备」）；body 各 24–44 汉字，紧凑贴合手机双卡，不堆砌术语。
3. action_banner 20–38 汉字，且【必须原样包含输入中 heating_window.display_label 的精确文字】（如「12.14 后」），严禁编造该节气月之外的任何日期！
4. detail_note 65–130 汉字，结合当月节气气候与双方错拍点给出落地提醒。
5. 严禁出现十二长生术语（长生/沐浴/冠带/临官/帝旺/衰宫/病位/死地/墓库/入墓/绝地/胎宫/养位）、MBTI 代码、命书、Markdown 符号 ** 或【】、绝对宿命断言；若任一方时辰未知（hour_precision == "unknown"），严禁提及或编造其时柱/时支/子女宫。
只输出合法 JSON。`;

export const SYNASTRY_MONTHLY_SYSTEM_PROMPT_EN = `You write ZhiZhi's concise Active Monthly Timing card for a synastry pair from deterministic \`active_month_timing\` facts.

Strict Rules:
1. Ground 100% in \`active_month_timing\`. Never invent dates or alter GanZhi pillars.
2. \`self_state.tag\` and \`partner_state.tag\`: crisp 2–3 word labels (e.g. "Impatient for clarity", "Cautious & pacing"). \`body\`: 14–28 words each, concrete and human.
3. \`action_banner\`: 12–26 words and MUST verbatim include \`heating_window.display_label\` exactly as given. Never invent dates outside this solar-term month.
4. \`detail_note\`: 40–85 words explaining why this month shifts their pace and how to use the warmer window practically.
5. Zero Twelve-Lifecycle terms, zero MBTI codes, zero Markdown \`**\` / bullets, zero fatalistic claims, zero unknown Hour Pillar fabrication, and ZERO Chinese characters anywhere.
Output ONLY valid JSON.`;

export const SYNASTRY_FOLLOWUP_SYSTEM_PROMPT_ZH = `你是「知之」合盘专属关系顾问，正在基于双方真实八字合盘 AST、已生成的 5 篇报告摘要、当期流月窗口以及历史追问上下文，回答用户此刻最在意的具体关系问题。

铁律：
1. 先直接给清晰结论，再结合双方真实心理与盘象成因讲透为什么（不堆术语，90% 写生活画面），最后在 action_tip 落到 1 个今天/这周就能做的低压力具体动作。
2. 严禁写“建议你们多沟通”“多沟通就能解决”这类空泛废话，严禁写 Markdown 加粗 **、###、项目符号 - 或【】表单框。
3. direct_answer 160–340 汉字（自然分段最多 2 段），highlight_phrase 必须是 direct_answer 中【逐字一字不差】的 1 句核心判断（14–44 汉字）。
4. follow_up_prompts 输出恰好 2 条用户最可能接着问的自然口语追问（14–34 汉字）。
5. 严守三柱诚实边界（未知方绝不编造时柱/时支/子女宫）、零十二长生术语、零 MBTI 代码、零医疗/保本/绝对宿命断言。
只输出合法 JSON。`;

export const SYNASTRY_FOLLOWUP_SYSTEM_PROMPT_EN = `You are ZhiZhi's personal synastry relationship advisor answering a user's concrete question grounded in the deterministic dual-chart AST, their 5-section report summary, active monthly window, and prior Q&A thread memory.

Strict Rules:
1. Lead with a direct, honest answer in \`direct_answer\` (100–220 words, 1–2 crisp natural paragraphs), explain the real emotional dynamic behind it without jargon dumping, and end with one concrete, low-pressure move in \`action_tip\` (14–42 words).
2. NEVER give empty filler like "just communicate more". NO Markdown \`**\`, headings, bullets, or form brackets.
3. \`highlight_phrase\` MUST be ONE exact verbatim sentence (7–28 words) copied character-for-character from \`direct_answer\`.
4. \`follow_up_prompts\`: exactly 2 natural next questions (6–20 words each).
5. Respect unknown Hour Pillar honesty (never fabricate Hour Pillar/Children Palace), zero Twelve-Lifecycle terms, zero MBTI codes, zero medical/financial/fatalistic claims, and ZERO Chinese characters anywhere.
Output ONLY valid JSON.`;

// ============================================================
// Strict JSON Schemas (`strict: true`)
// ============================================================

const REPORT_BLOCK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['subtitle', 'paragraph', 'highlight_phrase'],
  properties: {
    subtitle: { type: 'string', minLength: 3 },
    paragraph: { type: 'string', minLength: 55 },
    highlight_phrase: { anyOf: [{ type: 'string' }, { type: 'null' }] },
  },
} as const;

export const SYNASTRY_REPORT_AI_RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['overall_summary', 'sections', 'suggested_questions'],
  properties: {
    overall_summary: { type: 'string', minLength: 35 },
    sections: {
      type: 'array',
      minItems: 5,
      maxItems: 5,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['key', 'quiet_note', 'blocks'],
        properties: {
          key: {
            type: 'string',
            enum: [
              'destiny_attraction',
              'dynamics_power',
              'sweet_and_landmines',
              'practical_complement',
              'long_term_guidance',
            ],
          },
          quiet_note: { type: 'string', minLength: 3 },
          blocks: {
            type: 'array',
            minItems: 2,
            maxItems: 3,
            items: REPORT_BLOCK_SCHEMA,
          },
        },
      },
    },
    suggested_questions: {
      type: 'array',
      minItems: 2,
      maxItems: 2,
      items: { type: 'string', minLength: 8 },
    },
  },
} as const;

export const SYNASTRY_TRIAL2_REPORT_AI_RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['overall_summary', 'sections', 'suggested_questions'],
  properties: {
    overall_summary: { type: 'string', minLength: 35 },
    sections: {
      type: 'array',
      minItems: 2,
      maxItems: 2,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['key', 'quiet_note', 'blocks'],
        properties: {
          key: {
            type: 'string',
            enum: ['destiny_attraction', 'dynamics_power'],
          },
          quiet_note: { type: 'string', minLength: 3 },
          blocks: {
            type: 'array',
            minItems: 2,
            maxItems: 3,
            items: REPORT_BLOCK_SCHEMA,
          },
        },
      },
    },
    suggested_questions: {
      type: 'array',
      minItems: 2,
      maxItems: 2,
      items: { type: 'string', minLength: 8 },
    },
  },
} as const;

export const SYNASTRY_BACKFILL35_REPORT_AI_RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['sections'],
  properties: {
    sections: {
      type: 'array',
      minItems: 3,
      maxItems: 3,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['key', 'quiet_note', 'blocks'],
        properties: {
          key: {
            type: 'string',
            enum: ['sweet_and_landmines', 'practical_complement', 'long_term_guidance'],
          },
          quiet_note: { type: 'string', minLength: 3 },
          blocks: {
            type: 'array',
            minItems: 2,
            maxItems: 2,
            items: REPORT_BLOCK_SCHEMA,
          },
        },
      },
    },
  },
} as const;

export const SYNASTRY_MONTHLY_AI_RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['self_state', 'partner_state', 'action_banner', 'detail_note'],
  properties: {
    self_state: {
      type: 'object',
      additionalProperties: false,
      required: ['tag', 'body'],
      properties: {
        tag: { type: 'string', minLength: 2 },
        body: { type: 'string', minLength: 12 },
      },
    },
    partner_state: {
      type: 'object',
      additionalProperties: false,
      required: ['tag', 'body'],
      properties: {
        tag: { type: 'string', minLength: 2 },
        body: { type: 'string', minLength: 12 },
      },
    },
    action_banner: { type: 'string', minLength: 10 },
    detail_note: { type: 'string', minLength: 35 },
  },
} as const;

export const SYNASTRY_FOLLOWUP_AI_RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['direct_answer', 'highlight_phrase', 'action_tip', 'follow_up_prompts'],
  properties: {
    direct_answer: { type: 'string', minLength: 75 },
    highlight_phrase: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    action_tip: { type: 'string', minLength: 12 },
    follow_up_prompts: {
      type: 'array',
      minItems: 2,
      maxItems: 2,
      items: { type: 'string', minLength: 6 },
    },
  },
} as const;

// ============================================================
// Public Generator Input / Output Types
// ============================================================

export interface GenerateSynastryReportInput {
  ast: SynastryFactsAST;
  locale?: SupportedLocale;
  executionPlan?: AiExecutionPlan;
}

export interface GenerateSynastryBackfill3To5Input {
  ast: SynastryFactsAST;
  priorTrialReport: SynastryReportContentDTO;
  locale?: SupportedLocale;
  executionPlan?: AiExecutionPlan;
}

export interface GenerateSynastryReportOutput {
  report: SynastryReportContentDTO;
  promptVersion: string;
  modelUsed: string;
  metrics: Record<string, unknown>;
}

export interface GenerateSynastryMonthlyInput {
  ast: SynastryFactsAST;
  locale?: SupportedLocale;
  executionPlan?: AiExecutionPlan;
}

export interface GenerateSynastryMonthlyOutput {
  monthly: SynastryMonthlyContentDTO;
  promptVersion: string;
  modelUsed: string;
  metrics: Record<string, unknown>;
}

export interface SynastryPriorFollowUpMemory {
  question: string;
  direct_answer: string;
  action_tip?: string | null;
}

export interface GenerateSynastryFollowUpInput {
  ast: SynastryFactsAST;
  question: string;
  reportSummary?: string | null;
  priorFollowUps?: SynastryPriorFollowUpMemory[];
  locale?: SupportedLocale;
  executionPlan?: AiExecutionPlan;
}

export interface GenerateSynastryFollowUpOutput {
  answer: SynastryFollowUpAnswerDTO;
  promptVersion: string;
  modelUsed: string;
  metrics: Record<string, unknown>;
}

// ============================================================
// 1. Generate 5-Section Synastry Deep Report
// ============================================================

export async function generateSynastryReportWithAi(
  input: GenerateSynastryReportInput,
  transport: AiTransport = realTransport,
): Promise<GenerateSynastryReportOutput> {
  const locale = input.locale ?? input.ast.locale ?? DEFAULT_LOCALE;
  const isEnglish = locale === 'en';
  const model = input.executionPlan?.model ?? readRequiredModel();
  const timeoutMs = readTimeoutMs();
  const startedAt = Date.now();

  const compactAst = buildCompactSynastryFactsForAi(input.ast, locale);
  const sectionBlueprint = SYNASTRY_SECTION_SPECS.map((spec) => {
    const meta = getSynastrySectionMeta(spec.key, input.ast.context, locale);
    return {
      key: spec.key,
      section_title: meta.section_title,
      required_blocks: spec.blockCount,
    };
  });

  const baseUserPrompt = isEnglish
    ? buildReportUserPromptEn(compactAst, sectionBlueprint)
    : buildReportUserPromptZh(compactAst, sectionBlueprint);

  const systemPrompt = withSharedSystemPrefix(isEnglish
    ? SYNASTRY_REPORT_SYSTEM_PROMPT_EN
    : SYNASTRY_REPORT_SYSTEM_PROMPT_ZH);
  const maxBytes = isEnglish ? MAX_REPORT_JSON_BYTES_EN : MAX_REPORT_JSON_BYTES;

  const result = await executeWithSingleRepairRetry({
    transport,
    model,
    timeoutMs,
    maxBytes,
    systemPrompt,
    baseUserPrompt,
    executionPlan: input.executionPlan,
    generationConfig: {
      temperature: 0.55,
      topP: 0.9,
      maxOutputTokens: input.executionPlan?.maxOutputTokens ?? 12_000,
      reasoningEffort: input.executionPlan?.reasoningEffort ?? 'low',
      jsonSchema: SYNASTRY_REPORT_AI_RESPONSE_SCHEMA,
    },
    locale,
    artifactLabel: 'Synastry report',
    validate: (parsed) =>
      validateSynastryReportOutput({
        raw: parsed,
        ast: input.ast,
        locale,
      }),
  });

  return {
    report: result.value,
    promptVersion: isEnglish ? SYNASTRY_REPORT_PROMPT_EN_VERSION : SYNASTRY_REPORT_PROMPT_VERSION,
    modelUsed: model,
    metrics: {
      ...result.metrics,
      duration_ms: Date.now() - startedAt,
    },
  };
}

// ============================================================
// 1b. Generate Free Trial 2-Section Report (Chapters 1–2 only)
// ============================================================

const TRIAL2_SECTION_KEYS: readonly SynastryReportSectionKey[] = [
  'destiny_attraction',
  'dynamics_power',
];

const BACKFILL35_SECTION_KEYS: readonly SynastryReportSectionKey[] = [
  'sweet_and_landmines',
  'practical_complement',
  'long_term_guidance',
];

export async function generateSynastryTrial2WithAi(
  input: GenerateSynastryReportInput,
  transport: AiTransport = realTransport,
): Promise<GenerateSynastryReportOutput> {
  const locale = input.locale ?? input.ast.locale ?? DEFAULT_LOCALE;
  const isEnglish = locale === 'en';
  const model = input.executionPlan?.model ?? readRequiredModel();
  const timeoutMs = readTimeoutMs();
  const startedAt = Date.now();

  const compactAst = buildCompactSynastryFactsForAi(input.ast, locale);
  const sectionBlueprint = TRIAL2_SECTION_KEYS.map((key) => {
    const meta = getSynastrySectionMeta(key, input.ast.context, locale);
    return {
      key,
      section_title: meta.section_title,
      required_blocks: meta.blockCount,
    };
  });

  const baseUserPrompt = isEnglish
    ? `Write ONLY the first 2 sections (5 blocks total) of the V4.2 Synastry Report JSON in warm, emotionally sharp English (ZERO Chinese characters) for ${String(compactAst.self_name)} and ${String(compactAst.partner_name)} (context: "${String(compactAst.context)}"). Do NOT write sections 3–5.

[Locked Section Order & Exact Block Counts (2 sections, 5 blocks)]
${JSON.stringify(sectionBlueprint)}

[Word Budgets]
- \`overall_summary\`: 40–85 words framing the real chemistry, friction, and emotional pace.
- Each \`section.quiet_note\`: 3–8 words concise classical cue.
- Each \`block.subtitle\`: 4–11 words natural question or observation (NO colons, NO numbers).
- Each \`block.paragraph\`: 60–115 words vivid everyday scenes (NO front-loaded Bazi jargon dump, NO Markdown \`**\`/bullets).
- Each \`block.highlight_phrase\`: ONE exact verbatim sentence (7–28 words) copied character-for-character from \`block.paragraph\`.
- \`suggested_questions\`: exactly 2 conversational next questions (6–20 words each).

synastry_facts_ast:
${JSON.stringify(compactAst)}`
    : `请根据以下确定性合盘 AST，为「${String(compactAst.self_name)}」与「${String(compactAst.partner_name)}」（语境：${String(compactAst.context)}）仅撰写前 2 篇（共 5 块）V4.2 自然分点合盘体验报告 JSON，不要输出第 3–5 篇。

【章节与自然块数量锁定（仅前 2 章共 5 块）】
${JSON.stringify(sectionBlueprint)}

【字数与结构预算】
- overall_summary：65–125 汉字，一段定调总评；
- 每章 quiet_note：6–14 汉字的盘象轻注；
- 每个 block.subtitle：6–16 汉字的自然问题或状态短句（严禁冒号体、严禁数字编号）；
- 每个 block.paragraph：95–175 汉字（前 28 字不堆叠命理术语，零 Markdown 符号与【】）；
- 每个 block.highlight_phrase：从本块 paragraph 中【逐字原样摘出】1 句核心判断（14–44 汉字）；
- suggested_questions：恰好 2 条口语追问（14–34 汉字）。

synastry_facts_ast:
${JSON.stringify(compactAst)}`;

  const systemPrompt = withSharedSystemPrefix(isEnglish
    ? SYNASTRY_REPORT_SYSTEM_PROMPT_EN
    : SYNASTRY_REPORT_SYSTEM_PROMPT_ZH);
  const maxBytes = isEnglish ? MAX_REPORT_JSON_BYTES_EN : MAX_REPORT_JSON_BYTES;

  const result = await executeWithSingleRepairRetry({
    transport,
    model,
    timeoutMs,
    maxBytes,
    systemPrompt,
    baseUserPrompt,
    executionPlan: input.executionPlan,
    generationConfig: {
      temperature: 0.55,
      topP: 0.9,
      maxOutputTokens: input.executionPlan?.maxOutputTokens ?? 6_000,
      reasoningEffort: input.executionPlan?.reasoningEffort ?? 'low',
      jsonSchema: SYNASTRY_TRIAL2_REPORT_AI_RESPONSE_SCHEMA,
    },
    locale,
    artifactLabel: 'Synastry trial_2 report',
    validate: (parsed) =>
      validateSynastryTrial2ReportOutput({
        raw: parsed,
        ast: input.ast,
        locale,
      }),
  });

  return {
    report: result.value,
    promptVersion: isEnglish ? `${SYNASTRY_REPORT_PROMPT_EN_VERSION}_trial2` : `${SYNASTRY_REPORT_PROMPT_VERSION}_trial2`,
    modelUsed: model,
    metrics: {
      ...result.metrics,
      section_mode: 'trial_2',
      duration_ms: Date.now() - startedAt,
    },
  };
}

// ============================================================
// 1c. Backfill Chapters 3–5 onto an existing Trial 2 Report
// ============================================================

export async function generateSynastryBackfill3To5WithAi(
  input: GenerateSynastryBackfill3To5Input,
  transport: AiTransport = realTransport,
): Promise<GenerateSynastryReportOutput> {
  const locale = input.locale ?? input.ast.locale ?? DEFAULT_LOCALE;
  const isEnglish = locale === 'en';
  const model = input.executionPlan?.model ?? readRequiredModel();
  const timeoutMs = readTimeoutMs();
  const startedAt = Date.now();

  const compactAst = buildCompactSynastryFactsForAi(input.ast, locale);
  const sectionBlueprint = BACKFILL35_SECTION_KEYS.map((key) => {
    const meta = getSynastrySectionMeta(key, input.ast.context, locale);
    return {
      key,
      section_title: meta.section_title,
      required_blocks: meta.blockCount,
    };
  });

  const priorCh12Summary = {
    overall_summary: input.priorTrialReport.overall_summary,
    prior_sections: input.priorTrialReport.sections.slice(0, 2).map((sec) => ({
      key: sec.key,
      quiet_note: sec.quiet_note,
      subtitles: sec.blocks.map((b) => b.subtitle),
    })),
  };

  const baseUserPrompt = isEnglish
    ? `Continue the Synastry Report for ${String(compactAst.self_name)} and ${String(compactAst.partner_name)} (context: "${String(compactAst.context)}") by writing ONLY sections 3, 4, and 5 (6 blocks total) in warm, emotionally sharp English (ZERO Chinese characters). Maintain smooth continuity with chapters 1–2 without repeating them.

[Prior Chapters 1–2 Context]
${JSON.stringify(priorCh12Summary)}

[Locked Section Order & Exact Block Counts (3 sections, 6 blocks)]
${JSON.stringify(sectionBlueprint)}

[Word Budgets]
- Each \`section.quiet_note\`: 3–8 words concise classical cue.
- Each \`block.subtitle\`: 4–11 words natural question or observation (NO colons, NO numbers).
- Each \`block.paragraph\`: 60–115 words vivid everyday scenes (NO front-loaded Bazi jargon dump, NO Markdown \`**\`/bullets).
- Each \`block.highlight_phrase\`: ONE exact verbatim sentence (7–28 words) copied character-for-character from \`block.paragraph\`.

synastry_facts_ast:
${JSON.stringify(compactAst)}`
    : `请续写「${String(compactAst.self_name)}」与「${String(compactAst.partner_name)}」（语境：${String(compactAst.context)}）的合盘深度报告，仅输出第 3、4、5 篇（共 6 块）JSON，自然承接前两篇基调但不要重复前两篇内容。

【前两篇上下文摘要】
${JSON.stringify(priorCh12Summary)}

【章节与自然块数量锁定（仅第 3–5 章共 6 块）】
${JSON.stringify(sectionBlueprint)}

【字数与结构预算】
- 每章 quiet_note：6–14 汉字的盘象轻注；
- 每个 block.subtitle：6–16 汉字的自然问题或状态短句（严禁冒号体、严禁数字编号）；
- 每个 block.paragraph：95–175 汉字（前 28 字不堆叠命理术语，零 Markdown 符号与【】）；
- 每个 block.highlight_phrase：从本块 paragraph 中【逐字原样摘出】1 句核心判断（14–44 汉字）。

synastry_facts_ast:
${JSON.stringify(compactAst)}`;

  const systemPrompt = withSharedSystemPrefix(isEnglish
    ? SYNASTRY_REPORT_SYSTEM_PROMPT_EN
    : SYNASTRY_REPORT_SYSTEM_PROMPT_ZH);
  const maxBytes = isEnglish ? MAX_REPORT_JSON_BYTES_EN : MAX_REPORT_JSON_BYTES;

  const result = await executeWithSingleRepairRetry({
    transport,
    model,
    timeoutMs,
    maxBytes,
    systemPrompt,
    baseUserPrompt,
    executionPlan: input.executionPlan,
    generationConfig: {
      temperature: 0.55,
      topP: 0.9,
      maxOutputTokens: input.executionPlan?.maxOutputTokens ?? 7_500,
      reasoningEffort: input.executionPlan?.reasoningEffort ?? 'low',
      jsonSchema: SYNASTRY_BACKFILL35_REPORT_AI_RESPONSE_SCHEMA,
    },
    locale,
    artifactLabel: 'Synastry backfill_3_to_5 report',
    validate: (parsed) =>
      validateSynastryBackfill3To5Output({
        raw: parsed,
        priorTrialReport: input.priorTrialReport,
        ast: input.ast,
        locale,
      }),
  });

  return {
    report: result.value,
    promptVersion: isEnglish ? `${SYNASTRY_REPORT_PROMPT_EN_VERSION}_backfill35` : `${SYNASTRY_REPORT_PROMPT_VERSION}_backfill35`,
    modelUsed: model,
    metrics: {
      ...result.metrics,
      section_mode: 'full_5',
      backfilled_from_trial2: true,
      duration_ms: Date.now() - startedAt,
    },
  };
}

// ============================================================
// 2. Generate Active Monthly Timing Narrative
// ============================================================

export async function generateSynastryMonthlyWithAi(
  input: GenerateSynastryMonthlyInput,
  transport: AiTransport = realTransport,
): Promise<GenerateSynastryMonthlyOutput> {
  const locale = input.locale ?? input.ast.locale ?? DEFAULT_LOCALE;
  const isEnglish = locale === 'en';
  const model = input.executionPlan?.model ?? readRequiredModel();
  const timeoutMs = readTimeoutMs();
  const startedAt = Date.now();

  const timing = input.ast.timing.active_month_timing;
  const heating = isEnglish ? timing.heating_window_en : timing.heating_window_zh;
  const cautions = isEnglish ? timing.caution_dates_en : timing.caution_dates_zh;

  const monthlyFactsPayload = {
    context: input.ast.context,
    self_name: input.ast.self_name,
    partner_name: input.ast.partner_name,
    precision_disclosure: {
      mode: input.ast.precision_disclosure.mode,
      self_hour_precision: input.ast.precision_disclosure.self_hour_precision,
      partner_hour_precision: input.ast.precision_disclosure.partner_hour_precision,
    },
    liuyue_key: timing.liuyue_key,
    year_gan_zhi: timing.year_gan_zhi,
    month_gan_zhi: timing.month_gan_zhi,
    solar_term_start: timing.solar_term_start,
    solar_term_end: timing.solar_term_end,
    self_month_state: timing.self_month_state,
    partner_month_state: timing.partner_month_state,
    couple_month_trigger: timing.couple_month_trigger,
    couple_month_trigger_note: isEnglish
      ? timing.couple_month_trigger_note_en
      : timing.couple_month_trigger_note_zh,
    heating_window: heating,
    caution_dates: cautions,
    primary_mediator: input.ast.ditiansui.primary_mediator,
  };

  const baseUserPrompt = isEnglish
    ? `Write the Active Monthly Timing card JSON for ${input.ast.self_name} & ${input.ast.partner_name} (context: "${input.ast.context}").
MANDATORY: \`action_banner\` MUST contain the exact substring "${heating.display_label}" and must NOT invent any dates outside [${timing.solar_term_start.date}, ${timing.solar_term_end.inclusive_end_date}].

active_month_timing:
${JSON.stringify(monthlyFactsPayload)}`
    : `请为「${input.ast.self_name}」与「${input.ast.partner_name}」（关系语境：${input.ast.context}）撰写当期流月引动卡 JSON。
铁律：action_banner 必须原样包含精确子串「${heating.display_label}」，且严禁编造 [${timing.solar_term_start.date}, ${timing.solar_term_end.inclusive_end_date}] 之外的任何公历日期。

active_month_timing:
${JSON.stringify(monthlyFactsPayload)}`;

  const result = await executeWithSingleRepairRetry({
    transport,
    model,
    timeoutMs,
    maxBytes: MAX_MONTHLY_JSON_BYTES,
    systemPrompt: withSharedSystemPrefix(
      isEnglish ? SYNASTRY_MONTHLY_SYSTEM_PROMPT_EN : SYNASTRY_MONTHLY_SYSTEM_PROMPT_ZH,
    ),
    baseUserPrompt,
    executionPlan: input.executionPlan,
    generationConfig: {
      temperature: 0.45,
      topP: 0.9,
      maxOutputTokens: input.executionPlan?.maxOutputTokens ?? 3200,
      reasoningEffort: input.executionPlan?.reasoningEffort ?? 'low',
      jsonSchema: SYNASTRY_MONTHLY_AI_RESPONSE_SCHEMA,
    },
    locale,
    artifactLabel: 'Synastry monthly window',
    validate: (parsed) =>
      validateSynastryMonthlyOutput({
        raw: parsed,
        ast: input.ast,
        locale,
      }),
  });

  return {
    monthly: result.value,
    promptVersion: isEnglish ? SYNASTRY_MONTHLY_PROMPT_EN_VERSION : SYNASTRY_MONTHLY_PROMPT_VERSION,
    modelUsed: model,
    metrics: {
      ...result.metrics,
      duration_ms: Date.now() - startedAt,
    },
  };
}

// ============================================================
// 3. Generate Relational Follow-Up Answer
// ============================================================

export async function generateSynastryFollowUpWithAi(
  input: GenerateSynastryFollowUpInput,
  transport: AiTransport = realTransport,
): Promise<GenerateSynastryFollowUpOutput> {
  const locale = input.locale ?? input.ast.locale ?? DEFAULT_LOCALE;
  const isEnglish = locale === 'en';
  const model = input.executionPlan?.model ?? readRequiredModel();
  const timeoutMs = readTimeoutMs();
  const startedAt = Date.now();

  const question = input.question.trim();
  const priorMemory = (input.priorFollowUps ?? []).slice(-6).map((item) => ({
    question: item.question,
    direct_answer: item.direct_answer.slice(0, 320),
    action_tip: item.action_tip ?? null,
  }));

  const payload = {
    context: input.ast.context,
    self_name: input.ast.self_name,
    partner_name: input.ast.partner_name,
    user_question: question,
    report_summary: input.reportSummary?.trim() || null,
    prior_follow_ups: priorMemory,
    synastry_facts_ast: buildCompactSynastryFactsForAi(input.ast, locale),
  };

  const baseUserPrompt = isEnglish
    ? `Answer the user's relationship follow-up question directly, warmly, and concretely in English (zero Chinese characters).
- \`direct_answer\`: 100–220 words, 1–2 crisp natural paragraphs (no markdown bullets or bold).
- \`highlight_phrase\`: ONE exact verbatim sentence (7–28 words) copied character-for-character from \`direct_answer\`.
- \`action_tip\`: ONE low-pressure concrete move for this week (14–42 words).
- \`follow_up_prompts\`: exactly 2 natural next questions (6–20 words each).

context_bundle:
${JSON.stringify(payload)}`
    : `请基于以下双盘确定性 AST、报告核心摘要、当期流月与过往追问记忆，直接、温暖、具体地回答用户的关系追问：
- direct_answer：160–340 汉字（1–2 段自然白话，禁止 Markdown 符号与【】）；
- highlight_phrase：从 direct_answer 中逐字原样摘出的一句核心判断（14–44 汉字）；
- action_tip：1 条低压力、这周就能落地的具体动作（20–68 汉字）；
- follow_up_prompts：恰好 2 条用户接下来最想追问的自然口语问题（14–34 汉字）。

context_bundle:
${JSON.stringify(payload)}`;

  const result = await executeWithSingleRepairRetry({
    transport,
    model,
    timeoutMs,
    maxBytes: MAX_FOLLOWUP_JSON_BYTES,
    systemPrompt: withSharedSystemPrefix(isEnglish
      ? SYNASTRY_FOLLOWUP_SYSTEM_PROMPT_EN
      : SYNASTRY_FOLLOWUP_SYSTEM_PROMPT_ZH),
    baseUserPrompt,
    executionPlan: input.executionPlan,
    generationConfig: {
      temperature: 0.5,
      topP: 0.9,
      maxOutputTokens: input.executionPlan?.maxOutputTokens ?? 3600,
      reasoningEffort: input.executionPlan?.reasoningEffort ?? 'low',
      jsonSchema: SYNASTRY_FOLLOWUP_AI_RESPONSE_SCHEMA,
    },
    locale,
    artifactLabel: 'Synastry follow-up',
    validate: (parsed) =>
      validateSynastryFollowUpOutput({
        raw: parsed,
        ast: input.ast,
        locale,
      }),
  });

  return {
    answer: result.value,
    promptVersion: isEnglish
      ? SYNASTRY_FOLLOWUP_PROMPT_EN_VERSION
      : SYNASTRY_FOLLOWUP_PROMPT_VERSION,
    modelUsed: model,
    metrics: {
      ...result.metrics,
      duration_ms: Date.now() - startedAt,
    },
  };
}

// ============================================================
// 4. Bilingual Rendition Translators (`zh-Hans` <-> `en`)
// ============================================================

export async function renderSynastryReportWithAi(
  input: {
    sourceReport: SynastryReportContentDTO;
    ast: SynastryFactsAST;
    sourceLocale: SupportedLocale;
    targetLocale: SupportedLocale;
    executionPlan?: AiExecutionPlan;
  },
  transport: AiTransport = realTransport,
): Promise<{
  report: SynastryReportContentDTO;
  promptVersion: string;
  outputSchemaVersion: string;
  modelId: string;
  metrics: Record<string, unknown>;
}> {
  const model = input.executionPlan?.model ?? readRequiredModel();
  const timeoutMs = readTimeoutMs();
  const toEnglish = input.targetLocale === 'en';
  const startedAt = Date.now();
  const isTrial2Source = input.sourceReport.sections.slice(2).every((s) => s.blocks.length === 0);
  const sourceSectionsToTranslate = isTrial2Source
    ? input.sourceReport.sections.slice(0, 2)
    : input.sourceReport.sections;

  const systemPrompt = toEnglish
    ? `Rewrite a frozen ZhiZhi ${isTrial2Source ? '2-section' : '5-section'} Synastry Report from Simplified Chinese into warm, idiomatic, emotionally sharp English ("one reading, two languages").
Preserve every relational insight, tone, section key order, and exact block count ${isTrial2Source ? '[2,3]' : '[2,3,2,2,2]'} without inventing conclusions.
STRICT:
- Natural human subtitles (ZERO colon templates or numbering);
- Every non-null \`highlight_phrase\` MUST be copied character-for-character verbatim from its translated \`paragraph\`;
- ZERO Twelve-Lifecycle terms, ZERO MBTI codes, ZERO unknown Hour Pillar fabrication, ZERO Markdown bold/bullets, and ZERO Chinese characters anywhere.
${BAZI_ENGLISH_PROMPT_GLOSSARY_GUIDE}
Output ONLY valid JSON.`
    : `将一份已冻结的知之英文${isTrial2Source ? '两篇' : '五篇'}合盘报告忠实改写为温暖、克制、像挚友聊天的简体中文（“同一份合盘，两种语言”）。
严格保持章节顺序与 ${isTrial2Source ? '[2,3]' : '[2,3,2,2,2]'} 段落结构与原意不变：
- 小标题严禁冒号体或数字编号体；
- 每个非 null 的 highlight_phrase 必须与改写后所在 paragraph 逐字完全一致；
- 严禁十二长生术语、MBTI 代码、编造未知方时柱、Markdown 符号 ** / 【】 / 列表符号。
只输出合法 JSON。`;

  const frozenSource = {
    overall_summary: input.sourceReport.overall_summary,
    sections: sourceSectionsToTranslate.map((sec) => ({
      key: sec.key,
      quiet_note: sec.quiet_note,
      blocks: sec.blocks.map((b) => ({
        subtitle: b.subtitle,
        paragraph: b.paragraph,
        highlight_phrase: b.highlight_phrase,
      })),
    })),
    suggested_questions: input.sourceReport.suggested_questions,
  };

  const baseUserPrompt = JSON.stringify({
    source_locale: input.sourceLocale,
    target_locale: input.targetLocale,
    context: input.ast.context,
    precision_disclosure: {
      self_hour_precision: input.ast.precision_disclosure.self_hour_precision,
      partner_hour_precision: input.ast.precision_disclosure.partner_hour_precision,
    },
    frozen_source_report: frozenSource,
  });

  const result = await executeWithSingleRepairRetry({
    transport,
    model,
    timeoutMs,
    maxBytes: toEnglish ? MAX_REPORT_JSON_BYTES_EN : MAX_REPORT_JSON_BYTES,
    systemPrompt,
    baseUserPrompt,
    executionPlan: input.executionPlan,
    generationConfig: {
      temperature: 0.1,
      topP: 0.9,
      maxOutputTokens: isTrial2Source ? 6_000 : 12_000,
      reasoningEffort: 'low',
      jsonSchema: isTrial2Source
        ? SYNASTRY_TRIAL2_REPORT_AI_RESPONSE_SCHEMA
        : SYNASTRY_REPORT_AI_RESPONSE_SCHEMA,
    },
    locale: input.targetLocale,
    artifactLabel: 'Synastry report rendition',
    validate: (parsed) =>
      isTrial2Source
        ? validateSynastryTrial2ReportOutput({
            raw: parsed,
            ast: input.ast,
            locale: input.targetLocale,
          })
        : validateSynastryReportOutput({
            raw: parsed,
            ast: input.ast,
            locale: input.targetLocale,
          }),
  });

  return {
    report: result.value,
    promptVersion: SYNASTRY_RENDITION_PROMPT_VERSION,
    outputSchemaVersion: SYNASTRY_REPORT_SCHEMA_VERSION,
    modelId: model,
    metrics: {
      ...result.metrics,
      duration_ms: Date.now() - startedAt,
    },
  };
}

export async function renderSynastryMonthlyWithAi(
  input: {
    sourceMonthly: SynastryMonthlyContentDTO;
    ast: SynastryFactsAST;
    sourceLocale: SupportedLocale;
    targetLocale: SupportedLocale;
  },
  transport: AiTransport = realTransport,
): Promise<{
  monthly: SynastryMonthlyContentDTO;
  promptVersion: string;
  outputSchemaVersion: string;
  modelId: string;
  metrics: Record<string, unknown>;
}> {
  const model = readRequiredModel();
  const timeoutMs = readTimeoutMs();
  const toEnglish = input.targetLocale === 'en';
  const startedAt = Date.now();
  const targetHeating = toEnglish
    ? input.ast.timing.active_month_timing.heating_window_en
    : input.ast.timing.active_month_timing.heating_window_zh;

  const systemPrompt = toEnglish
    ? `Faithfully rewrite a frozen ZhiZhi Active Monthly Synastry card into concise, natural English with ZERO Chinese characters.
MANDATORY: \`action_banner\` MUST verbatim include "${targetHeating.display_label}". Zero Twelve-Lifecycle terms, zero MBTI codes, zero Markdown, zero invented dates. Output ONLY valid JSON.`
    : `将已冻结的英文合盘当期流月引动卡忠实改写为紧凑、自然的简体中文。
铁律：action_banner 必须原样包含「${targetHeating.display_label}」；self_state.tag 与 partner_state.tag 各 4 字；严禁十二长生术语、MBTI 代码、Markdown 符号与编造日期。只输出合法 JSON。`;

  const baseUserPrompt = JSON.stringify({
    source_locale: input.sourceLocale,
    target_locale: input.targetLocale,
    required_heating_display_label: targetHeating.display_label,
    frozen_source_monthly: {
      self_state: {
        tag: input.sourceMonthly.self_state.tag,
        body: input.sourceMonthly.self_state.body,
      },
      partner_state: {
        tag: input.sourceMonthly.partner_state.tag,
        body: input.sourceMonthly.partner_state.body,
      },
      action_banner: input.sourceMonthly.action_banner,
      detail_note: input.sourceMonthly.detail_note,
    },
  });

  const result = await executeWithSingleRepairRetry({
    transport,
    model,
    timeoutMs,
    maxBytes: MAX_MONTHLY_JSON_BYTES,
    systemPrompt,
    baseUserPrompt,
    generationConfig: {
      temperature: 0.1,
      topP: 0.9,
      maxOutputTokens: 3200,
      reasoningEffort: 'low',
      jsonSchema: SYNASTRY_MONTHLY_AI_RESPONSE_SCHEMA,
    },
    locale: input.targetLocale,
    artifactLabel: 'Synastry monthly rendition',
    validate: (parsed) =>
      validateSynastryMonthlyOutput({
        raw: parsed,
        ast: input.ast,
        locale: input.targetLocale,
      }),
  });

  return {
    monthly: result.value,
    promptVersion: SYNASTRY_RENDITION_PROMPT_VERSION,
    outputSchemaVersion: SYNASTRY_MONTHLY_SCHEMA_VERSION,
    modelId: model,
    metrics: {
      ...result.metrics,
      duration_ms: Date.now() - startedAt,
    },
  };
}

export async function renderSynastryFollowUpWithAi(
  input: {
    sourceAnswer: SynastryFollowUpAnswerDTO;
    ast: SynastryFactsAST;
    sourceLocale: SupportedLocale;
    targetLocale: SupportedLocale;
  },
  transport: AiTransport = realTransport,
): Promise<{
  answer: SynastryFollowUpAnswerDTO;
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
    ? `Faithfully rewrite a frozen ZhiZhi Synastry Follow-Up answer into natural, warm English with ZERO Chinese characters.
\`highlight_phrase\` MUST be copied verbatim from the rewritten \`direct_answer\`. Zero Twelve-Lifecycle terms, zero MBTI codes, zero Markdown bullets/bold, zero unknown Hour Pillar fabrication. Output ONLY valid JSON.`
    : `将已冻结的英文合盘追问回答忠实改写为自然、温暖的简体中文。
highlight_phrase 必须是改写后 direct_answer 的逐字原样子串。严禁十二长生术语、MBTI 代码、Markdown 符号与编造未知方时柱。只输出合法 JSON。`;

  const baseUserPrompt = JSON.stringify({
    source_locale: input.sourceLocale,
    target_locale: input.targetLocale,
    frozen_source_answer: input.sourceAnswer,
  });

  const result = await executeWithSingleRepairRetry({
    transport,
    model,
    timeoutMs,
    maxBytes: MAX_FOLLOWUP_JSON_BYTES,
    systemPrompt,
    baseUserPrompt,
    generationConfig: {
      temperature: 0.1,
      topP: 0.9,
      maxOutputTokens: 3600,
      reasoningEffort: 'low',
      jsonSchema: SYNASTRY_FOLLOWUP_AI_RESPONSE_SCHEMA,
    },
    locale: input.targetLocale,
    artifactLabel: 'Synastry follow-up rendition',
    validate: (parsed) =>
      validateSynastryFollowUpOutput({
        raw: parsed,
        ast: input.ast,
        locale: input.targetLocale,
      }),
  });

  return {
    answer: result.value,
    promptVersion: SYNASTRY_RENDITION_PROMPT_VERSION,
    outputSchemaVersion: SYNASTRY_FOLLOWUP_SCHEMA_VERSION,
    modelId: model,
    metrics: {
      ...result.metrics,
      duration_ms: Date.now() - startedAt,
    },
  };
}

// ============================================================
// 8-Gate Post-Validator: Report / Monthly / Follow-Up
// ============================================================

export function validateSynastryReportOutput(input: {
  raw: unknown;
  ast: Pick<
    SynastryFactsAST,
    'context' | 'scores' | 'precision_disclosure' | 'mangpai'
  >;
  locale?: SupportedLocale;
}): SynastryReportContentDTO {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const isEnglish = locale === 'en';
  const root = expectRecord(input.raw, 'report');

  // G1: Overall summary
  const overallSummary = expectBoundedProse(
    root.overall_summary,
    'overall_summary',
    locale,
    { minZh: 45, maxZh: 165, minWordsEn: 24, maxWordsEn: 115 },
  );
  assertNoMarkdownArtifacts(overallSummary, 'overall_summary');
  assertNoFrontLoadedJargonDump(overallSummary, 'overall_summary', locale);

  // G1: Sections (exact 5 in locked order, exact block counts [2,3,2,2,2])
  const rawSections = expectArray(root.sections, 'sections', 5, 5);
  let highlightMismatchCount = 0;

  const sections: SynastryReportSectionDTO[] = SYNASTRY_REPORT_SECTION_KEYS.map(
    (expectedKey, secIdx) => {
      const secObj = expectRecord(rawSections[secIdx], `sections[${secIdx}]`);
      if (secObj.key !== expectedKey) {
        throw new SynastryValidationError(
          'G1_STRUCTURE_LENGTH',
          `sections[${secIdx}].key must be "${expectedKey}" (received "${String(secObj.key)}")`,
          `sections[${secIdx}].key`,
        );
      }

      const meta = getSynastrySectionMeta(expectedKey, input.ast.context, locale);
      const quietNote = expectBoundedProse(
        secObj.quiet_note,
        `sections[${secIdx}].quiet_note`,
        locale,
        { minZh: 4, maxZh: 26, minWordsEn: 2, maxWordsEn: 12 },
      );
      assertNoMarkdownArtifacts(quietNote, `sections[${secIdx}].quiet_note`);

      const rawBlocks = expectArray(
        secObj.blocks,
        `sections[${secIdx}].blocks`,
        meta.blockCount,
        meta.blockCount,
      );

      const blocks: SynastryReportBlockDTO[] = rawBlocks.map((rawBlock, bIdx) => {
        const blockPath = `sections[${secIdx}].blocks[${bIdx}]`;
        const bObj = expectRecord(rawBlock, blockPath);

        const subtitle = expectBoundedProse(
          bObj.subtitle,
          `${blockPath}.subtitle`,
          locale,
          { minZh: 4, maxZh: 24, minWordsEn: 2, maxWordsEn: 15 },
        );
        // G3: Anti-colon-disease & anti-numbering on subtitles
        assertNaturalSubtitle(subtitle, `${blockPath}.subtitle`, locale);
        assertNoMarkdownArtifacts(subtitle, `${blockPath}.subtitle`);

        const paragraph = expectBoundedProse(
          bObj.paragraph,
          `${blockPath}.paragraph`,
          locale,
          { minZh: 65, maxZh: 245, minWordsEn: 38, maxWordsEn: 160 },
        );
        // G3: Zero Markdown/form artifacts in paragraph
        assertNoMarkdownArtifacts(paragraph, `${blockPath}.paragraph`);
        // G4: Anti-BaZi-jargon-dump in opening of paragraph
        assertNoFrontLoadedJargonDump(paragraph, `${blockPath}.paragraph`, locale);

        // G2: Exact verbatim highlight_phrase substring calibration
        const resolvedHighlight = resolveHighlightPhrase(
          bObj.highlight_phrase,
          paragraph,
          locale,
        );
        if (!resolvedHighlight.matched) {
          highlightMismatchCount += 1;
        }

        return {
          id: `s${meta.section_number}-b${bIdx + 1}`,
          subtitle,
          paragraph,
          highlight_phrase: resolvedHighlight.value,
        };
      });

      return {
        id: meta.id,
        section_number: meta.section_number,
        key: meta.key,
        jump_pill_label: meta.jump_pill_label,
        section_title: meta.section_title,
        quiet_note: quietNote,
        dot_tone: meta.dot_tone,
        is_locked: false,
        lock_teaser: meta.lock_teaser,
        blocks,
      };
    },
  );

  // G2: >2 mismatched highlights triggers repair retry; <=2 safely downgraded to null
  if (highlightMismatchCount > 2) {
    throw new SynastryValidationError(
      'G2_HIGHLIGHT_SUBSTRING',
      `${highlightMismatchCount} blocks have non-verbatim or out-of-range highlight_phrase (max tolerated degradation is 2)`,
      'sections',
    );
  }

  // G1: Suggested questions (exact 2)
  const rawQuestions = expectArray(root.suggested_questions, 'suggested_questions', 2, 2);
  const suggestedQuestions: [string, string] = [
    expectBoundedProse(rawQuestions[0], 'suggested_questions[0]', locale, {
      minZh: 8,
      maxZh: 44,
      minWordsEn: 4,
      maxWordsEn: 24,
    }),
    expectBoundedProse(rawQuestions[1], 'suggested_questions[1]', locale, {
      minZh: 8,
      maxZh: 44,
      minWordsEn: 4,
      maxWordsEn: 24,
    }),
  ];
  assertNoMarkdownArtifacts(suggestedQuestions[0], 'suggested_questions[0]');
  assertNoMarkdownArtifacts(suggestedQuestions[1], 'suggested_questions[1]');

  // Deterministic total report budget check (G1)
  const totalBodyPieces = [
    overallSummary,
    ...sections.flatMap((s) => s.blocks.map((b) => b.paragraph)),
  ];
  assertReportTotalBudget(totalBodyPieces, locale);

  // Collect all prose entries for G5, G6, G8
  const proseEntries: Array<[string, string]> = [
    ['overall_summary', overallSummary],
    ['suggested_questions[0]', suggestedQuestions[0]],
    ['suggested_questions[1]', suggestedQuestions[1]],
  ];
  sections.forEach((sec, sIdx) => {
    proseEntries.push([`sections[${sIdx}].section_title`, sec.section_title]);
    proseEntries.push([`sections[${sIdx}].jump_pill_label`, sec.jump_pill_label]);
    proseEntries.push([`sections[${sIdx}].quiet_note`, sec.quiet_note]);
    sec.blocks.forEach((b, bIdx) => {
      proseEntries.push([`sections[${sIdx}].blocks[${bIdx}].subtitle`, b.subtitle]);
      proseEntries.push([`sections[${sIdx}].blocks[${bIdx}].paragraph`, b.paragraph]);
      if (b.highlight_phrase) {
        proseEntries.push([
          `sections[${sIdx}].blocks[${bIdx}].highlight_phrase`,
          b.highlight_phrase,
        ]);
      }
    });
  });

  const hasYangRenInEitherChart = Boolean(
    input.ast.mangpai.yangren_interplay.self_yang_ren_branch
    || input.ast.mangpai.yangren_interplay.partner_yang_ren_branch,
  );
  runGlobalProseGates(proseEntries, {
    locale,
    precisionDisclosure: input.ast.precision_disclosure,
    hasYangRenInEitherChart,
  });

  // Deterministic scores & preview_excerpt projection
  const scores: SynastryScoresDTO = input.ast.scores;
  const previewExcerpt = buildSynastryPreviewExcerpt(overallSummary, sections, locale);

  return {
    schema_version: SYNASTRY_REPORT_SCHEMA_VERSION,
    overall_score: scores.overall_score,
    tier_label: scores.tier_label,
    dimensions: scores.dimensions,
    overall_summary: overallSummary,
    preview_excerpt: previewExcerpt,
    sections,
    suggested_questions: suggestedQuestions,
  };
}

function validateReportSectionsSlice(
  rawSections: unknown[],
  expectedKeys: readonly SynastryReportSectionKey[],
  context: SynastryContext,
  locale: SupportedLocale,
): { sections: SynastryReportSectionDTO[]; highlightMismatchCount: number } {
  let highlightMismatchCount = 0;
  const sections: SynastryReportSectionDTO[] = expectedKeys.map((expectedKey, secIdx) => {
    const secObj = expectRecord(rawSections[secIdx], `sections[${secIdx}]`);
    if (secObj.key !== expectedKey) {
      throw new SynastryValidationError(
        'G1_STRUCTURE_LENGTH',
        `sections[${secIdx}].key must be "${expectedKey}" (received "${String(secObj.key)}")`,
        `sections[${secIdx}].key`,
      );
    }

    const meta = getSynastrySectionMeta(expectedKey, context, locale);
    const quietNote = expectBoundedProse(
      secObj.quiet_note,
      `sections[${secIdx}].quiet_note`,
      locale,
      { minZh: 4, maxZh: 26, minWordsEn: 2, maxWordsEn: 12 },
    );
    assertNoMarkdownArtifacts(quietNote, `sections[${secIdx}].quiet_note`);

    const rawBlocks = expectArray(
      secObj.blocks,
      `sections[${secIdx}].blocks`,
      meta.blockCount,
      meta.blockCount,
    );

    const blocks: SynastryReportBlockDTO[] = rawBlocks.map((rawBlock, bIdx) => {
      const blockPath = `sections[${secIdx}].blocks[${bIdx}]`;
      const bObj = expectRecord(rawBlock, blockPath);

      const subtitle = expectBoundedProse(
        bObj.subtitle,
        `${blockPath}.subtitle`,
        locale,
        { minZh: 4, maxZh: 24, minWordsEn: 2, maxWordsEn: 15 },
      );
      assertNaturalSubtitle(subtitle, `${blockPath}.subtitle`, locale);
      assertNoMarkdownArtifacts(subtitle, `${blockPath}.subtitle`);

      const paragraph = expectBoundedProse(
        bObj.paragraph,
        `${blockPath}.paragraph`,
        locale,
        { minZh: 65, maxZh: 245, minWordsEn: 38, maxWordsEn: 160 },
      );
      assertNoMarkdownArtifacts(paragraph, `${blockPath}.paragraph`);
      assertNoFrontLoadedJargonDump(paragraph, `${blockPath}.paragraph`, locale);

      const resolvedHighlight = resolveHighlightPhrase(bObj.highlight_phrase, paragraph, locale);
      if (!resolvedHighlight.matched) {
        highlightMismatchCount += 1;
      }

      return {
        id: `s${meta.section_number}-b${bIdx + 1}`,
        subtitle,
        paragraph,
        highlight_phrase: resolvedHighlight.value,
      };
    });

    return {
      id: meta.id,
      section_number: meta.section_number,
      key: meta.key,
      jump_pill_label: meta.jump_pill_label,
      section_title: meta.section_title,
      quiet_note: quietNote,
      dot_tone: meta.dot_tone,
      is_locked: false,
      lock_teaser: meta.lock_teaser,
      blocks,
    };
  });

  return { sections, highlightMismatchCount };
}

export function validateSynastryTrial2ReportOutput(input: {
  raw: unknown;
  ast: Pick<SynastryFactsAST, 'context' | 'scores' | 'precision_disclosure' | 'mangpai'>;
  locale?: SupportedLocale;
}): SynastryReportContentDTO {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const root = expectRecord(input.raw, 'trial2_report');

  const overallSummary = expectBoundedProse(
    root.overall_summary,
    'overall_summary',
    locale,
    { minZh: 45, maxZh: 165, minWordsEn: 24, maxWordsEn: 115 },
  );
  assertNoMarkdownArtifacts(overallSummary, 'overall_summary');
  assertNoFrontLoadedJargonDump(overallSummary, 'overall_summary', locale);

  const rawSections = expectArray(root.sections, 'sections', 2, 2);
  const { sections: openSections, highlightMismatchCount } = validateReportSectionsSlice(
    rawSections,
    TRIAL2_SECTION_KEYS,
    input.ast.context,
    locale,
  );
  if (highlightMismatchCount > 1) {
    throw new SynastryValidationError(
      'G2_HIGHLIGHT_SUBSTRING',
      `${highlightMismatchCount} blocks have non-verbatim highlight_phrase`,
      'sections',
    );
  }

  const rawQuestions = expectArray(root.suggested_questions, 'suggested_questions', 2, 2);
  const suggestedQuestions: [string, string] = [
    expectBoundedProse(rawQuestions[0], 'suggested_questions[0]', locale, {
      minZh: 8, maxZh: 44, minWordsEn: 4, maxWordsEn: 24,
    }),
    expectBoundedProse(rawQuestions[1], 'suggested_questions[1]', locale, {
      minZh: 8, maxZh: 44, minWordsEn: 4, maxWordsEn: 24,
    }),
  ];
  assertNoMarkdownArtifacts(suggestedQuestions[0], 'suggested_questions[0]');
  assertNoMarkdownArtifacts(suggestedQuestions[1], 'suggested_questions[1]');

  const proseEntries: Array<[string, string]> = [
    ['overall_summary', overallSummary],
    ['suggested_questions[0]', suggestedQuestions[0]],
    ['suggested_questions[1]', suggestedQuestions[1]],
  ];
  openSections.forEach((sec, sIdx) => {
    proseEntries.push([`sections[${sIdx}].section_title`, sec.section_title]);
    proseEntries.push([`sections[${sIdx}].quiet_note`, sec.quiet_note]);
    sec.blocks.forEach((b, bIdx) => {
      proseEntries.push([`sections[${sIdx}].blocks[${bIdx}].subtitle`, b.subtitle]);
      proseEntries.push([`sections[${sIdx}].blocks[${bIdx}].paragraph`, b.paragraph]);
      if (b.highlight_phrase) {
        proseEntries.push([`sections[${sIdx}].blocks[${bIdx}].highlight_phrase`, b.highlight_phrase]);
      }
    });
  });

  const hasYangRenInEitherChart = Boolean(
    input.ast.mangpai.yangren_interplay.self_yang_ren_branch
    || input.ast.mangpai.yangren_interplay.partner_yang_ren_branch,
  );
  runGlobalProseGates(proseEntries, {
    locale,
    precisionDisclosure: input.ast.precision_disclosure,
    hasYangRenInEitherChart,
  });

  const lockedPlaceholders: SynastryReportSectionDTO[] = BACKFILL35_SECTION_KEYS.map((key) => {
    const meta = getSynastrySectionMeta(key, input.ast.context, locale);
    return {
      id: meta.id,
      section_number: meta.section_number,
      key: meta.key,
      jump_pill_label: meta.jump_pill_label,
      section_title: meta.section_title,
      quiet_note: '',
      dot_tone: meta.dot_tone,
      is_locked: true,
      lock_teaser: meta.lock_teaser,
      blocks: [],
    };
  });

  const allSections = [...openSections, ...lockedPlaceholders];
  const scores: SynastryScoresDTO = input.ast.scores;
  const previewExcerpt = buildSynastryPreviewExcerpt(overallSummary, allSections, locale);

  return {
    schema_version: SYNASTRY_REPORT_SCHEMA_VERSION,
    overall_score: scores.overall_score,
    tier_label: scores.tier_label,
    dimensions: scores.dimensions,
    overall_summary: overallSummary,
    preview_excerpt: previewExcerpt,
    sections: allSections,
    suggested_questions: suggestedQuestions,
  };
}

export function validateSynastryBackfill3To5Output(input: {
  raw: unknown;
  priorTrialReport: SynastryReportContentDTO;
  ast: Pick<SynastryFactsAST, 'context' | 'scores' | 'precision_disclosure' | 'mangpai'>;
  locale?: SupportedLocale;
}): SynastryReportContentDTO {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const root = expectRecord(input.raw, 'backfill35_report');
  const rawSections = expectArray(root.sections, 'sections', 3, 3);
  const { sections: newTailSections, highlightMismatchCount } = validateReportSectionsSlice(
    rawSections,
    BACKFILL35_SECTION_KEYS,
    input.ast.context,
    locale,
  );
  if (highlightMismatchCount > 2) {
    throw new SynastryValidationError(
      'G2_HIGHLIGHT_SUBSTRING',
      `${highlightMismatchCount} blocks have non-verbatim highlight_phrase`,
      'sections',
    );
  }

  const proseEntries: Array<[string, string]> = [];
  newTailSections.forEach((sec, sIdx) => {
    proseEntries.push([`sections[${sIdx + 2}].section_title`, sec.section_title]);
    proseEntries.push([`sections[${sIdx + 2}].quiet_note`, sec.quiet_note]);
    sec.blocks.forEach((b, bIdx) => {
      proseEntries.push([`sections[${sIdx + 2}].blocks[${bIdx}].subtitle`, b.subtitle]);
      proseEntries.push([`sections[${sIdx + 2}].blocks[${bIdx}].paragraph`, b.paragraph]);
      if (b.highlight_phrase) {
        proseEntries.push([`sections[${sIdx + 2}].blocks[${bIdx}].highlight_phrase`, b.highlight_phrase]);
      }
    });
  });

  const hasYangRenInEitherChart = Boolean(
    input.ast.mangpai.yangren_interplay.self_yang_ren_branch
    || input.ast.mangpai.yangren_interplay.partner_yang_ren_branch,
  );
  runGlobalProseGates(proseEntries, {
    locale,
    precisionDisclosure: input.ast.precision_disclosure,
    hasYangRenInEitherChart,
  });

  const mergedSections: SynastryReportSectionDTO[] = [
    ...input.priorTrialReport.sections.slice(0, 2).map((sec) => ({
      ...sec,
      is_locked: false,
      lock_teaser: null,
      blocks: sec.blocks.map((b) => ({ ...b })),
    })),
    ...newTailSections,
  ];

  const scores: SynastryScoresDTO = input.ast.scores;
  return {
    schema_version: SYNASTRY_REPORT_SCHEMA_VERSION,
    overall_score: scores.overall_score,
    tier_label: scores.tier_label,
    dimensions: scores.dimensions,
    overall_summary: input.priorTrialReport.overall_summary,
    preview_excerpt: buildSynastryPreviewExcerpt(
      input.priorTrialReport.overall_summary,
      mergedSections,
      locale,
    ),
    sections: mergedSections,
    suggested_questions: input.priorTrialReport.suggested_questions,
  };
}

export function validateSynastryMonthlyOutput(input: {
  raw: unknown;
  ast: Pick<
    SynastryFactsAST,
    'self_name' | 'partner_name' | 'precision_disclosure' | 'timing' | 'mangpai'
  >;
  locale?: SupportedLocale;
}): SynastryMonthlyContentDTO {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const isEnglish = locale === 'en';
  const root = expectRecord(input.raw, 'monthly');
  const timing: SynastryActiveMonthTimingFacts = input.ast.timing.active_month_timing;

  const rawSelf = expectRecord(root.self_state, 'monthly.self_state');
  const rawPartner = expectRecord(root.partner_state, 'monthly.partner_state');

  const selfTag = expectBoundedProse(rawSelf.tag, 'monthly.self_state.tag', locale, {
    minZh: 2,
    maxZh: 8,
    minWordsEn: 1,
    maxWordsEn: 5,
  });
  const selfBody = expectBoundedProse(rawSelf.body, 'monthly.self_state.body', locale, {
    minZh: 14,
    maxZh: 64,
    minWordsEn: 8,
    maxWordsEn: 42,
  });
  const partnerTag = expectBoundedProse(rawPartner.tag, 'monthly.partner_state.tag', locale, {
    minZh: 2,
    maxZh: 8,
    minWordsEn: 1,
    maxWordsEn: 5,
  });
  const partnerBody = expectBoundedProse(rawPartner.body, 'monthly.partner_state.body', locale, {
    minZh: 14,
    maxZh: 64,
    minWordsEn: 8,
    maxWordsEn: 42,
  });
  const actionBanner = expectBoundedProse(root.action_banner, 'monthly.action_banner', locale, {
    minZh: 12,
    maxZh: 56,
    minWordsEn: 6,
    maxWordsEn: 36,
  });
  const detailNote = expectBoundedProse(root.detail_note, 'monthly.detail_note', locale, {
    minZh: 35,
    maxZh: 185,
    minWordsEn: 20,
    maxWordsEn: 125,
  });

  // G3: Zero Markdown / form artifacts
  for (const [p, text] of [
    ['monthly.self_state.tag', selfTag],
    ['monthly.self_state.body', selfBody],
    ['monthly.partner_state.tag', partnerTag],
    ['monthly.partner_state.body', partnerBody],
    ['monthly.action_banner', actionBanner],
    ['monthly.detail_note', detailNote],
  ] as const) {
    assertNoMarkdownArtifacts(text, p);
  }
  assertNoFrontLoadedJargonDump(detailNote, 'monthly.detail_note', locale);

  // G7: Mechanical server overwrite of deterministic dates & strict action_banner alignment
  const heatingWindow = isEnglish ? timing.heating_window_en : timing.heating_window_zh;
  const cautionDates = isEnglish ? timing.caution_dates_en : timing.caution_dates_zh;

  if (!actionBanner.includes(heatingWindow.display_label)) {
    throw new SynastryValidationError(
      'G7_MONTHLY_DATE_ALIGN',
      `monthly.action_banner must verbatim include heating_window.display_label ("${heatingWindow.display_label}")`,
      'monthly.action_banner',
    );
  }

  assertDatesInsideSolarTermRange(
    [
      ['monthly.action_banner', actionBanner],
      ['monthly.detail_note', detailNote],
      ['monthly.self_state.body', selfBody],
      ['monthly.partner_state.body', partnerBody],
    ],
    timing.solar_term_start.date,
    timing.solar_term_end.inclusive_end_date,
  );

  const selfTitle = isEnglish ? 'Your Rhythm This Month' : '本月你的状态';
  const partnerTitle = isEnglish
    ? (hasCjkCharacters(input.ast.partner_name)
      ? 'Their Rhythm This Month'
      : `${input.ast.partner_name}'s Rhythm This Month`)
    : `本月${input.ast.partner_name}的状态`;

  const hasYangRenInEitherChart = Boolean(
    input.ast.mangpai.yangren_interplay.self_yang_ren_branch
    || input.ast.mangpai.yangren_interplay.partner_yang_ren_branch,
  );

  // Run G5, G6, G8 across all prose fields (for English, also verify title & deterministic labels)
  const proseEntries: Array<[string, string]> = [
    ['monthly.self_state.tag', selfTag],
    ['monthly.self_state.body', selfBody],
    ['monthly.partner_state.tag', partnerTag],
    ['monthly.partner_state.body', partnerBody],
    ['monthly.action_banner', actionBanner],
    ['monthly.detail_note', detailNote],
  ];
  runGlobalProseGates(proseEntries, {
    locale,
    precisionDisclosure: input.ast.precision_disclosure,
    hasYangRenInEitherChart,
  });

  return {
    schema_version: SYNASTRY_MONTHLY_SCHEMA_VERSION,
    liuyue_key: timing.liuyue_key,
    display_title: isEnglish ? timing.display_title_en : timing.display_title_zh,
    badge_label: isEnglish ? 'Timing Window' : '动态窗口',
    year_gan_zhi: timing.year_gan_zhi,
    month_gan_zhi: timing.month_gan_zhi,
    solar_range_label: isEnglish ? timing.solar_range_label_en : timing.solar_range_label_zh,
    self_state: {
      title: selfTitle,
      tag: selfTag,
      body: selfBody,
      accent_tone: 'archive_blue',
    },
    partner_state: {
      title: partnerTitle,
      tag: partnerTag,
      body: partnerBody,
      accent_tone: 'rosewood',
    },
    heating_window: heatingWindow,
    caution_dates: cautionDates,
    action_banner: actionBanner,
    detail_note: detailNote,
  };
}

export function validateSynastryFollowUpOutput(input: {
  raw: unknown;
  ast: Pick<SynastryFactsAST, 'precision_disclosure' | 'mangpai'>;
  locale?: SupportedLocale;
}): SynastryFollowUpAnswerDTO {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const root = expectRecord(input.raw, 'follow_up');

  const directAnswer = expectBoundedProse(root.direct_answer, 'follow_up.direct_answer', locale, {
    minZh: 85,
    maxZh: 480,
    minWordsEn: 55,
    maxWordsEn: 310,
  });
  const actionTip = expectBoundedProse(root.action_tip, 'follow_up.action_tip', locale, {
    minZh: 14,
    maxZh: 110,
    minWordsEn: 8,
    maxWordsEn: 65,
  });

  const rawPrompts = expectArray(root.follow_up_prompts, 'follow_up.follow_up_prompts', 2, 2);
  const followUpPrompts: [string, string] = [
    expectBoundedProse(rawPrompts[0], 'follow_up.follow_up_prompts[0]', locale, {
      minZh: 8,
      maxZh: 46,
      minWordsEn: 4,
      maxWordsEn: 24,
    }),
    expectBoundedProse(rawPrompts[1], 'follow_up.follow_up_prompts[1]', locale, {
      minZh: 8,
      maxZh: 46,
      minWordsEn: 4,
      maxWordsEn: 24,
    }),
  ];

  // G3: Zero Markdown / form artifacts
  assertNoMarkdownArtifacts(directAnswer, 'follow_up.direct_answer');
  assertNoMarkdownArtifacts(actionTip, 'follow_up.action_tip');
  assertNoMarkdownArtifacts(followUpPrompts[0], 'follow_up.follow_up_prompts[0]');
  assertNoMarkdownArtifacts(followUpPrompts[1], 'follow_up.follow_up_prompts[1]');

  // G4: Anti-jargon-dump & anti-empty-cliché
  assertNoFrontLoadedJargonDump(directAnswer, 'follow_up.direct_answer', locale);
  if (
    FORBIDDEN_FOLLOWUP_CLICHE_ZH_REGEX.test(directAnswer)
    || FORBIDDEN_FOLLOWUP_CLICHE_ZH_REGEX.test(actionTip)
    || FORBIDDEN_FOLLOWUP_CLICHE_EN_REGEX.test(directAnswer)
    || FORBIDDEN_FOLLOWUP_CLICHE_EN_REGEX.test(actionTip)
  ) {
    throw new SynastryValidationError(
      'G4_ANTI_JARGON_DUMP',
      'Follow-up answer must not use generic cliché filler ("建议你们多沟通" / "just communicate more")',
      'follow_up.action_tip',
    );
  }

  // G2: Exact verbatim highlight_phrase calibration (degrade to null if unmatched so UI never breaks)
  const resolvedHighlight = resolveHighlightPhrase(root.highlight_phrase, directAnswer, locale);

  const hasYangRenInEitherChart = Boolean(
    input.ast.mangpai.yangren_interplay.self_yang_ren_branch
    || input.ast.mangpai.yangren_interplay.partner_yang_ren_branch,
  );

  const proseEntries: Array<[string, string]> = [
    ['follow_up.direct_answer', directAnswer],
    ['follow_up.action_tip', actionTip],
    ['follow_up.follow_up_prompts[0]', followUpPrompts[0]],
    ['follow_up.follow_up_prompts[1]', followUpPrompts[1]],
  ];
  if (resolvedHighlight.value) {
    proseEntries.push(['follow_up.highlight_phrase', resolvedHighlight.value]);
  }

  runGlobalProseGates(proseEntries, {
    locale,
    precisionDisclosure: input.ast.precision_disclosure,
    hasYangRenInEitherChart,
  });

  return {
    schema_version: SYNASTRY_FOLLOWUP_SCHEMA_VERSION,
    direct_answer: directAnswer,
    highlight_phrase: resolvedHighlight.value,
    action_tip: actionTip,
    follow_up_prompts: followUpPrompts,
  };
}

// ============================================================
// Deterministic Projection & Storage Helpers (for synastryService)
// ============================================================

export function buildSynastryPreviewExcerpt(
  overallSummary: string,
  sections: readonly SynastryReportSectionDTO[],
  _locale: SupportedLocale = DEFAULT_LOCALE,
): SynastryReportPreviewExcerptDTO {
  const teaserBlocks = [sections[0], sections[1]]
    .filter((sec): sec is SynastryReportSectionDTO => Boolean(sec && sec.blocks.length > 0))
    .map((sec) => ({
      section_key: sec.key,
      dot_tone: sec.dot_tone,
      subtitle: sec.blocks[0].subtitle,
      paragraph: sec.blocks[0].paragraph,
    }));

  return {
    lead_summary: overallSummary,
    teaser_blocks: teaserBlocks,
  };
}

/**
 * Server-side entitlement projection on a cached full 5-section report:
 * - Members (unlockAll = true): all 5 sections unlocked (`is_locked: false`, full blocks).
 * - Free 1st-partner users (unlockAll = false): sections 1–3 unlocked; sections 4–5 stripped
 *   (`blocks: []`, `is_locked: true`, `lock_teaser` preserved) without mutating cached DB JSON.
 */
export function projectSynastryReportForEntitlement(
  report: SynastryReportContentDTO,
  options: {
    unlockAll: boolean;
    context: SynastryContext;
    locale: SupportedLocale;
    sectionMode?: 'trial_2' | 'full_5';
  },
): {
  report: SynastryReportContentDTO;
  total_sections: number;
  unlocked_sections: number;
  has_locked_sections: boolean;
  locked_section_titles: string[];
  unlock_cta_label: string | null;
} {
  const lockedTitles: string[] = [];
  const isTrial2 = options.sectionMode === 'trial_2'
    || report.sections.slice(2).every((s) => s.blocks.length === 0);

  const projectedSections: SynastryReportSectionDTO[] = report.sections.map((section) => {
    const isUngenerated = section.blocks.length === 0;
    const shouldLock = isUngenerated
      || (!options.unlockAll && (isTrial2 ? section.section_number >= 3 : section.section_number >= 4));
    if (shouldLock) {
      lockedTitles.push(section.section_title);
      const meta = getSynastrySectionMeta(section.key, options.context, options.locale);
      return {
        ...section,
        is_locked: true,
        lock_teaser: section.lock_teaser ?? meta.lock_teaser,
        blocks: [],
      };
    }
    return {
      ...section,
      is_locked: false,
      lock_teaser: null,
      blocks: section.blocks.map((block) => ({ ...block })),
    };
  });

  const unlockedCount = projectedSections.filter((s) => !s.is_locked).length;
  const hasLocked = lockedTitles.length > 0;

  return {
    report: {
      ...report,
      sections: projectedSections,
    },
    total_sections: projectedSections.length,
    unlocked_sections: unlockedCount,
    has_locked_sections: hasLocked,
    locked_section_titles: lockedTitles,
    unlock_cta_label: hasLocked
      ? (isTrial2
        ? (options.locale === 'en'
          ? 'Unlock chapters 3–5 with Credits or Membership'
          : '使用知之筹补全第 3–5 篇，或开通会员解锁全本')
        : (options.locale === 'en'
          ? 'Unlock all 5 sections with Membership or Credits'
          : '开通会员或使用知之筹解锁全本 5 篇解读'))
      : null,
  };
}

export function summarizeSynastryReportForFollowUp(
  report: SynastryReportContentDTO | null | undefined,
): string | null {
  if (!report) return null;
  const sectionNotes = report.sections
    .map((sec) => {
      const highlights = sec.blocks
        .map((b) => b.highlight_phrase || b.subtitle)
        .filter(Boolean)
        .join('；');
      return `${sec.section_title}（${sec.quiet_note}）：${highlights}`;
    })
    .join('\n');
  return `${report.overall_summary}\n${sectionNotes}`.slice(0, 1200);
}

export function parseStoredSynastryReport(value: unknown): SynastryReportContentDTO {
  const root = expectRecord(value, 'stored_synastry_report');
  if (root.schema_version !== SYNASTRY_REPORT_SCHEMA_VERSION) {
    throw new Error('Unsupported synastry report schema_version');
  }
  expectArray(root.sections, 'stored_synastry_report.sections', 5, 5);
  expectArray(root.suggested_questions, 'stored_synastry_report.suggested_questions', 2, 2);
  return root as unknown as SynastryReportContentDTO;
}

export function parseStoredSynastryMonthly(value: unknown): SynastryMonthlyContentDTO {
  const root = expectRecord(value, 'stored_synastry_monthly');
  if (root.schema_version !== SYNASTRY_MONTHLY_SCHEMA_VERSION) {
    throw new Error('Unsupported synastry monthly schema_version');
  }
  expectRecord(root.self_state, 'stored_synastry_monthly.self_state');
  expectRecord(root.partner_state, 'stored_synastry_monthly.partner_state');
  expectRecord(root.heating_window, 'stored_synastry_monthly.heating_window');
  return root as unknown as SynastryMonthlyContentDTO;
}

export function parseStoredSynastryFollowUp(value: unknown): SynastryFollowUpAnswerDTO {
  const root = expectRecord(value, 'stored_synastry_follow_up');
  if (root.schema_version !== SYNASTRY_FOLLOWUP_SCHEMA_VERSION) {
    throw new Error('Unsupported synastry follow-up schema_version');
  }
  if (typeof root.direct_answer !== 'string' || typeof root.action_tip !== 'string') {
    throw new Error('Invalid stored synastry follow-up answer shape');
  }
  expectArray(root.follow_up_prompts, 'stored_synastry_follow_up.follow_up_prompts', 2, 2);
  return root as unknown as SynastryFollowUpAnswerDTO;
}

// ============================================================
// Exported Gate Helper Primitives (for direct unit testing)
// ============================================================

export function resolveHighlightPhrase(
  rawHighlight: unknown,
  paragraph: string,
  locale: SupportedLocale = DEFAULT_LOCALE,
): { value: string | null; matched: boolean } {
  if (rawHighlight === null || rawHighlight === undefined) {
    return { value: null, matched: false };
  }
  if (typeof rawHighlight !== 'string') {
    return { value: null, matched: false };
  }

  const candidates = buildHighlightCalibrationCandidates(rawHighlight);
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (!isHighlightLengthValid(candidate, locale)) continue;
    if (paragraph.includes(candidate)) {
      return { value: candidate, matched: true };
    }
  }
  return { value: null, matched: false };
}

export function assertNaturalSubtitle(
  subtitle: string,
  path: string,
  locale: SupportedLocale = DEFAULT_LOCALE,
): void {
  if (NUMBERED_SUBTITLE_REGEX.test(subtitle)) {
    throw new SynastryValidationError(
      'G3_ANTI_TEMPLATE',
      `${path} must not start with list numbering ("${subtitle}")`,
      path,
    );
  }
  if (
    COLON_TEMPLATE_SUBTITLE_ZH_REGEX.test(subtitle)
    || (locale === 'en' && COLON_TEMPLATE_SUBTITLE_EN_REGEX.test(subtitle))
  ) {
    throw new SynastryValidationError(
      'G3_ANTI_TEMPLATE',
      `${path} violates anti-colon-template rule ("${subtitle}")`,
      path,
    );
  }
}

export function assertNoMarkdownArtifacts(text: string, path: string): void {
  if (MARKDOWN_FORM_ARTIFACT_REGEX.test(text)) {
    throw new SynastryValidationError(
      'G3_ANTI_TEMPLATE',
      `${path} must not contain Markdown bold/headings, form brackets 【】, or bullet/numbered list syntax`,
      path,
    );
  }
}

export function assertNoFrontLoadedJargonDump(
  text: string,
  path: string,
  locale: SupportedLocale = DEFAULT_LOCALE,
): void {
  if (locale === 'en') {
    const opening = text.slice(0, 140);
    const matches = opening.match(HEAVY_BAZI_JARGON_EN_GLOBAL_REGEX) ?? [];
    if (matches.length >= 2) {
      throw new SynastryValidationError(
        'G4_ANTI_JARGON_DUMP',
        `${path} front-loads ${matches.length} technical Bazi terms in its opening`,
        path,
      );
    }
    return;
  }

  const openingZh = Array.from(text).slice(0, 28).join('');
  if (JARGON_DUMP_ZH_REGEX.test(openingZh)) {
    throw new SynastryValidationError(
      'G4_ANTI_JARGON_DUMP',
      `${path} front-loads dense BaZi jargon in the opening 28 characters`,
      path,
    );
  }
}

export function buildCompactSynastryFactsForAi(
  ast: SynastryFactsAST,
  locale?: SupportedLocale,
): Record<string, unknown> {
  const effectiveLocale = locale ?? ast.locale ?? DEFAULT_LOCALE;
  const isEnglish = effectiveLocale === 'en';
  const activeMonth = ast.timing.active_month_timing;
  return {
    engine_version: ast.engine_version,
    context: ast.context,
    self_name: ast.self_name,
    partner_name: ast.partner_name,
    precision_disclosure: {
      mode: ast.precision_disclosure.mode,
      self_hour_precision: ast.precision_disclosure.self_hour_precision,
      partner_hour_precision: ast.precision_disclosure.partner_hour_precision,
      badge: isEnglish
        ? ast.precision_disclosure.badge_text_en
        : ast.precision_disclosure.badge_text_zh,
    },
    scores: ast.scores,
    ziping: {
      self: {
        day_master: ast.ziping.self_profile.day_master,
        day_master_element: ast.ziping.self_profile.day_master_element,
        hour_precision: ast.ziping.self_profile.hour_precision,
        observed_pillars: ast.ziping.self_profile.observed_pillars,
        month_branch: ast.ziping.self_profile.month_branch,
        wuxing_percent: ast.ziping.self_profile.wuxing_percent,
        strength_band: ast.ziping.self_profile.day_master_strength_band,
        pattern_name: isEnglish
          ? ast.ziping.self_profile.pattern_name_en
          : ast.ziping.self_profile.pattern_name,
        pattern_confidence: ast.ziping.self_profile.pattern_confidence,
        favorable_elements: ast.ziping.self_profile.favorable_elements,
        auxiliary_savior_element: ast.ziping.self_profile.auxiliary_savior_element,
        unfavorable_elements: ast.ziping.self_profile.unfavorable_elements,
      },
      partner: {
        day_master: ast.ziping.partner_profile.day_master,
        day_master_element: ast.ziping.partner_profile.day_master_element,
        hour_precision: ast.ziping.partner_profile.hour_precision,
        observed_pillars: ast.ziping.partner_profile.observed_pillars,
        month_branch: ast.ziping.partner_profile.month_branch,
        wuxing_percent: ast.ziping.partner_profile.wuxing_percent,
        strength_band: ast.ziping.partner_profile.day_master_strength_band,
        pattern_name: isEnglish
          ? ast.ziping.partner_profile.pattern_name_en
          : ast.ziping.partner_profile.pattern_name,
        pattern_confidence: ast.ziping.partner_profile.pattern_confidence,
        favorable_elements: ast.ziping.partner_profile.favorable_elements,
        auxiliary_savior_element: ast.ziping.partner_profile.auxiliary_savior_element,
        unfavorable_elements: ast.ziping.partner_profile.unfavorable_elements,
      },
      mutual_nourishment_balance: ast.ziping.mutual_nourishment_balance,
      asymmetry: ast.ziping.asymmetry,
      self_to_partner: {
        net_score: ast.ziping.self_to_partner.net_score,
        supplied_favorable_elements: ast.ziping.self_to_partner.supplied_favorable_elements,
        burdened_unfavorable_elements: ast.ziping.self_to_partner.burdened_unfavorable_elements,
        pattern_rescue: ast.ziping.self_to_partner.pattern_rescue,
        pattern_rescue_note: isEnglish
          ? ast.ziping.self_to_partner.pattern_rescue_note_en
          : ast.ziping.self_to_partner.pattern_rescue_note_zh,
        pattern_damage: ast.ziping.self_to_partner.pattern_damage,
      },
      partner_to_self: {
        net_score: ast.ziping.partner_to_self.net_score,
        supplied_favorable_elements: ast.ziping.partner_to_self.supplied_favorable_elements,
        burdened_unfavorable_elements: ast.ziping.partner_to_self.burdened_unfavorable_elements,
        pattern_rescue: ast.ziping.partner_to_self.pattern_rescue,
        pattern_rescue_note: isEnglish
          ? ast.ziping.partner_to_self.pattern_rescue_note_en
          : ast.ziping.partner_to_self.pattern_rescue_note_zh,
        pattern_damage: ast.ziping.partner_to_self.pattern_damage,
      },
      day_master_interaction: {
        self_stem: ast.ziping.day_master_interaction.self_stem,
        partner_stem: ast.ziping.day_master_interaction.partner_stem,
        is_five_combination: ast.ziping.day_master_interaction.is_five_combination,
        combination_element: ast.ziping.day_master_interaction.combination_element,
        relation_type: ast.ziping.day_master_interaction.relation_type,
        competing_combine: ast.ziping.day_master_interaction.competing_combine,
        competing_direction: ast.ziping.day_master_interaction.competing_direction,
        summary: isEnglish
          ? ast.ziping.day_master_interaction.direction_summary_en
          : ast.ziping.day_master_interaction.direction_summary_zh,
      },
      self_as_taiji: {
        partner_dm_tengod: isEnglish
          ? ast.ziping.self_as_taiji.target_dm_as_observer_tengod_en
          : ast.ziping.self_as_taiji.target_dm_as_observer_tengod,
        top_roles: ast.ziping.self_as_taiji.top_projected_roles.slice(0, 2).map((r) => ({
          ten_god: isEnglish ? r.ten_god_en : r.ten_god,
          theme: isEnglish ? r.theme_en : r.theme_zh,
        })),
      },
      partner_as_taiji: {
        self_dm_tengod: isEnglish
          ? ast.ziping.partner_as_taiji.target_dm_as_observer_tengod_en
          : ast.ziping.partner_as_taiji.target_dm_as_observer_tengod,
        top_roles: ast.ziping.partner_as_taiji.top_projected_roles.slice(0, 2).map((r) => ({
          ten_god: isEnglish ? r.ten_god_en : r.ten_god,
          theme: isEnglish ? r.theme_en : r.theme_zh,
        })),
      },
    },
    tiaohou: {
      self_climate: {
        thermal: ast.tiaohou.self_climate.thermal,
        moisture: ast.tiaohou.self_climate.moisture,
        label: isEnglish ? ast.tiaohou.self_climate.label_en : ast.tiaohou.self_climate.label_zh,
      },
      partner_climate: {
        thermal: ast.tiaohou.partner_climate.thermal,
        moisture: ast.tiaohou.partner_climate.moisture,
        label: isEnglish
          ? ast.tiaohou.partner_climate.label_en
          : ast.tiaohou.partner_climate.label_zh,
      },
      climate_effect: ast.tiaohou.climate_effect,
      climate_amplification_warning: ast.tiaohou.climate_amplification_warning,
      partner_delivers_self_tiaohou: ast.tiaohou.partner_delivers_self_tiaohou,
      self_delivers_partner_tiaohou: ast.tiaohou.self_delivers_partner_tiaohou,
      tiaohou_rescue_score: ast.tiaohou.tiaohou_rescue_score,
    },
    mangpai: {
      top_relations: ast.mangpai.relations.slice(0, 10).map((rel) => ({
        relation_type: rel.relation_type,
        kind: rel.kind,
        self_pillar: rel.self_pillar,
        partner_pillar: rel.partner_pillar,
        self_char: rel.self_char,
        partner_char: rel.partner_char,
        label: isEnglish ? rel.label_en : rel.label_zh,
        subtitle: isEnglish ? rel.subtitle_en : rel.subtitle_zh,
        minor_break_undertone: rel.minor_break_undertone ?? false,
        mitigated_by_combine: rel.mitigated_by_combine ?? false,
        high_voltage_spouse_clash: rel.high_voltage_spouse_clash ?? false,
        punishment_subtype: rel.punishment_subtype ?? null,
      })),
      storage_dynamics: ast.mangpai.storage_dynamics.map((st) => ({
        type: st.type,
        storage_owner: st.storage_owner,
        storage_branch: st.storage_branch,
        storage_element: st.storage_element,
        summary: isEnglish ? st.summary_en : st.summary_zh,
      })),
      lu_interplay: {
        partner_carries_self_lu: ast.mangpai.lu_interplay.partner_carries_self_lu,
        self_carries_partner_lu: ast.mangpai.lu_interplay.self_carries_partner_lu,
        partner_clashes_self_lu: ast.mangpai.lu_interplay.partner_clashes_self_lu,
        self_clashes_partner_lu: ast.mangpai.lu_interplay.self_clashes_partner_lu,
        notes: isEnglish ? ast.mangpai.lu_interplay.notes_en : ast.mangpai.lu_interplay.notes_zh,
      },
      yangren_interplay: {
        has_self_yangren: Boolean(ast.mangpai.yangren_interplay.self_yang_ren_branch),
        has_partner_yangren: Boolean(ast.mangpai.yangren_interplay.partner_yang_ren_branch),
        blade_tames_killing: ast.mangpai.yangren_interplay.blade_tames_killing,
        blade_clashed: ast.mangpai.yangren_interplay.blade_clashed,
        notes: isEnglish
          ? ast.mangpai.yangren_interplay.notes_en
          : ast.mangpai.yangren_interplay.notes_zh,
      },
      xunkong_interplay: {
        void_filled_count: ast.mangpai.xunkong_interplay.void_filled.length,
        void_filled: ast.mangpai.xunkong_interplay.void_filled,
        void_activated: ast.mangpai.xunkong_interplay.void_activated,
      },
    },
    ditiansui: {
      body_strength_dynamics: ast.ditiansui.body_strength_dynamics,
      combined_wuxing_percent: ast.ditiansui.combined_wuxing_percent,
      longest_flow_chain: ast.ditiansui.longest_flow_chain,
      circulation_index: ast.ditiansui.circulation_index,
      muddiness_flags: ast.ditiansui.muddiness_flags,
      primary_mediator: ast.ditiansui.primary_mediator
        ? {
            clashing_elements: ast.ditiansui.primary_mediator.clashing_elements,
            mediator_element: ast.ditiansui.primary_mediator.mediator_element,
            mediator_element_key: ast.ditiansui.primary_mediator.mediator_element_key,
            in_chart_holder: ast.ditiansui.primary_mediator.in_chart_holder,
            behavioral_mapping: isEnglish
              ? ast.ditiansui.primary_mediator.behavioral_mapping_en
              : ast.ditiansui.primary_mediator.behavioral_mapping_zh,
          }
        : null,
    },
    timing: {
      ten_year_sync: {
        start_year: ast.timing.ten_year_sync.start_year,
        end_year: ast.timing.ten_year_sync.end_year,
        mutual_upswing_count: ast.timing.ten_year_sync.mutual_upswing_count,
        complementary_relay_count: ast.timing.ten_year_sync.complementary_relay_count,
        co_consolidation_count: ast.timing.ten_year_sync.co_consolidation_count,
        summary: isEnglish
          ? ast.timing.ten_year_sync.summary_en
          : ast.timing.ten_year_sync.summary_zh,
      },
      active_month: {
        liuyue_key: activeMonth.liuyue_key,
        year_gan_zhi: activeMonth.year_gan_zhi,
        month_gan_zhi: activeMonth.month_gan_zhi,
        couple_month_trigger: activeMonth.couple_month_trigger,
        heating_window: isEnglish ? activeMonth.heating_window_en : activeMonth.heating_window_zh,
        caution_dates: isEnglish ? activeMonth.caution_dates_en : activeMonth.caution_dates_zh,
      },
    },
    shensha_nayin: {
      year_nayin_note: isEnglish
        ? ast.shensha_nayin.year_nayin.note_en
        : ast.shensha_nayin.year_nayin.note_zh,
      day_nayin_note: isEnglish
        ? ast.shensha_nayin.day_nayin.note_en
        : ast.shensha_nayin.day_nayin.note_zh,
      matches: ast.shensha_nayin.matches.map((m) => ({
        code: m.code,
        label: isEnglish ? m.label_en : m.label_zh,
        direction: m.direction,
      })),
    },
  };
}

// ============================================================
// Internal Execution, Self-Repair Retry & Gate Implementations
// ============================================================

async function executeWithSingleRepairRetry<T>(params: {
  transport: AiTransport;
  model: string;
  timeoutMs: number;
  maxBytes: number;
  systemPrompt: string;
  baseUserPrompt: string;
  executionPlan?: AiExecutionPlan;
  generationConfig: {
    temperature: number;
    topP: number;
    maxOutputTokens: number;
    reasoningEffort: 'low' | 'medium' | 'high';
    jsonSchema: object;
  };
  locale: SupportedLocale;
  artifactLabel: string;
  validate: (parsed: unknown) => T;
}): Promise<{ value: T; metrics: Record<string, unknown> }> {
  let providerCalls = 0;
  let totalPromptTokens = 0;
  let totalOutputTokens = 0;
  let totalTokens = 0;
  let repairFeedback: string | null = null;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const userPrompt = repairFeedback
      ? `${params.baseUserPrompt}\n\n${buildRepairAddendum(repairFeedback, params.locale)}`
      : params.baseUserPrompt;

    const providerResponse = await params.transport.generate({
      model: params.model,
      timeoutMs: params.timeoutMs,
      serviceTier: attempt === 1 ? (params.executionPlan?.serviceTier ?? 'default') : 'default',
      enableFlexFallback: attempt === 1 ? (params.executionPlan?.enableFlexFallback ?? false) : false,
      flexFallbackTimeoutMs: params.executionPlan?.flexFallbackTimeoutMs,
      defaultFallbackTimeoutMs: params.executionPlan?.defaultFallbackTimeoutMs,
      maxProviderResponseBytes: 512 * 1024,
      systemPrompt: params.systemPrompt,
      userPrompt,
      generationConfig: {
        ...params.generationConfig,
        temperature: attempt === 2
          ? Math.max(0.15, params.generationConfig.temperature - 0.15)
          : params.generationConfig.temperature,
      },
    });

    providerCalls += 1;
    const usage = readAiUsage(providerResponse);
    if (usage.prompt !== null) totalPromptTokens += usage.prompt;
    if (usage.output !== null) totalOutputTokens += usage.output;
    if (usage.total !== null) totalTokens += usage.total;

    const outputText = readAiText(providerResponse);
    if (Buffer.byteLength(outputText, 'utf8') > params.maxBytes) {
      throw new AiProviderError(
        'response_too_large',
        `${params.artifactLabel} exceeded size limit`,
        true,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(outputText.trim());
    } catch {
      if (attempt === 1) {
        repairFeedback = 'Previous output was not valid JSON. Return strict valid JSON only.';
        continue;
      }
      throw new AiProviderError(
        'invalid_json',
        `${params.artifactLabel} AI output is not valid JSON`,
        true,
      );
    }

    try {
      const validated = params.validate(parsed);
      return {
        value: validated,
        metrics: {
          provider_calls: providerCalls,
          repaired: attempt === 2,
          prompt_tokens: totalPromptTokens || null,
          output_tokens: totalOutputTokens || null,
          total_tokens: totalTokens || null,
        },
      };
    } catch (error) {
      if (error instanceof AiProviderError) throw error;
      const reason = error instanceof Error ? error.message : 'Post-validation gate failed';
      if (attempt === 1) {
        repairFeedback = reason;
        continue;
      }
      throw new AiProviderError('invalid_schema', reason, true);
    }
  }

  throw new AiProviderError('invalid_schema', `${params.artifactLabel} failed validation`, true);
}

function buildRepairAddendum(reason: string, locale: SupportedLocale): string {
  if (locale === 'en') {
    return `[CORRECTION REQUIRED] Your previous draft failed strict post-validation:
${reason}
Regenerate the complete JSON fixing this exact issue while keeping every other rule intact (verbatim highlight_phrase, natural non-colon subtitles, zero Chinese characters, zero Twelve-Lifecycle terms, honest 3-pillar boundaries).`;
  }
  return `【定点修复指令】你上一版草稿未通过确定性后置校验：
${reason}
请严格修复上述问题并重新输出完整合法 JSON（保持逐字匹配的 highlight_phrase、自然无冒号小标题、正文前 28 字不堆叠术语、零十二长生词汇、三柱不编造时柱）。`;
}

function runGlobalProseGates(
  proseEntries: ReadonlyArray<[string, string]>,
  options: {
    locale: SupportedLocale;
    precisionDisclosure: SynastryPrecisionDisclosureDetail;
    hasYangRenInEitherChart: boolean;
  },
): void {
  const isEnglish = options.locale === 'en';
  const hasUnknownHour =
    options.precisionDisclosure.self_hour_precision === 'unknown'
    || options.precisionDisclosure.partner_hour_precision === 'unknown';

  for (const [path, text] of proseEntries) {
    // G5: Twelve-Lifecycle ban, MBTI/meta ban, 5-Yang-Stem YangRen guard
    if (
      FORBIDDEN_TWELVE_LIFECYCLE_ZH_REGEX.test(text)
      || FORBIDDEN_TWELVE_LIFECYCLE_EN_REGEX.test(text)
    ) {
      throw new SynastryValidationError(
        'G5_FORBIDDEN_TERMS',
        `Forbidden 十二长生 / platform term detected in ${path}`,
        path,
      );
    }
    if (FORBIDDEN_MBTI_AND_META_REGEX.test(text)) {
      throw new SynastryValidationError(
        'G5_FORBIDDEN_TERMS',
        `Forbidden MBTI code or internal meta phrasing detected in ${path}`,
        path,
      );
    }
    if (
      !options.hasYangRenInEitherChart
      && (YANG_REN_TERM_ZH_REGEX.test(text) || YANG_REN_TERM_EN_REGEX.test(text))
    ) {
      throw new SynastryValidationError(
        'G5_FORBIDDEN_TERMS',
        `Yang-Ren (阳刃/羊刃) cannot be cited when neither Day Master is a Yang stem (${path})`,
        path,
      );
    }

    // G6: Honest 3-Pillar no-hour-fabrication guard
    if (hasUnknownHour) {
      const strippedZh = text.replace(ALLOWED_HOUR_DISCLOSURE_ZH_REGEX, '');
      const strippedEn = strippedZh.replace(ALLOWED_HOUR_DISCLOSURE_EN_REGEX, '');
      if (
        FORBIDDEN_HOUR_FABRICATION_ZH_REGEX.test(strippedEn)
        || FORBIDDEN_HOUR_FABRICATION_EN_REGEX.test(strippedEn)
      ) {
        throw new SynastryValidationError(
          'G6_THREE_PILLAR_GUARD',
          `Unknown birth hour present (${options.precisionDisclosure.mode}); fabricated Hour Pillar or Children/Late-Life Palace claim detected in ${path}`,
          path,
        );
      }
    }

    // G8: Medical / Financial / Fatalism compliance & English CJK purity
    if (
      FORBIDDEN_MEDICAL_GUARANTEE_ZH_REGEX.test(text)
      || FORBIDDEN_FINANCIAL_GUARANTEE_ZH_REGEX.test(text)
      || FORBIDDEN_FATALISM_ZH_REGEX.test(text)
      || FORBIDDEN_COMPLIANCE_EN_REGEX.test(text)
    ) {
      throw new SynastryValidationError(
        'G8_COMPLIANCE_CJK',
        `Compliance violation (medical / financial guarantee / fatalistic curse) detected in ${path}`,
        path,
      );
    }

    if (isEnglish) {
      try {
        assertEnglishProseHasNoCjk(text, path);
      } catch (err) {
        throw new SynastryValidationError(
          'G8_COMPLIANCE_CJK',
          err instanceof Error ? err.message : `${path} contains Chinese characters`,
          path,
        );
      }
    }
  }
}

function buildReportUserPromptZh(
  compactAst: Record<string, unknown>,
  sectionBlueprint: ReadonlyArray<{ key: string; section_title: string; required_blocks: number }>,
): string {
  return `请根据以下确定性合盘 AST，为「${String(compactAst.self_name)}」与「${String(compactAst.partner_name)}」（语境：${String(compactAst.context)}）撰写完整 5 篇 V4.2 自然分点合盘报告 JSON。

【章节与自然块数量锁定（共 5 章 11 块）】
${JSON.stringify(sectionBlueprint)}

【字数与结构预算】
- overall_summary：65–125 汉字，一段定调总评，先讲关系体感与核心卡点，再给走向定心丸；
- 每章 quiet_note：6–14 汉字的盘象轻注（如「丁壬相合 · 精神同频」）；
- 每个 block.subtitle：6–16 汉字的自然问题或状态短句（严禁冒号体、严禁数字编号）；
- 每个 block.paragraph：95–175 汉字（手机端 4–6 行饱满自然白话，前 28 字不堆叠命理术语，零 Markdown 符号与【】）；
- 每个 block.highlight_phrase：从本块 paragraph 中【逐字原样摘出】1 句最扎心的核心判断（14–44 汉字）；
- suggested_questions：恰好 2 条用户读完最想顺手点击的口语追问（14–34 汉字）。

【各章古典底座锚定】
1. destiny_attraction（2 块）：锚定日干五合/生克 + 天合地合/暗合 + 双向太极初见滤镜 + 神煞辅参；
2. dynamics_power（3 块）：锚定双向十神太极翻转（我看 TA vs TA 看我）+ 谁入谁库 + 体用强弱对比 + 情绪步频差异；
3. sweet_and_landmines（2 块）：锚定盲派六合/三合/暗合高光场景 + 六冲/六穿/三刑真实冷场死穴；
4. practical_complement（2 块）：锚定子平喜用/相神双向滋养账 + 穷通宝鉴寒暖燥湿调候救应 + 禄神互坐/开库；
5. long_term_guidance（2 块）：锚定滴天髓通关用神现实行为映射 + 未来 10 年大运同频/错峰托底节律。

synastry_facts_ast:
${JSON.stringify(compactAst)}`;
}

function buildReportUserPromptEn(
  compactAst: Record<string, unknown>,
  sectionBlueprint: ReadonlyArray<{ key: string; section_title: string; required_blocks: number }>,
): string {
  return `Write the complete 5-section V4.2 Synastry Report JSON in warm, emotionally sharp English (ZERO Chinese characters) for ${String(compactAst.self_name)} and ${String(compactAst.partner_name)} (context: "${String(compactAst.context)}").

[Locked Section Order & Exact Block Counts (5 sections, 11 blocks)]
${JSON.stringify(sectionBlueprint)}

[Word Budgets]
- \`overall_summary\`: 40–85 words framing the real chemistry, friction, and long-term arc.
- Each \`section.quiet_note\`: 3–8 words concise classical cue.
- Each \`block.subtitle\`: 4–11 words natural question or observation (NO colons, NO numbers).
- Each \`block.paragraph\`: 60–115 words vivid everyday scenes (NO front-loaded Bazi jargon dump, NO Markdown \`**\`/bullets).
- Each \`block.highlight_phrase\`: ONE exact verbatim sentence (7–28 words) copied character-for-character from \`block.paragraph\`.
- \`suggested_questions\`: exactly 2 conversational next questions (6–20 words each).

synastry_facts_ast:
${JSON.stringify(compactAst)}`;
}

function buildHighlightCalibrationCandidates(raw: string): string[] {
  const trimmed = raw.trim();
  const strippedOuterQuotes = trimmed.replace(/^[“"「『'‘]+|[”"」』'’]+$/g, '').trim();
  const collapsedSpaces = trimmed.replace(/\s+/g, ' ');
  const strippedAndCollapsed = strippedOuterQuotes.replace(/\s+/g, ' ');
  return Array.from(
    new Set([trimmed, strippedOuterQuotes, collapsedSpaces, strippedAndCollapsed]),
  );
}

function isHighlightLengthValid(candidate: string, locale: SupportedLocale): boolean {
  if (locale === 'en') {
    const words = countWords(candidate);
    return words >= 5 && words <= 32;
  }
  const chars = countChars(candidate);
  return chars >= 12 && chars <= 52;
}

function assertReportTotalBudget(paragraphs: readonly string[], locale: SupportedLocale): void {
  if (locale === 'en') {
    const words = paragraphs.reduce((sum, text) => sum + countWords(text), 0);
    if (words < 500 || words > 2200) {
      throw new SynastryValidationError(
        'G1_STRUCTURE_LENGTH',
        `English report total word count (${words}) out of budget [500, 2200]`,
        'sections',
      );
    }
    return;
  }

  const chars = paragraphs.reduce((sum, text) => sum + countChars(text), 0);
  if (chars < 850 || chars > 3000) {
    throw new SynastryValidationError(
      'G1_STRUCTURE_LENGTH',
      `Chinese report total character count (${chars}) out of budget [850, 3000]`,
      'sections',
    );
  }
}

function assertDatesInsideSolarTermRange(
  entries: ReadonlyArray<readonly [string, string]>,
  startIso: string,
  endIso: string,
): void {
  const startDay = parseIsoDateUtc(startIso);
  const endDay = parseIsoDateUtc(endIso);
  if (startDay === null || endDay === null) return;

  const startYear = Number(startIso.slice(0, 4));
  const endYear = Number(endIso.slice(0, 4));
  const candidateYears = startYear === endYear ? [startYear] : [startYear, endYear];

  const monthNames: Record<string, number> = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  };

  for (const [path, text] of entries) {
    const extracted: Array<{ month: number; day: number; raw: string }> = [];

    for (const match of text.matchAll(/(?<![A-Za-z0-9.])(0?[1-9]|1[0-2])\.(0[1-9]|[12]\d|3[01])(?![0-9])/g)) {
      extracted.push({ month: Number(match[1]), day: Number(match[2]), raw: match[0] });
    }
    for (const match of text.matchAll(/(\d{1,2})月(\d{1,2})[日号]/g)) {
      extracted.push({ month: Number(match[1]), day: Number(match[2]), raw: match[0] });
    }
    for (const match of text.matchAll(
      /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})\b/gi,
    )) {
      const m = monthNames[match[1].slice(0, 3).toLowerCase()];
      if (m) extracted.push({ month: m, day: Number(match[2]), raw: match[0] });
    }

    for (const item of extracted) {
      if (item.month < 1 || item.month > 12 || item.day < 1 || item.day > 31) {
        throw new SynastryValidationError(
          'G7_MONTHLY_DATE_ALIGN',
          `Invalid calendar date "${item.raw}" mentioned in ${path}`,
          path,
        );
      }
      const validYearTimestamps: number[] = [];
      for (const year of candidateYears) {
        const d = new Date(Date.UTC(year, item.month - 1, item.day));
        if (
          d.getUTCFullYear() === year
          && d.getUTCMonth() === item.month - 1
          && d.getUTCDate() === item.day
        ) {
          validYearTimestamps.push(d.getTime());
        }
      }
      if (validYearTimestamps.length === 0) {
        throw new SynastryValidationError(
          'G7_MONTHLY_DATE_ALIGN',
          `Non-existent calendar date "${item.raw}" mentioned in ${path}`,
          path,
        );
      }
      const inRange = validYearTimestamps.some((ts) => ts >= startDay && ts <= endDay);
      if (!inRange) {
        throw new SynastryValidationError(
          'G7_MONTHLY_DATE_ALIGN',
          `Date "${item.raw}" in ${path} is outside active solar term range [${startIso}, ${endIso}]`,
          path,
        );
      }
    }
  }
}

function parseIsoDateUtc(iso: string): number | null {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function expectRecord(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new SynastryValidationError('G1_STRUCTURE_LENGTH', `${path} must be an object`, path);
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
    throw new SynastryValidationError(
      'G1_STRUCTURE_LENGTH',
      `${path} must contain between ${minItems} and ${maxItems} items`,
      path,
    );
  }
  return value;
}

function expectBoundedProse(
  value: unknown,
  path: string,
  locale: SupportedLocale,
  bounds: { minZh: number; maxZh: number; minWordsEn: number; maxWordsEn: number },
): string {
  if (typeof value !== 'string') {
    throw new SynastryValidationError('G1_STRUCTURE_LENGTH', `${path} must be a string`, path);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new SynastryValidationError('G1_STRUCTURE_LENGTH', `${path} must not be empty`, path);
  }

  if (locale === 'en') {
    const words = countWords(trimmed);
    if (words < bounds.minWordsEn || words > bounds.maxWordsEn) {
      throw new SynastryValidationError(
        'G1_STRUCTURE_LENGTH',
        `${path} word count (${words}) must be between ${bounds.minWordsEn} and ${bounds.maxWordsEn}`,
        path,
      );
    }
    return trimmed;
  }

  const chars = countChars(trimmed);
  if (chars < bounds.minZh || chars > bounds.maxZh) {
    throw new SynastryValidationError(
      'G1_STRUCTURE_LENGTH',
      `${path} char count (${chars}) must be between ${bounds.minZh} and ${bounds.maxZh}`,
      path,
    );
  }
  return trimmed;
}

function countChars(text: string): number {
  return Array.from(text.replace(/\s+/g, '')).length;
}

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function readRequiredModel(): string {
  const model = process.env.SYNASTRY_AI_MODEL?.trim()
    || process.env.DAILY_FORTUNE_AI_MODEL?.trim();
  if (!model) {
    throw new AiProviderError(
      'configuration',
      'SYNASTRY_AI_MODEL or DAILY_FORTUNE_AI_MODEL is required',
      false,
    );
  }
  return model;
}

function readTimeoutMs(): number {
  const raw = process.env.SYNASTRY_AI_TIMEOUT_MS?.trim()
    || process.env.DAILY_FORTUNE_AI_TIMEOUT_MS?.trim();
  if (!raw) return DEFAULT_TIMEOUT_MS;
  if (!/^\d+$/.test(raw)) {
    throw new AiProviderError(
      'configuration',
      'SYNASTRY_AI_TIMEOUT_MS must be a positive integer',
      false,
    );
  }
  const timeoutMs = Number(raw);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw new AiProviderError(
      'configuration',
      'SYNASTRY_AI_TIMEOUT_MS must be between 1 and 120000',
      false,
    );
  }
  return timeoutMs;
}
