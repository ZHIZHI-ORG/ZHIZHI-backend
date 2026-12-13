-- ============================================================
-- 044_two_phase_credits_ledger_and_apple_consumption.sql
-- M1 Commerce & Credits Plumbing:
-- 1. Extend commerce_points_ledger.type with 'welcome_grant'.
-- 2. Add reserved_balance on commerce_points_balances with balance >= reserved_balance.
-- 3. Create commerce_points_reservations + atomic RESERVE / COMMIT / RELEASE / REAP RPCs.
-- 4. Update process_commerce_transaction:
--    - One-time +120 welcome credits on first active annual membership (clawback on revocation).
--    - Cap consumable refund recovery at (balance - reserved_balance).
-- 5. Create commerce_apple_consumption_logs + FIFO consumption milliunits calculator.
-- ============================================================

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Extend commerce_points_ledger.type CHECK with 'welcome_grant'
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
    CHECK (type IN ('purchase', 'consume', 'refund', 'adjustment', 'welcome_grant'));
END;
$ledger_type_check$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Reserved balance & two-phase reservations table
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.commerce_points_balances
  ADD COLUMN IF NOT EXISTS reserved_balance INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.commerce_points_balances
  DROP CONSTRAINT IF EXISTS commerce_points_balances_reserved_nonneg,
  DROP CONSTRAINT IF EXISTS commerce_points_balances_balance_ge_reserved;

ALTER TABLE public.commerce_points_balances
  ADD CONSTRAINT commerce_points_balances_reserved_nonneg CHECK (reserved_balance >= 0),
  ADD CONSTRAINT commerce_points_balances_balance_ge_reserved CHECK (balance >= reserved_balance);

