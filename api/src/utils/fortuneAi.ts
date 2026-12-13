/**
 * 既有 fortune / insights 入口的 AI 生成
 *
 * 职责：根据用户八字信息和今日日柱，一次性生成覆盖模块5（首页）
 * 和模块6（洞察）所需的完整每日运势数据。
 *
 * 统一通过 OpenRouter 调用；缺少配置或生成失败时明确返回错误。
 */

import { BaziProfile } from '../models/BaziProfile';
import { CategoryWeight } from '../models/UserInteraction';
import { AiProviderError, AiTransport, OpenRouterClient, readAiText } from './openRouterClient';

const realTransport = new OpenRouterClient();

// ─────────────────────────────────────────────────────────────
// 返回类型定义（与 simple.md §5/§6 数据结构对齐）
// ─────────────────────────────────────────────────────────────

export interface FollowUpQuestion {
  id?: string;
  question: string;  // 追问问题（10-20字）
  answer: string;    // 答案（150-200字，支持高亮语法）
  category?: string;
  depth?: number;
}

// 统一中型洞察卡片结构（对应 simple.md MediumInsightCard）
// 用于：首页 scenes.advices、洞察页 detail/:category
export interface MediumInsightCard {
  golden_sentence: string;             // 核心金句（5-10字）
  detailed_content: string;            // 详细建议（80-120字，支持高亮语法）
  followUpQuestions: FollowUpQuestion[]; // 追问问题+答案（2个）
  follow_up_questions?: FollowUpQuestion[];
}

export interface SceneAdvice {
  scene: 'career' | 'love' | 'health' | 'overall';
  change_level: '变化较大' | '变化中等' | '变化较小';
  advices: MediumInsightCard[];  // 2张 MediumInsightCard
}

export interface InsightCard {
  category: 'career' | 'love' | 'health' | 'overall';
  title: string;        // 核心金句（5-10字）
  description: string;  // 运势描述（40-60字）
  question: string;     // 引导问题（10-20字）
}

export interface AnalysisItem {
  golden_sentence: string;             // 核心金句（5-10字）
  detailed_content: string;            // 详细建议（80-120字，支持高亮语法）
  followUpQuestions: FollowUpQuestion[]; // 追问问题+答案（2个）
}

export interface DailyFortuneData {
  date: string;              // YYYY-MM-DD，供前端缓存对比
  day_master_card: {
    stem: string;            // 日主天干
    element: string;         // 日主五行
    title: string;           // 今日标题（15-25字）
    tip: string;             // 核心提示（40-60字）
  };
  scenes: SceneAdvice[];     // 2个最相关场景（模块5）
  insight_cards: InsightCard[]; // 5个轮播卡片（模块6）
  analysis: {
    overall: AnalysisItem[];   // 5张 MediumInsightCard
    career: AnalysisItem[];
    love: AnalysisItem[];
    health: AnalysisItem[];
  };
}

// ─────────────────────────────────────────────────────────────
// 工具函数
// ─────────────────────────────────────────────────────────────

/** 获取今日公历日期字符串 YYYY-MM-DD */
function getTodayString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 计算今日流年天干地支（简化版） */
function getTodayGanZhi(): { yearStem: string; yearBranch: string; monthStem: string; monthBranch: string } {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;

  const stems = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
  const branches = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];

  const yearStem = stems[(year - 4) % 10];
  const yearBranch = branches[(year - 4) % 12];

  // 月支：寅月（1月）为起点，依次推算
  const monthBranchIndex = (month + 1) % 12;
  const monthBranch = branches[monthBranchIndex];
  // 月干根据年干推算（五虎遁年起月）
  const yearStemIndex = (year - 4) % 10;
  const monthStemBase = [2, 4, 6, 8, 0, 2, 4, 6, 8, 0][yearStemIndex];
  const monthStem = stems[(monthStemBase + month - 1) % 10];

  return { yearStem, yearBranch, monthStem, monthBranch };
}

/** 构建八字上下文字符串（注入 prompt） */
function buildBaziContext(profile: BaziProfile, weights: CategoryWeight[]): string {
  const w = profile.wuxing_analysis;
  const { yearStem, yearBranch, monthStem, monthBranch } = getTodayGanZhi();

  const weightHint = weights.length > 0
    ? `用户近期最感兴趣的方向：${weights.slice(0, 3).map(x => `${x.category}(${x.count}次)`).join('、')}，请适当增加这些方向的内容深度。`
    : '';

  return `
【用户八字】
姓名：${profile.name}，性别：${profile.gender === 'male' ? '男' : '女'}
四柱：${profile.bazi_year_stem}${profile.bazi_year_branch}年 ${profile.bazi_month_stem}${profile.bazi_month_branch}月 ${profile.bazi_day_stem}${profile.bazi_day_branch}日 ${profile.bazi_hour_stem || '?'}${profile.bazi_hour_branch || '?'}时
日主：${profile.day_master}（${profile.day_master_element}）
五行：金${w?.金 || 0} 木${w?.木 || 0} 水${w?.水 || 0} 火${w?.火 || 0} 土${w?.土 || 0}，旺：${w?.dominant || '无'}，缺：${w?.lacking?.join('、') || '无'}

【今日运势背景】
流年：${yearStem}${yearBranch}年，流月：${monthStem}${monthBranch}月
${weightHint}
`.trim();
}

