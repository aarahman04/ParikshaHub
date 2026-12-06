-- When a late capture for a lapsed application was refunded.
ALTER TABLE applications ADD COLUMN late_refund_at timestamptz;
