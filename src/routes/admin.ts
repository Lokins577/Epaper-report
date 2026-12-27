import type { Env } from "../env";
import { hashPassword, passwordVersion, randomToken, timingSafeEqualText, verifyPassword, type PasswordRecord } from "../lib/crypto";
import { parseReportPath } from "../lib/filename";
import { clientIp, fail, json, readJson } from "../lib/http";
import {
  ADMIN_IP_RATE,
  ADMIN_RATE,
  adminBucket,
  clearFailures,
  ipBucket,
  lockedSeconds,
  noteFailure,
  tooManyAttempts,
} from "../lib/ratelimit";
import { adminTtl, clearSessionCookie, isSecureRequest, issueSessionCookie, readSession } from "../lib/session";
import { saveStudentReport } from "../lib/students";

const MAX_PDF_BYTES = 40 * 1024 * 1024;

const SETTING_HASH = "admin.password_hash";
const SETTING_SALT = "admin.password_salt";
const SETTING_ITER = "admin.password_iterations";

async function getSetting(env: Env, key: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

async function getAdminPassword(env: Env): Promise<PasswordRecord | null> {
  const [hash, salt, iterations] = await Promise.all([
    getSetting(env, SETTING_HASH),
    getSetting(env, SETTING_SALT),
    getSetting(env, SETTING_ITER),
  ]);
  if (!hash || !salt || !iterations) return null;
  return { hash, salt, iterations: Number(iterations) };
}

async function saveAdminPassword(env: Env, record: PasswordRecord): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .bind(SETTING_HASH, record.hash, now),
    env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .bind(SETTING_SALT, record.salt, now),
    env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .bind(SETTING_ITER, String(record.iterations), now),
  ]);
}

async function requireAdmin(request: Request, env: Env): Promise<{ pv: string } | Response> {
  const session = await readSession(request, env);
  if (!session) return fail(401, "请先登录教师账号");
  if (session.role !== "admin") return fail(403, "需要教师账号");
  const record = await getAdminPassword(env);
  if (!record) return fail(409, "管理员密码尚未初始化");
  if (passwordVersion(record.hash) !== session.pv) return fail(401, "管理员密码已变更，请重新登录");
  return { pv: session.pv };
}

export async function handleAdminState(request: Request, env: Env): Promise<Response> {
  const record = await getAdminPassword(env);
  const session = await readSession(request, env);
  return json({
    ok: true,
    initialized: Boolean(record),
    loggedIn: Boolean(session && session.role === "admin" && record && passwordVersion(record.hash) === session.pv),
    setupTokenConfigured: Boolean(env.ADMIN_SETUP_TOKEN),
  });
}

/** 首次设置 / 忘记密码后重置，都需要 ADMIN_SETUP_TOKEN 这个高权限口令。 */
export async function handleAdminSetup(request: Request, env: Env): Promise<Response> {
  const body = await readJson<{ token?: string; password?: string }>(request);
  if (!body) return fail(400, "请求格式错误");

  const ip = clientIp(request);
  const lock = Math.max(
    await lockedSeconds(env.DB, adminBucket()),
    await lockedSeconds(env.DB, ipBucket(ip)),
  );
  if (lock > 0) return tooManyAttempts(lock);

  const expected = env.ADMIN_SETUP_TOKEN?.trim() ?? "";
  if (!expected) return fail(503, "未配置 ADMIN_SETUP_TOKEN，无法初始化管理员密码");
  if (!timingSafeEqualText(String(body.token ?? ""), expected)) {
    await noteFailure(env.DB, ipBucket(ip), ADMIN_IP_RATE);
    return fail(403, "设置口令不正确");
  }

  const password = String(body.password ?? "");
  if (password.length < 8 || password.length > 64) return fail(400, "管理员密码长度需为 8-64 位");

  const record = await hashPassword(password);
  await saveAdminPassword(env, record);

  const ttl = adminTtl(env);
  const cookie = await issueSessionCookie(
    env,
    { role: "admin", pv: passwordVersion(record.hash), exp: Date.now() + ttl * 1000 },
    ttl,
    isSecureRequest(request),
  );
  return json({ ok: true }, 200, { "set-cookie": cookie });
}

