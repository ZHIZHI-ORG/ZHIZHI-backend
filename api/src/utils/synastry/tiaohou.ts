import type {
  SynastryClimateEffect,
  SynastryClimateVector,
  SynastryHourPrecision,
  SynastryObservedPillar,
  SynastryTiaoHouNeed,
  TiaoHouSynastryFacts,
} from '../../models/Synastry';
import { clamp, romanizeChar, round2 } from './shared';

interface ClimateDelta {
  t: number;
  m: number;
}

const MONTH_CLIMATE_BASE: Readonly<Record<string, ClimateDelta & { zh: string; en: string }>> = {
  亥: { t: -5.0, m: 4.5, zh: '初冬寒湿', en: 'Early-winter cool and damp' },
  子: { t: -6.5, m: 5.0, zh: '仲冬严寒', en: 'Midwinter cold and damp' },
  丑: { t: -5.5, m: 3.5, zh: '季冬湿寒冻土', en: 'Late-winter cold damp earth' },
  寅: { t: -1.5, m: 1.0, zh: '初春余寒', en: 'Early-spring lingering chill' },
  卯: { t: 0.5, m: 1.0, zh: '仲春温和', en: 'Midspring mild and gentle' },
  辰: { t: 0.5, m: 3.0, zh: '季春湿土', en: 'Late-spring moist earth' },
  巳: { t: 5.0, m: -3.5, zh: '初夏温燥', en: 'Early-summer warm and dry' },
  午: { t: 6.5, m: -5.0, zh: '仲夏炎燥', en: 'Midsummer hot and dry' },
  未: { t: 5.5, m: -4.5, zh: '季夏燥土', en: 'Late-summer parched earth' },
  申: { t: -1.0, m: 0.5, zh: '初秋凉肃', en: 'Early-autumn crisp and cool' },
  酉: { t: -1.5, m: -0.5, zh: '仲秋清凉', en: 'Mid-autumn clear and cool' },
  戌: { t: 2.0, m: -4.5, zh: '季秋火库燥土', en: 'Late-autumn dry fire-storage earth' },
};

const STEM_CLIMATE_DELTA: Readonly<Record<string, ClimateDelta>> = {
  丙: { t: 1.6, m: -0.8 },
  丁: { t: 1.1, m: -0.6 },
  戊: { t: 0.5, m: -0.9 },
  己: { t: -0.2, m: 0.6 },
  甲: { t: 0.3, m: 0.2 },
  乙: { t: 0.2, m: 0.3 },
  庚: { t: -0.7, m: -0.3 },
  辛: { t: -0.5, m: 0.1 },
  壬: { t: -1.5, m: 1.4 },
  癸: { t: -1.1, m: 1.3 },
};

const NON_MONTH_BRANCH_CLIMATE_DELTA: Readonly<Record<string, ClimateDelta>> = {
  午: { t: 2.2, m: -1.8 },
  巳: { t: 1.8, m: -1.2 },
  未: { t: 1.6, m: -1.6 },
  戌: { t: 1.0, m: -1.6 },
  寅: { t: 0.6, m: 0.2 },
  卯: { t: 0.3, m: 0.2 },
  辰: { t: -0.4, m: 1.3 },
  申: { t: -0.8, m: 0.5 },
  酉: { t: -0.6, m: -0.2 },
  丑: { t: -1.6, m: 1.2 },
  亥: { t: -1.8, m: 1.6 },
  子: { t: -2.2, m: 1.8 },
};

interface QiongTongEntry {
  primary: string[];
  secondary: string[];
  noteZh: string;
  noteEn: string;
}

/**
 * Complete 10 × 12 = 120 classical 《穷通宝鉴》 (Qiong Tong Bao Jian) TiaoHou lookup table.
 * Keyed by [Day Master Stem][Month Earthly Branch].
 */
