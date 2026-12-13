import assert from 'node:assert/strict';
import { BaziProfile, Gender } from '../src/models/BaziProfile';
import {
  SYNASTRY_CONTEXTS,
  SYNASTRY_ENGINE_VERSION,
  SynastryContext,
} from '../src/models/Synastry';
import {
  buildHiddenStemData,
  calculateFullChart,
  calculateNaYin,
  GAN_WUXING,
  ZHI_WUXING,
} from '../src/utils/baziCalculator';
import { assertEnglishProseHasNoCjk } from '../src/utils/locale';
import {
  computeSynastryEngine,
  computeXunKongPair,
  detectKnownBirthHour,
  QIONG_TONG_TABLE,
  SHENSHA_NAYIN_HARD_CAP,
} from '../src/utils/synastry';
import { evaluateDayMasterInteraction, buildSingleChartZipingProfile } from '../src/utils/synastry/ziping';
import { extractObservedPillars, projectActualNatalChart } from '../src/utils/synastry/shared';

const FORBIDDEN_LIFECYCLE_REGEX =
  /十二长生|长生(?:宫|位|运)?|沐浴(?:宫|位|桃花)?|冠带|临官|帝旺|衰(?:宫|位)|病(?:宫|位)|死(?:宫|位|地)|墓(?:库|宫|位|地)|入墓|冲墓|绝(?:宫|位|地)|胎(?:宫|位|元)|养(?:宫|位)/;

function makePillar(name: string, stem: string, branch: string, dayMaster: string) {
  return {
    name,
    ganZhi: `${stem}${branch}`,
    stem,
    branch,
    stemElement: GAN_WUXING[stem],
    branchElement: ZHI_WUXING[branch],
    tenGod: name === '日柱' ? '日主' : '',
    hiddenStems: buildHiddenStemData(dayMaster, branch),
    naYin: calculateNaYin(`${stem}${branch}`),
  };
}

function makeSyntheticProfile(opts: {
  id: string;
  name: string;
  gender: Gender;
  pillars: {
    year: [string, string];
    month: [string, string];
    day: [string, string];
    time?: [string, string] | null;
  };
  unknownHour?: boolean;
  syntheticFallbackTime?: [string, string];
}): BaziProfile {
  const dm = opts.pillars.day[0];
  const hasHour = !opts.unknownHour && Boolean(opts.pillars.time);
  const timePair = hasHour
    ? opts.pillars.time!
    : (opts.syntheticFallbackTime ?? ['丙', '午']);

  const chart: any = {
    solar: '1996-11-18 12:00:00',
    lunar: '一九九六年十月初八',
    dayMaster: dm,
    dayMasterElement: GAN_WUXING[dm],
    year: makePillar('年柱', opts.pillars.year[0], opts.pillars.year[1], dm),
    month: makePillar('月柱', opts.pillars.month[0], opts.pillars.month[1], dm),
    day: makePillar('日柱', opts.pillars.day[0], opts.pillars.day[1], dm),
    time: makePillar('时柱', timePair[0], timePair[1], dm),
    startAge: 4,
    startDate: '2000-11-18',
    isForward: true,
    majorCycles: [],
    calculationInfo: hasHour
      ? { trueSolarTime: null }
      : { hourPrecision: 'unknown', internalFallbackHour: 12 },
  };

  return {
    id: opts.id,
    owner_user_id: 'user-test-1',
    is_owner: opts.id.includes('self'),
    name: opts.name,
    gender: opts.gender,
    birth_year: 1996,
    birth_month: 11,
    birth_day: 18,
    birth_hour: hasHour ? 19 : null,
    birth_minute: hasHour ? 30 : null,
    is_lunar: false,
    birth_timezone: 'Asia/Shanghai',
    bazi_year_stem: opts.pillars.year[0],
    bazi_year_branch: opts.pillars.year[1],
    bazi_month_stem: opts.pillars.month[0],
    bazi_month_branch: opts.pillars.month[1],
    bazi_day_stem: opts.pillars.day[0],
    bazi_day_branch: opts.pillars.day[1],
    bazi_hour_stem: hasHour ? opts.pillars.time![0] : null,
    bazi_hour_branch: hasHour ? opts.pillars.time![1] : null,
    day_master: dm,
    day_master_element: GAN_WUXING[dm],
    full_chart: chart,
    calculation_metadata: hasHour ? {} : { hour_precision: 'unknown', internal_fallback_hour: 12 },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

async function makeRealChartProfile(opts: {
  id: string;
  name: string;
  gender: Gender;
  year: number;
  month: number;
  day: number;
  hour: number | null;
}): Promise<BaziProfile> {
  const known = opts.hour !== null;
  const chart = await calculateFullChart(
    opts.year,
    opts.month,
    opts.day,
    opts.hour ?? 12,
    0,
    false,
    opts.gender === Gender.FEMALE ? 2 : 1,
    1,
  );
  chart.calculationInfo = known
    ? { trueSolarTime: null }
    : { hourPrecision: 'unknown', internalFallbackHour: 12 };

  return {
    id: opts.id,
    owner_user_id: 'user-real-1',
    is_owner: opts.id.includes('self'),
    name: opts.name,
    gender: opts.gender,
    birth_year: opts.year,
    birth_month: opts.month,
    birth_day: opts.day,
    birth_hour: opts.hour,
    birth_minute: known ? 0 : null,
    is_lunar: false,
    birth_timezone: 'Asia/Shanghai',
    bazi_year_stem: chart.year.stem,
    bazi_year_branch: chart.year.branch,
    bazi_month_stem: chart.month.stem,
    bazi_month_branch: chart.month.branch,
    bazi_day_stem: chart.day.stem,
    bazi_day_branch: chart.day.branch,
    bazi_hour_stem: known ? chart.time.stem : null,
    bazi_hour_branch: known ? chart.time.branch : null,
    day_master: chart.dayMaster,
    day_master_element: chart.dayMasterElement,
    full_chart: chart,
    calculation_metadata: known ? {} : { hour_precision: 'unknown', internal_fallback_hour: 12 },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

function assertNoForbiddenLifecycleAnywhere(obj: unknown, path = 'root'): void {
  if (obj === null || obj === undefined) return;
  if (typeof obj === 'string') {
    assert.equal(
      FORBIDDEN_LIFECYCLE_REGEX.test(obj),
      false,
      `Forbidden 十二长生 term found at ${path}: "${obj}"`,
    );
    return;
  }
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => assertNoForbiddenLifecycleAnywhere(v, `${path}[${i}]`));
    return;
  }
  if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      assert.notEqual(k, 'lifecycle', `Forbidden key "lifecycle" at ${path}`);
      assert.notEqual(k, 'self_sitting', `Forbidden key "self_sitting" at ${path}`);
      assert.notEqual(k, 'selfSitting', `Forbidden key "selfSitting" at ${path}`);
      assertNoForbiddenLifecycleAnywhere(v, `${path}.${k}`);
    }
  }
}

