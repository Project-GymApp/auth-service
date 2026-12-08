-- Two outboxes, two retention rules, deliberately not one table (research R-009).
--
-- Neither is row-level-security scoped: the relay is a system actor with no
-- tenant context. Both are written only inside this service's own business
-- transactions, never by a request handler reaching them directly.

-- Notices. 002's table, unchanged. Payloads carry identifiers only (FR-076);
-- rows are kept and marked published.
CREATE TABLE outbox (
    id           uuid         PRIMARY KEY,
    tenant_id    uuid,
    event_type   varchar(100) NOT NULL,
    payload      jsonb        NOT NULL,
    occurred_at  timestamptz  NOT NULL,
    published_at timestamptz,
    attempts     integer      NOT NULL DEFAULT 0
);

CREATE INDEX outbox_unpublished_idx ON outbox (occurred_at) WHERE published_at IS NULL;

-- Delivery requests to Notification. The payload - address, variables,
-- capability - is AES-256-GCM ciphertext under a key that is not in the
-- database, so a deleted tuple surviving in WAL or a backup is inert.
-- Rows are DELETED on broker confirmation, or when not_after passes
-- unpublished. Once the relay drains, this table is empty (SC-005, SC-031a).
CREATE TABLE delivery_outbox (
    id           uuid        PRIMARY KEY,   -- becomes the message eventId
    tenant_id    uuid        NOT NULL,
    message_type varchar(20) NOT NULL,
    ciphertext   bytea       NOT NULL,
    iv           bytea       NOT NULL,
    auth_tag     bytea       NOT NULL,
    -- The capability's expiry, or created + 24 h for PASSWORD_CHANGED.
    not_after    timestamptz NOT NULL,
    occurred_at  timestamptz NOT NULL,
    attempts     integer     NOT NULL DEFAULT 0,
    CONSTRAINT delivery_outbox_type CHECK (message_type IN ('ACTIVATION', 'PASSWORD_RECOVERY', 'PASSWORD_CHANGED'))
);

CREATE INDEX delivery_outbox_pending_idx ON delivery_outbox (occurred_at);

GRANT DELETE ON delivery_outbox TO auth_app;