export const QIONG_TONG_TABLE: Readonly<Record<string, Readonly<Record<string, QiongTongEntry>>>> = {
  甲: {
    寅: { primary: ['丙'], secondary: ['癸'], noteZh: '初春寒木向阳，首取丙火暖局、癸水滋润', noteEn: 'Early-spring Wood seeks Bing Fire warmth and Gui Water nourishment' },
    卯: { primary: ['庚', '丙'], secondary: ['丁'], noteZh: '仲春旺木喜庚金修剪、丙丁泄秀', noteEn: 'Midspring Wood benefits from Geng Metal shaping and Fire warmth' },
    辰: { primary: ['庚', '丁'], secondary: ['壬'], noteZh: '季春湿土培木，取庚劈甲、丁引火、壬润土', noteEn: 'Late-spring Wood uses Geng Metal and Ding Fire with Ren Water' },
    巳: { primary: ['癸'], secondary: ['庚', '丁'], noteZh: '初夏木渴，首取癸水润根、庚金发水源', noteEn: 'Early-summer Wood needs Gui Water to hydrate and Geng Metal as source' },
    午: { primary: ['癸'], secondary: ['庚', '丁'], noteZh: '仲夏炎燥，急需癸水救枯、庚金生水', noteEn: 'Midsummer parched Wood urgently needs Gui Water and Geng Metal' },
    未: { primary: ['癸'], secondary: ['庚', '丁'], noteZh: '季夏燥土，先取癸水润局、次用丁庚', noteEn: 'Late-summer dry Wood prioritizes Gui Water hydration' },
    申: { primary: ['庚', '丁'], secondary: ['壬'], noteZh: '初秋金旺克木，取丁火制金、壬水化杀', noteEn: 'Early-autumn Wood uses Ding Fire to refine Metal and Ren Water to mediate' },
    酉: { primary: ['庚', '丁'], secondary: ['丙'], noteZh: '仲秋金盛，首取丁火护木、丙火暖照', noteEn: 'Mid-autumn Wood relies on Ding and Bing Fire to temper strong Metal' },
    戌: { primary: ['庚', '甲'], secondary: ['丁', '壬'], noteZh: '季秋燥土，取丁壬相济、庚金劈甲', noteEn: 'Late-autumn dry earth calls for Ding Fire and Ren Water balance' },
    亥: { primary: ['庚', '丁'], secondary: ['丙', '戊'], noteZh: '初冬寒木，取丙丁解冻、戊土止水', noteEn: 'Early-winter cold Wood seeks Bing/Ding Fire warmth and Wu Earth grounding' },
    子: { primary: ['丁', '丙'], secondary: ['庚'], noteZh: '仲冬严寒，非丙丁暖木不可生发', noteEn: 'Midwinter frozen Wood urgently seeks Bing and Ding Fire warmth' },
    丑: { primary: ['丁', '丙'], secondary: ['庚'], noteZh: '季冬冻土，急需丁丙照暖寒木', noteEn: 'Late-winter icy soil relies on Ding and Bing Fire to thaw growth' },
  },
  乙: {
    寅: { primary: ['丙'], secondary: ['癸'], noteZh: '初春嫩木畏寒，首喜丙火照暖、癸水润泽', noteEn: 'Early-spring Yin Wood seeks Bing Fire sun and Gui Water dew' },
    卯: { primary: ['丙', '癸'], secondary: ['戊'], noteZh: '仲春花木向阳，丙癸并济最见生机', noteEn: 'Midspring Yin Wood thrives with balanced Bing Fire and Gui Water' },
    辰: { primary: ['癸', '丙'], secondary: ['戊'], noteZh: '季春湿润，喜癸水滋养、丙火暖照', noteEn: 'Late-spring Yin Wood thrives on Gui Water and Bing Fire sunlight' },
    巳: { primary: ['癸'], secondary: ['辛'], noteZh: '初夏炎热，专取癸水润枯、辛金生水', noteEn: 'Early-summer Yin Wood relies on Gui Water and Xin Metal source' },
    午: { primary: ['癸'], secondary: ['丙'], noteZh: '仲夏烈日，先用癸水润根免焦枯', noteEn: 'Midsummer Yin Wood urgently needs Gui Water relief from heat' },
    未: { primary: ['癸'], secondary: ['丙'], noteZh: '季夏燥热，急取癸水滋润燥土', noteEn: 'Late-summer Yin Wood requires Gui Water to soothe dry heat' },
    申: { primary: ['丙'], secondary: ['癸', '己'], noteZh: '初秋金肃，喜丙火暖照、癸水化金', noteEn: 'Early-autumn Yin Wood uses Bing Fire warmth and Gui Water' },
    酉: { primary: ['癸', '丙'], secondary: ['丁'], noteZh: '仲秋金锐，先取癸水化杀、丙丁暖局', noteEn: 'Mid-autumn Yin Wood uses Gui Water and Bing/Ding Fire' },
    戌: { primary: ['癸'], secondary: ['辛', '甲'], noteZh: '季秋燥土，首取癸水润燥、辛金生水', noteEn: 'Late-autumn dry Yin Wood seeks Gui Water and Xin Metal' },
    亥: { primary: ['丙'], secondary: ['戊'], noteZh: '初冬寒水，首取丙火回春、戊土培根', noteEn: 'Early-winter Yin Wood depends on Bing Fire warmth and Wu Earth' },
    子: { primary: ['丙'], secondary: ['戊'], noteZh: '仲冬冰寒，专赖丙火解冻回阳', noteEn: 'Midwinter frozen Yin Wood depends primarily on Bing Fire' },
    丑: { primary: ['丙'], secondary: ['癸'], noteZh: '季冬寒土，独取丙火暖局舒展', noteEn: 'Late-winter chilled Yin Wood needs Bing Fire to awaken vitality' },
  },
  丙: {
    寅: { primary: ['壬'], secondary: ['庚'], noteZh: '初春木生火明，首取壬水既济、庚金发源', noteEn: 'Early-spring Yang Fire seeks Ren Water reflection and Geng Metal source' },
    卯: { primary: ['壬'], secondary: ['己'], noteZh: '仲春木旺火炽，喜壬水调候既济', noteEn: 'Midspring Yang Fire needs Ren Water for balanced radiance' },
    辰: { primary: ['壬'], secondary: ['甲'], noteZh: '季春湿土晦火，取壬水照映、甲木疏土', noteEn: 'Late-spring Yang Fire uses Ren Water clarity and Jia Wood to aerate earth' },
    巳: { primary: ['壬'], secondary: ['庚', '癸'], noteZh: '初夏火旺，首取壬水降燥、庚金生水', noteEn: 'Early-summer Yang Fire seeks Ren Water cooling and Geng Metal source' },
    午: { primary: ['壬'], secondary: ['庚'], noteZh: '仲夏烈阳，急取壬水调候、庚金发水源', noteEn: 'Midsummer blazing Yang Fire urgently needs Ren Water and Geng Metal' },
    未: { primary: ['壬'], secondary: ['庚'], noteZh: '季夏炎燥，首取壬水润燥、庚金生水', noteEn: 'Late-summer hot Yang Fire prioritizes Ren Water and Geng Metal' },
    申: { primary: ['壬'], secondary: ['戊'], noteZh: '初秋日斜，喜壬水映辉、戊土制水防泛', noteEn: 'Early-autumn Yang Fire pairs Ren Water reflection with Wu Earth grounding' },
    酉: { primary: ['壬'], secondary: ['癸'], noteZh: '仲秋金旺，取壬水洗金映阳', noteEn: 'Mid-autumn Yang Fire shines with Ren Water' },
    戌: { primary: ['甲', '壬'], secondary: ['庚'], noteZh: '季秋燥土晦光，先用甲木疏土、壬水调润', noteEn: 'Late-autumn Yang Fire needs Jia Wood to clear dry soil and Ren Water' },
    亥: { primary: ['甲'], secondary: ['戊', '庚'], noteZh: '初冬寒水克阳，首取甲木生火、戊土制水', noteEn: 'Early-winter Yang Fire needs Jia Wood fuel and Wu Earth embankment' },
    子: { primary: ['壬', '戊', '甲'], secondary: ['己'], noteZh: '仲冬严寒，急需甲木引火、戊土止水、壬水映辉', noteEn: 'Midwinter Yang Fire relies on Jia Wood fuel, Wu Earth protection, and Ren Water reflection' },
    丑: { primary: ['壬', '甲'], secondary: ['戊'], noteZh: '季冬寒湿晦火，喜甲木疏土生火', noteEn: 'Late-winter Yang Fire needs Jia Wood warmth and clarity' },
  },
  丁: {
    寅: { primary: ['甲', '庚'], secondary: ['丙'], noteZh: '初春湿木难燃，喜庚劈甲引丁火', noteEn: 'Early-spring Yin Fire needs Geng Metal splitting Jia Wood to kindle warmth' },
    卯: { primary: ['庚', '甲'], secondary: ['丙'], noteZh: '仲春木旺，取庚金劈甲以助灯焰', noteEn: 'Midspring Yin Fire uses Geng Metal and Jia Wood for steady flame' },
    辰: { primary: ['甲', '庚'], secondary: ['壬'], noteZh: '季春湿土，首取甲木疏土引丁、庚金助燃', noteEn: 'Late-spring Yin Fire needs Jia Wood and Geng Metal' },
    巳: { primary: ['甲', '庚'], secondary: ['癸'], noteZh: '初夏火盛，取癸水润燥兼存甲庚护焰', noteEn: 'Early-summer Yin Fire balances Gui Water hydration with Jia/Geng structure' },
    午: { primary: ['壬', '癸'], secondary: ['庚'], noteZh: '仲夏炎燥，首取壬癸调候免火炎自焚', noteEn: 'Midsummer Yin Fire urgently needs Ren/Gui Water to prevent burnout' },
    未: { primary: ['甲', '壬'], secondary: ['庚', '癸'], noteZh: '季夏燥土，喜壬癸润燥、甲木引明', noteEn: 'Late-summer Yin Fire calls for Ren/Gui Water cooling and Jia Wood' },
    申: { primary: ['甲', '庚'], secondary: ['丙'], noteZh: '初秋金旺，取甲木引丁、丙火助暖', noteEn: 'Early-autumn Yin Fire needs Jia Wood fuel and Bing Fire support' },
    酉: { primary: ['甲', '庚'], secondary: ['丙'], noteZh: '仲秋金寒，专赖甲木生火、丙火护暖', noteEn: 'Mid-autumn Yin Fire depends on Jia Wood and Bing Fire warmth' },
    戌: { primary: ['甲', '庚'], secondary: ['戊'], noteZh: '季秋燥土，首取甲木疏土引明', noteEn: 'Late-autumn Yin Fire needs Jia Wood to clear dry earth' },
    亥: { primary: ['甲', '庚'], secondary: ['丙'], noteZh: '初冬寒水，非甲木引丁、庚劈甲不可暖局', noteEn: 'Early-winter Yin Fire needs Jia Wood fuel, Geng Metal, and Bing warmth' },
    子: { primary: ['甲', '庚'], secondary: ['丙'], noteZh: '仲冬严寒，专取甲木护丁、庚金劈甲生暖', noteEn: 'Midwinter Yin Fire requires Jia Wood fuel and Bing Fire warmth' },
    丑: { primary: ['甲', '庚'], secondary: ['丙'], noteZh: '季冬冻土，喜甲木通火、丙火回暖', noteEn: 'Late-winter Yin Fire seeks Jia Wood and Bing Fire to dispel frost' },
  },
  戊: {
    寅: { primary: ['丙'], secondary: ['甲', '癸'], noteZh: '初春寒土，首取丙火暖土、甲木疏土、癸水润泽', noteEn: 'Early-spring Yang Earth needs Bing Fire warmth, Jia Wood, and Gui Water' },
    卯: { primary: ['丙'], secondary: ['甲', '癸'], noteZh: '仲春木克土，首取丙火化杀暖局', noteEn: 'Midspring Yang Earth relies on Bing Fire to transform Wood pressure into warmth' },
    辰: { primary: ['甲', '丙'], secondary: ['癸'], noteZh: '季春厚土，取甲木疏通、丙火照暖、癸水润土', noteEn: 'Late-spring Yang Earth needs Jia Wood aeration and Bing Fire warmth' },
    巳: { primary: ['甲', '癸'], secondary: ['丙'], noteZh: '初夏燥土，首取癸水润土、甲木疏土', noteEn: 'Early-summer dry Yang Earth needs Gui Water hydration and Jia Wood' },
    午: { primary: ['壬', '癸'], secondary: ['甲'], noteZh: '仲夏焦土，急取壬癸水润燥、甲木疏通', noteEn: 'Midsummer parched Yang Earth urgently needs Ren/Gui Water and Jia Wood' },
    未: { primary: ['癸'], secondary: ['甲', '丙'], noteZh: '季夏燥土，首取癸水滋润免干裂', noteEn: 'Late-summer dry Yang Earth prioritizes Gui Water relief' },
    申: { primary: ['丙'], secondary: ['癸', '甲'], noteZh: '初秋土寒气泄，喜丙火暖培、癸水润泽', noteEn: 'Early-autumn Yang Earth needs Bing Fire warmth and Gui Water' },
    酉: { primary: ['丙'], secondary: ['癸'], noteZh: '仲秋金泄土虚，首取丙火回暖、癸水润局', noteEn: 'Mid-autumn Yang Earth relies on Bing Fire warmth and Gui Water' },
    戌: { primary: ['甲', '丙'], secondary: ['癸'], noteZh: '季秋燥土厚重，先取甲木疏土、次用癸水润燥', noteEn: 'Late-autumn Yang Earth seeks Jia Wood aeration and Gui Water hydration' },
    亥: { primary: ['甲', '丙'], secondary: ['戊'], noteZh: '初冬寒湿，非丙火暖土不可生发', noteEn: 'Early-winter cold Yang Earth urgently needs Bing Fire warmth and Jia Wood' },
    子: { primary: ['丙', '甲'], secondary: ['戊'], noteZh: '仲冬冻土，急需丙火照暖、甲木辅佐', noteEn: 'Midwinter frozen Yang Earth requires Bing Fire thawing and Jia Wood' },
    丑: { primary: ['丙', '甲'], secondary: ['戊'], noteZh: '季冬寒冻，首取丙火解冻、甲木疏土', noteEn: 'Late-winter icy Yang Earth seeks Bing Fire and Jia Wood' },
  },
  己: {
    寅: { primary: ['丙'], secondary: ['癸', '甲'], noteZh: '初春寒湿田土，首取丙火暖局、癸水润泽', noteEn: 'Early-spring Yin Earth seeks Bing Fire sun and Gui Water moisture' },
    卯: { primary: ['甲', '丙'], secondary: ['癸'], noteZh: '仲春木旺，取丙火化木暖土、癸水滋润', noteEn: 'Midspring Yin Earth needs Bing Fire warmth and Gui Water balance' },
    辰: { primary: ['丙'], secondary: ['癸', '甲'], noteZh: '季春湿土，首取丙火去湿、癸甲辅佐', noteEn: 'Late-spring moist Yin Earth relies on Bing Fire warmth' },
    巳: { primary: ['癸'], secondary: ['丙'], noteZh: '初夏温燥，急需癸水润田免龟裂', noteEn: 'Early-summer Yin Earth needs Gui Water hydration' },
    午: { primary: ['癸'], secondary: ['丙'], noteZh: '仲夏炎燥，专取癸水滋润燥土', noteEn: 'Midsummer dry Yin Earth urgently needs Gui Water nourishment' },
    未: { primary: ['癸'], secondary: ['丙'], noteZh: '季夏燥土，首取癸水润泽回生', noteEn: 'Late-summer dry Yin Earth prioritizes Gui Water relief' },
    申: { primary: ['丙', '癸'], secondary: ['甲'], noteZh: '初秋土寒气泄，喜丙火暖土、癸水润局', noteEn: 'Early-autumn Yin Earth benefits from Bing Fire warmth and Gui Water' },
    酉: { primary: ['丙', '癸'], secondary: ['甲'], noteZh: '仲秋清凉，取丙火温养、癸水滋润', noteEn: 'Mid-autumn Yin Earth needs Bing Fire warmth and Gui Water' },
    戌: { primary: ['甲', '丙'], secondary: ['癸'], noteZh: '季秋燥土，先取甲木疏通、癸水润燥、丙火照暖', noteEn: 'Late-autumn dry Yin Earth needs Jia Wood, Gui Water, and Bing Fire' },
    亥: { primary: ['丙'], secondary: ['甲', '戊'], noteZh: '初冬湿寒，非丙火暖局不能培生', noteEn: 'Early-winter cold Yin Earth needs Bing Fire warmth and Wu Earth support' },
    子: { primary: ['丙'], secondary: ['甲', '戊'], noteZh: '仲冬严寒冻土，独赖丙火照暖', noteEn: 'Midwinter frozen Yin Earth depends primarily on Bing Fire' },
    丑: { primary: ['丙'], secondary: ['甲'], noteZh: '季冬寒冻，首取丙火融冰暖土', noteEn: 'Late-winter icy Yin Earth requires Bing Fire thawing' },
  },
  庚: {
    寅: { primary: ['戊', '甲'], secondary: ['壬', '丙', '丁'], noteZh: '初春余寒，取丙丁炼金、戊土生身', noteEn: 'Early-spring Yang Metal seeks Bing/Ding Fire refinement and Wu Earth' },
    卯: { primary: ['丁', '甲'], secondary: ['庚'], noteZh: '仲春木旺，取丁火炼金、甲木引丁', noteEn: 'Midspring Yang Metal uses Ding Fire and Jia Wood for precision' },
    辰: { primary: ['甲', '丁'], secondary: ['壬', '癸'], noteZh: '季春湿土埋金，取甲木疏土、丁火锻造', noteEn: 'Late-spring Yang Metal needs Jia Wood to clear soil and Ding Fire' },
    巳: { primary: ['壬'], secondary: ['戊', '丙', '丁'], noteZh: '初夏火克金，首取壬水降温护金', noteEn: 'Early-summer Yang Metal needs Ren Water cooling and protection' },
    午: { primary: ['壬'], secondary: ['癸', '己'], noteZh: '仲夏炎火熔金，急取壬癸水救金调候', noteEn: 'Midsummer Yang Metal urgently needs Ren/Gui Water cooling' },
    未: { primary: ['丁', '甲'], secondary: ['壬', '癸'], noteZh: '季夏燥土脆金，喜壬癸润土兼丁甲成器', noteEn: 'Late-summer Yang Metal uses Ren/Gui Water to soften dry soil' },
    申: { primary: ['丁', '甲'], secondary: ['壬'], noteZh: '初秋顽金得令，首取丁火锻炼、甲木引火', noteEn: 'Early-autumn Yang Metal thrives on Ding Fire forging and Jia Wood' },
    酉: { primary: ['丁', '甲'], secondary: ['丙'], noteZh: '仲秋金旺极，喜丁火炼锋、丙火暖照', noteEn: 'Mid-autumn Yang Metal requires Ding and Bing Fire refinement' },
    戌: { primary: ['甲', '壬'], secondary: ['丁'], noteZh: '季秋燥土埋金，首取甲木疏土、壬水淘洗', noteEn: 'Late-autumn Yang Metal uses Jia Wood and Ren Water cleansing' },
    亥: { primary: ['丁', '丙'], secondary: ['甲'], noteZh: '初冬水冷金寒，首取丁火炼金、丙火暖水', noteEn: 'Early-winter cold Yang Metal seeks Ding and Bing Fire warmth' },
    子: { primary: ['丁', '甲'], secondary: ['丙'], noteZh: '仲冬金寒水冷，急需丙丁暖局、甲木助火', noteEn: 'Midwinter frozen Yang Metal urgently needs Bing/Ding Fire and Jia Wood' },
    丑: { primary: ['丙', '丁'], secondary: ['甲'], noteZh: '季冬冻土寒金，首取丙丁融冰暖金', noteEn: 'Late-winter icy Yang Metal depends on Bing and Ding Fire' },
  },
  辛: {
    寅: { primary: ['己', '壬'], secondary: ['庚'], noteZh: '初春余寒，取壬水淘洗珠玉、己土生护', noteEn: 'Early-spring Yin Metal seeks Ren Water polishing and Ji Earth support' },
    卯: { primary: ['壬'], secondary: ['甲', '己'], noteZh: '仲春气清，首取壬水淘洗显光泽', noteEn: 'Midspring Yin Metal shines brightest with Ren Water cleansing' },
    辰: { primary: ['壬'], secondary: ['甲'], noteZh: '季春湿土，先用壬水淘金、甲木疏土', noteEn: 'Late-spring Yin Metal relies on Ren Water and Jia Wood' },
    巳: { primary: ['壬'], secondary: ['甲', '癸'], noteZh: '初夏炎热，首取壬水降温淘洗', noteEn: 'Early-summer Yin Metal needs Ren Water cooling and clarity' },
    午: { primary: ['壬'], secondary: ['己', '癸'], noteZh: '仲夏烈火，急取壬癸水护玉降温', noteEn: 'Midsummer Yin Metal urgently relies on Ren and Gui Water' },
    未: { primary: ['壬'], secondary: ['庚', '甲'], noteZh: '季夏燥土，急需壬水润燥淘洗', noteEn: 'Late-summer Yin Metal prioritizes Ren Water to soothe dry earth' },
    申: { primary: ['壬'], secondary: ['甲', '戊'], noteZh: '初秋金旺，专取壬水淘洗发秀', noteEn: 'Early-autumn Yin Metal gleams with Ren Water flow' },
    酉: { primary: ['壬'], secondary: ['甲'], noteZh: '仲秋金白水清，首取壬水泄秀生辉', noteEn: 'Mid-autumn Yin Metal flourishes with Ren Water clarity' },
    戌: { primary: ['壬', '甲'], secondary: ['己'], noteZh: '季秋燥土埋珠，先取壬水润洗、甲木疏土', noteEn: 'Late-autumn Yin Metal needs Ren Water and Jia Wood to avoid burial' },
    亥: { primary: ['壬', '丙'], secondary: ['戊'], noteZh: '初冬水寒，首取丙火暖水照玉', noteEn: 'Early-winter Yin Metal needs Bing Fire warmth alongside Ren Water' },
    子: { primary: ['丙'], secondary: ['戊', '壬'], noteZh: '仲冬严寒，专赖丙火解冻暖金', noteEn: 'Midwinter frozen Yin Metal urgently relies on Bing Fire warmth' },
    丑: { primary: ['丙'], secondary: ['壬', '戊'], noteZh: '季冬冻土，先取丙火融寒、壬水淘洗', noteEn: 'Late-winter icy Yin Metal needs Bing Fire thaw and Ren Water' },
  },
  壬: {
    寅: { primary: ['庚', '丙'], secondary: ['戊'], noteZh: '初春水寒气泄，取庚金发源、丙火暖照、戊土堤防', noteEn: 'Early-spring Yang Water seeks Geng Metal source and Bing Fire warmth' },
    卯: { primary: ['戊', '辛'], secondary: ['庚'], noteZh: '仲春木泄水气，取辛庚生源、戊土固堤', noteEn: 'Midspring Yang Water relies on Xin/Geng Metal source and Wu Earth banks' },
    辰: { primary: ['甲', '庚'], secondary: ['戊'], noteZh: '季春土蓄水，取甲木疏土、庚金发源', noteEn: 'Late-spring Yang Water uses Jia Wood aeration and Geng Metal source' },
    巳: { primary: ['壬', '庚'], secondary: ['癸', '辛'], noteZh: '初夏水枯，首取庚辛金发水源、壬癸助势', noteEn: 'Early-summer Yang Water needs Geng/Xin Metal to replenish water' },
    午: { primary: ['癸', '庚'], secondary: ['辛'], noteZh: '仲夏炎燥，急取庚辛金生水、癸水润泽', noteEn: 'Midsummer Yang Water urgently requires Geng/Xin Metal and Gui Water' },
    未: { primary: ['辛', '甲'], secondary: ['癸'], noteZh: '季夏燥土克水，首取辛金发源、甲木制土', noteEn: 'Late-summer Yang Water relies on Xin Metal source and Jia Wood' },
    申: { primary: ['戊', '丁'], secondary: ['甲'], noteZh: '初秋水势得源，取戊土堤防、丁火暖照', noteEn: 'Early-autumn Yang Water uses Wu Earth containment and Ding Fire warmth' },
    酉: { primary: ['甲', '庚'], secondary: ['丙', '丁'], noteZh: '仲秋金白水清，喜甲木疏泄、丙丁点暖', noteEn: 'Mid-autumn Yang Water pairs Jia Wood flow with Fire warmth' },
    戌: { primary: ['甲', '丙'], secondary: ['庚'], noteZh: '季秋燥土，取甲木制土、丙火照暖', noteEn: 'Late-autumn Yang Water uses Jia Wood and Bing Fire balance' },
    亥: { primary: ['戊', '丙'], secondary: ['庚'], noteZh: '初冬水冷势旺，首取戊土为堤、丙火暖水', noteEn: 'Early-winter Yang Water needs Wu Earth banks and Bing Fire warmth' },
    子: { primary: ['戊', '丙'], secondary: ['丁'], noteZh: '仲冬严寒汪洋，专取戊土止水、丙火解冻', noteEn: 'Midwinter icy Yang Water urgently needs Bing Fire sun and Wu Earth' },
    丑: { primary: ['丙', '丁'], secondary: ['甲'], noteZh: '季冬冰寒，首取丙火照暖寒波', noteEn: 'Late-winter frozen Yang Water depends on Bing and Ding Fire thaw' },
  },
  癸: {
    寅: { primary: ['辛', '丙'], secondary: ['庚'], noteZh: '初春余寒，首取辛金发源、丙火暖照', noteEn: 'Early-spring Yin Water needs Xin Metal source and Bing Fire warmth' },
    卯: { primary: ['庚', '辛'], secondary: ['丙'], noteZh: '仲春木泄甘露，取庚辛发源、丙火照暖', noteEn: 'Midspring Yin Water relies on Geng/Xin Metal source and Bing Fire' },
    辰: { primary: ['丙', '辛'], secondary: ['甲'], noteZh: '季春湿土，取丙火暖照、辛金生水', noteEn: 'Late-spring Yin Water pairs Bing Fire sun with Xin Metal source' },
    巳: { primary: ['辛', '庚'], secondary: ['壬'], noteZh: '初夏露水易干，首取辛庚生源、壬水助润', noteEn: 'Early-summer Yin Water urgently needs Xin/Geng Metal and Ren Water' },
    午: { primary: ['庚', '辛'], secondary: ['壬', '癸'], noteZh: '仲夏烈阳蒸腾，急取庚辛发源、壬癸救旱', noteEn: 'Midsummer Yin Water relies on Geng/Xin Metal and Ren/Gui Water' },
    未: { primary: ['庚', '辛'], secondary: ['壬', '癸'], noteZh: '季夏燥土克水，首取庚辛生源、壬癸润局', noteEn: 'Late-summer Yin Water needs Geng/Xin Metal and Ren/Gui Water' },
    申: { primary: ['丁', '丙'], secondary: ['甲'], noteZh: '初秋水清，取丁丙点暖使金水有情', noteEn: 'Early-autumn Yin Water gains warmth from Ding and Bing Fire' },
    酉: { primary: ['辛', '丙'], secondary: ['丁'], noteZh: '仲秋金水相涵，喜丙丁暖照免清冷', noteEn: 'Mid-autumn Yin Water uses Bing and Ding Fire to prevent chill' },
    戌: { primary: ['辛', '甲'], secondary: ['壬', '癸'], noteZh: '季秋燥土，先取辛金生水、甲木疏土', noteEn: 'Late-autumn Yin Water needs Xin Metal and Jia Wood to clear dry soil' },
    亥: { primary: ['庚', '辛', '丙'], secondary: ['戊', '丁'], noteZh: '初冬寒水，首取丙火暖照、戊土止寒', noteEn: 'Early-winter Yin Water needs Bing Fire warmth and Wu Earth grounding' },
    子: { primary: ['丙', '辛'], secondary: ['戊', '丁'], noteZh: '仲冬冻露，非丙火照暖不能流动', noteEn: 'Midwinter frozen Yin Water depends on Bing Fire thaw' },
    丑: { primary: ['丙'], secondary: ['丁', '甲'], noteZh: '季冬寒冻，独取丙火回春暖局', noteEn: 'Late-winter icy Yin Water relies primarily on Bing Fire warmth' },
  },
};

