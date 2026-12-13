const fs = require('fs');
const path = require('path');
const { Solar } = require('lunar-javascript');

const DEFAULT_FILE_PATH = path.resolve(__dirname, '../generated/ganzhi-calendar-2025-2030.json');
const EDGE_DATES = [
  '2025-01-01',
  '2025-01-29',
  '2025-02-02',
  '2025-02-03',
  '2025-02-04',
  '2025-03-04',
  '2025-03-05',
  '2025-03-06',
  '2026-02-03',
  '2026-02-04',
  '2026-02-05',
  '2026-02-16',
  '2026-02-17',
  '2027-02-03',
  '2027-02-04',
  '2027-02-05',
  '2027-02-06',
  '2028-01-26',
  '2028-02-03',
  '2028-02-04',
  '2029-02-02',
  '2029-02-03',
  '2029-02-12',
  '2030-02-02',
  '2030-02-03',
  '2030-02-04',
  '2030-12-31',
];

const STEMS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
const MONTH_BRANCHES = ['寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥', '子', '丑'];
// 五虎遁年起月诀：甲己之年丙作首，乙庚之岁戊为头，丙辛之岁寻庚上，丁壬壬寅顺水流，戊癸之年甲寅求
const FIVE_TIGERS_YIN_MONTH_STEM_INDEX = {
  甲: 2, // 丙寅
  己: 2, // 丙寅
  乙: 4, // 戊寅
  庚: 4, // 戊寅
  丙: 6, // 庚寅
  辛: 6, // 庚寅
  丁: 8, // 壬寅
  壬: 8, // 壬寅
  戊: 0, // 甲寅
  癸: 0, // 甲寅
};

function resolveFilePath(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--file' && argv[i + 1]) {
      return path.resolve(process.cwd(), argv[i + 1]);
    }
  }
  return DEFAULT_FILE_PATH;
}

function verifyFiveTigers(yearGanZhi, monthGanZhi) {
  if (typeof yearGanZhi !== 'string' || typeof monthGanZhi !== 'string') {
    return { valid: false, expectedMonthGanZhi: null };
  }
  const yearStem = Array.from(yearGanZhi)[0];
  const monthChars = Array.from(monthGanZhi);
  const monthBranchIdx = MONTH_BRANCHES.indexOf(monthChars[1]);
  const startStemIdx = FIVE_TIGERS_YIN_MONTH_STEM_INDEX[yearStem];
  if (startStemIdx === undefined || monthBranchIdx < 0) {
    return { valid: false, expectedMonthGanZhi: null };
  }
  const expectedStem = STEMS[(startStemIdx + monthBranchIdx) % 10];
  const expectedMonthGanZhi = `${expectedStem}${monthChars[1]}`;
  return {
    valid: monthGanZhi === expectedMonthGanZhi,
    expectedMonthGanZhi,
  };
}

function parseDateString(dateString) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateString);
  if (!match) {
    throw new Error(`Invalid date format: ${dateString}`);
  }

  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

function expectedEntry(dateString) {
  const parts = parseDateString(dateString);
  const solar = Solar.fromYmdHms(parts.year, parts.month, parts.day, 12, 0, 0);
  const lunar = solar.getLunar();
  const yearGanZhi = lunar.getYearInGanZhiByLiChun();
  const monthGanZhi = lunar.getMonthInGanZhi();
  const dayGanZhi = lunar.getDayInGanZhi();

  return {
    date: dateString,
    yearGanZhi,
    monthGanZhi,
    dayGanZhi,
    ganZhiLabel: `${yearGanZhi}年${monthGanZhi}月${dayGanZhi}日`,
    lunar: lunar.toString(),
    lunarMonth: `${lunar.getMonthInChinese()}月`,
    lunarDay: lunar.getDayInChinese(),
    jieQi: lunar.getJieQi() || null,
  };
}

function dayDiff(a, b) {
  const timeA = Date.UTC(a.year, a.month - 1, a.day);
  const timeB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((timeB - timeA) / (24 * 60 * 60 * 1000));
}

function main() {
  const filePath = resolveFilePath(process.argv.slice(2));
  if (!fs.existsSync(filePath)) {
    throw new Error(`Calendar file not found: ${filePath}`);
  }

  const payload = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const items = payload.items || [];
  const errors = [];
  let fiveTigersChecked = 0;

  if (payload.range?.totalDays !== items.length) {
    errors.push(`range.totalDays=${payload.range?.totalDays} but actual items=${items.length}`);
  }

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (i > 0) {
      const prev = parseDateString(items[i - 1].date);
      const curr = parseDateString(item.date);
      if (dayDiff(prev, curr) !== 1) {
        errors.push(`Date continuity broken: ${items[i - 1].date} -> ${item.date}`);
        break;
      }
    }

    const expected = expectedEntry(item.date);
    if (JSON.stringify(item) !== JSON.stringify(expected)) {
      errors.push(
        `Entry mismatch on ${item.date}: actual=${item.ganZhiLabel} expected=${expected.ganZhiLabel}`,
      );
    }

    const tiger = verifyFiveTigers(item.yearGanZhi, item.monthGanZhi);
    fiveTigersChecked += 1;
    if (!tiger.valid) {
      errors.push(
        `Five Tigers (五虎遁) mismatch on ${item.date}: year=${item.yearGanZhi} month=${item.monthGanZhi} expectedMonth=${tiger.expectedMonthGanZhi}`,
      );
    }
  }

  const edgeChecks = EDGE_DATES.map((date) => {
    const actual = items.find((item) => item.date === date);
    const expected = expectedEntry(date);

    const matches = JSON.stringify(actual) === JSON.stringify(expected);
    if (!matches) {
      errors.push(`Mismatch on ${date}`);
    }

    return {
      date,
      matches,
      actual: actual ? {
        ganZhiLabel: actual.ganZhiLabel,
        lunar: actual.lunar,
        jieQi: actual.jieQi,
      } : null,
    };
  });

  const jieQiEntries = items.filter((item) => item.jieQi);

  console.log(
    JSON.stringify(
      {
        file: filePath,
        totalDays: items.length,
        fiveTigersChecked,
        jieQiCount: jieQiEntries.length,
        firstJieQi: jieQiEntries.slice(0, 5).map((item) => ({
          date: item.date,
          jieQi: item.jieQi,
          monthGanZhi: item.monthGanZhi,
        })),
        edgeChecks,
        errors,
      },
      null,
      2,
    ),
  );

  if (errors.length > 0) {
    process.exitCode = 1;
  }
}

main();
