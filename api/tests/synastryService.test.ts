import assert from 'node:assert/strict';

process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
process.env.SUPABASE_ANON_KEY ||= 'test-anon-key';
process.env.DAILY_FORTUNE_AI_MODEL ||= 'google/gemini-test';

import { Gender, type BaziProfile } from '../src/models/BaziProfile';
import type { ContentAccess } from '../src/models/ContentAccess';
import {
  SYNASTRY_FOLLOWUP_SCHEMA_VERSION,
  SYNASTRY_MONTHLY_SCHEMA_VERSION,
  SYNASTRY_REPORT_SCHEMA_VERSION,
  type SynastryContext,
  type SynastryFollowUpAnswerDTO,
  type SynastryFollowUpRow,
  type SynastryMonthlyContentDTO,
  type SynastryMonthlyWindowRow,
  type SynastryPartnerSlotResolution,
  type SynastryReportContentDTO,
  type SynastryReportRow,
} from '../src/models/Synastry';
import type {
  ContentRenditionRow,
  ContentRenditionSourceKind,
} from '../src/database/repositories/ContentRenditionRepository';
import type {
  ClaimSynastryFollowUpInput,
  ClaimSynastryMonthlyWindowInput,
  ClaimSynastryReportInput,
  FinalizeSynastryFollowUpInput,
  FinalizeSynastryMonthlyWindowInput,
  FinalizeSynastryReportInput,
  MarkSynastryFollowUpRetryWaitInput,
  MarkSynastryMonthlyWindowRetryWaitInput,
  MarkSynastryReportRetryWaitInput,
  ResolveSynastryPartnerSlotInput,
  SynastryFollowUpClaimResult,
  SynastryMonthlyClaimResult,
  SynastryPartnerSlotRow,
  SynastryReportClaimResult,
} from '../src/repositories/synastryRepository';
import { withSynastryAccess } from '../src/services/contentAccessService';
import {
  createSynastryService,
  SynastryIdempotencyConflictError,
  SynastryMembershipRequiredError,
  SynastryProfileNotFoundError,
  SynastryRateLimitError,
  SynastryUnavailableError,
} from '../src/services/synastryService';
import { calculateFullChart } from '../src/utils/baziCalculator';
import { hasCjkCharacters, type SupportedLocale } from '../src/utils/locale';
import { AiProviderError } from '../src/utils/openRouterClient';
import {
  buildSynastryPreviewExcerpt,
  getSynastrySectionMeta,
  type SynastryPriorFollowUpMemory,
} from '../src/utils/synastryAi';

const USER_ID = '11111111-1111-4111-8111-111111111101';
const OTHER_USER_ID = '11111111-1111-4111-8111-111111111199';
const SELF_PROFILE_ID = '22222222-2222-4222-8222-222222222201';
const PARTNER_1_ID = '33333333-3333-4333-8333-333333333301';
const PARTNER_2_ID = '33333333-3333-4333-8333-333333333302';
const FOREIGN_PARTNER_ID = '33333333-3333-4333-8333-333333333399';
const REQ_ID_1 = '44444444-4444-4444-8444-444444444401';
const REQ_ID_2 = '44444444-4444-4444-8444-444444444402';
const REQ_ID_3 = '44444444-4444-4444-8444-444444444403';

function makeAccess(member: boolean): ContentAccess {
  return withSynastryAccess({
    user_id: USER_ID,
    policy_version: 'base_membership_v1',
    plan: member ? 'member' : 'free',
    checked_at: '2026-12-10T04:00:00.000Z',
    member_until: member ? '2027-06-01T00:00:00.000Z' : null,
    home_reading_count: member ? 5 : 3,
    home_follow_ups_enabled: member,
    product_day: '2026-12-10',
    reset_at: '2026-12-11T02:30:00.000Z',
    large: { limit: member ? 5 : 1, used: 0, reserved: 0, remaining: member ? 5 : 1 },
    medium: { limit: member ? 10 : 2, used: 0, reserved: 0, remaining: member ? 10 : 2 },
  });
}

async function makeProfile(params: {
  id: string;
  ownerUserId?: string;
  isOwner: boolean;
  name: string;
  gender: Gender;
  year: number;
  month: number;
  day: number;
  hour: number | null;
  minute: number | null;
}): Promise<BaziProfile> {
  const knownHour = params.hour !== null;
  const chart = await calculateFullChart(
    params.year,
    params.month,
    params.day,
    knownHour ? params.hour! : 12,
    knownHour ? (params.minute ?? 0) : 0,
    false,
    params.gender === Gender.FEMALE ? 2 : 1,
    1,
  );
  if (!knownHour) {
    chart.calculationInfo = { hourPrecision: 'unknown', internalFallbackHour: 12 };
  }
  return {
    id: params.id,
    owner_user_id: params.ownerUserId ?? USER_ID,
    is_owner: params.isOwner,
    name: params.name,
    gender: params.gender,
    birth_year: params.year,
    birth_month: params.month,
    birth_day: params.day,
    birth_hour: params.hour,
    birth_minute: params.minute,
    is_lunar: false,
    birth_timezone: 'Asia/Shanghai',
    bazi_year_stem: chart.year.stem,
    bazi_year_branch: chart.year.branch,
    bazi_month_stem: chart.month.stem,
    bazi_month_branch: chart.month.branch,
    bazi_day_stem: chart.day.stem,
    bazi_day_branch: chart.day.branch,
    bazi_hour_stem: knownHour ? chart.time.stem : null,
    bazi_hour_branch: knownHour ? chart.time.branch : null,
    day_master: chart.dayMaster,
    day_master_element: chart.dayMasterElement,
    full_chart: chart,
    created_at: '2026-10-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
  };
}

function makeFullReport(
  context: SynastryContext,
  locale: SupportedLocale,
): SynastryReportContentDTO {
  const isEn = locale === 'en';
  const keys = [
    'destiny_attraction',
    'dynamics_power',
    'sweet_and_landmines',
    'practical_complement',
    'long_term_guidance',
  ] as const;

  const sections = keys.map((key, idx) => {
    const meta = getSynastrySectionMeta(key, context, locale);
    const blockCount = key === 'dynamics_power' ? 3 : 2;
    const blocks = Array.from({ length: blockCount }, (_, bIdx) => {
      const secretMarker = idx >= 3 ? (isEn ? `SECRET_MEMBER_CHAPTER_${idx + 1}` : `会员专属机密内容第${idx + 1}篇`) : '';
      const highlight = isEn
        ? `Key takeaway ${idx + 1}-${bIdx + 1} stays clear and grounded.`
        : `第${idx + 1}章第${bIdx + 1}句核心判断格外清醒自然。`;
      const paragraph = isEn
        ? `In everyday rhythm, you both notice subtle cues quickly. ${highlight} ${secretMarker}`.trim()
        : `在日常相处里，你们很容易捕捉到彼此情绪的细微变化。${highlight}${secretMarker}`;
      return {
        id: `s${idx + 1}-b${bIdx + 1}`,
        subtitle: isEn ? `Natural point ${idx + 1}-${bIdx + 1}` : `自然相处观察${idx + 1}之${bIdx + 1}`,
        paragraph,
        highlight_phrase: highlight,
      };
    });
    return {
      id: `sec-${idx + 1}`,
      section_number: (idx + 1) as 1 | 2 | 3 | 4 | 5,
      key,
      jump_pill_label: meta.jump_pill_label,
      section_title: meta.section_title,
      quiet_note: isEn ? 'Stem union · Steady warmth' : '干支相合 · 寒暖相调',
      dot_tone: meta.dot_tone,
      is_locked: false,
      lock_teaser: null,
      blocks,
    };
  });

  const overallSummary = isEn
    ? 'Your charts share immediate warmth and complementary rhythm once pacing expectations are spoken gently.'
    : '你们并不是短暂上头的关系，只要跨过前期确认态度的半拍时差，往后会越相处越稳、越滋养彼此。';

  return {
    schema_version: SYNASTRY_REPORT_SCHEMA_VERSION,
    overall_score: 86,
    tier_label: isEn ? 'High Harmony' : '上等合盘',
    dimensions: [
      { key: 'destiny_attraction', label: isEn ? 'Attraction' : '宿命吸引', score: 90 },
      { key: 'mental_synergy', label: isEn ? 'Synergy' : '精神默契', score: 86 },
      { key: 'emotional_tempo', label: isEn ? 'Tempo' : '情绪步频', score: 74 },
      { key: 'long_term_complement', label: isEn ? 'Long-Term' : '长久互补', score: 88 },
    ],
    overall_summary: overallSummary,
    preview_excerpt: buildSynastryPreviewExcerpt(overallSummary, sections, locale),
    sections,
    suggested_questions: isEn
      ? ['Should we meet casually this week or keep light chats first?', 'How can I express closeness without triggering pullback?']
      : ['这周适合主动约见面，还是先保持轻松联系？', '我总想确认关系，怎么聊不会触发对方退缩？'],
  };
}

