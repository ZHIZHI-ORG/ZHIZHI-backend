/**
 * Canonical Bilingual Bazi Glossary (`zh-Hans` <-> `en`)
 *
 * Single source of truth for English Bazi terminology across chart display helpers
 * and English AI prompt instructions.
 *
 * Editorial principles:
 * 1. Short English labels are vetted, neutral relational or cyclical terms — never permanent personality archetypes.
 * 2. Every term carries its canonical Chinese anchor, one-sentence neutral relational definition,
 *    and explicit pitfall / forbidden phrasing rules.
 * 3. Chinese characters remain traceable technical anchors, never mysticism props or pinyin soup.
 */

export type BaziGlossaryCategory =
  | 'heavenly_stem'
  | 'earthly_branch'
  | 'five_element'
  | 'pillar_and_palace'
  | 'ten_god'
  | 'lifecycle_stage'
  | 'nayin'
  | 'shen_sha'
  | 'mingli_relation'
  | 'structure_concept';

export interface BaziGlossaryEntry {
  category: BaziGlossaryCategory;
  zh: string;
  enShort: string;
  aliasesEn?: readonly string[];
  definitionEn: string;
  pitfallEn: string;
  forbiddenEn?: readonly string[];
}

export const HEAVENLY_STEM_GLOSSARY: Record<string, BaziGlossaryEntry> = {
  甲: {
    category: 'heavenly_stem',
    zh: '甲',
    enShort: 'Yang Wood (Jia)',
    definitionEn: 'First Heavenly Stem representing Yang Wood directional growth and structural uprightness.',
    pitfallEn: 'Treat as a stem/elemental coordinate in chart interactions, not a literal tree personality.',
  },
  乙: {
    category: 'heavenly_stem',
    zh: '乙',
    enShort: 'Yin Wood (Yi)',
    definitionEn: 'Second Heavenly Stem representing Yin Wood adaptability and lateral extension.',
    pitfallEn: 'Do not stereotype Yin Wood as weak, submissive, or indecisive.',
  },
  丙: {
    category: 'heavenly_stem',
    zh: '丙',
    enShort: 'Yang Fire (Bing)',
    definitionEn: 'Third Heavenly Stem representing Yang Fire outward radiance and visibility.',
    pitfallEn: 'Do not assume extroversion or impulsive temperament from stem polarity alone.',
  },
  丁: {
    category: 'heavenly_stem',
    zh: '丁',
    enShort: 'Yin Fire (Ding)',
    definitionEn: 'Fourth Heavenly Stem representing Yin Fire focused warmth and concentrated attention.',
    pitfallEn: 'Do not romanticize as mystical intuition or fragile moodiness.',
  },
  戊: {
    category: 'heavenly_stem',
    zh: '戊',
    enShort: 'Yang Earth (Wu)',
    definitionEn: 'Fifth Heavenly Stem representing Yang Earth containment, anchoring, and boundary-holding.',
    pitfallEn: 'Do not label the user stubborn or immovable solely from Yang Earth.',
  },
  己: {
    category: 'heavenly_stem',
    zh: '己',
    enShort: 'Yin Earth (Ji)',
    definitionEn: 'Sixth Heavenly Stem representing Yin Earth cultivation, integration, and detailed buffering.',
    pitfallEn: 'Do not equate Yin Earth with people-pleasing or lack of direction.',
  },
  庚: {
    category: 'heavenly_stem',
    zh: '庚',
    enShort: 'Yang Metal (Geng)',
    definitionEn: 'Seventh Heavenly Stem representing Yang Metal decisive cutting, pruning, and clear structure.',
    pitfallEn: 'Never describe Yang Metal as coldness, aggression, or harshness.',
  },
  辛: {
    category: 'heavenly_stem',
    zh: '辛',
    enShort: 'Yin Metal (Xin)',
    definitionEn: 'Eighth Heavenly Stem representing Yin Metal refinement, precision, and calibration.',
    pitfallEn: 'Do not reduce Yin Metal to perfectionism or fragility.',
  },
  壬: {
    category: 'heavenly_stem',
    zh: '壬',
    enShort: 'Yang Water (Ren)',
    definitionEn: 'Ninth Heavenly Stem representing Yang Water broad circulation, momentum, and adaptability.',
    pitfallEn: 'Do not treat Yang Water as restlessness or lack of commitment.',
  },
  癸: {
    category: 'heavenly_stem',
    zh: '癸',
    enShort: 'Yin Water (Gui)',
    definitionEn: 'Tenth Heavenly Stem representing Yin Water subtle permeation, observation, and quiet replenishment.',
    pitfallEn: 'Do not frame Yin Water as secrecy, melancholy, or passivity.',
  },
};