export async function handleAdminLogin(request: Request, env: Env): Promise<Response> {
  const body = await readJson<{ password?: string }>(request);
  if (!body) return fail(400, "请求格式错误");
  const password = String(body.password ?? "");
  if (!password) return fail(400, "请输入管理员密码");

  const ip = clientIp(request);
  const lock = Math.max(
    await lockedSeconds(env.DB, adminBucket()),
    await lockedSeconds(env.DB, ipBucket(ip)),
  );
  if (lock > 0) return tooManyAttempts(lock);

  const record = await getAdminPassword(env);
  if (!record) return fail(409, "管理员密码尚未初始化");

  if (!(await verifyPassword(password, record))) {
    await Promise.all([
      noteFailure(env.DB, adminBucket(), ADMIN_RATE),
      noteFailure(env.DB, ipBucket(ip), ADMIN_IP_RATE),
    ]);
    return fail(401, "密码错误");
  }

  await clearFailures(env.DB, adminBucket());
  const ttl = adminTtl(env);
  const cookie = await issueSessionCookie(
    env,
    { role: "admin", pv: passwordVersion(record.hash), exp: Date.now() + ttl * 1000 },
    ttl,
    isSecureRequest(request),
  );
  return json({ ok: true }, 200, { "set-cookie": cookie });
}

export async function handleAdminLogout(request: Request): Promise<Response> {
  return json({ ok: true }, 200, { "set-cookie": clearSessionCookie(isSecureRequest(request)) });
}

/** 单个 PDF 导入：文件名 / 压缩包内路径由前端带过来（x-file-name / x-file-path），服务端统一解析，
 * 保证"解析规则只有一份"，也避免浏览器端解析结果被篡改。班级由表单提供（x-class-name），
 * 缺失时退回压缩包内的班级目录。 */
export async function handleAdminImport(request: Request, env: Env): Promise<Response> {
  const auth = await requireAdmin(request, env);
  if (auth instanceof Response) return auth;

  let batchName: string;
  try {
    batchName = decodeURIComponent(request.headers.get("x-batch-name") ?? "").normalize("NFKC").trim();
  } catch {
    return fail(400, "批次名称编码错误");
  }
  if (!batchName || batchName.length > 80) return fail(400, "请填写 1–80 字的作文批次名称");

  const rawName = request.headers.get("x-file-name");
  if (!rawName) return fail(400, "缺少文件名");
  let fileName: string;
  try {
    fileName = decodeURIComponent(rawName);
  } catch {
    return fail(400, "文件名编码错误");
  }
  if (fileName.length > 400) return fail(400, "文件名过长");

  let filePath = fileName;
  const rawPath = request.headers.get("x-file-path");
  if (rawPath) {
    try {
      const decoded = decodeURIComponent(rawPath);
      if (decoded.length > 800) return fail(400, "文件路径过长");
      if (decoded) filePath = decoded;
    } catch {
      return fail(400, "文件路径编码错误");
    }
  }

  let className: string | null = null;
  const rawClass = request.headers.get("x-class-name");
  if (rawClass) {
    try {
      className = decodeURIComponent(rawClass).normalize("NFKC").replace(/\s+/g, "").slice(0, 20).trim() || null;
    } catch {
      return fail(400, "班级名称编码错误");
    }
  }

  const buffer = await request.arrayBuffer();
  if (buffer.byteLength === 0) return fail(400, "文件内容为空");
  if (buffer.byteLength > MAX_PDF_BYTES) return fail(413, "单个 PDF 超过 40MB");

  const magic = new TextDecoder("latin1").decode(new Uint8Array(buffer, 0, Math.min(5, buffer.byteLength)));
  if (magic !== "%PDF-") return fail(422, "不是有效的 PDF 文件");

  const parsed = parseReportPath(filePath);
  if (!parsed.ok) return json({ ok: false, fileName, reason: parsed.reason }, 422);

  const finalClass = className ?? parsed.classHint;

  const key = randomToken(24);
  await env.REPORTS.put(`reports/${key}.pdf`, buffer, {
    httpMetadata: { contentType: "application/pdf" },
    customMetadata: {
      studentId: parsed.studentId,
      name: parsed.name,
      module: encodeURIComponent(parsed.module),
      originalName: encodeURIComponent(fileName),
    },
  });

  const result = await saveStudentReport(env, {
    studentId: parsed.studentId,
    name: parsed.name,
    className: finalClass,
    batchName,
    module: parsed.module,
    reportKey: key,
    reportFilename: fileName,
    reportSize: buffer.byteLength,
  });

  if (result.previousKey && result.previousKey !== key) {
    await env.REPORTS.delete(`reports/${result.previousKey}.pdf`).catch(() => undefined);
  }

  return json({
    ok: true,
    fileName,
    studentId: parsed.studentId,
    name: parsed.name,
    className: finalClass,
    batchName,
    module: parsed.module,
    created: result.studentCreated,
    reportCreated: result.reportCreated,
    replaced: Boolean(result.previousKey),
  });
}