CREATE TABLE IF NOT EXISTS public.commerce_points_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 1 AND 256),
  sku TEXT NOT NULL CHECK (length(btrim(sku)) BETWEEN 1 AND 128),
  amount INTEGER NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL CHECK (status IN ('reserved', 'committed', 'released', 'expired')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  expires_at TIMESTAMPTZ NOT NULL,
  ledger_entry_id UUID REFERENCES public.commerce_points_ledger(id) ON DELETE SET NULL,
  release_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_commerce_points_reservations_expires
  ON public.commerce_points_reservations (expires_at)
  WHERE status = 'reserved';

CREATE INDEX IF NOT EXISTS idx_commerce_points_reservations_user_created
  ON public.commerce_points_reservations (user_id, created_at DESC);

ALTER TABLE public.commerce_points_reservations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS commerce_points_reservations_select_own ON public.commerce_points_reservations;
CREATE POLICY commerce_points_reservations_select_own
  ON public.commerce_points_reservations
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

REVOKE ALL ON TABLE public.commerce_points_reservations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commerce_points_reservations TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Update apply_commerce_points_delta to respect reserved_balance
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.apply_commerce_points_delta(
  p_user_id UUID,
  p_type TEXT,
  p_delta INTEGER,
  p_source TEXT,
  p_source_id TEXT,
  p_idempotency_key TEXT,
  p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS public.commerce_points_ledger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  existing_row public.commerce_points_ledger;
  current_balance INTEGER;
  current_reserved INTEGER;
  current_refund_debt INTEGER;
  next_balance INTEGER;
  inserted_row public.commerce_points_ledger;
BEGIN
  SELECT *
  INTO existing_row
  FROM public.commerce_points_ledger
  WHERE user_id = p_user_id
    AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN existing_row;
  END IF;

  IF p_type = 'consume' THEN
    INSERT INTO public.commerce_points_refund_debts (user_id, points_owed)
    VALUES (p_user_id, 0)
    ON CONFLICT (user_id) DO NOTHING;

    SELECT points_owed
    INTO current_refund_debt
    FROM public.commerce_points_refund_debts
    WHERE user_id = p_user_id
    FOR UPDATE;

    IF current_refund_debt > 0 THEN
      RAISE EXCEPTION 'POINTS_REFUND_DEBT';
    END IF;
  END IF;

  INSERT INTO public.commerce_points_balances (user_id, balance, reserved_balance)
  VALUES (p_user_id, 0, 0)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT balance, reserved_balance
  INTO current_balance, current_reserved
  FROM public.commerce_points_balances
  WHERE user_id = p_user_id
  FOR UPDATE;

  next_balance := current_balance + p_delta;
  IF next_balance < 0 OR (p_delta < 0 AND next_balance < current_reserved) THEN
    RAISE EXCEPTION 'INSUFFICIENT_POINTS';
  END IF;

  UPDATE public.commerce_points_balances
  SET balance = next_balance,
      updated_at = NOW()
  WHERE user_id = p_user_id;

  INSERT INTO public.commerce_points_ledger (
    user_id, type, delta, balance_after, source, source_id, idempotency_key, metadata
  )
  VALUES (
    p_user_id, p_type, p_delta, next_balance, p_source, p_source_id, p_idempotency_key,
    COALESCE(p_metadata, '{}'::jsonb)
  )
  RETURNING * INTO inserted_row;

  RETURN inserted_row;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_commerce_points_delta(UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_commerce_points_delta(UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, JSONB)
  TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Two-phase credits reservation RPCs (RESERVE / COMMIT / RELEASE / REAP)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.reserve_commerce_points(
  p_user_id UUID,
  p_idempotency_key TEXT,
  p_sku TEXT,
  p_amount INTEGER,
  p_ttl_seconds INTEGER DEFAULT 300,
  p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
  v_existing public.commerce_points_reservations%ROWTYPE;
  v_balance INTEGER;
  v_reserved INTEGER;
  v_refund_debt INTEGER;
  v_created public.commerce_points_reservations%ROWTYPE;
BEGIN
  IF p_user_id IS NULL
     OR p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0
     OR p_sku IS NULL OR length(btrim(p_sku)) = 0
     OR p_amount IS NULL OR p_amount <= 0
     OR p_ttl_seconds IS NULL OR p_ttl_seconds NOT BETWEEN 30 AND 1800 THEN
    RAISE EXCEPTION 'INVALID_RESERVATION_INPUT' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_existing
  FROM public.commerce_points_reservations
  WHERE user_id = p_user_id
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    SELECT balance, reserved_balance
    INTO v_balance, v_reserved
    FROM public.commerce_points_balances
    WHERE user_id = p_user_id;

    RETURN jsonb_build_object(
      'reservation_id', v_existing.id,
      'status', v_existing.status,
      'amount', v_existing.amount,
      'sku', v_existing.sku,
      'idempotent', true,
      'balance', COALESCE(v_balance, 0),
      'reserved_balance', COALESCE(v_reserved, 0),
      'available_balance', GREATEST(0, COALESCE(v_balance, 0) - COALESCE(v_reserved, 0)),
      'ledger_entry_id', v_existing.ledger_entry_id
    );
  END IF;

  INSERT INTO public.commerce_points_refund_debts (user_id, points_owed)
  VALUES (p_user_id, 0)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT points_owed INTO v_refund_debt
  FROM public.commerce_points_refund_debts
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF v_refund_debt > 0 THEN
    RAISE EXCEPTION 'POINTS_REFUND_DEBT';
  END IF;

  INSERT INTO public.commerce_points_balances (user_id, balance, reserved_balance)
  VALUES (p_user_id, 0, 0)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT balance, reserved_balance
  INTO v_balance, v_reserved
  FROM public.commerce_points_balances
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF (v_balance - v_reserved) < p_amount THEN
    RAISE EXCEPTION 'INSUFFICIENT_POINTS';
  END IF;

  UPDATE public.commerce_points_balances
  SET reserved_balance = reserved_balance + p_amount,
      updated_at = v_now
  WHERE user_id = p_user_id
  RETURNING balance, reserved_balance INTO v_balance, v_reserved;

  INSERT INTO public.commerce_points_reservations (
    user_id, idempotency_key, sku, amount, status, metadata, expires_at
  )
  VALUES (
    p_user_id, p_idempotency_key, p_sku, p_amount, 'reserved',
    COALESCE(p_metadata, '{}'::jsonb), v_now + make_interval(secs => p_ttl_seconds)
  )
  RETURNING * INTO v_created;

  RETURN jsonb_build_object(
    'reservation_id', v_created.id,
    'status', v_created.status,
    'amount', v_created.amount,
    'sku', v_created.sku,
    'idempotent', false,
    'balance', v_balance,
    'reserved_balance', v_reserved,
    'available_balance', GREATEST(0, v_balance - v_reserved),
    'ledger_entry_id', NULL
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.commit_commerce_points_reservation(
  p_user_id UUID,
  p_reservation_id UUID,
  p_source TEXT,
  p_source_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
  v_res public.commerce_points_reservations%ROWTYPE;
  v_balance INTEGER;
  v_reserved INTEGER;
  v_ledger public.commerce_points_ledger%ROWTYPE;
BEGIN
  SELECT * INTO v_res
  FROM public.commerce_points_reservations
  WHERE id = p_reservation_id
    AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESERVATION_NOT_FOUND';
  END IF;

  IF v_res.status = 'committed' THEN
    SELECT balance, reserved_balance INTO v_balance, v_reserved
    FROM public.commerce_points_balances WHERE user_id = p_user_id;

    RETURN jsonb_build_object(
      'reservation_id', v_res.id,
      'status', v_res.status,
      'ledger_entry_id', v_res.ledger_entry_id,
      'balance', COALESCE(v_balance, 0),
      'reserved_balance', COALESCE(v_reserved, 0),
      'available_balance', GREATEST(0, COALESCE(v_balance, 0) - COALESCE(v_reserved, 0))
    );
  END IF;

  IF v_res.status <> 'reserved' THEN
    RAISE EXCEPTION 'RESERVATION_NOT_ACTIVE';
  END IF;

  SELECT balance, reserved_balance
  INTO v_balance, v_reserved
  FROM public.commerce_points_balances
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF v_reserved < v_res.amount OR v_balance < v_res.amount THEN
    RAISE EXCEPTION 'INSUFFICIENT_RESERVED_POINTS';
  END IF;

  UPDATE public.commerce_points_balances
  SET balance = balance - v_res.amount,
      reserved_balance = reserved_balance - v_res.amount,
      updated_at = v_now
  WHERE user_id = p_user_id
  RETURNING balance, reserved_balance INTO v_balance, v_reserved;

  INSERT INTO public.commerce_points_ledger (
    user_id, type, delta, balance_after, source, source_id, idempotency_key, metadata
  )
  VALUES (
    p_user_id, 'consume', -v_res.amount, v_balance,
    COALESCE(NULLIF(btrim(p_source), ''), v_res.sku),
    p_source_id,
    'reservation:' || v_res.id::TEXT,
    COALESCE(v_res.metadata, '{}'::jsonb) || jsonb_build_object(
      'sku', v_res.sku,
      'reservation_id', v_res.id
    )
  )
  RETURNING * INTO v_ledger;

  UPDATE public.commerce_points_reservations
  SET status = 'committed',
      ledger_entry_id = v_ledger.id,
      updated_at = v_now
  WHERE id = v_res.id;

  RETURN jsonb_build_object(
    'reservation_id', v_res.id,
    'status', 'committed',
    'ledger_entry_id', v_ledger.id,
    'balance', v_balance,
    'reserved_balance', v_reserved,
    'available_balance', GREATEST(0, v_balance - v_reserved)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.release_commerce_points_reservation(
  p_user_id UUID,
  p_reservation_id UUID,
  p_reason TEXT DEFAULT 'generation_failed'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
  v_res public.commerce_points_reservations%ROWTYPE;
  v_balance INTEGER;
  v_reserved INTEGER;
BEGIN
  SELECT * INTO v_res
  FROM public.commerce_points_reservations
  WHERE id = p_reservation_id
    AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESERVATION_NOT_FOUND';
  END IF;

  IF v_res.status IN ('released', 'expired', 'committed') THEN
    SELECT balance, reserved_balance INTO v_balance, v_reserved
    FROM public.commerce_points_balances WHERE user_id = p_user_id;

    RETURN jsonb_build_object(
      'reservation_id', v_res.id,
      'status', v_res.status,
      'released', false,
      'balance', COALESCE(v_balance, 0),
      'reserved_balance', COALESCE(v_reserved, 0),
      'available_balance', GREATEST(0, COALESCE(v_balance, 0) - COALESCE(v_reserved, 0))
    );
  END IF;

  SELECT balance, reserved_balance
  INTO v_balance, v_reserved
  FROM public.commerce_points_balances
  WHERE user_id = p_user_id
  FOR UPDATE;

  UPDATE public.commerce_points_balances
  SET reserved_balance = GREATEST(0, reserved_balance - v_res.amount),
      updated_at = v_now
  WHERE user_id = p_user_id
  RETURNING balance, reserved_balance INTO v_balance, v_reserved;

  UPDATE public.commerce_points_reservations
  SET status = 'released',
      release_reason = left(COALESCE(p_reason, 'generation_failed'), 128),
      updated_at = v_now
  WHERE id = v_res.id;

  RETURN jsonb_build_object(
    'reservation_id', v_res.id,
    'status', 'released',
    'released', true,
    'balance', v_balance,
    'reserved_balance', v_reserved,
    'available_balance', GREATEST(0, v_balance - v_reserved)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.reap_expired_commerce_reservations(
  p_limit INTEGER DEFAULT 100
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
  v_row RECORD;
  v_reaped INTEGER := 0;
BEGIN
  FOR v_row IN
    SELECT id, user_id, amount
    FROM public.commerce_points_reservations
    WHERE status = 'reserved'
      AND expires_at <= v_now
    ORDER BY expires_at ASC
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 100), 1000))
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.commerce_points_balances
    SET reserved_balance = GREATEST(0, reserved_balance - v_row.amount),
        updated_at = v_now
    WHERE user_id = v_row.user_id;

    UPDATE public.commerce_points_reservations
    SET status = 'expired',
        release_reason = 'lease_expired',
        updated_at = v_now
    WHERE id = v_row.id;

    v_reaped := v_reaped + 1;
  END LOOP;

  RETURN v_reaped;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_commerce_points(UUID, TEXT, TEXT, INTEGER, INTEGER, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_commerce_points(UUID, TEXT, TEXT, INTEGER, INTEGER, JSONB)
  TO service_role;

REVOKE ALL ON FUNCTION public.commit_commerce_points_reservation(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_commerce_points_reservation(UUID, UUID, TEXT, TEXT)
  TO service_role;

REVOKE ALL ON FUNCTION public.release_commerce_points_reservation(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_commerce_points_reservation(UUID, UUID, TEXT)
  TO service_role;

REVOKE ALL ON FUNCTION public.reap_expired_commerce_reservations(INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reap_expired_commerce_reservations(INTEGER)
  TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Update process_commerce_transaction: annual +120 welcome grant & reserved-safe refunds
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.process_commerce_transaction(
  p_user_id UUID,
  p_transaction_id TEXT,
  p_original_transaction_id TEXT,
  p_product_id TEXT,
  p_product_type TEXT,
  p_app_account_token UUID,
  p_purchase_date TIMESTAMPTZ,
  p_environment TEXT,
  p_signed_transaction_info TEXT,
  p_verification_source TEXT,
  p_raw_payload JSONB,
  p_membership_status TEXT DEFAULT NULL,
  p_membership_tier TEXT DEFAULT NULL,
  p_expires_at TIMESTAMPTZ DEFAULT NULL,
  p_revoked_at TIMESTAMPTZ DEFAULT NULL,
  p_will_auto_renew BOOLEAN DEFAULT false,
  p_grace_period_expires_at TIMESTAMPTZ DEFAULT NULL,
  p_points_delta INTEGER DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  account_row commerce_accounts;
  existing_transaction commerce_transactions;
  membership_row commerce_memberships;
  current_membership_purchase_date TIMESTAMPTZ;
  ledger_row commerce_points_ledger;
  welcome_ledger_row commerce_points_ledger;
  prior_welcome_row commerce_points_ledger;
  current_balance INTEGER;
  current_reserved INTEGER;
  recoverable_balance INTEGER;
  current_refund_debt INTEGER;
  effective_points_delta INTEGER;
  debt_repaid INTEGER := 0;
  unrecovered_points INTEGER := 0;
  incoming_event_at TIMESTAMPTZ;
  incoming_priority SMALLINT;
  should_project_membership BOOLEAN := false;
  is_duplicate BOOLEAN := false;
  points_idempotency_key TEXT;
  welcome_clawback_key TEXT;
BEGIN
  IF p_product_type NOT IN ('membership', 'points') THEN
    RAISE EXCEPTION 'UNSUPPORTED_COMMERCE_PRODUCT_TYPE';
  END IF;

  INSERT INTO commerce_accounts (user_id, app_account_token)
  VALUES (p_user_id, p_app_account_token)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO account_row
  FROM commerce_accounts
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF account_row.app_account_token <> p_app_account_token THEN
    RAISE EXCEPTION 'APP_ACCOUNT_TOKEN_MISMATCH';
  END IF;

  SELECT * INTO existing_transaction
  FROM commerce_transactions
  WHERE transaction_id = p_transaction_id
  FOR UPDATE;

  IF FOUND THEN
    is_duplicate := true;
    IF existing_transaction.user_id <> p_user_id
       OR existing_transaction.product_id <> p_product_id
       OR existing_transaction.original_transaction_id <> p_original_transaction_id
       OR existing_transaction.app_account_token <> p_app_account_token THEN
      RAISE EXCEPTION 'COMMERCE_TRANSACTION_OWNERSHIP_MISMATCH';
    END IF;

    UPDATE commerce_transactions
    SET signed_transaction_info = p_signed_transaction_info,
        verification_source = p_verification_source,
        raw_payload = COALESCE(p_raw_payload, '{}'::jsonb),
        environment = p_environment,
        processed_at = NOW()
    WHERE transaction_id = p_transaction_id;
  ELSE
    INSERT INTO commerce_transactions (
      transaction_id, original_transaction_id, user_id, product_id, product_type,
      app_account_token, purchase_date, environment, signed_transaction_info,
      verification_source, raw_payload
    )
    VALUES (
      p_transaction_id, p_original_transaction_id, p_user_id, p_product_id, p_product_type,
      p_app_account_token, p_purchase_date, p_environment, p_signed_transaction_info,
      p_verification_source, COALESCE(p_raw_payload, '{}'::jsonb)
    );
  END IF;

  IF p_product_type = 'membership' THEN
    IF p_membership_status IS NULL
       OR p_membership_status NOT IN ('inactive', 'active', 'grace_period', 'billing_retry', 'revoked') THEN
      RAISE EXCEPTION 'INVALID_MEMBERSHIP_STATUS';
    END IF;

    incoming_event_at := COALESCE(
      CASE
        WHEN COALESCE(p_raw_payload#>>'{notificationContext,signedDate}', '') ~ '^[0-9]+(\.[0-9]+)?$'
          THEN to_timestamp((p_raw_payload#>>'{notificationContext,signedDate}')::NUMERIC / 1000.0)
        ELSE NULL
      END,
      CASE
        WHEN COALESCE(p_raw_payload->>'signedDate', '') ~ '^[0-9]+(\.[0-9]+)?$'
          THEN to_timestamp((p_raw_payload->>'signedDate')::NUMERIC / 1000.0)
        ELSE NULL
      END,
      p_revoked_at,
      p_purchase_date
    );
    incoming_priority := CASE p_membership_status
      WHEN 'revoked' THEN 100
      WHEN 'active' THEN 40
      WHEN 'grace_period' THEN 30
      WHEN 'billing_retry' THEN 20
      WHEN 'inactive' THEN 10
      ELSE 0
    END;

    SELECT * INTO membership_row
    FROM commerce_memberships
    WHERE user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
      should_project_membership := true;
    ELSE
      SELECT purchase_date INTO current_membership_purchase_date
      FROM commerce_transactions
      WHERE transaction_id = membership_row.transaction_id;

      IF membership_row.original_transaction_id IS DISTINCT FROM p_original_transaction_id THEN
        should_project_membership := p_membership_status IN ('active', 'grace_period', 'billing_retry')
          AND p_purchase_date > COALESCE(current_membership_purchase_date, '-infinity'::TIMESTAMPTZ);
      ELSIF p_purchase_date > COALESCE(current_membership_purchase_date, '-infinity'::TIMESTAMPTZ) THEN
        should_project_membership := true;
      ELSIF p_transaction_id = membership_row.transaction_id
            AND p_verification_source LIKE 'apple_server_notification:%' THEN
        should_project_membership := incoming_event_at > COALESCE(membership_row.state_event_at, '-infinity'::TIMESTAMPTZ)
          OR (
            incoming_event_at = membership_row.state_event_at
            AND incoming_priority >= membership_row.state_priority
          );
      END IF;
    END IF;

    IF should_project_membership THEN
      INSERT INTO commerce_memberships (
        user_id, status, tier, product_id, original_transaction_id, transaction_id,
        expires_at, environment, will_auto_renew, grace_period_expires_at, revoked_at,
        raw_transaction, state_event_at, state_priority, last_notification_uuid, last_notification_type
      )
      VALUES (
        p_user_id, p_membership_status, p_membership_tier, p_product_id, p_original_transaction_id,
        p_transaction_id, p_expires_at, p_environment, p_will_auto_renew, p_grace_period_expires_at,
        p_revoked_at, COALESCE(p_raw_payload, '{}'::jsonb), incoming_event_at, incoming_priority,
        p_raw_payload#>>'{notificationContext,notificationUUID}',
        p_raw_payload#>>'{notificationContext,notificationType}'
      )
      ON CONFLICT (user_id) DO UPDATE SET
        status = EXCLUDED.status,
        tier = EXCLUDED.tier,
        product_id = EXCLUDED.product_id,
        original_transaction_id = EXCLUDED.original_transaction_id,
        transaction_id = EXCLUDED.transaction_id,
        expires_at = EXCLUDED.expires_at,
        environment = EXCLUDED.environment,
        will_auto_renew = EXCLUDED.will_auto_renew,
        grace_period_expires_at = EXCLUDED.grace_period_expires_at,
        revoked_at = EXCLUDED.revoked_at,
        raw_transaction = EXCLUDED.raw_transaction,
        state_event_at = EXCLUDED.state_event_at,
        state_priority = EXCLUDED.state_priority,
        last_notification_uuid = COALESCE(EXCLUDED.last_notification_uuid, commerce_memberships.last_notification_uuid),
        last_notification_type = COALESCE(EXCLUDED.last_notification_type, commerce_memberships.last_notification_type),
        updated_at = NOW()
      RETURNING * INTO membership_row;
    END IF;

    -- One-time +120 welcome credits on first active annual subscription
    IF p_product_id = 'com.zhizhi.membership.yearly'
       AND p_membership_status = 'active'
       AND p_revoked_at IS NULL THEN
      SELECT * INTO prior_welcome_row
      FROM commerce_points_ledger
      WHERE user_id = p_user_id
        AND idempotency_key = 'welcome_grant:annual';

      IF NOT FOUND THEN
        SELECT * INTO welcome_ledger_row
        FROM apply_commerce_points_delta(
          p_user_id,
          'welcome_grant',
          120,
          'annual_membership_welcome',
          p_original_transaction_id,
          'welcome_grant:annual',
          jsonb_build_object(
            'product_id', p_product_id,
            'transaction_id', p_transaction_id,
            'original_transaction_id', p_original_transaction_id
          )
        );
      END IF;
    ELSIF p_product_id = 'com.zhizhi.membership.yearly'
          AND p_membership_status = 'revoked' THEN
      -- Claw back the +120 welcome grant if this annual subscription was refunded
      SELECT * INTO prior_welcome_row
      FROM commerce_points_ledger
      WHERE user_id = p_user_id
        AND idempotency_key = 'welcome_grant:annual'
        AND source_id = p_original_transaction_id;

      welcome_clawback_key := 'welcome_clawback:' || p_original_transaction_id;
      IF FOUND AND NOT EXISTS (
        SELECT 1 FROM commerce_points_ledger
        WHERE user_id = p_user_id AND idempotency_key = welcome_clawback_key
      ) THEN
        INSERT INTO commerce_points_balances (user_id, balance, reserved_balance)
        VALUES (p_user_id, 0, 0)
        ON CONFLICT (user_id) DO NOTHING;

        SELECT balance, reserved_balance INTO current_balance, current_reserved
        FROM commerce_points_balances WHERE user_id = p_user_id FOR UPDATE;

        recoverable_balance := GREATEST(0, current_balance - current_reserved);
        effective_points_delta := -LEAST(recoverable_balance, 120);
        unrecovered_points := 120 - ABS(effective_points_delta);

        IF unrecovered_points > 0 THEN
          INSERT INTO commerce_points_refund_debts (user_id, points_owed)
          VALUES (p_user_id, unrecovered_points)
          ON CONFLICT (user_id) DO UPDATE SET
            points_owed = commerce_points_refund_debts.points_owed + unrecovered_points,
            updated_at = NOW();
        END IF;

        SELECT * INTO welcome_ledger_row
        FROM apply_commerce_points_delta(
          p_user_id,
          'refund',
          effective_points_delta,
          'annual_welcome_clawback',
          p_transaction_id,
          welcome_clawback_key,
          jsonb_build_object(
            'product_id', p_product_id,
            'original_transaction_id', p_original_transaction_id,
            'requested_delta', -120,
            'unrecovered_points', unrecovered_points
          )
        );
      END IF;
    END IF;

    RETURN jsonb_build_object(
      'duplicate', is_duplicate,
      'membership', to_jsonb(membership_row),
      'points', NULL,
      'welcome_grant', CASE WHEN welcome_ledger_row.id IS NOT NULL THEN to_jsonb(welcome_ledger_row) ELSE NULL END
    );
  END IF;

  IF p_points_delta IS NULL OR p_points_delta = 0 THEN
    RAISE EXCEPTION 'INVALID_POINTS_DELTA';
  END IF;

  points_idempotency_key := CASE WHEN p_points_delta < 0 THEN 'refund:' ELSE 'purchase:' END || p_transaction_id;
  SELECT * INTO ledger_row
  FROM commerce_points_ledger
  WHERE user_id = p_user_id
    AND idempotency_key = points_idempotency_key;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'duplicate', true,
      'membership', NULL,
      'points', to_jsonb(ledger_row)
    );
  END IF;

  INSERT INTO commerce_points_refund_debts (user_id, points_owed)
  VALUES (p_user_id, 0)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT points_owed INTO current_refund_debt
  FROM commerce_points_refund_debts
  WHERE user_id = p_user_id
  FOR UPDATE;

  effective_points_delta := p_points_delta;
  IF p_points_delta < 0 THEN
    INSERT INTO commerce_points_balances (user_id, balance, reserved_balance)
    VALUES (p_user_id, 0, 0)
    ON CONFLICT (user_id) DO NOTHING;

    SELECT balance, reserved_balance
    INTO current_balance, current_reserved
    FROM commerce_points_balances
    WHERE user_id = p_user_id
    FOR UPDATE;

    recoverable_balance := GREATEST(0, current_balance - current_reserved);
    effective_points_delta := -LEAST(recoverable_balance, ABS(p_points_delta));
    unrecovered_points := ABS(p_points_delta) - ABS(effective_points_delta);
    IF unrecovered_points > 0 THEN
      UPDATE commerce_points_refund_debts
      SET points_owed = points_owed + unrecovered_points,
          updated_at = NOW()
      WHERE user_id = p_user_id;
    END IF;
  ELSIF current_refund_debt > 0 THEN
    debt_repaid := LEAST(current_refund_debt, p_points_delta);
    effective_points_delta := p_points_delta - debt_repaid;
    UPDATE commerce_points_refund_debts
    SET points_owed = points_owed - debt_repaid,
        updated_at = NOW()
    WHERE user_id = p_user_id;
  END IF;

  SELECT * INTO ledger_row
  FROM apply_commerce_points_delta(
    p_user_id,
    CASE WHEN p_points_delta < 0 THEN 'refund' ELSE 'purchase' END,
    effective_points_delta,
    'storekit_transaction',
    p_transaction_id,
    points_idempotency_key,
    jsonb_build_object(
      'product_id', p_product_id,
      'original_transaction_id', p_original_transaction_id,
      'requested_delta', p_points_delta,
      'debt_repaid', debt_repaid,
      'unrecovered_points', unrecovered_points
    )
  );

  RETURN jsonb_build_object(
    'duplicate', is_duplicate,
    'membership', NULL,
    'points', to_jsonb(ledger_row)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.process_commerce_transaction(
  UUID, TEXT, TEXT, TEXT, TEXT, UUID, TIMESTAMPTZ, TEXT, TEXT, TEXT,
  JSONB, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, BOOLEAN, TIMESTAMPTZ, INTEGER
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_commerce_transaction(
  UUID, TEXT, TEXT, TEXT, TEXT, UUID, TIMESTAMPTZ, TEXT, TEXT, TEXT,
  JSONB, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, BOOLEAN, TIMESTAMPTZ, INTEGER
) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Apple V2 Consumption Reporting Audit Logs & FIFO Calculator
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.commerce_apple_consumption_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  transaction_id TEXT NOT NULL,
  notification_uuid TEXT,
  environment TEXT NOT NULL,
  consumption_milliunits INTEGER NOT NULL CHECK (consumption_milliunits BETWEEN 0 AND 100000),
  request_payload JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sent', 'skipped', 'failed')),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_commerce_apple_consumption_logs_tx
  ON public.commerce_apple_consumption_logs (transaction_id, created_at DESC);

ALTER TABLE public.commerce_apple_consumption_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commerce_apple_consumption_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commerce_apple_consumption_logs TO service_role;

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
    AND type IN ('purchase', 'welcome_grant')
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

COMMIT;
