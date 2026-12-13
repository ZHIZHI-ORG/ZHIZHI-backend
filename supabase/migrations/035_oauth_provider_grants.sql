BEGIN;

-- Provider tokens are encrypted by the API before crossing the database boundary.
-- They are never readable or writable through an end user's PostgREST session.
CREATE TABLE public.oauth_provider_grants (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('apple', 'google')),
  subject TEXT NOT NULL CHECK (length(subject) > 0),
  client_id TEXT NOT NULL CHECK (length(client_id) > 0),
  token_type TEXT NOT NULL CHECK (token_type IN ('refresh_token', 'access_token')),
  token_ciphertext TEXT NOT NULL CHECK (length(token_ciphertext) > 0),
  revoked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, provider, subject)
);

ALTER TABLE public.oauth_provider_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.oauth_provider_grants FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.oauth_provider_grants TO service_role;

COMMIT;
