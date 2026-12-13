import type {
  CrossPillarRelationFact,
  SynastryContext,
  SynastryDimensionKey,
  SynastryDotTone,
  SynastryReportSectionKey,
} from '../../models/Synastry';
import type { SupportedLocale } from '../locale';

export interface SynastryContextLens {
  context: SynastryContext;
  label_zh: string;
  label_en: string;
  dimension_weights: Record<SynastryDimensionKey, number>;
  focus_zh: string;
  focus_en: string;
  linkBoost: (relation: CrossPillarRelationFact) => number;
}

export const SYNASTRY_CONTEXT_LENSES: Readonly<Record<SynastryContext, SynastryContextLens>> = {
  crush: {
    context: 'crush',
    label_zh: '暧昧 / Crush',
    label_en: 'Crush',
    dimension_weights: {
      destiny_attraction: 0.34,
      mental_synergy: 0.28,
      emotional_tempo: 0.20,
      long_term_complement: 0.18,
    },
    focus_zh: '心动拉扯、谁更上头、试探与慢热、推进窗口',
    focus_en: 'Magnetic pull, unspoken momentum, pacing gaps, and opening windows',
    linkBoost: (rel) => {
      let boost = 1.0;
      if (rel.relation_type === 'stem_five_combination' || rel.relation_type === 'heaven_earth_harmony') {
        boost *= 1.15;
      }
      if (rel.relation_type === 'branch_hidden_combination') {
        boost *= 1.15;
      }
      if (rel.self_pillar === 'year' || rel.partner_pillar === 'year' || rel.self_pillar === 'month' || rel.partner_pillar === 'month') {
        boost *= 1.05;
      }
      return boost;
    },
  },
  dating: {
    context: 'dating',
    label_zh: '恋爱伴侣',
    label_en: 'Dating',
    dimension_weights: {
      destiny_attraction: 0.26,
      mental_synergy: 0.26,
      emotional_tempo: 0.24,
      long_term_complement: 0.24,
    },
    focus_zh: '日常黏度、吵架修复速度、安全感与排他边界',
    focus_en: 'Daily closeness, conflict repair speed, security, and mutual exclusivity',
    linkBoost: (rel) => {
      let boost = 1.0;
      if (rel.self_pillar === 'day' || rel.partner_pillar === 'day') boost *= 1.20;
      if (rel.self_pillar === 'month' || rel.partner_pillar === 'month') boost *= 1.10;
      return boost;
    },
  },
  marriage: {
    context: 'marriage',
    label_zh: '婚姻家庭',
    label_en: 'Marriage',
    dimension_weights: {
      destiny_attraction: 0.16,
      mental_synergy: 0.24,
      emotional_tempo: 0.26,
      long_term_complement: 0.34,
    },
    focus_zh: '柴米油盐耐受力、财务家庭决策、长期寒暖互托',
    focus_en: 'Long-term endurance, household decision harmony, and enduring mutual support',
    linkBoost: (rel) => {
      let boost = 1.0;
      if (rel.self_pillar === 'day' || rel.partner_pillar === 'day') boost *= 1.25;
      if (rel.self_pillar === 'hour' || rel.partner_pillar === 'hour') boost *= 1.15;
      return boost;
    },
  },
  business: {
    context: 'business',
    label_zh: '事业合伙',
    label_en: 'Business',
    dimension_weights: {
      destiny_attraction: 0.12,
      mental_synergy: 0.28,
      emotional_tempo: 0.22,
      long_term_complement: 0.38,
    },
    focus_zh: '角色分工（开局 vs 守门）、利益分配、抗压拍板节奏',
    focus_en: 'Role division (builder vs anchor), resource allocation, and execution tempo',
    linkBoost: (rel) => {
      let boost = 1.0;
      if (rel.self_pillar === 'month' || rel.partner_pillar === 'month') boost *= 1.25;
      if (rel.self_pillar === 'year' || rel.partner_pillar === 'year') boost *= 1.15;
      if (rel.relation_type === 'branch_three_harmony' || rel.relation_type === 'branch_three_meeting') {
        boost *= 1.12;
      }
      return boost;
    },
  },
  close_friend: {
    context: 'close_friend',
    label_zh: '挚友',
    label_en: 'Close Friend',
    dimension_weights: {
      destiny_attraction: 0.18,
      mental_synergy: 0.36,
      emotional_tempo: 0.24,
      long_term_complement: 0.22,
    },
    focus_zh: '聊天松弛度、审美三观同频、边界留白与情绪托底',
    focus_en: 'Conversational ease, shared taste, personal space, and emotional backup',
    linkBoost: (rel) => {
      let boost = 1.0;
      if (rel.self_pillar === 'month' || rel.partner_pillar === 'month') boost *= 1.15;
      if (rel.relation_type === 'branch_hidden_combination' || rel.relation_type === 'branch_six_combination') {
        boost *= 1.10;
      }
      return boost;
    },
  },
};

