-- Client access (013 data-model "Auth Service - migration 011").
--
-- A credential still belongs to one person in one gym, and may now let them
-- sign in as a client, as staff, or as both (001 FR-221a). A refresh token
-- belongs to exactly one of those profiles: a session is never both (013 FR-012).

ALTER TABLE credentials
    ALTER COLUMN staff_id DROP NOT NULL,
    ADD COLUMN client_id              uuid,
    ADD COLUMN client_access_given_at timestamptz,
    ADD CONSTRAINT credentials_profile CHECK (staff_id IS NOT NULL OR client_id IS NOT NULL),
    ADD CONSTRAINT credentials_client_access CHECK ((client_id IS NULL) = (client_access_given_at IS NULL));

CREATE UNIQUE INDEX credentials_client ON credentials (tenant_id, client_id);

ALTER TABLE refresh_tokens
    ALTER COLUMN staff_id DROP NOT NULL,
    ADD COLUMN client_id uuid,
    ADD CONSTRAINT refresh_tokens_subject CHECK ((staff_id IS NULL) <> (client_id IS NULL)),
    DROP CONSTRAINT refresh_tokens_reason,
    ADD CONSTRAINT refresh_tokens_reason CHECK (revoked_reason IN
        ('ROTATED', 'SIGNED_OUT', 'SECRET_SET', 'STAFF_DEACTIVATED', 'TENANT_SUSPENDED',
         'CLIENT_DEACTIVATED', 'ACCESS_WITHDRAWN', 'EMAIL_CHANGED'));

CREATE INDEX refresh_tokens_live_client ON refresh_tokens (tenant_id, client_id) WHERE revoked_at IS NULL;

-- An email-change capability carries the address asked for, encrypted with
-- the outbox cipher, so the link alone proves which address was confirmed.
ALTER TABLE secret_capabilities
    ALTER COLUMN occasion TYPE varchar(12),
    ADD COLUMN pending_email bytea,
    DROP CONSTRAINT secret_capabilities_occasion,
    ADD CONSTRAINT secret_capabilities_occasion CHECK (occasion IN ('ACTIVATION', 'RECOVERY', 'EMAIL_CHANGE')),
    ADD CONSTRAINT secret_capabilities_pending_email CHECK ((occasion = 'EMAIL_CHANGE') = (pending_email IS NOT NULL));
