-- A candidate recorded absent needs no sheet; scoring proceeds without them.
CREATE TABLE absences (
  exam text NOT NULL, candidate uuid NOT NULL, reason text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (exam, candidate),
  FOREIGN KEY (exam, candidate) REFERENCES roster_seats(exam, candidate)
);
