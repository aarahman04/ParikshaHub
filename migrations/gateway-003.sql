CREATE TABLE department_outages (exam text PRIMARY KEY);
CREATE TABLE department_inbox (
  exam text NOT NULL, revision int NOT NULL, payload jsonb NOT NULL, PRIMARY KEY (exam,revision)
);
