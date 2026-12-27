import type { Env } from "../env";
import { hashPassword, passwordVersion, verifyPassword, type PasswordRecord } from "../lib/crypto";
import { normalizeStudentIdInput } from "../lib/filename";
import { clientIp, fail, json, readJson } from "../lib/http";
import {
  STUDENT_IP_RATE,
  STUDENT_RATE,
  clearFailures,
  ipBucket,
  lockedSeconds,
  noteFailure,
  studentBucket,
  tooManyAttempts,
} from "../lib/ratelimit";
import {
  clearSessionCookie,
  isSecureRequest,
  issueSessionCookie,
  readSession,
  studentTtl,
  type Session,
} from "../lib/session";
import { getStudent, listReports, passwordRecordOf, toPublicStudent } from "../lib/students";

/** 学号不存在时也跑一次同代价的哈希，避免通过响应时间枚举学号。 */
let dummyRecord: PasswordRecord | null = null;
async function getDummyRecord(): Promise<PasswordRecord> {
  if (!dummyRecord) dummyRecord = await hashPassword("not-a-real-password");
  return dummyRecord;
}

function passwordProblem(password: string, studentId: string): string | null {
  if (password.length < 6 || password.length > 32) return "密码长度需为 6-32 位";
  if (password === studentId) return "新密码不能与学号相同";
  if (/^(\d)\1+$/.test(password)) return "密码不能是重复的单一字符";
  return null;
}

function studentSession(session: Session | null): Extract<Session, { role: "student" }> | Response {
  if (!session) return fail(401, "登录已过期，请重新登录");
  if (session.role !== "student") return fail(403, "请使用学生账号登录");
  return session;
}

export async function handleStudentLogin(request: Request, env: Env): Promise<Response> {
  const body = await readJson<{ studentId?: string; password?: string }>(request);
  if (!body) return fail(400, "请求格式错误");

  const studentId = normalizeStudentIdInput(String(body.studentId ?? ""));
  const password = String(body.password ?? "");
  if (!/^\d{4,24}$/.test(studentId)) return fail(400, "请输入正确的学号（纯数字）");
  if (!password) return fail(400, "请输入密码");
  if (password.length > 64) return fail(400, "密码过长");

  const ip = clientIp(request);
  const lock = Math.max(
    await lockedSeconds(env.DB, studentBucket(studentId)),
    await lockedSeconds(env.DB, ipBucket(ip)),
  );
  if (lock > 0) return tooManyAttempts(lock);

  const row = await getStudent(env, studentId);
  const record = row ? passwordRecordOf(row) : await getDummyRecord();
  const valid = await verifyPassword(password, record);

  if (!row || !valid) {
    // 学号不存在说明可能在遍历学号，才计入 IP 维度；
    // 已知学号只是密码输错时只锁该学号，避免全校同一出口 IP 被连带锁定。
    await noteFailure(env.DB, studentBucket(studentId), STUDENT_RATE);
    if (!row) await noteFailure(env.DB, ipBucket(ip), STUDENT_IP_RATE);
    return fail(401, "学号或密码错误");
  }

  const now = new Date().toISOString();
  await Promise.all([
    clearFailures(env.DB, studentBucket(studentId)),
    env.DB.prepare("UPDATE students SET last_login_at = ?1, updated_at = ?1 WHERE student_id = ?2")
      .bind(now, studentId)
      .run(),
  ]);

  const ttl = studentTtl(env);
  const cookie = await issueSessionCookie(
    env,
    { role: "student", studentId, pv: passwordVersion(row.password_hash), exp: Date.now() + ttl * 1000 },
    ttl,
    isSecureRequest(request),
  );

  return json({ ok: true, mustChangePassword: row.must_change_password === 1 }, 200, { "set-cookie": cookie });
}

export async function handleStudentLogout(request: Request): Promise<Response> {
  return json({ ok: true }, 200, { "set-cookie": clearSessionCookie(isSecureRequest(request)) });
}

export async function handleMe(request: Request, env: Env): Promise<Response> {
  const auth = studentSession(await readSession(request, env));
  if (auth instanceof Response) return auth;

  const row = await getStudent(env, auth.studentId);
  if (!row) return fail(404, "学生记录不存在，请联系老师");
  if (passwordVersion(row.password_hash) !== auth.pv) return fail(401, "密码已变更，请重新登录");
  const reports = await listReports(env, auth.studentId);
  return json({ ok: true, student: toPublicStudent(row, reports) });
}

export async function handleChangePassword(request: Request, env: Env): Promise<Response> {
  const auth = studentSession(await readSession(request, env));
  if (auth instanceof Response) return auth;

  const body = await readJson<{ currentPassword?: string; newPassword?: string }>(request);
  if (!body) return fail(400, "请求格式错误");
  const currentPassword = String(body.currentPassword ?? "");
  const newPassword = String(body.newPassword ?? "");
  if (!currentPassword) return fail(400, "请输入当前密码");

  const row = await getStudent(env, auth.studentId);
  if (!row) return fail(404, "学生记录不存在");
  if (passwordVersion(row.password_hash) !== auth.pv) return fail(401, "密码已变更，请重新登录");

  const ip = clientIp(request);
  const lock = Math.max(
    await lockedSeconds(env.DB, studentBucket(auth.studentId)),
    await lockedSeconds(env.DB, ipBucket(ip)),
  );
  if (lock > 0) return tooManyAttempts(lock);

  if (!(await verifyPassword(currentPassword, passwordRecordOf(row)))) {
    await noteFailure(env.DB, studentBucket(auth.studentId), STUDENT_RATE);
    return fail(401, "当前密码不正确");
  }

  const problem = passwordProblem(newPassword, auth.studentId);
  if (problem) return fail(400, problem);

  const record = await hashPassword(newPassword);
  const now = new Date().toISOString();
  await env.DB.prepare(
    `UPDATE students SET
       password_hash = ?1, password_salt = ?2, password_iterations = ?3,
       must_change_password = 0, password_updated_at = ?4, updated_at = ?4
     WHERE student_id = ?5`,
  )
    .bind(record.hash, record.salt, record.iterations, now, auth.studentId)
    .run();
  await clearFailures(env.DB, studentBucket(auth.studentId));

  const ttl = studentTtl(env);
  const cookie = await issueSessionCookie(
    env,
    { role: "student", studentId: auth.studentId, pv: passwordVersion(record.hash), exp: Date.now() + ttl * 1000 },
    ttl,
    isSecureRequest(request),
  );

  return json({ ok: true }, 200, { "set-cookie": cookie });
}
