export interface Env {
  DB: D1Database;
  REPORTS: R2Bucket;
  ASSETS: Fetcher;
  /** wrangler secret put SESSION_SECRET */
  SESSION_SECRET: string;
  /** wrangler secret put ADMIN_SETUP_TOKEN，仅用于首次设置/重置管理员密码 */
  ADMIN_SETUP_TOKEN: string;
  STUDENT_SESSION_TTL?: string;
  ADMIN_SESSION_TTL?: string;
}

export type AppContext = {
  env: Env;
  waitUntil: (promise: Promise<unknown>) => void;
};
