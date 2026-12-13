import { supabase } from '../database/supabase';
import { ContentAccess } from '../models/ContentAccess';
import { DailyFortuneAiContent, DailyFortuneDeliveryContent } from '../models/DailyFortune';
import { ServiceUnavailableError } from '../utils/errors';

// This argument is computed by the server, never accepted from an HTTP body.
export function allowsTestMembership(userId: string): boolean {
  const production = process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production';
  if (!production) return true;
  if (process.env.COMMERCE_SANDBOX_DELIVERY_ENABLED !== 'true') return false;
  const allowed = (process.env.COMMERCE_SANDBOX_TEST_USER_IDS || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
  return allowed.includes('*') || allowed.includes(userId);
}

export function isMonthlyFortuneMember(access: ContentAccess): boolean {
  if (typeof access.monthly_fortune_enabled === 'boolean') {
    return access.monthly_fortune_enabled;
  }
  if (access.plan !== 'member') {
    return false;
  }
  if (access.member_until && access.checked_at) {
    const untilMs = Date.parse(access.member_until);
    const checkedMs = Date.parse(access.checked_at);
    if (Number.isFinite(untilMs) && Number.isFinite(checkedMs)) {
      return untilMs > checkedMs;
    }
  }
  return Boolean(access.home_follow_ups_enabled);
}

export const SYNASTRY_FREE_PARTNER_LIMIT = 1;
export const SYNASTRY_FREE_FOLLOW_UP_LIMIT = 0;

export type SynastryContentAccess = ContentAccess & {
  monthly_fortune_enabled: boolean;
  synastry_free_partner_limit: number;
  synastry_free_follow_up_limit: number;
  synastry_unlimited_enabled: boolean;
};

export function isSynastryMember(access: ContentAccess): boolean {
  return isMonthlyFortuneMember(access);
}

export function withMonthlyFortuneAccess(
  access: ContentAccess,
): ContentAccess & { monthly_fortune_enabled: boolean } {
  const enabled = isMonthlyFortuneMember(access);
  return {
    ...access,
    monthly_fortune_enabled: enabled,
  };
}

export function withSynastryAccess(access: ContentAccess): SynastryContentAccess {
  const withMonthly = withMonthlyFortuneAccess(access);
  const unlimited = typeof access.synastry_unlimited_enabled === 'boolean'
    ? access.synastry_unlimited_enabled
    : withMonthly.monthly_fortune_enabled;
  return {
    ...withMonthly,
    synastry_free_partner_limit:
      typeof access.synastry_free_partner_limit === 'number'
        ? access.synastry_free_partner_limit
        : SYNASTRY_FREE_PARTNER_LIMIT,
    synastry_free_follow_up_limit:
      typeof access.synastry_free_follow_up_limit === 'number'
        ? access.synastry_free_follow_up_limit
        : SYNASTRY_FREE_FOLLOW_UP_LIMIT,
    synastry_unlimited_enabled: unlimited,
  };
}

export async function getContentAccess(userId: string): Promise<ContentAccess> {
  const { data, error } = await supabase.rpc('get_content_access', {
    p_user_id: userId,
    p_allow_sandbox: allowsTestMembership(userId),
  });
  if (
    error
    || !data
    || data.user_id !== userId
    || (data.policy_version !== 'base_membership_v1' && data.policy_version !== 'base_membership_v2')
  ) {
    throw new ServiceUnavailableError('暂时无法读取会员与阅读额度，请重试');
  }
  return withSynastryAccess(data as ContentAccess);
}

export interface DailyFortuneProjectionOptions {
  /** When provided for free users, items outside this set have their body truncated to sentence 1 with is_locked=true. */
  unlockedItems?: ReadonlySet<string>;
  /** Lazy-generated answers keyed by "${sectionKey}:${questionIndex}". */
  qaAnswers?: ReadonlyMap<string, string>;
}

function extractFirstSentence(body: string): string {
  const trimmed = body.trim();
  const match = trimmed.match(/^.+?[。！？.!?](?:\s|$)/);
  if (match && match[0].trim().length > 0) {
    return match[0].trim();
  }
  return trimmed.slice(0, 48);
}

export function projectDailyFortune(
  content: DailyFortuneAiContent,
  access: ContentAccess,
  options?: DailyFortuneProjectionOptions,
): DailyFortuneDeliveryContent {
  const member = access.home_follow_ups_enabled && access.home_reading_count === 5;
  const qaAnswers = options?.qaAnswers;
  const unlockedItems = options?.unlockedItems;

  const mapFollowUps = (sectionKey: string, pairs: DailyFortuneAiContent['overall']['follow_up_questions']) =>
    pairs.map((pair, idx) => {
      const lazyAnswer = qaAnswers?.get(`${sectionKey}:${idx}`);
      return {
        question: pair.question,
        answer: (lazyAnswer && lazyAnswer.trim()) ? lazyAnswer.trim() : (pair.answer || ''),
      };
    });

  return {
    overall: {
      ...content.overall,
      follow_up_questions: member ? mapFollowUps('overall', content.overall.follow_up_questions) : [],
      locked_follow_up_questions: member
        ? []
        : content.overall.follow_up_questions.map(({ question }) => ({ question })),
    },
    selected_scenes: content.selected_scenes.map((scene) => ({
      ...scene,
      items: scene.items.map((item, itemIdx) => {
        const itemKey = `${scene.scene}:${itemIdx}`;
        const enforceLock = !member && unlockedItems !== undefined;
        const isLocked = enforceLock && !unlockedItems.has(itemKey);
        return {
          ...item,
          body: isLocked ? extractFirstSentence(item.body) : item.body,
          ...(enforceLock ? { is_locked: isLocked } : {}),
          follow_up_questions: member ? mapFollowUps(itemKey, item.follow_up_questions) : [],
          locked_follow_up_questions: member
            ? []
            : item.follow_up_questions.map(({ question }) => ({ question })),
        };
      }),
    })),
    ...(unlockedItems !== undefined ? { unlocked_items: Array.from(unlockedItems) } : {}),
  };
}

export function projectDailyFortuneHistory(payload: Record<string, any>, access: ContentAccess): Record<string, any> {
  const original = payload.daily_fortune_v2 || payload.fortune_data?.daily_fortune_v2;
  if (!original?.overall || !Array.isArray(original.selected_scenes)) return payload;
  // Saved readings from before the follow-up feature have no question arrays.
  // Normalize only history; newly generated content keeps its strict contract.
  const historicalContent = {
    ...original,
    overall: { ...original.overall, follow_up_questions: original.overall.follow_up_questions ?? [] },
    selected_scenes: original.selected_scenes.map((scene: DailyFortuneAiContent['selected_scenes'][number]) => ({
      ...scene,
      items: scene.items.map(item => ({ ...item, follow_up_questions: item.follow_up_questions ?? [] })),
    })),
  };
  const content = projectDailyFortune(historicalContent, access);
  const body = [content.overall.body, ...content.selected_scenes.flatMap(scene => [
    scene.headline, ...scene.items.map(item => `${item.title}：${item.body}`),
  ])].join('\n\n');
  return {
    ...payload,
    daily_fortune_v2: content,
    fortune_data: {
      ...payload.fortune_data,
      daily_fortune_v2: content,
      day_master_card: { title: content.overall.headline, tip: body },
    },
    detail_preview: { golden_sentence: content.overall.headline, detailed_content: content.overall.body },
    archive_content: {
      kind: 'daily_fortune_v2', title: content.overall.headline,
      preview: content.overall.body, body, follow_ups: [],
    },
    access,
  };
}
