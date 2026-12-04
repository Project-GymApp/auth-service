-- The one code the Reporting Service (009) adds (009 Clarification Q1, research
-- R-505): reading the gym's recent activity. Every other figure in Reporting is
-- guarded by a code its source already defines. The protected role holds every
-- code structurally (R-012).

INSERT INTO permissions (code, module, name, description) VALUES
    ('activity.read', 'activity', 'View activity', 'View the gym''s recent activity: who did what, and when')
ON CONFLICT (code) DO NOTHING;
