-- The four codes the Catalog Service (007) checks (007 FR-021, research R-309).
-- A new code is a migration here; the protected role holds every code
-- structurally (R-012), so each gym's owner can use them at once.

INSERT INTO permissions (code, module, name, description) VALUES
    ('plans.read',       'plans',      'View plans',        'View the plans the gym sells and where they are offered'),
    ('plans.write',      'plans',      'Manage plans',      'Create and change plans, where they are offered, archive and reactivate them'),
    ('promotions.read',  'promotions', 'View promotions',   'View promotions, their codes and requirements'),
    ('promotions.write', 'promotions', 'Manage promotions', 'Create, change and end promotions')
ON CONFLICT (code) DO NOTHING;
