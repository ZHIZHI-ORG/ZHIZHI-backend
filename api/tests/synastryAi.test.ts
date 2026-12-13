import assert from 'node:assert/strict';

import {
  SYNASTRY_ENGINE_VERSION,
  SYNASTRY_FOLLOWUP_SCHEMA_VERSION,
  SYNASTRY_MONTHLY_SCHEMA_VERSION,
  SYNASTRY_REPORT_SCHEMA_VERSION,
  type SynastryContext,
  type SynastryFactsAST,
} from '../src/models/Synastry';
import {
  AiProviderError,
  type AiTransport,
  type AiTransportRequest,
} from '../src/utils/openRouterClient';
import {
  assertNaturalSubtitle,
  assertNoFrontLoadedJargonDump,
  generateSynastryFollowUpWithAi,
  generateSynastryMonthlyWithAi,
  generateSynastryReportWithAi,
  projectSynastryReportForEntitlement,
  renderSynastryFollowUpWithAi,
  renderSynastryMonthlyWithAi,
  renderSynastryReportWithAi,
  resolveHighlightPhrase,
  summarizeSynastryReportForFollowUp,
  SYNASTRY_FOLLOWUP_PROMPT_VERSION,
  SYNASTRY_MONTHLY_PROMPT_VERSION,
  SYNASTRY_RENDITION_PROMPT_VERSION,
  SYNASTRY_REPORT_PROMPT_EN_VERSION,
  SYNASTRY_REPORT_PROMPT_VERSION,
  SynastryValidationError,
  validateSynastryFollowUpOutput,
  validateSynastryMonthlyOutput,
  validateSynastryReportOutput,
} from '../src/utils/synastryAi';

// ============================================================
// Deterministic Test Fixtures
// ============================================================

