-- Giving, resending and withdrawing a client's portal access (013 R-909).
-- The protected role holds every code structurally, so every owner gains it.

INSERT INTO permissions (code, module, name, description) VALUES
    ('client_access.write', 'client_access', 'Manage client portal access', 'Give, resend or withdraw a client''s access to the client portal')
ON CONFLICT (code) DO NOTHING;
