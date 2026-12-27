import type { Env } from "../env";
import { fromBase64Url, hmac, timingSafeEqualBytes, toBase64Url } from "./crypto";
import { getCookie } from "./http";

export const SESSION_COOKIE = "ep_session";

export type Session =
  | { role: "student"; studentId: string; pv: string; exp: number }
  | { role: "admin"; pv: string; exp: number };

export function sessionSecret(env: Env): string {
  const secret = env.SESSION_SECRET?.trim();
  if (!secret || secret.length < 16) {
    throw new Error("SESSION_SECRET 未配置或过短（至少 16 字符），请用 wrangler secret put SESSION_SECRET 设置");
  }
  return secret;
}

export function studentTtl(env: Env): number {
  const value = Number(env.STUDENT_SESSION_TTL);
  return Number.isFinite(value) && value > 0 ? value : 604800;
}

export function adminTtl(env: Env): number {
  const value = Number(env.ADMIN_SESSION_TTL);
  return Number.isFinite(value) && value > 0 ? value : 28800;
}

function encodePayload(payload: Session): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
}

/** 生成会话 cookie（HMAC 签名，服务端无状态）。 */
export async function issueSessionCookie(env: Env, session: Session, maxAge: number, secure: boolean): Promise<string> {
  const secret = sessionSecret(env);
  const body = encodePayload(session);
  const signature = toBase64Url(await hmac(secret, body));
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(`${body}.${signature}`)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookie(secure: boolean): string {
  const parts = [`${SESSION_COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export async function readSession(request: Request, env: Env): Promise<Session | null> {
  const raw = getCookie(request, SESSION_COOKIE);
  if (!raw) return null;
  const dot = raw.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = raw.slice(0, dot);
  const signature = raw.slice(dot + 1);

  const secret = env.SESSION_SECRET?.trim();
  if (!secret || secret.length < 16) return null;

  let provided: Uint8Array;
  try {
    provided = fromBase64Url(signature);
  } catch {
    return null;
  }
  const expected = await hmac(secret, body);
  if (!timingSafeEqualBytes(provided, expected)) return null;

  let payload: Session;
  try {
    payload = JSON.parse(new TextDecoder().decode(fromBase64Url(body))) as Session;
  } catch {
    return null;
  }
  if (!payload || typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
  if (payload.role !== "student" && payload.role !== "admin") return null;
  return payload;
}

export function isSecureRequest(request: Request): boolean {
  return new URL(request.url).protocol === "https:";
}