export const EARTHLY_BRANCH_GLOSSARY: Record<string, BaziGlossaryEntry> = {
  子: {
    category: 'earthly_branch',
    zh: '子',
    enShort: 'Zi (Water Branch)',
    aliasesEn: ['Rat Branch'],
    definitionEn: 'First Earthly Branch carrying Yin Water main qi at midwinter.',
    pitfallEn: 'Use as a branch coordinate and hidden-stem carrier, not zodiac horoscopes.',
  },
  丑: {
    category: 'earthly_branch',
    zh: '丑',
    enShort: 'Chou (Earth Storage Branch)',
    aliasesEn: ['Ox Branch'],
    definitionEn: 'Second Earthly Branch carrying Yin Earth main qi with Yin Water and Yin Metal hidden stems.',
    pitfallEn: 'Chou is a Metal storage branch in structure rules; presence alone never means an opened vault.',
  },
  寅: {
    category: 'earthly_branch',
    zh: '寅',
    enShort: 'Yin (Wood Branch)',
    aliasesEn: ['Tiger Branch'],
    definitionEn: 'Third Earthly Branch marking early spring with Yang Wood main qi, Yang Fire, and Yang Earth.',
    pitfallEn: 'Distinguish 寅 (Yin Wood Branch) clearly from 阴 (Yin polarity) so English prose is never ambiguous.',
  },
  卯: {
    category: 'earthly_branch',
    zh: '卯',
    enShort: 'Mao (Wood Branch)',
    aliasesEn: ['Rabbit Branch'],
    definitionEn: 'Fourth Earthly Branch carrying pure Yin Wood qi at mid-spring.',
    pitfallEn: 'Treat as a branch interaction node rather than a zodiac personality trait.',
  },
  辰: {
    category: 'earthly_branch',
    zh: '辰',
    enShort: 'Chen (Earth Storage Branch)',
    aliasesEn: ['Dragon Branch'],
    definitionEn: 'Fifth Earthly Branch carrying Yang Earth main qi with Yin Wood and Yin Water hidden stems.',
    pitfallEn: 'Chen is a Water storage branch; do not call it a Wealth/Officer vault unless facts explicitly ground it.',
  },
  巳: {
    category: 'earthly_branch',
    zh: '巳',
    enShort: 'Si (Fire Branch)',
    aliasesEn: ['Snake Branch'],
    definitionEn: 'Sixth Earthly Branch marking early summer with Yang Fire main qi, Yang Metal, and Yang Earth.',
    pitfallEn: 'Keep branch interactions tied to actual participants rather than animal symbolism.',
  },
  午: {
    category: 'earthly_branch',
    zh: '午',
    enShort: 'Wu (Fire Branch)',
    aliasesEn: ['Horse Branch'],
    definitionEn: 'Seventh Earthly Branch carrying Yin Fire main qi and Yin Earth at midsummer.',
    pitfallEn: 'Distinguish 午 (Wu Fire Branch) clearly from 戊 (Yang Earth) in English explanations.',
  },
  未: {
    category: 'earthly_branch',
    zh: '未',
    enShort: 'Wei (Earth Storage Branch)',
    aliasesEn: ['Goat Branch'],
    definitionEn: 'Eighth Earthly Branch carrying Yin Earth main qi with Yin Fire and Yin Wood hidden stems.',
    pitfallEn: 'Wei is a Wood storage branch; storage presence or clash never automatically predicts windfalls or loss.',
  },
  申: {
    category: 'earthly_branch',
    zh: '申',
    enShort: 'Shen (Metal Branch)',
    aliasesEn: ['Monkey Branch'],
    definitionEn: 'Ninth Earthly Branch marking early autumn with Yang Metal main qi, Yang Water, and Yang Earth.',
    pitfallEn: 'Explain through Metal/Water hidden stems and pillar interactions, never zodiac tropes.',
  },
  酉: {
    category: 'earthly_branch',
    zh: '酉',
    enShort: 'You (Metal Branch)',
    aliasesEn: ['Rooster Branch'],
    definitionEn: 'Tenth Earthly Branch carrying pure Yin Metal qi at mid-autumn.',
    pitfallEn: 'Do not turn You into a fixed perfectionist persona.',
  },
  戌: {
    category: 'earthly_branch',
    zh: '戌',
    enShort: 'Xu (Earth Storage Branch)',
    aliasesEn: ['Dog Branch'],
    definitionEn: 'Eleventh Earthly Branch carrying Yang Earth main qi with Yin Metal and Yin Fire hidden stems.',
    pitfallEn: 'Xu is a Fire storage branch; never equate branch storage with literal tombs or guaranteed openings.',
  },
  亥: {
    category: 'earthly_branch',
    zh: '亥',
    enShort: 'Hai (Water Branch)',
    aliasesEn: ['Pig Branch'],
    definitionEn: 'Twelfth Earthly Branch marking early winter with Yang Water main qi and Yang Wood.',
    pitfallEn: 'Describe through Water/Wood support or clash mechanics rather than animal metaphors.',
  },
};

export const FIVE_ELEMENT_GLOSSARY: Record<string, BaziGlossaryEntry> = {
  木: {
    category: 'five_element',
    zh: '木',
    enShort: 'Wood',
    definitionEn: 'One of the Five Elements representing upward extension, initiation, and directional growth.',
    pitfallEn: 'Never map Wood directly to liver disease or medical diagnoses.',
  },
  火: {
    category: 'five_element',
    zh: '火',
    enShort: 'Fire',
    definitionEn: 'One of the Five Elements representing expression, visibility, warmth, and outward momentum.',
    pitfallEn: 'Never map Fire directly to cardiovascular or neurological symptoms.',
  },
  土: {
    category: 'five_element',
    zh: '土',
    enShort: 'Earth',
    definitionEn: 'One of the Five Elements representing stability, containment, transition, and grounding.',
    pitfallEn: 'Never map Earth directly to gastrointestinal diagnoses.',
  },
  金: {
    category: 'five_element',
    zh: '金',
    enShort: 'Metal',
    definitionEn: 'One of the Five Elements representing boundaries, discernment, structure, and execution.',
    pitfallEn: 'Never map Metal directly to respiratory diagnoses or emotional coldness.',
  },
  水: {
    category: 'five_element',
    zh: '水',
    enShort: 'Water',
    definitionEn: 'One of the Five Elements representing circulation, reflection, flexibility, and recovery.',
    pitfallEn: 'Never map Water directly to kidney/urinary diagnoses or real-world weather changes.',
  },
};