// ─────────────────────────────────────────────────────────────
// 调用 OpenRouter API
// ─────────────────────────────────────────────────────────────

async function callAi(prompt: string, transport: AiTransport): Promise<string> {
  const model = process.env.DAILY_FORTUNE_AI_MODEL?.trim();
  if (!model) throw new AiProviderError('configuration', 'DAILY_FORTUNE_AI_MODEL is required', false);
  const response = await transport.generate({
    model, timeoutMs: 90_000,
    systemPrompt: '按照用户提供的命理事实和输出要求回答。', userPrompt: prompt,
    generationConfig: { temperature: 0.75, topP: 0.95, maxOutputTokens: 4096, reasoningEffort: 'low' },
  });
  return readAiText(response).trim();
}

// ─────────────────────────────────────────────────────────────
// 主函数：生成每日完整运势数据
// ─────────────────────────────────────────────────────────────

export async function generateDailyFortune(
  profile: BaziProfile,
  weights: CategoryWeight[] = [],
  transport: AiTransport = realTransport
): Promise<DailyFortuneData> {

  const baziContext = buildBaziContext(profile, weights);
  const today = getTodayString();

  const prompt = `
你是一位精通八字命理的专业命理师。请根据用户八字和今日运势，生成完整的每日分析数据。

${baziContext}

请严格按照以下 JSON 格式输出（只输出 JSON，不要任何其他内容）：

{
  "date": "${today}",
  "day_master_card": {
    "stem": "日主天干（1字）",
    "element": "日主五行（1字，金/木/水/火/土）",
    "title": "今日运势标题（15-25字，结合今日流年流月与日主关系）",
    "tip": "核心提示（40-60字，具体实用）"
  },
  "scenes": [
    {
      "scene": "career（从 career/love/health/overall 中选今日最相关的2个）",
      "change_level": "变化较大/变化中等/变化较小",
      "advices": [
        { "golden_sentence": "核心金句（5-10字）", "detailed_content": "详细内容（80-120字）", "followUpQuestions": [{"question": "追问问题1（10-20字）", "answer": "答案（150-200字）"}, {"question": "追问问题2", "answer": "答案"}] },
        { "golden_sentence": "核心金句（5-10字）", "detailed_content": "详细内容（80-120字）", "followUpQuestions": [{"question": "追问问题1", "answer": "答案"}, {"question": "追问问题2", "answer": "答案"}] }
      ]
    },
    {
      "scene": "第二个场景",
      "change_level": "变化较大/变化中等/变化较小",
      "advices": [
        { "golden_sentence": "核心金句", "detailed_content": "详细内容", "followUpQuestions": [{"question": "追问问题1", "answer": "答案"}, {"question": "追问问题2", "answer": "答案"}] },
        { "golden_sentence": "核心金句", "detailed_content": "详细内容", "followUpQuestions": [{"question": "追问问题1", "answer": "答案"}, {"question": "追问问题2", "answer": "答案"}] }
      ]
    }
  ],
  "insight_cards": [
    { "category": "overall", "title": "核心金句（5-10字）", "description": "运势描述（40-60字）", "question": "引导问题（10-20字）" },
    { "category": "career", "title": "核心金句", "description": "运势描述", "question": "引导问题" },
    { "category": "love", "title": "核心金句", "description": "运势描述", "question": "引导问题" },
    { "category": "health", "title": "核心金句", "description": "运势描述", "question": "引导问题" }
  ],
  "analysis": {
    "overall": [
      { "golden_sentence": "核心金句（5-10字）", "detailed_content": "详细建议（80-120字，可用 [关键词]{highlight} 标注重点）", "followUpQuestions": [{"question": "追问问题1（10-20字）", "answer": "答案（150-200字）"}, {"question": "追问问题2", "answer": "答案"}] },
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] },
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] },
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] },
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] }
    ],
    "career": [
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] },
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] },
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] },
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] },
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] }
    ],
    "love": [
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] },
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] },
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] },
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] },
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] }
    ],
    "health": [
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] },
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] },
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] },
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] },
      { "golden_sentence": "", "detailed_content": "", "followUpQuestions": [{"question": "", "answer": ""}, {"question": "", "answer": ""}] }
    ]
  }
}

要求：
1. 内容要基于用户的日主和五行特点，不能泛泛而谈
2. 结合今日流年流月与命盘的关系给出具体分析
3. 语气温和积极，避免过于负面的表述
4. 高亮语法 [关键词]{highlight} 每段最多使用2次
`;

  const raw = await callAi(prompt, transport);
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new AiProviderError('invalid_json', 'AI 返回内容无法解析为 JSON', true);
  return JSON.parse(jsonMatch[0]) as DailyFortuneData;
}

export async function generateDrilldownAnswer(
  profile: BaziProfile,
  question: string,
  context: string,
  transport: AiTransport = realTransport,
): Promise<string> {

  const baziContext = buildBaziContext(profile, []);
  const prompt = `
你是一位谨慎、温和的八字命理分析助手。用户只能从系统生成的问题中选择追问，不是开放聊天。

${baziContext}

【当前上下文】
${context}

【用户选择的问题】
${question}

请用 120-180 字回答。要求：
1. 只回答这个问题，不扩展到医疗、金融、法律确定性建议。
2. 用建议性语言，不做绝对断言。
3. 内容要具体可执行。
4. 只输出正文，不要 JSON。
`;

  return callAi(prompt, transport);
}
