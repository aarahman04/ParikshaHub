-- A capture that reached the gateway after its application lapsed is refunded, never kept.
ALTER TABLE captures ADD COLUMN refunded_at timestamptz;
