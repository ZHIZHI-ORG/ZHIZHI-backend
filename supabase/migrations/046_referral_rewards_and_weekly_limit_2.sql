-- ============================================================
-- 046_referral_rewards_and_weekly_limit_2.sql
-- Friend Referral V2:
-- 1. Tighten weekly friend invite cap from 5 -> 2 per Hong Kong natural week.
-- 2. Extend commerce_points_ledger.type with 'referral_grant' and include it
--    in compute_transaction_consumption_milliunits FIFO prior grants.
-- 3. Add dual-sided referral reward tracking (+30 inviter / +30 invitee) on
--    invite_usages, activated once the invitee creates their owner BaZi profile.
-- 4. Add atomic post-signup redemption RPC redeem_friend_invite_code (7-day
--    window for new accounts, blocking self-invite & A<->B mutual loops).
-- ============================================================

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Extend commerce_points_ledger.type CHECK with 'referral_grant'
-- ─────────────────────────────────────────────────────────────────────────────

DO $ledger_type_check$
DECLARE
  v_conname TEXT;
BEGIN
  FOR v_conname IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.commerce_points_ledger'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%type%'
  LOOP
    EXECUTE format('ALTER TABLE public.commerce_points_ledger DROP CONSTRAINT %I', v_conname);
  END LOOP;

  ALTER TABLE public.commerce_points_ledger
    ADD CONSTRAINT commerce_points_ledger_type_check
    CHECK (type IN ('purchase', 'consume', 'refund', 'adjustment', 'welcome_grant', 'referral_grant'));
END;
$ledger_type_check$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Include 'referral_grant' in Apple FIFO consumption prior-grants pool
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.compute_transaction_consumption_milliunits(
  p_user_id UUID,
  p_transaction_id TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_purchase_row public.commerce_points_ledger%ROWTYPE;
  v_granted_pts INTEGER;
  v_prior_grants BIGINT;
  v_total_consumed BIGINT;
  v_active_reserved BIGINT;
  v_consumed_from_tx BIGINT;
BEGIN
  SELECT * INTO v_purchase_row
  FROM public.commerce_points_ledger
  WHERE user_id = p_user_id
    AND source_id = p_transaction_id
    AND type = 'purchase'
  ORDER BY created_at ASC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  v_granted_pts := GREATEST(
    1,
    COALESCE((v_purchase_row.metadata->>'requested_delta')::INTEGER, v_purchase_row.delta, 0)
  );

  SELECT COALESCE(SUM(GREATEST(0, COALESCE((metadata->>'requested_delta')::INTEGER, delta, 0))), 0)
  INTO v_prior_grants
  FROM public.commerce_points_ledger
  WHERE user_id = p_user_id
    AND type IN ('purchase', 'welcome_grant', 'referral_grant')
    AND (created_at < v_purchase_row.created_at
         OR (created_at = v_purchase_row.created_at AND id < v_purchase_row.id));

  SELECT COALESCE(SUM(ABS(delta)), 0)
  INTO v_total_consumed
  FROM public.commerce_points_ledger
  WHERE user_id = p_user_id
    AND type = 'consume';

  SELECT COALESCE(reserved_balance, 0)
  INTO v_active_reserved
  FROM public.commerce_points_balances
  WHERE user_id = p_user_id;

  v_consumed_from_tx := LEAST(
    v_granted_pts::BIGINT,
    GREATEST(0::BIGINT, (v_total_consumed + v_active_reserved) - v_prior_grants)
  );

  RETURN LEAST(100000, GREATEST(0, ROUND((v_consumed_from_tx::NUMERIC / v_granted_pts::NUMERIC) * 100000)::INTEGER));
END;
$$;

REVOKE ALL ON FUNCTION public.compute_transaction_consumption_milliunits(UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compute_transaction_consumption_milliunits(UUID, TEXT)
  TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Ensure weekly period columns/indexes exist (idempotent 010 backfill),
--    tighten user-created weekly invite codes to 2/week & extend invite_usages
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.invite_codes
  ADD COLUMN IF NOT EXISTS period_start TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS period_end TIMESTAMPTZ;

UPDATE public.invite_codes
SET
  period_start = date_trunc('week', now() AT TIME ZONE 'Asia/Hong_Kong') AT TIME ZONE 'Asia/Hong_Kong',
  period_end = (date_trunc('week', now() AT TIME ZONE 'Asia/Hong_Kong') + INTERVAL '7 days') AT TIME ZONE 'Asia/Hong_Kong',
  expires_at = COALESCE(
    expires_at,
    (date_trunc('week', now() AT TIME ZONE 'Asia/Hong_Kong') + INTERVAL '7 days') AT TIME ZONE 'Asia/Hong_Kong'
  )
WHERE created_by IS NOT NULL
  AND period_start IS NULL;

WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY created_by, period_start
      ORDER BY created_at DESC, id DESC
    ) AS rn
  FROM public.invite_codes
  WHERE created_by IS NOT NULL
    AND is_active = true
)
UPDATE public.invite_codes
SET is_active = false
WHERE id IN (SELECT id FROM ranked WHERE rn > 1);

