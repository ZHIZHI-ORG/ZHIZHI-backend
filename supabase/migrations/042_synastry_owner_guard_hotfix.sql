-- 042_synastry_owner_guard_hotfix.sql
-- Lean idempotent production cleanup: removes any synastry_partner_slots row bound
-- to an owner profile (is_owner = true). API-layer resolveOwnedPair enforces
-- self_profile.is_owner = true and partner_profile.is_owner = false before all RPCs.

BEGIN;

DELETE FROM public.synastry_partner_slots AS s
USING public.bazi_profiles AS p
WHERE s.partner_profile_id = p.id
  AND p.is_owner = true;

COMMIT;
