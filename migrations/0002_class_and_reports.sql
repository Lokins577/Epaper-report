-- 第二阶段：班级维度 + 一个学生多份报告（如「应用文」「读后续写」两份）。
--
-- 班级是学生属性（一个学号只属于一个班），因此放在 students 上；
-- 报告按 (学生, 模块) 唯一，重复导入同一模块只替换那一份，不影响其它模块。

ALTER TABLE students ADD COLUMN class_name TEXT;

CREATE TABLE IF NOT EXISTS reports (
  student_id  TEXT NOT NULL,
  module      TEXT NOT NULL,
  r2_key      TEXT NOT NULL,
  filename    TEXT NOT NULL,
  size        INTEGER NOT NULL DEFAULT 0,
  uploaded_at TEXT NOT NULL,
  PRIMARY KEY (student_id, module)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_key ON reports (r2_key);
CREATE INDEX IF NOT EXISTS idx_reports_student ON reports (student_id);

-- 旧版「一个学生一份报告」的数据迁入 reports，模块统一记为「报告」
INSERT INTO reports (student_id, module, r2_key, filename, size, uploaded_at)
SELECT student_id, '报告', report_key, COALESCE(report_filename, 'report.pdf'),
       COALESCE(report_size, 0), COALESCE(report_uploaded_at, updated_at)
FROM students
WHERE report_key IS NOT NULL;

-- 报告信息已完全由 reports 承载，删除 students 上的冗余列
DROP INDEX IF EXISTS idx_students_report_key;
ALTER TABLE students DROP COLUMN report_key;
ALTER TABLE students DROP COLUMN report_filename;
ALTER TABLE students DROP COLUMN report_size;
ALTER TABLE students DROP COLUMN report_uploaded_at;
