-- Client assertions seen at the token endpoint (001 C21, spec FR-103).
--
-- A calling service proves who it is with a JWT signed by its own key, valid
-- for at most 60 seconds. Each one may be used once: its jti is recorded here
-- until it expires, and the insert is ON CONFLICT DO NOTHING, so a replay
-- inserts nothing and is refused - on every instance, and across restarts.
--
-- Not tenant data and not history: a caller is a service, never a gym, and a
-- used assertion id is worth nothing once it has expired. No RLS, like the
-- outboxes, and the one table besides credentials and delivery_outbox the
-- application may DELETE from, to drop expired rows.
CREATE TABLE client_assertions (
    jti        varchar(200) PRIMARY KEY,
    client_id  varchar(100) NOT NULL,
    expires_at timestamptz  NOT NULL
);

CREATE INDEX client_assertions_expiry_idx ON client_assertions (expires_at);

GRANT DELETE ON client_assertions TO auth_app;