type AdminStudentRow = {
  student_id: string;
  name: string;
  class_name: string | null;
  must_change_password: number;
  last_login_at: string | null;
  download_count: number;
  report_count: number;
  last_upload_at: string | null;
};

type AdminReportRow = {
  student_id: string;
  batch_name: string;
  module: string;
  filename: string;
  size: number;
  uploaded_at: string;
};

export async function handleAdminStudents(request: Request, env: Env): Promise<Response> {
  const auth = await requireAdmin(request, env);
  if (auth instanceof Response) return auth;

  const [studentRows, reportRows] = await Promise.all([
    env.DB.prepare(
      `SELECT s.student_id, s.name, s.class_name, s.must_change_password, s.last_login_at, s.download_count,
              COUNT(r.r2_key) AS report_count, MAX(r.uploaded_at) AS last_upload_at
       FROM students s LEFT JOIN reports r ON r.student_id = s.student_id
       GROUP BY s.student_id
       ORDER BY s.class_name IS NULL, s.class_name, s.student_id`,
    ).all<AdminStudentRow>(),
    env.DB.prepare(
      "SELECT student_id, batch_name, module, filename, size, uploaded_at FROM reports ORDER BY batch_name, module",
    ).all<AdminReportRow>(),
  ]);

  const reportsByStudent = new Map<string, AdminReportRow[]>();
  for (const report of reportRows.results) {
    const list = reportsByStudent.get(report.student_id);
    if (list) list.push(report);
    else reportsByStudent.set(report.student_id, [report]);
  }

  const students = studentRows.results.map((row) => ({
    studentId: row.student_id,
    name: row.name,
    className: row.class_name,
    reports: (reportsByStudent.get(row.student_id) ?? []).map((report) => ({
      batchName: report.batch_name,
      module: report.module,
      filename: report.filename,
      size: report.size,
      uploadedAt: report.uploaded_at,
    })),
    reportReady: row.report_count > 0,
    reportCount: row.report_count,
    lastUploadAt: row.last_upload_at,
    mustChangePassword: row.must_change_password === 1,
    lastLoginAt: row.last_login_at,
    downloadCount: row.download_count,
  }));

  const classes = new Set<string>();
  const stats = students.reduce(
    (acc, item) => {
      acc.total += 1;
      acc.reports += item.reportCount;
      if (item.className) classes.add(item.className);
      if (item.reportReady) acc.ready += 1;
      if (!item.mustChangePassword) acc.passwordChanged += 1;
      if (item.lastLoginAt) acc.loggedIn += 1;
      return acc;
    },
    { total: 0, reports: 0, ready: 0, passwordChanged: 0, loggedIn: 0 },
  );

  return json({
    ok: true,
    students,
    batches: Array.from(new Set(reportRows.results.map((row) => row.batch_name))),
    stats: { ...stats, classes: classes.size },
  });
}