export const PILLAR_AND_PALACE_GLOSSARY: Record<string, BaziGlossaryEntry> = {
  年柱: {
    category: 'pillar_and_palace',
    zh: '年柱',
    enShort: 'Year Pillar',
    definitionEn: 'Outer natal pillar reflecting broad backdrop, early environment, and wider social frame.',
    pitfallEn: 'Do not make deterministic claims about parents or family wealth from the Year Pillar alone.',
  },
  月柱: {
    category: 'pillar_and_palace',
    zh: '月柱',
    enShort: 'Month Pillar',
    definitionEn: 'Seasonal natal pillar governing climate, role responsibilities, and primary structural entry.',
    pitfallEn: 'Our structure facts provide Month-Branch Main Qi (月支主气) only — never claim split-day commander (司令/当令).',
    forbiddenEn: ['split-day commander', 'commanding qi of the day'],
  },
  日柱: {
    category: 'pillar_and_palace',
    zh: '日柱',
    enShort: 'Day Pillar',
    definitionEn: 'Core natal pillar containing the Day Master stem and Day Branch (Spouse/Inner Palace).',
    pitfallEn: 'Activation of the Day Branch can reflect personal rhythm or close partnership dynamics; check context first.',
  },
  时柱: {
    category: 'pillar_and_palace',
    zh: '时柱',
    enShort: 'Hour Pillar',
    definitionEn: 'Fourth natal pillar reflecting output, private follow-through, and later-stage momentum when birth hour is known.',
    pitfallEn: 'When birth hour is unknown (3-pillar chart), never guess, imply, or reference the Hour Pillar.',
  },
  日主: {
    category: 'pillar_and_palace',
    zh: '日主',
    enShort: 'Day Master',
    definitionEn: 'The Heavenly Stem of the Day Pillar used as the relational reference point for all Ten Gods.',
    pitfallEn: 'Day Master capacity measures structural load-bearing in the chart, not personal willpower or moral strength.',
  },
  夫妻宫: {
    category: 'pillar_and_palace',
    zh: '夫妻宫',
    enShort: 'Spouse Palace (Day Branch)',
    definitionEn: 'Relational reading of the Day Branch when evaluating intimacy, boundaries, and close partnership.',
    pitfallEn: 'If relationship status is unknown or single, frame conditionally rather than assuming a current partner.',
  },
};

export const TEN_GOD_GLOSSARY: Record<string, BaziGlossaryEntry> = {
  比肩: {
    category: 'ten_god',
    zh: '比肩',
    enShort: 'Companion',
    aliasesEn: ['Friend', 'Parallel Peer'],
    definitionEn: 'Same-element, same-polarity relation to the Day Master indicating self-direction, peer parity, and shared footing.',
    pitfallEn: 'Describe as autonomous pacing or peer overlap in context — never rename into a persona like "The Lone Wolf".',
    forbiddenEn: ['The Lone Wolf', 'The Individualist'],
  },
  劫财: {
    category: 'ten_god',
    zh: '劫财',
    enShort: 'Rival Peer',
    aliasesEn: ['Rob Wealth', 'Competitive Peer'],
    definitionEn: 'Same-element, opposite-polarity relation to the Day Master indicating shared bandwidth, competition, or collective momentum.',
    pitfallEn: 'Never translate literally as guaranteed financial theft or loss; explain bandwidth/resource sharing conditionally.',
    forbiddenEn: ['The Rebel', 'The Thief', 'guaranteed money loss'],
  },
  食神: {
    category: 'ten_god',
    zh: '食神',
    enShort: 'Eating God',
    aliasesEn: ['Measured Output', 'Gentle Output'],
    definitionEn: 'Same-polarity output relation generated by the Day Master indicating steady expression, craft, and pressure release.',
    pitfallEn: 'Traditional relational name — never treat literally as food/overeating or rename into "The Artist".',
    forbiddenEn: ['The Artist', 'The Hedonist'],
  },
  伤官: {
    category: 'ten_god',
    zh: '伤官',
    enShort: 'Hurting Officer',
    aliasesEn: ['Sharp Output', 'Challenging Output'],
    definitionEn: 'Opposite-polarity output relation generated by the Day Master indicating pointed expression, critique, and rule-questioning.',
    pitfallEn: 'Traditional relational name — never predict authority conflict, legal trouble, or breakup as fate, and never call the user "The Maverick".',
    forbiddenEn: ['The Maverick', 'The Destroyer'],
  },
  偏财: {
    category: 'ten_god',
    zh: '偏财',
    enShort: 'Indirect Wealth',
    aliasesEn: ['Dynamic Resource Flow'],
    definitionEn: 'Same-polarity relation controlled by the Day Master indicating flexible allocation, external opportunities, and situational judgment.',
    pitfallEn: 'Never turn Indirect Wealth into windfall predictions, gambling advice, or stock/crypto recommendations.',
    forbiddenEn: ['The Gambler', 'The Tycoon', 'windfall incoming'],
  },
  正财: {
    category: 'ten_god',
    zh: '正财',
    enShort: 'Direct Wealth',
    aliasesEn: ['Steady Resource'],
    definitionEn: 'Opposite-polarity relation controlled by the Day Master indicating tangible commitments, steady upkeep, and practical accounting.',
    pitfallEn: 'Never equate Direct Wealth appearance with salary raises or guaranteed income.',
    forbiddenEn: ['The Accountant', 'guaranteed income'],
  },
  七杀: {
    category: 'ten_god',
    zh: '七杀',
    enShort: 'Seven Killings',
    aliasesEn: ['Indirect Officer', 'High-Pressure Counterforce'],
    definitionEn: 'Same-polarity controlling relation on the Day Master representing urgent demands, external pressure, and sharp boundaries — never violence or a fixed persona.',
    pitfallEn: 'Explain clearly that Seven Killings is a traditional high-pressure counterforce relation, never physical danger, illness, or calling the user "The Warrior".',
    forbiddenEn: ['The Warrior', 'The Killer', 'violence', 'disaster'],
  },
  正官: {
    category: 'ten_god',
    zh: '正官',
    enShort: 'Direct Officer',
    aliasesEn: ['Structured Authority'],
    definitionEn: 'Opposite-polarity controlling relation on the Day Master representing standards, accountability, formal roles, and commitments.',
    pitfallEn: 'Do not assume a boss, promotion, or marriage partner from an isolated Direct Officer.',
    forbiddenEn: ['The Judge', 'The Conformist'],
  },
  偏印: {
    category: 'ten_god',
    zh: '偏印',
    enShort: 'Indirect Resource',
    aliasesEn: ['Unconventional Support', 'Reflective Filter'],
    definitionEn: 'Same-polarity generating relation to the Day Master representing selective intake, second-angle analysis, and protective distance.',
    pitfallEn: 'Never rename into "Intuition" or "The Mystic", and never diagnose isolation or anxiety.',
    forbiddenEn: ['The Mystic', 'Intuition Archetype', 'The Hermit'],
  },
  正印: {
    category: 'ten_god',
    zh: '正印',
    enShort: 'Direct Resource',
    aliasesEn: ['Steady Support', 'Buffering Resource'],
    definitionEn: 'Opposite-polarity generating relation to the Day Master representing replenishment, backing, synthesis, and absorptive buffer.',
    pitfallEn: 'Do not equate Direct Resource with passivity or guaranteed academic/credential success.',
    forbiddenEn: ['The Caregiver', 'The Sage'],
  },
};

