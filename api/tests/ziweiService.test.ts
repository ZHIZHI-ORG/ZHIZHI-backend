import assert from 'assert';
import { BaziProfile, Gender } from '../src/models/BaziProfile';
import { buildZiweiChartFromProfile, validateZiweiQuery } from '../src/services/ziweiService';

function makeProfile(overrides: Partial<BaziProfile> = {}): BaziProfile {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    owner_user_id: '00000000-0000-4000-8000-000000000099',
    is_owner: true,
    name: '郭航东',
    gender: Gender.MALE,
    birth_year: 1995,
    birth_month: 11,
    birth_day: 5,
    birth_hour: 22,
    birth_minute: 45,
    is_lunar: false,
    birth_timezone: 'Asia/Shanghai',
    created_at: '2026-11-13T00:00:00.000Z',
    updated_at: '2026-11-13T00:00:00.000Z',
    ...overrides,
  };
}

function testReferenceChart19951105MaleAnd2027Horoscope() {
  const profile = makeProfile();
  const res = buildZiweiChartFromProfile(profile, {
    date: '2027-06-15',
    time_index: 5, // 巳时
  });

  assert.strictEqual(res.hour_precision, 'known');
  assert(res.chart, 'Expected chart to be generated');

  const { basic_info, palaces, horoscope } = res.chart;

  // 1. 中宫核心信息核对（对照参考图1 测测 & 图2 小南斗）
  assert.strictEqual(basic_info.yin_yang_gender, '阴男');
  assert.strictEqual(basic_info.five_elements_class, '土五局');
  assert.strictEqual(basic_info.soul_master, '巨门');
  assert.strictEqual(basic_info.body_master, '天机');
  assert.strictEqual(basic_info.zi_year_doujun, '卯');
  assert.strictEqual(basic_info.current_year_doujun, '戌');
  assert.strictEqual(basic_info.soul_palace_branch, '亥');
  assert.strictEqual(basic_info.body_palace_branch, '酉');
  assert.strictEqual(basic_info.nominal_age, 33);
  assert.strictEqual(basic_info.selected_year, 2027);

  // 2. 命宫（丁亥 index=9）与身宫（乙酉 index=7）核对
  const ming = palaces[9];
  assert.strictEqual(ming.gan_zhi, '丁亥');
  assert.strictEqual(ming.name, '命宫');
  assert.deepStrictEqual(ming.decadal_range, [5, 14]);
  assert.strictEqual(ming.changsheng12, '绝');
  assert.deepStrictEqual(ming.ages.slice(0, 6), [11, 23, 35, 47, 59, 71]);
  assert.strictEqual(ming.major_stars.length, 1);
  assert.strictEqual(ming.major_stars[0].name, '太阴');
  assert.strictEqual(ming.major_stars[0].brightness, '庙');
  assert.strictEqual(ming.major_stars[0].natal_mutagen, '忌');
  assert.strictEqual(ming.major_stars[0].decadal_mutagen, '忌');
  assert.strictEqual(ming.major_stars[0].yearly_mutagen, '禄');
  assert(ming.minor_stars.some((s) => s.name === '文昌'));

  // 本命神煞 vs 2027丁未流年神煞（核对图2 岁建/指背/将军 & 图1 喜神/官符/指背）
  assert.deepStrictEqual(ming.natal_shensha, {
    boshi12: '将军',
    suiqian12: '岁建',
    jiangqian12: '指背',
  });
  assert.deepStrictEqual(ming.yearly_shensha, {
    boshi12: '喜神',
    suiqian12: '官符',
    jiangqian12: '指背',
  });

  // 丁亥命宫飞星：丁使太阴自化禄(↺)，对宫辛巳使文昌化入忌(↗)
  assert.deepStrictEqual(ming.self_mutagens, [{ mutagen: '禄', star: '太阴' }]);
  assert.deepStrictEqual(ming.opposite_mutagens, [
    { mutagen: '忌', star: '文昌', from_palace: '迁移', from_gan_zhi: '辛巳' },
  ]);

  // 2027叠宫与流曜核对：丁亥命宫叠 运福、年官，流曜含 运马、年魁
  assert.strictEqual(ming.horoscope_overlay.decadal_palace_label, '运福');
  assert.strictEqual(ming.horoscope_overlay.yearly_palace_label, '年官');
  assert(ming.horoscope_overlay.decadal_stars.includes('运马'));
  assert(ming.horoscope_overlay.yearly_stars.includes('年魁'));

  // 夫妻身宫（乙酉 index=7）
  const bodyPalace = palaces[7];
  assert.strictEqual(bodyPalace.gan_zhi, '乙酉');
  assert.strictEqual(bodyPalace.name, '夫妻');
  assert.strictEqual(bodyPalace.is_body_palace, true);
  assert(bodyPalace.minor_stars.some((s) => s.name === '铃星' && s.brightness === '得'));

  // 官禄宫（己卯 index=1）自化科、自化忌 & 对宫乙酉化入权
  const career = palaces[1];
  assert.strictEqual(career.gan_zhi, '己卯');
  assert.strictEqual(career.name, '官禄');
  assert.deepStrictEqual(
    career.self_mutagens.map((m) => m.mutagen),
    ['科', '忌'],
  );
  assert.deepStrictEqual(career.opposite_mutagens, [
    { mutagen: '权', star: '天梁', from_palace: '夫妻', from_gan_zhi: '乙酉' },
  ]);

  // 交友宫名称标准化
  assert.strictEqual(palaces[2].name, '交友');
  assert.strictEqual(palaces[0].horoscope_overlay.decadal_palace_label, '运交');

  // 3. 五级运限时间轴核对（童限 + 乙酉大限 + 2027流月日期 3.8 二月癸卯）
  assert.strictEqual(horoscope.decadals[0].is_childhood, true);
  assert.strictEqual(horoscope.decadals[0].gan_zhi, '童限');
  assert.strictEqual(horoscope.selected_decadal_id, 'decadal-25-34');
  assert.strictEqual(horoscope.yearlies.length, 10);
  const febLunar = horoscope.monthlies.find((m) => m.month === 2 && !m.is_leap);
  assert(febLunar, 'Expected 2nd lunar month in 2027');
  assert.strictEqual(febLunar.start_solar_md, '3.8');
  assert.strictEqual(febLunar.gan_zhi, '癸卯');
}

