-- 041_footprints_calibration.sql
-- Footprints & Verification ("足迹与印证" — 断前事立盘 × 命盘图谱记忆校准系统):
-- - `calibration_episodes`: append/upsert verification ledger for 10-year retrodiction peaks,
--   matured daily/large-card/monthly/synastry windows, and desktop widget evening echoes;
--   GIN-indexed `bazi_tags` array enables millisecond isomorphic mechanism recall without external vector DBs.
-- - `calibration_atlas_snapshots`: deterministic + distilled 4-dimension personal BaZi manifestation atlas
--   (`palace_clash`, `pressure_flow`, `solar_term_phase`, `wealth_capture`) with user-controlled
--   recalibration (`重校`), chapter archive (`归档`), and solar-term offset reset (`恢复默认`).

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. `calibration_episodes` table (Episodic Verification Ledger)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.calibration_episodes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  profile_id UUID NOT NULL REFERENCES public.bazi_profiles(id) ON DELETE CASCADE,
  source_kind TEXT NOT NULL CHECK (
    source_kind IN (
      'retrodiction_peak',
      'daily_fortune',
      'large_card',
      'monthly_key_date',
      'synastry_window',
      'widget_echo'
    )
  ),
  source_ref_id TEXT NOT NULL CHECK (length(btrim(source_ref_id)) BETWEEN 1 AND 160),
  history_record_id UUID REFERENCES public.history_records(id) ON DELETE SET NULL,
  period_key TEXT NOT NULL CHECK (length(btrim(period_key)) BETWEEN 1 AND 64),
  period_label TEXT NOT NULL CHECK (length(btrim(period_label)) BETWEEN 1 AND 120),
  bazi_tags TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  dimension_keys TEXT[] NOT NULL DEFAULT '{}'::TEXT[] CHECK (
    dimension_keys <@ ARRAY[
      'palace_clash',
      'pressure_flow',
      'solar_term_phase',
      'wealth_capture'
    ]::TEXT[]
  ),
  palace_route TEXT CHECK (
    palace_route IS NULL
    OR palace_route IN (
      'career_door',
      'migration_outer',
      'day_base',
      'hour_duty_vault',
      'natal_buffer'
    )
  ),
  coping_route TEXT CHECK (
    coping_route IS NULL
    OR coping_route IN (
      'seal_mediation',
      'output_counter',
      'peer_alliance',
      'climate_conservation'
    )
  ),
  wealth_route TEXT CHECK (
    wealth_route IS NULL
    OR wealth_route IN (
      'skill_monetization',
      'guest_capture',
      'host_leakage_guard'
    )
  ),
  phase_signal_days SMALLINT CHECK (
    phase_signal_days IS NULL
    OR phase_signal_days IN (-3, 0, 3)
  ),
  outcome_state TEXT NOT NULL CHECK (
    outcome_state IN ('verified', 'mitigated', 'diverged')
  ),
  micro_tags TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  original_claim_excerpt TEXT CHECK (
    original_claim_excerpt IS NULL
    OR length(original_claim_excerpt) <= 400
  ),
  user_note TEXT CHECK (
    user_note IS NULL
    OR length(user_note) <= 120
  ),
  life_context_snapshot JSONB NOT NULL DEFAULT '{}'::JSONB,
  is_archived BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT calibration_episodes_unique_source UNIQUE (
    user_id,
    profile_id,
    source_kind,
    source_ref_id
  ),
  CONSTRAINT calibration_episodes_array_cardinality CHECK (
    cardinality(bazi_tags) <= 24
    AND cardinality(dimension_keys) <= 4
    AND cardinality(micro_tags) <= 8
  )
);

CREATE INDEX IF NOT EXISTS idx_calibration_episodes_user_profile_active
  ON public.calibration_episodes (user_id, profile_id, is_archived, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_calibration_episodes_user_history
  ON public.calibration_episodes (user_id, history_record_id)
  WHERE history_record_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_calibration_episodes_bazi_tags_gin
  ON public.calibration_episodes USING GIN (bazi_tags);

CREATE OR REPLACE FUNCTION public.protect_calibration_episode_identity()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.profile_id IS DISTINCT FROM OLD.profile_id
     OR NEW.source_kind IS DISTINCT FROM OLD.source_kind
     OR NEW.source_ref_id IS DISTINCT FROM OLD.source_ref_id THEN
    RAISE EXCEPTION 'Calibration episode ownership and source identity are immutable'
      USING ERRCODE = '55000';
  END IF;

  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_calibration_episode_identity_trigger ON public.calibration_episodes;
CREATE TRIGGER protect_calibration_episode_identity_trigger
  BEFORE UPDATE ON public.calibration_episodes
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_calibration_episode_identity();

ALTER TABLE public.calibration_episodes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS calibration_episodes_select_own ON public.calibration_episodes;
CREATE POLICY calibration_episodes_select_own
  ON public.calibration_episodes
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

REVOKE ALL ON TABLE public.calibration_episodes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.calibration_episodes TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. `calibration_atlas_snapshots` table (4-Dimension Manifestation Atlas)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.calibration_atlas_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  profile_id UUID NOT NULL REFERENCES public.bazi_profiles(id) ON DELETE CASCADE,
  engine_version TEXT NOT NULL DEFAULT 'calibration_atlas_v1' CHECK (
    length(btrim(engine_version)) BETWEEN 2 AND 64
  ),
  manual_overrides JSONB NOT NULL DEFAULT '{}'::JSONB,
  atlas_payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  verified_count INTEGER NOT NULL DEFAULT 0 CHECK (verified_count >= 0),
  retrodiction_completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT calibration_atlas_snapshots_unique_user_profile UNIQUE (user_id, profile_id)
);

CREATE INDEX IF NOT EXISTS idx_calibration_atlas_snapshots_user_updated
  ON public.calibration_atlas_snapshots (user_id, updated_at DESC);

CREATE OR REPLACE FUNCTION public.protect_calibration_atlas_identity()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.profile_id IS DISTINCT FROM OLD.profile_id THEN
    RAISE EXCEPTION 'Calibration atlas ownership and profile identity are immutable'
      USING ERRCODE = '55000';
  END IF;

  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_calibration_atlas_identity_trigger ON public.calibration_atlas_snapshots;
CREATE TRIGGER protect_calibration_atlas_identity_trigger
  BEFORE UPDATE ON public.calibration_atlas_snapshots
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_calibration_atlas_identity();

ALTER TABLE public.calibration_atlas_snapshots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS calibration_atlas_snapshots_select_own ON public.calibration_atlas_snapshots;
CREATE POLICY calibration_atlas_snapshots_select_own
  ON public.calibration_atlas_snapshots
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

REVOKE ALL ON TABLE public.calibration_atlas_snapshots FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.calibration_atlas_snapshots TO service_role;

COMMIT;