export const LIFECYCLE_STAGE_GLOSSARY: Record<string, BaziGlossaryEntry> = {
  长生: {
    category: 'lifecycle_stage',
    zh: '长生',
    enShort: 'Growth Stage',
    definitionEn: 'First phase of the twelve cyclical qi stages indicating emerging momentum.',
    pitfallEn: 'Cyclical qi phase only — never literal birth or longevity.',
  },
  沐浴: {
    category: 'lifecycle_stage',
    zh: '沐浴',
    enShort: 'Bathing Stage',
    definitionEn: 'Second cyclical qi phase indicating early exposure, sensitivity, and recalibration.',
    pitfallEn: 'Cyclical phase only — never moralize as romantic scandal or instability.',
  },
  冠带: {
    category: 'lifecycle_stage',
    zh: '冠带',
    enShort: 'Crowning Stage',
    definitionEn: 'Third cyclical qi phase indicating taking shape and preparing for formal responsibility.',
    pitfallEn: 'Cyclical phase only — not a literal ceremony or promotion.',
  },
  临官: {
    category: 'lifecycle_stage',
    zh: '临官',
    enShort: 'Official Stage',
    definitionEn: 'Fourth cyclical qi phase indicating established footing and active execution.',
    pitfallEn: 'Cyclical phase only — does not by itself predict government or executive rank.',
  },
  帝旺: {
    category: 'lifecycle_stage',
    zh: '帝旺',
    enShort: 'Peak Stage',
    definitionEn: 'Fifth cyclical qi phase indicating full extension near a turning point.',
    pitfallEn: 'Cyclical phase only — peak extension is not automatic success or arrogance.',
  },
  衰: {
    category: 'lifecycle_stage',
    zh: '衰',
    enShort: 'Waning Stage',
    definitionEn: 'Sixth cyclical qi phase indicating post-peak moderation and conserved effort.',
    pitfallEn: 'Cyclical phase only — never translate as personal decline, failure, or physical weakness.',
  },
  病: {
    category: 'lifecycle_stage',
    zh: '病',
    enShort: 'Ailing Stage',
    definitionEn: 'Seventh cyclical qi phase indicating uneven momentum in the twelve-stage cycle.',
    pitfallEn: 'Strictly a cyclical phase name — NEVER interpret as medical illness or physical symptoms.',
    forbiddenEn: ['illness', 'disease', 'getting sick'],
  },
  死: {
    category: 'lifecycle_stage',
    zh: '死',
    enShort: 'Stillness Stage',
    definitionEn: 'Eighth cyclical qi phase indicating quieted outward motion in the twelve-stage cycle.',
    pitfallEn: 'Strictly a cyclical phase name — NEVER translate literally as "Death" in prose or link to mortality/harm.',
    forbiddenEn: ['Death', 'dying', 'fatal'],
  },
  墓: {
    category: 'lifecycle_stage',
    zh: '墓',
    enShort: 'Vault Stage',
    definitionEn: 'Ninth cyclical qi phase indicating stored, inward-held qi in the twelve-stage cycle.',
    pitfallEn: 'Mark clearly as a cyclical Vault Stage; never confuse with literal burial/mortality or ungrounded storage-opening claims.',
    forbiddenEn: ['Tomb', 'Grave', 'burial'],
  },
  绝: {
    category: 'lifecycle_stage',
    zh: '绝',
    enShort: 'Renewal-Point Stage',
    definitionEn: 'Tenth cyclical qi phase indicating the quiet inflection point before new qi forms.',
    pitfallEn: 'Strictly a cyclical transition stage — never translate as hopelessness, severance, or dead end.',
    forbiddenEn: ['Extinction', 'hopeless'],
  },
  胎: {
    category: 'lifecycle_stage',
    zh: '胎',
    enShort: 'Conception Stage',
    definitionEn: 'Eleventh cyclical qi phase indicating nascent formation in the twelve-stage cycle.',
    pitfallEn: 'Cyclical phase only — never interpret as literal pregnancy.',
  },
  养: {
    category: 'lifecycle_stage',
    zh: '养',
    enShort: 'Nurturing Stage',
    definitionEn: 'Twelfth cyclical qi phase indicating quiet incubation and gathering readiness.',
    pitfallEn: 'Cyclical phase only — not medical convalescence.',
  },
};

