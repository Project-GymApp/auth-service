-- Roles, their composition, and who holds what (data-model.md).
--
-- Every table here is tenant-scoped: ENABLE + FORCE row-level security and the
-- NULLIF policy in this same file, never a later one (isolation-pattern piece 1).
-- Every unique index leads with tenant_id, so a collision in another gym is
-- unrepresentable (003 R-003). References to a role are composite on
-- (tenant_id, role_id), so a row can never point at another gym's role.
--
-- Nothing is deleted: unassignment and recomposition set removed_at (FR-050).

CREATE TABLE roles (
    id          uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid         NOT NULL,
    name        varchar(100) NOT NULL,
    description text,
    protected   boolean      NOT NULL DEFAULT false,
    status      varchar(10)  NOT NULL DEFAULT 'ACTIVE',
    created_at  timestamptz  NOT NULL DEFAULT now(),
    updated_at  timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT roles_tenant_id UNIQUE (tenant_id, id),
    CONSTRAINT roles_status CHECK (status IN ('ACTIVE', 'INACTIVE')),
    -- The owner-level role cannot be deactivated, by the database as well as
    -- the domain (research R-012).
    CONSTRAINT roles_protected_active CHECK (NOT (protected AND status = 'INACTIVE'))
);

CREATE UNIQUE INDEX roles_name  ON roles (tenant_id, lower(name));
CREATE UNIQUE INDEX roles_owner ON roles (tenant_id) WHERE protected;

ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON roles
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

-- Composition of ordinary roles. The protected role has no rows here: it
-- grants the whole catalog by resolution, so catalog growth extends it and
-- nothing can reduce it (research R-012).
CREATE TABLE role_permissions (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL,
    role_id       uuid        NOT NULL,
    permission_id uuid        NOT NULL REFERENCES permissions (id),
    created_at    timestamptz NOT NULL DEFAULT now(),
    removed_at    timestamptz,
    CONSTRAINT role_permissions_role FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id)
);

CREATE UNIQUE INDEX role_permissions_live ON role_permissions (tenant_id, role_id, permission_id)
    WHERE removed_at IS NULL;

ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_permissions FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON role_permissions
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

-- Role assignment. staff_id is a People identifier: no constraint, validated
-- through C4 at write time.
CREATE TABLE staff_roles (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL,
    staff_id    uuid        NOT NULL,
    role_id     uuid        NOT NULL,
    assigned_at timestamptz NOT NULL DEFAULT now(),
    removed_at  timestamptz,
    CONSTRAINT staff_roles_role FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id)
);

CREATE UNIQUE INDEX staff_roles_live ON staff_roles (tenant_id, staff_id, role_id)
    WHERE removed_at IS NULL;

ALTER TABLE staff_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_roles FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staff_roles
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);

-- Direct grants. Same shape as staff_roles, a permission in place of a role.
CREATE TABLE staff_permissions (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL,
    staff_id      uuid        NOT NULL,
    permission_id uuid        NOT NULL REFERENCES permissions (id),
    assigned_at   timestamptz NOT NULL DEFAULT now(),
    removed_at    timestamptz
);

CREATE UNIQUE INDEX staff_permissions_live ON staff_permissions (tenant_id, staff_id, permission_id)
    WHERE removed_at IS NULL;

ALTER TABLE staff_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_permissions FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staff_permissions
    USING      (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('virtue.tenant_id', true), '')::uuid);
