import type { Env } from "../env";
import { fail, json, readJson } from "../lib/http";
import { requireAdmin } from "./admin";

type BatchMetaRow = {
  name: string;
  note: string;
  visible: number;
  due_at: string | null;
  created_at: string;
  updated_at: string;
};

type BatchListRow = BatchMetaRow & {
  report_count: number;
  viewed_count: number;
  student_count: number;
  last_upload_at: string | null;
  modules: string;
  classes: string;
};

type BatchReportRow = {
  student_id: string;
  module: string;
  r2_key: string;
  filename: string;
  size: number;
  uploaded_at: string;
  view_count: number;
  last_viewed_at: string | null;
  student_name: string;
  class_name: string | null;
  must_change_password: number;
  last_login_at: string | null;
};

function normalizeName(value: string): string {
  return value.normalize("NFKC").replace(/\s+/g, " ").trim();
}

function splitList(value: string): string[] {
  if (!value) return [];
  return Array.from(new Set(value.split(","))).filter(Boolean);
}

/** 批次总览：批次元信息 + 报告进度 + 查看率。 */
export async function handleAdminBatches(request: Request, env: Env): Promise<Response> {
  const auth = await requireAdmin(request, env);
  if (auth instanceof Response) return auth;

  const [batchRows, classRows] = await Promise.all([
    env.DB.prepare(
      `SELECT b.name, b.note, b.visible, b.due_at, b.created_at, b.updated_at,
              COUNT(r.r2_key) AS report_count,
              COALESCE(SUM(CASE WHEN r.view_count > 0 THEN 1 ELSE 0 END), 0) AS viewed_count,
              COUNT(DISTINCT r.student_id) AS student_count,
              MAX(r.uploaded_at) AS last_upload_at,
              COALESCE(GROUP_CONCAT(DISTINCT r.module), '') AS modules,
              COALESCE(GROUP_CONCAT(DISTINCT COALESCE(s.class_name, '')), '') AS classes
       FROM batches b
       LEFT JOIN reports r ON r.batch_name = b.name
       LEFT JOIN students s ON s.student_id = r.student_id
       GROUP BY b.name
       ORDER BY b.created_at DESC, b.name DESC`,
    ).all<BatchListRow>(),
    env.DB.prepare(
      "SELECT COALESCE(class_name, '') AS class_name, COUNT(*) AS total FROM students GROUP BY COALESCE(class_name, '')",
    ).all<{ class_name: string; total: number }>(),
  ]);

  const classTotals = new Map(classRows.results.map((row) => [row.class_name, row.total]));

  const batches = batchRows.results.map((row) => {
    const modules = splitList(row.modules);
    const classes = splitList(row.classes);
    const expected = classes.reduce((sum, name) => sum + (classTotals.get(name) ?? 0) * modules.length, 0);
    return {
      name: row.name,
      note: row.note,
      visible: row.visible === 1,
      dueAt: row.due_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      reportCount: row.report_count,
      viewedCount: row.viewed_count,
      studentCount: row.student_count,
      lastUploadAt: row.last_upload_at,
      modules,
      classes,
      expected,
      missingCount: Math.max(0, expected - row.report_count),
    };
  });

  return json({ ok: true, batches });
}

/** 批次详情：缺交名单 + 每个学生的模块齐全度与查看情况。 */
export async function handleAdminBatchDetail(
  request: Request,
  env: Env,
  rawName: string,
): Promise<Response> {
  const auth = await requireAdmin(request, env);
  if (auth instanceof Response) return auth;

  const batchName = normalizeName(rawName);
  const batch = await env.DB.prepare(
    "SELECT name, note, visible, due_at, created_at, updated_at FROM batches WHERE name = ?",
  )
    .bind(batchName)
    .first<BatchMetaRow>();
  if (!batch) return fail(404, "批次不存在");

  const reportRows = await env.DB.prepare(
    `SELECT r.student_id, r.module, r.r2_key, r.filename, r.size, r.uploaded_at,
            r.view_count, r.last_viewed_at,
            s.name AS student_name, s.class_name, s.must_change_password, s.last_login_at
     FROM reports r JOIN students s ON s.student_id = r.student_id
     WHERE r.batch_name = ?
     ORDER BY s.class_name IS NULL, s.class_name, s.student_id, r.module`,
  )
    .bind(batchName)
    .all<BatchReportRow>();

  const modules = Array.from(new Set(reportRows.results.map((row) => row.module))).sort();
  const classes = Array.from(new Set(reportRows.results.map((row) => row.class_name ?? "")));

  const byStudent = new Map<string, BatchReportRow[]>();
  for (const row of reportRows.results) {
    const list = byStudent.get(row.student_id);
    if (list) list.push(row);
    else byStudent.set(row.student_id, [row]);
  }

  type StudentBaseRow = {
    student_id: string;
    name: string;
    class_name: string | null;
    must_change_password: number;
    last_login_at: string | null;
  };

  let studentRows: StudentBaseRow[] = [];
  if (classes.length > 0) {
    const placeholders = classes.map(() => "?").join(",");
    const result = await env.DB.prepare(
      `SELECT student_id, name, class_name, must_change_password, last_login_at
       FROM students
       WHERE COALESCE(class_name, '') IN (${placeholders})
       ORDER BY class_name IS NULL, class_name, student_id`,
    )
      .bind(...classes)
      .all<StudentBaseRow>();
    studentRows = result.results;
  }

  const students = studentRows.map((row) => {
    const own = byStudent.get(row.student_id) ?? [];
    const ownModules = new Set(own.map((item) => item.module));
    return {
      studentId: row.student_id,
      name: row.name,
      className: row.class_name,
      mustChangePassword: row.must_change_password === 1,
      lastLoginAt: row.last_login_at,
      reports: own.map((item) => ({
        key: item.r2_key,
        module: item.module,
        filename: item.filename,
        size: item.size,
        uploadedAt: item.uploaded_at,
        viewCount: item.view_count,
        lastViewedAt: item.last_viewed_at,
      })),
      missing: modules.filter((module) => !ownModules.has(module)),
    };
  });

  const expected = students.length * modules.length;
  return json({
    ok: true,
    batch: {
      name: batch.name,
      note: batch.note,
      visible: batch.visible === 1,
      dueAt: batch.due_at,
      createdAt: batch.created_at,
      updatedAt: batch.updated_at,
    },
    modules,
    classes,
    students,
    summary: {
      studentCount: students.length,
      submittedStudents: byStudent.size,
      reportCount: reportRows.results.length,
      expected,
      missingCount: Math.max(0, expected - reportRows.results.length),
      viewedCount: reportRows.results.filter((row) => row.view_count > 0).length,
    },
  });
}