const SIXTY_NAYIN_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['海中金', 'Sea Metal'],
  ['炉中火', 'Furnace Fire'],
  ['大林木', 'Forest Wood'],
  ['路旁土', 'Roadside Earth'],
  ['剑锋金', 'Sword-Edge Metal'],
  ['山头火', 'Hilltop Fire'],
  ['涧下水', 'Ravine Water'],
  ['城头土', 'Rampart Earth'],
  ['白蜡金', 'Refined-Wax Metal'],
  ['杨柳木', 'Willow Wood'],
  ['泉中水', 'Spring Water'],
  ['屋上土', 'Rooftop Earth'],
  ['霹雳火', 'Thunderbolt Fire'],
  ['松柏木', 'Pine-Cypress Wood'],
  ['长流水', 'Long-Flowing Water'],
  ['沙中金', 'Alluvial Metal'],
  ['山下火', 'Foothill Fire'],
  ['平地木', 'Meadow Wood'],
  ['壁上土', 'Wall Earth'],
  ['金箔金', 'Gold-Leaf Metal'],
  ['覆灯火', 'Lantern Fire'],
  ['天河水', 'Celestial-River Water'],
  ['大驿土', 'Post-Road Earth'],
  ['钗钏金', 'Hairpin Metal'],
  ['桑柘木', 'Mulberry Wood'],
  ['大溪水', 'Mountain-Stream Water'],
  ['沙中土', 'Dune Earth'],
  ['天上火', 'Sky Fire'],
  ['石榴木', 'Pomegranate Wood'],
  ['大海水', 'Ocean Water'],
] as const;

export const NAYIN_GLOSSARY: Record<string, BaziGlossaryEntry> = Object.fromEntries(
  SIXTY_NAYIN_PAIRS.map(([zh, enShort]) => [
    zh,
    {
      category: 'nayin' as const,
      zh,
      enShort,
      definitionEn: `Traditional sixty-sexagenary Na Yin melodic-element image (${enShort}) paired with two stem-branch pillars.`,
      pitfallEn: 'Keep Na Yin as classical pillar imagery; never override core stem-branch and Ten-God mechanics with poetic metaphor.',
    },
  ]),
);

export const SHEN_SHA_GLOSSARY: Record<string, BaziGlossaryEntry> = {
  天乙贵人: {
    category: 'shen_sha',
    zh: '天乙贵人',
    enShort: 'Nobleman Star',
    definitionEn: 'Auxiliary symbolic star associated with timely support or constructive buffers.',
    pitfallEn: 'Auxiliary cue only — never promise a rescuer or override hard stem-branch interactions.',
  },
  文昌贵人: {
    category: 'shen_sha',
    zh: '文昌贵人',
    enShort: 'Academic Star',
    definitionEn: 'Auxiliary symbolic star associated with structured study, writing, and clear articulation.',
    pitfallEn: 'Never guarantee exam outcomes or credentials.',
  },
  阳刃: {
    category: 'shen_sha',
    zh: '阳刃',
    enShort: 'Yang Edge',
    aliasesEn: ['Blade Star'],
    definitionEn: 'Auxiliary high-intensity peer-edge marker on Yang Day Masters indicating concentrated drive and sharp boundaries.',
    pitfallEn: 'Never predict injury, surgery, or violence.',
  },
  羊刃: {
    category: 'shen_sha',
    zh: '羊刃',
    enShort: 'Yang Edge',
    definitionEn: 'Common variant writing of 阳刃 indicating concentrated peer-edge intensity.',
    pitfallEn: 'Never predict injury, surgery, or violence.',
  },
  红艳: {
    category: 'shen_sha',
    zh: '红艳',
    enShort: 'Red Charm Star',
    definitionEn: 'Auxiliary interpersonal attraction marker.',
    pitfallEn: 'Never moralize as infidelity or romantic trouble.',
  },
  孤辰: {
    category: 'shen_sha',
    zh: '孤辰',
    enShort: 'Solitary Star',
    definitionEn: 'Auxiliary marker associated with independent space and self-contained pacing.',
    pitfallEn: 'Never tell the user they are destined to be lonely.',
  },
  寡宿: {
    category: 'shen_sha',
    zh: '寡宿',
    enShort: 'Quiet-Retreat Star',
    definitionEn: 'Auxiliary marker associated with inward boundaries and selective closeness.',
    pitfallEn: 'Never translate as "Widow Star" or predict separation/bereavement.',
    forbiddenEn: ['Widow Star'],
  },
  大耗: {
    category: 'shen_sha',
    zh: '大耗',
    enShort: 'Drainage Star',
    definitionEn: 'Auxiliary marker flagging scattered effort or unplanned outlay.',
    pitfallEn: 'Never predict guaranteed financial loss.',
  },
  将星: {
    category: 'shen_sha',
    zh: '将星',
    enShort: 'Command Star',
    definitionEn: 'Auxiliary marker associated with coordination and steadiness at the center.',
    pitfallEn: 'Do not assume managerial rank.',
  },
  华盖: {
    category: 'shen_sha',
    zh: '华盖',
    enShort: 'Canopy Star',
    definitionEn: 'Auxiliary marker associated with reflective depth, craft, and comfort with solitude.',
    pitfallEn: 'Do not stereotype as detachment from ordinary life.',
  },
  驿马: {
    category: 'shen_sha',
    zh: '驿马',
    enShort: 'Traveling Horse',
    definitionEn: 'Auxiliary mobility marker associated with movement, switching contexts, or changing pace.',
    pitfallEn: 'Do not fabricate flights, relocation, or job changes when ungrounded.',
  },
  劫煞: {
    category: 'shen_sha',
    zh: '劫煞',
    enShort: 'Sudden-Shift Star',
    definitionEn: 'Auxiliary friction marker suggesting sharper external bottlenecks when corroborated.',
    pitfallEn: 'Never translate as robbery, disaster, or danger.',
  },
  亡神: {
    category: 'shen_sha',
    zh: '亡神',
    enShort: 'Mental-Drain Star',
    definitionEn: 'Auxiliary marker suggesting cognitive bandwidth drain or overextension when corroborated.',
    pitfallEn: 'Never translate literally as "Lost Spirit" or link to harm/illness.',
  },
  桃花: {
    category: 'shen_sha',
    zh: '桃花',
    enShort: 'Peach Blossom',
    definitionEn: 'Auxiliary social-warmth and interpersonal visibility marker.',
    pitfallEn: 'Can reflect social visibility or rapport, not automatic romance or affair.',
  },
  天德: {
    category: 'shen_sha',
    zh: '天德',
    enShort: 'Heavenly Virtue',
    definitionEn: 'Auxiliary moderating star associated with steadier de-escalation.',
    pitfallEn: 'Never treat as immunity from real-world trade-offs.',
  },
  月德: {
    category: 'shen_sha',
    zh: '月德',
    enShort: 'Monthly Virtue',
    definitionEn: 'Auxiliary moderating star associated with measured goodwill and buffering.',
    pitfallEn: 'Auxiliary context only, subordinate to actual stem-branch mechanics.',
  },
};

