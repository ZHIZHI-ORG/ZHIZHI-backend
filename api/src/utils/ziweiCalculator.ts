/**
 * 紫微斗数排盘与五级运限计算引擎
 *
 * 核心依赖：
 *   - iztro@2.6.5（MIT）：十二宫安星、十四主星/十四辅煞/三十余杂曜、庙旺利陷、长生/博士/岁前/将前十二神、运限重排
 *   - lunar-javascript：农历输入带时分转公历、流年农历月（含闰月）与流日精确历法遍历
 *
 * 命理口径（默认标准三合/通用口径，与参考实盘逐宫对齐）：
 *   1. 换年分界：农历正月初一（yearDivide: 'normal', horoscopeDivide: 'normal'）
 *   2. 晚子时（23:00-23:59）：归次日早子时（dayDivide: 'forward'）
 *   3. 闰月分界：初一至十五归本月，十六日起归下月（fixLeap: true）
 *   4. 十干四化：甲廉破武阳、乙机梁紫阴、丙同机昌廉、丁阴同机巨、戊贪阴右机、
 *               己武贪梁曲、庚阳武阴同、辛巨阳曲昌、壬梁紫左武、癸破巨阴贪
 *   5. 补充飞星与斗君：
 *      - 本宫自化（↺）与对宫化入（↗）由各宫宫干按十干四化确定性推算
 *      - 子年斗君、流年斗君与流月命宫同源互验
 *      - 流年博士十二神按流年天干禄存位与本命阴阳男女顺逆补齐
 */

import { astro } from 'iztro';
import { normalizeBirthTimeForBazi, TrueSolarTimeResult } from '../services/trueSolarTimeService';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Solar, Lunar: LunarLib, LunarYear } = require('lunar-javascript') as {
  Solar: any;
  Lunar: any;
  LunarYear: any;
};

export type ZiweiMutagenType = '禄' | '权' | '科' | '忌';

export interface ZiweiStarContract {
  name: string;
  type: string;
  brightness: string;
  natal_mutagen: ZiweiMutagenType | null;
  decadal_mutagen: ZiweiMutagenType | null;
  yearly_mutagen: ZiweiMutagenType | null;
  monthly_mutagen: ZiweiMutagenType | null;
  daily_mutagen: ZiweiMutagenType | null;
  hourly_mutagen: ZiweiMutagenType | null;
}

export interface ZiweiSelfMutagenContract {
  mutagen: ZiweiMutagenType;
  star: string;
}

export interface ZiweiOppositeMutagenContract {
  mutagen: ZiweiMutagenType;
  star: string;
  from_palace: string;
  from_gan_zhi: string;
}

export interface ZiweiShenshaTripleContract {
  boshi12: string;
  suiqian12: string;
  jiangqian12: string;
}

export interface ZiweiPalaceOverlayContract {
  decadal_palace_label: string;
  yearly_palace_label: string;
  monthly_palace_label: string;
  daily_palace_label: string;
  hourly_palace_label: string;
  decadal_stars: string[];
  yearly_stars: string[];
  monthly_stars: string[];
  daily_stars: string[];
  hourly_stars: string[];
}

export interface ZiweiPalaceContract {
  index: number; // 0=寅 .. 11=丑
  name: string; // 命宫、兄弟、夫妻、子女、财帛、疾厄、迁移、交友、官禄、田宅、福德、父母
  raw_name: string;
  heavenly_stem: string;
  earthly_branch: string;
  gan_zhi: string;
  is_body_palace: boolean;
  is_original_palace: boolean;
  decadal_range: [number, number];
  ages: number[];
  major_stars: ZiweiStarContract[];
  minor_stars: ZiweiStarContract[];
  adjective_stars: string[];
  changsheng12: string;
  natal_shensha: ZiweiShenshaTripleContract;
  yearly_shensha: ZiweiShenshaTripleContract;
  self_mutagens: ZiweiSelfMutagenContract[];
  opposite_mutagens: ZiweiOppositeMutagenContract[];
  surrounded_indices: {
    target: number;
    opposite: number;
    wealth: number;
    career: number;
  };
  horoscope_overlay: ZiweiPalaceOverlayContract;
}

export interface ZiweiDecadalItem {
  id: string;
  is_childhood: boolean;
  label: string;
  age_start: number;
  age_end: number;
  start_year: number;
  end_year: number;
  stem: string;
  branch: string;
  gan_zhi: string;
  palace_index: number;
  palace_name: string;
  target_date: string;
}

export interface ZiweiYearlyItem {
  year: number;
  age: number;
  stem: string;
  branch: string;
  gan_zhi: string;
  palace_index: number;
  target_date: string;
}

