import { createHash } from 'node:crypto';
import type { BaziProfile } from '../../models/BaziProfile';
import {
  SYNASTRY_ENGINE_VERSION,
  SynastryActiveMonthPreviewDTO,
  SynastryAnchorHint,
  SynastryContext,
  SynastryElementKey,
  SynastryElementZh,
  SynastryEngineChartPayload,
  SynastryEngineComputationResult,
  SynastryFactsAST,
  SynastryFiveElementItemDTO,
  SynastryFiveElementsDTO,
  SynastryHourPrecision,
  SynastryObservedPillar,
  SynastryPerspectiveDTO,
  SynastryPillarDTO,
  SynastryPrecisionDisclosureDTO,
  SynastryProfileSnapshotDTO,
  SynastryVisualLinkDTO,
  CrossPillarRelationFact,
} from '../../models/Synastry';
import { SupportedLocale, parseOptionalLocale } from '../locale';
import {
  getContextLabel,
  getContextLens,
  getDimensionLabel,
  getReportSectionBlueprints,
  getTierLabel,
  SYNASTRY_CONTEXT_LENSES,
} from './contextLens';
import { evaluateDiTianSuiSynastry } from './ditiansui';
import { computeXunKongPair, evaluateMangpaiSynastry, STORAGE_ELEMENT_BY_BRANCH } from './mangpai';
import { computeSynastryScores } from './scoring';
import {
  buildPrecisionDisclosure,
  clamp,
  computeTenGod,
  detectKnownBirthHour,
  ELEMENT_KEY_TO_EN,
  ELEMENT_KEY_TO_ZH,
  ELEMENT_ZH_TO_EN,
  ELEMENT_ZH_TO_KEY,
  englishSafeDisplayName,
  extractObservedPillars,
  formatDayMaster,
  PILLAR_LABEL_EN,
  PILLAR_LABEL_ZH,
  projectActualNatalChart,
  resolveNormalizedChartForProfile,
  romanizeChar,
  romanizeGanZhi,
  round2,
  sanitizeShortTag,
  tenGodToEn,
} from './shared';
import {
  evaluateShenShaNaYinSynastry,
  HONGLUAN_BY_YEAR_BRANCH,
  PEACH_BLOSSOM_BY_BRANCH,
  SHENSHA_NAYIN_HARD_CAP,
  TIANXI_BY_YEAR_BRANCH,
  YINCHAYANGCUO_DAY_PILLARS,
} from './shenshaNayin';
import { evaluateTiaoHouSynastry, QIONG_TONG_TABLE } from './tiaohou';
import { evaluateTimingSynastry } from './timing';
import { evaluateZipingSynastry } from './ziping';

export {
  buildPrecisionDisclosure,
  computeXunKongPair,
  detectKnownBirthHour,
  getContextLabel,
  getContextLens,
  getDimensionLabel,
  getReportSectionBlueprints,
  getTierLabel,
  HONGLUAN_BY_YEAR_BRANCH,
  PEACH_BLOSSOM_BY_BRANCH,
  projectActualNatalChart,
  QIONG_TONG_TABLE,
  SHENSHA_NAYIN_HARD_CAP,
  STORAGE_ELEMENT_BY_BRANCH,
  SYNASTRY_CONTEXT_LENSES,
  TIANXI_BY_YEAR_BRANCH,
  YINCHAYANGCUO_DAY_PILLARS,
};

export interface ComputeSynastryEngineInput {
  selfProfile: BaziProfile;
  partnerProfile: BaziProfile;
  /** Optional pre-calculated chart override for self (defaults to `selfProfile.full_chart`). */
  selfChart?: any;
  /** Optional pre-calculated chart override for partner (defaults to `partnerProfile.full_chart`). */
  partnerChart?: any;
  context?: SynastryContext;
  locale?: SupportedLocale;
  /** Reference instant or `YYYY-MM-DD` date in `Asia/Shanghai`. Defaults to `new Date()`. */
  now?: Date | string;
  /** Optional explicit solar-term month key `YYYY-干支` (e.g. `'2026-庚子'`). */
  liuyueKey?: string;
}

/**
 * Deterministic 64-char SHA-256 cache key over pair identity, context,
 * birth-hour precision, and actual observed pillars (never synthetic noon fallback).
 */
