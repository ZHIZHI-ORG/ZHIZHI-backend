import type {
  DiTianSuiSynastryFacts,
  MangpaiSynastryFacts,
  SynastryBodyStrengthDynamics,
  SynastryElementZh,
  SynastryMuddinessFlag,
  SynastryObservedPillar,
  SynastryTwoQiBattleFact,
  ZipingSynastryFacts,
} from '../../models/Synastry';
import { WUXING_ELEMENTS } from '../baziCalculator';
import {
  clamp,
  computeTenGod,
  ELEMENT_ZH_TO_KEY,
  round2,
} from './shared';

const FLOW_CYCLE: readonly SynastryElementZh[] = ['木', '火', '土', '金', '水'];

interface BattleRule {
  pair: [SynastryElementZh, SynastryElementZh];
  mediator: SynastryElementZh;
  clashBranches: Array<[string, string]>;
  mappingZh: string;
  mappingEn: string;
}

const TWO_QI_BATTLE_RULES: readonly BattleRule[] = [
  {
    pair: ['水', '火'],
    mediator: '木',
    clashBranches: [
      ['子', '午'],
      ['巳', '亥'],
    ],
    mappingZh: '遇情绪错拍时别硬讲道理，约出来一起散步、看展或聊件具体小事最能化解僵局。',
    mappingEn: 'When emotions fall out of sync, skip heavy debates—take a walk, visit an exhibit, or share one small concrete activity.',
  },
  {
    pair: ['金', '木'],
    mediator: '水',
    clashBranches: [
      ['寅', '申'],
      ['卯', '酉'],
    ],
    mappingZh: '先倾听共情再谈对错，允许彼此留白冷却，用温和幽默与柔性转圜代替硬讲道理。',
    mappingEn: 'Listen and validate feelings before debating right or wrong; allow brief breathing room and gentle humor.',
  },
  {
    pair: ['木', '土'],
    mediator: '火',
    clashBranches: [],
    mappingZh: '主动表达欣赏，把闷在心里的想法说暖一点，适度制造轻松愉快的日常仪式感。',
    mappingEn: 'Voice appreciation directly, warm up unspoken thoughts, and add light, relaxed shared rituals.',
  },
  {
    pair: ['土', '水'],
    mediator: '金',
    clashBranches: [],
    mappingZh: '立清边界，把含糊期待说成可执行的约定，一次只谈一件事不翻旧账。',
    mappingEn: 'Turn vague expectations into clear, actionable agreements and address one topic at a time without rehashing the past.',
  },
  {
    pair: ['火', '金'],
    mediator: '土',
    clashBranches: [],
    mappingZh: '遇事慢半拍缓冲，约定清晰规则与时间表，用具体生活琐事和稳定节奏托底。',
    mappingEn: 'Slow the tempo by half a beat, agree on practical schedules, and ground tension through steady daily routines.',
  },
];

function computeLongestFlowChain(combined: Record<SynastryElementZh, number>): number {
  const active = FLOW_CYCLE.map((el) => (combined[el] ?? 0) >= 10);
  if (active.every(Boolean)) return 5;
  if (active.every((v) => !v)) return 0;

  let best = 0;
  for (let start = 0; start < 5; start++) {
    let run = 0;
    for (let step = 0; step < 5; step++) {
      if (active[(start + step) % 5]) {
        run += 1;
      } else {
        break;
      }
    }
    if (run > best) best = run;
  }
  return best;
}