export interface ZiweiMonthlyItem {
  id: string;
  month: number;
  is_leap: boolean;
  label: string;
  start_solar_md: string;
  start_date: string;
  stem: string;
  branch: string;
  gan_zhi: string;
  palace_index: number;
}

export interface ZiweiDailyItem {
  date: string;
  solar_day: number;
  lunar_day: number;
  lunar_day_label: string;
  stem: string;
  branch: string;
  gan_zhi: string;
  palace_index: number;
}

export interface ZiweiHourlyItem {
  time_index: number;
  label: string;
  clock_label: string;
  stem: string;
  branch: string;
  gan_zhi: string;
  palace_index: number;
}

export interface ZiweiBasicInfoContract {
  name: string;
  gender: 'male' | 'female';
  yin_yang_gender: string;
  five_elements_class: string;
  soul_master: string;
  body_master: string;
  zi_year_doujun: string;
  current_year_doujun: string;
  solar_date_text: string;
  lunar_date_text: string;
  chinese_four_pillars: string;
  soul_palace_branch: string;
  body_palace_branch: string;
  zodiac: string;
  sign: string;
  nominal_age: number;
  selected_year: number;
}

export interface ZiweiHoroscopeCascadeContract {
  target_date: string;
  target_time_index: number;
  selected_decadal_id: string;
  selected_year: number;
  selected_month_id: string;
  selected_day: string;
  selected_hour_index: number;
  decadals: ZiweiDecadalItem[];
  yearlies: ZiweiYearlyItem[];
  monthlies: ZiweiMonthlyItem[];
  dailies: ZiweiDailyItem[];
  hourlies: ZiweiHourlyItem[];
}

export interface ZiweiCalculationInfoContract {
  time_basis: 'standard_time' | 'true_solar_time';
  hour_offset: number;
  input_is_lunar: boolean;
  clock_solar_time: string;
  effective_solar_time: string;
  true_solar_correction_minutes: number | null;
  time_index: number;
  time_name: string;
  time_range: string;
}

export interface ZiweiRuleConfigContract {
  algorithm: 'default';
  year_divide: 'normal';
  horoscope_divide: 'normal';
  age_divide: 'normal';
  day_divide: 'forward';
  leap_month_rule: 'split_at_15';
}

export interface ZiweiNatalAndTransitChart {
  basic_info: ZiweiBasicInfoContract;
  palaces: ZiweiPalaceContract[];
  horoscope: ZiweiHoroscopeCascadeContract;
}

export interface CalculateZiweiInput {
  name: string;
  gender: 'male' | 'female';
  birthYear: number;
  birthMonth: number;
  birthDay: number;
  birthHour: number;
  birthMinute: number;
  isLunar?: boolean;
  timezone?: string;
  longitude?: number;
  latitude?: number;
  hourOffset?: number;
  targetDate?: string;
  targetTimeIndex?: number;
}

export interface CalculateZiweiOutput {
  rule_config: ZiweiRuleConfigContract;
  calculation_info: ZiweiCalculationInfoContract;
  chart: ZiweiNatalAndTransitChart;
}

const EARTHLY_BRANCHES_ZI_START = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'] as const;
const YANG_STEMS = new Set(['甲', '丙', '戊', '庚', '壬']);
const SI_HUA_TYPES: readonly ZiweiMutagenType[] = ['禄', '权', '科', '忌'];

/**
 * 十天干四化表（顺序：禄、权、科、忌）
 */
const SI_HUA_BY_STEM: Record<string, [string, string, string, string]> = {
  '甲': ['廉贞', '破军', '武曲', '太阳'],
  '乙': ['天机', '天梁', '紫微', '太阴'],
  '丙': ['天同', '天机', '文昌', '廉贞'],
  '丁': ['太阴', '天同', '天机', '巨门'],
  '戊': ['贪狼', '太阴', '右弼', '天机'],
  '己': ['武曲', '贪狼', '天梁', '文曲'],
  '庚': ['太阳', '武曲', '太阴', '天同'],
  '辛': ['巨门', '太阳', '文曲', '文昌'],
  '壬': ['天梁', '紫微', '左辅', '武曲'],
  '癸': ['破军', '巨门', '太阴', '贪狼'],
};

/**
 * 禄存落宫索引（以寅宫=0起算）
 */
const LU_CUN_PALACE_INDEX_BY_STEM: Record<string, number> = {
  '甲': 0,  // 寅
  '乙': 1,  // 卯
  '丙': 3,  // 巳
  '戊': 3,  // 巳
  '丁': 4,  // 午
  '己': 4,  // 午
  '庚': 6,  // 申
  '辛': 7,  // 酉
  '壬': 9,  // 亥
  '癸': 10, // 子
};