function labelClimateVector(thermal: number, moisture: number): { zh: string; en: string } {
  if (thermal <= -3.5 && moisture >= 2.0) return { zh: '偏寒湿', en: 'Cool & Damp' };
  if (thermal <= -3.5) return { zh: '偏清寒', en: 'Cool & Crisp' };
  if (thermal >= 3.5 && moisture <= -2.0) return { zh: '偏炎燥', en: 'Warm & Dry' };
  if (thermal >= 3.5) return { zh: '偏温热', en: 'Warm & Vibrant' };
  if (moisture >= 3.0) return { zh: '偏润湿', en: 'Moist & Soft' };
  if (moisture <= -3.0) return { zh: '偏干爽', en: 'Dry & Crisp' };
  return { zh: '寒暖中和', en: 'Temperate & Balanced' };
}

/**
 * Layer P2.1: Computes 2D climate vector (thermal, moisture) ∈ [-10, +10]^2
 * with exact 1.25x non-month normalization when hour is unknown (Contract §1.3.1).
 */
export function computeClimateVector(
  pillars: SynastryObservedPillar[],
  hourPrecision: SynastryHourPrecision,
): SynastryClimateVector {
  const monthPillar = pillars.find((p) => p.position === 'month')!;
  const base = MONTH_CLIMATE_BASE[monthPillar.branch] || { t: 0, m: 0, zh: '寒暖中和', en: 'Balanced' };

  let deltaT = 0;
  let deltaM = 0;

  for (const pillar of pillars) {
    const stemDelta = STEM_CLIMATE_DELTA[pillar.stem];
    if (stemDelta) {
      deltaT += stemDelta.t;
      deltaM += stemDelta.m;
    }
    if (pillar.position !== 'month') {
      const branchDelta = NON_MONTH_BRANCH_CLIMATE_DELTA[pillar.branch];
      if (branchDelta) {
        deltaT += branchDelta.t;
        deltaM += branchDelta.m;
      }
    }
  }

  const normMultiplier = hourPrecision === 'unknown' ? 1.25 : 1.0;
  const thermal = round2(clamp(base.t + deltaT * normMultiplier, -10, 10));
  const moisture = round2(clamp(base.m + deltaM * normMultiplier, -10, 10));
  const distance = round2(Math.hypot(thermal, moisture));
  const label = labelClimateVector(thermal, moisture);

  return {
    thermal,
    moisture,
    distance,
    label_zh: label.zh,
    label_en: label.en,
  };
}

