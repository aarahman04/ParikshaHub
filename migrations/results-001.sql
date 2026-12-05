CREATE TABLE outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), topic text NOT NULL, body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), relayed_at timestamptz
);
CREATE INDEX outbox_unrelayed ON outbox (created_at, id) WHERE relayed_at IS NULL;
CREATE TABLE result_snapshots (
  exam text NOT NULL, version int NOT NULL, kind text NOT NULL,
  reason text NOT NULL, stats jsonb NOT NULL, selected_count int NOT NULL,
  trace text NOT NULL, release_at timestamptz, notified boolean NOT NULL DEFAULT false,
  PRIMARY KEY (exam,version), CHECK (kind IN ('provisional','final'))
);
CREATE TABLE result_rows (
  exam text NOT NULL, version int NOT NULL, candidate uuid NOT NULL, entry jsonb NOT NULL,
  PRIMARY KEY (exam,version,candidate),
  FOREIGN KEY (exam,version) REFERENCES result_snapshots(exam,version)
);
CREATE TABLE exam_clocks (exam text PRIMARY KEY, value timestamptz NOT NULL);
CREATE TABLE notifications (
  exam text NOT NULL, version int NOT NULL, candidate uuid NOT NULL, channel text NOT NULL,
  state text NOT NULL CHECK (state IN ('sent','reached','unconfirmed')),
  PRIMARY KEY (exam,version,candidate,channel),
  FOREIGN KEY (exam,version,candidate) REFERENCES result_rows(exam,version,candidate)
);
