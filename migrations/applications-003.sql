-- request_key makes a repeated form submission return the same application.
ALTER TABLE applications ADD COLUMN request_key uuid UNIQUE;
-- Applications still unpaid when the board closes intake lapse and can no longer be paid.
ALTER TABLE applications ADD COLUMN lapsed_at timestamptz;
ALTER TABLE applications ADD CHECK (lapsed_at IS NULL OR (capture_reference IS NULL AND NOT waived));