export const MINGLI_RELATION_GLOSSARY: Record<string, BaziGlossaryEntry> = {
  stem_five_combination: {
    category: 'mingli_relation',
    zh: '天干五合',
    enShort: 'Stem Combination',
    definitionEn: 'Pairing between two Heavenly Stems that binds, coordinates, ordiverts attention across participating positions.',
    pitfallEn: 'Combination is not automatically smooth or lucky; do not claim elemental transformation unless factually established.',
  },
  stem_control_clash: {
    category: 'mingli_relation',
    zh: '天干相冲/相克',
    enShort: 'Stem Clash / Counter',
    definitionEn: 'Direct countering tension between two Heavenly Stems across natal or timing layers.',
    pitfallEn: 'Countering tension highlights competing priorities, not guaranteed conflict or harm.',
  },
  branch_six_combination: {
    category: 'mingli_relation',
    zh: '地支六合',
    enShort: 'Six-Harmony Branch Pairing',
    definitionEn: 'Close pairing between two Earthly Branches that links or steadies participating palaces.',
    pitfallEn: 'Pairing can also mean entanglement or delayed separation of tasks — Harmony does not equal effortless luck.',
  },
  branch_clash: {
    category: 'mingli_relation',
    zh: '地支六冲',
    enShort: 'Branch Clash',
    definitionEn: 'Direct opposite-branch activation that unsettles, accelerates, or forces adjustment in participating positions.',
    pitfallEn: 'Clash means movement or disruption of status quo, not automatic bad news.',
  },
  branch_three_harmony: {
    category: 'mingli_relation',
    zh: '地支三合',
    enShort: 'Three-Harmony Frame',
    definitionEn: 'Complete three-branch triad present across the compared positions (`full_match=true` means all three members are present, not guaranteed transformation).',
    pitfallEn: '`full_match` only confirms member completeness — never inflate event probability or declare complete elemental transformation.',
  },
  branch_half_harmony: {
    category: 'mingli_relation',
    zh: '地支半合',
    enShort: 'Half-Harmony Pairing',
    definitionEn: 'Conditional two-branch subset of a Three-Harmony triad including its center branch.',
    pitfallEn: 'Must keep the "partial / half-harmony" qualifier; never upgrade to a full Three-Harmony frame.',
  },
  branch_arch_harmony: {
    category: 'mingli_relation',
    zh: '地支拱合',
    enShort: 'Arched-Harmony Pairing',
    definitionEn: 'Conditional two-branch pairing flanking an absent center branch of a Three-Harmony triad.',
    pitfallEn: 'Must keep the conditional "arched" qualifier; the missing center branch is not actually present.',
  },
  branch_seen_stem_hidden_harmony: {
    category: 'mingli_relation',
    zh: '透干暗拱/显干半合',
    enShort: 'Stem-Backed Partial Harmony',
    definitionEn: 'Conditional branch harmony reinforced by a visible stem without full three-branch completion.',
    pitfallEn: 'Treat as a conditional leaning, never a completed three-branch frame.',
  },
  branch_three_meeting: {
    category: 'mingli_relation',
    zh: '地支三会',
    enShort: 'Seasonal Three-Meeting Frame',
    definitionEn: 'All three branches of one directional season present (`full_match=true` means member completeness only).',
    pitfallEn: 'State as complete directional members supporting a tendency without claiming absolute transformation.',
  },
  branch_half_meeting: {
    category: 'mingli_relation',
    zh: '地支半会',
    enShort: 'Partial Seasonal Meeting',
    definitionEn: 'Conditional two-branch subset of a seasonal directional group.',
    pitfallEn: 'Must retain the "partial" qualifier; never write as a full seasonal frame.',
  },
  branch_arch_meeting: {
    category: 'mingli_relation',
    zh: '地支拱会',
    enShort: 'Arched Seasonal Meeting',
    definitionEn: 'Conditional outer-pair subset of a seasonal group with the middle branch absent.',
    pitfallEn: 'Keep strictly conditional; do not invent the missing branch.',
  },
  branch_three_punishment: {
    category: 'mingli_relation',
    zh: '地支三刑',
    enShort: 'Three-Way Friction (Three-Punishment)',
    definitionEn: 'Three-branch friction pattern indicating compounding pressure, repeated adjustments, or procedural friction.',
    pitfallEn: 'Traditional term "Punishment" describes structural friction — never legal punishment, injury, or catastrophe.',
  },
  branch_punishment: {
    category: 'mingli_relation',
    zh: '地支相刑',
    enShort: 'Branch Friction (Punishment)',
    definitionEn: 'Two-branch friction pattern indicating awkward pacing, impatience, or rubbing points.',
    pitfallEn: 'Explain as practical or interpersonal friction, never disaster.',
  },
  branch_self_punishment: {
    category: 'mingli_relation',
    zh: '地支自刑',
    enShort: 'Self-Looping Branch Friction',
    definitionEn: 'Same-branch repetition pattern associated with over-rehearsing, second-guessing, or internal looping.',
    pitfallEn: 'Frame as observable overthinking or duplicated effort, never psychological diagnosis.',
  },
  branch_piercing: {
    category: 'mingli_relation',
    zh: '地支六害/相穿',
    enShort: 'Branch Harm (Cross-Friction)',
    definitionEn: 'Sideways branch interference indicating mismatched expectations or subtle wear.',
    pitfallEn: 'Explain as misaligned timing or expectations, never malice or betrayal predictions.',
  },
  branch_break: {
    category: 'mingli_relation',
    zh: '地支相破',
    enShort: 'Branch Disruption (Break)',
    definitionEn: 'Minor branch disruption indicating small interruptions, revisions, or unfinished edges.',
    pitfallEn: 'Keep proportionate — minor disruption is not a major breakdown.',
  },
  branch_hidden_combination: {
    category: 'mingli_relation',
    zh: '地支暗合',
    enShort: 'Hidden Branch Pairing',
    definitionEn: 'Conditional unspoken or behind-the-scenes linkage between hidden stems of two branches.',
    pitfallEn: 'Keep the "subtle / behind-the-scenes" qualifier; never assume secret affairs.',
  },
  branch_hidden_meeting: {
    category: 'mingli_relation',
    zh: '地支暗会',
    enShort: 'Hidden Seasonal Leaning',
    definitionEn: 'Conditional background seasonal alignment.',
    pitfallEn: 'Keep conditional and low-certainty.',
  },
  branch_same: {
    category: 'mingli_relation',
    zh: '地支伏吟/同支重复',
    enShort: 'Repeated Branch',
    definitionEn: 'Exact same Earthly Branch appearing across layers, echoing a familiar theme or pace.',
    pitfallEn: 'Means repetition of a theme, not sorrow or stagnation.',
  },
};

