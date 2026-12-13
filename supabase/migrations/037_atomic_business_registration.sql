-- Creating the business account and recording an invitation are one transaction.
-- Supabase Auth identities are never deleted as compensation for a failed request.
BEGIN;
CREATE FUNCTION create_business_user(
  p_user_id uuid, p_email text, p_display_name text,
  p_email_verified boolean, p_invite_code_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_user public.users; v_code public.invite_codes; v_used integer; v_limit integer;
BEGIN
  INSERT INTO public.users(id,email,display_name,is_active,is_email_verified,bazi_profile_count)
  VALUES(p_user_id,p_email,p_display_name,true,p_email_verified,0) RETURNING * INTO v_user;
  IF p_invite_code_id IS NOT NULL THEN
    SELECT * INTO v_code FROM public.invite_codes WHERE id=p_invite_code_id FOR UPDATE;
    IF NOT FOUND OR NOT v_code.is_active OR (v_code.expires_at IS NOT NULL AND v_code.expires_at <= clock_timestamp()) THEN
      RAISE EXCEPTION 'invite no longer available' USING ERRCODE='22023';
    END IF;
    v_used := v_code.used_count;
    v_limit := v_code.max_uses;
    IF v_code.created_by IS NOT NULL THEN
      v_limit := CASE WHEN v_code.max_uses = -1 THEN 5 ELSE v_code.max_uses END;
      SELECT count(*) INTO v_used FROM public.invite_usages
      WHERE invite_code_id = v_code.id
        AND used_at >= (date_trunc('week', clock_timestamp() AT TIME ZONE 'Asia/Hong_Kong') AT TIME ZONE 'Asia/Hong_Kong');
    END IF;
    IF v_limit <> -1 AND v_used >= v_limit THEN
      RAISE EXCEPTION 'invite usage limit reached' USING ERRCODE='22023';
    END IF;
    INSERT INTO public.invite_usages(invite_code_id,used_by_user_id) VALUES(v_code.id,p_user_id);
    UPDATE public.invite_codes SET used_count=used_count+1 WHERE id=v_code.id;
  END IF;
  RETURN to_jsonb(v_user);
END;
$$;
REVOKE ALL ON FUNCTION create_business_user(uuid,text,text,boolean,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION create_business_user(uuid,text,text,boolean,uuid) TO service_role;
COMMIT;