function testUnknownBirthHourDoesNotFabricateChart() {
  const profile = makeProfile({ birth_hour: null, birth_minute: null });
  const res = buildZiweiChartFromProfile(profile);
  assert.strictEqual(res.hour_precision, 'unknown');
  assert.strictEqual(res.chart, null);
  assert.strictEqual(res.calculation_info, null);
}

function testLunarInputMatchesSolarInputAndSupportsUrumqiRollover() {
  // 1995-11-05 公历 == 乙亥年九月十三 农历
  const solarRes = buildZiweiChartFromProfile(makeProfile({ is_lunar: false }), { date: '2026-11-13' });
  const lunarRes = buildZiweiChartFromProfile(
    makeProfile({
      is_lunar: true,
      birth_year: 1995,
      birth_month: 9,
      birth_day: 13,
      birth_hour: 22,
      birth_minute: 45,
    }),
    { date: '2026-11-13' },
  );

  assert.strictEqual(
    lunarRes.chart?.basic_info.soul_palace_branch,
    solarRes.chart?.basic_info.soul_palace_branch,
  );
  assert.strictEqual(
    lunarRes.chart?.basic_info.five_elements_class,
    solarRes.chart?.basic_info.five_elements_class,
  );

  // 农历九月初一 00:10 乌鲁木齐真太阳时跨回八月最后一天，验证不会出现“农历8月31日”崩溃
  const urumqiLunar = buildZiweiChartFromProfile(
    makeProfile({
      is_lunar: true,
      birth_year: 1995,
      birth_month: 9,
      birth_day: 1,
      birth_hour: 0,
      birth_minute: 10,
      birth_latitude: 43.8256,
      birth_longitude: 87.6168,
    }),
    { date: '2026-11-13' },
  );
  assert.strictEqual(urumqiLunar.hour_precision, 'known');
  assert.strictEqual(urumqiLunar.calculation_info?.time_basis, 'true_solar_time');
  assert(urumqiLunar.chart, 'Expected Urumqi lunar rollover chart to succeed');
}

