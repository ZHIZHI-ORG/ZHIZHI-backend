import assert from 'node:assert/strict';
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
process.env.SUPABASE_ANON_KEY = 'test-anon-key';
const { calculateFullChart } = require('../src/utils/baziCalculator');
const { calculationInfoToContract } = require('../src/services/baziService');

const profile = (overrides: Record<string, unknown> = {}) => ({
  id: 'profile', gender: 'male', birth_year: 1995, birth_month: 11, birth_day: 5, birth_hour: 22, birth_minute: 30,
  birth_timezone: 'Asia/Shanghai', time_basis: 'standard_time', ...overrides,
});

async function main() {
  // 1995-11-05 22:30 男：逆行，出生后 9 年 3 个月 10 天起运；依赖库童限年龄 1 不能当作起运年龄。
  const chart = await calculateFullChart(1995, 11, 5, 22, 30, false, 1, 1);
  assert.equal(chart.startAge, 9);
  assert.equal(chart.majorCycles[0].ganZhi, '童限');

  const info = calculationInfoToContract(profile(), chart, true);
  assert.equal(info.start_luck_age, 9);
  assert.equal(info.start_luck_date, '2005-02-15');
  assert.equal('commanding_stem' in info, false, '月令只有主气口径，接口不得再输出司令');

  // 旧档案的 full_chart 里 startAge 是童限年龄 1：读取时按排盘时间重算。
  const legacy = { ...chart, startAge: 1 };
  assert.equal(calculationInfoToContract(profile(), legacy, true).start_luck_age, 9);

  // 重算结果对不上已存的起运日期（例如性别不符）时不输出，避免把错的年龄交给客户端。
  assert.equal(calculationInfoToContract(profile({ gender: 'female' }), legacy, true).start_luck_age, null);

  // 时辰未知：内部按正午排盘，起运日期与年龄都按同一占位时间计算。
  const noonChart = await calculateFullChart(1995, 11, 5, 12, 0, false, 1, 1);
  const unknownInfo = calculationInfoToContract(profile({ birth_hour: null, birth_minute: null }), noonChart, false);
  assert.equal(unknownInfo.start_luck_date, '2004-12-25');
  assert.equal(unknownInfo.start_luck_age, 9);

  console.log('bazi calculation info: ok');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