CREATE UNIQUE INDEX IF NOT EXISTS idx_invite_codes_creator_period_active
  ON public.invite_codes(created_by, period_start)
  WHERE created_by IS NOT NULL AND is_active = true;

CREATE INDEX IF NOT EXISTS idx_invite_codes_period_end
  ON public.invite_codes(period_end)
  WHERE created_by IS NOT NULL AND is_active = true;

UPDATE public.invite_codes
SET max_uses = 2,
    note = CASE
      WHEN note = '用户生成的好友邀请码，每周5次' THEN '用户生成的好友邀请码，每周2次'
      ELSE note
    END
WHERE created_by IS NOT NULL
  AND max_uses > 2;

ALTER TABLE public.invite_usages
  ADD COLUMN IF NOT EXISTS inviter_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reward_status TEXT NOT NULL DEFAULT 'not_applicable',
  ADD COLUMN IF NOT EXISTS inviter_reward_points INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS invitee_reward_points INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reward_granted_at TIMESTAMPTZ;

ALTER TABLE public.invite_usages
  DROP CONSTRAINT IF EXISTS invite_usages_reward_status_check,
  DROP CONSTRAINT IF EXISTS invite_usages_reward_points_nonneg;

ALTER TABLE public.invite_usages
  ADD CONSTRAINT invite_usages_reward_status_check
    CHECK (reward_status IN ('not_applicable', 'pending_profile', 'granted')),
  ADD CONSTRAINT invite_usages_reward_points_nonneg
    CHECK (inviter_reward_points >= 0 AND invitee_reward_points >= 0);

