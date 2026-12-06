-- The demo clock keeps ticking from the moment it was set instead of standing still.
ALTER TABLE exam_clocks ADD COLUMN set_at timestamptz NOT NULL DEFAULT clock_timestamp();
