/**
 * 紫微斗数服务层（Service）
 *
 * 职责：
 *   - 复用八字档案鉴权与出生资料（getBaziProfileById）
 *   - 拦截出生时辰未知的档案（不使用 12:00 占位排假盘）
 *   - 支持运限日期/时辰切换与 <前一小时 / 后一小时> 临时校对预览
 */

import { BaziProfile } from '../models/BaziProfile';
import { ValidationError } from '../utils/errors';
import {
  calculateZiweiChart,
  ZiweiCalculationInfoContract,
  ZiweiNatalAndTransitChart,
  ZiweiRuleConfigContract,
} from '../utils/ziweiCalculator';

export interface ZiweiQueryOptions {
  date?: string;
  time_index?: number;
  hour_offset?: number;
}

export interface ZiweiProfileChartResponse {
  profile_id: string;
  hour_precision: 'known' | 'unknown';
  rule_config: ZiweiRuleConfigContract;
  calculation_info: ZiweiCalculationInfoContract | null;
  chart: ZiweiNatalAndTransitChart | null;
}

const DEFAULT_RULE_CONFIG: ZiweiRuleConfigContract = {
  algorithm: 'default',
  year_divide: 'normal',
  horoscope_divide: 'normal',
  age_divide: 'normal',
  day_divide: 'forward',
  leap_month_rule: 'split_at_15',
};

function profileHasKnownBirthHour(profile: Pick<BaziProfile, 'birth_hour'>): boolean {
  return typeof profile.birth_hour === 'number'
    && Number.isInteger(profile.birth_hour)
    && profile.birth_hour >= 0
    && profile.birth_hour <= 23;
}

export function validateZiweiQuery(query?: ZiweiQueryOptions): ZiweiQueryOptions {
  if (!query) return {};

  if (query.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(query.date)) {
    throw new ValidationError('date 必须是 YYYY-MM-DD 格式');
  }

  if (
    query.time_index !== undefined
    && (!Number.isInteger(query.time_index) || query.time_index < 0 || query.time_index > 11)
  ) {
    throw new ValidationError('time_index 必须是 0 到 11 的整数');
  }

  if (
    query.hour_offset !== undefined
    && (!Number.isInteger(query.hour_offset) || query.hour_offset < -24 || query.hour_offset > 24)
  ) {
    throw new ValidationError('hour_offset 必须是 -24 到 24 的整数');
  }

  return query;
}

export function buildZiweiChartFromProfile(
  profile: BaziProfile,
  rawQuery?: ZiweiQueryOptions,
): ZiweiProfileChartResponse {
  const query = validateZiweiQuery(rawQuery);

  if (!profileHasKnownBirthHour(profile)) {
    return {
      profile_id: profile.id,
      hour_precision: 'unknown',
      rule_config: DEFAULT_RULE_CONFIG,
      calculation_info: null,
      chart: null,
    };
  }

  const output = calculateZiweiChart({
    name: profile.name,
    gender: profile.gender === 'female' ? 'female' : 'male',
    birthYear: profile.birth_year,
    birthMonth: profile.birth_month,
    birthDay: profile.birth_day,
    birthHour: profile.birth_hour as number,
    birthMinute: profile.birth_minute ?? 0,
    isLunar: profile.is_lunar ?? false,
    timezone: profile.birth_timezone || 'Asia/Shanghai',
    longitude: profile.birth_longitude ?? undefined,
    latitude: profile.birth_latitude ?? undefined,
    hourOffset: query.hour_offset ?? 0,
    targetDate: query.date,
    targetTimeIndex: query.time_index,
  });

  return {
    profile_id: profile.id,
    hour_precision: 'known',
    rule_config: output.rule_config,
    calculation_info: output.calculation_info,
    chart: output.chart,
  };
}

export async function getZiweiChart(
  userId: string,
  profileId: string,
  query?: ZiweiQueryOptions,
): Promise<ZiweiProfileChartResponse> {
  validateZiweiQuery(query);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { getBaziProfileById } = require('./baziService') as typeof import('./baziService');
  const profile = await getBaziProfileById(userId, profileId);
  return buildZiweiChartFromProfile(profile, query);
}
