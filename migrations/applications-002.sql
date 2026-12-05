ALTER TABLE applications ADD COLUMN exam text NOT NULL DEFAULT 'legacy';
ALTER TABLE applications ADD COLUMN profile jsonb;
CREATE INDEX applications_exam ON applications (exam);
CREATE TABLE closed_intakes (exam text PRIMARY KEY, expected int NOT NULL);
