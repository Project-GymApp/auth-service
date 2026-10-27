-- The platform permission catalog (research R-013). Global: it carries no
-- tenant, so no row-level security (001 FR-277).
--
-- The application role holds SELECT only, so no code path - tenant-scoped or
-- otherwise - can alter the catalog (SC-022, structurally rather than by check).
-- A new code is a new migration.

CREATE TABLE permissions (
    id          uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    code        varchar(100) NOT NULL UNIQUE,
    module      varchar(50)  NOT NULL,
    name        varchar(100) NOT NULL,
    description text         NOT NULL,
    created_at  timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT permissions_code_in_module CHECK (code LIKE module || '.%')
);

REVOKE ALL ON permissions FROM auth_app;
GRANT SELECT ON permissions TO auth_app;

-- 23 codes. users.delete and clients.delete are deliberately absent: no
-- operation anywhere implements them (003 FR-071), and an unused code is an
-- invitation.
INSERT INTO permissions (code, module, name, description) VALUES
    ('tenant.read',               'tenant',              'View gym',                 'View the gym''s own details'),
    ('tenant.update',             'tenant',              'Edit gym',                 'Change the gym''s own details'),
    ('branches.read',             'branches',            'View branches',            'View the gym''s branches'),
    ('branches.create',           'branches',            'Create branches',          'Open a new branch'),
    ('branches.update',           'branches',            'Edit branches',            'Change a branch, including closing it'),
    ('configuration.read',        'configuration',       'View configuration',       'View currency, timezone and enrollment settings'),
    ('configuration.update',      'configuration',       'Edit configuration',       'Change currency, timezone and enrollment settings'),
    ('users.read',                'users',               'View people',              'View the people registered at the gym'),
    ('users.update',              'users',               'Edit people',              'Change a person''s registered details'),
    ('clients.create',            'clients',             'Register clients',         'Register a new client'),
    ('clients.read',              'clients',             'View clients',             'View clients and their details'),
    ('clients.update',            'clients',             'Edit clients',             'Change a client''s details or status'),
    ('staff.create',              'staff',               'Register staff',           'Register a new employee'),
    ('staff.read',                'staff',               'View staff',               'View employees and their details'),
    ('staff.update',              'staff',               'Edit staff',               'Change an employee''s details or status'),
    ('positions.read',            'positions',           'View positions',           'View the gym''s positions'),
    ('positions.write',           'positions',           'Manage positions',         'Create and change positions'),
    ('user_fields.read',          'user_fields',         'View custom fields',       'View the gym''s custom person fields'),
    ('user_fields.write',         'user_fields',         'Manage custom fields',     'Create and change custom person fields'),
    ('roles.read',                'roles',               'View roles',               'View roles and what they grant'),
    ('roles.write',               'roles',               'Manage roles',             'Create, rename, recompose, deactivate and reactivate roles'),
    ('staff_authorization.read',  'staff_authorization', 'View employee access',     'View which roles and permissions an employee holds'),
    ('staff_authorization.write', 'staff_authorization', 'Manage employee access',   'Assign roles and grant permissions to employees');