export function lookupTiaoHouNeed(dayMaster: string, monthBranch: string): SynastryTiaoHouNeed {
  const entry = QIONG_TONG_TABLE[dayMaster]?.[monthBranch] || {
    primary: ['丙'],
    secondary: ['癸'],
    noteZh: '依月令调候寒暖燥湿',
    noteEn: 'Balances seasonal thermal and moisture dynamics',
  };

  return {
    day_master: dayMaster,
    month_branch: monthBranch,
    primary_stems: [...entry.primary],
    secondary_stems: [...entry.secondary],
    climate_note_zh: entry.noteZh,
    climate_note_en: entry.noteEn,
  };
}

function detectTiaoHouDelivery(
  need: SynastryTiaoHouNeed,
  providerPillars: SynastryObservedPillar[],
): { delivered: boolean; stems: string[] } {
  const providerStems = new Set<string>();
  for (const pillar of providerPillars) {
    providerStems.add(pillar.stem);
    const mainHidden = pillar.hidden_stems[0]?.stem;
    if (mainHidden) providerStems.add(mainHidden);
  }

  const matchedPrimary = need.primary_stems.filter((s) => providerStems.has(s));
  if (matchedPrimary.length > 0) {
    return { delivered: true, stems: matchedPrimary };
  }

  // Secondary stem qualifies if present on a visible stem or day/month main qi
  const coreProviderStems = new Set<string>();
  for (const pillar of providerPillars) {
    coreProviderStems.add(pillar.stem);
    if (pillar.position === 'day' || pillar.position === 'month') {
      const mainHidden = pillar.hidden_stems[0]?.stem;
      if (mainHidden) coreProviderStems.add(mainHidden);
    }
  }
  const matchedSecondary = need.secondary_stems.filter((s) => coreProviderStems.has(s));
  return {
    delivered: matchedSecondary.length > 0,
    stems: matchedSecondary,
  };
}