export function getContextLens(context: SynastryContext): SynastryContextLens {
  return SYNASTRY_CONTEXT_LENSES[context] || SYNASTRY_CONTEXT_LENSES.crush;
}

export function getContextLabel(context: SynastryContext, locale: SupportedLocale): string {
  const lens = getContextLens(context);
  return locale === 'en' ? lens.label_en : lens.label_zh;
}

export function getDimensionLabel(key: SynastryDimensionKey, locale: SupportedLocale): string {
  if (locale === 'en') {
    switch (key) {
      case 'destiny_attraction':
        return 'Magnetic Pull';
      case 'mental_synergy':
        return 'Mental Synergy';
      case 'emotional_tempo':
        return 'Emotional Tempo';
      case 'long_term_complement':
        return 'Long-Term Balance';
    }
  }
  switch (key) {
    case 'destiny_attraction':
      return '宿命吸引';
    case 'mental_synergy':
      return '精神默契';
    case 'emotional_tempo':
      return '情绪步频';
    case 'long_term_complement':
      return '长久互补';
  }
}

export function getTierLabel(
  overallScore: number,
  context: SynastryContext,
  locale: SupportedLocale,
): string {
  const band =
    overallScore >= 88
      ? 0
      : overallScore >= 80
        ? 1
        : overallScore >= 72
          ? 2
          : overallScore >= 63
            ? 3
            : 4;

  if (context === 'business') {
    const zh = ['天作拍档', '高配拍档', '稳健互补', '张力磨合', '异轨互镜'];
    const en = ['Rare Synergy', 'Strong Partnership', 'Balanced Co-Founders', 'Complementary Friction', 'Divergent Tracks'];
    return locale === 'en' ? en[band] : zh[band];
  }

  if (context === 'close_friend') {
    const zh = ['知己难逢', '高配挚友', '渐入佳境', '求同存异', '异频相映'];
    const en = ['Soul Confidants', 'Deep Kinship', 'Steady Bond', 'Vibrant Contrast', 'Different Wavelengths'];
    return locale === 'en' ? en[band] : zh[band];
  }

  const zh = ['天作之合', '上等合盘', '互补渐佳', '磨合见真', '异频相照'];
  const en = ['Rare Resonance', 'High Harmony', 'Growing Balance', 'Dynamic Tension', 'Contrasting Poles'];
  return locale === 'en' ? en[band] : zh[band];
}

export interface SynastrySectionBlueprint {
  id: string;
  section_number: 1 | 2 | 3 | 4 | 5;
  key: SynastryReportSectionKey;
  dot_tone: SynastryDotTone;
  block_count: number;
  jump_pill_label: string;
  section_title: string;
  lock_teaser: string;
}

