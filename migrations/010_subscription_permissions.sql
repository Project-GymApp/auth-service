-- The two codes Platform Subscription (010) adds (FR-022): see a gym's
-- subscription, and manage it (change plan, cancel). The protected role holds
-- every code structurally (R-012), so an owner provisioned before this
-- migration gains both without any assignment.

INSERT INTO permissions (code, module, name, description) VALUES
    ('subscription.read', 'subscription', 'View subscription', 'View the gym''s plan, price and subscription status'),
    ('subscription.manage', 'subscription', 'Manage subscription', 'Change the gym''s plan or cancel its subscription')
ON CONFLICT (code) DO NOTHING;
