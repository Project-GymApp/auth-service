-- The restricted application role (data-model.md, *Database roles*).
--
-- Row-level security is only unbypassable when the connecting role is:
--   * NOT the table owner  (FORCE covers this, but defence in depth),
--   * NOT a superuser,
--   * WITHOUT the BYPASSRLS attribute.
-- Granting BYPASSRLS to this role at any point silently removes every isolation
-- guarantee in the service and breaks no functional test. It must never be
-- granted; tests/isolation/database-role.spec.ts asserts its absence.
--
-- The password arrives as the session setting virtue.app_password, set by the
-- migration runner with a bound parameter. It never appears in this file.

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'auth_app') THEN
        EXECUTE format('CREATE ROLE auth_app LOGIN PASSWORD %L', current_setting('virtue.app_password'));
    ELSE
        EXECUTE format('ALTER ROLE auth_app LOGIN PASSWORD %L', current_setting('virtue.app_password'));
    END IF;
END
$$;

-- Strip the attributes that would defeat the policies, in case the role
-- already existed with them.
ALTER ROLE auth_app NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

DO $$
BEGIN
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO auth_app', current_database());
END
$$;

GRANT USAGE ON SCHEMA public TO auth_app;

-- Every table the owner creates from here on: read, insert, update. No DELETE.
-- Constitution VII makes destroying history unrepresentable rather than
-- discouraged; the two tables that must delete (credentials, delivery_outbox)
-- are granted it explicitly in their own migrations, and permissions is
-- narrowed to SELECT in 002.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO auth_app;