function makeMonthlyContent(liuyueKey: string, locale: SupportedLocale): SynastryMonthlyContentDTO {
  const isEn = locale === 'en';
  return {
    schema_version: SYNASTRY_MONTHLY_SCHEMA_VERSION,
    liuyue_key: liuyueKey,
    display_title: isEn ? 'Active Monthly Shift · Dec 2026' : `当期流月引动 · ${liuyueKey}`,
    badge_label: isEn ? 'Active Window' : '动态窗口',
    year_gan_zhi: isEn ? 'Bing-Wu' : '丙午',
    month_gan_zhi: isEn ? 'Geng-Zi' : '庚子',
    solar_range_label: isEn ? 'Dec 07 — Jan 04' : '12.07 大雪 — 01.04',
    self_state: {
      title: isEn ? 'Your Month State' : '本月你的状态',
      tag: isEn ? 'Eager Pace' : '情绪偏急',
      body: isEn ? 'You want clear signals sooner than usual.' : '心里容易装不住事，很想尽快拿到明确态度。',
      accent_tone: 'archive_blue',
    },
    partner_state: {
      title: isEn ? 'Partner Month State' : '本月对方状态',
      tag: isEn ? 'Slow Guard' : '慢热防备',
      body: isEn ? 'They need unhurried space before opening up.' : '近期精力偏分散，遇直球追问会先观望再回应。',
      accent_tone: 'rosewood',
    },
    heating_window: {
      start_date: '2026-12-14',
      end_date: '2026-12-17',
      display_label: isEn ? 'After Dec 14' : '12.14 后',
      peak_day_gan_zhi: isEn ? 'Jia-Yin' : '甲寅',
      trigger_reason: isEn ? 'Wood mediates water-fire tension' : '木气通关化解水火冲',
    },
    caution_dates: [
      {
        solar_date: '2026-12-10',
        display_date: isEn ? 'Dec 10' : '12.10',
        day_gan_zhi: isEn ? 'Geng-Wu' : '庚午',
        reason: isEn ? 'Avoid pushing for a verdict today' : '忌情绪上头逼表态',
      },
    ],
    action_banner: isEn
      ? 'Keep chats light early on · meet After Dec 14 for easy warmth'
      : '上半月适合轻松聊日常，别逼表态 · 12.14 后见面更易升温',
    detail_note: isEn
      ? 'Give each other breathing room in the first half and save sincere talks for after Dec 14.'
      : '上半月水气偏重，把确认关系的话留到 12.14 后面对面自然聊开效果更好。',
  };
}

function makeFollowUpAnswer(locale: SupportedLocale, note = ''): SynastryFollowUpAnswerDTO {
  const isEn = locale === 'en';
  const highlight = isEn
    ? 'Keep this week light and save a relaxed meetup for after Dec 14.'
    : '这周更适合先轻松分享日常，把正式约见放到 12.14 之后会顺很多。';
  return {
    schema_version: SYNASTRY_FOLLOWUP_SCHEMA_VERSION,
    direct_answer: isEn
      ? `${highlight} ${note} Sharing small everyday moments keeps pressure low.`.trim()
      : `${highlight}${note} 随手分享一件轻松具体的生活小事，对方接起来会自然得多。`,
    highlight_phrase: highlight,
    action_tip: isEn
      ? 'Send a light everyday photo mid-week, then suggest an unhurried lunch.'
      : '周中发一件轻松具体的生活小事破冰，周末后顺势约一顿不带压力的午饭。',
    follow_up_prompts: isEn
      ? ['What if they reply slowly for a day?', 'What topics help them relax face-to-face?']
      : ['如果对方这两天回复比较慢，我该晾着还是自然回？', '见面时聊什么话题最容易让对方放下防备？'],
  };
}