export function getReportSectionBlueprints(
  context: SynastryContext,
  locale: SupportedLocale,
): SynastrySectionBlueprint[] {
  if (locale === 'en') {
    if (context === 'business') {
      return [
        { id: 'sec-1', section_number: 1, key: 'destiny_attraction', dot_tone: 'rosewood', block_count: 2, jump_pill_label: 'Chemistry', section_title: 'I. Partnership Magnetism & Trust', lock_teaser: '' },
        { id: 'sec-2', section_number: 2, key: 'dynamics_power', dot_tone: 'deep_teal', block_count: 3, jump_pill_label: 'Roles', section_title: 'II. Roles & Decision Authority', lock_teaser: '' },
        { id: 'sec-3', section_number: 3, key: 'sweet_and_landmines', dot_tone: 'archive_blue', block_count: 2, jump_pill_label: 'Triggers', section_title: 'III. Peak Collaboration & Friction Points', lock_teaser: '' },
        { id: 'sec-4', section_number: 4, key: 'practical_complement', dot_tone: 'wood', block_count: 2, jump_pill_label: 'Resources', section_title: 'IV. Resource Synergy & Mutual Lift', lock_teaser: 'Uncover how your strengths, timing, and resource cycles elevate one another in real ventures' },
        { id: 'sec-5', section_number: 5, key: 'long_term_guidance', dot_tone: 'earth', block_count: 2, jump_pill_label: 'Playbook', section_title: 'V. Long-Term Partnership Playbook', lock_teaser: 'Actionable operating norms and your 5–10 year cycle alignment roadmap' },
      ];
    }
    if (context === 'close_friend') {
      return [
        { id: 'sec-1', section_number: 1, key: 'destiny_attraction', dot_tone: 'rosewood', block_count: 2, jump_pill_label: 'Spark', section_title: 'I. Kindred Wavelength & First Impressions', lock_teaser: '' },
        { id: 'sec-2', section_number: 2, key: 'dynamics_power', dot_tone: 'deep_teal', block_count: 3, jump_pill_label: 'Boundaries', section_title: 'II. Boundaries & Pacing Dynamics', lock_teaser: '' },
        { id: 'sec-3', section_number: 3, key: 'sweet_and_landmines', dot_tone: 'archive_blue', block_count: 2, jump_pill_label: 'Moments', section_title: 'III. Best Moments & Sensitive Spots', lock_teaser: '' },
        { id: 'sec-4', section_number: 4, key: 'practical_complement', dot_tone: 'wood', block_count: 2, jump_pill_label: 'Support', section_title: 'IV. Emotional Backup & Practical Help', lock_teaser: 'See how you stabilize and energize each other across work and life seasons' },
        { id: 'sec-5', section_number: 5, key: 'long_term_guidance', dot_tone: 'earth', block_count: 2, jump_pill_label: 'Longevity', section_title: 'V. Keeping the Friendship Effortless', lock_teaser: 'Concrete ways to protect warmth and stay in sync over the next decade' },
      ];
    }
    return [
      { id: 'sec-1', section_number: 1, key: 'destiny_attraction', dot_tone: 'rosewood', block_count: 2, jump_pill_label: 'Attraction', section_title: 'I. Magnetic Pull & First Spark', lock_teaser: '' },
      { id: 'sec-2', section_number: 2, key: 'dynamics_power', dot_tone: 'deep_teal', block_count: 3, jump_pill_label: 'Dynamics', section_title: 'II. Closeness & Push-Pull Dynamics', lock_teaser: '' },
      { id: 'sec-3', section_number: 3, key: 'sweet_and_landmines', dot_tone: 'archive_blue', block_count: 2, jump_pill_label: 'Sweet Spots', section_title: 'III. Sweet Spots & Hidden Landmines', lock_teaser: '' },
      { id: 'sec-4', section_number: 4, key: 'practical_complement', dot_tone: 'wood', block_count: 2, jump_pill_label: 'Mutual Lift', section_title: 'IV. Real-Life Balance & Mutual Lift', lock_teaser: 'Explore how your elements, climate, and daily rhythms sustain each other over time' },
      { id: 'sec-5', section_number: 5, key: 'long_term_guidance', dot_tone: 'earth', block_count: 2, jump_pill_label: 'Guidance', section_title: 'V. Long-Term Rhythm & Playbook', lock_teaser: 'Practical ways to bridge pacing differences plus your multi-year shared timing rhythm' },
    ];
  }

  if (context === 'business') {
    return [
      { id: 'sec-1', section_number: 1, key: 'destiny_attraction', dot_tone: 'rosewood', block_count: 2, jump_pill_label: '拍档磁场', section_title: '一、拍档磁场与信任感', lock_teaser: '' },
      { id: 'sec-2', section_number: 2, key: 'dynamics_power', dot_tone: 'deep_teal', block_count: 3, jump_pill_label: '分工主导', section_title: '二、分工与决策主导权', lock_teaser: '' },
      { id: 'sec-3', section_number: 3, key: 'sweet_and_landmines', dot_tone: 'archive_blue', block_count: 2, jump_pill_label: '高光雷区', section_title: '三、协作高光与易踩雷区', lock_teaser: '' },
      { id: 'sec-4', section_number: 4, key: 'practical_complement', dot_tone: 'wood', block_count: 2, jump_pill_label: '资源互旺', section_title: '四、资源互补与互旺', lock_teaser: '拆解你们在项目推进、现金流节奏与资源补位上的双向互旺账面' },
      { id: 'sec-5', section_number: 5, key: 'long_term_guidance', dot_tone: 'earth', block_count: 2, jump_pill_label: '合伙建议', section_title: '五、长远合伙建议', lock_teaser: '走过磨合期后的具体协作约定与未来几年双人事业运势节律' },
    ];
  }

  if (context === 'close_friend') {
    return [
      { id: 'sec-1', section_number: 1, key: 'destiny_attraction', dot_tone: 'rosewood', block_count: 2, jump_pill_label: '投缘磁场', section_title: '一、投缘磁场与初见感', lock_teaser: '' },
      { id: 'sec-2', section_number: 2, key: 'dynamics_power', dot_tone: 'deep_teal', block_count: 3, jump_pill_label: '相处边界', section_title: '二、相处边界与节奏差', lock_teaser: '' },
      { id: 'sec-3', section_number: 3, key: 'sweet_and_landmines', dot_tone: 'archive_blue', block_count: 2, jump_pill_label: '同频雷区', section_title: '三、同频高光与易踩雷区', lock_teaser: '' },
      { id: 'sec-4', section_number: 4, key: 'practical_complement', dot_tone: 'wood', block_count: 2, jump_pill_label: '情绪托底', section_title: '四、情绪托底与现实互助', lock_teaser: '拆解你们在情绪低谷托底与日常现实互助上的双向能量账面' },
      { id: 'sec-5', section_number: 5, key: 'long_term_guidance', dot_tone: 'earth', block_count: 2, jump_pill_label: '挚友建议', section_title: '五、长久挚友建议', lock_teaser: '保持轻松长久的具体相处锦囊与未来几年双人运势节律' },
    ];
  }

  return [
    { id: 'sec-1', section_number: 1, key: 'destiny_attraction', dot_tone: 'rosewood', block_count: 2, jump_pill_label: '宿命与吸引', section_title: '一、宿命与吸引', lock_teaser: '' },
    { id: 'sec-2', section_number: 2, key: 'dynamics_power', dot_tone: 'deep_teal', block_count: 3, jump_pill_label: '相处高低位', section_title: '二、相处与高低位', lock_teaser: '' },
    { id: 'sec-3', section_number: 3, key: 'sweet_and_landmines', dot_tone: 'archive_blue', block_count: 2, jump_pill_label: '甜蜜与雷区', section_title: '三、甜蜜点与易踩雷区', lock_teaser: '' },
    { id: 'sec-4', section_number: 4, key: 'practical_complement', dot_tone: 'wood', block_count: 2, jump_pill_label: '现实互旺', section_title: '四、现实互补与互旺', lock_teaser: '拆解你们在现实生活、事业节奏与资源上的双向互旺账面' },
    { id: 'sec-5', section_number: 5, key: 'long_term_guidance', dot_tone: 'earth', block_count: 2, jump_pill_label: '相处建议', section_title: '五、长久相处建议', lock_teaser: '走过磨合期后的具体相处锦囊与未来几年双人运势节律' },
  ];
}