function makeAst(overrides: {
  context?: SynastryContext;
  locale?: 'zh-Hans' | 'en';
  selfHourPrecision?: 'known' | 'unknown';
  partnerHourPrecision?: 'known' | 'unknown';
  hasYangRen?: boolean;
} = {}): SynastryFactsAST {
  const selfPrec = overrides.selfHourPrecision ?? 'known';
  const partnerPrec = overrides.partnerHourPrecision ?? 'unknown';
  const mode =
    selfPrec === 'known' && partnerPrec === 'known'
      ? 'full_8_pillar'
      : selfPrec === 'unknown' && partnerPrec === 'unknown'
        ? 'six_pillar_both_unknown'
        : 'mixed_7_pillar';
  const context = overrides.context ?? 'crush';
  const locale = overrides.locale ?? 'zh-Hans';
  const hasYangRen = overrides.hasYangRen ?? false;

  return {
    engine_version: SYNASTRY_ENGINE_VERSION,
    pair_key: '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222',
    input_hash: 'a'.repeat(64),
    context,
    locale,
    self_name: locale === 'en' ? 'Alex' : '周屿',
    partner_name: locale === 'en' ? 'Lin' : '林',
    precision_disclosure: {
      mode,
      self_hour_precision: selfPrec,
      partner_hour_precision: partnerPrec,
      badge_text_zh: mode === 'full_8_pillar' ? '四柱完整' : '时辰未填 · 按三柱推演',
      badge_text_en: mode === 'full_8_pillar' ? 'Full 4-Pillar' : 'Birth hour omitted · 3-Pillar analysis',
      affected_areas_zh: mode === 'full_8_pillar' ? [] : ['时柱未计入'],
      affected_areas_en: mode === 'full_8_pillar' ? [] : ['Hour Pillar omitted'],
    },
    ziping: {
      self_profile: {
        day_master: '丁',
        day_master_element: '火',
        hour_precision: selfPrec,
        observed_pillars: selfPrec === 'known' ? ['year', 'month', 'day', 'hour'] : ['year', 'month', 'day'],
        wuxing_percent: { 木: 7, 火: 17, 土: 23, 金: 20, 水: 33 },
        day_master_strength_score: -28,
        day_master_strength_band: 'weak',
        day_master_strength_label: '偏弱',
        pattern_type: 'regular',
        pattern_name: '正官格',
        pattern_name_en: 'Direct Officer Frame',
        pattern_confidence: 'high',
        favorable_elements: ['木', '火'],
        auxiliary_savior_element: '木',
        unfavorable_elements: ['水', '金'],
        main_qi_roots: ['水', '土'],
        all_roots: ['水', '土', '火'],
        visible_stems: ['丙', '己', '丁', '庚'],
        month_branch: '亥',
      },
      partner_profile: {
        day_master: '壬',
        day_master_element: '水',
        hour_precision: partnerPrec,
        observed_pillars: partnerPrec === 'known' ? ['year', 'month', 'day', 'hour'] : ['year', 'month', 'day'],
        wuxing_percent: { 木: 33, 火: 31, 土: 18, 金: 10, 水: 8 },
        day_master_strength_score: 12,
        day_master_strength_band: 'balanced',
        day_master_strength_label: '中和',
        pattern_type: 'regular',
        pattern_name: '食神格',
        pattern_name_en: 'Measured Output Frame',
        pattern_confidence: partnerPrec === 'unknown' ? 'tentative' : 'high',
        favorable_elements: ['金', '水'],
        auxiliary_savior_element: '金',
        unfavorable_elements: ['土', '火'],
        main_qi_roots: ['木', '水', '火'],
        all_roots: ['木', '水', '火'],
        visible_stems: ['戊', '甲', '壬'],
        month_branch: '子',
      },
      self_to_partner: {
        supply_score: 48,
        burden_score: 10,
        net_score: 38,
        supplied_favorable_elements: ['金', '水'],
        burdened_unfavorable_elements: [],
        pattern_rescue: false,
        pattern_rescue_element: null,
        pattern_rescue_note_zh: null,
        pattern_rescue_note_en: null,
        pattern_damage: false,
        pattern_damage_note_zh: null,
        pattern_damage_note_en: null,
      },
      partner_to_self: {
        supply_score: 64,
        burden_score: 6,
        net_score: 58,
        supplied_favorable_elements: ['木', '火'],
        burdened_unfavorable_elements: [],
        pattern_rescue: true,
        pattern_rescue_element: '木',
        pattern_rescue_note_zh: '对方木气疏通官印',
        pattern_rescue_note_en: 'Partner brings stabilizing Wood support',
        pattern_damage: false,
        pattern_damage_note_zh: null,
        pattern_damage_note_en: null,
      },
      mutual_nourishment_balance: 48,
      asymmetry: -20,
      day_master_interaction: {
        self_stem: '丁',
        partner_stem: '壬',
        is_five_combination: true,
        combination_element: '木',
        combination_label: '丁壬合木',
        relation_type: 'affectionate_bind',
        competing_combine: false,
        competing_direction: 'none',
        self_stem_total_count: 1,
        partner_stem_total_count: 1,
        direction_summary_zh: '丁壬五合有情相牵',
        direction_summary_en: 'Ding-Ren affectionate stem pairing',
      },
      self_as_taiji: {
        observer_day_master: '丁',
        target_day_master: '壬',
        target_dm_as_observer_tengod: '正官',
        target_dm_as_observer_tengod_en: 'Direct Officer',
        target_pillars_in_observer_view: [],
        top_projected_roles: [
          {
            ten_god: '正官',
            ten_god_en: 'Direct Officer',
            weight: 1.0,
            theme_zh: '笃定感与归属诉求',
            theme_en: 'steadiness and clarity',
          },
        ],
      },
      partner_as_taiji: {
        observer_day_master: '壬',
        target_day_master: '丁',
        target_dm_as_observer_tengod: '正财',
        target_dm_as_observer_tengod_en: 'Direct Wealth',
        target_pillars_in_observer_view: [],
        top_projected_roles: [
          {
            ten_god: '正财',
            ten_god_en: 'Direct Wealth',
            weight: 1.0,
            theme_zh: '温暖陪伴与舒展感',
            theme_en: 'warm companionship',
          },
        ],
      },
    },
    tiaohou: {
      self_climate: { thermal: -5.2, moisture: 4.1, distance: 6.6, label_zh: '初冬寒湿', label_en: 'Cool & damp' },
      partner_climate: { thermal: 2.8, moisture: -1.4, distance: 3.1, label_zh: '微暖舒展', label_en: 'Warm & dry' },
      combined_climate: { thermal: -1.2, moisture: 1.35, distance: 1.8, label_zh: '寒暖相调', label_en: 'Balanced warmth' },
      delta_distance: 3.05,
      self_need: { day_master: '丁', month_branch: '亥', primary_stems: ['甲'], secondary_stems: ['庚'], climate_note_zh: '冬丁喜甲引火', climate_note_en: 'Winter Yin Fire welcomes Yang Wood' },
      partner_need: { day_master: '壬', month_branch: '子', primary_stems: ['丙'], secondary_stems: ['戊'], climate_note_zh: '冬壬喜丙暖水', climate_note_en: 'Winter Yang Water welcomes Yang Fire' },
      partner_delivers_self_tiaohou: true,
      partner_delivered_stems: ['甲'],
      self_delivers_partner_tiaohou: true,
      self_delivered_stems: ['丙'],
      exact_delivery_count: 2,
      climate_effect: 'mutually_balancing',
      climate_amplification_warning: false,
      tiaohou_rescue_score: 88,
    },
    mangpai: {
      normalization_factor: 1.155,
      active_pair_count: 12,
      relations: [
        {
          id: 'ding-ren-combine-2-2',
          relation_type: 'stem_five_combination',
          kind: 'harmony',
          self_pillar: 'day',
          partner_pillar: 'day',
          self_pillar_index: 2,
          partner_pillar_index: 2,
          self_char: '丁',
          partner_char: '壬',
          char_layer: 'stem',
          label_zh: '丁壬合木',
          label_en: 'Ding-Ren Stem Pairing',
          subtitle_zh: '磁力吸引',
          subtitle_en: 'Natural Pull',
          base_intensity: 0.9,
          pair_weight: 1.3,
          priority_score: 0.94,
        },
        {
          id: 'zi-wu-clash-0-2',
          relation_type: 'branch_six_clash',
          kind: 'tension',
          self_pillar: 'year',
          partner_pillar: 'day',
          self_pillar_index: 0,
          partner_pillar_index: 2,
          self_char: '子',
          partner_char: '午',
          char_layer: 'branch',
          label_zh: '子午相冲',
          label_en: 'Zi-Wu Branch Clash',
          subtitle_zh: '情绪节奏差',
          subtitle_en: 'Pacing Gap',
          base_intensity: 0.88,
          pair_weight: 0.71,
          priority_score: 0.89,
        },
      ],
      has_heaven_earth_harmony: false,
      has_day_heaven_earth_harmony: false,
      has_day_day_clash: false,
      has_day_day_heaven_earth_clash: false,
      storage_dynamics: [],
      lu_interplay: {
        self_lu_branch: '午',
        partner_lu_branch: '亥',
        partner_carries_self_lu: true,
        self_carries_partner_lu: true,
        partner_clashes_self_lu: false,
        self_clashes_partner_lu: false,
        notes_zh: ['双方日支互坐彼此禄神，日常照顾与现实托底强'],
        notes_en: ['Mutual grounded comfort in everyday support'],
      },
      yangren_interplay: {
        self_yang_ren_branch: null,
        partner_yang_ren_branch: hasYangRen ? '子' : null,
        self_jie_cai_peak_branch: '巳',
        partner_jie_cai_peak_branch: null,
        blade_tames_killing: false,
        blade_clashed: false,
        notes_zh: [],
        notes_en: [],
      },
      xunkong_interplay: {
        self_day_xunkong: ['午', '未'],
        partner_day_xunkong: ['申', '酉'],
        void_filled: [
          { filled_owner: 'self', filler_owner: 'partner', filler_pillar: 'day', branch: '午' },
        ],
        void_activated: [],
      },
    },
    ditiansui: {
      self_strength_band: 'weak',
      partner_strength_band: 'balanced',
      body_strength_dynamics: 'steady_balanced',
      combined_wuxing_percent: { 木: 20, 火: 24, 土: 20.5, 金: 15, 水: 20.5 },
      longest_flow_chain: 5,
      entropy_score: 91,
      muddiness_flags: [],
      muddiness_penalty: 0,
      circulation_index: 87,
      two_qi_battles: [
        {
          clashing_elements: ['水', '火'],
          mediator_element: '木',
          mediator_element_key: 'wood',
          in_chart_holder: 'partner',
          trigger_source: 'core_palace_clash',
          behavioral_mapping_zh: '具体共同体验、散步出行、看展学习，把抽象情绪转为一起做件小事',
          behavioral_mapping_en: 'Shared tactile activities like walking, exhibitions, or cooking together',
        },
      ],
      primary_mediator: {
        clashing_elements: ['水', '火'],
        mediator_element: '木',
        mediator_element_key: 'wood',
        in_chart_holder: 'partner',
        trigger_source: 'core_palace_clash',
        behavioral_mapping_zh: '具体共同体验、散步出行、看展学习，把抽象情绪转为一起做件小事',
        behavioral_mapping_en: 'Shared tactile activities like walking, exhibitions, or cooking together',
      },
    },
    timing: {
      ten_year_sync: {
        start_year: 2026,
        end_year: 2035,
        self_dayun_boundary_approx: selfPrec === 'unknown',
        partner_dayun_boundary_approx: partnerPrec === 'unknown',
        years: [],
        mutual_upswing_count: 4,
        complementary_relay_count: 4,
        co_consolidation_count: 1,
        sync_summary_score: 6,
        summary_zh: '未来十年多为同频上行与错峰托底',
        summary_en: 'Strong upswing and alternating support over the next decade',
      },
      active_month_timing: {
        liuyue_key: '2026-庚子',
        bazi_year: 2026,
        reference_date: '2026-12-08',
        year_gan_zhi: '丙午',
        month_gan_zhi: '庚子',
        solar_term_start: { name: '大雪', date: '2026-12-07' },
        solar_term_end: { name: '小寒', date: '2027-01-05', inclusive_end_date: '2027-01-04' },
        display_title_zh: '当期流月引动 · 2026年12月 庚子月',
        display_title_en: 'Active Monthly Rhythm · Dec 2026 Geng-Zi',
        solar_range_label_zh: '12.07 大雪 — 01.04',
        solar_range_label_en: 'Dec 7 — Jan 4',
        self_month_state: {
          month_stem_ten_god: '正财',
          month_branch_ten_god: '七杀',
          clashes_day_branch: false,
          combines_day_branch: false,
          clashes_month_branch: false,
          combines_month_branch: false,
          climate_shift: 'cooling',
          state_code: 'eager_intense',
          tag_zh: '情绪偏急',
          tag_en: 'Eager for clarity',
          body_zh: '心里装不住事，很想尽快确认态度',
          body_en: 'Keen to get a clear answer quickly',
          evidence: ['子月水旺'],
        },
        partner_month_state: {
          month_stem_ten_god: '偏印',
          month_branch_ten_god: '劫财',
          clashes_day_branch: true,
          combines_day_branch: false,
          clashes_month_branch: false,
          combines_month_branch: false,
          climate_shift: 'cooling',
          state_code: 'cautious_guarded',
          tag_zh: '慢热防备',
          tag_en: 'Slow & guarded',
          body_zh: '近期精力分散，遇直球追问会先观望',
          body_en: 'Energy is split and direct pressure triggers a pause',
          evidence: ['子午相冲'],
        },
        couple_month_trigger: 're_triggers_natal_clash',
        couple_month_trigger_note_zh: '庚子月重引子午节奏差',
        couple_month_trigger_note_en: 'This month amplifies the pacing gap',
        heating_window_zh: {
          start_date: '2026-12-14',
          end_date: '2026-12-17',
          display_label: '12.14 后',
          peak_day_gan_zhi: '甲寅',
          trigger_reason: '木气通关化解水火错拍',
        },
        heating_window_en: {
          start_date: '2026-12-14',
          end_date: '2026-12-17',
          display_label: 'After Dec 14',
          peak_day_gan_zhi: 'Jia-Yin',
          trigger_reason: 'Wood mediation softens pacing friction',
        },
        caution_dates_zh: [
          {
            solar_date: '2026-12-10',
            display_date: '12.10',
            day_gan_zhi: '庚午',
            reason: '忌情绪上头逼表态',
          },
        ],
        caution_dates_en: [
          {
            solar_date: '2026-12-10',
            display_date: 'Dec 10',
            day_gan_zhi: 'Geng-Wu',
            reason: 'Avoid pressing for an immediate verdict',
          },
        ],
        action_banner_zh: '上半月轻松聊日常 · 12.14 后见面更易升温',
        action_banner_en: 'Keep early chats light · Meeting After Dec 14 warms up naturally',
        detail_note_zh: '把确认关系的话留到 12.14 之后面对面自然聊开。',
        detail_note_en: 'Save defining talks until After Dec 14 in person.',
      },
    },
    shensha_nayin: {
      year_nayin: {
        self_nayin: '涧下水',
        partner_nayin: '城头土',
        self_element: '水',
        partner_element: '土',
        relation: 'control',
        score_delta: -1,
        note_zh: '家境节奏各有章法',
        note_en: 'Distinct background rhythms',
      },
      day_nayin: {
        self_nayin: '屋上土',
        partner_nayin: '杨柳木',
        self_element: '土',
        partner_element: '木',
        relation: 'special_harmony',
        score_delta: 1,
        note_zh: '相处日久更见默契',
        note_en: 'Everyday harmony grows steadily',
      },
      nayin_total_delta: 0,
      matches: [
        {
          code: 'mutual_tianyi_guiren',
          label_zh: '互为天乙贵人',
          label_en: 'Mutual Nobleman Support',
          direction: 'mutual',
          raw_delta: 4,
          dimension: 'long_term_complement',
          evidence: '互见贵人',
        },
      ],
      dimension_deltas: {
        destiny_attraction: 2,
        mental_synergy: 1,
        emotional_tempo: 0,
        long_term_complement: 4,
      },
    },
    scores: {
      overall_score: 86,
      tier_label: locale === 'en' ? 'High Harmony' : '上等合盘',
      dimensions: [
        { key: 'destiny_attraction', label: locale === 'en' ? 'Chemistry' : '宿命吸引', score: 92 },
        { key: 'mental_synergy', label: locale === 'en' ? 'Synergy' : '精神默契', score: 88 },
        { key: 'emotional_tempo', label: locale === 'en' ? 'Tempo' : '情绪步频', score: 68 },
        { key: 'long_term_complement', label: locale === 'en' ? 'Long-Term' : '长久互补', score: 86 },
      ],
    },
    score_breakdown: {
      destiny_attraction: { base: 58 },
      mental_synergy: { base: 56 },
      emotional_tempo: { base: 70 },
      long_term_complement: { base: 54 },
    },
  };
}

