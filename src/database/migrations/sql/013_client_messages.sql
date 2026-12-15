-- The client portal's message types (013 R-913).

ALTER TABLE delivery_outbox ALTER COLUMN message_type TYPE varchar(30);
ALTER TABLE delivery_outbox DROP CONSTRAINT delivery_outbox_type;
ALTER TABLE delivery_outbox ADD CONSTRAINT delivery_outbox_type CHECK (message_type IN (
    'ACTIVATION', 'PASSWORD_RECOVERY', 'PASSWORD_CHANGED',
    'CLIENT_ACTIVATION', 'CLIENT_PROFILE_ADDED', 'EMAIL_CHANGE_CONFIRMATION', 'EMAIL_CHANGE_NOTICE'));