function assertPureEnglishRecursively(obj: unknown, path = 'root'): void {
  if (obj === null || obj === undefined) return;
  if (typeof obj === 'string') {
    // Allow liuyue_key canonical key format (`YYYY-干支`) since Wire Contract §2.2.1 keeps `liuyue_key` canonical
    if (path.endsWith('.liuyue_key')) return;
    assertEnglishProseHasNoCjk(obj, path);
    return;
  }
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => assertPureEnglishRecursively(v, `${path}[${i}]`));
    return;
  }
  if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      assertPureEnglishRecursively(v, `${path}.${k}`);
    }
  }
}

async function runTests(): Promise<void> {
  let passed = 0;
  const test = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  };

  console.log('Running Classical BaZi Synastry Engine tests...');

  // 1. Contract Reference Pair (周屿 丁亥 4-pillar × 林 壬午 3-pillar unknown hour): Clash + Combine + Taiji Flip + Noon Stripping
  await test('1. Reference pair (Ding-Hai 4P x Ren-Wu 3P unknown): clash+combine coexistence, Taiji flip, zero noon leakage', () => {
    const zhouYu = makeSyntheticProfile({
      id: 'self-zhouyu',
      name: '周屿',
      gender: Gender.MALE,
      pillars: {
        year: ['丙', '子'],
        month: ['己', '亥'],
        day: ['丁', '亥'],
        time: ['庚', '戌'],
      },
    });
    const linUnknownNoonA = makeSyntheticProfile({
      id: 'partner-lin',
      name: '林',
      gender: Gender.FEMALE,
      pillars: {
        year: ['戊', '寅'],
        month: ['甲', '子'],
        day: ['壬', '午'],
      },
      unknownHour: true,
      syntheticFallbackTime: ['丙', '午'],
    });
    const linUnknownNoonB = makeSyntheticProfile({
      id: 'partner-lin',
      name: '林',
      gender: Gender.FEMALE,
      pillars: {
        year: ['戊', '寅'],
        month: ['甲', '子'],
        day: ['壬', '午'],
      },
      unknownHour: true,
      syntheticFallbackTime: ['癸', '卯'], // Different hidden fallback must produce 100% identical output!
    });

    assert.equal(detectKnownBirthHour(zhouYu, zhouYu.full_chart), true);
    assert.equal(detectKnownBirthHour(linUnknownNoonA, linUnknownNoonA.full_chart), false);

    const resA = computeSynastryEngine({
      selfProfile: zhouYu,
      partnerProfile: linUnknownNoonA,
      context: 'crush',
      locale: 'zh-Hans',
      now: '2026-12-10',
    });
    const resB = computeSynastryEngine({
      selfProfile: zhouYu,
      partnerProfile: linUnknownNoonB,
      context: 'crush',
      locale: 'zh-Hans',
      now: '2026-12-10',
    });

    // Strict noon-fallback immunity
    assert.equal(resA.ast.input_hash, resB.ast.input_hash);
    assert.deepEqual(resA.chartPayload, resB.chartPayload);

    // Precision disclosure
    assert.equal(resA.chartPayload.precision_disclosure.mode, 'mixed_7_pillar');
    assert.equal(resA.chartPayload.self_profile.hour_precision, 'known');
    assert.equal(resA.chartPayload.partner_profile.hour_precision, 'unknown');
    assert.equal(resA.chartPayload.partner_profile.pillars[3].is_unknown, true);
    assert.equal(resA.chartPayload.partner_profile.pillars[3].stem, '');
    assert.equal(resA.chartPayload.partner_profile.pillars[3].branch, '');
    assert.equal(resA.ast.mangpai.relations.some((r) => r.partner_pillar === 'hour'), false);

    // Clash + Combine coexistence: 丁壬合木 + 丙子×壬午天克地冲 (contains 子午冲!) + 寅亥六合 (minor_break_undertone)
    assert.equal(resA.ast.ziping.day_master_interaction.is_five_combination, true);
    assert.equal(resA.ast.ziping.day_master_interaction.combination_label, '丁壬合木');
    assert.ok(
      resA.ast.mangpai.relations.some(
        (r) =>
          (r.relation_type === 'heaven_earth_clash' || r.relation_type === 'branch_six_clash') &&
          r.self_char.includes('子') &&
          r.partner_char.includes('午'),
      ),
      'Expected 子午 clash (upgraded to 丙子壬午天克地冲)',
    );
    const yinHai = resA.ast.mangpai.relations.find((r) => r.relation_type === 'branch_six_combination' && r.label_zh === '寅亥六合');
    assert.ok(yinHai, 'Expected 寅亥六合');
    assert.equal(yinHai?.kind, 'harmony');
    assert.equal(yinHai?.minor_break_undertone, true);
    assert.equal(
      resA.ast.mangpai.relations.some(
        (r) =>
          r.relation_type === 'branch_break' &&
          ((r.self_char === '亥' && r.partner_char === '寅') || (r.self_char === '寅' && r.partner_char === '亥')),
      ),
      false,
      '寅亥 should stay branch_six_combination with minor_break_undertone, never a separate branch_break',
    );

    // Visual links balance (both harmony & tension present)
    assert.ok(resA.chartPayload.visual_links.length >= 2 && resA.chartPayload.visual_links.length <= 4);
    assert.ok(resA.chartPayload.visual_links.some((l) => l.kind === 'harmony'));
    assert.ok(resA.chartPayload.visual_links.some((l) => l.kind === 'tension'));

    // Bidirectional Taiji Flip (丁 sees 壬 as 正官; 壬 sees 丁 as 正财)
    assert.equal(resA.chartPayload.partner_profile.pillars[2].taiji_ten_god_from_other, '正官');
    assert.equal(resA.chartPayload.self_profile.pillars[2].taiji_ten_god_from_other, '正财');
    assert.equal(resA.chartPayload.self_perspective.viewpoint, 'self');
    assert.equal(resA.chartPayload.partner_perspective.viewpoint, 'partner');

    // XunKong: 丁亥 -> ['午','未'], partner's day branch 午 fills self's void!
    assert.deepEqual(resA.ast.mangpai.xunkong_interplay.self_day_xunkong, ['午', '未']);
    assert.deepEqual(resA.ast.mangpai.xunkong_interplay.partner_day_xunkong, ['申', '酉']);
    assert.ok(
      resA.ast.mangpai.xunkong_interplay.void_filled.some(
        (v) => v.filled_owner === 'self' && v.branch === '午',
      ),
    );

    // DiTianSui Mediator: 水火 (子午) battle -> 木 mediator held by partner (林 has 甲寅木!)
    assert.equal(resA.ast.ditiansui.primary_mediator?.mediator_element, '木');
    assert.equal(resA.ast.ditiansui.primary_mediator?.in_chart_holder, 'partner');
    assert.equal(resA.chartPayload.five_elements.mediator_element?.element, 'wood');

    // Completing partner's birth hour changes input_hash & mode
    const linKnown = makeSyntheticProfile({
      id: 'partner-lin',
      name: '林',
      gender: Gender.FEMALE,
      pillars: {
        year: ['戊', '寅'],
        month: ['甲', '子'],
        day: ['壬', '午'],
        time: ['乙', '巳'],
      },
    });
    const resKnown = computeSynastryEngine({
      selfProfile: zhouYu,
      partnerProfile: linKnown,
      context: 'crush',
      locale: 'zh-Hans',
      now: '2026-12-10',
    });
    assert.equal(resKnown.chartPayload.precision_disclosure.mode, 'full_8_pillar');
    assert.notEqual(resKnown.ast.input_hash, resA.ast.input_hash);
    assert.equal(resKnown.chartPayload.partner_profile.pillars[3].is_unknown, false);

    assertNoForbiddenLifecycleAnywhere(resA.ast);
    assertNoForbiddenLifecycleAnywhere(resA.chartPayload);
  });

  // 2. Both Unknown Hours (6-pillar) Normalization & Tentative Guard
  await test('2. Both unknown hours: six_pillar_both_unknown, weight normalization & 100% wuxing sum', () => {
    const p1 = makeSyntheticProfile({
      id: 'self-3p',
      name: '阿澈',
      gender: Gender.MALE,
      pillars: { year: ['甲', '寅'], month: ['丙', '寅'], day: ['甲', '寅'] },
      unknownHour: true,
    });
    const p2 = makeSyntheticProfile({
      id: 'partner-3p',
      name: '小满',
      gender: Gender.FEMALE,
      pillars: { year: ['庚', '申'], month: ['戊', '申'], day: ['癸', '酉'] },
      unknownHour: true,
    });

    const res = computeSynastryEngine({
      selfProfile: p1,
      partnerProfile: p2,
      context: 'dating',
      locale: 'zh-Hans',
      now: '2026-06-15',
    });

    assert.equal(res.chartPayload.precision_disclosure.mode, 'six_pillar_both_unknown');
    assert.equal(res.ast.mangpai.active_pair_count, 9);
    assert.equal(res.ast.mangpai.normalization_factor, 1.33);
    assert.equal(res.ast.timing.ten_year_sync.self_dayun_boundary_approx, true);
    assert.equal(res.ast.timing.ten_year_sync.partner_dayun_boundary_approx, true);

    const sumSelf = Object.values(res.ast.ziping.self_profile.wuxing_percent).reduce((a, b) => a + b, 0);
    const sumPartner = Object.values(res.ast.ziping.partner_profile.wuxing_percent).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sumSelf - 100) <= 0.2, `Expected self wuxing sum ~100, got ${sumSelf}`);
    assert.ok(Math.abs(sumPartner - 100) <= 0.2, `Expected partner wuxing sum ~100, got ${sumPartner}`);

    // If p1 triggers dominant (曲直格) on 3 pillars, confidence MUST be locked to 'tentative'
    if (res.ast.ziping.self_profile.pattern_type === 'dominant' || res.ast.ziping.self_profile.pattern_type === 'follow') {
      assert.equal(res.ast.ziping.self_profile.pattern_confidence, 'tentative');
    }
  });

  // 3. P2 QiongTongBaoJian: 120 table coverage + Winter Cold vs Summer Hot Rescue vs Same-Extreme Amplification
  await test('3. QiongTongBaoJian 10x12 table & Winter-Cold vs Summer-Hot rescue vs double-cold/double-hot warnings', () => {
    const stems = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
    const branches = ['寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥', '子', '丑'];
    let count = 0;
    for (const s of stems) {
      for (const b of branches) {
        const entry = QIONG_TONG_TABLE[s]?.[b];
        assert.ok(entry && entry.primary.length > 0, `Missing QiongTong entry for ${s}-${b}`);
        count += 1;
      }
    }
    assert.equal(count, 120);

    const winterColdA = makeSyntheticProfile({
      id: 'self-cold',
      name: '冬寒甲',
      gender: Gender.MALE,
      pillars: { year: ['壬', '子'], month: ['癸', '亥'], day: ['癸', '子'], time: ['壬', '丑'] },
    });
    const winterColdB = makeSyntheticProfile({
      id: 'partner-cold',
      name: '冬寒乙',
      gender: Gender.FEMALE,
      pillars: { year: ['癸', '亥'], month: ['壬', '子'], day: ['壬', '丑'], time: ['辛', '亥'] },
    });
    const summerHot = makeSyntheticProfile({
      id: 'partner-hot',
      name: '夏炎丙',
      gender: Gender.FEMALE,
      pillars: { year: ['丙', '午'], month: ['甲', '午'], day: ['丙', '巳'], time: ['丁', '未'] },
    });
    const summerHotB = makeSyntheticProfile({
      id: 'self-hot',
      name: '夏炎丁',
      gender: Gender.MALE,
      pillars: { year: ['丁', '巳'], month: ['丙', '午'], day: ['戊', '午'], time: ['丙', '未'] },
    });

    const rescue = computeSynastryEngine({
      selfProfile: winterColdA,
      partnerProfile: summerHot,
      context: 'marriage',
      now: '2026-08-15',
    });
    const doubleCold = computeSynastryEngine({
      selfProfile: winterColdA,
      partnerProfile: winterColdB,
      context: 'marriage',
      now: '2026-08-15',
    });
    const doubleHot = computeSynastryEngine({
      selfProfile: summerHotB,
      partnerProfile: summerHot,
      context: 'marriage',
      now: '2026-08-15',
    });

    assert.equal(rescue.ast.tiaohou.climate_effect, 'mutually_balancing');
    assert.ok(rescue.ast.tiaohou.delta_distance > 5);
    assert.equal(rescue.ast.tiaohou.climate_amplification_warning, false);

    assert.equal(doubleCold.ast.tiaohou.climate_effect, 'both_cold_damp');
    assert.equal(doubleCold.ast.tiaohou.climate_amplification_warning, true);

    assert.equal(doubleHot.ast.tiaohou.climate_effect, 'both_hot_dry');
    assert.equal(doubleHot.ast.tiaohou.climate_amplification_warning, true);

    assert.ok(
      rescue.ast.tiaohou.tiaohou_rescue_score > doubleCold.ast.tiaohou.tiaohou_rescue_score + 25,
      `Expected winter-summer rescue (${rescue.ast.tiaohou.tiaohou_rescue_score}) >> double cold (${doubleCold.ast.tiaohou.tiaohou_rescue_score})`,
    );
  });

  // 4. P1 ZiPing True Transform vs Competing Combine + All 10x10 Day Master Pairs
  await test('4. ZiPing 5-stem true_transform, competing_combine & exhaustive 10x10 DM classification', () => {
    const dingWood = makeSyntheticProfile({
      id: 'self-ding',
      name: '甲',
      gender: Gender.MALE,
      pillars: { year: ['甲', '寅'], month: ['丙', '寅'], day: ['丁', '卯'], time: ['甲', '辰'] },
    });
    const renWood = makeSyntheticProfile({
      id: 'partner-ren',
      name: '乙',
      gender: Gender.FEMALE,
      pillars: { year: ['乙', '卯'], month: ['戊', '寅'], day: ['壬', '寅'], time: ['癸', '卯'] },
    });
    const transformRes = computeSynastryEngine({
      selfProfile: dingWood,
      partnerProfile: renWood,
      context: 'dating',
      now: '2026-04-10',
    });
    assert.equal(transformRes.ast.ziping.day_master_interaction.relation_type, 'true_transform');
    assert.equal(transformRes.ast.ziping.day_master_interaction.competing_combine, false);

    // Competing combine: two 丁 stems competing for 壬
    const twoDing = makeSyntheticProfile({
      id: 'self-2ding',
      name: '双丁',
      gender: Gender.MALE,
      pillars: { year: ['丁', '丑'], month: ['辛', '亥'], day: ['丁', '巳'], time: ['庚', '戌'] },
    });
    const competingRes = computeSynastryEngine({
      selfProfile: twoDing,
      partnerProfile: renWood,
      context: 'crush',
      now: '2026-04-10',
    });
    assert.equal(competingRes.ast.ziping.day_master_interaction.competing_combine, true);
    assert.equal(competingRes.ast.ziping.day_master_interaction.competing_direction, 'multiple_A_for_B');
    assert.equal(competingRes.ast.score_breakdown.destiny_attraction.competing_penalty, -4);

    // Exhaustive 10x10 matrix produces valid types for all 100 pairs
    const stems = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
    const seenTypes = new Set<string>();
    for (const sA of stems) {
      const profA = makeSyntheticProfile({
        id: `s-${sA}`,
        name: sA,
        gender: Gender.MALE,
        pillars: { year: ['丙', '寅'], month: ['戊', '辰'], day: [sA, '子'], time: ['庚', '申'] },
      });
      const actA = projectActualNatalChart(profA.full_chart, true);
      const obsA = extractObservedPillars(actA, sA, true);
      const zpA = buildSingleChartZipingProfile(actA, obsA, 'known');

      for (const sB of stems) {
        const profB = makeSyntheticProfile({
          id: `p-${sB}`,
          name: sB,
          gender: Gender.FEMALE,
          pillars: { year: ['丁', '巳'], month: ['己', '未'], day: [sB, '午'], time: ['辛', '酉'] },
        });
        const actB = projectActualNatalChart(profB.full_chart, true);
        const obsB = extractObservedPillars(actB, sB, true);
        const zpB = buildSingleChartZipingProfile(actB, obsB, 'known');
        const dm = evaluateDayMasterInteraction(zpA, zpB, obsA, obsB);
        seenTypes.add(dm.relation_type);
      }
    }
    for (const expected of [
      'same_stem_mirror',
      'same_element_opposite_polarity',
      'opposite_polarity_generate',
      'same_polarity_generate',
      'yin_controls_yang_soft',
      'same_polarity_control',
    ]) {
      assert.ok(seenTypes.has(expected), `Missing DM relation class: ${expected}`);
    }
  });

  // 5. P3 MangPai: Heaven-Earth Harmony, Heaven-Earth Clash, FuYin Same-Pillar, Storage, 5-Yang YangRen
  await test('5. MangPai: Heaven-Earth Harmony/Clash, Same-Pillar FuYin, Storage (zero 墓), 5-Yang YangRen only', () => {
    const a = makeSyntheticProfile({
      id: 'self-mp',
      name: '甲午',
      gender: Gender.MALE,
      pillars: { year: ['丁', '亥'], month: ['戊', '辰'], day: ['甲', '午'], time: ['丙', '寅'] },
    });
    const b = makeSyntheticProfile({
      id: 'partner-mp',
      name: '庚子',
      gender: Gender.FEMALE,
      pillars: { year: ['壬', '寅'], month: ['甲', '戌'], day: ['庚', '子'], time: ['乙', '卯'] },
    });

    const res = computeSynastryEngine({
      selfProfile: a,
      partnerProfile: b,
      context: 'dating',
      now: '2026-05-10',
    });

    // 丁亥 × 壬寅 on year-year => heaven_earth_harmony
    assert.ok(res.ast.mangpai.relations.some((r) => r.relation_type === 'heaven_earth_harmony'));
    // 甲午 × 庚子 on day-day => heaven_earth_clash + high_voltage_spouse_clash
    const heClash = res.ast.mangpai.relations.find((r) => r.relation_type === 'heaven_earth_clash');
    assert.ok(heClash && heClash.high_voltage_spouse_clash === true);
    // 辰 × 戌 opens storage (zero 墓 vocabulary!)
    assert.ok(
      res.ast.mangpai.storage_dynamics.some(
        (s) => s.type === 'beneficial_storage_open' || s.type === 'volatile_storage_open',
      ),
    );
    assertNoForbiddenLifecycleAnywhere(res.ast);

    // Yang-Ren strictly 5 Yang stems only (甲 -> 卯, 庚 -> 酉)
    assert.equal(res.ast.mangpai.yangren_interplay.self_yang_ren_branch, '卯');
    assert.equal(res.ast.mangpai.yangren_interplay.partner_yang_ren_branch, '酉');
    assert.equal(res.ast.mangpai.yangren_interplay.self_jie_cai_peak_branch, null);

    // Yin Day Masters NEVER have yang_ren_branch
    const yinA = makeSyntheticProfile({
      id: 'self-yin',
      name: '乙木',
      gender: Gender.FEMALE,
      pillars: { year: ['乙', '寅'], month: ['丁', '巳'], day: ['乙', '卯'], time: ['辛', '申'] },
    });
    const yinB = makeSyntheticProfile({
      id: 'partner-yin',
      name: '乙木同盘',
      gender: Gender.MALE,
      pillars: { year: ['乙', '寅'], month: ['丁', '巳'], day: ['乙', '卯'], time: ['辛', '申'] },
    });
    const sameRes = computeSynastryEngine({
      selfProfile: yinA,
      partnerProfile: yinB,
      context: 'close_friend',
      now: '2026-05-10',
    });
    assert.equal(sameRes.ast.mangpai.yangren_interplay.self_yang_ren_branch, null);
    assert.equal(sameRes.ast.mangpai.yangren_interplay.partner_yang_ren_branch, null);
    assert.equal(sameRes.ast.mangpai.yangren_interplay.self_jie_cai_peak_branch, '寅');
    // Same-pillar FuYin detected
    assert.ok(
      sameRes.ast.mangpai.relations.some(
        (r) => r.relation_type === 'fuyin' && r.mirror_blindspot_flag === true,
      ),
    );
  });

  // 6. P6 NaYin + ShenSha Hard Cap (±6) & Added HongLuan/TianXi/YinChaYangCuo
  await test('6. ShenSha/NaYin hard cap ±6 per dimension & HongLuan/TianXi/YinChaYangCuo detection', () => {
    // Engineer maximum ShenSha stack: self 丙子 (YinChaYangCuo, year 子 -> HL 卯, TX 酉, TianYi 亥/酉, Peach 酉, HongYan 寅)
    const stackedA = makeSyntheticProfile({
      id: 'self-ss',
      name: '贵人甲',
      gender: Gender.MALE,
      pillars: { year: ['甲', '子'], month: ['丙', '寅'], day: ['丙', '子'], time: ['己', '亥'] },
    });
    const stackedB = makeSyntheticProfile({
      id: 'partner-ss',
      name: '贵人乙',
      gender: Gender.FEMALE,
      pillars: { year: ['辛', '卯'], month: ['丁', '酉'], day: ['丁', '未'], time: ['甲', '寅'] },
    });

    const res = computeSynastryEngine({
      selfProfile: stackedA,
      partnerProfile: stackedB,
      context: 'crush',
      now: '2026-06-15',
    });

    assert.ok(res.ast.shensha_nayin.matches.some((m) => m.code === 'mutual_tianyi_guiren'));
    assert.ok(res.ast.shensha_nayin.matches.some((m) => m.code === 'cross_hongluan_tianxi'));
    assert.ok(res.ast.shensha_nayin.matches.some((m) => m.code === 'yinchayangcuo_flag'));

    for (const [dim, delta] of Object.entries(res.ast.shensha_nayin.dimension_deltas)) {
      assert.ok(
        delta >= -SHENSHA_NAYIN_HARD_CAP && delta <= SHENSHA_NAYIN_HARD_CAP,
        `Dimension ${dim} ShenSha/NaYin delta ${delta} exceeded hard cap ±${SHENSHA_NAYIN_HARD_CAP}`,
      );
    }

    // Business context zeroes romantic Peach Blossom / HongYan attraction boost
    const bizRes = computeSynastryEngine({
      selfProfile: stackedA,
      partnerProfile: stackedB,
      context: 'business',
      now: '2026-06-15',
    });
    const peachBiz = bizRes.ast.shensha_nayin.matches.find((m) => m.code === 'cross_peach_blossom');
    if (peachBiz) {
      assert.equal(peachBiz.raw_delta, 0);
    }
  });

  // 7. Real calculateFullChart Charts + P5 Timing (10-Year Sync + Shanghai Solar-Term liuyue_key + Pre-LiChun + Daily Scan)
  await test('7. Real calculateFullChart + 10-year DaYun sync + Shanghai solar-term liuyue_key (incl. pre-LiChun) + daily windows', async () => {
    const realSelf = await makeRealChartProfile({
      id: 'self-real',
      name: '周屿',
      gender: Gender.MALE,
      year: 1995,
      month: 11,
      day: 18,
      hour: 20,
    });
    const realPartner = await makeRealChartProfile({
      id: 'partner-real',
      name: '林深',
      gender: Gender.FEMALE,
      year: 1997,
      month: 6,
      day: 14,
      hour: null, // unknown hour!
    });

    const t0 = Date.now();
    const decRes = computeSynastryEngine({
      selfProfile: realSelf,
      partnerProfile: realPartner,
      context: 'dating',
      locale: 'zh-Hans',
      now: '2026-12-10',
    });
    const elapsedMs = Date.now() - t0;

    assert.equal(decRes.ast.engine_version, SYNASTRY_ENGINE_VERSION);
    assert.equal(decRes.ast.timing.ten_year_sync.years.length, 10);
    assert.ok(
      decRes.ast.timing.ten_year_sync.sync_summary_score >= -6 &&
        decRes.ast.timing.ten_year_sync.sync_summary_score <= 8,
    );
    assert.equal(decRes.ast.timing.active_month_timing.liuyue_key, '2026-庚子');
    assert.ok(
      decRes.ast.timing.active_month_timing.heating_window_zh.start_date >=
        decRes.ast.timing.active_month_timing.solar_term_start.date,
    );
    assert.ok(
      decRes.ast.timing.active_month_timing.heating_window_zh.end_date <=
        decRes.ast.timing.active_month_timing.solar_term_end.inclusive_end_date,
    );
    assert.ok(decRes.ast.timing.active_month_timing.caution_dates_zh.length >= 1);
    assert.ok(elapsedMs < 150, `Expected sync engine < 150ms, took ${elapsedMs}ms`);

    // Pre-立春 Jan 20, 2026 belongs to BaZi year 2025 (2025-己丑)!
    const preLiChunRes = computeSynastryEngine({
      selfProfile: realSelf,
      partnerProfile: realPartner,
      context: 'dating',
      locale: 'zh-Hans',
      now: '2026-01-20',
    });
    assert.equal(preLiChunRes.ast.timing.active_month_timing.bazi_year, 2025);
    assert.equal(preLiChunRes.ast.timing.active_month_timing.liuyue_key, '2025-己丑');
  });

  // 8. All 5 Contexts + Full Bilingual (zh-Hans & en with 0 CJK leaks!) + Determinism
  await test('8. All 5 contexts + bilingual (zh-Hans & en zero-CJK) + determinism & bounds [35..98]', async () => {
    const selfP = await makeRealChartProfile({
      id: 'self-bilingual',
      name: 'Alex',
      gender: Gender.MALE,
      year: 1994,
      month: 3,
      day: 21,
      hour: 9,
    });
    const partnerP = await makeRealChartProfile({
      id: 'partner-bilingual',
      name: 'Maya',
      gender: Gender.FEMALE,
      year: 1996,
      month: 9,
      day: 8,
      hour: 15,
    });

    const tierByContext: Record<string, string> = {};
    for (const ctx of SYNASTRY_CONTEXTS as readonly SynastryContext[]) {
      const zhRes = computeSynastryEngine({
        selfProfile: selfP,
        partnerProfile: partnerP,
        context: ctx,
        locale: 'zh-Hans',
        now: '2026-12-10',
      });
      const enRes = computeSynastryEngine({
        selfProfile: selfP,
        partnerProfile: partnerP,
        context: ctx,
        locale: 'en',
        now: '2026-12-10',
      });
      const enResRepeat = computeSynastryEngine({
        selfProfile: selfP,
        partnerProfile: partnerP,
        context: ctx,
        locale: 'en',
        now: '2026-12-10',
      });

      // Exact determinism
      assert.deepEqual(enRes.chartPayload, enResRepeat.chartPayload);
      // Same underlying scores across locales
      assert.equal(zhRes.chartPayload.scores.overall_score, enRes.chartPayload.scores.overall_score);
      assert.ok(
        zhRes.chartPayload.scores.overall_score >= 35 &&
          zhRes.chartPayload.scores.overall_score <= 98,
      );
      for (const dim of zhRes.chartPayload.scores.dimensions) {
        assert.ok(dim.score >= 35 && dim.score <= 98, `Score out of bounds for ${dim.key}: ${dim.score}`);
      }

      // Zero 十二长生 anywhere in zh-Hans or en
      assertNoForbiddenLifecycleAnywhere(zhRes.ast);
      assertNoForbiddenLifecycleAnywhere(zhRes.chartPayload);
      assertNoForbiddenLifecycleAnywhere(enRes.chartPayload);

      // Pure English zero-CJK check across entire chartPayload
      assertPureEnglishRecursively(enRes.chartPayload);

      tierByContext[ctx] = enRes.chartPayload.scores.tier_label;
    }

    // Verify business & close_friend tier labels come from their distinct context tables
    assert.ok(
      ['Rare Synergy', 'Strong Partnership', 'Balanced Co-Founders', 'Complementary Friction', 'Divergent Tracks'].includes(
        tierByContext.business,
      ),
    );
    assert.ok(
      ['Soul Confidants', 'Deep Kinship', 'Steady Bond', 'Vibrant Contrast', 'Different Wavelengths'].includes(
        tierByContext.close_friend,
      ),
    );
  });

  // 9. XunKong Spot Checks across 60-JiaZi cycles
  await test('9. XunKong 60-JiaZi exact verification', () => {
    assert.deepEqual(computeXunKongPair('甲', '子'), ['戌', '亥']);
    assert.deepEqual(computeXunKongPair('丁', '亥'), ['午', '未']);
    assert.deepEqual(computeXunKongPair('壬', '午'), ['申', '酉']);
    assert.deepEqual(computeXunKongPair('癸', '酉'), ['戌', '亥']);
    assert.deepEqual(computeXunKongPair('丙', '寅'), ['戌', '亥']);
  });

  // 10. Verifier Regression Checks: Chinese names in locale='en', Storage Wealth/Officer entry, & 丙-子 甲 primary TiaoHou
  await test('10. Verifier regressions: Chinese names under locale=en zero-CJK, storage wealth/officer entry & Bing-Zi Jia TiaoHou', () => {
    // 10a. Chinese profile names under locale: 'en' must NEVER leak CJK into prose/tags/timing
    const zhouYu = makeSyntheticProfile({
      id: 'self-zh-name',
      name: '周屿',
      gender: Gender.MALE,
      pillars: { year: ['丙', '子'], month: ['己', '亥'], day: ['丁', '亥'], time: ['庚', '戌'] },
    });
    const lin = makeSyntheticProfile({
      id: 'partner-zh-name',
      name: '林',
      gender: Gender.FEMALE,
      pillars: { year: ['戊', '寅'], month: ['甲', '子'], day: ['壬', '午'] },
      unknownHour: true,
    });
    const enWithZhNames = computeSynastryEngine({
      selfProfile: zhouYu,
      partnerProfile: lin,
      context: 'crush',
      locale: 'en',
      now: '2026-12-10',
    });

    // Preserve raw archive names on profile.name, while ensuring ZERO CJK in all other chartPayload fields + timing *_en!
    assert.equal(enWithZhNames.chartPayload.self_profile.name, '周屿');
    assert.equal(enWithZhNames.chartPayload.partner_profile.name, '林');
    const strippedForCjkAudit = {
      ...enWithZhNames.chartPayload,
      self_profile: { ...enWithZhNames.chartPayload.self_profile, name: 'ZhouYu' },
      partner_profile: { ...enWithZhNames.chartPayload.partner_profile, name: 'Lin' },
    };
    assertPureEnglishRecursively(strippedForCjkAudit);
    assertEnglishProseHasNoCjk(
      enWithZhNames.ast.timing.active_month_timing.self_month_state.body_en,
      'self_month_state.body_en',
    );
    assertEnglishProseHasNoCjk(
      enWithZhNames.ast.timing.active_month_timing.partner_month_state.body_en,
      'partner_month_state.body_en',
    );

    // 10b. Dominant Wealth/Officer star (>= 20%) entering partner's storage branch (未 wood storage)
    // Self is 庚 Metal with heavy 木 Wealth (寅/卯/甲 -> Wood >= 20%); Partner day branch is 未 (Wood storage!)
    const metalHeavyWood = makeSyntheticProfile({
      id: 'self-wealth-storage',
      name: '金旺木财',
      gender: Gender.MALE,
      pillars: { year: ['甲', '寅'], month: ['乙', '卯'], day: ['庚', '申'], time: ['甲', '寅'] },
    });
    const partnerWeiStorage = makeSyntheticProfile({
      id: 'partner-wei-storage',
      name: '未库方',
      gender: Gender.FEMALE,
      pillars: { year: ['丙', '午'], month: ['戊', '申'], day: ['己', '未'], time: ['丁', '巳'] },
    });
    const storageRes = computeSynastryEngine({
      selfProfile: metalHeavyWood,
      partnerProfile: partnerWeiStorage,
      context: 'business',
      now: '2026-08-10',
    });
    assert.ok(
      storageRes.ast.mangpai.storage_dynamics.some(
        (s) =>
          s.type === 'self_enters_partner_storage' &&
          s.storage_branch === '未' &&
          s.storage_element === '木',
      ),
      'Expected dominant Wealth element (木 >= 20%) to trigger self_enters_partner_storage on 未 storage',
    );
    assertNoForbiddenLifecycleAnywhere(storageRes.ast);

    // 10c. 丙 DM in 子 month gets primary TiaoHou delivery when partner carries 甲 Wood
    assert.ok(QIONG_TONG_TABLE['丙']['子'].primary.includes('甲'));
    const bingZi = makeSyntheticProfile({
      id: 'self-bing-zi',
      name: '冬丙',
      gender: Gender.MALE,
      pillars: { year: ['癸', '亥'], month: ['庚', '子'], day: ['丙', '子'], time: ['辛', '卯'] },
    });
    const jiaPartner = makeSyntheticProfile({
      id: 'partner-jia',
      name: '甲木',
      gender: Gender.FEMALE,
      pillars: { year: ['甲', '寅'], month: ['乙', '卯'], day: ['甲', '寅'], time: ['丁', '卯'] },
    });
    const thRes = computeSynastryEngine({
      selfProfile: bingZi,
      partnerProfile: jiaPartner,
      context: 'dating',
      now: '2026-12-10',
    });
    assert.equal(thRes.ast.tiaohou.partner_delivers_self_tiaohou, true);
    assert.ok(thRes.ast.tiaohou.partner_delivered_stems.includes('甲'));
  });

  // 11. Five-Elements `partner_view` (`⇄ 换位看TA`) keeps "你/我" anchored to App User without inverting elements
  await test('11. Five-elements partner_view anchors pronouns & top elements to App User in zh-Hans and en', () => {
    // Self is cold Water-heavy (癸亥 / 壬子 / 丙子 / 癸巳), Partner is warm Fire/Wood-heavy (甲寅 / 丙午 / 丁巳 / 丙午)
    const coldWaterSelf = makeSyntheticProfile({
      id: 'self-cold-water',
      name: '周屿',
      gender: Gender.MALE,
      pillars: { year: ['癸', '亥'], month: ['壬', '子'], day: ['丙', '子'], time: ['壬', '辰'] },
    });
    const warmFirePartner = makeSyntheticProfile({
      id: 'partner-warm-fire',
      name: '林',
      gender: Gender.FEMALE,
      pillars: { year: ['甲', '寅'], month: ['丙', '午'], day: ['丁', '巳'], time: ['丙', '午'] },
    });

    const zh = computeSynastryEngine({
      selfProfile: coldWaterSelf,
      partnerProfile: warmFirePartner,
      context: 'dating',
      locale: 'zh-Hans',
      now: '2026-12-10',
    });

    // Fire is dominated by Partner (林), Water is dominated by Self (我)
    const fireItemZh = zh.chartPayload.five_elements.items.find((i) => i.element === 'fire')!;
    const waterItemZh = zh.chartPayload.five_elements.items.find((i) => i.element === 'water')!;
    assert.equal(
      fireItemZh.role_tag_partner_view.startsWith('我'),
      false,
      `Partner-dominated Fire must not call Partner "我" in partner_view: got "${fireItemZh.role_tag_partner_view}"`,
    );
    assert.equal(
      waterItemZh.role_tag_partner_view.includes('周屿'),
      false,
      `Self-dominated Water must not address App User in 3rd-person name in partner_view: got "${waterItemZh.role_tag_partner_view}"`,
    );
    // Partner summary must attribute Self's top element (水) to "你的水气", NEVER "你的火气"
    assert.match(zh.chartPayload.five_elements.summary_partner_view.headline, /你的水气/);
    assert.doesNotMatch(zh.chartPayload.five_elements.summary_partner_view.headline, /你的火气/);

    const en = computeSynastryEngine({
      selfProfile: coldWaterSelf,
      partnerProfile: warmFirePartner,
      context: 'dating',
      locale: 'en',
      now: '2026-12-10',
    });
    assert.match(en.chartPayload.five_elements.summary_partner_view.headline, /your Water energy/i);
    const stripped = {
      ...en.chartPayload,
      self_profile: { ...en.chartPayload.self_profile, name: 'ZhouYu' },
      partner_profile: { ...en.chartPayload.partner_profile, name: 'Lin' },
    };
    assertPureEnglishRecursively(stripped);
  });

  console.log(`\nAll ${passed} Classical BaZi Synastry Engine tests passed!`);
}

runTests().catch((err) => {
  console.error('synastryEngine.test.ts FAILED:', err);
  process.exit(1);
});
