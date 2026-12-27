/**
 * 登录失败计数与锁定。
 * 两个维度同时生效：按学号（防止用一个 IP 遍历学号）和按 IP（防止一台机器爆破）。
 * 全部落在 D1 的 rate_limits 表，KV 级别的一致性在这里并不需要。
 */
export type RatePolicy = {
  maxFailures: number;
  windowSeconds: number;
  lockSeconds: number;
};

export const STUDENT_RATE: RatePolicy = { maxFailures: 5, windowSeconds: 600, lockSeconds: 900 };
/** 只统计"学号不存在"的尝试，用于识别遍历学号的行为，避免全校共用出口 IP 被连带锁定。 */
export const STUDENT_IP_RATE: RatePolicy = { maxFailures: 40, windowSeconds: 600, lockSeconds: 900 };
export const ADMIN_RATE: RatePolicy = { maxFailures: 8, windowSeconds: 900, lockSeconds: 900 };
export const ADMIN_IP_RATE: RatePolicy = { maxFailures: 15, windowSeconds: 900, lockSeconds: 900 };

export function studentBucket(studentId: string): string {
  return `stu:${studentId}`;
}

export function adminBucket(): string {
  return "admin";
}

export function ipBucket(ip: string): string {
  return `ip:${ip}`;
}

/** 返回剩余锁定秒数，0 表示未锁定。 */
export async function lockedSeconds(db: D1Database, bucket: string, now = Math.floor(Date.now() / 1000)): Promise<number> {
  const row = await db
    .prepare("SELECT locked_until FROM rate_limits WHERE bucket = ?")
    .bind(bucket)
    .first<{ locked_until: number }>();
  if (!row?.locked_until) return 0;
  return Math.max(0, row.locked_until - now);
}

export async function noteFailure(db: D1Database, bucket: string, policy: RatePolicy): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db
    .prepare(
      `INSERT INTO rate_limits (bucket, count, window_start, locked_until, updated_at)
       VALUES (?1, 1, ?2, 0, ?2)
       ON CONFLICT(bucket) DO UPDATE SET
         count = CASE WHEN ?2 - rate_limits.window_start >= ?3 THEN 1 ELSE rate_limits.count + 1 END,
         window_start = CASE WHEN ?2 - rate_limits.window_start >= ?3 THEN ?2 ELSE rate_limits.window_start END,
         locked_until = CASE
           WHEN (CASE WHEN ?2 - rate_limits.window_start >= ?3 THEN 1 ELSE rate_limits.count + 1 END) >= ?4
           THEN ?2 + ?5
           ELSE rate_limits.locked_until
         END,
         updated_at = ?2`,
    )
    .bind(bucket, now, policy.windowSeconds, policy.maxFailures, policy.lockSeconds)
    .run();
}

export async function clearFailures(db: D1Database, bucket: string): Promise<void> {
  await db.prepare("DELETE FROM rate_limits WHERE bucket = ?").bind(bucket).run();
}

export function tooManyAttempts(retryAfter: number): Response {
  return new Response(
    JSON.stringify({ ok: false, error: `尝试次数过多，请在 ${Math.ceil(retryAfter / 60)} 分钟后重试`, retryAfter }),
    {
      status: 429,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": String(retryAfter),
      },
    },
  );
}
