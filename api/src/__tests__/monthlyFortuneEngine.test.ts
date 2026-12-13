import assert from 'node:assert/strict';
import { Gender, type BaziProfile } from '../models/BaziProfile';
import {
  MONTHLY_FORTUNE_ARTIFACT_STATUSES,
  MONTHLY_FORTUNE_BANNER_STATUSES,
  MONTHLY_FORTUNE_SCHEMA_VERSION,
  type MonthlyFortuneReportContent,
  type MonthlyFortuneSummaryDTO,
} from '../models/MonthlyFortune';
import {
  buildDeterministicMonthlyBannerPreview,
  hashMonthlyFortuneFacts,
  projectMonthlyFortuneFacts,
  resolveShanghaiDateString,
} from '../services/monthlyFortuneFactProjector';
import { calculateFullChart, type PillarData } from '../utils/baziCalculator';
import { assertEnglishProseHasNoCjk } from '../utils/locale';
import {
  buildMangpaiStructureFacts,
  YANG_REN_BRANCH_BY_YANG_STEM,
  YIN_JIE_CAI_PEAK_BRANCH_BY_YIN_STEM,
} from '../utils/mangpaiStructureFacts';

const TWELVE_STAGE_FORBIDDEN_WORDS = /长生|沐浴|冠带|临官|帝旺|死|墓|绝|胎|养/;
const TWELVE_STAGE_FORBIDDEN_KEYS = new Set([
  'lifecycle',
  'self_sitting',
  'selfSitting',
  'di_shi',
  'diShi',
]);
const RAW_BAZI_BANNER_JARGON =
  /印星|正印|偏印|正官|七杀|正财|偏财|食神|伤官|比肩|劫财|盖头|截脚|虚透|羊刃|阳刃|伏吟|空亡|调候|宾位|主位|十神|命书/;

function makePillar(
  name: string,
  stem: string,
  branch: string,
  tenGod: string,
  hiddenStems: Array<{ stem: string; tenGod: string; element: string }>,
): PillarData {
  const stemElementMap: Record<string, string> = {
    甲: '木', 乙: '木', 丙: '火', 丁: '火', 戊: '土',
    己: '土', 庚: '金', 辛: '金', 壬: '水', 癸: '水',
  };
  const branchElementMap: Record<string, string> = {
    子: '水', 丑: '土', 寅: '木', 卯: '木', 辰: '土', 巳: '火',
    午: '火', 未: '土', 申: '金', 酉: '金', 戌: '土', 亥: '水',
  };
  return {
    name,
    stem,
    stemElement: stemElementMap[stem] || '',
    branch,
    branchElement: branchElementMap[branch] || '',
    ganZhi: `${stem}${branch}`,
    tenGod,
    hiddenStems,
    lifecycle: '帝旺', // Intentionally populated in raw fixture to test strict stripping!
    selfSitting: '长生',
    voidInfo: '辰巳',
    naYin: '',
    shenSha: ['学堂', '天乙贵人'],
  };
}

function collectObjectKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    value.forEach((item) => collectObjectKeys(item, out));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out.add(k);
      collectObjectKeys(v, out);
    }
  }
  return out;
}

async function makeProfileWithChart(params: {
  birthYear: number;
  birthMonth: number;
  birthDay: number;
  birthHour: number | null;
  birthMinute?: number;
  gender?: Gender;
}): Promise<BaziProfile> {
  const hasKnownHour = params.birthHour !== null;
  const chart = await calculateFullChart(
    params.birthYear,
    params.birthMonth,
    params.birthDay,
    params.birthHour ?? 12,
    params.birthMinute ?? 0,
    false,
    params.gender === Gender.FEMALE ? 2 : 1,
    1,
  );
  chart.calculationInfo = hasKnownHour
    ? {}
    : { hourPrecision: 'unknown', internalFallbackHour: 12 };

  return {
    id: '00000000-0000-4000-8000-000000000101',
    owner_user_id: '00000000-0000-4000-8000-000000000202',
    is_owner: true,
    name: '测试本人',
    gender: params.gender ?? Gender.MALE,
    birth_year: params.birthYear,
    birth_month: params.birthMonth,
    birth_day: params.birthDay,
    birth_hour: params.birthHour,
    birth_minute: hasKnownHour ? (params.birthMinute ?? 0) : null,
    is_lunar: false,
    birth_timezone: 'Asia/Shanghai',
    bazi_year_stem: chart.year.stem,
    bazi_year_branch: chart.year.branch,
    bazi_month_stem: chart.month.stem,
    bazi_month_branch: chart.month.branch,
    bazi_day_stem: chart.day.stem,
    bazi_day_branch: chart.day.branch,
    bazi_hour_stem: hasKnownHour ? chart.time.stem : null,
    bazi_hour_branch: hasKnownHour ? chart.time.branch : null,
    day_master: chart.dayMaster,
    day_master_element: chart.dayMasterElement,
    calculation_metadata: hasKnownHour
      ? {}
      : { hour_precision: 'unknown', internal_fallback_hour: 12 },
    full_chart: chart,
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
  };
}