function createInMemorySynastryStore(options: {
  getNow: () => Date;
  isMember: () => boolean;
  forceBusyReport?: () => boolean;
  forceRateLimitedFollowUp?: () => boolean;
}) {
  const slots = new Map<string, SynastryPartnerSlotRow>();
  const reports = new Map<string, SynastryReportRow>();
  const monthlies = new Map<string, SynastryMonthlyWindowRow>();
  const followUps = new Map<string, SynastryFollowUpRow>();
  const renditions = new Map<string, ContentRenditionRow>();
  let seq = 1;

  const nextId = (prefix: string) =>
    `${prefix}000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`;

  function resolveSlotInternal(userId: string, partnerProfileId: string): SynastryPartnerSlotResolution {
    const key = `${userId}:${partnerProfileId}`;
    const existing = slots.get(key);
    const hasReady = [...reports.values()].some(
      (r) => r.user_id === userId && r.partner_profile_id === partnerProfileId && r.status === 'ready',
    );
    const member = options.isMember();

    if (existing) {
      if (existing.is_free_slot || member || hasReady) {
        return {
          allowed: true,
          slot_index: existing.slot_index,
          is_free_slot: existing.is_free_slot,
          has_existing_ready: hasReady,
          gate_reason: null,
        };
      }
      return {
        allowed: false,
        slot_index: existing.slot_index,
        is_free_slot: false,
        has_existing_ready: false,
        gate_reason: 'SYNASTRY_SECOND_PARTNER_LOCKED',
      };
    }

    const userSlots = [...slots.values()].filter((s) => s.user_id === userId);
    const hasFreeSlot = userSlots.some((s) => s.is_free_slot);
    const nextSlotIndex = userSlots.length + 1;

    if (!hasFreeSlot) {
      const nowIso = options.getNow().toISOString();
      const row: SynastryPartnerSlotRow = {
        id: nextId('aa'),
        user_id: userId,
        partner_profile_id: partnerProfileId,
        slot_index: 1,
        is_free_slot: true,
        first_unlocked_as_member: member,
        created_at: nowIso,
        updated_at: nowIso,
      };
      slots.set(key, row);
      return {
        allowed: true,
        slot_index: 1,
        is_free_slot: true,
        has_existing_ready: false,
        gate_reason: null,
      };
    }

    if (!member) {
      return {
        allowed: false,
        slot_index: nextSlotIndex,
        is_free_slot: false,
        has_existing_ready: false,
        gate_reason: 'SYNASTRY_SECOND_PARTNER_LOCKED',
      };
    }

    const nowIso = options.getNow().toISOString();
    const row: SynastryPartnerSlotRow = {
      id: nextId('aa'),
      user_id: userId,
      partner_profile_id: partnerProfileId,
      slot_index: nextSlotIndex,
      is_free_slot: false,
      first_unlocked_as_member: true,
      created_at: nowIso,
      updated_at: nowIso,
    };
    slots.set(key, row);
    return {
      allowed: true,
      slot_index: nextSlotIndex,
      is_free_slot: false,
      has_existing_ready: false,
      gate_reason: null,
    };
  }

  const repository = {
    slots,
    reports,
    monthlies,
    followUps,

    async resolvePartnerSlot(input: ResolveSynastryPartnerSlotInput): Promise<SynastryPartnerSlotResolution> {
      return resolveSlotInternal(input.userId, input.partnerProfileId);
    },

    async findPartnerSlot(userId: string, partnerProfileId: string): Promise<SynastryPartnerSlotRow | null> {
      const row = slots.get(`${userId}:${partnerProfileId}`);
      return row ? { ...row } : null;
    },

    async claimReport(input: ClaimSynastryReportInput): Promise<SynastryReportClaimResult> {
      const slot = resolveSlotInternal(input.userId, input.partnerProfileId);
      const nowMs = options.getNow().getTime();
      const targetMode = input.sectionMode ?? 'full_5';
      const existingFull = [...reports.values()].find(
        (r) =>
          r.user_id === input.userId
          && r.self_profile_id === input.selfProfileId
          && r.partner_profile_id === input.partnerProfileId
          && r.context === input.context
          && r.input_hash === input.inputHash
          && (r.section_mode ?? 'full_5') === 'full_5'
          && r.status === 'ready',
      );
      if (existingFull) {
        return {
          outcome: 'ready',
          artifactId: existingFull.id,
          status: 'ready',
          leaseToken: null,
          leaseEpoch: existingFull.lease_epoch,
          leaseExpiresAt: null,
          nextRetryAt: null,
          slotIndex: slot.slot_index,
          isFreeSlot: slot.is_free_slot,
        };
      }
      const exact = [...reports.values()].find(
        (r) =>
          r.user_id === input.userId
          && r.self_profile_id === input.selfProfileId
          && r.partner_profile_id === input.partnerProfileId
          && r.context === input.context
          && r.input_hash === input.inputHash
          && (r.section_mode ?? 'full_5') === targetMode,
      );

      if (!slot.allowed) {
        return {
          outcome: 'membership_required',
          artifactId: null,
          status: null,
          leaseToken: null,
          leaseEpoch: 0,
          leaseExpiresAt: null,
          nextRetryAt: null,
          slotIndex: slot.slot_index,
          isFreeSlot: slot.is_free_slot,
        };
      }

      if (exact && exact.status === 'ready') {
        return {
          outcome: 'ready',
          artifactId: exact.id,
          status: 'ready',
          leaseToken: null,
          leaseEpoch: exact.lease_epoch,
          leaseExpiresAt: null,
          nextRetryAt: null,
          slotIndex: slot.slot_index,
          isFreeSlot: slot.is_free_slot,
        };
      }

      if (options.forceBusyReport?.()) {
        return {
          outcome: 'busy',
          artifactId: exact?.id ?? null,
          status: exact?.status ?? null,
          leaseToken: null,
          leaseEpoch: exact?.lease_epoch ?? 0,
          leaseExpiresAt: null,
          nextRetryAt: null,
          slotIndex: slot.slot_index,
          isFreeSlot: slot.is_free_slot,
        };
      }

      if (exact) {
        if (exact.status === 'generating' && exact.lease_expires_at && Date.parse(exact.lease_expires_at) > nowMs) {
          return {
            outcome: 'join',
            artifactId: exact.id,
            status: 'generating',
            leaseToken: null,
            leaseEpoch: exact.lease_epoch,
            leaseExpiresAt: exact.lease_expires_at,
            nextRetryAt: null,
            slotIndex: slot.slot_index,
            isFreeSlot: slot.is_free_slot,
          };
        }
        if (exact.status === 'retry_wait' && exact.next_retry_at && Date.parse(exact.next_retry_at) > nowMs) {
          return {
            outcome: 'wait',
            artifactId: exact.id,
            status: 'retry_wait',
            leaseToken: null,
            leaseEpoch: exact.lease_epoch,
            leaseExpiresAt: null,
            nextRetryAt: exact.next_retry_at,
            slotIndex: slot.slot_index,
            isFreeSlot: slot.is_free_slot,
          };
        }

        const wasGenerating = exact.status === 'generating';
        const token = nextId('bb');
        exact.status = 'generating';
        exact.lease_token = token;
        exact.lease_epoch += 1;
        exact.attempt_count += 1;
        exact.lease_expires_at = new Date(nowMs + 180_000).toISOString();
        exact.next_retry_at = null;
        exact.updated_at = options.getNow().toISOString();
        return {
          outcome: wasGenerating ? 'owner_takeover' : 'owner',
          artifactId: exact.id,
          status: 'generating',
          leaseToken: token,
          leaseEpoch: exact.lease_epoch,
          leaseExpiresAt: exact.lease_expires_at,
          nextRetryAt: null,
          slotIndex: slot.slot_index,
          isFreeSlot: slot.is_free_slot,
        };
      }

      const id = nextId('cc');
      const token = nextId('dd');
      const nowIso = options.getNow().toISOString();
      const row: SynastryReportRow = {
        id,
        user_id: input.userId,
        self_profile_id: input.selfProfileId,
        partner_profile_id: input.partnerProfileId,
        context: input.context,
        input_hash: input.inputHash,
        engine_version: input.engineVersion ?? 'synastry_engine_v1',
        source_locale: input.sourceLocale ?? 'zh-Hans',
        section_mode: targetMode,
        status: 'generating',
        lease_token: token,
        lease_epoch: 1,
        attempt_count: 1,
        lease_expires_at: new Date(nowMs + 180_000).toISOString(),
        next_retry_at: null,
        last_error: null,
        facts_snapshot: (input.factsSnapshot as any) ?? null,
        report_content: null,
        prompt_version: null,
        model_used: null,
        created_at: nowIso,
        updated_at: nowIso,
        ready_at: null,
      };
      reports.set(id, row);
      return {
        outcome: 'owner',
        artifactId: id,
        status: 'generating',
        leaseToken: token,
        leaseEpoch: 1,
        leaseExpiresAt: row.lease_expires_at,
        nextRetryAt: null,
        slotIndex: slot.slot_index,
        isFreeSlot: slot.is_free_slot,
      };
    },

    async finalizeReport(input: FinalizeSynastryReportInput): Promise<boolean> {
      const row = reports.get(input.artifactId);
      if (
        !row
        || row.user_id !== input.userId
        || row.status !== 'generating'
        || row.lease_token !== input.leaseToken
        || row.lease_epoch !== input.leaseEpoch
      ) {
        return false;
      }
      const nowIso = options.getNow().toISOString();
      row.status = 'ready';
      row.lease_token = null;
      row.lease_expires_at = null;
      row.next_retry_at = null;
      row.last_error = null;
      row.report_content = structuredClone(input.reportContent);
      row.prompt_version = input.promptVersion;
      row.model_used = input.modelUsed;
      row.ready_at = nowIso;
      row.updated_at = nowIso;
      return true;
    },

    async markReportRetryWait(input: MarkSynastryReportRetryWaitInput): Promise<boolean> {
      const row = reports.get(input.artifactId);
      if (!row || row.user_id !== input.userId || row.lease_token !== input.leaseToken) return false;
      row.status = 'retry_wait';
      row.lease_token = null;
      row.lease_expires_at = null;
      row.next_retry_at = new Date(options.getNow().getTime() + input.retryAfterSeconds * 1_000).toISOString();
      row.last_error = input.lastError ?? null;
      row.updated_at = options.getNow().toISOString();
      return true;
    },

    async findReportById(userId: string, artifactId: string): Promise<SynastryReportRow | null> {
      const row = reports.get(artifactId);
      return row && row.user_id === userId ? structuredClone(row) : null;
    },

    async findReportByIdentity(
      userId: string,
      selfProfileId: string,
      partnerProfileId: string,
      context: SynastryContext,
      inputHash: string,
    ): Promise<SynastryReportRow | null> {
      const found = [...reports.values()].find(
        (r) =>
          r.user_id === userId
          && r.self_profile_id === selfProfileId
          && r.partner_profile_id === partnerProfileId
          && r.context === context
          && r.input_hash === inputHash,
      );
      return found ? structuredClone(found) : null;
    },

    async findLatestReadyReport(
      userId: string,
      selfProfileId: string,
      partnerProfileId: string,
      context: SynastryContext,
    ): Promise<SynastryReportRow | null> {
      const ready = [...reports.values()]
        .filter(
          (r) =>
            r.user_id === userId
            && r.self_profile_id === selfProfileId
            && r.partner_profile_id === partnerProfileId
            && r.context === context
            && r.status === 'ready',
        )
        .sort((a, b) => (b.ready_at || '').localeCompare(a.ready_at || ''));
      return ready[0] ? structuredClone(ready[0]) : null;
    },

    async listReportsForPairContext(
      userId: string,
      selfProfileId: string,
      partnerProfileId: string,
      context: SynastryContext,
    ): Promise<SynastryReportRow[]> {
      return [...reports.values()]
        .filter(
          (r) =>
            r.user_id === userId
            && r.self_profile_id === selfProfileId
            && r.partner_profile_id === partnerProfileId
            && r.context === context,
        )
        .map((r) => structuredClone(r));
    },

    async claimMonthlyWindow(input: ClaimSynastryMonthlyWindowInput): Promise<SynastryMonthlyClaimResult> {
      const slot = resolveSlotInternal(input.userId, input.partnerProfileId);
      const nowMs = options.getNow().getTime();
      const exact = [...monthlies.values()].find(
        (m) =>
          m.user_id === input.userId
          && m.self_profile_id === input.selfProfileId
          && m.partner_profile_id === input.partnerProfileId
          && m.context === input.context
          && m.liuyue_key === input.liuyueKey
          && m.input_hash === input.inputHash,
      );

      if (!slot.allowed) {
        return {
          outcome: 'membership_required',
          artifactId: null,
          status: null,
          leaseToken: null,
          leaseEpoch: 0,
          leaseExpiresAt: null,
          nextRetryAt: null,
          slotIndex: slot.slot_index,
          isFreeSlot: slot.is_free_slot,
        };
      }

      if (exact && exact.status === 'ready') {
        return {
          outcome: 'ready',
          artifactId: exact.id,
          status: 'ready',
          leaseToken: null,
          leaseEpoch: exact.lease_epoch,
          leaseExpiresAt: null,
          nextRetryAt: null,
          slotIndex: slot.slot_index,
          isFreeSlot: slot.is_free_slot,
        };
      }

      if (exact) {
        if (exact.status === 'retry_wait' && exact.next_retry_at && Date.parse(exact.next_retry_at) > nowMs) {
          return {
            outcome: 'wait',
            artifactId: exact.id,
            status: 'retry_wait',
            leaseToken: null,
            leaseEpoch: exact.lease_epoch,
            leaseExpiresAt: null,
            nextRetryAt: exact.next_retry_at,
            slotIndex: slot.slot_index,
            isFreeSlot: slot.is_free_slot,
          };
        }
        const token = nextId('ee');
        exact.status = 'generating';
        exact.lease_token = token;
        exact.lease_epoch += 1;
        exact.attempt_count += 1;
        exact.lease_expires_at = new Date(nowMs + 180_000).toISOString();
        exact.next_retry_at = null;
        return {
          outcome: 'owner',
          artifactId: exact.id,
          status: 'generating',
          leaseToken: token,
          leaseEpoch: exact.lease_epoch,
          leaseExpiresAt: exact.lease_expires_at,
          nextRetryAt: null,
          slotIndex: slot.slot_index,
          isFreeSlot: slot.is_free_slot,
        };
      }

      const id = nextId('ff');
      const token = nextId('aa');
      const nowIso = options.getNow().toISOString();
      const row: SynastryMonthlyWindowRow = {
        id,
        user_id: input.userId,
        self_profile_id: input.selfProfileId,
        partner_profile_id: input.partnerProfileId,
        context: input.context,
        liuyue_key: input.liuyueKey,
        input_hash: input.inputHash,
        engine_version: input.engineVersion ?? 'synastry_engine_v1',
        source_locale: input.sourceLocale ?? 'zh-Hans',
        status: 'generating',
        lease_token: token,
        lease_epoch: 1,
        attempt_count: 1,
        lease_expires_at: new Date(nowMs + 180_000).toISOString(),
        next_retry_at: null,
        last_error: null,
        facts_snapshot: (input.factsSnapshot as any) ?? null,
        monthly_content: null,
        prompt_version: null,
        model_used: null,
        created_at: nowIso,
        updated_at: nowIso,
        ready_at: null,
      };
      monthlies.set(id, row);
      return {
        outcome: 'owner',
        artifactId: id,
        status: 'generating',
        leaseToken: token,
        leaseEpoch: 1,
        leaseExpiresAt: row.lease_expires_at,
        nextRetryAt: null,
        slotIndex: slot.slot_index,
        isFreeSlot: slot.is_free_slot,
      };
    },

    async finalizeMonthlyWindow(input: FinalizeSynastryMonthlyWindowInput): Promise<boolean> {
      const row = monthlies.get(input.artifactId);
      if (!row || row.user_id !== input.userId || row.lease_token !== input.leaseToken) return false;
      const nowIso = options.getNow().toISOString();
      row.status = 'ready';
      row.lease_token = null;
      row.lease_expires_at = null;
      row.next_retry_at = null;
      row.monthly_content = structuredClone(input.monthlyContent);
      row.prompt_version = input.promptVersion;
      row.model_used = input.modelUsed;
      row.ready_at = nowIso;
      row.updated_at = nowIso;
      return true;
    },

    async markMonthlyWindowRetryWait(input: MarkSynastryMonthlyWindowRetryWaitInput): Promise<boolean> {
      const row = monthlies.get(input.artifactId);
      if (!row || row.user_id !== input.userId || row.lease_token !== input.leaseToken) return false;
      row.status = 'retry_wait';
      row.lease_token = null;
      row.lease_expires_at = null;
      row.next_retry_at = new Date(options.getNow().getTime() + input.retryAfterSeconds * 1_000).toISOString();
      row.last_error = input.lastError ?? null;
      return true;
    },

    async findMonthlyWindowById(userId: string, artifactId: string): Promise<SynastryMonthlyWindowRow | null> {
      const row = monthlies.get(artifactId);
      return row && row.user_id === userId ? structuredClone(row) : null;
    },

    async findMonthlyWindowByIdentity(
      userId: string,
      selfProfileId: string,
      partnerProfileId: string,
      context: SynastryContext,
      liuyueKey: string,
      inputHash: string,
    ): Promise<SynastryMonthlyWindowRow | null> {
      const found = [...monthlies.values()].find(
        (m) =>
          m.user_id === userId
          && m.self_profile_id === selfProfileId
          && m.partner_profile_id === partnerProfileId
          && m.context === context
          && m.liuyue_key === liuyueKey
          && m.input_hash === inputHash,
      );
      return found ? structuredClone(found) : null;
    },

    async findLatestReadyMonthlyWindow(
      userId: string,
      selfProfileId: string,
      partnerProfileId: string,
      context: SynastryContext,
      liuyueKey: string,
    ): Promise<SynastryMonthlyWindowRow | null> {
      const ready = [...monthlies.values()]
        .filter(
          (m) =>
            m.user_id === userId
            && m.self_profile_id === selfProfileId
            && m.partner_profile_id === partnerProfileId
            && m.context === context
            && m.liuyue_key === liuyueKey
            && m.status === 'ready',
        )
        .sort((a, b) => (b.ready_at || '').localeCompare(a.ready_at || ''));
      return ready[0] ? structuredClone(ready[0]) : null;
    },

    async listMonthlyWindowsForPairMonth(
      userId: string,
      selfProfileId: string,
      partnerProfileId: string,
      context: SynastryContext,
      liuyueKey: string,
    ): Promise<SynastryMonthlyWindowRow[]> {
      return [...monthlies.values()]
        .filter(
          (m) =>
            m.user_id === userId
            && m.self_profile_id === selfProfileId
            && m.partner_profile_id === partnerProfileId
            && m.context === context
            && m.liuyue_key === liuyueKey,
        )
        .map((m) => structuredClone(m));
    },

    async claimFollowUp(input: ClaimSynastryFollowUpInput): Promise<SynastryFollowUpClaimResult> {
      const nowMs = options.getNow().getTime();
      const member = options.isMember();
      const freeLimit = input.freeLimit ?? 1;
      const slot = resolveSlotInternal(input.userId, input.partnerProfileId);

      const exact = [...followUps.values()].find(
        (f) => f.user_id === input.userId && f.client_request_id === input.clientRequestId,
      );

      let freeUsed = [...followUps.values()].filter(
        (f) =>
          f.user_id === input.userId
          && f.is_free_trial
          && (!exact || f.id !== exact.id)
          && (
            f.status === 'ready'
            || (f.status === 'generating' && f.lease_expires_at && Date.parse(f.lease_expires_at) > nowMs)
          ),
      ).length;

      if (exact && exact.status === 'ready') {
        if (exact.is_free_trial) freeUsed += 1;
        return {
          outcome: 'ready',
          followUpId: exact.id,
          status: 'ready',
          leaseToken: null,
          leaseEpoch: exact.lease_epoch,
          leaseExpiresAt: null,
          nextRetryAt: null,
          isFreeTrial: exact.is_free_trial,
          quota: {
            is_unlimited: member,
            free_limit: freeLimit,
            free_used: freeUsed,
            free_remaining: Math.max(0, freeLimit - freeUsed),
          },
          gateReason: null,
        };
      }

      if (exact) {
        if (exact.status === 'generating' && exact.lease_expires_at && Date.parse(exact.lease_expires_at) > nowMs) {
          if (exact.is_free_trial) freeUsed += 1;
          return {
            outcome: 'join',
            followUpId: exact.id,
            status: 'generating',
            leaseToken: null,
            leaseEpoch: exact.lease_epoch,
            leaseExpiresAt: exact.lease_expires_at,
            nextRetryAt: null,
            isFreeTrial: exact.is_free_trial,
            quota: {
              is_unlimited: member,
              free_limit: freeLimit,
              free_used: freeUsed,
              free_remaining: Math.max(0, freeLimit - freeUsed),
            },
            gateReason: null,
          };
        }
        if (exact.status === 'retry_wait' && exact.next_retry_at && Date.parse(exact.next_retry_at) > nowMs) {
          return {
            outcome: 'wait',
            followUpId: exact.id,
            status: 'retry_wait',
            leaseToken: null,
            leaseEpoch: exact.lease_epoch,
            leaseExpiresAt: null,
            nextRetryAt: exact.next_retry_at,
            isFreeTrial: exact.is_free_trial,
            quota: {
              is_unlimited: member,
              free_limit: freeLimit,
              free_used: freeUsed,
              free_remaining: Math.max(0, freeLimit - freeUsed),
            },
            gateReason: null,
          };
        }
      }

      if (!slot.allowed) {
        return {
          outcome: 'membership_required',
          followUpId: null,
          status: null,
          leaseToken: null,
          leaseEpoch: 0,
          leaseExpiresAt: null,
          nextRetryAt: null,
          isFreeTrial: false,
          quota: {
            is_unlimited: member,
            free_limit: freeLimit,
            free_used: freeUsed,
            free_remaining: Math.max(0, freeLimit - freeUsed),
          },
          gateReason: 'SYNASTRY_SECOND_PARTNER_LOCKED',
        };
      }

      if (!member && freeUsed >= freeLimit) {
        return {
          outcome: 'membership_required',
          followUpId: null,
          status: null,
          leaseToken: null,
          leaseEpoch: 0,
          leaseExpiresAt: null,
          nextRetryAt: null,
          isFreeTrial: false,
          quota: {
            is_unlimited: false,
            free_limit: freeLimit,
            free_used: freeUsed,
            free_remaining: 0,
          },
          gateReason: 'SYNASTRY_FOLLOW_UP_LIMIT_REACHED',
        };
      }

      if (member && options.forceRateLimitedFollowUp?.()) {
        return {
          outcome: 'rate_limited',
          followUpId: null,
          status: null,
          leaseToken: null,
          leaseEpoch: 0,
          leaseExpiresAt: null,
          nextRetryAt: null,
          isFreeTrial: false,
          quota: {
            is_unlimited: true,
            free_limit: freeLimit,
            free_used: freeUsed,
            free_remaining: Math.max(0, freeLimit - freeUsed),
          },
          gateReason: 'SYNASTRY_FOLLOW_UP_DAILY_LIMIT',
        };
      }

      const markFreeTrial = !member;
      const token = nextId('ab');

      if (exact) {
        exact.status = 'generating';
        exact.is_free_trial = markFreeTrial;
        exact.lease_token = token;
        exact.lease_epoch += 1;
        exact.attempt_count += 1;
        exact.lease_expires_at = new Date(nowMs + 150_000).toISOString();
        exact.next_retry_at = null;
        if (markFreeTrial) freeUsed += 1;
        return {
          outcome: 'owner',
          followUpId: exact.id,
          status: 'generating',
          leaseToken: token,
          leaseEpoch: exact.lease_epoch,
          leaseExpiresAt: exact.lease_expires_at,
          nextRetryAt: null,
          isFreeTrial: markFreeTrial,
          quota: {
            is_unlimited: member,
            free_limit: freeLimit,
            free_used: freeUsed,
            free_remaining: Math.max(0, freeLimit - freeUsed),
          },
          gateReason: null,
        };
      }

      const id = nextId('cd');
      const nowIso = options.getNow().toISOString();
      const row: SynastryFollowUpRow = {
        id,
        user_id: input.userId,
        report_id: input.reportId ?? null,
        self_profile_id: input.selfProfileId,
        partner_profile_id: input.partnerProfileId,
        context: input.context,
        client_request_id: input.clientRequestId,
        parent_follow_up_id: input.parentFollowUpId ?? null,
        suggested_index: input.suggestedIndex ?? null,
        question: input.question,
        source_locale: input.sourceLocale ?? 'zh-Hans',
        is_free_trial: markFreeTrial,
        status: 'generating',
        lease_token: token,
        lease_epoch: 1,
        attempt_count: 1,
        lease_expires_at: new Date(nowMs + 150_000).toISOString(),
        next_retry_at: null,
        last_error: null,
        answer_content: null,
        prompt_version: null,
        model_used: null,
        created_at: nowIso,
        updated_at: nowIso,
        ready_at: null,
      };
      followUps.set(id, row);
      if (markFreeTrial) freeUsed += 1;
      return {
        outcome: 'owner',
        followUpId: id,
        status: 'generating',
        leaseToken: token,
        leaseEpoch: 1,
        leaseExpiresAt: row.lease_expires_at,
        nextRetryAt: null,
        isFreeTrial: markFreeTrial,
        quota: {
          is_unlimited: member,
          free_limit: freeLimit,
          free_used: freeUsed,
          free_remaining: Math.max(0, freeLimit - freeUsed),
        },
        gateReason: null,
      };
    },

    async finalizeFollowUp(input: FinalizeSynastryFollowUpInput): Promise<boolean> {
      const row = followUps.get(input.followUpId);
      if (!row || row.user_id !== input.userId || row.lease_token !== input.leaseToken) return false;
      const nowIso = options.getNow().toISOString();
      row.status = 'ready';
      row.lease_token = null;
      row.lease_expires_at = null;
      row.next_retry_at = null;
      row.answer_content = structuredClone(input.answerContent);
      row.prompt_version = input.promptVersion;
      row.model_used = input.modelUsed;
      row.ready_at = nowIso;
      row.updated_at = nowIso;
      return true;
    },

    async markFollowUpRetryWait(input: MarkSynastryFollowUpRetryWaitInput): Promise<boolean> {
      const row = followUps.get(input.followUpId);
      if (!row || row.user_id !== input.userId || row.lease_token !== input.leaseToken) return false;
      row.status = 'retry_wait';
      row.lease_token = null;
      row.lease_expires_at = null;
      row.next_retry_at = new Date(options.getNow().getTime() + input.retryAfterSeconds * 1_000).toISOString();
      row.last_error = input.lastError ?? null;
      return true;
    },

    async findFollowUpById(userId: string, followUpId: string): Promise<SynastryFollowUpRow | null> {
      const row = followUps.get(followUpId);
      return row && row.user_id === userId ? structuredClone(row) : null;
    },

    async findFollowUpByClientRequestId(
      userId: string,
      clientRequestId: string,
    ): Promise<SynastryFollowUpRow | null> {
      const row = [...followUps.values()].find(
        (f) => f.user_id === userId && f.client_request_id === clientRequestId,
      );
      return row ? structuredClone(row) : null;
    },

    async listReadyFollowUps(
      userId: string,
      selfProfileId: string,
      partnerProfileId: string,
      context: SynastryContext,
      opts: { limit?: number; ascending?: boolean } = {},
    ): Promise<SynastryFollowUpRow[]> {
      const limit = opts.limit ?? 20;
      const asc = opts.ascending ?? false;
      return [...followUps.values()]
        .filter(
          (f) =>
            f.user_id === userId
            && f.self_profile_id === selfProfileId
            && f.partner_profile_id === partnerProfileId
            && f.context === context
            && f.status === 'ready',
        )
        .sort((a, b) =>
          asc
            ? a.created_at.localeCompare(b.created_at)
            : b.created_at.localeCompare(a.created_at),
        )
        .slice(0, limit)
        .map((r) => structuredClone(r));
    },

    async listRecentReadyFollowUpsForMemory(
      userId: string,
      selfProfileId: string,
      partnerProfileId: string,
      context: SynastryContext,
      limit = 6,
    ): Promise<SynastryFollowUpRow[]> {
      const desc = await repository.listReadyFollowUps(userId, selfProfileId, partnerProfileId, context, {
        limit,
        ascending: false,
      });
      return desc.reverse();
    },

    async getFollowUpQuotaUsage(
      userId: string,
      isUnlimited: boolean,
      freeLimit = 1,
      now: Date = options.getNow(),
    ) {
      const nowMs = now.getTime();
      const freeUsed = [...followUps.values()].filter(
        (f) =>
          f.user_id === userId
          && f.is_free_trial
          && (
            f.status === 'ready'
            || (f.status === 'generating' && f.lease_expires_at && Date.parse(f.lease_expires_at) > nowMs)
          ),
      ).length;
      return {
        is_unlimited: isUnlimited,
        free_limit: freeLimit,
        free_used: freeUsed,
        free_remaining: Math.max(0, freeLimit - freeUsed),
      };
    },
  };

  const renditionsStore = {
    async claim(input: {
      userId: string;
      sourceKind: ContentRenditionSourceKind;
      sourceId: string;
      sourceLocale: SupportedLocale;
      targetLocale: SupportedLocale;
    }) {
      const key = `${input.sourceKind}|${input.sourceId}|${input.targetLocale}`;
      const existing = renditions.get(key);
      if (existing?.status === 'ready') {
        return {
          outcome: 'ready' as const,
          renditionId: existing.id,
          status: 'ready' as const,
          leaseToken: null,
          leaseEpoch: existing.lease_epoch,
          leaseExpiresAt: null,
          nextAttemptAt: null,
        };
      }
      const id = nextId('de');
      const token = nextId('ef');
      const nowIso = options.getNow().toISOString();
      const row: ContentRenditionRow = {
        id,
        user_id: input.userId,
        source_kind: input.sourceKind,
        source_id: input.sourceId,
        source_locale: input.sourceLocale,
        target_locale: input.targetLocale,
        status: 'generating',
        lease_token: token,
        lease_epoch: 1,
        lease_expires_at: new Date(options.getNow().getTime() + 150_000).toISOString(),
        attempt_count: 1,
        attempt_window_started_at: nowIso,
        next_attempt_at: null,
        payload_json: null,
        prompt_version: null,
        output_schema_version: null,
        model_id: null,
        generation_metrics_json: null,
        last_error_code: null,
        ready_at: null,
        created_at: nowIso,
        updated_at: nowIso,
      };
      renditions.set(key, row);
      return {
        outcome: 'owner' as const,
        renditionId: id,
        status: 'generating' as const,
        leaseToken: token,
        leaseEpoch: 1,
        leaseExpiresAt: row.lease_expires_at,
        nextAttemptAt: null,
      };
    },
    async findById(userId: string, renditionId: string) {
      const found = [...renditions.values()].find((r) => r.user_id === userId && r.id === renditionId);
      return found ?? null;
    },
    async findByTarget(
      userId: string,
      sourceKind: ContentRenditionSourceKind,
      sourceId: string,
      targetLocale: SupportedLocale,
    ) {
      const found = renditions.get(`${sourceKind}|${sourceId}|${targetLocale}`);
      return found && found.user_id === userId ? found : null;
    },
    async finalize(input: {
      renditionId: string;
      userId: string;
      leaseToken: string;
      leaseEpoch: number;
      payload: Record<string, unknown>;
      promptVersion: string;
      outputSchemaVersion: string;
      modelId: string;
      metrics?: Record<string, unknown>;
    }) {
      const row = [...renditions.values()].find((r) => r.id === input.renditionId);
      if (!row) return false;
      row.status = 'ready';
      row.lease_token = null;
      row.lease_expires_at = null;
      row.payload_json = structuredClone(input.payload);
      row.prompt_version = input.promptVersion;
      row.output_schema_version = input.outputSchemaVersion;
      row.model_id = input.modelId;
      row.ready_at = options.getNow().toISOString();
      return true;
    },
    async markRetryWait() {
      return true;
    },
    async markFailed() {
      return true;
    },
  };

  return { repository, renditions: renditionsStore };
}

