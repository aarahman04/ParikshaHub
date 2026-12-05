ALTER TABLE eligible_candidates ADD COLUMN exam text NOT NULL DEFAULT 'legacy';
ALTER TABLE eligible_candidates ADD COLUMN profile jsonb;
CREATE INDEX eligible_exam ON eligible_candidates (exam);
CREATE TABLE closed_intakes (exam text PRIMARY KEY, expected int NOT NULL);
CREATE TABLE active_rosters (
  exam text PRIMARY KEY,
  run_id uuid NOT NULL UNIQUE REFERENCES allocation_runs (id)
);
CREATE TABLE candidate_photos (
  candidate_id uuid PRIMARY KEY,
  object_key text NOT NULL
);
CREATE TABLE cards (
  token uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id uuid NOT NULL REFERENCES eligible_candidates (id),
  exam text NOT NULL REFERENCES active_rosters (exam),
  pool jsonb NOT NULL,
  ordinal integer NOT NULL,
  photo_key text,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','ready','replaced')),
  issued_at timestamptz
);
CREATE UNIQUE INDEX active_card ON cards(candidate_id) WHERE state <> 'replaced';
CREATE INDEX cards_exam ON cards(exam, state);
CREATE TABLE card_crash_latches (token uuid PRIMARY KEY);