export async function handleAdminResetPassword(request: Request, env: Env): Promise<Response> {
  const auth = await requireAdmin(request, env);
  if (auth instanceof Response) return auth;

  const body = await readJson<{ studentId?: string }>(request);
  const studentId = String(body?.studentId ?? "").trim();
  if (!/^\d{4,24}$/.test(studentId)) return fail(400, "学号格式不正确");

  const now = new Date().toISOString();
  const record = await hashPassword(studentId);
  const result = await env.DB.prepare(
    `UPDATE students SET
       password_hash = ?1, password_salt = ?2, password_iterations = ?3,
       must_change_password = 1, password_updated_at = ?4, updated_at = ?4
     WHERE student_id = ?5`,
  )
    .bind(record.hash, record.salt, record.iterations, now, studentId)
    .run();

  if (!result.meta.changes) return fail(404, "该学号不存在");
  await clearFailures(env.DB, `stu:${studentId}`);
  return json({ ok: true });
}

function csvCell(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function handleAdminExport(request: Request, env: Env): Promise<Response> {
  const auth = await requireAdmin(request, env);
  if (auth instanceof Response) return auth;

  const url = new URL(request.url);
  const origin = url.origin;
  const className = (url.searchParams.get("class") ?? "").trim();
  const batchName = (url.searchParams.get("batch") ?? "").trim();
  const rows = await env.DB.prepare(
    `SELECT s.student_id, s.name, s.class_name, s.must_change_password, s.last_login_at, s.download_count,
            COUNT(r.r2_key) AS report_count,
            COALESCE(GROUP_CONCAT(DISTINCT r.batch_name), '') AS batches,
            COALESCE(GROUP_CONCAT(r.module, '、'), '') AS modules
     FROM students s LEFT JOIN reports r ON r.student_id = s.student_id
     WHERE (?1 = '' OR s.class_name = ?1) AND (?2 = '' OR r.batch_name = ?2)
     GROUP BY s.student_id
     ORDER BY s.class_name IS NULL, s.class_name, s.student_id`,
  )
    .bind(className, batchName)
    .all<{
      student_id: string;
      name: string;
      class_name: string | null;
      must_change_password: number;
      last_login_at: string | null;
      download_count: number;
      report_count: number;
      batches: string;
      modules: string;
    }>();

  const header = [
    "班级",
    "学号",
    "姓名",
    "报告数",
    "报告批次",
    "报告模块",
    "初始密码是否已修改",
    "最近登录时间",
    "下载次数",
    "查阅入口",
  ];
  const lines = [header.join(",")];
  for (const row of rows.results) {
    lines.push(
      [
        csvCell(row.class_name ?? "未分班"),
        csvCell(row.student_id),
        csvCell(row.name),
        csvCell(row.report_count),
        csvCell(row.batches),
        csvCell(row.modules),
        csvCell(row.must_change_password === 1 ? "否" : "是"),
        csvCell(row.last_login_at ? row.last_login_at.replace("T", " ").slice(0, 19) : ""),
        csvCell(row.download_count),
        csvCell(`${origin}/app?id=${encodeURIComponent(row.student_id)}`),
      ].join(","),
    );
  }

  const csv = `\uFEFF${lines.join("\r\n")}\r\n`;
  const sanitize = (value: string) => value.replace(/[\\/:*?"<>|]/g, "_");
  const suffix = (className ? `-${sanitize(className)}` : "") + (batchName ? `-${sanitize(batchName)}` : "");
  const fileName = `报告分发名单${suffix}-${new Date().toISOString().slice(0, 10)}.csv`;
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="students.csv"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      "cache-control": "no-store",
    },
  });
}
