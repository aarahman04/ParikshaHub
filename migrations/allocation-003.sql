-- A cancelled centre's candidates are reseated elsewhere; its pools take no new seats.
CREATE TABLE cancelled_centres (
  exam text NOT NULL REFERENCES active_rosters (exam), center text NOT NULL, reason text NOT NULL,
  moved int NOT NULL, cancelled_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (exam, center)
);
