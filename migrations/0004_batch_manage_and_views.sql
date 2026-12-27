-- 批次从「报告上的一个字符串」升级为可管理的实体：说明、是否对学生可见、截止时间。
CREATE TABLE batches (
  name TEXT PRIMARY KEY,
  note TEXT NOT NULL DEFAULT '',
  visible INTEGER NOT NULL DEFAULT 1,
  due_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 已有的批次名全部登记进表，默认可见、无说明。
INSERT INTO batches (name, note, visible, due_at, created_at, updated_at)
SELECT batch_name, '', 1, NULL, MIN(uploaded_at), MAX(uploaded_at)
FROM reports
GROUP BY batch_name;

-- 按报告记录查看情况，教师才能在批次详情里看出「谁还没看」。
ALTER TABLE reports ADD COLUMN view_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reports ADD COLUMN last_viewed_at TEXT;