function testBoundaryCasesLateZiSpringFestivalAndLeapMonth() {
  // 1. 2024除夕晚子时（2024-02-09 23:30）-> 归次日甲辰年正月初一早子时：命宫寅、火六局
  const newYearEveLateZi = buildZiweiChartFromProfile(
    makeProfile({
      birth_year: 2024,
      birth_month: 2,
      birth_day: 9,
      birth_hour: 23,
      birth_minute: 30,
    }),
    { date: '2026-06-01' },
  );
  assert.strictEqual(newYearEveLateZi.chart?.basic_info.soul_palace_branch, '寅');
  assert.strictEqual(newYearEveLateZi.chart?.basic_info.five_elements_class, '火六局');
  assert.strictEqual(newYearEveLateZi.chart?.basic_info.yin_yang_gender, '阳男');

  // 2. 立春后、春节前（2026-02-10 10:15 女）-> 紫微按正月初一换年，仍属乙巳年：命宫申、水二局、阴女
  const beforeLunarNewYear = buildZiweiChartFromProfile(
    makeProfile({
      gender: Gender.FEMALE,
      birth_year: 2026,
      birth_month: 2,
      birth_day: 10,
      birth_hour: 10,
      birth_minute: 15,
    }),
    { date: '2026-06-01' },
  );
  assert.strictEqual(beforeLunarNewYear.chart?.basic_info.soul_palace_branch, '申');
  assert.strictEqual(beforeLunarNewYear.chart?.basic_info.five_elements_class, '水二局');
  assert.strictEqual(beforeLunarNewYear.chart?.basic_info.yin_yang_gender, '阴女');

  // 3. 2025 闰六月十五（按六月安命在子） vs 闰六月十六（按七月安命在丑），且2025流月包含闰六月
  const leap15 = buildZiweiChartFromProfile(
    makeProfile({
      birth_year: 2025,
      birth_month: 8,
      birth_day: 8,
      birth_hour: 14,
      birth_minute: 20,
    }),
    { date: '2025-08-08' },
  );
  const leap16 = buildZiweiChartFromProfile(
    makeProfile({
      birth_year: 2025,
      birth_month: 8,
      birth_day: 9,
      birth_hour: 14,
      birth_minute: 20,
    }),
    { date: '2025-08-09' },
  );
  assert.strictEqual(leap15.chart?.basic_info.soul_palace_branch, '子');
  assert.strictEqual(leap16.chart?.basic_info.soul_palace_branch, '丑');
  assert(
    leap15.chart?.horoscope.monthlies.some((m) => m.is_leap && m.label === '闰六月'),
    'Expected 2025 monthlies to include 闰六月',
  );

  // 4. <前一小时 / 后一小时> 时辰偏移预览：22:45 (亥时) + 2h -> 次日 00:45 (早子时)，命宫从亥变戌
  const shifted = buildZiweiChartFromProfile(profileWithNoCoords(), {
    date: '2026-11-13',
    hour_offset: 2,
  });
  assert.strictEqual(shifted.calculation_info?.hour_offset, 2);
  assert.strictEqual(shifted.calculation_info?.time_index, 0);
  assert.strictEqual(shifted.chart?.basic_info.soul_palace_branch, '戌');

  // 5. 参数校验拦截非法输入
  assert.throws(() => validateZiweiQuery({ date: '2026/11/13' }));
  assert.throws(() => validateZiweiQuery({ time_index: 12 }));
  assert.throws(() => validateZiweiQuery({ hour_offset: 30 }));
}

function profileWithNoCoords(): BaziProfile {
  return makeProfile();
}

function testChildhoodSequenceAndTrueSolarTimeCases() {
  // 1. 火六局 1~5岁童限逐岁口诀：「一命二财三疾厄，四岁夫妻五福德」
  const fireSix = makeProfile({
    birth_year: 2024,
    birth_month: 2,
    birth_day: 9,
    birth_hour: 23,
    birth_minute: 30,
  });
  const expectedByAge: Record<number, string> = {
    1: '命宫',
    2: '财帛',
    3: '疾厄',
    4: '夫妻',
    5: '福德',
  };
  for (let age = 1; age <= 5; age++) {
    const yr = 2024 + age - 1;
    const r = buildZiweiChartFromProfile(fireSix, { date: `${yr}-06-15`, time_index: 6 });
    const tongMing = r.chart?.palaces.find((p) => p.horoscope_overlay.decadal_palace_label === '童命');
    assert(tongMing, `Expected 童命 at age ${age}`);
    assert.strictEqual(tongMing.name, expectedByAge[age]);
  }

  // 2. 乌鲁木齐 00:30 早子时经真太阳时校正退回前一日 22:24 亥时（金四局、辛巳命宫）
  const urumqiSolar = buildZiweiChartFromProfile(
    makeProfile({
      birth_year: 2000,
      birth_month: 5,
      birth_day: 1,
      birth_hour: 0,
      birth_minute: 30,
      birth_latitude: 43.8256,
      birth_longitude: 87.6168,
    }),
    { date: '2026-11-13', time_index: 6 },
  );
  assert.strictEqual(urumqiSolar.calculation_info?.effective_solar_time, '2000-04-30 22:24');
  assert.strictEqual(urumqiSolar.chart?.basic_info.soul_palace_branch, '巳');
  assert.strictEqual(urumqiSolar.chart?.basic_info.five_elements_class, '金四局');

  // 3. 伦敦冬季 UTC+0 12:00 午时真太阳时校正（不再误判为 UTC+8 导致减8小时）
  const londonWinter = buildZiweiChartFromProfile(
    makeProfile({
      gender: Gender.FEMALE,
      birth_year: 2001,
      birth_month: 1,
      birth_day: 15,
      birth_hour: 12,
      birth_minute: 0,
      birth_timezone: 'Europe/London',
      birth_latitude: 51.5074,
      birth_longitude: -0.1278,
    }),
    { date: '2026-11-13', time_index: 6 },
  );
  assert.strictEqual(londonWinter.calculation_info?.effective_solar_time, '2001-01-15 11:51');
  assert.strictEqual(londonWinter.calculation_info?.time_index, 6); // 仍为午时
}

testReferenceChart19951105MaleAnd2027Horoscope();
testUnknownBirthHourDoesNotFabricateChart();
testLunarInputMatchesSolarInputAndSupportsUrumqiRollover();
testBoundaryCasesLateZiSpringFestivalAndLeapMonth();
testChildhoodSequenceAndTrueSolarTimeCases();

console.log('ziweiService.test.ts passed');