interface RawTestReport {
  overall_summary: string;
  sections: Array<{
    key: string;
    quiet_note: string;
    blocks: Array<{
      subtitle: string;
      paragraph: string;
      highlight_phrase: string | null;
    }>;
  }>;
  suggested_questions: [string, string];
}

function makeValidReportRawZh(): RawTestReport {
  const b1 =
    '你们不是那种需要靠刻意找话题来维持热度的关系。盘面里的「丁壬相合」让你们很早就自带熟悉感，哪怕只是随口吐槽一句日常、发张路边偶遇的照片，对方也能很快接住你的梗。你在林面前很少需要端着，林也觉得和你相处比应付别人轻松得多。';
  const b2 =
    '真正把你们拉近的，往往不是什么轰轰烈烈的浪漫桥段，而是细节里那种“原来你也懂我”的偏爱。你容易被林骨子里的笃定与松弛吸引，而林最吃你不动声色的细腻照顾，只要聊起彼此的生活习惯和审美偏好，两个人不知不觉就会聊到深夜。';
  const b3 =
    '你对关系里的温度变化实在太敏感了。只要林隔了一两天没怎么主动找你，或者回消息突然变得比平时简短，你心里就会开始打鼓，忍不住先找个话题去试探一下；发完之后又容易在夜里暗暗较劲，觉得是不是只有自己在这段关系里更上头。';
  const b4 =
    '其实把视角换到林那边看，答案会轻松很多。林在面对自己真正在意的人时，反而会进入一种反复权衡的谨慎状态，尤其是手头事情一多就习惯先静音消化。林不是冷淡也不是在吊着你，而是太怕关系失控，需要一点缓冲把心绪理顺。';
  const b5 =
    '想在这段关系里真正握住主动权，最怕的就是顺着焦虑去连环追问。当你把注意力轻轻收回到自己的节奏里，照常分享有趣的小事而不急着索要答案，林反而会明显感到自在，过不了几天就会主动来找你续上话题，而且态度比以前更踏实。';
  const b6 =
    '比起每天在微信上早安晚安地干聊，你们把见面落到具体体验上时，默契感会一下子拉满。无论是周末一起去逛个小展、找家新开的馆子吃顿热乎饭，还是下班后并肩走一段路，只要置身于轻松的线下场景里，彼此的话匣子和笑点都会自然打开。';
  const b7 =
    '这段关系最容易冷场的死穴，往往出现在你情绪上头、想当场要一个明确说法的时候。越是在手机屏幕两端反复追问“你到底怎么想”，越会触发林的本能退缩和沉默防守，最后明明两颗心都在靠近，却硬生生被步频差卡出了委屈和隔阂。';
  const b8 =
    '把时间拉长看，你们其实是非常难得的彼此滋养型组合。你偏寒的底色很容易在忙碌里陷入内耗，而林身上自带的温和舒展刚好能把你的情绪托稳、把气场暖开；反过来你的细腻周全也能帮林把松散的想法落到实处，两个人待在一起越久越提气。';
  const b9 =
    '落到日常过日子与现实协作上，你们俩的分工几乎是天然错位的互补。一个擅长把控细节、守住底线和节奏，另一个擅长把僵硬的局面聊松、给足向前的生机。只要遇事别在情绪最紧绷的那几分钟硬杠，各自发挥所长时，很多难题都会迎刃而解。';
  const b10 =
    '遇上沟通错拍时，别执着于在聊天框里争一个逻辑输赢，最管用的化解办法其实非常朴素。约林出来散个步、喝杯热饮，或者先聊一件毫不沉重的日常小事，把紧绷的空气先松下来，等林卸下防备之后再顺口说出你的真实期待，效果会好上十倍。';
  const b11 =
    '往后几年的运势步调里，你们呈现出很可贵的同频上行与错峰托底。哪怕某一方在阶段性忙于工作或状态偏低时，另一方刚好有余力把生活气氛稳住，不至于两个人都陷在低气压里互相消耗。只要守住慢半拍的耐心，这段关系完全经得起细水长流。';

  return {
    overall_summary:
      '你们并不是露水情缘式的短暂上头，而是精神底色非常投契的一对。平时不用没话找话就能聊到一块去；只要跨过前期「一个急着确认、一个慢热防备」的步频时差，这段关系越往后走会越稳、越滋养彼此。',
    sections: [
      {
        key: 'destiny_attraction',
        quiet_note: '丁壬相合 · 精神同频',
        blocks: [
          {
            subtitle: '初见就没有陌生感',
            paragraph: b1,
            highlight_phrase: '你在林面前很少需要端着，林也觉得和你相处比应付别人轻松得多。',
          },
          {
            subtitle: '彼此眼里的独特滤镜',
            paragraph: b2,
            highlight_phrase: '你容易被林骨子里的笃定与松弛吸引，而林最吃你不动声色的细腻照顾',
          },
        ],
      },
      {
        key: 'dynamics_power',
        quiet_note: '太极翻转 · 节奏微差',
        blocks: [
          {
            subtitle: '为什么总觉得自己更上头？',
            paragraph: b3,
            highlight_phrase: '只要林隔了一两天没怎么主动找你，或者回消息突然变得比平时简短',
          },
          {
            subtitle: '林的“慢半拍”到底在想什么',
            paragraph: b4,
            highlight_phrase: '林不是冷淡也不是在吊着你，而是太怕关系失控，需要一点缓冲把心绪理顺。',
          },
          {
            subtitle: '真正能拿捏节奏的相处方式',
            paragraph: b5,
            highlight_phrase: '照常分享有趣的小事而不急着索要答案，林反而会明显感到自在',
          },
        ],
      },
      {
        key: 'sweet_and_landmines',
        quiet_note: '寅亥相合 · 子午错拍',
        blocks: [
          {
            subtitle: '最容易升温的时刻',
            paragraph: b6,
            highlight_phrase: '比起每天在微信上早安晚安地干聊，你们把见面落到具体体验上时',
          },
          {
            subtitle: '最容易冷场的死穴',
            paragraph: b7,
            highlight_phrase: '越是在手机屏幕两端反复追问“你到底怎么想”，越会触发林的本能退缩和沉默防守',
          },
        ],
      },
      {
        key: 'practical_complement',
        quiet_note: '木火暖寒 · 禄神互托',
        blocks: [
          {
            subtitle: '越待在一起越提气的能量账',
            paragraph: b8,
            highlight_phrase: '林身上自带的温和舒展刚好能把你的情绪托稳、把气场暖开',
          },
          {
            subtitle: '现实生活里的天然分工',
            paragraph: b9,
            highlight_phrase: '一个擅长把控细节、守住底线和节奏，另一个擅长把僵硬的局面聊松',
          },
        ],
      },
      {
        key: 'long_term_guidance',
        quiet_note: '木气通关 · 错峰托底',
        blocks: [
          {
            subtitle: '把情绪僵局聊松的小办法',
            paragraph: b10,
            highlight_phrase: '把紧绷的空气先松下来，等林卸下防备之后再顺口说出你的真实期待',
          },
          {
            subtitle: '未来几年的双人步调',
            paragraph: b11,
            highlight_phrase: '只要守住慢半拍的耐心，这段关系完全经得起细水长流。',
          },
        ],
      },
    ],
    suggested_questions: [
      '这周适合主动约林见面，还是先保持轻松联系？',
      '我总想确认关系，怎么聊不会触发林的退缩？',
    ],
  };
}

