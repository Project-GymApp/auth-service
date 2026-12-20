-- The five codes the Scheduling Service (014) checks (014 FR-026, research R-1010).
-- The protected role holds every code structurally (R-012), so each gym's
-- owner can use them at once.

INSERT INTO permissions (code, module, name, description) VALUES
    ('activities.write',  'activities', 'Manage activities',      'Create, change, archive and reactivate the activities the gym offers'),
    ('sessions.write',    'sessions',   'Manage the timetable',   'Schedule, change and cancel sessions and repeating series; set how far ahead clients may book'),
    ('sessions.read',     'sessions',   'View the timetable',     'View every session of the gym and any session''s attendee list'),
    ('sessions.read.own', 'sessions',   'View own sessions',      'View only the sessions one leads and their attendee lists'),
    ('bookings.write',    'bookings',   'Book for clients',       'Book and cancel places for clients in the sessions one can see')
ON CONFLICT (code) DO NOTHING;