/** 更新批次说明、截止时间与是否对学生可见。 */
export async function handleAdminBatchUpdate(
  request: Request,
  env: Env,
  rawName: string,
): Promise<Response> {
  const auth = await requireAdmin(request, env);
  if (auth instanceof Response) return auth;

  const body = await readJson<{ note?: string; visible?: boolean; dueAt?: string | null }>(request);
  if (!body) return fail(400, "请求格式错误");

  const batchName = normalizeName(rawName);
  const current = await env.DB.prepare(
    "SELECT name, note, visible, due_at FROM batches WHERE name = ?",
  )
    .bind(batchName)
    .first<{ name: string; note: string; visible: number; due_at: string | null }>();
  if (!current) return fail(404, "批次不存在");

  const note = body.note === undefined ? current.note : String(body.note).trim().slice(0, 200);
  const visible = body.visible === undefined ? current.visible : body.visible ? 1 : 0;
  let dueAt = current.due_at;
  if (body.dueAt !== undefined) {
    const raw = String(body.dueAt ?? "").trim();
    if (raw && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return fail(400, "截止日期格式应为 YYYY-MM-DD");
    dueAt = raw || null;
  }

  await env.DB.prepare("UPDATE batches SET note = ?, visible = ?, due_at = ?, updated_at = ? WHERE name = ?")
    .bind(note, visible, dueAt, new Date().toISOString(), batchName)
    .run();
  return json({ ok: true });
}

/** 重命名批次：同一事务内改批次表与所有报告的批次字段。 */
export async function handleAdminBatchRename(
  request: Request,
  env: Env,
  rawName: string,
): Promise<Response> {
  const auth = await requireAdmin(request, env);
  if (auth instanceof Response) return auth;

  const body = await readJson<{ name?: string }>(request);
  if (!body) return fail(400, "请求格式错误");

  const batchName = normalizeName(rawName);
  const next = normalizeName(String(body.name ?? ""));
  if (!next || next.length > 80) return fail(400, "请填写 1–80 字的新批次名称");
  if (/[\\/]/.test(next)) return fail(400, "批次名称不能包含斜杠");

  const current = await env.DB.prepare("SELECT name FROM batches WHERE name = ?")
    .bind(batchName)
    .first<{ name: string }>();
  if (!current) return fail(404, "批次不存在");
  if (next === batchName) return json({ ok: true, name: next });

  const exists = await env.DB.prepare("SELECT name FROM batches WHERE name = ?").bind(next).first<{ name: string }>();
  if (exists) return fail(409, "已存在同名批次");

  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO batches (name, note, visible, due_at, created_at, updated_at)
       SELECT ?1, note, visible, due_at, created_at, ?2 FROM batches WHERE name = ?3`,
    ).bind(next, now, batchName),
    env.DB.prepare("UPDATE reports SET batch_name = ?1 WHERE batch_name = ?2").bind(next, batchName),
    env.DB.prepare("DELETE FROM batches WHERE name = ?1").bind(batchName),
  ]);
  return json({ ok: true, name: next });
}

/** 删除整批：先删 R2 里的 PDF，再删数据库记录，避免留下可下载的孤儿文件。 */
export async function handleAdminBatchDelete(
  request: Request,
  env: Env,
  rawName: string,
): Promise<Response> {
  const auth = await requireAdmin(request, env);
  if (auth instanceof Response) return auth;

  const batchName = normalizeName(rawName);
  const current = await env.DB.prepare("SELECT name FROM batches WHERE name = ?")
    .bind(batchName)
    .first<{ name: string }>();
  if (!current) return fail(404, "批次不存在");

  const keys = await env.DB.prepare("SELECT r2_key FROM reports WHERE batch_name = ?")
    .bind(batchName)
    .all<{ r2_key: string }>();
  const objects = keys.results.map((row) => `reports/${row.r2_key}.pdf`);
  for (let i = 0; i < objects.length; i += 500) {
    await env.REPORTS.delete(objects.slice(i, i + 500));
  }

  await env.DB.batch([
    env.DB.prepare("DELETE FROM reports WHERE batch_name = ?").bind(batchName),
    env.DB.prepare("DELETE FROM batches WHERE name = ?").bind(batchName),
  ]);
  return json({ ok: true, deletedReports: keys.results.length });
}