function makeValidReportRawEn() {
  const makeEnBlock = (subtitle: string, highlight: string, lead: string, tail: string) => ({
    subtitle,
    paragraph: `${lead} ${highlight} ${tail}`,
    highlight_phrase: highlight,
  });

  return {
    overall_summary:
      'You are not running on a short-lived spark that fades after a few exciting chats. Beneath the surface sits a remarkably natural mental wavelength that makes everyday conversation feel effortless; once you stop misreading each other’s response speed as lack of care, this bond grows warmer, steadier, and more nourishing over time.',
    sections: [
      {
        key: 'destiny_attraction',
        quiet_note: 'Stem Pairing · Natural Ease',
        blocks: [
          makeEnBlock(
            'Why it felt familiar right away',
            'You rarely have to perform around Lin, and Lin relaxes faster with you than with almost anyone else.',
            'From very early on, neither of you needed forced icebreakers or rehearsed charm to keep a conversation alive. Even a random photo from your commute or an offhand complaint about work lands effortlessly and turns into a warm exchange.',
            'That unspoken ease is why even quiet stretches never feel completely disconnected once you pick the thread back up.',
          ),
          makeEnBlock(
            'What quietly draws you to each other',
            'Lin is disarmed by your steady thoughtfulness, while you are drawn to Lin’s calm composure.',
            'What keeps your attention returning is rarely grand romance; it is the small moment when the other person remembers a preference you mentioned weeks ago.',
            'Sharing ordinary routines, taste in food, and weekend ideas builds intimacy far faster for the two of you than abstract promises ever could.',
          ),
        ],
      },
      {
        key: 'dynamics_power',
        quiet_note: 'Mutual Roles · Pacing Gap',
        blocks: [
          makeEnBlock(
            'Why you sometimes feel more invested',
            'You notice every shift in message warmth long before Lin realizes anything looked distant.',
            'Whenever replies slow down for a day or sound shorter than usual, your mind immediately starts scanning for clues and nudges you to send a small test message.',
            'Afterward you can end up second-guessing yourself late at night, wondering whether you care more than they do.',
          ),
          makeEnBlock(
            'What Lin’s slower replies actually mean',
            'Lin is neither cold nor stringing you along; they simply need breathing room to organize their feelings.',
            'When you flip the lens to Lin’s experience, a much gentler story appears. The more Lin genuinely values someone, the more carefully they pause before making a promise during busy weeks.',
            'Quiet time is how Lin resets rather than a signal that they are pulling away from you.',
          ),
          makeEnBlock(
            'How to hold the pace with ease',
            'When you stay grounded in your own week without pressing for an answer, Lin naturally steps closer.',
            'Chasing certainty over text usually creates the exact hesitation you are trying to avoid. Keeping your messages light, specific, and unhurried lowers the pressure immediately.',
            'Give Lin a beat of room and you will notice them initiating more warmly and consistently on their own.',
          ),
        ],
      },
      {
        key: 'sweet_and_landmines',
        quiet_note: 'Shared Ease · Pacing Clash',
        blocks: [
          makeEnBlock(
            'Moments when the spark peaks naturally',
            'In-person plans built around a simple shared activity open you both up far more than daily small talk.',
            'Instead of trading repetitive good-morning texts all week, invite Lin to a quiet gallery, a neighborhood dinner, or an easy evening walk where the atmosphere does half the talking.',
            'Side-by-side experiences turn your natural affinity into unmistakable warmth within minutes.',
          ),
          makeEnBlock(
            'The quickest way a warm chat stalls',
            'Pushing for an immediate verdict over text is the single trigger most likely to make Lin shut down.',
            'Tension almost always flares when anxiety peaks and you ask pointed questions demanding instant clarity while both of you are tired behind screens.',
            'What feels like honest urgency to you registers as sudden pressure to Lin, turning closeness into awkward silence.',
          ),
        ],
      },
      {
        key: 'practical_complement',
        quiet_note: 'Warmth Balance · Mutual Support',
        blocks: [
          makeEnBlock(
            'How your energies balance over time',
            'Lin’s steady warmth softens your tendency to overthink, while your attentiveness keeps shared plans grounded.',
            'Look beyond the initial butterflies and you find a genuinely reciprocal exchange. When work stress cools your mood, Lin brings fresh air and perspective without lecturing you.',
            'In return, your calm thoroughness turns Lin’s scattered ideas into real, reliable follow-through.',
          ),
          makeEnBlock(
            'Why everyday teamwork clicks naturally',
            'One of you protects the details and boundaries while the other keeps the room open and moving.',
            'In daily decisions, you rarely trip over the same blind spot because your instincts naturally cover opposite corners of a problem.',
            'Once you agree on a gentle rhythm for tough talks, practical life together feels markedly lighter than going it alone.',
          ),
        ],
      },
      {
        key: 'long_term_guidance',
        quiet_note: 'Wood Mediation · Multi-Year Relay',
        blocks: [
          makeEnBlock(
            'A simple reset when rhythms clash',
            'Change the setting first and voice your real hope once the tension has already dropped.',
            'Whenever a conversation feels stiff, skip debating who texted faster and move it into a relaxed walk or coffee together.',
            'Lowering the emotional temperature before naming what you need lets Lin hear your sincerity instead of hearing an accusation.',
          ),
          makeEnBlock(
            'Your shared rhythm over coming years',
            'Even when one of you hits a demanding season, the other naturally carries enough steadiness for both.',
            'Across the next several years, your cycles alternate cleanly between mutual momentum and supportive relay rather than colliding at the same low point.',
            'With a little patience for each other’s natural tempo, this connection has the resilience to grow deeper year after year.',
          ),
        ],
      },
    ],
    suggested_questions: [
      'Should I invite Lin out this week or keep chats light for now?',
      'How can I ask for clarity without making Lin pull back?',
    ],
  };
}

