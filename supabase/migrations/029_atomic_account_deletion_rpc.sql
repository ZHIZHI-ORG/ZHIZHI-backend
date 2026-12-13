-- Delete one Auth user and all user-scoped business data in a single database
-- transaction. Supabase Auth Admin deletion currently fails when its internal
-- database role reaches the public.users cascade, while the same delete works
-- under postgres. Keep this function service-role-only so clients cannot choose
-- an arbitrary user id.
BEGIN;

CREATE OR REPLACE FUNCTION public.delete_user_account_v1(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = auth, public, pg_temp
AS $$
DECLARE
  deleted_user_id UUID;
BEGIN
  DELETE FROM auth.users
  WHERE id = p_user_id
  RETURNING id INTO deleted_user_id;

  RETURN deleted_user_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_user_account_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_user_account_v1(UUID) FROM anon;
REVOKE ALL ON FUNCTION public.delete_user_account_v1(UUID) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.delete_user_account_v1(UUID) TO service_role;

COMMENT ON FUNCTION public.delete_user_account_v1(UUID) IS
  'Atomically deletes one auth.users row and its cascaded business data; service role only.';

COMMIT;