const BOSHI_12_NAMES = [
  '博士', '力士', '青龙', '小耗', '将军', '奏书',
  '飞廉', '喜神', '病符', '大耗', '伏兵', '官府',
] as const;

const PALACE_SHORT_SUFFIX: Record<string, string> = {
  '命宫': '命',
  '兄弟': '兄',
  '夫妻': '夫',
  '子女': '子',
  '财帛': '财',
  '疾厄': '疾',
  '迁移': '迁',
  '仆役': '交',
  '交友': '交',
  '官禄': '官',
  '田宅': '田',
  '福德': '福',
  '父母': '父',
};

const HOURLY_LABELS: readonly { label: string; clock: string }[] = [
  { label: '子时', clock: '00:00' },
  { label: '丑时', clock: '01:00' },
  { label: '寅时', clock: '03:00' },
  { label: '卯时', clock: '05:00' },
  { label: '辰时', clock: '07:00' },
  { label: '巳时', clock: '09:00' },
  { label: '午时', clock: '11:00' },
  { label: '未时', clock: '13:00' },
  { label: '申时', clock: '15:00' },
  { label: '酉时', clock: '17:00' },
  { label: '戌时', clock: '19:00' },
  { label: '亥时', clock: '21:00' },
];

export function hourToZiweiTimeIndex(hour: number): number {
  if (hour === 23) return 12; // 晚子时
  if (hour === 0) return 0;   // 早子时
  return Math.floor((hour + 1) / 2);
}

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatYmdHm(t: { year: number; month: number; day: number; hour: number; minute: number }): string {
  return `${t.year}-${pad2(t.month)}-${pad2(t.day)} ${pad2(t.hour)}:${pad2(t.minute)}`;
}

function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function addMinutesToYmdHm(
  t: { year: number; month: number; day: number; hour: number; minute: number },
  deltaMinutes: number,
): { year: number; month: number; day: number; hour: number; minute: number } {
  const utc = new Date(Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, 0));
  utc.setUTCMinutes(utc.getUTCMinutes() + deltaMinutes);
  return {
    year: utc.getUTCFullYear(),
    month: utc.getUTCMonth() + 1,
    day: utc.getUTCDate(),
    hour: utc.getUTCHours(),
    minute: utc.getUTCMinutes(),
  };
}

function normalizePalaceDisplayName(rawName: string): string {
  return rawName === '仆役' ? '交友' : rawName;
}

function buildOverlayLabel(prefix: string, rawPalaceName: string): string {
  const short = PALACE_SHORT_SUFFIX[rawPalaceName] || rawPalaceName.slice(0, 1);
  return `${prefix}${short}`;
}

function normalizeYearlyTransitStarName(name: string): string {
  if (name.startsWith('流') && name.length === 2) {
    return `年${name.slice(1)}`;
  }
  return name;
}

function findMutagenTypeForStar(mutagenList: string[] | undefined, starName: string): ZiweiMutagenType | null {
  if (!Array.isArray(mutagenList)) return null;
  const idx = mutagenList.indexOf(starName);
  if (idx >= 0 && idx < 4) {
    return SI_HUA_TYPES[idx];
  }
  return null;
}

function computeBoshi12ForStem(heavenlyStem: string, isForward: boolean): string[] {
  const luIndex = LU_CUN_PALACE_INDEX_BY_STEM[heavenlyStem] ?? 0;
  const result = new Array<string>(12).fill('');
  for (let i = 0; i < 12; i++) {
    const idx = isForward ? mod(luIndex + i, 12) : mod(luIndex - i, 12);
    result[idx] = BOSHI_12_NAMES[i];
  }
  return result;
}

function formatLunarMonthLabel(monthNum: number): string {
  const isLeap = monthNum < 0;
  const abs = Math.abs(monthNum);
  const baseNames: Record<number, string> = {
    1: '正月',
    2: '二月',
    3: '三月',
    4: '四月',
    5: '五月',
    6: '六月',
    7: '七月',
    8: '八月',
    9: '九月',
    10: '十月',
    11: '冬月',
    12: '腊月',
  };
  const base = baseNames[abs] || `${abs}月`;
  if (!isLeap) return base;
  // 闰正月 / 闰六月 / 闰冬月 / 闰腊月
  return `闰${base}`;
}

function defaultTargetDateInTimezone(timezone: string): { date: string; timeIndex: number } {
  try {
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
    const y = get('year');
    const m = get('month');
    const d = get('day');
    const h = get('hour') % 24;
    // 运限查询流时归一到 0..11（晚子时在流时选择器中归子时 0）
    const timeIdx = h === 23 || h === 0 ? 0 : Math.floor((h + 1) / 2);
    return { date: formatYmd(y, m, d), timeIndex: timeIdx };
  } catch {
    const now = new Date();
    return {
      date: formatYmd(now.getFullYear(), now.getMonth() + 1, now.getDate()),
      timeIndex: 6,
    };
  }
}