export async function runMonthlyFortuneEngineTests(): Promise<void> {
  // ── 1. Wire Contract & Recoverable Status Enum Verification ──
  assert.deepEqual(MONTHLY_FORTUNE_ARTIFACT_STATUSES, ['generating', 'retry_wait', 'ready']);
  assert.equal(
    (MONTHLY_FORTUNE_ARTIFACT_STATUSES as readonly string[]).includes('failed'),
    false,
    'MonthlyFortuneArtifactStatus must NOT have a terminal failed state',
  );
  assert.deepEqual(MONTHLY_FORTUNE_BANNER_STATUSES, ['pending', 'generating', 'ready']);

  const sampleReportTypeCheck: MonthlyFortuneReportContent = {
    schema_version: MONTHLY_FORTUNE_SCHEMA_VERSION,
    liuyue_key: '2026-己亥',
    year_gan_zhi: '丙午',
    month_gan_zhi: '己亥',
    solar_term_start: { name: '立冬', date: '2026-11-07' },
    solar_term_mid: { name: '小雪', date: '2026-11-22' },
    solar_term_end: {
      name: '大雪',
      date: '2026-12-07',
      inclusive_end_date: '2026-12-06',
      next_month_gan_zhi: '庚子',
    },
    hero: {
      dateline: '丙午年 · 己亥月 · 立冬至大雪前一日',
      headline: '外势渐开而内里求稳，先把要紧事落进实处',
      summary_hook: '立冬入月后合作渐明，小雪前后守住节奏即可稳步收束。',
      core_mantra: '先核实利，再扩边界。',
    },
    vol_1_overall: {
      volume_label: '第一卷',
      title: '本月总势',
      description: '流年与流月交汇定调',
      opening_paragraphs: ['第一段正文。'],
      opening_focus: '第一段正文。',
      phases: [
        { key: 'early', label: '上旬', sub_note: '初入交节', date_range: '11.07 — 11.16', body: '上旬正文', focus: null },
        { key: 'mid', label: '中旬', sub_note: '小雪换气', date_range: '11.17 — 11.26', body: '中旬正文', focus: null },
        { key: 'late', label: '下旬', sub_note: '收口定盘', date_range: '11.27 — 12.06', body: '下旬正文', focus: null },
      ],
    },
    vol_2_career: {
      volume_label: '第二卷',
      title: '事业与功名',
      description: '角色协同与推进重心',
      sections: [{ main_title: '权责归位', sub_note: '先定边界再提速', paragraphs: ['事业段落。'], focus: null }],
    },
    vol_3_wealth: {
      volume_label: '第三卷',
      title: '财帛与资源',
      description: '进账通道与暗耗防控',
      sections: [{ main_title: '核清账目', sub_note: '重回款轻虚名', paragraphs: ['财帛段落。'], focus: null }],
    },
    vol_4_relationship: {
      volume_label: '第四卷',
      title: '感情与关系',
      description: '单路深写关系连接',
      relationship_route: 'single',
      sections: [{ main_title: '慢筛真意', sub_note: '看行动胜过口头', paragraphs: ['感情段落。'], focus: null }],
    },
    wellness_note: {
      label: '附笺 · 节气调候与身心',
      tag: '寒湿初起 · 护暖安神',
      body: '立冬后早晚温差渐显，规律作息。',
    },
    vol_5_key_dates: {
      volume_label: '第五卷',
      title: '月内关键应期',
      description: '四处实历关键节点',
      items: [
        {
          ref_id: 'K1',
          solar_date: '2026-11-11',
          display_date: '11月11日',
          day_gan_zhi: '甲辰',
          tag: '协同窗口',
          tone: 'favorable',
          body: '宜推进沟通。',
        },
      ],
      colophon: '顺时而作，岁末安澜。',
    },
  };
  const sampleSummaryDto: MonthlyFortuneSummaryDTO = {
    liuyue_key: '2026-己亥',
    status: 'ready',
    artifact_id: '00000000-0000-4000-8000-000000000999',
    eyebrow: '流月运书 · 丙午年己亥月',
    headline: sampleReportTypeCheck.hero.headline,
    hook: sampleReportTypeCheck.hero.summary_hook,
    solar_range_label: '立冬 11.07 — 12.06',
    poll_after_ms: null,
    access: {
      user_id: 'u1',
      policy_version: 'base_membership_v1',
      plan: 'member',
      checked_at: '2026-11-08T00:00:00.000Z',
      member_until: '2027-11-08T00:00:00.000Z',
      home_reading_count: 5,
      home_follow_ups_enabled: true,
      monthly_fortune_enabled: true,
      product_day: '2026-11-08',
      reset_at: '2026-11-09T00:00:00.000Z',
      large: { limit: 10, used: 0, reserved: 0, remaining: 10 },
      medium: { limit: 10, used: 0, reserved: 0, remaining: 10 },
    },
    report: sampleReportTypeCheck,
  };
  assert.equal(sampleSummaryDto.report?.schema_version, 'monthly_fortune_v1');

  // ── 2. Yang-Ren (ONLY 5 Yang Stems) vs Yin-Jie (5 Yin Stems `寅巳申亥`, NEVER tomb branches) ──
  const expectedYang: Record<string, string> = {
    甲: '卯',
    丙: '午',
    戊: '午',
    庚: '酉',
    壬: '子',
  };
  assert.deepEqual(YANG_REN_BRANCH_BY_YANG_STEM, expectedYang);
  for (const [stem, expectedBranch] of Object.entries(expectedYang)) {
    const facts = buildMangpaiStructureFacts({
      dayMaster: stem,
      year: makePillar('年柱', '甲', '子', '比肩', [{ stem: '癸', tenGod: '正印', element: '水' }]),
      month: makePillar('月柱', '丙', expectedBranch, '食神', [{ stem: '乙', tenGod: '劫财', element: '木' }]),
      day: makePillar('日柱', stem, '辰', '日主', [{ stem: '戊', tenGod: '偏财', element: '土' }]),
      liunian: { gan_zhi: '丙午', stem: '丙', branch: '午' },
      liuyue: { gan_zhi: '己亥', stem: '己', branch: '亥' },
    });
    assert.equal(facts.blade_and_peer_peak.is_yang_day_master, true);
    assert.equal(facts.blade_and_peer_peak.yang_ren_branch, expectedBranch);
    assert.equal(facts.blade_and_peer_peak.jie_cai_peak_branch, null);
  }

  const expectedYin: Record<string, string> = {
    乙: '寅',
    丁: '巳',
    己: '巳',
    辛: '申',
    癸: '亥',
  };
  assert.deepEqual(YIN_JIE_CAI_PEAK_BRANCH_BY_YIN_STEM, expectedYin);
  const tombBranches = new Set(['辰', '戌', '丑', '未']);
  for (const [yinStem, expectedPeak] of Object.entries(expectedYin)) {
    assert.equal(tombBranches.has(expectedPeak), false, 'Yin stem peak branch must NEVER be a tomb branch');
    const facts = buildMangpaiStructureFacts({
      dayMaster: yinStem,
      year: makePillar('年柱', '甲', '辰', '劫财', [{ stem: '戊', tenGod: '正财', element: '土' }]),
      month: makePillar('月柱', '丙', '戌', '伤官', [{ stem: '戊', tenGod: '正财', element: '土' }]),
      day: makePillar('日柱', yinStem, expectedPeak, '日主', []),
      liunian: { gan_zhi: '丙午', stem: '丙', branch: '午' },
      liuyue: { gan_zhi: '己亥', stem: '己', branch: '亥' },
    });
    assert.equal(facts.blade_and_peer_peak.is_yang_day_master, false);
    assert.equal(
      facts.blade_and_peer_peak.yang_ren_branch,
      null,
      `Yin stem ${yinStem} must NEVER be assigned a Yang-Ren branch`,
    );
    assert.equal(facts.blade_and_peer_peak.jie_cai_peak_branch, expectedPeak);
    assert.ok(facts.blade_and_peer_peak.jie_cai_peak_present_in.includes('day'));
  }

  // ── 3. Host-Seated Wealth/Officer Clash & Piercing Anti-Inversion vs Guest Capture ──
  // Case 3A: 壬午日 (午 sits on Host day, carrying 丁正财 + 己正官) clashed by 庚子月 (子午冲)
  const hostClashedFacts = buildMangpaiStructureFacts({
    dayMaster: '壬',
    hourPrecision: 'known',
    year: makePillar('年柱', '甲', '寅', '食神', [{ stem: '甲', tenGod: '食神', element: '木' }]),
    month: makePillar('月柱', '丙', '申', '偏财', [{ stem: '庚', tenGod: '偏印', element: '金' }]),
    day: makePillar('日柱', '壬', '午', '日主', [
      { stem: '丁', tenGod: '正财', element: '火' },
      { stem: '己', tenGod: '正官', element: '土' },
    ]),
    hour: makePillar('时柱', '辛', '亥', '正印', [{ stem: '壬', tenGod: '比肩', element: '水' }]),
    liunian: { gan_zhi: '丙午', stem: '丙', branch: '午' },
    liuyue: { gan_zhi: '庚子', stem: '庚', branch: '子' },
  });
  assert.equal(hostClashedFacts.anti_inversion_guard_triggered, true);
  assert.ok(
    hostClashedFacts.work_vectors.some(
      (v) =>
        v.classification === 'host_palace_strain_or_loss'
        && v.host_palace === 'day'
        && v.palace_impacts.includes('spouse_palace_shaken')
        && v.palace_impacts.includes('resource_or_wealth_drain')
        && v.is_wealth_or_officer_capture === false,
    ),
    'Clashing day-seated wealth/officer MUST be host_palace_strain_or_loss, never capture',
  );
  assert.equal(
    hostClashedFacts.work_vectors.some((v) => v.is_wealth_or_officer_capture),
    false,
    'Zero wealth/officer capture vectors allowed when day palace wealth/officer is clashed',
  );

  // Case 3B: 甲戌日 (戌 storage vault on Host day holding 戊偏财 + 辛正官) pierced by 丁酉月 (酉戌相穿) AND clashed by 壬辰月 (辰戌冲)
  for (const liuyueGz of [
    { gan_zhi: '丁酉', stem: '丁', branch: '酉' }, // 酉戌穿
    { gan_zhi: '壬辰', stem: '壬', branch: '辰' }, // 辰戌冲
  ]) {
    const vaultHostHit = buildMangpaiStructureFacts({
      dayMaster: '甲',
      year: makePillar('年柱', '丙', '寅', '食神', [{ stem: '甲', tenGod: '比肩', element: '木' }]),
      month: makePillar('月柱', '戊', '申', '偏财', [{ stem: '庚', tenGod: '七杀', element: '金' }]),
      day: makePillar('日柱', '甲', '戌', '日主', [
        { stem: '戊', tenGod: '偏财', element: '土' },
        { stem: '辛', tenGod: '正官', element: '金' },
        { stem: '丁', tenGod: '伤官', element: '火' },
      ]),
      liunian: { gan_zhi: '丙午', stem: '丙', branch: '午' },
      liuyue: liuyueGz,
    });
    assert.equal(vaultHostHit.anti_inversion_guard_triggered, true);
    assert.ok(
      vaultHostHit.work_vectors.some((v) => v.classification === 'host_palace_strain_or_loss'),
    );
    assert.equal(
      vaultHostHit.work_vectors.some((v) => v.is_wealth_or_officer_capture),
      false,
      `Host storage branch 戌 with wealth/officer hit by ${liuyueGz.gan_zhi} must NEVER invert into wealth capture`,
    );
  }

  // Case 3C: Authentic Guest -> Host Capture (甲寅日 meets 己亥月: 甲己合财入主 + 寅亥合)
  const guestCaptureFacts = buildMangpaiStructureFacts({
    dayMaster: '甲',
    hourPrecision: 'known',
    year: makePillar('年柱', '丙', '辰', '食神', [{ stem: '戊', tenGod: '偏财', element: '土' }]),
    month: makePillar('月柱', '丙', '申', '食神', [{ stem: '庚', tenGod: '七杀', element: '金' }]),
    day: makePillar('日柱', '甲', '寅', '日主', [{ stem: '甲', tenGod: '比肩', element: '木' }]),
    hour: makePillar('时柱', '丙', '寅', '食神', [{ stem: '甲', tenGod: '比肩', element: '木' }]),
    liunian: { gan_zhi: '乙巳', stem: '乙', branch: '巳' },
    liuyue: { gan_zhi: '己亥', stem: '己', branch: '亥' },
  });
  assert.equal(guestCaptureFacts.anti_inversion_guard_triggered, false);
  assert.ok(
    guestCaptureFacts.work_vectors.some(
      (v) =>
        v.classification === 'guest_captured_into_host'
        && v.is_wealth_or_officer_capture === true
        && v.guest_source === 'liuyue',
    ),
    'Guest 己正财 combined into unshaken 甲寅 host must register as guest_captured_into_host',
  );

  // ── 4. Pillar Unit Mechanics (盖头 / 截脚 / 虚透 / 连体 / 天干五合 / 冲处逢合 / 合处逢冲) & 2x2 Arbitration ──
  // 己亥 is 盖头 (己土克亥水), 丙申 is 盖头 (丙火克申金), 甲申 is 截脚 (申金克甲木), 甲寅 is 连体;
  // 月支申 + 日支寅 = 寅申冲, 流月巳 (or 亥): 寅亥六合 -> 冲处逢合!
  assert.ok(
    guestCaptureFacts.pillar_mechanics.capped_by_stem.some(
      (m) => m.source === 'liuyue' && m.gan_zhi === '己亥',
    ),
    '己亥 must be detected as capped_by_stem (盖头)',
  );
  assert.ok(
    guestCaptureFacts.pillar_mechanics.lian_ti.some(
      (m) => m.source === 'day' && m.gan_zhi === '甲寅',
    ),
    '甲寅 must be detected as lian_ti (连体护根)',
  );
  assert.ok(
    guestCaptureFacts.pillar_mechanics.stem_five_combinations.some(
      (c) => c.label === '甲己合土' && c.involves_day_master && c.involves_liuyue,
    ),
    '甲己合土 stem 5-combination must be detected',
  );
  assert.ok(
    guestCaptureFacts.pillar_mechanics.clash_harmony_switches.some(
      (s) => s.switch_type === 'clash_resolved_by_combination',
    ),
    '寅申冲 meeting 亥月 (寅亥六合) must be detected as 冲处逢合',
  );

  // Test 截脚 (甲申), 虚透 (癸水 on month stem with zero water in natal), and 合处逢冲 (日寅+时亥六合 broken by 申月冲寅)
  const undercutAndBreakFacts = buildMangpaiStructureFacts({
    dayMaster: '戊',
    hourPrecision: 'known',
    year: makePillar('年柱', '丙', '午', '偏印', [{ stem: '丁', tenGod: '正印', element: '火' }]),
    month: makePillar('月柱', '癸', '未', '正财', [{ stem: '己', tenGod: '劫财', element: '土' }]),
    day: makePillar('日柱', '戊', '寅', '日主', [{ stem: '甲', tenGod: '七杀', element: '木' }]),
    hour: makePillar('时柱', '甲', '亥', '七杀', [{ stem: '壬', tenGod: '偏财', element: '水' }]),
    liunian: { gan_zhi: '丙午', stem: '丙', branch: '午' },
    liuyue: { gan_zhi: '甲申', stem: '甲', branch: '申' },
  });
  assert.ok(
    undercutAndBreakFacts.pillar_mechanics.undercut_by_branch.some(
      (m) => m.gan_zhi === '甲申' || m.gan_zhi === '癸未' || m.gan_zhi === '戊寅',
    ),
    'Undercut by branch (截脚) must be detected',
  );
  assert.ok(
    undercutAndBreakFacts.pillar_mechanics.clash_harmony_switches.some(
      (s) => s.switch_type === 'combination_broken_by_clash',
    ),
    '寅亥合 meeting 申月冲寅 must be detected as 合处逢冲',
  );

  // Test virtual_floating (虚透无根): 癸未 month stem 癸水 when zero Water exists in any natal branch
  const floatingFacts = buildMangpaiStructureFacts({
    dayMaster: '戊',
    year: makePillar('年柱', '丙', '午', '偏印', [{ stem: '丁', tenGod: '正印', element: '火' }]),
    month: makePillar('月柱', '癸', '未', '正财', [{ stem: '己', tenGod: '劫财', element: '土' }]),
    day: makePillar('日柱', '戊', '戌', '日主', [{ stem: '戊', tenGod: '比肩', element: '土' }]),
    liunian: { gan_zhi: '丙午', stem: '丙', branch: '午' },
    liuyue: { gan_zhi: '丁巳', stem: '丁', branch: '巳' },
  });
  assert.ok(
    floatingFacts.pillar_mechanics.virtual_floating.some(
      (vf) => vf.source === 'month' && vf.stem === '癸' && vf.ten_god === '正财',
    ),
    '癸正财 sitting on 未 with zero Water in natal branches must be detected as virtual_floating (虚透无根)',
  );

  // Verify external_breakthrough_with_internal_drain quadrant when Zi-Ping is strained (winter cold month + cold water liuyue) while Mang-Pai captures wealth
  const extBreakthroughProfile = await makeProfileWithChart({
    birthYear: 1990,
    birthMonth: 12,
    birthDay: 12, // 子月寒水
    birthHour: 8,
    gender: Gender.MALE,
  });
  const arbCheck = buildMangpaiStructureFacts({
    dayMaster: '甲',
    year: makePillar('年柱', '庚', '子', '七杀', [{ stem: '癸', tenGod: '正印', element: '水' }]),
    month: makePillar('月柱', '戊', '子', '偏财', [{ stem: '癸', tenGod: '正印', element: '水' }]),
    day: makePillar('日柱', '甲', '寅', '日主', [{ stem: '甲', tenGod: '比肩', element: '木' }]),
    liunian: { gan_zhi: '壬辰', stem: '壬', branch: '辰' },
    liuyue: { gan_zhi: '己亥', stem: '己', branch: '亥' }, // 子月寒湿再见亥水(strained) + 甲己合财入主(productive)
    zipingStructureFacts: projectMonthlyFortuneFacts({
      profile: extBreakthroughProfile,
      now: '2026-11-15',
    }).ziping_structure_facts,
  });
  assert.equal(
    arbCheck.arbitration_summary.quadrant,
    'external_breakthrough_with_internal_drain',
    'Cold chart meeting cold water liuyue with host wealth combination must yield external_breakthrough_with_internal_drain',
  );

  // ── 5. Unstarted Luck Cycle (`童限`) Safety ──
  const childProfile = await makeProfileWithChart({
    birthYear: 2022,
    birthMonth: 6,
    birthDay: 15,
    birthHour: 10,
    gender: Gender.FEMALE,
  });
  // Note: child born 2022-06-15 starts first DaYun on 2025-08-04.
  // Test on 2025-05-10 (inside calendar year 2025 BEFORE 2025-08-04!)
  const childhoodFacts = projectMonthlyFortuneFacts({
    profile: childProfile,
    now: '2025-05-10',
  });
  assert.equal(childhoodFacts.timing.is_childhood_limit, true);
  assert.equal(childhoodFacts.timing.dayun.gan_zhi, '童限');
  assert.equal(childhoodFacts.timing.dayun.stem, null);
  assert.equal(childhoodFacts.timing.dayun.branch, null);
  assert.deepEqual(childhoodFacts.timing.dayun.hidden_stems, []);
  assert.equal(
    childhoodFacts.mingli_interactions.timing.some((inter) =>
      inter.participants.some((p) => p.type === 'dayun'),
    ),
    false,
    '童限 must NEVER emit bogus dayun stem/branch interactions',
  );

  // ── 6. Unknown Birth Hour (`hour_precision === 'unknown'`) 3-Pillar Safety ──
  const unknownHourProfile = await makeProfileWithChart({
    birthYear: 1995,
    birthMonth: 11,
    birthDay: 5,
    birthHour: null, // Unknown hour! Internal chart has noon 午 fallback that MUST be stripped
    gender: Gender.MALE,
  });
  const threePillarFacts = projectMonthlyFortuneFacts({
    profile: unknownHourProfile,
    now: '2026-11-18',
  });
  assert.equal(threePillarFacts.hour_precision, 'unknown');
  assert.deepEqual(threePillarFacts.natal.observed_pillars, ['year', 'month', 'day']);
  assert.equal(threePillarFacts.natal.pillars.length, 3);
  assert.equal(
    threePillarFacts.natal.pillars.some((p) => p.position === 'hour'),
    false,
  );
  assert.deepEqual(threePillarFacts.mangpai_structure_facts.host_palaces, ['day']);
  assert.equal(
    threePillarFacts.mangpai_structure_facts.host_seated_ten_gods.some((x) => x.palace === 'hour'),
    false,
  );
  const allThreePillarParticipants = [
    ...threePillarFacts.mingli_interactions.natal.flatMap((i) => i.participants),
    ...threePillarFacts.mingli_interactions.timing.flatMap((i) => i.participants),
  ];
  assert.equal(
    allThreePillarParticipants.some((p) => p.pillar === 'hour'),
    false,
    'Unknown-hour projection must strip synthetic noon hour pillar from all interactions',
  );

  // ── 7. Calendar Bug Guard (`DONG_ZHI` & `DA_HAN` Daily Scan), Asia/Shanghai Boundary & Cross-Lichun / Cross-DaYun Flattening ──
  const adult1995Profile = await makeProfileWithChart({
    birthYear: 1995,
    birthMonth: 11,
    birthDay: 5,
    birthHour: 22,
    birthMinute: 30,
    gender: Gender.MALE,
  });

  // Asia/Shanghai boundary check: 2026-11-06T18:30:00Z == 2026-11-07 02:30+08:00 (立冬 day in Shanghai!)
  assert.equal(resolveShanghaiDateString(new Date('2026-11-06T18:30:00.000Z')), '2026-11-07');
  const shanghaiBoundaryFacts = projectMonthlyFortuneFacts({
    profile: adult1995Profile,
    now: new Date('2026-11-06T18:30:00.000Z'),
  });
  assert.equal(shanghaiBoundaryFacts.liuyue_key, '2026-己亥');
  assert.equal(shanghaiBoundaryFacts.solar_term_start.name, '立冬');
  assert.equal(shanghaiBoundaryFacts.solar_term_mid.name, '小雪');
  assert.equal(shanghaiBoundaryFacts.solar_term_end.name, '大雪');
  assert.equal(shanghaiBoundaryFacts.solar_term_end.inclusive_end_date, '2026-12-06');
  assert.equal(shanghaiBoundaryFacts.phase_windows[0].date_range, '11.07 — 11.16');
  assert.equal(shanghaiBoundaryFacts.phase_windows[1].date_range, '11.17 — 11.26');
  assert.equal(shanghaiBoundaryFacts.phase_windows[2].date_range, '11.27 — 12.06');

  // Year-end `DONG_ZHI` guard: 2026-庚子月 ([2026-12-07, 2027-01-05))
  const dongZhiMonthFacts = projectMonthlyFortuneFacts({
    profile: adult1995Profile,
    now: '2026-12-20',
  });
  assert.equal(dongZhiMonthFacts.liuyue_key, '2026-庚子');
  assert.equal(dongZhiMonthFacts.solar_term_start.name, '大雪');
  assert.equal(dongZhiMonthFacts.solar_term_start.date, '2026-12-07');
  assert.equal(dongZhiMonthFacts.solar_term_mid.name, '冬至');
  assert.equal(dongZhiMonthFacts.solar_term_mid.date, '2026-12-22');
  assert.equal(dongZhiMonthFacts.solar_term_end.name, '小寒');
  assert.equal(dongZhiMonthFacts.solar_term_end.date, '2027-01-05');
  assert.equal(dongZhiMonthFacts.solar_term_end.inclusive_end_date, '2027-01-04');
  assert.equal(dongZhiMonthFacts.solar_term_end.next_month_gan_zhi, '辛丑');

  // Year-end `DA_HAN` + Cross-Lichun guard: 2026-辛丑月 ([2027-01-05, 2027-02-04))
  const daHanMonthFacts = projectMonthlyFortuneFacts({
    profile: adult1995Profile,
    now: '2027-01-18',
  });
  assert.equal(daHanMonthFacts.liuyue_key, '2026-辛丑');
  assert.equal(daHanMonthFacts.year_gan_zhi, '丙午');
  assert.equal(daHanMonthFacts.month_gan_zhi, '辛丑');
  assert.equal(daHanMonthFacts.solar_term_start.name, '小寒');
  assert.equal(daHanMonthFacts.solar_term_start.date, '2027-01-05');
  assert.equal(daHanMonthFacts.solar_term_mid.name, '大寒');
  assert.equal(daHanMonthFacts.solar_term_mid.date, '2027-01-20');
  assert.equal(daHanMonthFacts.solar_term_end.name, '立春');
  assert.equal(daHanMonthFacts.solar_term_end.date, '2027-02-04');
  assert.equal(daHanMonthFacts.solar_term_end.inclusive_end_date, '2027-02-03');
  // Cross-Lichun next_liuyue -> 2027 丁未年 壬寅月!
  assert.equal(daHanMonthFacts.solar_term_end.next_month_gan_zhi, '壬寅');
  assert.equal(daHanMonthFacts.timing.next_liuyue?.liuyue_key, '2027-壬寅');
  assert.equal(daHanMonthFacts.timing.next_liuyue?.year_gan_zhi, '丁未');
  assert.equal(daHanMonthFacts.timing.prev_liuyue?.liuyue_key, '2026-庚子');

  // Also verify lookup by explicit Gregorian-year fallback key `2027-辛丑` resolves cleanly to `2026-辛丑`
  const byFallbackKey = projectMonthlyFortuneFacts({
    profile: adult1995Profile,
    liuyueKey: '2027-辛丑',
  });
  assert.equal(byFallbackKey.liuyue_key, '2026-辛丑');

  // Cross-Lichun & Cross-DaYun backward check: 2025-戊寅月 ([2025-02-03, 2025-03-05)), where DaYun switches on 2025-02-15!
  const crossDayunFacts = projectMonthlyFortuneFacts({
    profile: adult1995Profile,
    now: '2025-02-20',
  });
  assert.equal(crossDayunFacts.liuyue_key, '2025-戊寅');
  assert.equal(crossDayunFacts.timing.dayun.gan_zhi, '癸未');
  assert.equal(crossDayunFacts.timing.prev_liuyue?.liuyue_key, '2024-丁丑');
  assert.equal(crossDayunFacts.timing.prev_liuyue?.year_gan_zhi, '甲辰');
  assert.equal(crossDayunFacts.timing.next_liuyue?.liuyue_key, '2025-己卯');

  // ── 8. 30-Day 5-Method Key Date Scanner (`K1..K6`), Banner Copy & Zero `十二长生` Audit ──
  const candidates = shanghaiBoundaryFacts.key_date_candidates;
  assert.equal(candidates.length, 6);
  assert.deepEqual(
    candidates.map((c) => c.ref_id),
    ['K1', 'K2', 'K3', 'K4', 'K5', 'K6'],
  );
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    assert.ok(
      c.solar_date >= '2026-11-07' && c.solar_date < '2026-12-07',
      `Candidate ${c.ref_id} (${c.solar_date}) must fall inside [startDate, endDate)`,
    );
    assert.match(c.display_date_zh, /^\d{1,2}月\d{1,2}日$/);
    assert.match(c.display_date_en, /^[A-Z][a-z]{2} \d{1,2}$/);
    assert.equal(c.day_gan_zhi.length, 2);
    if (i > 0) {
      assert.ok(
        candidates[i - 1].solar_date < c.solar_date,
        'K1..K6 must be strictly distinct and chronologically sorted',
      );
    }
  }
  assert.ok(
    candidates.some((c) => c.recommended_tone === 'settle'),
    'K1..K6 should include a settlement date candidate near month transition',
  );
  assert.ok(
    candidates.some((c) => c.recommended_tone === 'caution'),
    'K1..K6 should include a caution date candidate',
  );

  // Deterministic 0-AI-token Pending Banner Preview (zh-Hans & en)
  const zhBanner = buildDeterministicMonthlyBannerPreview(shanghaiBoundaryFacts, 'zh-Hans');
  assert.equal(zhBanner.eyebrow, '流月运书 · 丙午年己亥月');
  assert.equal(zhBanner.solar_range_label, '立冬 11.07 — 12.06');
  assert.ok(
    zhBanner.headline.length >= 18 && zhBanner.headline.length <= 24,
    `zh-Hans headline length (${zhBanner.headline.length}) must be ~18-24 chars: "${zhBanner.headline}"`,
  );
  assert.ok(
    zhBanner.hook.length >= 48 && zhBanner.hook.length <= 68,
    `zh-Hans hook length (${zhBanner.hook.length}) must be ~48-68 chars: "${zhBanner.hook}"`,
  );
  assert.equal(
    RAW_BAZI_BANNER_JARGON.test(`${zhBanner.eyebrow} ${zhBanner.headline} ${zhBanner.hook}`),
    false,
    'Pending banner copy must have ZERO raw BaZi jargon and ZERO 命书 wording',
  );

  const enBanner = buildDeterministicMonthlyBannerPreview(shanghaiBoundaryFacts, 'en');
  assertEnglishProseHasNoCjk(enBanner.eyebrow, 'enBanner.eyebrow');
  assertEnglishProseHasNoCjk(enBanner.headline, 'enBanner.headline');
  assertEnglishProseHasNoCjk(enBanner.hook, 'enBanner.hook');
  assertEnglishProseHasNoCjk(enBanner.solar_range_label, 'enBanner.solar_range_label');

  // Hash determinism across locales
  const enFacts = projectMonthlyFortuneFacts({
    profile: adult1995Profile,
    now: '2026-11-15',
    locale: 'en',
  });
  assert.equal(
    hashMonthlyFortuneFacts(shanghaiBoundaryFacts),
    hashMonthlyFortuneFacts(enFacts),
    'Fact hash must be invariant across locale and mid-month reference day',
  );

  // Strict ZERO `十二长生` leakage audit across all projected facts
  for (const snapshot of [
    shanghaiBoundaryFacts,
    dongZhiMonthFacts,
    daHanMonthFacts,
    childhoodFacts,
    threePillarFacts,
  ]) {
    const keys = collectObjectKeys(snapshot);
    for (const forbiddenKey of TWELVE_STAGE_FORBIDDEN_KEYS) {
      assert.equal(
        keys.has(forbiddenKey),
        false,
        `Projected monthly facts must NOT contain key "${forbiddenKey}"`,
      );
    }
    assert.equal(
      keys.has('user_context'),
      false,
      'MonthlyFortuneFactsWithoutUserContext must NOT contain user_context',
    );
    const serialized = JSON.stringify(snapshot);
    assert.equal(
      TWELVE_STAGE_FORBIDDEN_WORDS.test(serialized),
      false,
      `Projected monthly facts must contain ZERO 十二长生 terms, matched: ${serialized.match(TWELVE_STAGE_FORBIDDEN_WORDS)?.[0]}`,
    );
  }

  console.log('monthlyFortuneEngine.test.ts: all assertions passed ✓');
}

if (require.main === module) {
  runMonthlyFortuneEngineTests().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
