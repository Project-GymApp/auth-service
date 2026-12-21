-- Virtue's operators (015 R-1102): people of Virtue, never of a gym. No tenant_id
-- and no row-level security, so nothing here widens the isolation of any gym.

CREATE TABLE operators (
    id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
    name             varchar(120)  NOT NULL,
    email            varchar(254)  NOT NULL,
    email_key        varchar(254)  NOT NULL UNIQUE,
    state            varchar(11)   NOT NULL,
    password_hash    text,
    totp_secret      bytea,
    -- Last 30-second step accepted: a code enters once.
    totp_last_step   bigint,
    failed_attempts  int           NOT NULL DEFAULT 0,
    locked_until     timestamptz,
    invited_by       uuid          REFERENCES operators (id),
    created_at       timestamptz   NOT NULL DEFAULT now(),
    updated_at       timestamptz   NOT NULL DEFAULT now(),
    CONSTRAINT operators_state CHECK (state IN ('INVITED', 'ACTIVE', 'DEACTIVATED')),
    -- Only a finished account is active, and leaving ACTIVE forgets both.
    CONSTRAINT operators_active CHECK (
        (state = 'ACTIVE') = (password_hash IS NOT NULL) AND (state = 'ACTIVE') = (totp_secret IS NOT NULL))
);

CREATE TABLE operator_links (
    id           uuid         PRIMARY KEY,
    operator_id  uuid         NOT NULL REFERENCES operators (id),
    kind         varchar(10)  NOT NULL,
    secret_hash  char(64)     NOT NULL UNIQUE,
    -- The key this invitation offers, sealed; the same one on every reload.
    totp_secret  bytea,
    expires_at   timestamptz  NOT NULL,
    used_at      timestamptz,
    retired_at   timestamptz,
    created_at   timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT operator_links_kind CHECK (kind IN ('INVITATION', 'RECOVERY')),
    CONSTRAINT operator_links_key CHECK (kind = 'INVITATION' OR totp_secret IS NULL)
);

-- One live link of each kind per operator.
CREATE UNIQUE INDEX operator_links_live ON operator_links (operator_id, kind)
    WHERE used_at IS NULL AND retired_at IS NULL;

CREATE TABLE operator_sessions (
    id            uuid         PRIMARY KEY,
    operator_id   uuid         NOT NULL REFERENCES operators (id),
    token_hash    char(64)     NOT NULL UNIQUE,
    created_at    timestamptz  NOT NULL DEFAULT now(),
    last_used_at  timestamptz  NOT NULL DEFAULT now(),
    ends_at       timestamptz  NOT NULL,
    ended_at      timestamptz,
    end_reason    varchar(16),
    CONSTRAINT operator_sessions_reason CHECK (end_reason IN ('SIGNED_OUT', 'PASSWORD_CHANGED', 'RESTARTED', 'DEACTIVATED')),
    CONSTRAINT operator_sessions_ended CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);

CREATE INDEX operator_sessions_by_operator ON operator_sessions (operator_id, created_at DESC);

CREATE TABLE operator_actions (
    id                 uuid         PRIMARY KEY,
    operator_id        uuid         NOT NULL REFERENCES operators (id),
    kind               varchar(16)  NOT NULL,
    -- Null: from the server.
    actor_operator_id  uuid         REFERENCES operators (id),
    occurred_at        timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT operator_actions_kind CHECK (kind IN ('INVITED', 'RESTARTED', 'DEACTIVATED', 'ACCESS_SET', 'PASSWORD_CHANGED'))
);

CREATE INDEX operator_actions_by_operator ON operator_actions (operator_id, occurred_at DESC);

-- The default privileges (001) grant SELECT, INSERT and UPDATE; what was done is never rewritten.
REVOKE UPDATE ON operator_actions FROM auth_app;

-- Messages to operators belong to no gym; every other message still names one.
ALTER TABLE delivery_outbox ALTER COLUMN tenant_id DROP NOT NULL;
ALTER TABLE delivery_outbox DROP CONSTRAINT delivery_outbox_type;
ALTER TABLE delivery_outbox ADD CONSTRAINT delivery_outbox_type CHECK (message_type IN (
    'ACTIVATION', 'PASSWORD_RECOVERY', 'PASSWORD_CHANGED',
    'CLIENT_ACTIVATION', 'CLIENT_PROFILE_ADDED', 'EMAIL_CHANGE_CONFIRMATION', 'EMAIL_CHANGE_NOTICE',
    'OPERATOR_INVITATION', 'OPERATOR_RECOVERY', 'OPERATOR_PASSWORD_CHANGED'));
ALTER TABLE delivery_outbox ADD CONSTRAINT delivery_outbox_tenant CHECK (
    (tenant_id IS NULL) = (message_type IN ('OPERATOR_INVITATION', 'OPERATOR_RECOVERY', 'OPERATOR_PASSWORD_CHANGED')));