export const STRUCTURE_CONCEPT_GLOSSARY: Record<string, BaziGlossaryEntry> = {
  月支主气: {
    category: 'structure_concept',
    zh: '月支主气',
    enShort: 'Month-Branch Main Qi',
    definitionEn: 'Primary hidden stem of the Month Branch provided in our structure facts.',
    pitfallEn: 'Use Month-Branch Main Qi only; never claim split-day commanding stem (司令/当令).',
  },
  杀印相生: {
    category: 'structure_concept',
    zh: '杀印相生',
    enShort: 'Seven-Killings-to-Resource Path',
    definitionEn: 'Secondary interpretive path where high-pressure demands (Seven Killings) are buffered and digested through Resource support.',
    pitfallEn: 'Present as a conditional path/tendency after checking counter-signals — never declare a finalized classical pattern.',
  },
  食神制杀: {
    category: 'structure_concept',
    zh: '食神制杀',
    enShort: 'Eating-God-Tempering-Seven-Killings Path',
    definitionEn: 'Secondary interpretive path where steady output and craft (Eating God) channel and pace external pressure (Seven Killings).',
    pitfallEn: 'Present as a conditional path when both elements and relations exist in input, never as guaranteed triumph.',
  },
  墓库: {
    category: 'structure_concept',
    zh: '墓库',
    enShort: 'Storage Branch',
    definitionEn: 'Structural storage property of Chen, Xu, Chou, or Wei (`storage_present` or `storage_clashed`).',
    pitfallEn: '`storage_present` is not an opened vault; `storage_clashed` is not an automatic windfall, promotion, or accident; never invent Wealth/Officer/Resource vault labels absent from input.',
  },
};

export const BAZI_GLOSSARY_ALL: ReadonlyArray<BaziGlossaryEntry> = [
  ...Object.values(HEAVENLY_STEM_GLOSSARY),
  ...Object.values(EARTHLY_BRANCH_GLOSSARY),
  ...Object.values(FIVE_ELEMENT_GLOSSARY),
  ...Object.values(PILLAR_AND_PALACE_GLOSSARY),
  ...Object.values(TEN_GOD_GLOSSARY),
  ...Object.values(LIFECYCLE_STAGE_GLOSSARY),
  ...Object.values(NAYIN_GLOSSARY),
  ...Object.values(SHEN_SHA_GLOSSARY),
  ...Object.values(MINGLI_RELATION_GLOSSARY),
  ...Object.values(STRUCTURE_CONCEPT_GLOSSARY),
];

