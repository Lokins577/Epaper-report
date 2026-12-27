import type { Env } from "../env";
import { hashPassword, type PasswordRecord } from "./crypto";

export type StudentRow = {
  student_id: string;
  name: string;
  class_name: string | null;
  password_hash: string;
  password_salt: string;
  password_iterations: number;
  must_change_password: number;
  password_updated_at: string | null;
  last_login_at: string | null;
  download_count: number;
  created_at: string;
  updated_at: string;
};

/** 一个学生可以有多份报告（按作文批次 + 模块区分，如「12.26作文练习 · 应用文」）。 */
export type ReportRow = {
  student_id: string;
  batch_name: string;
  module: string;
  r2_key: string;
  filename: string;
  size: number;
  uploaded_at: string;
  batch_note?: string | null;
  batch_due_at?: string | null;
};

export function passwordRecordOf(row: StudentRow): PasswordRecord {
  return { hash: row.password_hash, salt: row.password_salt, iterations: row.password_iterations };
}

export async function getStudent(env: Env, studentId: string): Promise<StudentRow | null> {
  return env.DB.prepare("SELECT * FROM students WHERE student_id = ?").bind(studentId).first<StudentRow>();
}

export async function listReports(env: Env, studentId: string): Promise<ReportRow[]> {
  const rows = await env.DB.prepare(
    `SELECT r.student_id, r.batch_name, r.module, r.r2_key, r.filename, r.size, r.uploaded_at,
            b.note AS batch_note, b.due_at AS batch_due_at
     FROM reports r
     LEFT JOIN batches b ON b.name = r.batch_name
     WHERE r.student_id = ? AND COALESCE(b.visible, 1) = 1
     ORDER BY b.created_at DESC, r.batch_name, r.module`,
  )
    .bind(studentId)
    .all<ReportRow>();
  return rows.results;
}

/** 首次导入时创建学生（初始密码 = 学号），已存在则只更新姓名与班级，绝不重置密码。 */
async function upsertStudent(
  env: Env,
  studentId: string,
  name: string,
  className: string | null,
): Promise<boolean> {
  const now = new Date().toISOString();
  const existing = await env.DB.prepare("SELECT student_id FROM students WHERE student_id = ?")
    .bind(studentId)
    .first<{ student_id: string }>();

  if (existing) {
    await env.DB.prepare(
      `UPDATE students SET name = ?1, class_name = COALESCE(?2, class_name), updated_at = ?3
       WHERE student_id = ?4`,
    )
      .bind(name, className, now, studentId)
      .run();
    return false;
  }

  const password = await hashPassword(studentId);
  await env.DB.prepare(
    `INSERT INTO students (
       student_id, name, class_name, password_hash, password_salt, password_iterations,
       must_change_password, created_at, updated_at
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7)
     ON CONFLICT(student_id) DO NOTHING`,
  )
    .bind(studentId, name, className, password.hash, password.salt, password.iterations, now)
    .run();
  return true;
}

/**
 * 写入一份报告：学生不存在则先建档；同一学生 + 同一批次 + 同一模块再次导入时替换旧报告，
 * 其它批次、其它模块不受影响。返回旧对象 key，供调用方删除 R2 里的旧文件。
 */
export async function saveStudentReport(
  env: Env,
  input: {
    studentId: string;
    name: string;
    className: string | null;
    batchName: string;
    module: string;
    reportKey: string;
    reportFilename: string;
    reportSize: number;
  },
): Promise<{ studentCreated: boolean; reportCreated: boolean; previousKey: string | null }> {
  const studentCreated = await upsertStudent(env, input.studentId, input.name, input.className);

  const existing = await env.DB.prepare(
    "SELECT r2_key FROM reports WHERE student_id = ? AND batch_name = ? AND module = ?",
  )
    .bind(input.studentId, input.batchName, input.module)
    .first<{ r2_key: string }>();

  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO reports (student_id, batch_name, module, r2_key, filename, size, uploaded_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT(student_id, batch_name, module) DO UPDATE SET
       r2_key = excluded.r2_key,
       filename = excluded.filename,
       size = excluded.size,
       uploaded_at = excluded.uploaded_at`,
  )
    .bind(input.studentId, input.batchName, input.module, input.reportKey, input.reportFilename, input.reportSize, now)
    .run();

  return {
    studentCreated,
    reportCreated: !existing,
    previousKey: existing?.r2_key ?? null,
  };
}

export type PublicReport = {
  key: string;
  batchName: string;
  batchNote: string;
  batchDueAt: string | null;
  module: string;
  filename: string;
  size: number;
  uploadedAt: string;
};

export type PublicStudent = {
  studentId: string;
  name: string;
  className: string | null;
  reports: PublicReport[];
  reportReady: boolean;
  reportCount: number;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  downloadCount: number;
};

export function toPublicStudent(row: StudentRow, reports: ReportRow[]): PublicStudent {
  return {
    studentId: row.student_id,
    name: row.name,
    className: row.class_name,
    reports: reports.map((report) => ({
      key: report.r2_key,
      batchName: report.batch_name,
      batchNote: report.batch_note ?? "",
      batchDueAt: report.batch_due_at ?? null,
      module: report.module,
      filename: report.filename,
      size: report.size,
      uploadedAt: report.uploaded_at,
    })),
    reportReady: reports.length > 0,
    reportCount: reports.length,
    mustChangePassword: row.must_change_password === 1,
    lastLoginAt: row.last_login_at,
    downloadCount: row.download_count,
  };
}