export function calculateZiweiChart(input: CalculateZiweiInput): CalculateZiweiOutput {
  const timezone = input.timezone || 'Asia/Shanghai';
  const hourOffset = Number.isInteger(input.hourOffset) ? (input.hourOffset as number) : 0;
  const isLunar = Boolean(input.isLunar);

  // 1. 若输入为农历，先用 Lunar.fromYmdHms 转为当地钟表公历年月日时分，避免均时差与跨日错位
  let baseSolarClock = {
    year: input.birthYear,
    month: input.birthMonth,
    day: input.birthDay,
    hour: input.birthHour,
    minute: input.birthMinute,
  };
  if (isLunar) {
    const lunarObj = LunarLib.fromYmdHms(
      input.birthYear,
      input.birthMonth,
      input.birthDay,
      input.birthHour,
      input.birthMinute,
      0,
    );
    const solarObj = lunarObj.getSolar();
    baseSolarClock = {
      year: solarObj.getYear(),
      month: solarObj.getMonth(),
      day: solarObj.getDay(),
      hour: solarObj.getHour(),
      minute: solarObj.getMinute(),
    };
  }

  // 2. 应用前端临时时辰微调（<前一小时 / 后一小时>）
  const shiftedSolarClock = hourOffset !== 0
    ? addMinutesToYmdHm(baseSolarClock, hourOffset * 60)
    : baseSolarClock;

  // 3. 真太阳时标准化（已修复 UTC+0 识别问题）
  const tstResult: TrueSolarTimeResult = normalizeBirthTimeForBazi({
    year: shiftedSolarClock.year,
    month: shiftedSolarClock.month,
    day: shiftedSolarClock.day,
    hour: shiftedSolarClock.hour,
    minute: shiftedSolarClock.minute,
    timezone,
    longitude: input.longitude,
    latitude: input.latitude,
  });

  const effective = tstResult.corrected;
  const birthTimeIndex = hourToZiweiTimeIndex(effective.hour);
  const birthSolarStr = `${effective.year}-${effective.month}-${effective.day}`;
  const genderZh = input.gender === 'female' ? '女' : '男';

  // 4. 调用 iztro 单次隔离配置排本命盘
  const ruleConfig: ZiweiRuleConfigContract = {
    algorithm: 'default',
    year_divide: 'normal',
    horoscope_divide: 'normal',
    age_divide: 'normal',
    day_divide: 'forward',
    leap_month_rule: 'split_at_15',
  };

  const astrolabe: any = astro.withOptions({
    type: 'solar',
    dateStr: birthSolarStr,
    timeIndex: birthTimeIndex,
    gender: genderZh,
    fixLeap: true,
    language: 'zh-CN',
    config: {
      algorithm: 'default',
      yearDivide: 'normal',
      horoscopeDivide: 'normal',
      ageDivide: 'normal',
      dayDivide: 'forward',
    },
  });

  // 5. 解析本命年干阴阳与顺逆
  const birthChinesePillars = String(astrolabe.chineseDate || '');
  const birthYearStem = birthChinesePillars.slice(0, 1);
  const isYangYear = YANG_STEMS.has(birthYearStem);
  const isMale = input.gender !== 'female';
  const yinYangGender = `${isYangYear ? '阳' : '阴'}${isMale ? '男' : '女'}`;
  const isForward = (isYangYear && isMale) || (!isYangYear && !isMale);

  const birthLunarYear: number = astrolabe.rawDates?.lunarDate?.lunarYear ?? effective.year;
  const birthFirstSolarYmd: string = LunarLib.fromYmd(birthLunarYear, 1, 1).getSolar().toYmd();

  // 6. 解析并钳制运限目标日期（不得早于本命农历正月初一，避免 nominalAge < 1 越界）
  const fallbackNow = defaultTargetDateInTimezone(timezone);
  let requestedDate = input.targetDate && /^\d{4}-\d{2}-\d{2}$/.test(input.targetDate)
    ? input.targetDate
    : fallbackNow.date;
  if (requestedDate < birthFirstSolarYmd) {
    requestedDate = formatYmd(effective.year, effective.month, effective.day);
    if (requestedDate < birthFirstSolarYmd) {
      requestedDate = birthFirstSolarYmd;
    }
  }
  const requestedTimeIndex = input.targetTimeIndex !== undefined
    && Number.isInteger(input.targetTimeIndex)
    && input.targetTimeIndex >= 0
    && input.targetTimeIndex <= 11
    ? input.targetTimeIndex
    : fallbackNow.timeIndex;

  const activeHoroscope: any = astrolabe.horoscope(requestedDate, requestedTimeIndex);

  // 7. 计算子年斗君与流年斗君
  // 命宫索引（寅=0..丑=11）满足：子年斗君地支（子=0..亥=11） = (-soulIndex) mod 12
  const soulPalaceObj = astrolabe.palaces.find((p: any) => p.name === '命宫') || astrolabe.palaces[0];
  const soulIndex: number = soulPalaceObj.index;
  const ziDoujunBranchIdx = mod(-soulIndex, 12);
  const ziYearDoujun = EARTHLY_BRANCHES_ZI_START[ziDoujunBranchIdx];

  const activeYearBranch: string = activeHoroscope.yearly?.earthlyBranch || '';
  const activeYearBranchIdx = Math.max(0, EARTHLY_BRANCHES_ZI_START.indexOf(activeYearBranch as any));
  const currentYearDoujun = EARTHLY_BRANCHES_ZI_START[mod(activeYearBranchIdx + ziDoujunBranchIdx, 12)];

  // 8. 补齐流年博士十二神
  const activeYearStem: string = activeHoroscope.yearly?.heavenlyStem || birthYearStem;
  const yearlyBoshi12 = computeBoshi12ForStem(activeYearStem, isForward);
  const yearlySuiqian12: string[] = activeHoroscope.yearly?.yearlyDecStar?.suiqian12 || [];
  const yearlyJiangqian12: string[] = activeHoroscope.yearly?.yearlyDecStar?.jiangqian12 || [];

  const isChildhoodActive = activeHoroscope.decadal?.name === '童限';
  const decadalPrefix = isChildhoodActive ? '童' : '运';

  // 9. 组装十二宫完整数据（含四化叠加、本宫自化↺、对宫化入↗、运限叠宫名与流曜）
  const rawPalaces: any[] = astrolabe.palaces;
  const palaces: ZiweiPalaceContract[] = rawPalaces.map((p: any, idx: number) => {
    const opp = rawPalaces[mod(idx + 6, 12)];
    const natalStarNames = [
      ...(p.majorStars || []).map((s: any) => String(s.name)),
      ...(p.minorStars || []).map((s: any) => String(s.name)),
    ];

    const selfMutagens: ZiweiSelfMutagenContract[] = [];
    const selfTargets = SI_HUA_BY_STEM[p.heavenlyStem];
    if (selfTargets) {
      selfTargets.forEach((starName, mIdx) => {
        if (natalStarNames.includes(starName)) {
          selfMutagens.push({ mutagen: SI_HUA_TYPES[mIdx], star: starName });
        }
      });
    }

    const oppositeMutagens: ZiweiOppositeMutagenContract[] = [];
    const oppTargets = SI_HUA_BY_STEM[opp.heavenlyStem];
    if (oppTargets) {
      oppTargets.forEach((starName, mIdx) => {
        if (natalStarNames.includes(starName)) {
          oppositeMutagens.push({
            mutagen: SI_HUA_TYPES[mIdx],
            star: starName,
            from_palace: normalizePalaceDisplayName(opp.name),
            from_gan_zhi: `${opp.heavenlyStem}${opp.earthlyBranch}`,
          });
        }
      });
    }

    const mapStar = (s: any): ZiweiStarContract => {
      const name = String(s.name);
      return {
        name,
        type: String(s.type || ''),
        brightness: String(s.brightness || ''),
        natal_mutagen: (s.mutagen as ZiweiMutagenType) || null,
        decadal_mutagen: findMutagenTypeForStar(activeHoroscope.decadal?.mutagen, name),
        yearly_mutagen: findMutagenTypeForStar(activeHoroscope.yearly?.mutagen, name),
        monthly_mutagen: findMutagenTypeForStar(activeHoroscope.monthly?.mutagen, name),
        daily_mutagen: findMutagenTypeForStar(activeHoroscope.daily?.mutagen, name),
        hourly_mutagen: findMutagenTypeForStar(activeHoroscope.hourly?.mutagen, name),
      };
    };

    const decadalRawPalace = activeHoroscope.decadal?.palaceNames?.[idx] || '';
    const yearlyRawPalace = activeHoroscope.yearly?.palaceNames?.[idx] || '';
    const monthlyRawPalace = activeHoroscope.monthly?.palaceNames?.[idx] || '';
    const dailyRawPalace = activeHoroscope.daily?.palaceNames?.[idx] || '';
    const hourlyRawPalace = activeHoroscope.hourly?.palaceNames?.[idx] || '';

    return {
      index: idx,
      name: normalizePalaceDisplayName(String(p.name)),
      raw_name: String(p.name),
      heavenly_stem: String(p.heavenlyStem),
      earthly_branch: String(p.earthlyBranch),
      gan_zhi: `${p.heavenlyStem}${p.earthlyBranch}`,
      is_body_palace: Boolean(p.isBodyPalace),
      is_original_palace: Boolean(p.isOriginalPalace),
      decadal_range: [Number(p.decadal?.range?.[0] ?? 0), Number(p.decadal?.range?.[1] ?? 0)],
      ages: Array.isArray(p.ages) ? p.ages.slice(0, 8).map(Number) : [],
      major_stars: (p.majorStars || []).map(mapStar),
      minor_stars: (p.minorStars || []).map(mapStar),
      adjective_stars: (p.adjectiveStars || []).map((s: any) => String(s.name)),
      changsheng12: String(p.changsheng12 || ''),
      natal_shensha: {
        boshi12: String(p.boshi12 || ''),
        suiqian12: String(p.suiqian12 || ''),
        jiangqian12: String(p.jiangqian12 || ''),
      },
      yearly_shensha: {
        boshi12: yearlyBoshi12[idx] || '',
        suiqian12: yearlySuiqian12[idx] || '',
        jiangqian12: yearlyJiangqian12[idx] || '',
      },
      self_mutagens: selfMutagens,
      opposite_mutagens: oppositeMutagens,
      surrounded_indices: {
        target: idx,
        opposite: mod(idx + 6, 12),
        wealth: mod(idx + 8, 12),
        career: mod(idx + 4, 12),
      },
      horoscope_overlay: {
        decadal_palace_label: decadalRawPalace ? buildOverlayLabel(decadalPrefix, decadalRawPalace) : '',
        yearly_palace_label: yearlyRawPalace ? buildOverlayLabel('年', yearlyRawPalace) : '',
        monthly_palace_label: monthlyRawPalace ? buildOverlayLabel('月', monthlyRawPalace) : '',
        daily_palace_label: dailyRawPalace ? buildOverlayLabel('日', dailyRawPalace) : '',
        hourly_palace_label: hourlyRawPalace ? buildOverlayLabel('时', hourlyRawPalace) : '',
        decadal_stars: (activeHoroscope.decadal?.stars?.[idx] || []).map((s: any) => String(s.name)),
        yearly_stars: (activeHoroscope.yearly?.stars?.[idx] || []).map((s: any) => normalizeYearlyTransitStarName(String(s.name))),
        monthly_stars: (activeHoroscope.monthly?.stars?.[idx] || []).map((s: any) => String(s.name)),
        daily_stars: (activeHoroscope.daily?.stars?.[idx] || []).map((s: any) => String(s.name)),
        hourly_stars: (activeHoroscope.hourly?.stars?.[idx] || []).map((s: any) => String(s.name)),
      },
    };
  });

  // 10. 构建底部五级运限级联时间轴（大限 -> 流年 -> 流月 -> 流日 -> 流时）
  const [reqY, reqM, reqD] = requestedDate.split('-').map(Number);
  const activeSolarObj = Solar.fromYmd(reqY, reqM, reqD);
  const activeLunarObj = activeSolarObj.getLunar();
  const activeLunarYear: number = activeLunarObj.getYear();
  const activeLunarMonthSigned: number = activeLunarObj.getMonth(); // 闰月为负数，如 -6
  const activeLunarDay: number = activeLunarObj.getDay();
  const nominalAge = Math.max(1, activeLunarYear - birthLunarYear + 1);

  // 10.1 大限列表（含童限 + 10个十年大限）
  const sortedDecadalPalaces = [...palaces].sort((a, b) => a.decadal_range[0] - b.decadal_range[0]);
  const firstDecadalStartAge = sortedDecadalPalaces[0]?.decadal_range[0] ?? 1;
  const decadals: ZiweiDecadalItem[] = [];

  if (firstDecadalStartAge > 1) {
    const endAge = firstDecadalStartAge - 1;
    const startYear = birthLunarYear;
    const endYear = birthLunarYear + endAge - 1;
    decadals.push({
      id: 'childhood',
      is_childhood: true,
      label: `1~${endAge}岁`,
      age_start: 1,
      age_end: endAge,
      start_year: startYear,
      end_year: endYear,
      stem: '',
      branch: '',
      gan_zhi: '童限',
      palace_index: soulIndex,
      palace_name: '童限',
      target_date: pickDateInLunarYear(startYear, activeLunarMonthSigned, activeLunarDay, birthFirstSolarYmd),
    });
  }

  for (const dp of sortedDecadalPalaces.slice(0, 10)) {
    const [ageStart, ageEnd] = dp.decadal_range;
    const startYear = birthLunarYear + ageStart - 1;
    const endYear = birthLunarYear + ageEnd - 1;
    decadals.push({
      id: `decadal-${ageStart}-${ageEnd}`,
      is_childhood: false,
      label: `${ageStart}~${ageEnd}岁`,
      age_start: ageStart,
      age_end: ageEnd,
      start_year: startYear,
      end_year: endYear,
      stem: dp.heavenly_stem,
      branch: dp.earthly_branch,
      gan_zhi: dp.gan_zhi,
      palace_index: dp.index,
      palace_name: dp.name,
      target_date: pickDateInLunarYear(startYear, activeLunarMonthSigned, activeLunarDay, birthFirstSolarYmd),
    });
  }

  const activeDecadalItem = decadals.find((d) => nominalAge >= d.age_start && nominalAge <= d.age_end)
    || decadals[decadals.length - 1];

  // 10.2 当前大限下的流年列表
  const yearlies: ZiweiYearlyItem[] = [];
  for (let yr = activeDecadalItem.start_year; yr <= activeDecadalItem.end_year; yr++) {
    const midLunar = LunarLib.fromYmd(yr, 1, 1);
    const midSolarYmd: string = midLunar.getSolar().toYmd();
    const yh = astrolabe.horoscope(midSolarYmd, requestedTimeIndex);
    yearlies.push({
      year: yr,
      age: yr - birthLunarYear + 1,
      stem: String(yh.yearly.heavenlyStem),
      branch: String(yh.yearly.earthlyBranch),
      gan_zhi: `${yh.yearly.heavenlyStem}${yh.yearly.earthlyBranch}`,
      palace_index: Number(yh.yearly.index),
      target_date: pickDateInLunarYear(yr, activeLunarMonthSigned, activeLunarDay, birthFirstSolarYmd),
    });
  }

  // 10.3 当前流年下的流月列表（遍历农历月，完整支持闰月）
  const lunarMonthsInYear: any[] = LunarYear.fromYear(activeLunarYear)
    .getMonths()
    .filter((m: any) => m.getYear() === activeLunarYear);

  const monthlies: ZiweiMonthlyItem[] = lunarMonthsInYear.map((lm: any) => {
    const mSigned: number = lm.getMonth();
    const firstDaySolar = LunarLib.fromYmd(activeLunarYear, mSigned, 1).getSolar();
    const startYmd: string = firstDaySolar.toYmd();
    const mh = astrolabe.horoscope(startYmd, requestedTimeIndex);
    return {
      id: `${activeLunarYear}-M${mSigned}`,
      month: Math.abs(mSigned),
      is_leap: mSigned < 0,
      label: formatLunarMonthLabel(mSigned),
      start_solar_md: `${firstDaySolar.getMonth()}.${firstDaySolar.getDay()}`,
      start_date: startYmd,
      stem: String(mh.monthly.heavenlyStem),
      branch: String(mh.monthly.earthlyBranch),
      gan_zhi: `${mh.monthly.heavenlyStem}${mh.monthly.earthlyBranch}`,
      palace_index: Number(mh.monthly.index),
    };
  });

  const selectedMonthId = `${activeLunarYear}-M${activeLunarMonthSigned}`;
  const activeLunarMonthMeta = lunarMonthsInYear.find((m: any) => m.getMonth() === activeLunarMonthSigned)
    || lunarMonthsInYear[0];
  const dayCountInMonth: number = activeLunarMonthMeta ? activeLunarMonthMeta.getDayCount() : 29;

  // 10.4 当前流月下的流日列表
  const dailies: ZiweiDailyItem[] = [];
  const monthForDaily: number = activeLunarMonthMeta ? activeLunarMonthMeta.getMonth() : activeLunarMonthSigned;
  for (let d = 1; d <= dayCountInMonth; d++) {
    const lDay = LunarLib.fromYmd(activeLunarYear, monthForDaily, d);
    const sDay = lDay.getSolar();
    const ymd: string = sDay.toYmd();
    const dh = astrolabe.horoscope(ymd, requestedTimeIndex);
    dailies.push({
      date: ymd,
      solar_day: Number(sDay.getDay()),
      lunar_day: d,
      lunar_day_label: String(lDay.getDayInChinese()),
      stem: String(dh.daily.heavenlyStem),
      branch: String(dh.daily.earthlyBranch),
      gan_zhi: `${dh.daily.heavenlyStem}${dh.daily.earthlyBranch}`,
      palace_index: Number(dh.daily.index),
    });
  }

  // 10.5 当前流日下的十二流时列表
  const hourlies: ZiweiHourlyItem[] = HOURLY_LABELS.map((item, idx) => {
    const hh = astrolabe.horoscope(requestedDate, idx);
    return {
      time_index: idx,
      label: item.label,
      clock_label: item.clock,
      stem: String(hh.hourly.heavenlyStem),
      branch: String(hh.hourly.earthlyBranch),
      gan_zhi: `${hh.hourly.heavenlyStem}${hh.hourly.earthlyBranch}`,
      palace_index: Number(hh.hourly.index),
    };
  });

  // 格式化中宫农历文案（如：乙亥年九月十三 亥时）
  const rawLunarObj = astrolabe.rawDates?.lunarDate;
  const lunarMonthDayPart = String(astrolabe.lunarDate || '').replace(/^.*年/, '');
  const shortTimeName = String(astrolabe.time || '').replace(/早|晚/, '');
  const lunarYearGanZhi = birthChinesePillars.split(' ')[0] || '';
  const lunarDateText = lunarYearGanZhi && lunarMonthDayPart
    ? `${lunarYearGanZhi}年${lunarMonthDayPart} ${shortTimeName}`
    : `${astrolabe.lunarDate} ${astrolabe.time}`;
  void rawLunarObj;

  return {
    rule_config: ruleConfig,
    calculation_info: {
      time_basis: tstResult.timeBasis,
      hour_offset: hourOffset,
      input_is_lunar: isLunar,
      clock_solar_time: formatYmdHm(shiftedSolarClock),
      effective_solar_time: formatYmdHm(effective),
      true_solar_correction_minutes: tstResult.timeBasis === 'true_solar_time' ? tstResult.correctionMinutes : null,
      time_index: birthTimeIndex,
      time_name: String(astrolabe.time || ''),
      time_range: String(astrolabe.timeRange || ''),
    },
    chart: {
      basic_info: {
        name: input.name,
        gender: input.gender,
        yin_yang_gender: yinYangGender,
        five_elements_class: String(astrolabe.fiveElementsClass || ''),
        soul_master: String(astrolabe.soul || ''),
        body_master: String(astrolabe.body || ''),
        zi_year_doujun: ziYearDoujun,
        current_year_doujun: currentYearDoujun,
        solar_date_text: formatYmdHm(shiftedSolarClock),
        lunar_date_text: lunarDateText,
        chinese_four_pillars: birthChinesePillars,
        soul_palace_branch: String(astrolabe.earthlyBranchOfSoulPalace || ''),
        body_palace_branch: String(astrolabe.earthlyBranchOfBodyPalace || ''),
        zodiac: String(astrolabe.zodiac || ''),
        sign: String(astrolabe.sign || ''),
        nominal_age: nominalAge,
        selected_year: activeLunarYear,
      },
      palaces,
      horoscope: {
        target_date: requestedDate,
        target_time_index: requestedTimeIndex,
        selected_decadal_id: activeDecadalItem.id,
        selected_year: activeLunarYear,
        selected_month_id: selectedMonthId,
        selected_day: requestedDate,
        selected_hour_index: requestedTimeIndex,
        decadals,
        yearlies,
        monthlies,
        dailies,
        hourlies,
      },
    },
  };
}