UPDATE public.invite_usages iu
SET inviter_user_id = ic.created_by
FROM public.invite_codes ic
WHERE iu.invite_code_id = ic.id
  AND iu.inviter_user_id IS NULL
  AND ic.created_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_invite_usages_inviter_used_at
  ON public.invite_usages (inviter_user_id, used_at DESC)
  WHERE inviter_user_id IS NOT NULL;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Idempotent dual-sided referral settlement (+30 inviter / +30 invitee)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.settle_referral_reward_for_invitee(
  p_invitee_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_usage public.invite_usages%ROWTYPE;
  v_has_owner_profile BOOLEAN := FALSE;
  v_inviter_exists BOOLEAN := FALSE;
  v_inviter_ledger public.commerce_points_ledger%ROWTYPE;
  v_invitee_ledger public.commerce_points_ledger%ROWTYPE;
BEGIN
  IF p_invitee_user_id IS NULL THEN
    RETURN jsonb_build_object('settled', false, 'reason', 'missing_user');
  END IF;

  SELECT * INTO v_usage
  FROM public.invite_usages
  WHERE used_by_user_id = p_invitee_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('settled', false, 'reason', 'no_invite_usage');
  END IF;

  IF v_usage.reward_status = 'granted' THEN
    RETURN jsonb_build_object(
      'settled', false,
      'already_granted', true,
      'usage_id', v_usage.id,
      'inviter_reward_points', v_usage.inviter_reward_points,
      'invitee_reward_points', v_usage.invitee_reward_points
    );
  END IF;

  IF v_usage.reward_status <> 'pending_profile' OR v_usage.inviter_user_id IS NULL THEN
    RETURN jsonb_build_object('settled', false, 'reason', 'not_applicable');
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.bazi_profiles
    WHERE owner_user_id = p_invitee_user_id
      AND is_owner IS TRUE
      AND deleted_at IS NULL
  ) INTO v_has_owner_profile;

  IF NOT v_has_owner_profile THEN
    RETURN jsonb_build_object('settled', false, 'reason', 'owner_profile_missing');
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.users
    WHERE id = v_usage.inviter_user_id
      AND deleted_at IS NULL
  ) INTO v_inviter_exists;

  IF v_inviter_exists AND v_usage.inviter_reward_points > 0 THEN
    SELECT * INTO v_inviter_ledger
    FROM public.apply_commerce_points_delta(
      v_usage.inviter_user_id,
      'referral_grant',
      v_usage.inviter_reward_points,
      'friend_referral_inviter',
      v_usage.id::TEXT,
      'referral_inviter:' || v_usage.id::TEXT,
      jsonb_build_object(
        'invite_usage_id', v_usage.id,
        'invite_code_id', v_usage.invite_code_id,
        'invited_user_id', p_invitee_user_id
      )
    );
  END IF;

  IF v_usage.invitee_reward_points > 0 THEN
    SELECT * INTO v_invitee_ledger
    FROM public.apply_commerce_points_delta(
      p_invitee_user_id,
      'referral_grant',
      v_usage.invitee_reward_points,
      'friend_referral_invitee',
      v_usage.id::TEXT,
      'referral_invitee:' || v_usage.id::TEXT,
      jsonb_build_object(
        'invite_usage_id', v_usage.id,
        'invite_code_id', v_usage.invite_code_id,
        'inviter_user_id', v_usage.inviter_user_id
      )
    );
  END IF;

  UPDATE public.invite_usages
  SET reward_status = 'granted',
      reward_granted_at = NOW()
  WHERE id = v_usage.id;

  RETURN jsonb_build_object(
    'settled', true,
    'usage_id', v_usage.id,
    'inviter_user_id', v_usage.inviter_user_id,
    'invitee_user_id', p_invitee_user_id,
    'inviter_reward_points', v_usage.inviter_reward_points,
    'invitee_reward_points', v_usage.invitee_reward_points,
    'invitee_balance_after', COALESCE(v_invitee_ledger.balance_after, 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.settle_referral_reward_for_invitee(UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_referral_reward_for_invitee(UUID)
  TO service_role;

-- Trigger automatic settlement as soon as the invitee creates their owner BaZi profile
CREATE OR REPLACE FUNCTION public.trg_settle_referral_on_owner_bazi()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.is_owner IS TRUE AND NEW.deleted_at IS NULL THEN
    PERFORM public.settle_referral_reward_for_invitee(NEW.owner_user_id);
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_settle_referral_on_owner_bazi()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_settle_referral_on_owner_bazi()
  TO service_role;

DROP TRIGGER IF EXISTS trg_bazi_profiles_settle_referral_reward ON public.bazi_profiles;
CREATE TRIGGER trg_bazi_profiles_settle_referral_reward
  AFTER INSERT OR UPDATE OF is_owner ON public.bazi_profiles
  FOR EACH ROW
  WHEN (NEW.is_owner IS TRUE AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION public.trg_settle_referral_on_owner_bazi();

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Update create_business_user to enforce 2/week per inviter & 30/30 reward
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.create_business_user(
  p_user_id UUID,
  p_email TEXT,
  p_display_name TEXT,
  p_email_verified BOOLEAN,
  p_invite_code_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user public.users;
  v_code public.invite_codes;
  v_used INTEGER;
  v_limit INTEGER;
  v_week_start TIMESTAMPTZ;
BEGIN
  INSERT INTO public.users(id, email, display_name, is_active, is_email_verified, bazi_profile_count)
  VALUES (p_user_id, p_email, p_display_name, true, p_email_verified, 0)
  RETURNING * INTO v_user;

  IF p_invite_code_id IS NOT NULL THEN
    SELECT * INTO v_code
    FROM public.invite_codes
    WHERE id = p_invite_code_id
    FOR UPDATE;

    IF NOT FOUND
       OR NOT v_code.is_active
       OR (v_code.expires_at IS NOT NULL AND v_code.expires_at <= clock_timestamp()) THEN
      RAISE EXCEPTION 'invite no longer available' USING ERRCODE = '22023';
    END IF;

    IF v_code.created_by IS NOT NULL AND v_code.created_by = p_user_id THEN
      RAISE EXCEPTION 'SELF_INVITE_FORBIDDEN' USING ERRCODE = '22023';
    END IF;

    v_used := v_code.used_count;
    v_limit := v_code.max_uses;

    IF v_code.created_by IS NOT NULL THEN
      v_limit := LEAST(CASE WHEN v_code.max_uses = -1 THEN 2 ELSE v_code.max_uses END, 2);
      v_week_start := date_trunc('week', clock_timestamp() AT TIME ZONE 'Asia/Hong_Kong') AT TIME ZONE 'Asia/Hong_Kong';

      SELECT count(*) INTO v_used
      FROM public.invite_usages iu
      JOIN public.invite_codes ic ON ic.id = iu.invite_code_id
      WHERE ic.created_by = v_code.created_by
        AND iu.used_at >= v_week_start;
    END IF;

    IF v_limit <> -1 AND v_used >= v_limit THEN
      RAISE EXCEPTION 'INVITE_WEEKLY_LIMIT_REACHED' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.invite_usages (
      invite_code_id,
      used_by_user_id,
      inviter_user_id,
      reward_status,
      inviter_reward_points,
      invitee_reward_points
    )
    VALUES (
      v_code.id,
      p_user_id,
      v_code.created_by,
      CASE WHEN v_code.created_by IS NOT NULL THEN 'pending_profile' ELSE 'not_applicable' END,
      CASE WHEN v_code.created_by IS NOT NULL THEN 30 ELSE 0 END,
      CASE WHEN v_code.created_by IS NOT NULL THEN 30 ELSE 0 END
    );

    UPDATE public.invite_codes
    SET used_count = used_count + 1
    WHERE id = v_code.id;
  END IF;

  RETURN to_jsonb(v_user);
END;
$$;

REVOKE ALL ON FUNCTION public.create_business_user(UUID, TEXT, TEXT, BOOLEAN, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_business_user(UUID, TEXT, TEXT, BOOLEAN, UUID)
  TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Post-signup friend invite redemption RPC (7-day window, anti-loop)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.redeem_friend_invite_code(
  p_user_id UUID,
  p_code TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_code public.invite_codes%ROWTYPE;
  v_usage public.invite_usages%ROWTYPE;
  v_normalized_code TEXT;
  v_week_start TIMESTAMPTZ;
  v_used INTEGER;
  v_limit INTEGER;
  v_settlement JSONB;
  v_balance INTEGER := 0;
  v_reserved INTEGER := 0;
BEGIN
  v_normalized_code := upper(btrim(COALESCE(p_code, '')));
  IF p_user_id IS NULL OR length(v_normalized_code) = 0 THEN
    RAISE EXCEPTION 'INVALID_FRIEND_INVITE_CODE' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_user
  FROM public.users
  WHERE id = p_user_id
    AND deleted_at IS NULL
    AND is_active IS TRUE
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'USER_NOT_FOUND' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.invite_usages
    WHERE used_by_user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'INVITE_ALREADY_REDEEMED' USING ERRCODE = '23505';
  END IF;

  IF clock_timestamp() > (v_user.created_at + INTERVAL '7 days') THEN
    RAISE EXCEPTION 'INVITE_REDEEM_WINDOW_EXPIRED' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_code
  FROM public.invite_codes
  WHERE code = v_normalized_code
  FOR UPDATE;

  IF NOT FOUND OR NOT v_code.is_active OR v_code.created_by IS NULL THEN
    RAISE EXCEPTION 'INVALID_FRIEND_INVITE_CODE' USING ERRCODE = '22023';
  END IF;

  IF v_code.expires_at IS NOT NULL AND v_code.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'INVITE_CODE_EXPIRED' USING ERRCODE = '22023';
  END IF;

  IF v_code.created_by = p_user_id THEN
    RAISE EXCEPTION 'SELF_INVITE_FORBIDDEN' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.invite_usages iu
    JOIN public.invite_codes ic ON ic.id = iu.invite_code_id
    WHERE iu.used_by_user_id = v_code.created_by
      AND (iu.inviter_user_id = p_user_id OR ic.created_by = p_user_id)
  ) THEN
    RAISE EXCEPTION 'MUTUAL_INVITE_FORBIDDEN' USING ERRCODE = '22023';
  END IF;

  v_limit := LEAST(CASE WHEN v_code.max_uses = -1 THEN 2 ELSE v_code.max_uses END, 2);
  v_week_start := date_trunc('week', clock_timestamp() AT TIME ZONE 'Asia/Hong_Kong') AT TIME ZONE 'Asia/Hong_Kong';

  SELECT count(*) INTO v_used
  FROM public.invite_usages iu
  JOIN public.invite_codes ic ON ic.id = iu.invite_code_id
  WHERE ic.created_by = v_code.created_by
    AND iu.used_at >= v_week_start;

  IF v_used >= v_limit THEN
    RAISE EXCEPTION 'INVITE_WEEKLY_LIMIT_REACHED' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.invite_usages (
    invite_code_id,
    used_by_user_id,
    inviter_user_id,
    reward_status,
    inviter_reward_points,
    invitee_reward_points
  )
  VALUES (
    v_code.id,
    p_user_id,
    v_code.created_by,
    'pending_profile',
    30,
    30
  )
  RETURNING * INTO v_usage;

  UPDATE public.invite_codes
  SET used_count = used_count + 1
  WHERE id = v_code.id;

  v_settlement := public.settle_referral_reward_for_invitee(p_user_id);

  SELECT COALESCE(balance, 0), COALESCE(reserved_balance, 0)
  INTO v_balance, v_reserved
  FROM public.commerce_points_balances
  WHERE user_id = p_user_id;

  RETURN jsonb_build_object(
    'redeemed', true,
    'usage_id', v_usage.id,
    'invite_code', v_code.code,
    'inviter_user_id', v_code.created_by,
    'reward_status', CASE
      WHEN COALESCE((v_settlement->>'settled')::BOOLEAN, false) THEN 'granted'
      ELSE 'pending_profile'
    END,
    'inviter_reward_points', 30,
    'invitee_reward_points', 30,
    'balance', COALESCE(v_balance, 0),
    'available_balance', GREATEST(0, COALESCE(v_balance, 0) - COALESCE(v_reserved, 0))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_friend_invite_code(UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_friend_invite_code(UUID, TEXT)
  TO service_role;

COMMIT;
