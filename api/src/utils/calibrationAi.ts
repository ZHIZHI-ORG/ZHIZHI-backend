import type {
  CalibrationAtlasDTO,
  CalibrationMemoryEchoDTO,
} from '../models/Calibration';
import { DEFAULT_LOCALE, type SupportedLocale } from './locale';
import { sanitizeCalibrationBaziProse } from './calibrationEngine';

/**
 * Formats a compact, prompt-injection-hardened personal calibration snapshot
 * for `grounding_context_snapshot` in Insight Details, Follow-Ups, and Daily/Monthly pipelines.
 *
 * STRICT RULES:
 * 1. Calibration memory NEVER alters or invents Bazi hard facts (`selected_fact_snapshot` remains read-only truth).
 * 2. Calibration memory ONLY guides which real-life arena (`宫位落点`), coping pathway (`流通破局方式`),
 *    and solar-term timing offset (`交节进气相位`) to prioritize when interpreting an already-valid chart signal.
 * 3. Any user_note text is sanitized and wrapped as untrusted biographical data so prompt injection is impossible.
 */
export interface CalibrationPromptGroundingBlock {
  contract_note: string;
  calibrated_primary_outlet: string | null;
  verified_coping_pathway: string | null;
  solar_term_phase_offset_days: -3 | 0 | 3;
  isomorphic_past_echo: {
    period_label: string;
    outcome_state: string;
    summary: string;
    sanitized_user_note: string | null;
  } | null;
}

export function buildCalibrationPromptGroundingBlock(params: {
  atlas: CalibrationAtlasDTO | null;
  memoryEcho?: CalibrationMemoryEchoDTO | null;
  locale?: SupportedLocale;
}): CalibrationPromptGroundingBlock | null {
  const { atlas, memoryEcho } = params;
  const locale = params.locale ?? DEFAULT_LOCALE;
  if (!atlas && !memoryEcho) return null;

  const hasAnyLit = atlas?.dimensions.some((d) => d.is_lit) ?? false;
  if (!hasAnyLit && !memoryEcho) return null;

  const primaryOutlet = atlas?.dimensions[0]?.is_lit
    ? sanitizeCalibrationBaziProse(atlas.palace_distribution.channels[0]?.label || '')
    : null;

  const copingPathway =
    atlas?.flow_coping.is_calibrated && !atlas.flow_coping.is_archived
      ? sanitizeCalibrationBaziProse(atlas.flow_coping.headline)
      : null;

  const offsetDays = atlas?.solar_phase.offset_days ?? 0;

  return {
    contract_note:
      locale === 'en'
        ? 'Personal manifestation calibration from verified past episodes. Use ONLY to prioritize realistic life outlets and practical coping steps for already-established chart facts; never cite internal labels or fabricate unrecorded events.'
        : '以下为用户过往已印证的个体应事取向，仅用于在已成立的命理事实边界内优先收敛现实落点与可操作破局建议；严禁在正文中暴露内部字段名、百分比准确率或编造未发生的经历。',
    calibrated_primary_outlet: primaryOutlet || null,
    verified_coping_pathway: copingPathway || null,
    solar_term_phase_offset_days: offsetDays,
    isomorphic_past_echo: memoryEcho
      ? {
          period_label: sanitizeUntrustedNote(memoryEcho.period_label, 40),
          outcome_state: memoryEcho.outcome_state,
          summary: sanitizeCalibrationBaziProse(memoryEcho.summary_text).slice(0, 160),
          sanitized_user_note: memoryEcho.user_note_excerpt
            ? sanitizeUntrustedNote(memoryEcho.user_note_excerpt, 80)
            : null,
        }
      : null,
  };
}

function sanitizeUntrustedNote(raw: string, maxLen: number): string {
  return sanitizeCalibrationBaziProse(
    raw
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/[<>{}[\]`]/g, '')
      .trim(),
  ).slice(0, maxLen);
}