async function run(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (error) {
    console.error(`✗ ${name}`);
    throw error;
  }
}

async function main() {
  const selfProfile = await makeProfile({
    id: SELF_PROFILE_ID,
    isOwner: true,
    name: '周屿',
    gender: Gender.MALE,
    year: 1995,
    month: 11,
    day: 12,
    hour: 20,
    minute: 15,
  });
  const partner1 = await makeProfile({
    id: PARTNER_1_ID,
    isOwner: false,
    name: '林',
    gender: Gender.FEMALE,
    year: 1998,
    month: 5,
    day: 18,
    hour: null, // Unknown hour! Must degrade cleanly to 3-pillar!
    minute: null,
  });
  const partner2 = await makeProfile({
    id: PARTNER_2_ID,
    isOwner: false,
    name: '沈青',
    gender: Gender.FEMALE,
    year: 1996,
    month: 7,
    day: 24,
    hour: 9,
    minute: 0,
  });
  const foreignPartner = await makeProfile({
    id: FOREIGN_PARTNER_ID,
    ownerUserId: OTHER_USER_ID,
    isOwner: false,
    name: '陌生档案',
    gender: Gender.FEMALE,
    year: 1997,
    month: 3,
    day: 8,
    hour: 10,
    minute: 0,
  });

  const allProfiles = new Map<string, BaziProfile>([
    [selfProfile.id, selfProfile],
    [partner1.id, partner1],
    [partner2.id, partner2],
    [foreignPartner.id, foreignPartner],
  ]);

  let currentNow = new Date('2026-12-10T04:00:00.000Z');
  let isMemberFlag = false;
  let forceBusyReport = false;
  let forceRateLimitedFollowUp = false;
  let failNextReportAi = false;
  let failNextFollowUpAi = false;

  const store = createInMemorySynastryStore({
    getNow: () => currentNow,
    isMember: () => isMemberFlag,
    forceBusyReport: () => forceBusyReport,
    forceRateLimitedFollowUp: () => forceRateLimitedFollowUp,
  });

  let reportAiCalls = 0;
  let reportRenderCalls = 0;
  let monthlyAiCalls = 0;
  let monthlyRenderCalls = 0;
  let followUpAiCalls = 0;
  let lastFollowUpPromptInput: {
    reportSummary?: string | null;
    priorFollowUps?: SynastryPriorFollowUpMemory[];
  } | null = null;

  const service = createSynastryService({
    repository: store.repository,
    renditions: store.renditions,
    findOwnedProfileById: async (userId, profileId) => {
      const p = allProfiles.get(profileId);
      return p && p.owner_user_id === userId && !p.deleted_at ? p : null;
    },
    findOwnerProfile: async (userId) => {
      const found = [...allProfiles.values()].find(
        (p) => p.owner_user_id === userId && p.is_owner && !p.deleted_at,
      );
      return found ?? null;
    },
    getAccess: async () => makeAccess(isMemberFlag),
    allowSandbox: () => false,
    now: () => currentNow,
    generationEnabled: () => true,
    generateReport: async (input) => {
      reportAiCalls += 1;
      if (failNextReportAi) {
        failNextReportAi = false;
        throw new AiProviderError('timeout', 'OpenRouter timed out', true, 504);
      }
      const locale = input.locale ?? 'zh-Hans';
      return {
        report: makeFullReport(input.ast.context, locale),
        promptVersion: 'synastry_report_prompt_v1',
        modelUsed: 'google/gemini-test',
        metrics: { duration_ms: 120 },
      };
    },
    generateTrial2Report: async (input) => {
      reportAiCalls += 1;
      if (failNextReportAi) {
        failNextReportAi = false;
        throw new AiProviderError('timeout', 'OpenRouter timed out', true, 504);
      }
      const locale = input.locale ?? 'zh-Hans';
      const full = makeFullReport(input.ast.context, locale);
      return {
        report: {
          ...full,
          sections: full.sections.map((s) => (
            s.section_number >= 3 ? { ...s, is_locked: true, blocks: [] } : s
          )),
        },
        promptVersion: 'synastry_report_prompt_v1_trial2',
        modelUsed: 'google/gemini-4-hydrogen',
        metrics: { duration_ms: 90 },
      };
    },
    generateBackfill3To5Report: async (input) => {
      reportAiCalls += 1;
      const locale = input.locale ?? 'zh-Hans';
      const full = makeFullReport(input.ast.context, locale);
      return {
        report: {
          ...full,
          overall_summary: input.priorTrialReport.overall_summary,
          sections: [
            ...input.priorTrialReport.sections.slice(0, 2),
            ...full.sections.slice(2),
          ],
        },
        promptVersion: 'synastry_report_prompt_v1_backfill35',
        modelUsed: 'google/gemini-4-hydrogen',
        metrics: { duration_ms: 95 },
      };
    },
    renderReport: async (input) => {
      reportRenderCalls += 1;
      return {
        report: makeFullReport(input.ast.context, input.targetLocale),
        promptVersion: 'synastry_rendition_prompt_v1',
        outputSchemaVersion: SYNASTRY_REPORT_SCHEMA_VERSION,
        modelId: 'google/gemini-test',
        metrics: { duration_ms: 80 },
      };
    },
    generateMonthly: async (input) => {
      monthlyAiCalls += 1;
      const locale = input.locale ?? 'zh-Hans';
      return {
        monthly: makeMonthlyContent(input.ast.timing.active_month_timing.liuyue_key, locale),
        promptVersion: 'synastry_monthly_prompt_v1',
        modelUsed: 'google/gemini-test',
        metrics: { duration_ms: 90 },
      };
    },
    renderMonthly: async (input) => {
      monthlyRenderCalls += 1;
      return {
        monthly: makeMonthlyContent(input.sourceMonthly.liuyue_key, input.targetLocale),
        promptVersion: 'synastry_rendition_prompt_v1',
        outputSchemaVersion: SYNASTRY_MONTHLY_SCHEMA_VERSION,
        modelId: 'google/gemini-test',
        metrics: { duration_ms: 60 },
      };
    },
    generateFollowUp: async (input) => {
      followUpAiCalls += 1;
      lastFollowUpPromptInput = {
        reportSummary: input.reportSummary,
        priorFollowUps: input.priorFollowUps,
      };
      if (failNextFollowUpAi) {
        failNextFollowUpAi = false;
        throw new AiProviderError('timeout', 'OpenRouter upstream timeout', true, 504);
      }
      return {
        answer: makeFollowUpAnswer(input.locale ?? 'zh-Hans', `[turn=${(input.priorFollowUps?.length ?? 0) + 1}]`),
        promptVersion: 'synastry_followup_prompt_v1',
        modelUsed: 'google/gemini-test',
        metrics: { duration_ms: 100 },
      };
    },
    renderFollowUp: async (input) => ({
      answer: makeFollowUpAnswer(input.targetLocale),
      promptVersion: 'synastry_rendition_prompt_v1',
      outputSchemaVersion: SYNASTRY_FOLLOWUP_SCHEMA_VERSION,
      modelId: 'google/gemini-test',
      metrics: { duration_ms: 50 },
    }),
  });

  // 1. Sync chart (<150ms), 3-pillar degradation, dual perspectives, additive access
  await run('computeSynastryChart returns <150ms deterministic 7-pillar dual-perspective DTO', async () => {
    const t0 = Date.now();
    const chart = await service.computeSynastryChart(USER_ID, {
      partner_profile_id: PARTNER_1_ID,
      context: 'crush',
      locale: 'zh-Hans',
    });
    const elapsedMs = Date.now() - t0;

    assert.ok(elapsedMs < 150, `Expected <150ms sync chart, got ${elapsedMs}ms`);
    assert.equal(chart.engine_version, 'synastry_engine_v1');
    assert.equal(chart.pair_key, `${SELF_PROFILE_ID}:${PARTNER_1_ID}`);
    assert.equal(chart.partner_slot_index, 0);
    assert.equal(chart.is_free_partner_slot, true);
    assert.equal(chart.precision_disclosure.mode, 'mixed_7_pillar');
    assert.equal(chart.self_profile.hour_precision, 'known');
    assert.equal(chart.partner_profile.hour_precision, 'unknown');
    assert.equal(chart.partner_profile.pillars[3].is_unknown, true);
    assert.equal(chart.partner_profile.pillars[3].stem, '');
    assert.equal(chart.self_perspective.viewpoint, 'self');
    assert.equal(chart.partner_perspective.viewpoint, 'partner');
    assert.ok(chart.visual_links.length >= 1);
    assert.equal(chart.scores.dimensions.length, 4);
    assert.equal(chart.five_elements.items.length, 5);
    assert.equal(chart.follow_up_quota.is_unlimited, false);
    assert.equal(chart.follow_up_quota.free_limit, 0);
    assert.equal(chart.follow_up_quota.free_remaining, 0);
    assert.equal(chart.access.policy_version, 'base_membership_v1');
    assert.equal(chart.access.synastry_free_partner_limit, 1);
    assert.equal(chart.access.synastry_free_follow_up_limit, 0);
    assert.equal(chart.access.synastry_unlimited_enabled, false);
  });

  // 2. English chart purity
  await run('computeSynastryChart in en contains zero CJK characters', async () => {
    const enChart = await service.computeSynastryChart(USER_ID, {
      partner_profile_id: PARTNER_1_ID,
      context: 'business',
      locale: 'en',
    });
    assert.equal(enChart.locale, 'en');
    // Check all user-visible English prose fields exclude CJK (liuyue_key is a canonical YYYY-干支 cache ID)
    const { liuyue_key: enLiuyueKey, ...activeMonthProse } = enChart.active_month_preview;
    assert.match(enLiuyueKey, /^\d{4}-[\u4e00-\u9fff]{2}$/);
    const prose = JSON.stringify({
      context_label: enChart.context_label,
      precision_disclosure: enChart.precision_disclosure,
      scores: enChart.scores,
      self_perspective: enChart.self_perspective,
      partner_perspective: enChart.partner_perspective,
      visual_links: enChart.visual_links,
      five_elements: enChart.five_elements,
      active_month_prose: activeMonthProse,
    });
    assert.equal(hasCjkCharacters(prose), false, 'English chart prose must have zero CJK characters');
  });

  // 3. Ownership & self==partner validation
  await run('computeSynastryChart enforces ownership & rejects self === partner', async () => {
    await assert.rejects(
      () => service.computeSynastryChart(USER_ID, { partner_profile_id: FOREIGN_PARTNER_ID }),
      (err: unknown) => err instanceof SynastryProfileNotFoundError && err.causeCode === 'PARTNER_PROFILE_NOT_FOUND',
    );
    await assert.rejects(
      () => service.computeSynastryChart(OTHER_USER_ID, { partner_profile_id: FOREIGN_PARTNER_ID }),
      (err: unknown) => err instanceof SynastryProfileNotFoundError && err.causeCode === 'OWNER_PROFILE_NOT_FOUND',
    );
    await assert.rejects(
      () => service.computeSynastryChart(USER_ID, { partner_profile_id: SELF_PROFILE_ID }),
      (err: any) => err?.statusCode === 400 && err?.details?.cause === 'SELF_PARTNER_SAME_PROFILE',
    );

    // P0-1 regression: swapping self_profile_id to a non-owner partner & passing owner as partner_profile_id MUST fail 400
    // and MUST NOT bind SELF_PROFILE_ID into synastry_partner_slots!
    for (const call of [
      () => service.computeSynastryChart(USER_ID, { self_profile_id: PARTNER_1_ID, partner_profile_id: SELF_PROFILE_ID }),
      () => service.resolveSynastryReport(USER_ID, { self_profile_id: PARTNER_1_ID, partner_profile_id: SELF_PROFILE_ID }),
      () => service.resolveSynastryMonthly(USER_ID, { self_profile_id: PARTNER_1_ID, partner_profile_id: SELF_PROFILE_ID }),
      () => service.createSynastryFollowUp(USER_ID, {
        self_profile_id: PARTNER_1_ID,
        partner_profile_id: SELF_PROFILE_ID,
        client_request_id: '44444444-4444-4444-8444-444444444499',
        question: '换位传参能绕过免费名额限制吗？',
      }),
    ]) {
      await assert.rejects(
        call,
        (err: any) => err?.statusCode === 400 && err?.details?.cause === 'SELF_PROFILE_NOT_OWNER',
      );
    }
    assert.equal(
      store.repository.slots.has(`${USER_ID}:${SELF_PROFILE_ID}`),
      false,
      'Owner profile must NEVER be bound as a partner slot',
    );

    // Passing two non-owner profiles as (self, partner) must also fail 400 SELF_PROFILE_NOT_OWNER
    await assert.rejects(
      () => service.computeSynastryChart(USER_ID, { self_profile_id: PARTNER_1_ID, partner_profile_id: PARTNER_2_ID }),
      (err: any) => err?.statusCode === 400 && err?.details?.cause === 'SELF_PROFILE_NOT_OWNER',
    );

    // Passing an is_owner=true profile as partner_profile_id (even with distinct ID) must fail 400 PARTNER_PROFILE_IS_OWNER
    const rogueSecondOwner = await makeProfile({
      id: '22222222-2222-4222-8222-222222222299',
      ownerUserId: USER_ID,
      isOwner: true,
      name: '副主档',
      gender: Gender.MALE,
      year: 1994,
      month: 5,
      day: 12,
      hour: 10,
      minute: 0,
    });
    allProfiles.set(rogueSecondOwner.id, rogueSecondOwner);
    try {
      await assert.rejects(
        () => service.computeSynastryChart(USER_ID, {
          self_profile_id: SELF_PROFILE_ID,
          partner_profile_id: rogueSecondOwner.id,
        }),
        (err: any) => err?.statusCode === 400 && err?.details?.cause === 'PARTNER_PROFILE_IS_OWNER',
      );
    } finally {
      allProfiles.delete(rogueSecondOwner.id);
    }
  });

  // 4. Deterministic chart is 100% free & read-only for 2nd partner (never claims a slot!)
  await run('2nd partner deterministic chart is free and read-only without mutating partner slots', async () => {
    const secondPartnerChart = await service.computeSynastryChart(USER_ID, { partner_profile_id: PARTNER_2_ID });
    assert.equal(secondPartnerChart.pair_key, `${SELF_PROFILE_ID}:${PARTNER_2_ID}`);
    assert.equal(secondPartnerChart.partner_slot_index, 0);
    assert.equal(store.repository.slots.size, 0, 'Deterministic chart must NEVER claim partner slots');
  });

  // 5. Report GET pending -> recoverable AI retry_wait -> READY trial_2 (ch 1–2) -> member backfill ch 3–5 -> bilingual rendition
  await run('report lifecycle: GET pending, retry_wait recovery, trial_2 ch 1-2, member backfill 3-5, en rendition', async () => {
    // Strictly read-only GET before generation returns pending with 0 AI calls
    const pending = await service.getSynastryReport(USER_ID, {
      partner_profile_id: PARTNER_1_ID,
      context: 'crush',
    });
    assert.equal(pending.status, 'pending');
    assert.equal(pending.report, null);
    assert.equal(reportAiCalls, 0);

    // First AI attempt times out -> retry_wait + 503 SYNASTRY_UNAVAILABLE
    failNextReportAi = true;
    let failedArtifactId: string | undefined;
    await assert.rejects(
      () => service.resolveSynastryReport(USER_ID, { partner_profile_id: PARTNER_1_ID, context: 'crush' }),
      (err: unknown) => {
        if (err instanceof SynastryUnavailableError) {
          failedArtifactId = err.artifactId;
          return err.statusCode === 503 && err.retryable === true && Boolean(err.retryAfterMs);
        }
        return false;
      },
    );
    assert.ok(failedArtifactId);

    // Calling POST during cooldown returns 202 retry_wait (next_action: resume_post)
    const waiting = await service.resolveSynastryReport(USER_ID, {
      partner_profile_id: PARTNER_1_ID,
      context: 'crush',
    });
    assert.equal(waiting.status, 'retry_wait');
    assert.equal(waiting.next_action, 'resume_post');
    assert.ok((waiting.retry_after_ms ?? 0) >= 1_000);

    // Read-only GET by generation_id also shows retry_wait
    const polledWait = await service.getSynastryReport(USER_ID, { generation_id: failedArtifactId });
    assert.equal(polledWait.status, 'retry_wait');
    assert.equal(polledWait.next_action, 'resume_post');

    // Advance clock past backoff -> retry succeeds with trial_2 (chapters 1–2 ONLY, chapters 3–5 NOT generated)!
    currentNow = new Date(currentNow.getTime() + 20_000);
    const freeReady = await service.resolveSynastryReport(USER_ID, {
      partner_profile_id: PARTNER_1_ID,
      context: 'crush',
    });
    assert.equal(freeReady.status, 'ready');
    assert.equal(freeReady.section_mode, 'trial_2');
    assert.equal(freeReady.entitlement.partner_slot_index, 1);
    assert.equal(freeReady.entitlement.is_free_partner_slot, true);
    assert.equal(freeReady.entitlement.total_sections, 5);
    assert.equal(freeReady.entitlement.unlocked_sections, 2);
    assert.equal(freeReady.entitlement.has_locked_sections, true);
    assert.equal(freeReady.entitlement.locked_section_titles.length, 3);
    assert.ok(freeReady.entitlement.unlock_cta_label);
    assert.ok(freeReady.report);
    assert.equal(freeReady.report!.sections[0].is_locked, false);
    assert.equal(freeReady.report!.sections[1].is_locked, false);
    assert.equal(freeReady.report!.sections[2].is_locked, true);
    assert.deepEqual(freeReady.report!.sections[2].blocks, []);
    assert.equal(freeReady.report!.sections[3].is_locked, true);
    assert.deepEqual(freeReady.report!.sections[3].blocks, []);
    assert.ok(freeReady.report!.sections[3].lock_teaser);
    assert.equal(freeReady.report!.sections[4].is_locked, true);
    assert.deepEqual(freeReady.report!.sections[4].blocks, []);
    // Verify zero secret text from chapters 4-5 leaked into the free trial_2 response JSON!
    assert.doesNotMatch(JSON.stringify(freeReady), /会员专属机密内容/);

    // Free 2nd partner report attempt is rejected with 403 MEMBERSHIP_REQUIRED + credit_offer
    await assert.rejects(
      () => service.resolveSynastryReport(USER_ID, { partner_profile_id: PARTNER_2_ID }),
      (err: unknown) =>
        err instanceof SynastryMembershipRequiredError
        && err.statusCode === 403
        && Boolean(err.creditOffer),
    );

    // Upgrade to member -> resolve backfill chapters 3–5 into a complete full_5 report!
    isMemberFlag = true;
    const backfilled = await service.resolveSynastryReport(USER_ID, {
      partner_profile_id: PARTNER_1_ID,
      context: 'crush',
      action: 'backfill_3_to_5',
    });
    assert.equal(backfilled.status, 'ready');
    assert.equal(backfilled.section_mode, 'full_5');
    assert.equal(backfilled.entitlement.unlocked_sections, 5);
    assert.equal(backfilled.entitlement.has_locked_sections, false);
    assert.equal(backfilled.entitlement.unlock_cta_label, null);
    assert.equal(backfilled.report!.sections[2].is_locked, false);
    assert.equal(backfilled.report!.sections[3].is_locked, false);
    assert.equal(backfilled.report!.sections[3].blocks.length, 2);
    assert.equal(backfilled.report!.sections[4].is_locked, false);
    assert.equal(backfilled.report!.sections[4].blocks.length, 2);

    const aiCallsAfterBackfill = reportAiCalls;

    // Bilingual rendition on POST locale='en' -> renders once via content_renditions, cached on GET
    const enResolved = await service.resolveSynastryReport(USER_ID, {
      partner_profile_id: PARTNER_1_ID,
      context: 'crush',
      locale: 'en',
    });
    assert.equal(enResolved.status, 'ready');
    assert.equal(enResolved.content_locale, 'en');
    assert.equal(enResolved.source_locale, 'zh-Hans');
    assert.equal(reportAiCalls, aiCallsAfterBackfill, 'Rendition must not regenerate parent report');
    assert.equal(reportRenderCalls, 1);

    const enPolled = await service.getSynastryReport(USER_ID, {
      generation_id: backfilled.artifact_id!,
      locale: 'en',
    });
    assert.equal(enPolled.content_locale, 'en');
    assert.equal(reportRenderCalls, 1, 'Cached rendition must be served without extra render');
  });

  // 6. Report busy -> 429 RATE_LIMITED
  await run('busy report claim returns 429 RATE_LIMITED', async () => {
    forceBusyReport = true;
    try {
      await assert.rejects(
        () => service.resolveSynastryReport(USER_ID, { partner_profile_id: PARTNER_2_ID, context: 'dating' }),
        (err: unknown) => err instanceof SynastryRateLimitError && err.statusCode === 429,
      );
    } finally {
      forceBusyReport = false;
    }
  });

  // 7. Monthly resolve, cache hit, GET read-only, bilingual rendition, 2nd partner gate
  await run('monthly resolve, cache hit, read-only GET, and bilingual rendition work end-to-end', async () => {
    isMemberFlag = false;
    // 2nd partner (never had ready report) -> 403 MEMBERSHIP_REQUIRED
    await assert.rejects(
      () => service.resolveSynastryMonthly(USER_ID, { partner_profile_id: PARTNER_2_ID, context: 'crush' }),
      (err: unknown) => err instanceof SynastryMembershipRequiredError && err.statusCode === 403,
    );

    const beforeGet = await service.getSynastryMonthly(USER_ID, {
      partner_profile_id: PARTNER_1_ID,
      context: 'crush',
      liuyue_key: '2026-庚子',
    });
    assert.equal(beforeGet.status, 'pending');
    assert.equal(monthlyAiCalls, 0);

    const resolved = await service.resolveSynastryMonthly(USER_ID, {
      partner_profile_id: PARTNER_1_ID,
      context: 'crush',
      liuyue_key: '2026-庚子',
    });
    assert.equal(resolved.status, 'ready');
    assert.equal(resolved.liuyue_key, '2026-庚子');
    assert.equal(resolved.monthly?.heating_window.display_label, '12.14 后');
    assert.equal(monthlyAiCalls, 1);

    // Repeat POST hits cache (0 extra AI calls)
    const cached = await service.resolveSynastryMonthly(USER_ID, {
      partner_profile_id: PARTNER_1_ID,
      context: 'crush',
      liuyue_key: '2026-庚子',
    });
    assert.equal(cached.artifact_id, resolved.artifact_id);
    assert.equal(monthlyAiCalls, 1);

    // English rendition via content_renditions
    const enMonthly = await service.resolveSynastryMonthly(USER_ID, {
      partner_profile_id: PARTNER_1_ID,
      context: 'crush',
      liuyue_key: '2026-庚子',
      locale: 'en',
    });
    assert.equal(enMonthly.content_locale, 'en');
    assert.equal(enMonthly.source_locale, 'zh-Hans');
    assert.equal(monthlyRenderCalls, 1);
  });

  // 8. Follow-ups: 0 free follow-ups (403 + credit_offer), member idempotency, conflict 409, retry_wait, memory & list
  await run('follow-ups enforce 0 free quota, idempotency, conflict 409, retry_wait, and member memory', async () => {
    isMemberFlag = false;

    // Free user follow-up -> 403 MEMBERSHIP_REQUIRED + credit_offer
    await assert.rejects(
      () => service.createSynastryFollowUp(USER_ID, {
        partner_profile_id: PARTNER_1_ID,
        context: 'crush',
        client_request_id: REQ_ID_1,
        question: '这周适合主动约林见面吗？',
        suggested_index: 0,
      }),
      (err: unknown) =>
        err instanceof SynastryMembershipRequiredError
        && err.statusCode === 403
        && err.gateReason === 'SYNASTRY_FOLLOW_UP_LIMIT_REACHED'
        && Boolean(err.creditOffer),
    );

    // Member 1st follow-up fails on AI timeout -> 503 retry_wait
    isMemberFlag = true;
    failNextFollowUpAi = true;
    await assert.rejects(
      () => service.createSynastryFollowUp(USER_ID, {
        partner_profile_id: PARTNER_1_ID,
        context: 'crush',
        client_request_id: REQ_ID_1,
        question: '这周适合主动约林见面吗？',
        suggested_index: 0,
      }),
      (err: unknown) => err instanceof SynastryUnavailableError && err.statusCode === 503 && err.retryable,
    );

    // Same client_request_id with DIFFERENT question -> 409 IDEMPOTENCY_CONFLICT!
    await assert.rejects(
      () => service.createSynastryFollowUp(USER_ID, {
        partner_profile_id: PARTNER_1_ID,
        context: 'crush',
        client_request_id: REQ_ID_1,
        question: '完全不同的另一个问题？',
      }),
      (err: unknown) => err instanceof SynastryIdempotencyConflictError && err.statusCode === 409,
    );

    // Advance past cooldown & retry same client_request_id -> succeeds!
    currentNow = new Date(currentNow.getTime() + 20_000);
    const firstReady = await service.createSynastryFollowUp(USER_ID, {
      partner_profile_id: PARTNER_1_ID,
      context: 'crush',
      client_request_id: REQ_ID_1,
      question: '这周适合主动约林见面吗？',
      suggested_index: 0,
    });
    assert.equal(firstReady.status, 'ready');
    assert.ok(firstReady.follow_up);
    assert.ok(lastFollowUpPromptInput?.reportSummary, 'Follow-up AI must receive linked report summary');

    // Replaying exact same client_request_id returns cached READY with 0 extra AI calls!
    const aiBeforeReplay = followUpAiCalls;
    const replayed = await service.createSynastryFollowUp(USER_ID, {
      partner_profile_id: PARTNER_1_ID,
      context: 'crush',
      client_request_id: REQ_ID_1,
      question: '这周适合主动约林见面吗？',
      suggested_index: 0,
    });
    assert.equal(replayed.status, 'ready');
    assert.equal(replayed.follow_up?.follow_up_id, firstReady.follow_up?.follow_up_id);
    assert.equal(followUpAiCalls, aiBeforeReplay);

    // 2nd member question receives prior follow-up memory!
    currentNow = new Date(currentNow.getTime() + 5_000);
    const secondReady = await service.createSynastryFollowUp(USER_ID, {
      partner_profile_id: PARTNER_1_ID,
      context: 'crush',
      client_request_id: REQ_ID_2,
      question: '见面时聊什么话题最轻松？',
      parent_follow_up_id: firstReady.follow_up!.follow_up_id,
    });
    assert.equal(secondReady.status, 'ready');
    assert.equal(secondReady.follow_up_quota.is_unlimited, true);
    assert.equal(lastFollowUpPromptInput?.priorFollowUps?.length, 1);
    assert.equal(lastFollowUpPromptInput?.priorFollowUps?.[0].question, '这周适合主动约林见面吗？');

    // Dual-mode GET: poll single + chronological thread list (even after membership expires!)
    isMemberFlag = false;
    const polled = await service.pollSynastryFollowUp(USER_ID, {
      generation_id: secondReady.generation_id,
    });
    assert.equal(polled.status, 'ready');
    assert.equal(polled.follow_up?.follow_up_id, secondReady.follow_up?.follow_up_id);

    const thread = await service.listSynastryFollowUps(USER_ID, {
      partner_profile_id: PARTNER_1_ID,
      context: 'crush',
    });
    assert.equal(thread.pair_key, `${SELF_PROFILE_ID}:${PARTNER_1_ID}`);
    assert.equal(thread.items.length, 2);
    assert.equal(thread.items[0].follow_up_id, firstReady.follow_up?.follow_up_id);
    assert.equal(thread.items[1].follow_up_id, secondReady.follow_up?.follow_up_id);

    // Member monthly rate limit -> 429 RATE_LIMITED + credit_offer
    isMemberFlag = true;
    forceRateLimitedFollowUp = true;
    try {
      await assert.rejects(
        () => service.createSynastryFollowUp(USER_ID, {
          partner_profile_id: PARTNER_1_ID,
          context: 'crush',
          client_request_id: REQ_ID_3,
          question: '今天还能继续追问吗？',
        }),
        (err: unknown) => err instanceof SynastryRateLimitError && err.statusCode === 429 && Boolean(err.creditOffer),
      );
    } finally {
      forceRateLimitedFollowUp = false;
    }
  });

  // 9. Regression: expired-member 2nd-partner READY readback keeps sections 4-5 unlocked,
  //    while free 1st-partner still strips sections 4-5; secondary markRetryWait error never masks 503.
  await run('expired-member 2nd-partner READY readback preserves all 5 sections while free 1st-partner stays gated', async () => {
    // Generate partner 2 report while active member
    isMemberFlag = true;
    const memberPartner2 = await service.resolveSynastryReport(USER_ID, {
      partner_profile_id: PARTNER_2_ID,
      context: 'marriage',
    });
    assert.equal(memberPartner2.status, 'ready');
    assert.equal(memberPartner2.entitlement.partner_slot_index, 2);
    assert.equal(memberPartner2.entitlement.is_free_partner_slot, false);
    assert.equal(memberPartner2.entitlement.unlocked_sections, 5);

    // Expire membership -> reading back partner 2's READY report (POST & GET) keeps all 5 sections unlocked!
    isMemberFlag = false;
    const expiredPostReadback = await service.resolveSynastryReport(USER_ID, {
      partner_profile_id: PARTNER_2_ID,
      context: 'marriage',
    });
    assert.equal(expiredPostReadback.status, 'ready');
    assert.equal(expiredPostReadback.entitlement.is_free_partner_slot, false);
    assert.equal(expiredPostReadback.entitlement.unlocked_sections, 5);
    assert.equal(expiredPostReadback.entitlement.has_locked_sections, false);
    assert.equal(expiredPostReadback.report!.sections[3].is_locked, false);
    assert.equal(expiredPostReadback.report!.sections[3].blocks.length, 2);
    assert.equal(expiredPostReadback.report!.sections[4].is_locked, false);
    assert.equal(expiredPostReadback.report!.sections[4].blocks.length, 2);

    const expiredGetReadback = await service.getSynastryReport(USER_ID, {
      partner_profile_id: PARTNER_2_ID,
      context: 'marriage',
    });
    assert.equal(expiredGetReadback.status, 'ready');
    assert.equal(expiredGetReadback.entitlement.unlocked_sections, 5);
    assert.equal(expiredGetReadback.report!.sections[4].blocks.length, 2);

    // Meanwhile, 1st-partner (free slot) under expired/free access STILL strips sections 4-5!
    const freePartner1Get = await service.getSynastryReport(USER_ID, {
      partner_profile_id: PARTNER_1_ID,
      context: 'crush',
    });
    assert.equal(freePartner1Get.status, 'ready');
    assert.equal(freePartner1Get.entitlement.is_free_partner_slot, true);
    assert.equal(freePartner1Get.entitlement.unlocked_sections, 3);
    assert.equal(freePartner1Get.entitlement.has_locked_sections, true);
    assert.equal(freePartner1Get.report!.sections[3].is_locked, true);
    assert.deepEqual(freePartner1Get.report!.sections[3].blocks, []);
    assert.equal(freePartner1Get.report!.sections[4].is_locked, true);
    assert.deepEqual(freePartner1Get.report!.sections[4].blocks, []);

    // Slot 1 originally unlocked WHILE an active paying member (`first_unlocked_as_member = true`)
    // MUST preserve all 5 sections after membership expires!
    const MEMBER_FIRST_USER = '11111111-1111-4111-8111-111111111177';
    const memberOwner = await makeProfile({
      id: '22222222-2222-4222-8222-222222222277',
      ownerUserId: MEMBER_FIRST_USER,
      isOwner: true,
      name: '会员首绑我',
      gender: Gender.MALE,
      year: 1995,
      month: 11,
      day: 18,
      hour: 20,
      minute: 0,
    });
    const memberFirstPartner = await makeProfile({
      id: '33333333-3333-4333-8333-333333333377',
      ownerUserId: MEMBER_FIRST_USER,
      isOwner: false,
      name: '会员首绑伴侣',
      gender: Gender.FEMALE,
      year: 1997,
      month: 6,
      day: 14,
      hour: 9,
      minute: 0,
    });
    allProfiles.set(memberOwner.id, memberOwner);
    allProfiles.set(memberFirstPartner.id, memberFirstPartner);

    isMemberFlag = true;
    const slot1PaidReport = await service.resolveSynastryReport(MEMBER_FIRST_USER, {
      partner_profile_id: memberFirstPartner.id,
      context: 'dating',
    });
    assert.equal(slot1PaidReport.entitlement.partner_slot_index, 1);
    assert.equal(slot1PaidReport.entitlement.is_free_partner_slot, true);
    assert.equal(slot1PaidReport.entitlement.unlocked_sections, 5);
    const savedSlot1 = await store.repository.findPartnerSlot(MEMBER_FIRST_USER, memberFirstPartner.id);
    assert.equal(savedSlot1?.first_unlocked_as_member, true);

    isMemberFlag = false;
    const slot1AfterExpiryPost = await service.resolveSynastryReport(MEMBER_FIRST_USER, {
      partner_profile_id: memberFirstPartner.id,
      context: 'dating',
    });
    assert.equal(slot1AfterExpiryPost.entitlement.unlocked_sections, 5);
    assert.equal(slot1AfterExpiryPost.entitlement.has_locked_sections, false);
    assert.equal(slot1AfterExpiryPost.report!.sections[3].is_locked, false);
    assert.equal(slot1AfterExpiryPost.report!.sections[4].blocks.length, 2);

    const slot1AfterExpiryGet = await service.getSynastryReport(MEMBER_FIRST_USER, {
      partner_profile_id: memberFirstPartner.id,
      context: 'dating',
    });
    assert.equal(slot1AfterExpiryGet.entitlement.unlocked_sections, 5);
    assert.equal(slot1AfterExpiryGet.entitlement.has_locked_sections, false);
    assert.equal(slot1AfterExpiryGet.report!.sections[4].is_locked, false);
    assert.equal(slot1AfterExpiryGet.report!.sections[4].blocks.length, 2);
  });

  await run('secondary markReportRetryWait DB failure never masks 503 SYNASTRY_UNAVAILABLE', async () => {
    isMemberFlag = true;
    const throwingService = createSynastryService({
      repository: {
        ...store.repository,
        markReportRetryWait: async () => {
          throw new Error('transient secondary DB disconnect');
        },
      },
      renditions: store.renditions,
      findOwnedProfileById: async (userId, profileId) => {
        const p = allProfiles.get(profileId);
        return p && p.owner_user_id === userId && !p.deleted_at ? p : null;
      },
      findOwnerProfile: async () => selfProfile,
      getAccess: async () => makeAccess(true),
      allowSandbox: () => false,
      now: () => currentNow,
      generationEnabled: () => true,
      generateReport: async () => {
        throw new AiProviderError('timeout', 'OpenRouter upstream timeout', true, 504);
      },
    });

    await assert.rejects(
      () => throwingService.resolveSynastryReport(USER_ID, {
        partner_profile_id: PARTNER_2_ID,
        context: 'close_friend',
      }),
      (err: unknown) =>
        err instanceof SynastryUnavailableError
        && err.statusCode === 503
        && err.retryable === true,
    );
  });

  console.log('\nAll synastryService tests passed!');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
