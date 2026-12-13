-- The RPC explicitly deletes auth.users. Its cascade invokes public trigger
-- functions whose unqualified users reference must resolve to public.users,
-- not auth.users (which has no bazi_profile_count column).
BEGIN;

ALTER FUNCTION public.delete_user_account_v1(UUID)
  SET search_path = public, pg_temp;

COMMIT;
