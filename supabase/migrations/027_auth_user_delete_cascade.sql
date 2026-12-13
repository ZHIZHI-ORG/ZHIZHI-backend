-- Ensure deleting a Supabase Auth user removes the matching business user and
-- every user-scoped row that already cascades from public.users.
BEGIN;

DO $$
DECLARE
  existing_constraint RECORD;
BEGIN
  FOR existing_constraint IN
    SELECT constraint_row.conname
    FROM pg_constraint AS constraint_row
    WHERE constraint_row.contype = 'f'
      AND constraint_row.conrelid = 'public.users'::regclass
      AND constraint_row.confrelid = 'auth.users'::regclass
  LOOP
    EXECUTE format(
      'ALTER TABLE public.users DROP CONSTRAINT %I',
      existing_constraint.conname
    );
  END LOOP;

  ALTER TABLE public.users
    ADD CONSTRAINT users_id_fkey
    FOREIGN KEY (id)
    REFERENCES auth.users(id)
    ON DELETE CASCADE;
END
$$;

COMMIT;
