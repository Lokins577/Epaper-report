import type { AppContext, Env } from "./env";
import { fail, isSameOrigin, json } from "./lib/http";
import {
  handleAdminExport,
  handleAdminImport,
  handleAdminLogin,
  handleAdminLogout,
  handleAdminResetPassword,
  handleAdminSetup,
  handleAdminState,
  handleAdminStudents,
} from "./routes/admin";
import { handleChangePassword, handleMe, handleStudentLogin, handleStudentLogout } from "./routes/auth";
import {
  handleAdminBatchDelete,
  handleAdminBatchDetail,
  handleAdminBatchRename,
  handleAdminBatches,
  handleAdminBatchUpdate,
} from "./routes/batches";
import { handleReportFile } from "./routes/report";

type Params = Record<string, string>;
type Handler = (request: Request, env: Env, ctx: AppContext, params: Params) => Promise<Response>;

const ROUTES: Array<{ method: string; path: string; handler: Handler }> = [
  {
    method: "GET",
    path: "/api/health",
    handler: async () => json({ ok: true, time: new Date().toISOString() }),
  },
  { method: "POST", path: "/api/auth/login", handler: (req, env) => handleStudentLogin(req, env) },
  { method: "POST", path: "/api/auth/logout", handler: (req) => handleStudentLogout(req) },
  { method: "POST", path: "/api/auth/password", handler: (req, env) => handleChangePassword(req, env) },
  { method: "GET", path: "/api/me", handler: (req, env) => handleMe(req, env) },
  {
    method: "GET",
    path: "/api/report/file/:key",
    handler: (req, env, ctx, params) => handleReportFile(req, env, ctx, params.key ?? ""),
  },
  { method: "GET", path: "/api/admin/state", handler: (req, env) => handleAdminState(req, env) },
  { method: "POST", path: "/api/admin/setup", handler: (req, env) => handleAdminSetup(req, env) },
  { method: "POST", path: "/api/admin/login", handler: (req, env) => handleAdminLogin(req, env) },
  { method: "POST", path: "/api/admin/logout", handler: (req) => handleAdminLogout(req) },
  { method: "GET", path: "/api/admin/students", handler: (req, env) => handleAdminStudents(req, env) },
  { method: "GET", path: "/api/admin/batches", handler: (req, env) => handleAdminBatches(req, env) },
  {
    method: "GET",
    path: "/api/admin/batches/:name",
    handler: (req, env, _ctx, params) => handleAdminBatchDetail(req, env, params.name ?? ""),
  },
  {
    method: "POST",
    path: "/api/admin/batches/:name",
    handler: (req, env, _ctx, params) => handleAdminBatchUpdate(req, env, params.name ?? ""),
  },
  {
    method: "POST",
    path: "/api/admin/batches/:name/rename",
    handler: (req, env, _ctx, params) => handleAdminBatchRename(req, env, params.name ?? ""),
  },
  {
    method: "POST",
    path: "/api/admin/batches/:name/delete",
    handler: (req, env, _ctx, params) => handleAdminBatchDelete(req, env, params.name ?? ""),
  },
  { method: "POST", path: "/api/admin/import", handler: (req, env) => handleAdminImport(req, env) },
  { method: "POST", path: "/api/admin/reset-password", handler: (req, env) => handleAdminResetPassword(req, env) },
  { method: "GET", path: "/api/admin/export.csv", handler: (req, env) => handleAdminExport(req, env) },
];

function matchPath(pattern: string, pathname: string): Params | null {
  const expected = pattern.split("/").filter(Boolean);
  const actual = pathname.split("/").filter(Boolean);
  if (expected.length !== actual.length) return null;
  const params: Params = {};
  for (let i = 0; i < expected.length; i += 1) {
    const segment = expected[i]!;
    const value = actual[i]!;
    if (segment.startsWith(":")) {
      params[segment.slice(1)] = decodeURIComponent(value);
    } else if (segment !== value) {
      return null;
    }
  }
  return params;
}

async function handleApi(request: Request, env: Env, ctx: AppContext): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method === "HEAD" ? "GET" : request.method;

  if (method !== "GET" && !isSameOrigin(request)) {
    return fail(403, "请求来源不合法");
  }

  let pathMatched = false;
  for (const route of ROUTES) {
    const params = matchPath(route.path, url.pathname);
    if (!params) continue;
    pathMatched = true;
    if (route.method !== method) continue;
    return route.handler(request, env, ctx, params);
  }
  return fail(pathMatched ? 405 : 404, pathMatched ? "请求方法不支持" : "接口不存在");
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const appCtx: AppContext = { env, waitUntil: (promise) => ctx.waitUntil(promise) };

    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, appCtx);
      } catch (error) {
        console.error("api error", url.pathname, error);
        const message = error instanceof Error ? error.message : "未知错误";
        if (message.includes("SESSION_SECRET")) return fail(500, message);
        return fail(500, "服务器内部错误，请稍后再试");
      }
    }

    // 其余请求交给 Workers 静态资源（HTML / CSS / JS / 内置 pdf.js）
    return env.ASSETS.fetch(request);
  },
};
