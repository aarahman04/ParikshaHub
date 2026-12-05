CREATE TABLE objection_transactions (
  id uuid PRIMARY KEY,
  amount_paise int NOT NULL DEFAULT 10000 CHECK (amount_paise = 10000),
  refunded_at timestamptz
);
CREATE TABLE simulator_deliveries (
  delivery_key text PRIMARY KEY, channel text NOT NULL, delivered boolean NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