function detectMuddinessFlags(
  selfPillars: SynastryObservedPillar[],
  partnerPillars: SynastryObservedPillar[],
  ziping: ZipingSynastryFacts,
): SynastryMuddinessFlag[] {
  const flags = new Set<SynastryMuddinessFlag>();

  const checkAgainst = (observerDM: string, otherPillars: SynastryObservedPillar[], selfOwnPillars: SynastryObservedPillar[]) => {
    const allStemsAndMain = [
      ...selfOwnPillars.map((p) => p.stem),
      ...selfOwnPillars.map((p) => p.hidden_stems[0]?.stem || ''),
      ...otherPillars.map((p) => p.stem),
      ...otherPillars.map((p) => p.hidden_stems[0]?.stem || ''),
    ].filter(Boolean);

    const tenGods = allStemsAndMain.map((s) => computeTenGod(observerDM, s));
    const coreOtherTenGods = otherPillars
      .filter((p) => p.position === 'day' || p.position === 'month')
      .flatMap((p) => [
        computeTenGod(observerDM, p.stem),
        computeTenGod(observerDM, p.hidden_stems[0]?.stem || ''),
      ]);

    // 枭印夺食: 偏印 + 食神 coexist across charts with core trigger and weak wealth
    if (
      tenGods.includes('食神') &&
      coreOtherTenGods.includes('偏印') &&
      !tenGods.includes('偏财') &&
      !tenGods.includes('正财')
    ) {
      flags.add('owl_steals_food');
    }

    // 财印交战: strong wealth clashing resource across core pillars without officer mediation
    const hasCoreWealth = coreOtherTenGods.includes('正财') || coreOtherTenGods.includes('偏财');
    const hasCoreResource = selfOwnPillars
      .filter((p) => p.position === 'day' || p.position === 'month')
      .some((p) => {
        const tg = computeTenGod(observerDM, p.stem);
        const bg = computeTenGod(observerDM, p.hidden_stems[0]?.stem || '');
        return tg === '正印' || tg === '偏印' || bg === '正印' || bg === '偏印';
      });
    if (hasCoreWealth && hasCoreResource && !tenGods.includes('正官') && !tenGods.includes('七杀')) {
      flags.add('wealth_resource_clash');
    }

    // 官杀混杂: both 正官 and 七杀 prominently visible across both charts' core stems
    const visibleAll = [
      ...selfOwnPillars.map((p) => computeTenGod(observerDM, p.stem)),
      ...otherPillars.map((p) => computeTenGod(observerDM, p.stem)),
    ];
    if (visibleAll.includes('正官') && visibleAll.includes('七杀')) {
      flags.add('officer_killing_mixed');
    }
  };

  checkAgainst(ziping.self_profile.day_master, partnerPillars, selfPillars);
  checkAgainst(ziping.partner_profile.day_master, selfPillars, partnerPillars);

  return [...flags];
}

/**
 * Layer P4: DiTianSui Body Strength, Combined 5-Element Circulation Loop & Two-Qi Mediator (Contract §1.4).
 */