export function computeSynastryInputHash(params: {
  selfProfileId: string;
  partnerProfileId: string;
  context: SynastryContext;
  selfHourPrecision: SynastryHourPrecision;
  partnerHourPrecision: SynastryHourPrecision;
  selfGender: string;
  partnerGender: string;
  selfPillars: SynastryObservedPillar[];
  partnerPillars: SynastryObservedPillar[];
  selfStartDate?: string;
  partnerStartDate?: string;
}): string {
  const payload = {
    v: SYNASTRY_ENGINE_VERSION,
    self_id: params.selfProfileId,
    partner_id: params.partnerProfileId,
    context: params.context,
    self_precision: params.selfHourPrecision,
    partner_precision: params.partnerHourPrecision,
    self_gender: params.selfGender,
    partner_gender: params.partnerGender,
    self_pillars: params.selfPillars.map((p) => `${p.position}:${p.gan_zhi}`),
    partner_pillars: params.partnerPillars.map((p) => `${p.position}:${p.gan_zhi}`),
    self_start: params.selfStartDate || '',
    partner_start: params.partnerStartDate || '',
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function normalizeGender(raw: unknown): 'male' | 'female' | 'unknown' {
  if (raw === 'male' || raw === 'female') return raw;
  return 'unknown';
}

function buildProfileSnapshotDTO(params: {
  profile: BaziProfile;
  observedPillars: SynastryObservedPillar[];
  hourPrecision: SynastryHourPrecision;
  otherDayMaster: string;
  isSelf: boolean;
  locale: SupportedLocale;
}): SynastryProfileSnapshotDTO {
  const { profile, observedPillars, hourPrecision, otherDayMaster, isSelf, locale } = params;
  const dayPillar = observedPillars.find((p) => p.position === 'day')!;
  const byPos = new Map(observedPillars.map((p) => [p.position, p]));

  const positions: Array<'year' | 'month' | 'day' | 'hour'> = ['year', 'month', 'day', 'hour'];
  const pillars = positions.map((pos, idx): SynastryPillarDTO => {
    const found = byPos.get(pos);
    const label = locale === 'en' ? PILLAR_LABEL_EN[pos] : PILLAR_LABEL_ZH[pos];

    if (!found || (pos === 'hour' && hourPrecision === 'unknown')) {
      return {
        position: pos,
        index: idx,
        label,
        stem: '',
        branch: '',
        stem_element: '',
        branch_element: '',
        natal_ten_god: locale === 'en' ? '3-Pillar mode' : '按三柱推演',
        taiji_ten_god_from_other: '',
        is_unknown: true,
      };
    }

    const taijiTenGodZh = computeTenGod(otherDayMaster, found.stem);
    return {
      position: pos,
      index: idx,
      label,
      stem: locale === 'en' ? romanizeChar(found.stem) : found.stem,
      branch: locale === 'en' ? romanizeChar(found.branch) : found.branch,
      stem_element: ELEMENT_ZH_TO_KEY[found.stem_element],
      branch_element: ELEMENT_ZH_TO_KEY[found.branch_element],
      natal_ten_god: locale === 'en' ? tenGodToEn(found.natal_ten_god) : found.natal_ten_god,
      taiji_ten_god_from_other: locale === 'en' ? tenGodToEn(taijiTenGodZh) : taijiTenGodZh,
      is_unknown: false,
    };
  }) as [SynastryPillarDTO, SynastryPillarDTO, SynastryPillarDTO, SynastryPillarDTO];

  const name = (profile.name || '').trim() || (isSelf ? (locale === 'en' ? 'Me' : '我') : (locale === 'en' ? 'Partner' : '对方'));
  const shortTag = isSelf
    ? locale === 'en'
      ? 'Me'
      : '我'
    : locale === 'en'
      ? englishSafeDisplayName(sanitizeShortTag(name, 'Partner'), 'Partner')
      : sanitizeShortTag(name, '对方');

  return {
    profile_id: profile.id,
    name,
    short_tag: shortTag,
    gender: normalizeGender(profile.gender),
    day_master: formatDayMaster(dayPillar.stem, locale),
    day_master_stem: locale === 'en' ? romanizeChar(dayPillar.stem) : dayPillar.stem,
    day_master_element: ELEMENT_ZH_TO_KEY[dayPillar.stem_element],
    day_pillar: locale === 'en' ? romanizeGanZhi(dayPillar.gan_zhi) : dayPillar.gan_zhi,
    day_stem: locale === 'en' ? romanizeChar(dayPillar.stem) : dayPillar.stem,
    day_branch: locale === 'en' ? romanizeChar(dayPillar.branch) : dayPillar.branch,
    hour_precision: hourPrecision,
    precision_subtitle:
      hourPrecision === 'known'
        ? locale === 'en'
          ? 'Full 4 Pillars'
          : '四柱完整'
        : locale === 'en'
          ? 'Birth hour omitted · 3-Pillar'
          : '时辰未填 · 按三柱推演',
    pillars,
  };
}

function buildLinkExplanation(
  rel: CrossPillarRelationFact,
  selfName: string,
  partnerName: string,
  context: SynastryContext,
  locale: SupportedLocale,
): { selfView: string; partnerView: string } {
  const isBiz = context === 'business';
  const isFriend = context === 'close_friend';
  const pTag =
    locale === 'en'
      ? englishSafeDisplayName(sanitizeShortTag(partnerName, 'your partner'), 'your partner')
      : sanitizeShortTag(partnerName, '对方');
  const sTag =
    locale === 'en'
      ? englishSafeDisplayName(sanitizeShortTag(selfName, 'you'), 'you')
      : sanitizeShortTag(selfName, '你');

  if (locale === 'en') {
    switch (rel.relation_type) {
      case 'heaven_earth_harmony':
        return {
          selfView: `Both stem and branch lock in harmony here—you and ${pTag} click quickly and share effortless wavelength in everyday decisions.`,
          partnerView: `From ${pTag}'s side, being around ${sTag} feels remarkably easy and natural, lowering guard almost immediately.`,
        };
      case 'stem_five_combination':
        return {
          selfView: isBiz
            ? `Your core stems form a natural five-stem union, making strategy talks with ${pTag} intuitive and low-friction.`
            : `Your core stems form a natural five-stem union—even casual everyday chats with ${pTag} carry warmth and easy understanding.`,
          partnerView: isBiz
            ? `${pTag} finds working alongside ${sTag} unusually clear and energizing when goals are shared openly.`
            : `To ${pTag}, talking with ${sTag} feels remarkably effortless; relaxed day-to-day sharing draws them closer.`,
        };
      case 'branch_six_combination':
        return {
          selfView: rel.minor_break_undertone
            ? `A close six-harmony bond makes you and ${pTag} naturally compatible in taste and daily rhythm, with only tiny habit quirks to laugh off.`
            : `This six-harmony link helps you and ${pTag} sync smoothly over meals, plans, and practical everyday details.`,
          partnerView: rel.minor_break_undertone
            ? `${pTag} genuinely enjoys your steady rhythm and warmth, even if small routine details occasionally need a light compromise.`
            : `${pTag} responds warmly to your thoughtful, unhurried pace—shared small plans bring you closer fastest.`,
        };
      case 'branch_three_harmony':
      case 'branch_three_meeting':
        return {
          selfView: `Your charts complete a full elemental trio together, giving you and ${pTag} strong collective momentum when aiming at one shared goal.`,
          partnerView: `${pTag} feels lifted and energized by the shared momentum you create together—you get far more done side by side.`,
        };
      case 'branch_hidden_combination':
        return {
          selfView: `A subtle hidden affinity creates unspoken understanding with ${pTag}—even quiet gestures carry real warmth.`,
          partnerView: `${pTag} quietly notices and appreciates your subtle care, even when they do not put it into big words right away.`,
        };
      case 'branch_half_harmony':
        return {
          selfView: `A supportive half-harmony softens rough edges and helps you and ${pTag} build steady comfort over time.`,
          partnerView: `${pTag} feels a gentle, steady pull toward your pacing whenever conversations stay warm and open.`,
        };
      case 'fuyin':
        return {
          selfView: `Sharing an identical pillar brings instant mirror familiarity with ${pTag}, though you may both share the same blind spots when stressed.`,
          partnerView: `${pTag} sees a familiar reflection in ${sTag}; remembering not to double down on the same worry keeps things smooth.`,
        };
      case 'heaven_earth_clash':
      case 'branch_six_clash':
        return {
          selfView: isBiz
            ? `A direct branch clash highlights a real difference in execution speed with ${pTag}; set clear checkpoints instead of rushing alignment.`
            : `You prefer clear, direct emotional feedback, while ${pTag} instinctively steps back half a beat to process—a tempo gap rather than coldness.`,
          partnerView: isBiz
            ? `To ${pTag}, your decisive pace can feel abrupt when timelines are tight; giving brief prep notice keeps collaboration sharp.`
            : `From ${pTag}'s side, your vivid directness feels intense in the moment; they simply need half a beat to digest before answering thoughtfully.`,
        };
      case 'branch_six_harm':
        return {
          selfView: `A subtle six-harm pattern means small unspoken expectations can linger quietly with ${pTag}; naming minor feelings early clears the air fast.`,
          partnerView: `${pTag} can quietly hold onto small misunderstandings rather than arguing openly—gentle reassurance melts tension right away.`,
        };
      case 'branch_punishment':
        return {
          selfView: isFriend
            ? `Branch friction shows up when both of you hold tightly to principles—keeping tone light prevents unnecessary stalemates.`
            : `Branch friction surfaces when expectations tighten; easing off perfectionism keeps warmth flowing between you and ${pTag}.`,
          partnerView: `${pTag} may feel quietly pressured when details are scrutinized too closely; keeping space for trial and error helps them relax.`,
        };
      case 'stem_clash_control':
        return {
          selfView: `Direct stem tension makes debates with ${pTag} lively and candid—great for honesty when paired with a warm tone.`,
          partnerView: `${pTag} respects your candid clarity, yet softens much faster when feedback leads with appreciation.`,
        };
      default:
        return {
          selfView: `A light friction link reminds you and ${pTag} to laugh off tiny habit differences rather than letting trivia pile up.`,
          partnerView: `${pTag} simply operates on slightly different micro-habits; staying flexible on small routines keeps the bond bright.`,
        };
    }
  }

  // zh-Hans warm, grounded human prose (zero colon-template, zero 十二长生)
  switch (rel.relation_type) {
    case 'heaven_earth_harmony':
      return {
        selfView: `天干地支双重合拍，你和${pTag}从初聊到日常细节都自带默契，待在一起格外省力舒展。`,
        partnerView: `在${pTag}的体感里，和你相处几乎不用端着或反复试探，很容易自然放下防备向你靠近。`,
      };
    case 'stem_five_combination':
      return {
        selfView: isBiz
          ? `核心天干天然五合，你和${pTag}聊方向、对思路很少费劲，彼此很快就能听懂弦外之音。`
          : `天干天然五合，初聊便有不用多解释也懂彼此的磁力，越聊日常细节越觉得有温度。`,
        partnerView: isBiz
          ? `在${pTag}眼里，和你搭档沟通效率格外高，只要把目标摊开说清就很容易一拍即合。`
          : `在${pTag}眼中，和你聊天格外省力且有温度；越是轻松分享日常感受，${pTag}越容易主动靠近。`,
      };
    case 'branch_six_combination':
      return {
        selfView: rel.minor_break_undertone
          ? `地支六合让你们在审美趣味与日常相处上极易一拍即合，偶尔的小习惯差异轻松带过反而更显亲近。`
          : `你的细腻共情能接住${pTag}的真实节奏，一起吃饭看展、聊具体生活琐事最容易拉近距离。`,
        partnerView: rel.minor_break_undertone
          ? `${pTag}很吃你舒服自然的相处方式，哪怕小事上偶有轻微摩擦，也不影响骨子里的亲近感。`
          : `${pTag}很吃你细腻克制的照顾方式；不用大张旗鼓，一起做件具体生活小事最能让${pTag}舒展。`,
      };
    case 'branch_three_harmony':
    case 'branch_three_meeting':
      return {
        selfView: `你们双盘跨柱凑成合局，只要把注意力放在同一件具体目标上，彼此都能把对方的气场托起来。`,
        partnerView: `在${pTag}的感受里，和你并肩推进事情时明显更有底气，两个人凑在一起比各自单干顺得多。`,
      };
    case 'branch_hidden_combination':
      return {
        selfView: `地支暗合带来一种不便明说却彼此心照不宣的偏爱，很多细微情绪不用挑明对方也能悄悄接住。`,
        partnerView: `${pTag}虽然嘴上不一定总挂着甜话，但心里其实一直默默记着你的好与细腻关照。`,
      };
    case 'branch_half_harmony':
      return {
        selfView: `地支半合让你们在相处中自带顺承感，越往后熟悉越容易在日常小事里攒下踏实信任。`,
        partnerView: `在${pTag}眼里，和你相处有种循序渐进的安心感，不急不躁反而越来越合拍。`,
      };
    case 'fuyin':
      return {
        selfView: `同柱伏吟像照镜子一样熟悉，你和${pTag}很容易一眼懂彼此的顾虑，只需留意别在低谷时一起钻牛角尖。`,
        partnerView: `${pTag}在你身上看到了很像自己的地方，既亲切有共鸣，也需要彼此偶尔换个角度互相拉一把。`,
      };
    case 'heaven_earth_clash':
    case 'branch_six_clash':
      return {
        selfView: isBiz
          ? `地支相冲意味着你和${pTag}拍板与推进的步频天生差了半拍，重要事项提前透风留缓冲比临时催结论管用得多。`
          : `你习惯把心意说透，${pTag}被直接追问时却本能退后半步。这并非冷淡，只是消化情绪的步频差了半拍。`,
        partnerView: isBiz
          ? `在${pTag}的体感里，你的推进节奏鲜明直接；提前同步背景信息，${pTag}会给出比临场逼问稳妥得多的回应。`
          : `在${pTag}的体感里，你的节奏鲜明直接；当问题来得太急时，${pTag}并非疏离，而是需要多半拍独自消化后再认真回应。`,
      };
    case 'branch_six_harm':
      return {
        selfView: `地支相穿容易把没说出口的小期待憋成暗自委屈，遇事别靠冷处理让对方猜，轻声说清反而立刻释怀。`,
        partnerView: `${pTag}在意关系时反而容易把委屈咽回肚子里，一句温和笃定的安抚就能瞬间化开隔阂。`,
      };
    case 'branch_punishment':
      return {
        selfView: isFriend
          ? `地支相刑容易在各自坚持原则时暗暗较劲，退半步用玩笑缓和气氛比争个输赢舒服得多。`
          : `地支相刑往往发生在彼此都在意却各自较劲的时候，少一点反复内耗、多一点直白善意就会顺很多。`,
        partnerView: `${pTag}在感到被挑剔或期待收紧时容易下意识绷紧神经，保持松弛留白最能让${pTag}卸下防备。`,
      };
    case 'stem_clash_control':
      return {
        selfView: `天干直冲让你们讨论观点时火花十足、直来直去，把语气放柔两分就能变成极佳的思维碰撞。`,
        partnerView: `${pTag}其实欣赏你的坦率与锋芒，只要开场先给一点肯定，后面再直白的建议都听得进去。`,
      };
    default:
      return {
        selfView: `轻微相破多体现在生活小习惯的微小磨合，不拿细枝末节反复扣分，整体相处依然轻松顺心。`,
        partnerView: `${pTag}在日常琐事上的习惯和你略有不同，彼此多留一点弹性空间反而相处得更自在。`,
      };
  }
}

function selectAndAnnotateVisualLinks(
  ast: SynastryFactsAST,
  locale: SupportedLocale,
): { links: SynastryVisualLinkDTO[]; defaultSelectedId: string | null } {
  const lens = getContextLens(ast.context);

  const ranked = ast.mangpai.relations
    .map((rel) => ({
      rel,
      score: round2(rel.priority_score * lens.linkBoost(rel)),
    }))
    .sort((a, b) => b.score - a.score);

  // Deduplicate identical endpoint + kind + layer
  const unique: Array<{ rel: CrossPillarRelationFact; score: number }> = [];
  const seenEndpoint = new Set<string>();
  for (const item of ranked) {
    const key = `${item.rel.self_pillar_index}:${item.rel.partner_pillar_index}:${item.rel.kind}:${item.rel.char_layer}`;
    if (seenEndpoint.has(key)) continue;
    seenEndpoint.add(key);
    unique.push(item);
  }

  const picked: Array<{ rel: CrossPillarRelationFact; score: number }> = [];
  const maxLinks = 4;

  for (const item of unique) {
    if (picked.length >= maxLinks) break;
    // Avoid picking 2 relations on exact same (self_idx, partner_idx) if we have diverse pairs
    const samePairExists = picked.some(
      (p) =>
        p.rel.self_pillar_index === item.rel.self_pillar_index &&
        p.rel.partner_pillar_index === item.rel.partner_pillar_index,
    );
    if (samePairExists && unique.length > 3) continue;
    picked.push(item);
  }

  // Ensure harmony + tension balance when both exist significantly (Contract §1.5.2)
  const topTension = unique.find((u) => u.rel.kind === 'tension' && u.score >= 0.45);
  const topHarmony = unique.find((u) => u.rel.kind === 'harmony' && u.score >= 0.45);
  if (topTension && !picked.some((p) => p.rel.kind === 'tension')) {
    if (picked.length >= maxLinks) picked.pop();
    picked.push(topTension);
  }
  if (topHarmony && !picked.some((p) => p.rel.kind === 'harmony')) {
    if (picked.length >= maxLinks) picked.pop();
    picked.push(topHarmony);
  }

  // Fallback if completely zero cross-chart links exist: synthesize Day Master pair link
  if (picked.length === 0) {
    const dm = ast.ziping.day_master_interaction;
    const isTension = dm.relation_type === 'same_polarity_control';
    const synthRel: CrossPillarRelationFact = {
      id: `dm-pair-${romanizeChar(dm.self_stem).toLowerCase()}-${romanizeChar(dm.partner_stem).toLowerCase()}-2-2`,
      relation_type: isTension ? 'stem_clash_control' : 'stem_five_combination',
      kind: isTension ? 'tension' : 'harmony',
      self_pillar: 'day',
      partner_pillar: 'day',
      self_pillar_index: 2,
      partner_pillar_index: 2,
      self_char: dm.self_stem,
      partner_char: dm.partner_stem,
      char_layer: 'stem',
      label_zh: `${dm.self_stem}${dm.partner_stem}日主对照`,
      label_en: `${romanizeChar(dm.self_stem)}-${romanizeChar(dm.partner_stem)} Day Master Link`,
      subtitle_zh: isTension ? '张力吸引' : '温和相照',
      subtitle_en: isTension ? 'Vivid tension' : 'Steady rapport',
      base_intensity: 0.72,
      pair_weight: 1.3,
      priority_score: 0.78,
    };
    picked.push({ rel: synthRel, score: 0.78 });
  }

  // Keep 3–4 links sorted by descending priority
  picked.sort((a, b) => b.score - a.score);
  const finalPicked = picked.slice(0, 4);

  // Deterministic anchor assignment preventing endpoint collisions on any pillar row
  const assignAnchors = (side: 'self' | 'partner'): SynastryAnchorHint[] => {
    const hints: SynastryAnchorHint[] = new Array(finalPicked.length).fill('center');
    const byRow = new Map<number, number[]>();
    finalPicked.forEach((item, idx) => {
      const row = side === 'self' ? item.rel.self_pillar_index : item.rel.partner_pillar_index;
      const list = byRow.get(row) || [];
      list.push(idx);
      byRow.set(row, list);
    });

    for (const [, indices] of byRow.entries()) {
      if (indices.length === 1) {
        hints[indices[0]] = 'center';
      } else {
        // Order by opposite row index so upper anchor aims higher and lower aims lower
        indices.sort((iA, iB) => {
          const oppA = side === 'self' ? finalPicked[iA].rel.partner_pillar_index : finalPicked[iA].rel.self_pillar_index;
          const oppB = side === 'self' ? finalPicked[iB].rel.partner_pillar_index : finalPicked[iB].rel.self_pillar_index;
          return oppA - oppB;
        });
        if (indices.length === 2) {
          hints[indices[0]] = 'upper';
          hints[indices[1]] = 'lower';
        } else {
          const pattern: SynastryAnchorHint[] = ['upper', 'center', 'lower'];
          indices.forEach((linkIdx, pos) => {
            hints[linkIdx] = pattern[Math.min(pos, 2)];
          });
        }
      }
    }
    return hints;
  };

  const selfAnchors = assignAnchors('self');
  const partnerAnchors = assignAnchors('partner');

  const links: SynastryVisualLinkDTO[] = finalPicked.map((item, idx) => {
    const rel = item.rel;
    const exp = buildLinkExplanation(rel, ast.self_name, ast.partner_name, ast.context, locale);
    const localizedSelfChar =
      locale === 'en'
        ? rel.char_layer === 'both'
          ? romanizeGanZhi(rel.self_char)
          : romanizeChar(rel.self_char)
        : rel.self_char;
    const localizedPartnerChar =
      locale === 'en'
        ? rel.char_layer === 'both'
          ? romanizeGanZhi(rel.partner_char)
          : romanizeChar(rel.partner_char)
        : rel.partner_char;

    return {
      id: rel.id,
      relation_type: rel.relation_type,
      kind: rel.kind,
      title: locale === 'en' ? rel.label_en : rel.label_zh,
      subtitle: locale === 'en' ? rel.subtitle_en : rel.subtitle_zh,
      self_pillar_index: rel.self_pillar_index,
      partner_pillar_index: rel.partner_pillar_index,
      self_char: localizedSelfChar,
      partner_char: localizedPartnerChar,
      char_layer: rel.char_layer,
      self_anchor: selfAnchors[idx],
      partner_anchor: partnerAnchors[idx],
      priority_score: round2(clamp(item.score, 0.1, 1.0)),
      explanation_self_view: exp.selfView,
      explanation_partner_view: exp.partnerView,
    };
  });

  return {
    links,
    defaultSelectedId: links[0]?.id ?? null,
  };
}

function buildPerspectives(
  ast: SynastryFactsAST,
  visualLinks: SynastryVisualLinkDTO[],
  locale: SupportedLocale,
): { selfPerspective: SynastryPerspectiveDTO; partnerPerspective: SynastryPerspectiveDTO } {
  const pShort =
    locale === 'en'
      ? englishSafeDisplayName(sanitizeShortTag(ast.partner_name, 'Partner'), 'Partner')
      : sanitizeShortTag(ast.partner_name, '对方');
  const topHarmony = visualLinks.find((l) => l.kind === 'harmony');
  const topTension = visualLinks.find((l) => l.kind === 'tension');
  const dm = ast.ziping.day_master_interaction;
  const selfRoles = ast.ziping.self_as_taiji.top_projected_roles;
  const partnerRoles = ast.ziping.partner_as_taiji.top_projected_roles;

  const overall = ast.scores.overall_score;
  const tempoScore =
    ast.scores.dimensions.find((d) => d.key === 'emotional_tempo')?.score ?? 70;
  const contextLabel = getContextLabel(ast.context, locale);

  const pairTagZh = [topHarmony?.title, topTension?.title].filter(Boolean).join(' × ') ||
    (dm.combination_label || `${dm.self_stem}${dm.partner_stem}相照`);
  const pairTagEn = [topHarmony?.title, topTension?.title].filter(Boolean).join(' × ') ||
    `${romanizeChar(dm.self_stem)}-${romanizeChar(dm.partner_stem)} Synastry`;

  if (locale === 'en') {
    const selfRoleStr = selfRoles.length >= 2
      ? `In your chart lens, ${pShort} carries "${selfRoles[0].ten_god_en}" (${selfRoles[0].theme_en}) alongside "${selfRoles[1].ten_god_en}" (${selfRoles[1].theme_en}).`
      : `In your chart lens, ${pShort} projects "${ast.ziping.self_as_taiji.target_dm_as_observer_tengod_en}" energy into your daily rhythm.`;

    const partnerRoleStr = partnerRoles.length >= 2
      ? `From ${pShort}'s chart lens, you show up as "${partnerRoles[0].ten_god_en}" (${partnerRoles[0].theme_en}) paired with "${partnerRoles[1].ten_god_en}" (${partnerRoles[1].theme_en}).`
      : `From ${pShort}'s chart lens, you show up as "${ast.ziping.partner_as_taiji.target_dm_as_observer_tengod_en}", shaping how quickly they open up.`;

    const hasTempoGap = tempoScore < 74 && Boolean(topTension);
    const selfHeadline = hasTempoGap
      ? ast.context === 'business'
        ? 'Strong natural rapport, with distinct execution speeds'
        : 'Effortless spark that occasionally falls half a beat out of sync'
      : overall >= 80
        ? ast.context === 'business'
          ? 'Aligned instincts with strong real-world complementarity'
          : 'Warm resonance that deepens naturally with time'
        : 'Contrasting wavelengths that sharpen each other with patience';

    const partnerHeadline = hasTempoGap
      ? ast.context === 'business'
        ? 'Values your clarity, needs room before sudden pivots'
        : 'Feels relaxed with you, yet pauses when pressed too fast'
      : overall >= 80
        ? ast.context === 'business'
          ? 'Trusts your footing and builds momentum side by side'
          : 'Feels genuinely seen and grounded in your company'
        : 'Intrigued by your difference, opens up at a steady pace';

    const selfSummary = hasTempoGap
      ? `Conversations with ${pShort} spark easily and feel genuine; the main friction shows up only when one side pushes for quick certainty while the other needs quiet room to process.`
      : `Your elements and core pillars support each other smoothly—keeping day-to-day expectations clear lets warmth and practical trust grow steadily with ${pShort}.`;

    const partnerSummary = hasTempoGap
      ? `Your sincerity puts ${pShort} at ease right away; whenever a conversation turns urgent, ${pShort} instinctively pauses half a beat to sort out their thoughts rather than pulling away.`
      : `To ${pShort}, spending time with you feels steadying and unforced; consistent, low-pressure follow-through brings out their warmest side.`;

    return {
      selfPerspective: {
        viewpoint: 'self',
        toggle_cta: `See ${pShort}'s View`,
        eyebrow: `${pairTagEn} · ${contextLabel}`,
        headline: selfHeadline,
        summary: selfSummary,
        taiji_role_summary: selfRoleStr,
      },
      partnerPerspective: {
        viewpoint: 'partner',
        toggle_cta: 'Back to My View',
        eyebrow: `${pShort}'s View · ${pairTagEn}`,
        headline: partnerHeadline,
        summary: partnerSummary,
        taiji_role_summary: partnerRoleStr,
      },
    };
  }

  // zh-Hans
  const selfRoleStr =
    selfRoles.length >= 2
      ? `在你的视角里，${pShort}自带「${selfRoles[0].ten_god}」的${selfRoles[0].theme_zh}与「${selfRoles[1].ten_god}」的${selfRoles[1].theme_zh}，很容易牵动你的情绪焦点。`
      : `在你的视角里，${pShort}对应你的「${ast.ziping.self_as_taiji.target_dm_as_observer_tengod}」，天然塑造了你对这段关系的期待。`;

  const partnerRoleStr =
    partnerRoles.length >= 2
      ? `在${pShort}的视角里，你带着「${partnerRoles[0].ten_god}」的${partnerRoles[0].theme_zh}，同时也触发「${partnerRoles[1].ten_god}」的${partnerRoles[1].theme_zh}。`
      : `在${pShort}的视角里，你是「${ast.ziping.partner_as_taiji.target_dm_as_observer_tengod}」，直接影响着${pShort}卸下防备的速度。`;

  const hasTempoGap = tempoScore < 74 && Boolean(topTension);
  const selfHeadline = hasTempoGap
    ? ast.context === 'business'
      ? '思路一拍即合，拍板节奏却差了半拍'
      : '一见投缘，却总在追问时错拍'
    : overall >= 80
      ? ast.context === 'business'
        ? '气场笃定互补，越并肩越显底气'
        : '磁场自然投契，越往后越滋养彼此'
      : ast.context === 'business'
        ? '视角反差鲜明，立清分工最能出彩'
        : '反差带来吸引，慢半拍磨合见真心';

  const partnerHeadline = hasTempoGap
    ? ast.context === 'business'
      ? '认可你的判断力，却怕被突然催结论'
      : '对你天然松弛，却怕被突然逼近'
    : overall >= 80
      ? ast.context === 'business'
        ? '信任你的稳健托底，合作起来格外省心'
        : '在你身边不用设防，越相处越踏实'
      : ast.context === 'business'
        ? '欣赏你的不同视角，需要清楚边界才能放手干'
        : '被你的鲜明特质吸引，需要按自己的步调慢慢靠近';

  const selfSummary = hasTempoGap
    ? ast.context === 'business'
      ? `你和${pShort}聊方向很容易擦出火花，也很信任彼此的专业度；唯独你越急着当场拍板，${pShort}越容易先收紧防线反复权衡。`
      : `你们聊天很容易擦出火花，待在一起也很松弛；唯独你越急着确认态度，${pShort}越容易本能往后缩半步。`
    : ast.context === 'business'
      ? `你和${pShort}在核心能量与现实互补上底色稳健，平时按清晰分工稳步推进，越合作越能彼此托底。`
      : `你们待在一起很少需要刻意找话题，彼此的气场能互相承托；只要顺着自然节奏相处，关系会越走越踏实。`;

  const partnerSummary = hasTempoGap
    ? ast.context === 'business'
      ? `你的清晰果断让${pShort}很省心，但遇到临时加压催结果时，${pShort}本能需要先留一点独自盘算的空间。`
      : `你的细腻让${pShort}觉得不用设防；但每次被直接追问态度时，${pShort}都会本能先往后缩半步，需要一点独自消化的时间。`
    : ast.context === 'business'
      ? `在${pShort}眼里，和你共事有靠谱的托底感，不用把精力耗在内耗猜测上，能专注把事做成。`
      : `在${pShort}的体感里，和你相处很舒展、没有压迫感；越是稳定真诚地分享日常，${pShort}越愿意主动向你敞开。`;

  return {
    selfPerspective: {
      viewpoint: 'self',
      toggle_cta: `换位看${pShort}`,
      eyebrow: `${pairTagZh} · ${contextLabel}总断`,
      headline: selfHeadline,
      summary: selfSummary,
      taiji_role_summary: selfRoleStr,
    },
    partnerPerspective: {
      viewpoint: 'partner',
      toggle_cta: '切回看我',
      eyebrow: `从${pShort}的视角看你们 · ${pairTagZh}`,
      headline: partnerHeadline,
      summary: partnerSummary,
      taiji_role_summary: partnerRoleStr,
    },
  };
}

function buildFiveElementsDTO(
  ast: SynastryFactsAST,
  locale: SupportedLocale,
): SynastryFiveElementsDTO {
  const sShort =
    locale === 'en'
      ? englishSafeDisplayName(sanitizeShortTag(ast.self_name, 'Me'), 'Me')
      : sanitizeShortTag(ast.self_name, '我');
  const pShort =
    locale === 'en'
      ? englishSafeDisplayName(sanitizeShortTag(ast.partner_name, 'Partner'), 'Partner')
      : sanitizeShortTag(ast.partner_name, '对方');
  const sPct = ast.ziping.self_profile.wuxing_percent;
  const pPct = ast.ziping.partner_profile.wuxing_percent;

  const keys: SynastryElementKey[] = ['wood', 'fire', 'earth', 'metal', 'water'];
  const items = keys.map((key): SynastryFiveElementItemDTO => {
    const zhEl: SynastryElementZh = ELEMENT_KEY_TO_ZH[key];
    const sp = round2(sPct[zhEl] ?? 0);
    const pp = round2(pPct[zhEl] ?? 0);

    const selfStrength = round2(clamp(0.10 + (sp / 42) * 0.85, 0.10, 0.95));
    const partnerStrength = round2(clamp(0.10 + (pp / 42) * 0.85, 0.10, 0.95));

    const partnerSuppliesSelf =
      (ast.ziping.self_profile.favorable_elements.includes(zhEl) ||
        ast.ziping.self_profile.auxiliary_savior_element === zhEl) &&
      pp >= 20 &&
      pp > sp + 4;
    const selfSuppliesPartner =
      (ast.ziping.partner_profile.favorable_elements.includes(zhEl) ||
        ast.ziping.partner_profile.auxiliary_savior_element === zhEl) &&
      sp >= 20 &&
      sp > pp + 4;

    const warmsCold =
      zhEl === '火' &&
      ((ast.tiaohou.self_climate.thermal <= -3 && pp >= 20) ||
        (ast.tiaohou.partner_climate.thermal <= -3 && sp >= 20));
    const coolsHeat =
      zhEl === '水' &&
      ((ast.tiaohou.self_climate.thermal >= 3 && pp >= 20) ||
        (ast.tiaohou.partner_climate.thermal >= 3 && sp >= 20));

    const isKeyComplement = partnerSuppliesSelf || selfSuppliesPartner || warmsCold || coolsHeat;

    let roleSelfZh = '共相济';
    let rolePartnerZh = '共相济';
    let roleSelfEn = 'Shared tone';
    let rolePartnerEn = 'Shared tone';

    if (warmsCold) {
      roleSelfZh = '暖寒局';
      rolePartnerZh = '暖寒局';
      roleSelfEn = 'Warms chill';
      rolePartnerEn = 'Warms chill';
    } else if (coolsHeat) {
      roleSelfZh = '润燥局';
      rolePartnerZh = '润燥局';
      roleSelfEn = 'Cools heat';
      rolePartnerEn = 'Cools heat';
    } else if (partnerSuppliesSelf) {
      roleSelfZh = `${pShort}补${zhEl}`;
      rolePartnerZh = `${pShort}输${zhEl}`;
      roleSelfEn = `${pShort} lifts`;
      rolePartnerEn = 'Supports you';
    } else if (selfSuppliesPartner) {
      roleSelfZh = `我助${zhEl}`;
      rolePartnerZh = `我补${zhEl}`;
      roleSelfEn = 'You lift';
      rolePartnerEn = 'You nourish';
    } else if (sp >= 20 && pp >= 20) {
      roleSelfZh = zhEl === '水' ? '共润泽' : zhEl === '土' ? '稳根基' : `共旺${zhEl}`;
      rolePartnerZh = roleSelfZh;
      roleSelfEn = zhEl === '土' ? 'Shared anchor' : 'Shared strength';
      rolePartnerEn = roleSelfEn;
    } else if (pp > sp + 8) {
      roleSelfZh = `${pShort}带${zhEl}`;
      rolePartnerZh = `${pShort}旺${zhEl}`;
      roleSelfEn = `${pShort} leads`;
      rolePartnerEn = `${pShort} anchors`;
    } else if (sp > pp + 8) {
      roleSelfZh = `我带${zhEl}`;
      rolePartnerZh = `我旺${zhEl}`;
      roleSelfEn = 'You lead';
      rolePartnerEn = 'You anchor';
    } else {
      roleSelfZh = zhEl === '土' ? '稳根基' : '气势平';
      rolePartnerZh = roleSelfZh;
      roleSelfEn = zhEl === '土' ? 'Steady base' : 'Balanced';
      rolePartnerEn = roleSelfEn;
    }

    return {
      element: key,
      label: locale === 'en' ? ELEMENT_KEY_TO_EN[key] : zhEl,
      self_strength: selfStrength,
      partner_strength: partnerStrength,
      self_percent: sp,
      partner_percent: pp,
      role_tag_self_view: locale === 'en' ? roleSelfEn : roleSelfZh,
      role_tag_partner_view: locale === 'en' ? rolePartnerEn : rolePartnerZh,
      is_key_complement: isKeyComplement,
    };
  }) as [
    SynastryFiveElementItemDTO,
    SynastryFiveElementItemDTO,
    SynastryFiveElementItemDTO,
    SynastryFiveElementItemDTO,
    SynastryFiveElementItemDTO,
  ];

  // Build dual summaries
  const keyEls = items.filter((i) => i.is_key_complement);
  const topPartnerEl = [...items].sort((a, b) => b.partner_percent - a.partner_percent)[0];
  const topSelfEl = [...items].sort((a, b) => b.self_percent - a.self_percent)[0];

  let summarySelfHeadline: string;
  let summarySelfDetail: string;
  let summaryPartnerHeadline: string;
  let summaryPartnerDetail: string;

  if (locale === 'en') {
    if (ast.tiaohou.climate_effect === 'mutually_balancing') {
      summarySelfHeadline = `${pShort}'s ${topPartnerEl.label} energy balances your seasonal tone`;
      summarySelfDetail = `Your charts offset each other's temperature extremes (${ast.tiaohou.self_climate.label_en} meets ${ast.tiaohou.partner_climate.label_en}), growing more comfortable over time.`;
      summaryPartnerHeadline = `In ${pShort}'s experience, your ${topSelfEl.label} energy brings natural balance`;
      summaryPartnerDetail = `Paired with ${pShort}'s ${topPartnerEl.label} tone, your presence softens ${pShort}'s ${ast.tiaohou.partner_climate.label_en} baseline into steadier warmth.`;
    } else if (keyEls.length > 0) {
      const names = keyEls.slice(0, 2).map((k) => k.label).join(' & ');
      summarySelfHeadline = `Strong ${names} complementarity lifts both sides`;
      summarySelfDetail = `Where one chart runs light, the other naturally fills in—building practical resilience as you get closer.`;
      summaryPartnerHeadline = `From ${pShort}'s view, your ${names} synergy feels reassuring`;
      summaryPartnerDetail = `Your ${topSelfEl.label} strength and ${pShort}'s ${topPartnerEl.label} energy cover each other's quieter zones naturally.`;
    } else {
      summarySelfHeadline = `Balanced elemental flow (${ast.ditiansui.circulation_index}/100 circulation)`;
      summarySelfDetail = `Your charts blend ${topSelfEl.label} and ${topPartnerEl.label} cleanly without stark shortages.`;
      summaryPartnerHeadline = `Easy, unforced elemental rhythm in ${pShort}'s view`;
      summaryPartnerDetail = `Your ${topSelfEl.label} baseline and ${pShort}'s ${topPartnerEl.label} keep the shared rhythm grounded.`;
    }
  } else {
    if (ast.tiaohou.climate_effect === 'mutually_balancing') {
      const warmPair = ast.tiaohou.self_climate.thermal < ast.tiaohou.partner_climate.thermal;
      summarySelfHeadline = warmPair
        ? `${pShort}的${topPartnerEl.label}气旺相，恰好暖了你偏寒的局势`
        : `${pShort}的${topPartnerEl.label}气润泽，恰好舒缓了你偏燥的节奏`;
      summarySelfDetail = `你是${ast.tiaohou.self_climate.label_zh}底色，${pShort}是${ast.tiaohou.partner_climate.label_zh}底色，寒暖相调越久越提气。`;
      summaryPartnerHeadline = warmPair
        ? `在${pShort}的体感里，你的${topSelfEl.label}气沉静，恰好稳住了TA偏燥的节奏`
        : `在${pShort}的体感里，你的${topSelfEl.label}气生机，恰好暖透了TA偏寒的局势`;
      summaryPartnerDetail = `${pShort}是${ast.tiaohou.partner_climate.label_zh}底色，遇上你自带的${topSelfEl.label}气调候，长久相处格外稳当。`;
    } else if (keyEls.length > 0) {
      const elStr = keyEls.slice(0, 2).map((k) => k.label).join('');
      summarySelfHeadline = `双盘在「${elStr}」气上互为补位，相处越久越提气`;
      summarySelfDetail = `你们彼此刚好补齐对方原局偏弱的五行短板，现实协作与情绪承托更有底气。`;
      summaryPartnerHeadline = `在${pShort}视角下，你与TA在「${elStr}」气上形成双向滋养`;
      summaryPartnerDetail = `你自带的${topSelfEl.label}气与${pShort}的${topPartnerEl.label}气相辅相成，让TA在相处中更有底气。`;
    } else {
      summarySelfHeadline = `双盘五行周流畅顺，底色均衡耐看`;
      summarySelfDetail = `你的${topSelfEl.label}气与${pShort}的${topPartnerEl.label}气并行不悖，日常步调平稳自然。`;
      summaryPartnerHeadline = `在${pShort}的体感里，你们五行气机平和松弛`;
      summaryPartnerDetail = `你的${topSelfEl.label}气与${pShort}的${topPartnerEl.label}气互不掣肘，细水长流最显踏实。`;
    }
  }

  const med = ast.ditiansui.primary_mediator;
  const mediatorElement = med
    ? {
        element: med.mediator_element_key,
        label: locale === 'en' ? ELEMENT_ZH_TO_EN[med.mediator_element] : med.mediator_element,
        holder: med.in_chart_holder,
        action_hint: locale === 'en' ? med.behavioral_mapping_en : med.behavioral_mapping_zh,
      }
    : null;

  return {
    items,
    summary_self_view: {
      headline: summarySelfHeadline,
      detail: summarySelfDetail,
    },
    summary_partner_view: {
      headline: summaryPartnerHeadline,
      detail: summaryPartnerDetail,
    },
    mediator_element: mediatorElement,
  };
}

function buildActiveMonthPreviewDTO(
  ast: SynastryFactsAST,
  locale: SupportedLocale,
): SynastryActiveMonthPreviewDTO {
  const m = ast.timing.active_month_timing;
  return {
    liuyue_key: m.liuyue_key,
    display_title: locale === 'en' ? m.display_title_en : m.display_title_zh,
    year_gan_zhi: locale === 'en' ? romanizeGanZhi(m.year_gan_zhi) : m.year_gan_zhi,
    month_gan_zhi: locale === 'en' ? romanizeGanZhi(m.month_gan_zhi) : m.month_gan_zhi,
    solar_range_label: locale === 'en' ? m.solar_range_label_en : m.solar_range_label_zh,
    heating_window: locale === 'en' ? m.heating_window_en : m.heating_window_zh,
    caution_dates: locale === 'en' ? m.caution_dates_en : m.caution_dates_zh,
  };
}

/**
 * Primary Classical BaZi Synastry Engine Entrypoint (100% Deterministic, 0 AI tokens).
 *
 * Orchestrates all 6 classical tiers (P1 ZiPing -> P2 QiongTongBaoJian -> P3 MangPai ->
 * P4 DiTianSui -> P6 ShenSha/NaYin -> P5 Timing -> Context Lens & 4D Scoring) and emits
 * both the read-only `SynastryFactsAST` (for AI prompts & persistence) and the ready-to-wire
 * `SynastryEngineChartPayload` (for `<150ms` synchronous `/api/v2/synastry/chart`).
 */
export function computeSynastryEngine(
  input: ComputeSynastryEngineInput,
): SynastryEngineComputationResult {
  const context: SynastryContext = input.context ?? 'crush';
  const locale: SupportedLocale = parseOptionalLocale(input.locale);

  const selfRawChart = resolveNormalizedChartForProfile(input.selfProfile, input.selfChart);
  const partnerRawChart = resolveNormalizedChartForProfile(input.partnerProfile, input.partnerChart);

  const selfHasKnownHour = detectKnownBirthHour(input.selfProfile, selfRawChart);
  const partnerHasKnownHour = detectKnownBirthHour(input.partnerProfile, partnerRawChart);
  const selfHourPrecision: SynastryHourPrecision = selfHasKnownHour ? 'known' : 'unknown';
  const partnerHourPrecision: SynastryHourPrecision = partnerHasKnownHour ? 'known' : 'unknown';

  // Strictly strip noon fallback hour pillar whenever birth hour is unknown
  const selfActualChart = projectActualNatalChart(selfRawChart, selfHasKnownHour);
  const partnerActualChart = projectActualNatalChart(partnerRawChart, partnerHasKnownHour);

  const selfDayMaster = String(
    selfActualChart.dayMaster || input.selfProfile.day_master || selfActualChart.day?.stem || '',
  ).trim();
  const partnerDayMaster = String(
    partnerActualChart.dayMaster || input.partnerProfile.day_master || partnerActualChart.day?.stem || '',
  ).trim();

  if (!selfDayMaster || !partnerDayMaster) {
    throw new Error('Synastry computation requires valid day master stems for both profiles');
  }

  const selfObservedPillars = extractObservedPillars(selfActualChart, selfDayMaster, selfHasKnownHour);
  const partnerObservedPillars = extractObservedPillars(
    partnerActualChart,
    partnerDayMaster,
    partnerHasKnownHour,
  );

  const pairKey = `${input.selfProfile.id}:${input.partnerProfile.id}`;
  const inputHash = computeSynastryInputHash({
    selfProfileId: input.selfProfile.id,
    partnerProfileId: input.partnerProfile.id,
    context,
    selfHourPrecision,
    partnerHourPrecision,
    selfGender: normalizeGender(input.selfProfile.gender),
    partnerGender: normalizeGender(input.partnerProfile.gender),
    selfPillars: selfObservedPillars,
    partnerPillars: partnerObservedPillars,
    selfStartDate: String(selfRawChart?.startDate || ''),
    partnerStartDate: String(partnerRawChart?.startDate || ''),
  });

  const precisionDetail = buildPrecisionDisclosure(selfHourPrecision, partnerHourPrecision);

  const selfName = (input.selfProfile.name || '').trim() || (locale === 'en' ? 'Me' : '我');
  const partnerName = (input.partnerProfile.name || '').trim() || (locale === 'en' ? 'Partner' : '对方');

  // P1: ZiPing (Patterns, Useful/Savior/Taboo Matrix, 5-Stem & 10x10 DM, Bidirectional Taiji Flip)
  const ziping = evaluateZipingSynastry(
    selfActualChart,
    partnerActualChart,
    selfObservedPillars,
    partnerObservedPillars,
    selfHourPrecision,
    partnerHourPrecision,
  );

  // P2: QiongTongBaoJian (2D Thermal/Moisture Vectors + 10x12 TiaoHou Rescue)
  const tiaohou = evaluateTiaoHouSynastry(
    selfObservedPillars,
    partnerObservedPillars,
    selfHourPrecision,
    partnerHourPrecision,
  );

  // P3: MangPai (Palace Weights, Cross-Chart Relations, Storage, Lu, 5-Yang YangRen, XunKong)
  const mangpai = evaluateMangpaiSynastry(selfObservedPillars, partnerObservedPillars, ziping);

  // P4: DiTianSui (Body Strength, 5-Element Flow Loop, Two-Qi Battle & Mediator Element)
  const ditiansui = evaluateDiTianSuiSynastry(
    selfObservedPillars,
    partnerObservedPillars,
    ziping,
    mangpai,
  );

  // P6: NaYin & Core Relational ShenSha (Hard ±6 Cap per dimension)
  const shenshaNayin = evaluateShenShaNaYinSynastry(
    selfObservedPillars,
    partnerObservedPillars,
    context,
  );

  // P5: Timing (10-Year DaYun Sync + Active Solar-Term Month + Daily Heating/Caution Scan)
  const timing = evaluateTimingSynastry({
    selfRawChart,
    partnerRawChart,
    selfPillars: selfObservedPillars,
    partnerPillars: partnerObservedPillars,
    selfHourPrecision,
    partnerHourPrecision,
    selfName,
    partnerName,
    ziping,
    tiaohou,
    mangpai,
    ditiansui,
    shenshaNayin,
    context,
    now: input.now,
    liuyueKey: input.liuyueKey,
  });

  // 4-Dimension + Overall Scoring & Tier Label
  const scoring = computeSynastryScores({
    context,
    locale,
    ziping,
    tiaohou,
    mangpai,
    ditiansui,
    timing,
    shenshaNayin,
  });

  const ast: SynastryFactsAST = {
    engine_version: SYNASTRY_ENGINE_VERSION,
    pair_key: pairKey,
    input_hash: inputHash,
    context,
    locale,
    self_name: selfName,
    partner_name: partnerName,
    precision_disclosure: precisionDetail,
    ziping,
    tiaohou,
    mangpai,
    ditiansui,
    timing,
    shensha_nayin: shenshaNayin,
    scores: scoring.scores,
    score_breakdown: scoring.score_breakdown,
  };

  const precisionDTO: SynastryPrecisionDisclosureDTO = {
    mode: precisionDetail.mode,
    self_hour_precision: precisionDetail.self_hour_precision,
    partner_hour_precision: precisionDetail.partner_hour_precision,
    badge_text: locale === 'en' ? precisionDetail.badge_text_en : precisionDetail.badge_text_zh,
    affected_areas:
      locale === 'en' ? precisionDetail.affected_areas_en : precisionDetail.affected_areas_zh,
  };

  const selfProfileDTO = buildProfileSnapshotDTO({
    profile: input.selfProfile,
    observedPillars: selfObservedPillars,
    hourPrecision: selfHourPrecision,
    otherDayMaster: partnerDayMaster,
    isSelf: true,
    locale,
  });

  const partnerProfileDTO = buildProfileSnapshotDTO({
    profile: input.partnerProfile,
    observedPillars: partnerObservedPillars,
    hourPrecision: partnerHourPrecision,
    otherDayMaster: selfDayMaster,
    isSelf: false,
    locale,
  });

  const { links: visualLinks, defaultSelectedId } = selectAndAnnotateVisualLinks(ast, locale);
  const { selfPerspective, partnerPerspective } = buildPerspectives(ast, visualLinks, locale);
  const fiveElements = buildFiveElementsDTO(ast, locale);
  const activeMonthPreview = buildActiveMonthPreviewDTO(ast, locale);

  const chartPayload: SynastryEngineChartPayload = {
    engine_version: SYNASTRY_ENGINE_VERSION,
    pair_key: pairKey,
    input_hash: inputHash,
    context,
    context_label: getContextLabel(context, locale),
    locale,
    precision_disclosure: precisionDTO,
    self_profile: selfProfileDTO,
    partner_profile: partnerProfileDTO,
    scores: scoring.scores,
    self_perspective: selfPerspective,
    partner_perspective: partnerPerspective,
    visual_links: visualLinks,
    default_selected_link_id: defaultSelectedId,
    five_elements: fiveElements,
    active_month_preview: activeMonthPreview,
  };

  return { ast, chartPayload };
}
