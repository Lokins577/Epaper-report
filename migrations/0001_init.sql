-- 学生台账：一个学号一行，密码默认等于学号（must_change_password = 1）
CREATE TABLE IF NOT EXISTS students (
  student_id            TEXT PRIMARY KEY,
  name                  TEXT NOT NULL,
  password_hash         TEXT NOT NULL,
  password_salt         TEXT NOT NULL,
  password_iterations   INTEGER NOT NULL DEFAULT 20000,
  must_change_password  INTEGER NOT NULL DEFAULT 1,
  password_updated_at   TEXT,
  report_key            TEXT,
  report_filename       TEXT,
  report_size           INTEGER,
  report_uploaded_at    TEXT,
  last_login_at         TEXT,
  download_count        INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_students_name ON students (name);
CREATE UNIQUE INDEX IF NOT EXISTS idx_students_report_key ON students (report_key);

-- 键值配置：管理员密码哈希等
CREATE TABLE IF NOT EXISTS settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- 登录失败限流：bucket 形如 'stu:2025001' / 'admin' / 'ip:1.2.3.4'
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket        TEXT PRIMARY KEY,
  count         INTEGER NOT NULL DEFAULT 0,
  window_start  INTEGER NOT NULL DEFAULT 0,
  locked_until  INTEGER NOT NULL DEFAULT 0,
  updated_at    INTEGER NOT NULL DEFAULT 0
);