export function evaluateDiTianSuiSynastry(
  selfPillars: SynastryObservedPillar[],
  partnerPillars: SynastryObservedPillar[],
  ziping: ZipingSynastryFacts,
  mangpai: MangpaiSynastryFacts,
): DiTianSuiSynastryFacts {
  const selfBand = ziping.self_profile.day_master_strength_band;
  const partnerBand = ziping.partner_profile.day_master_strength_band;

  let bodyDynamics: SynastryBodyStrengthDynamics;
  if (
    (selfBand === 'strong' && partnerBand === 'weak') ||
    (selfBand === 'weak' && partnerBand === 'strong')
  ) {
    bodyDynamics = 'complementary_anchor';
  } else if (selfBand === 'strong' && partnerBand === 'strong') {
    bodyDynamics = 'dual_strong_autonomy';
  } else if (selfBand === 'weak' && partnerBand === 'weak') {
    bodyDynamics = 'dual_gentle_resonance';
  } else {
    bodyDynamics = 'steady_balanced';
  }

  const combined: Record<SynastryElementZh, number> = {
    木: round2(0.5 * ziping.self_profile.wuxing_percent['木'] + 0.5 * ziping.partner_profile.wuxing_percent['木']),
    火: round2(0.5 * ziping.self_profile.wuxing_percent['火'] + 0.5 * ziping.partner_profile.wuxing_percent['火']),
    土: round2(0.5 * ziping.self_profile.wuxing_percent['土'] + 0.5 * ziping.partner_profile.wuxing_percent['土']),
    金: round2(0.5 * ziping.self_profile.wuxing_percent['金'] + 0.5 * ziping.partner_profile.wuxing_percent['金']),
    水: round2(0.5 * ziping.self_profile.wuxing_percent['水'] + 0.5 * ziping.partner_profile.wuxing_percent['水']),
  };

  const longestFlowChain = computeLongestFlowChain(combined);
  const chainScoreByLen: Record<number, number> = {
    5: 95,
    4: 78,
    3: 60,
    2: 42,
    1: 25,
    0: 15,
  };
  const chainScore = chainScoreByLen[longestFlowChain] ?? 40;

  const deviationSum = WUXING_ELEMENTS.reduce(
    (sum, el) => sum + Math.abs((combined[el] ?? 0) / 100 - 0.2),
    0,
  );
  const entropyScore = round2(clamp(100 * (1 - (0.5 * deviationSum) / 0.8), 0, 100));

  const muddinessFlags = detectMuddinessFlags(selfPillars, partnerPillars, ziping);
  const muddinessPenalty = Math.min(15, muddinessFlags.length * 5);

  const circulationIndex = clamp(
    Math.round(0.65 * entropyScore + 0.35 * chainScore - muddinessPenalty),
    20,
    98,
  );

  // Two-Qi Battles & Mediator God detection
  const coreClashes = mangpai.relations.filter(
    (r) =>
      (r.relation_type === 'branch_six_clash' || r.relation_type === 'heaven_earth_clash') &&
      (r.self_pillar === 'day' ||
        r.self_pillar === 'month' ||
        r.partner_pillar === 'day' ||
        r.partner_pillar === 'month'),
  );

  const battles: SynastryTwoQiBattleFact[] = [];
  for (const rule of TWO_QI_BATTLE_RULES) {
    const [e1, e2] = rule.pair;
    const med = rule.mediator;

    const a1 = ziping.self_profile.wuxing_percent[e1] ?? 0;
    const a2 = ziping.self_profile.wuxing_percent[e2] ?? 0;
    const b1 = ziping.partner_profile.wuxing_percent[e1] ?? 0;
    const b2 = ziping.partner_profile.wuxing_percent[e2] ?? 0;
    const medA = ziping.self_profile.wuxing_percent[med] ?? 0;
    const medB = ziping.partner_profile.wuxing_percent[med] ?? 0;

    const dominanceTrigger =
      ((a1 >= 25 && b2 >= 25) || (a2 >= 25 && b1 >= 25)) && (medA < 15 || medB < 15);

    const clashTrigger = coreClashes.some((c) => {
      const sB = c.char_layer === 'both' ? c.self_char.slice(-1) : c.self_char;
      const pB = c.char_layer === 'both' ? c.partner_char.slice(-1) : c.partner_char;
      return rule.clashBranches.some(
        ([x, y]) => (sB === x && pB === y) || (sB === y && pB === x),
      );
    });

    if (!dominanceTrigger && !clashTrigger) continue;

    const selfHolds = medA >= 16 && ziping.self_profile.all_roots.includes(med);
    const partnerHolds = medB >= 16 && ziping.partner_profile.all_roots.includes(med);
    const holder: 'self' | 'partner' | 'both' | 'neither' =
      selfHolds && partnerHolds
        ? 'both'
        : selfHolds
          ? 'self'
          : partnerHolds
            ? 'partner'
            : 'neither';

    battles.push({
      clashing_elements: rule.pair,
      mediator_element: med,
      mediator_element_key: ELEMENT_ZH_TO_KEY[med],
      in_chart_holder: holder,
      trigger_source:
        dominanceTrigger && clashTrigger
          ? 'both'
          : clashTrigger
            ? 'core_palace_clash'
            : 'element_dominance',
      behavioral_mapping_zh: rule.mappingZh,
      behavioral_mapping_en: rule.mappingEn,
    });
  }

  // Sort battles: core-palace clash + both first, then element dominance
  battles.sort((a, b) => {
    const rank = (s: SynastryTwoQiBattleFact['trigger_source']) =>
      s === 'both' ? 3 : s === 'core_palace_clash' ? 2 : 1;
    return rank(b.trigger_source) - rank(a.trigger_source);
  });

  return {
    self_strength_band: selfBand,
    partner_strength_band: partnerBand,
    body_strength_dynamics: bodyDynamics,
    combined_wuxing_percent: combined,
    longest_flow_chain: longestFlowChain,
    entropy_score: entropyScore,
    muddiness_flags: muddinessFlags,
    muddiness_penalty: muddinessPenalty,
    circulation_index: circulationIndex,
    two_qi_battles: battles,
    primary_mediator: battles[0] ?? null,
  };
}
