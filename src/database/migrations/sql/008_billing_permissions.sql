-- The five codes the Membership & Billing Service (008) checks (008 FR-042,
-- research R-412). A new code is a migration here; the protected role holds
-- every code structurally (R-012), so each gym's owner can use them at once.

INSERT INTO permissions (code, module, name, description) VALUES
    ('memberships.read',      'memberships',     'View memberships',      'View clients'' memberships, enrollments and memberships about to end'),
    ('memberships.write',     'memberships',     'Manage memberships',    'Change a membership''s authorized branches, end a membership, void a pending renewal'),
    ('sales.write',           'sales',           'Sell',                  'Enroll clients, renew memberships and register payments'),
    ('payments.read',         'payments',        'View payments',         'View charges, outstanding and overdue amounts, payments and receipts'),
    ('payment_methods.write', 'payment_methods', 'Manage payment methods', 'Create, change, reorder, deactivate and reactivate the gym''s payment methods')
ON CONFLICT (code) DO NOTHING;