const GLOSSARY_BY_ZH = new Map<string, BaziGlossaryEntry>(
  BAZI_GLOSSARY_ALL.map((entry) => [entry.zh, entry]),
);

export function lookupBaziGlossary(zhOrRelationKey: string): BaziGlossaryEntry | undefined {
  return GLOSSARY_BY_ZH.get(zhOrRelationKey) ?? MINGLI_RELATION_GLOSSARY[zhOrRelationKey];
}

/**
 * Shared compact English glossary & editorial rules injected into all English first-draft
 * and faithful-rendition prompts so terminology stays 100% consistent across surfaces.
 */
export const BAZI_ENGLISH_PROMPT_GLOSSARY_GUIDE = `English Bazi Terminology & Editorial Guardrails (Single Source of Truth):
1. Language boundary: Input facts (\`fortune_facts\`, \`fact_snapshot\`, \`structure_facts\`, \`time_windows\`, and \`user_context\` / \`reality_context\`) may contain Chinese Bazi terms and Chinese or English user notes. Read and honor them accurately, then write 100% natural, idiomatic English prose with ZERO Chinese characters (no Hanzi) and NO pinyin soup in any output field.
2. Lead with life, ground with clear Bazi mechanics: Start from an observable real-life situation, inner tension, or decision checkpoint the reader can recognize immediately, then name the supporting Bazi basis in plain English, and state conditions or a concrete small step where appropriate. Never write vague filler like "strong energy today" or "cosmic shift".
3. Approved neutral English Bazi labels (use these vetted relational names, NEVER personality archetypes like "The Warrior", "The Rebel", "The Mystic", or "Intuition"):
   - Pillars & core: Year Pillar (年柱), Month Pillar (月柱), Day Pillar (日柱), Hour Pillar (时柱), Day Master (日主), Day Branch / Spouse Palace (日支/夫妻宫), Month-Branch Main Qi (月支主气).
   - Stems & Elements: Yang/Yin Wood, Yang/Yin Fire, Yang/Yin Earth, Yang/Yin Metal, Yang/Yin Water. (If naming branches in prose, write "Month Branch", "Day Branch", or clear English like "the Metal Month Branch" rather than raw pinyin dumps.)
   - Shi Shen / Ten Gods (cultural Pinyin names paired with plain-English relational cues; on Home & card headlines/previews speak plain human English without jargon, and when naming a Ten God in a detail rationale prefer Pinyin + brief relational cue rather than awkward literal phrases like "Eating God" or "Hurting Officer"; NEVER use persona labels):
     • 比肩 = Bi Jian (parallel peer / Companion) | 劫财 = Jie Cai (rival peer / shared bandwidth) | 食神 = Shi Shen (steady, measured output) | 伤官 = Shang Guan (sharp, convention-questioning output)
     • 偏财 = Pian Cai (Indirect Wealth / flexible allocation) | 正财 = Zheng Cai (Direct Wealth / steady stewardship) | 七杀 = Qi Sha (Seven Killings / high-pressure counterforce relation, never violence) | 正官 = Zheng Guan (Direct Officer / structured accountability)
     • 偏印 = Pian Yin (Indirect Resource / selective filter) | 正印 = Zheng Yin (Direct Resource / steady backing)
   - Twelve Cyclical Stages (only if cited, always mark as a cyclical stage — e.g., 墓 = Vault Stage, 死 = Stillness Stage, 病 = Ailing Stage, 衰 = Waning Stage — NEVER literal death, illness, or burial).
   - Interactions & conditional qualifiers: Stem Combination (天干五合), Stem Clash/Counter (天干相冲/相克), Six-Harmony Branch Pairing (六合), Branch Clash (六冲), Three-Harmony Frame (三合), Half-Harmony Pairing (半合), Arched-Harmony Pairing (拱合), Seasonal Three-Meeting Frame (三会), Partial Seasonal Meeting (半会), Arched Seasonal Meeting (拱会), Branch Friction / Three-Way Friction / Self-Looping Friction (相刑/三刑/自刑), Branch Harm (六害/相穿), Branch Disruption (相破), Hidden Branch Pairing (暗合), Repeated Branch (同支/伏吟).
   - Structure & Storage anchors: \`month_command\` / \`month_structure\` provides Month-Branch Main Qi (月支主气) ONLY — NEVER claim split-day commander (司令/当令). Secondary paths like Seven-Killings-to-Resource path (杀印相生) or Eating-God-tempering-Seven-Killings path (食神制杀) must be framed as conditional tendencies/paths after checking counter-signals, never finalized classical patterns. Storage branches (\`storage_present\` / \`storage_clashed\`, 墓库) never automatically mean an opened vault, windfall, promotion, or accident, and must not be invented as Wealth/Officer/Resource vaults unless present in input.
4. Classical & safety prohibitions:
   - NEVER fabricate classical quotes or attribution ("Ancient texts say...", "Classical masters wrote...", or invented quotation marks).
   - Health: focus on energy, pacing, rest, workload, and stress recovery. At most when two or more facts mutually support seasonal/thermal balance, you may gently note broad traditional warmth/coolness or rest-and-digestion rhythm — NEVER name diseases, organ abnormalities, specific physical symptoms (dry mouth, bloating, insomnia diagnosis, aches), neurological/metabolic/cardiorenal mechanisms, medications, or treatments.
   - Wealth: focus on pacing, commitments, spending boundaries, and resource allocation — NEVER recommend investments, asset classes, buying/selling, or return predictions.`;