/**
 * Layer P2: Full QiongTongBaoJian thermal/moisture & TiaoHou rescue evaluation (Contract §1.3).
 */
export function evaluateTiaoHouSynastry(
  selfPillars: SynastryObservedPillar[],
  partnerPillars: SynastryObservedPillar[],
  selfHourPrecision: SynastryHourPrecision,
  partnerHourPrecision: SynastryHourPrecision,
): TiaoHouSynastryFacts {
  const selfClimate = computeClimateVector(selfPillars, selfHourPrecision);
  const partnerClimate = computeClimateVector(partnerPillars, partnerHourPrecision);

  const combinedThermal = round2(0.5 * selfClimate.thermal + 0.5 * partnerClimate.thermal);
  const combinedMoisture = round2(0.5 * selfClimate.moisture + 0.5 * partnerClimate.moisture);
  const combinedDistance = round2(Math.hypot(combinedThermal, combinedMoisture));
  const combinedLabel = labelClimateVector(combinedThermal, combinedMoisture);

  const combinedClimate: SynastryClimateVector = {
    thermal: combinedThermal,
    moisture: combinedMoisture,
    distance: combinedDistance,
    label_zh: combinedLabel.zh,
    label_en: combinedLabel.en,
  };

  const deltaDistance = round2((selfClimate.distance + partnerClimate.distance) / 2 - combinedDistance);

  const selfDay = selfPillars.find((p) => p.position === 'day')!;
  const selfMonth = selfPillars.find((p) => p.position === 'month')!;
  const partnerDay = partnerPillars.find((p) => p.position === 'day')!;
  const partnerMonth = partnerPillars.find((p) => p.position === 'month')!;

  const selfNeed = lookupTiaoHouNeed(selfDay.stem, selfMonth.branch);
  const partnerNeed = lookupTiaoHouNeed(partnerDay.stem, partnerMonth.branch);

  const partnerDeliversSelf = detectTiaoHouDelivery(selfNeed, partnerPillars);
  const selfDeliversPartner = detectTiaoHouDelivery(partnerNeed, selfPillars);

  const exactDeliveryCount =
    (partnerDeliversSelf.delivered ? 1 : 0) + (selfDeliversPartner.delivered ? 1 : 0);

  const bothMild = selfClimate.distance <= 3.2 && partnerClimate.distance <= 3.2;
  const amplificationWarning =
    combinedDistance > 5.5 &&
    selfClimate.thermal * partnerClimate.thermal > 0 &&
    deltaDistance < 0.8;

  let climateEffect: SynastryClimateEffect;
  if (bothMild) {
    climateEffect = 'both_mild_balanced';
  } else if (amplificationWarning) {
    climateEffect = combinedThermal < 0 ? 'both_cold_damp' : 'both_hot_dry';
  } else if (deltaDistance > 0.35) {
    climateEffect = 'mutually_balancing';
  } else {
    climateEffect = 'neutral_shift';
  }

  const ampPenalty = amplificationWarning ? 14 : 0;
  let score = Math.round(
    clamp(55 + 5.5 * deltaDistance + 8 * exactDeliveryCount - ampPenalty, 15, 98),
  );
  if (bothMild && score < 72) {
    score = 72;
  }

  return {
    self_climate: selfClimate,
    partner_climate: partnerClimate,
    combined_climate: combinedClimate,
    delta_distance: deltaDistance,
    self_need: selfNeed,
    partner_need: partnerNeed,
    partner_delivers_self_tiaohou: partnerDeliversSelf.delivered,
    partner_delivered_stems: partnerDeliversSelf.stems,
    self_delivers_partner_tiaohou: selfDeliversPartner.delivered,
    self_delivered_stems: selfDeliversPartner.stems,
    exact_delivery_count: exactDeliveryCount,
    climate_effect: climateEffect,
    climate_amplification_warning: amplificationWarning,
    tiaohou_rescue_score: score,
  };
}

export function formatDeliveredStemsEn(stems: string[]): string {
  return stems.map((s) => romanizeChar(s)).join('/');
}