/**
 * 在目标农历年中选择尽量保持同农历月日的代表公历日期，用于切换大限/流年时平滑定位。
 */
function pickDateInLunarYear(
  targetLunarYear: number,
  preferredMonthSigned: number,
  preferredLunarDay: number,
  minSolarYmd: string,
): string {
  try {
    const months: any[] = LunarYear.fromYear(targetLunarYear)
      .getMonths()
      .filter((m: any) => m.getYear() === targetLunarYear);
    const absPreferred = Math.abs(preferredMonthSigned);
    const matchedMonth = months.find((m: any) => m.getMonth() === preferredMonthSigned)
      || months.find((m: any) => Math.abs(m.getMonth()) === absPreferred)
      || months[0];
    const mNum: number = matchedMonth ? matchedMonth.getMonth() : 1;
    const maxDay: number = matchedMonth ? matchedMonth.getDayCount() : 29;
    const safeDay = Math.min(Math.max(1, preferredLunarDay), maxDay);
    const ymd: string = LunarLib.fromYmd(targetLunarYear, mNum, safeDay).getSolar().toYmd();
    return ymd < minSolarYmd ? minSolarYmd : ymd;
  } catch {
    const fallback: string = LunarLib.fromYmd(targetLunarYear, 1, 1).getSolar().toYmd();
    return fallback < minSolarYmd ? minSolarYmd : fallback;
  }
}
