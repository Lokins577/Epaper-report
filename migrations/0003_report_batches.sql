CREATE TABLE reports_batched (
  student_id TEXT NOT NULL,
  batch_name TEXT NOT NULL,
  module TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  filename TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  uploaded_at TEXT NOT NULL,
  PRIMARY KEY (student_id, batch_name, module)
);
INSERT INTO reports_batched SELECT student_id, '历史报告', module, r2_key, filename, size, uploaded_at FROM reports;
DROP TABLE reports;
ALTER TABLE reports_batched RENAME TO reports;
CREATE UNIQUE INDEX idx_reports_key ON reports(r2_key);
CREATE INDEX idx_reports_student ON reports(student_id);
