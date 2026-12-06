-- One forced worker kill per key revision when ALLOW_FAULTS is on (scenario 11).
CREATE TABLE score_crash_latches (exam text NOT NULL, version int NOT NULL, PRIMARY KEY (exam, version));
