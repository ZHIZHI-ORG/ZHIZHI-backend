-- Admin-issued access is independent of Apple billing. To withdraw, set revoked_at = now().
BEGIN;

CREATE TABLE public.commerce_membership_grants (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
ALTER TABLE public.commerce_membership_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commerce_membership_grants FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.content_member_until(
  p_user_id uuid, p_allow_sandbox boolean DEFAULT false, p_now timestamptz DEFAULT clock_timestamp()
) RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  -- The app requires a finite ISO date. The grant itself has no expiry.
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM public.commerce_membership_grants
    WHERE user_id = p_user_id AND revoked_at IS NULL
  ) THEN timestamptz '9999-12-31 00:00:00+00'
  ELSE (
    SELECT CASE
      WHEN m.status IN ('grace_period', 'billing_retry') AND m.grace_period_expires_at > p_now
        THEN greatest(m.grace_period_expires_at, m.expires_at)
      WHEN m.status IN ('active', 'grace_period', 'billing_retry') AND m.expires_at > p_now THEN m.expires_at
      ELSE NULL END
    FROM commerce_memberships m JOIN commerce_transactions t ON t.transaction_id = m.transaction_id AND t.user_id = m.user_id
    WHERE m.user_id = p_user_id AND m.revoked_at IS NULL AND m.status <> 'revoked'
      AND m.product_id IN ('com.zhizhi.membership.monthly', 'com.zhizhi.membership.yearly')
      AND m.expires_at IS NOT NULL
      AND (m.environment = 'Production' OR (p_allow_sandbox AND m.environment IN ('Sandbox', 'Xcode', 'LocalTesting')))
      AND (t.verification_source LIKE 'apple_server_library:%' OR t.verification_source LIKE 'apple_server_notification:%'
        OR (p_allow_sandbox AND m.environment IN ('Xcode', 'LocalTesting') AND t.verification_source = 'decoded_jws_unverified'))
  ) END;
$$;

COMMIT;
