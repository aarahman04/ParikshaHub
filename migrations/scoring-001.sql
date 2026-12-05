CREATE TABLE outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), topic text NOT NULL, body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), relayed_at timestamptz
);
CREATE INDEX outbox_unrelayed ON outbox (created_at, id) WHERE relayed_at IS NULL;
CREATE TABLE rosters (exam text PRIMARY KEY);
CREATE TABLE roster_seats (
  exam text NOT NULL REFERENCES rosters(exam), candidate uuid NOT NULL, shift int NOT NULL,
  birth_date date NOT NULL, PRIMARY KEY (exam, candidate), CHECK (shift BETWEEN 1 AND 3)
);
CREATE TABLE uploads (
  exam text NOT NULL, candidate uuid NOT NULL, sha text NOT NULL, size int NOT NULL,
  state text NOT NULL DEFAULT 'uploading' CHECK (state IN ('uploading','queued','accepted','review','duplicate')),
  reason text, PRIMARY KEY (exam, candidate, sha),
  FOREIGN KEY (exam,candidate) REFERENCES roster_seats(exam,candidate)
);
CREATE TABLE chunks (
  exam text NOT NULL, candidate uuid NOT NULL, sha text NOT NULL,
  offset_bytes int NOT NULL, size int NOT NULL, object_key text NOT NULL,
  PRIMARY KEY (exam,candidate,sha,offset_bytes),
  FOREIGN KEY (exam,candidate,sha) REFERENCES uploads(exam,candidate,sha)
);
CREATE TABLE sheets (
  exam text NOT NULL, candidate uuid NOT NULL, sha text NOT NULL, object_key text NOT NULL,
  answers jsonb NOT NULL, review_note text,
  PRIMARY KEY (exam,candidate),
  FOREIGN KEY (exam,candidate,sha) REFERENCES uploads(exam,candidate,sha)
);
CREATE TABLE answer_keys (
  exam text NOT NULL REFERENCES rosters(exam), version int NOT NULL, kind text NOT NULL,
  papers jsonb NOT NULL, reason text NOT NULL, vacancies int NOT NULL, PRIMARY KEY (exam, version),
  CHECK (kind IN ('provisional','final'))
);
CREATE TABLE objections (
  id uuid PRIMARY KEY, exam text NOT NULL REFERENCES rosters(exam), candidate uuid NOT NULL,
  version int NOT NULL, question int NOT NULL, reason text NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','filed','upheld','rejected','refund-pending')),
  UNIQUE (exam,candidate,version,question), FOREIGN KEY (exam,version) REFERENCES answer_keys(exam,version),
  FOREIGN KEY (exam,candidate) REFERENCES roster_seats(exam,candidate)
);
CREATE TABLE score_runs (
  exam text NOT NULL, version int NOT NULL, expected_count int NOT NULL, trace text NOT NULL,
  finished_at timestamptz, stats jsonb, PRIMARY KEY (exam,version),
  FOREIGN KEY (exam,version) REFERENCES answer_keys(exam,version)
);
CREATE TABLE marks (
  exam text NOT NULL, version int NOT NULL, candidate uuid NOT NULL, sha text NOT NULL,
  points int NOT NULL, wrong int NOT NULL, correct int NOT NULL, blank int NOT NULL,
  PRIMARY KEY (exam,version,candidate), FOREIGN KEY (exam,version) REFERENCES score_runs(exam,version),
  FOREIGN KEY (exam,candidate,sha) REFERENCES uploads(exam,candidate,sha)
);