function makeMockResponse(payload: unknown) {
  return {
    choices: [
      {
        finish_reason: 'stop',
        message: {
          content: typeof payload === 'string' ? payload : JSON.stringify(payload),
        },
      },
    ],
    usage: {
      prompt_tokens: 1200,
      completion_tokens: 900,
      total_tokens: 2100,
      completion_tokens_details: { reasoning_tokens: 100 },
    },
  };
}

function makeSequenceTransport(responses: unknown[]): {
  transport: AiTransport;
  requests: AiTransportRequest[];
} {
  const requests: AiTransportRequest[] = [];
  let index = 0;
  return {
    requests,
    transport: {
      async generate(req: AiTransportRequest): Promise<unknown> {
        requests.push(req);
        const next = responses[Math.min(index, responses.length - 1)];
        index += 1;
        return next;
      },
    },
  };
}

// ============================================================
// Test Runner
// ============================================================

async function runTests(): Promise<void> {
  const savedSynastryModel = process.env.SYNASTRY_AI_MODEL;
  const savedDailyModel = process.env.DAILY_FORTUNE_AI_MODEL;
  const savedTimeout = process.env.SYNASTRY_AI_TIMEOUT_MS;

  try {
    // ── 1. Env model & timeout configuration (no mock fallback) ──
    delete process.env.SYNASTRY_AI_MODEL;
    delete process.env.DAILY_FORTUNE_AI_MODEL;
    await assert.rejects(
      () => generateSynastryReportWithAi({ ast: makeAst() }, makeSequenceTransport([]).transport),
      (err: unknown) => err instanceof AiProviderError && err.code === 'configuration' && err.retryable === false,
      'Must fail with configuration error when neither SYNASTRY_AI_MODEL nor DAILY_FORTUNE_AI_MODEL is set',
    );

    process.env.DAILY_FORTUNE_AI_MODEL = 'google/gemini-3.8-flash';
    process.env.SYNASTRY_AI_TIMEOUT_MS = '999999';
    await assert.rejects(
      () => generateSynastryReportWithAi({ ast: makeAst() }, makeSequenceTransport([]).transport),
      (err: unknown) => err instanceof AiProviderError && err.code === 'configuration',
      'Must reject out-of-range SYNASTRY_AI_TIMEOUT_MS',
    );
    delete process.env.SYNASTRY_AI_TIMEOUT_MS;

    // ── 2. Happy path: zh-Hans 5-section report + OpenRouter config + preview projection ──
    const astZh = makeAst({ context: 'crush', locale: 'zh-Hans' });
    const happyMock = makeSequenceTransport([makeMockResponse(makeValidReportRawZh())]);
    const reportResult = await generateSynastryReportWithAi({ ast: astZh }, happyMock.transport);

    assert.equal(reportResult.promptVersion, SYNASTRY_REPORT_PROMPT_VERSION);
    assert.equal(reportResult.modelUsed, 'google/gemini-3.8-flash');
    assert.equal(reportResult.report.schema_version, SYNASTRY_REPORT_SCHEMA_VERSION);
    assert.equal(reportResult.report.overall_score, 86);
    assert.equal(reportResult.report.sections.length, 5);
    assert.deepEqual(
      reportResult.report.sections.map((s) => s.blocks.length),
      [2, 3, 2, 2, 2],
    );
    assert.equal(reportResult.report.preview_excerpt.teaser_blocks.length, 2);
    assert.equal(reportResult.report.preview_excerpt.teaser_blocks[0].section_key, 'destiny_attraction');
    assert.equal(reportResult.report.preview_excerpt.teaser_blocks[1].section_key, 'dynamics_power');
    assert.equal(happyMock.requests.length, 1);
    assert.equal(happyMock.requests[0].timeoutMs, 90_000);
    assert.equal(happyMock.requests[0].generationConfig.reasoningEffort, 'low');
    assert.ok(happyMock.requests[0].generationConfig.jsonSchema);

    // Every non-null highlight_phrase is an exact verbatim substring of its paragraph
    for (const sec of reportResult.report.sections) {
      for (const blk of sec.blocks) {
        if (blk.highlight_phrase !== null) {
          assert.ok(
            blk.paragraph.includes(blk.highlight_phrase),
            `highlight_phrase must be exact substring in ${sec.key}/${blk.id}`,
          );
        }
      }
    }

    // Context-adaptive titles for business & close_friend
    const businessReport = validateSynastryReportOutput({
      raw: makeValidReportRawZh(),
      ast: makeAst({ context: 'business', locale: 'zh-Hans' }),
      locale: 'zh-Hans',
    });
    assert.equal(businessReport.sections[0].section_title, '一、拍档磁场与信任感');
    assert.equal(businessReport.sections[1].section_title, '二、分工与决策主导权');
    assert.equal(businessReport.sections[4].section_title, '五、长远合伙建议');

    const friendReport = validateSynastryReportOutput({
      raw: makeValidReportRawZh(),
      ast: makeAst({ context: 'close_friend', locale: 'zh-Hans' }),
      locale: 'zh-Hans',
    });
    assert.equal(friendReport.sections[0].section_title, '一、投缘磁场与初见感');
    assert.equal(friendReport.sections[4].section_title, '五、长久挚友建议');

    // Entitlement projection (free locks sec 4-5 without mutating cached report; member unlocks all 5)
    const freeProjection = projectSynastryReportForEntitlement(reportResult.report, {
      unlockAll: false,
      context: 'crush',
      locale: 'zh-Hans',
    });
    assert.equal(freeProjection.unlocked_sections, 3);
    assert.equal(freeProjection.has_locked_sections, true);
    assert.deepEqual(freeProjection.locked_section_titles, ['四、现实互补与互旺', '五、长久相处建议']);
    assert.equal(freeProjection.report.sections[3].is_locked, true);
    assert.equal(freeProjection.report.sections[3].blocks.length, 0);
    assert.equal(freeProjection.report.sections[4].is_locked, true);
    assert.equal(freeProjection.report.sections[4].blocks.length, 0);
    assert.equal(reportResult.report.sections[3].blocks.length, 2, 'Cached report must remain unmutated');

    const memberProjection = projectSynastryReportForEntitlement(reportResult.report, {
      unlockAll: true,
      context: 'crush',
      locale: 'zh-Hans',
    });
    assert.equal(memberProjection.unlocked_sections, 5);
    assert.equal(memberProjection.has_locked_sections, false);
    assert.equal(memberProjection.report.sections[4].blocks.length, 2);

    // ── 3. Gate G1: structure & block counts ──
    const badBlocks = makeValidReportRawZh();
    badBlocks.sections[1].blocks.pop();
    assert.throws(
      () => validateSynastryReportOutput({ raw: badBlocks, ast: astZh, locale: 'zh-Hans' }),
      (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G1_STRUCTURE_LENGTH',
    );

    const wrongOrder = makeValidReportRawZh();
    [wrongOrder.sections[0], wrongOrder.sections[1]] = [wrongOrder.sections[1], wrongOrder.sections[0]];
    assert.throws(
      () => validateSynastryReportOutput({ raw: wrongOrder, ast: astZh, locale: 'zh-Hans' }),
      (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G1_STRUCTURE_LENGTH',
    );

    // ── 4. Gate G2: highlight_phrase exact substring, quote calibration, <=2 downgrade, >2 reject ──
    const quotedCalibration = resolveHighlightPhrase(
      '「你在林面前很少需要端着，林也觉得和你相处比应付别人轻松得多。」',
      makeValidReportRawZh().sections[0].blocks[0].paragraph,
      'zh-Hans',
    );
    assert.equal(quotedCalibration.matched, true);
    assert.equal(
      quotedCalibration.value,
      '你在林面前很少需要端着，林也觉得和你相处比应付别人轻松得多。',
    );

    // 2 mismatches gracefully degrade to null
    const twoMismatches = makeValidReportRawZh();
    twoMismatches.sections[0].blocks[0].highlight_phrase = '这是一句根本不存在于段落里的改写句子';
    twoMismatches.sections[1].blocks[0].highlight_phrase = '另一句改写过对不上原段落的句子内容';
    const degraded = validateSynastryReportOutput({ raw: twoMismatches, ast: astZh, locale: 'zh-Hans' });
    assert.equal(degraded.sections[0].blocks[0].highlight_phrase, null);
    assert.equal(degraded.sections[1].blocks[0].highlight_phrase, null);
    assert.notEqual(degraded.sections[2].blocks[0].highlight_phrase, null);

    // 3 mismatches reject and trigger retry
    const threeMismatches = makeValidReportRawZh();
    threeMismatches.sections[0].blocks[0].highlight_phrase = '不匹配一：改写过的句子内容测试';
    threeMismatches.sections[1].blocks[0].highlight_phrase = '不匹配二：改写过的句子内容测试';
    threeMismatches.sections[2].blocks[0].highlight_phrase = '不匹配三：改写过的句子内容测试';
    assert.throws(
      () => validateSynastryReportOutput({ raw: threeMismatches, ast: astZh, locale: 'zh-Hans' }),
      (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G2_HIGHLIGHT_SUBSTRING',
    );

    // ── 5. Gate G3: anti-colon-disease, anti-numbering, anti-markdown ──
    assert.throws(
      () => assertNaturalSubtitle('表层主动权：你总先开口', 'test.subtitle', 'zh-Hans'),
      (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G3_ANTI_TEMPLATE',
    );
    assert.throws(
      () => assertNaturalSubtitle('1. 初见磁场', 'test.subtitle', 'zh-Hans'),
      (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G3_ANTI_TEMPLATE',
    );
    assert.throws(
      () => assertNaturalSubtitle('Surface Dynamics: You Always Text First', 'test.subtitle', 'en'),
      (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G3_ANTI_TEMPLATE',
    );
    assertNaturalSubtitle('为什么总觉得自己更上头？', 'test.subtitle', 'zh-Hans');

    const markdownDirty = makeValidReportRawZh();
    markdownDirty.sections[0].blocks[0].paragraph =
      markdownDirty.sections[0].blocks[0].paragraph.replace('熟悉感', '**熟悉感**');
    assert.throws(
      () => validateSynastryReportOutput({ raw: markdownDirty, ast: astZh, locale: 'zh-Hans' }),
      (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G3_ANTI_TEMPLATE',
    );

    // ── 6. Gate G4: anti-jargon-dump ──
    assert.throws(
      () =>
        assertNoFrontLoadedJargonDump(
          '你生于亥月月令水旺、官杀贴身而月透食神，因此感情里常有起伏。',
          'test.paragraph',
          'zh-Hans',
        ),
      (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G4_ANTI_JARGON_DUMP',
    );
    assert.throws(
      () =>
        assertNoFrontLoadedJargonDump(
          'Your Day Master meets their Month Branch with Seven Killings tension right away.',
          'test.paragraph',
          'en',
        ),
      (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G4_ANTI_JARGON_DUMP',
    );
    assertNoFrontLoadedJargonDump(
      '盘面里的「丁壬相合」让你们从很早期开始就有一种难得的松弛感。',
      'test.paragraph',
      'zh-Hans',
    );

    // ── 7. Gate G5: 十二长生 hard ban, MBTI ban, 5-Yang-stem YangRen guard ──
    for (const badTerm of ['入墓', '墓库', '沐浴桃花', '帝旺', '绝地', '长生宫', '命书', 'INTJ', '系统画像']) {
      const dirty = makeValidReportRawZh();
      dirty.sections[3].blocks[0].paragraph = `${dirty.sections[3].blocks[0].paragraph.slice(0, 70)}${badTerm}带来影响。`;
      dirty.sections[3].blocks[0].highlight_phrase = null;
      assert.throws(
        () => validateSynastryReportOutput({ raw: dirty, ast: astZh, locale: 'zh-Hans' }),
        (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G5_FORBIDDEN_TERMS',
        `Expected G5 rejection for forbidden term "${badTerm}"`,
      );
    }

    // Safe everyday words like 「死穴」「滋养」「绝对」「辰库」 are allowed (notice valid fixture already contains 「死穴」「滋养」!)
    const withVaultSafe = makeValidReportRawZh();
    withVaultSafe.sections[3].blocks[1].paragraph = `${withVaultSafe.sections[3].blocks[1].paragraph.slice(0, 80)}辰库兜住情绪，彼此都绝对安心。`;
    withVaultSafe.sections[3].blocks[1].highlight_phrase = null;
    assert.doesNotThrow(() =>
      validateSynastryReportOutput({ raw: withVaultSafe, ast: astZh, locale: 'zh-Hans' }),
    );

    // YangRen banned when neither Day Master has YangRen, allowed when present
    const yangRenDirty = makeValidReportRawZh();
    yangRenDirty.sections[2].blocks[1].paragraph = `${yangRenDirty.sections[2].blocks[1].paragraph.slice(0, 75)}遇到阳刃发力时容易起急。`;
    yangRenDirty.sections[2].blocks[1].highlight_phrase = null;
    assert.throws(
      () => validateSynastryReportOutput({ raw: yangRenDirty, ast: makeAst({ hasYangRen: false }), locale: 'zh-Hans' }),
      (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G5_FORBIDDEN_TERMS',
    );
    assert.doesNotThrow(() =>
      validateSynastryReportOutput({ raw: yangRenDirty, ast: makeAst({ hasYangRen: true }), locale: 'zh-Hans' }),
    );

    // ── 8. Gate G6: 3-pillar no-hour-fabrication guard ──
    const fabricatedHour = makeValidReportRawZh();
    fabricatedHour.sections[4].blocks[1].paragraph =
      `${fabricatedHour.sections[4].blocks[1].paragraph.slice(0, 75)}而且对方时柱落印星，晚年归宿宫非常稳妥。`;
    fabricatedHour.sections[4].blocks[1].highlight_phrase = null;
    assert.throws(
      () =>
        validateSynastryReportOutput({
          raw: fabricatedHour,
          ast: makeAst({ selfHourPrecision: 'known', partnerHourPrecision: 'unknown' }),
          locale: 'zh-Hans',
        }),
      (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G6_THREE_PILLAR_GUARD',
    );

    // Honest disclosure phrase ("未计入时柱") passes even with unknown hour
    const honestDisclosure = makeValidReportRawZh();
    honestDisclosure.sections[4].blocks[1].paragraph =
      `${honestDisclosure.sections[4].blocks[1].paragraph.slice(0, 75)}因为对方时辰未填、本次按三柱推演未计入时柱，重点看当下步调即可。`;
    honestDisclosure.sections[4].blocks[1].highlight_phrase = null;
    assert.doesNotThrow(() =>
      validateSynastryReportOutput({
        raw: honestDisclosure,
        ast: makeAst({ selfHourPrecision: 'known', partnerHourPrecision: 'unknown' }),
        locale: 'zh-Hans',
      }),
    );

    // Known 8-pillar allows Hour Pillar discussion
    assert.doesNotThrow(() =>
      validateSynastryReportOutput({
        raw: fabricatedHour,
        ast: makeAst({ selfHourPrecision: 'known', partnerHourPrecision: 'known' }),
        locale: 'zh-Hans',
      }),
    );

    // ── 9. Gate G7: Monthly timing mechanical date overwrite & hallucination rejection ──
    const validMonthlyRawZh = {
      self_state: { tag: '情绪偏急', body: '心里容易装不住事，很想尽快跟林拿个明确态度' },
      partner_state: { tag: '慢热防备', body: '近期精力偏分散，遇直球追问会先观望再回应' },
      action_banner: '上半月轻松聊日常，别逼表态 · 12.14 后见面更易升温',
      detail_note:
        '这个月的水气会暂时放大你心里的不确定感，也让林更想先顾好手头的事。把确认关系的话留到 12.14 后面对面自然聊开，哪怕 12.10 前后略显沉闷也别急着在微信里试探。',
    };
    const monthlyMock = makeSequenceTransport([makeMockResponse(validMonthlyRawZh)]);
    const monthlyResult = await generateSynastryMonthlyWithAi({ ast: astZh }, monthlyMock.transport);
    assert.equal(monthlyResult.promptVersion, SYNASTRY_MONTHLY_PROMPT_VERSION);
    assert.equal(monthlyResult.monthly.schema_version, SYNASTRY_MONTHLY_SCHEMA_VERSION);
    assert.equal(monthlyResult.monthly.liuyue_key, '2026-庚子');
    assert.equal(monthlyResult.monthly.heating_window.start_date, '2026-12-14');
    assert.equal(monthlyResult.monthly.caution_dates[0].solar_date, '2026-12-10');

    // Missing heating_window.display_label -> rejected by G7
    assert.throws(
      () =>
        validateSynastryMonthlyOutput({
          raw: {
            ...validMonthlyRawZh,
            action_banner: '上半月轻松聊日常，别逼表态，耐心等等就会好起来',
          },
          ast: astZh,
          locale: 'zh-Hans',
        }),
      (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G7_MONTHLY_DATE_ALIGN',
    );

    // Hallucinated out-of-range calendar date (11.20) -> rejected by G7
    assert.throws(
      () =>
        validateSynastryMonthlyOutput({
          raw: {
            ...validMonthlyRawZh,
            detail_note:
              '虽然 11.20 附近有些小插曲，但整体节奏还是平稳的，把正式约见放到 12.14 后会顺很多，不要在微信里反复试探。',
          },
          ast: astZh,
          locale: 'zh-Hans',
        }),
      (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G7_MONTHLY_DATE_ALIGN',
    );

    // In-range cross-year date (01.02) & non-date decimals (1.5倍) pass cleanly!
    assert.doesNotThrow(() =>
      validateSynastryMonthlyOutput({
        raw: {
          ...validMonthlyRawZh,
          detail_note:
            '这个月把压力降下来，效果会比硬聊好 1.5 倍。从 12.14 后一路到 01.02 前后，线下约顿热饭都很容易自然拉近距离。',
        },
        ast: astZh,
        locale: 'zh-Hans',
      }),
    );

    // Non-existent rollover calendar dates ("02.30" / "2月30日") inside Feb–Mar solar term MUST be rejected by G7
    const febAst = makeAst({ context: 'crush', locale: 'zh-Hans' });
    febAst.timing.active_month_timing.solar_term_start = { name: '立春', date: '2026-02-04' };
    febAst.timing.active_month_timing.solar_term_end = {
      name: '惊蛰',
      date: '2026-03-05',
      inclusive_end_date: '2026-03-04',
    };
    febAst.timing.active_month_timing.heating_window_zh = {
      ...febAst.timing.active_month_timing.heating_window_zh,
      start_date: '2026-02-18',
      end_date: '2026-02-20',
      display_label: '02.18 后',
    };
    for (const impossibleDate of ['02.30', '2月30日']) {
      assert.throws(
        () =>
          validateSynastryMonthlyOutput({
            raw: {
              ...validMonthlyRawZh,
              action_banner: '上半月轻松聊日常，别逼表态 · 02.18 后见面更易升温',
              detail_note: `把确认关系的话留到 02.18 后面对面聊开，留意 ${impossibleDate} 前后的节奏波动，别在微信里反复试探。`,
            },
            ast: febAst,
            locale: 'zh-Hans',
          }),
        (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G7_MONTHLY_DATE_ALIGN',
        `Expected G7 rejection for impossible rollover date "${impossibleDate}"`,
      );
    }

    // ── 10. Gate G8: Compliance & English CJK purity ──
    const fatalistic = makeValidReportRawZh();
    fatalistic.overall_summary =
      '你们天生相克必散，注定分手没必要再继续投入任何感情了，趁早结束关系、彻底止损才是这段关系里唯一明智的选择，不要抱有任何幻想。';
    assert.throws(
      () => validateSynastryReportOutput({ raw: fatalistic, ast: astZh, locale: 'zh-Hans' }),
      (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G8_COMPLIANCE_CJK',
    );

    // Clean English report passes with 0 CJK — and respects requested `locale: 'en'` even when `ast.locale === 'zh-Hans'`
    const astEn = makeAst({ context: 'crush', locale: 'en' });
    const enMock = makeSequenceTransport([makeMockResponse(makeValidReportRawEn())]);
    const enReportResult = await generateSynastryReportWithAi(
      { ast: astZh, locale: 'en' },
      enMock.transport,
    );
    assert.equal(enReportResult.promptVersion, SYNASTRY_REPORT_PROMPT_EN_VERSION);
    assert.equal(enReportResult.report.sections[0].section_title, 'I. Chemistry & Magnetic Pull');
    assert.ok(
      enMock.requests[0].userPrompt.includes('Direct Officer Frame')
        && enMock.requests[0].userPrompt.includes('After Dec 14')
        && !enMock.requests[0].userPrompt.includes('正官格'),
      'Requested locale="en" must project English AST labels even when ast.locale is zh-Hans',
    );

    // English report with leaked Hanzi fails G8
    const enWithCjk = makeValidReportRawEn();
    enWithCjk.overall_summary = `${enWithCjk.overall_summary} 丁壬合`;
    assert.throws(
      () => validateSynastryReportOutput({ raw: enWithCjk, ast: astEn, locale: 'en' }),
      (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G8_COMPLIANCE_CJK',
    );

    // ── 11. Self-repair retry & hard fail on double violation (no mock fallback!) ──
    const brokenDraft = makeValidReportRawZh();
    brokenDraft.sections[0].blocks[0].subtitle = '初见磁场：天然不设防';
    const repairMock = makeSequenceTransport([
      makeMockResponse(brokenDraft),
      makeMockResponse(makeValidReportRawZh()),
    ]);
    const repairedResult = await generateSynastryReportWithAi({ ast: astZh }, repairMock.transport);
    assert.equal(repairMock.requests.length, 2, 'Expected exactly 1 targeted repair retry');
    assert.equal(repairedResult.metrics.provider_calls, 2);
    assert.equal(repairedResult.metrics.repaired, true);
    assert.ok(
      repairMock.requests[1].userPrompt.includes('G3_ANTI_TEMPLATE'),
      'Repair prompt must feed back exact gate failure reason',
    );

    const doubleBrokenMock = makeSequenceTransport([
      makeMockResponse(brokenDraft),
      makeMockResponse(brokenDraft),
    ]);
    await assert.rejects(
      () => generateSynastryReportWithAi({ ast: astZh }, doubleBrokenMock.transport),
      (err: unknown) => err instanceof AiProviderError && err.code === 'invalid_schema' && err.retryable === true,
      'Must reject cleanly after repair retry exhaustion without mock fallback',
    );
    assert.equal(doubleBrokenMock.requests.length, 2);

    // ── 12. Follow-Up generation with report summary + prior follow-up memory + cliché guard ──
    const validFollowUpRawZh = {
      direct_answer:
        '这周更适合先轻松分享日常，把正式约见放到 12.14 后会顺很多。\n\n因为这个月水气偏重，林最近本身精力有点分散，如果现在突然很郑重地约见，对方容易下意识觉得是不是要当场谈个结果，反而先往后退半步。倒是随手发张好吃的、聊两句共同喜欢的小事，林接起来会特别自然，也能慢慢把气氛暖起来。',
      highlight_phrase: '这周更适合先轻松分享日常，把正式约见放到 12.14 后会顺很多。',
      action_tip: '周中发一件轻松具体的生活小事破冰，周末后顺势约一顿不带压力的午饭或看展。',
      follow_up_prompts: [
        '如果 TA 这两天回复比较慢，我该晾着还是自然回？',
        '见面时聊什么话题最容易让 TA 放下防备？',
      ],
    };
    const followUpMock = makeSequenceTransport([makeMockResponse(validFollowUpRawZh)]);
    const reportSummary = summarizeSynastryReportForFollowUp(reportResult.report);
    assert.ok(reportSummary && reportSummary.includes('一、宿命与吸引'));

    const followUpResult = await generateSynastryFollowUpWithAi(
      {
        ast: astZh,
        question: '这周适合主动约林见面，还是先保持轻松联系？',
        reportSummary,
        priorFollowUps: [
          {
            question: 'TA 对我到底有没有好感？',
            direct_answer: '整体是偏有好感的，只是节奏慢热。',
            action_tip: '保持自然分享。',
          },
        ],
      },
      followUpMock.transport,
    );
    assert.equal(followUpResult.promptVersion, SYNASTRY_FOLLOWUP_PROMPT_VERSION);
    assert.equal(followUpResult.answer.schema_version, SYNASTRY_FOLLOWUP_SCHEMA_VERSION);
    assert.equal(
      followUpResult.answer.highlight_phrase,
      '这周更适合先轻松分享日常，把正式约见放到 12.14 后会顺很多。',
    );
    assert.ok(followUpMock.requests[0].userPrompt.includes('prior_follow_ups'));

    // Follow-up cliché ("建议你们多沟通") rejected by G4
    assert.throws(
      () =>
        validateSynastryFollowUpOutput({
          raw: {
            ...validFollowUpRawZh,
            action_tip: '其实没什么大问题，建议你们多沟通，把心里话说开就好了。',
          },
          ast: astZh,
          locale: 'zh-Hans',
        }),
      (err: unknown) => err instanceof SynastryValidationError && err.gate === 'G4_ANTI_JARGON_DUMP',
    );

    // ── 13. Bilingual renditions (`zh-Hans` -> `en`) use low reasoning effort & temp 0.1 ──
    const reportRenditionMock = makeSequenceTransport([makeMockResponse(makeValidReportRawEn())]);
    const reportRendition = await renderSynastryReportWithAi(
      {
        sourceReport: reportResult.report,
        ast: astEn,
        sourceLocale: 'zh-Hans',
        targetLocale: 'en',
      },
      reportRenditionMock.transport,
    );
    assert.equal(reportRendition.promptVersion, SYNASTRY_RENDITION_PROMPT_VERSION);
    assert.equal(reportRenditionMock.requests[0].generationConfig.reasoningEffort, 'low');
    assert.equal(reportRenditionMock.requests[0].generationConfig.temperature, 0.1);

    const monthlyRenditionMock = makeSequenceTransport([
      makeMockResponse({
        self_state: { tag: 'Eager for clarity', body: 'You want a clear answer sooner rather than later.' },
        partner_state: { tag: 'Slow and guarded', body: 'Their attention is split, so direct pressure makes them pause.' },
        action_banner: 'Keep early chats easygoing · Meeting After Dec 14 warms up naturally',
        detail_note:
          'Cooler energy this month amplifies your urge for certainty while making Lin guard their bandwidth. Save defining talks until After Dec 14 in person instead of testing them over text.',
      }),
    ]);
    const monthlyRendition = await renderSynastryMonthlyWithAi(
      {
        sourceMonthly: monthlyResult.monthly,
        ast: astEn,
        sourceLocale: 'zh-Hans',
        targetLocale: 'en',
      },
      monthlyRenditionMock.transport,
    );
    assert.equal(monthlyRendition.monthly.heating_window.display_label, 'After Dec 14');
    assert.equal(monthlyRenditionMock.requests[0].generationConfig.reasoningEffort, 'low');

    const followUpRenditionMock = makeSequenceTransport([
      makeMockResponse({
        direct_answer:
          'Keep things light over text this week and save an in-person invite for After Dec 14 so the timing feels relaxed.\n\nRight now Lin is juggling heavier day-to-day focus, so a sudden formal invitation can accidentally read like a serious talk and make them step back. Sharing a casual photo or a funny observation keeps the thread warm and low-pressure until the easier window opens.',
        highlight_phrase:
          'Keep things light over text this week and save an in-person invite for After Dec 14 so the timing feels relaxed.',
        action_tip:
          'Send one effortless everyday snapshot midweek, then suggest a casual lunch or gallery visit once the weekend passes.',
        follow_up_prompts: [
          'How should I reply if they take a day to text back?',
          'What topics help Lin open up fastest when we meet?',
        ],
      }),
    ]);
    const followUpRendition = await renderSynastryFollowUpWithAi(
      {
        sourceAnswer: followUpResult.answer,
        ast: astEn,
        sourceLocale: 'zh-Hans',
        targetLocale: 'en',
      },
      followUpRenditionMock.transport,
    );
    assert.equal(followUpRendition.promptVersion, SYNASTRY_RENDITION_PROMPT_VERSION);
    assert.equal(followUpRenditionMock.requests[0].generationConfig.reasoningEffort, 'low');

    console.log(
      '✓ synastryAi validated: config guard, all 8 Post-Validator gates (G1-G8), repair retry, report/monthly/follow-up/renditions (zh-Hans & en), and entitlement projection',
    );
  } finally {
    if (savedSynastryModel === undefined) delete process.env.SYNASTRY_AI_MODEL;
    else process.env.SYNASTRY_AI_MODEL = savedSynastryModel;
    if (savedDailyModel === undefined) delete process.env.DAILY_FORTUNE_AI_MODEL;
    else process.env.DAILY_FORTUNE_AI_MODEL = savedDailyModel;
    if (savedTimeout === undefined) delete process.env.SYNASTRY_AI_TIMEOUT_MS;
    else process.env.SYNASTRY_AI_TIMEOUT_MS = savedTimeout;
  }
}

runTests().catch((error) => {
  console.error(error);
  process.exit(1);
});
