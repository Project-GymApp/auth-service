-- Credentials, renewal tokens and secret-setting capabilities (data-model.md).
--
-- Tenant-scoped, policy in the same file. No token or capability is stored:
-- only the SHA-256 of one (research R-004). user_id and staff_id are People
-- identifiers, validated through C1 / C4 at write time.

CREATE TABLE credentials (
    id                  uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid         NOT NULL,
    user_id             uuid         NOT NULL,
    -- A credential cannot exist without a staff profile (FR-002).
    staff_id            uuid         NOT NULL,
    -- Null until first set through a capability (FR-011, FR-012). scrypt with
    -- its parameters encoded, so they can be raised (research R-004).
    password_hash       varchar(255),
    last_login_at       timestamptz,
    password_changed_at timestamptz,
    failed_attempts     integer      NOT NULL DEFAULT 0,
    locked_until        timestamptz,
    created_at          timestamptz  NOT NULL DEFAULT now(),
    updated_at          timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT credentials_tenant_id UNIQUE (tenant_id, id),
    CONSTRAINT credentials_failed_attempts CHECK (failed_attempts >= 0)
);

CREATE UNIQUE INDEX credentials_user  ON credentials (tenant_id, user_id);   -- FR-003
CREATE UNIQUE INDEX credentials_staff ON credentials (tenant_id, staff_id);

ALTER TABLE credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE credentials FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON credentials
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

-- A credential is physically destroyed when its staff member is deactivated
-- (FR-006, FR-221b). Soft-deleting it would keep a password hash for someone
-- who is no longer staff. Destruction is audited by event (research R-010).
GRANT DELETE ON credentials TO auth_app;

-- Not deleted with the credential: a revoked row says when and why access ended.
CREATE TABLE refresh_tokens (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Also the token's 16-byte prefix, so renewal can scope its lookup (R-003).
    tenant_id      uuid        NOT NULL,
    staff_id       uuid        NOT NULL,
    token_hash     bytea       NOT NULL,
    issued_at      timestamptz NOT NULL DEFAULT now(),
    -- Inherited unchanged across rotations: 12 h from sign-in (R-007).
    expires_at     timestamptz NOT NULL,
    revoked_at     timestamptz,
    revoked_reason varchar(20),
    CONSTRAINT refresh_tokens_hash_length CHECK (octet_length(token_hash) = 32),
    CONSTRAINT refresh_tokens_reason CHECK (revoked_reason IN
        ('ROTATED', 'SIGNED_OUT', 'SECRET_SET', 'STAFF_DEACTIVATED', 'TENANT_SUSPENDED')),
    CONSTRAINT refresh_tokens_revoked CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL))
);

CREATE UNIQUE INDEX refresh_tokens_hash ON refresh_tokens (tenant_id, token_hash);
CREATE INDEX refresh_tokens_live ON refresh_tokens (tenant_id, staff_id) WHERE revoked_at IS NULL;

ALTER TABLE refresh_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE refresh_tokens FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON refresh_tokens
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

-- Activation and recovery capabilities. Destroyed with their credential by
-- cascade, so the application needs no DELETE here. Expiry is expires_at, not
-- a write.
CREATE TABLE secret_capabilities (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid        NOT NULL,
    credential_id  uuid        NOT NULL,
    occasion       varchar(10) NOT NULL,
    token_hash     bytea       NOT NULL,
    issued_at      timestamptz NOT NULL DEFAULT now(),
    expires_at     timestamptz NOT NULL,
    retired_at     timestamptz,
    retired_reason varchar(10),
    CONSTRAINT secret_capabilities_credential FOREIGN KEY (tenant_id, credential_id)
        REFERENCES credentials (tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT secret_capabilities_hash_length CHECK (octet_length(token_hash) = 32),
    CONSTRAINT secret_capabilities_occasion CHECK (occasion IN ('ACTIVATION', 'RECOVERY')),
    CONSTRAINT secret_capabilities_reason CHECK (retired_reason IN ('USED', 'SUPERSEDED')),
    CONSTRAINT secret_capabilities_retired CHECK ((retired_at IS NULL) = (retired_reason IS NULL))
);

CREATE UNIQUE INDEX secret_capabilities_hash ON secret_capabilities (tenant_id, token_hash);
-- Serves the per-credential recovery rate, counted from rows already kept (R-008).
CREATE INDEX secret_capabilities_recent ON secret_capabilities (tenant_id, credential_id, issued_at);

ALTER TABLE secret_capabilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE secret_capabilities FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON secret_capabilities
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);
