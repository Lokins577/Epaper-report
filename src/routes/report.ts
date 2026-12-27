import type { AppContext, Env } from "../env";
import { fail } from "../lib/http";
import { readSession } from "../lib/session";
import type { ReportRow, StudentRow } from "../lib/students";

function contentDisposition(mode: "inline" | "attachment", fileName: string, studentId: string): string {
  const ascii = `report-${studentId}.pdf`;
  return `${mode}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/**
 * 学生/教师取报告：先校验会话，再确认该会话确实拥有这个随机 key，最后从私有 R2 读流返回。
 * R2 桶不开放公共访问，链接本身不可猜，但真正的鉴权在这里。
 */
export async function handleReportFile(
  request: Request,
  env: Env,
  ctx: AppContext,
  key: string,
): Promise<Response> {
  if (!/^[a-z0-9]{24,64}$/.test(key)) return fail(404, "报告不存在");

  const session = await readSession(request, env);
  if (!session) return fail(401, "登录已过期，请重新登录");

  const report = await env.DB.prepare(
    "SELECT student_id, batch_name, module, r2_key, filename, size, uploaded_at FROM reports WHERE r2_key = ?",
  )
    .bind(key)
    .first<ReportRow>();
  if (!report) return fail(404, "报告不存在");
  if (session.role === "student" && report.student_id !== session.studentId) return fail(404, "报告不存在");

  const student = await env.DB.prepare("SELECT * FROM students WHERE student_id = ?")
    .bind(report.student_id)
    .first<StudentRow>();
  if (!student) return fail(404, "报告不存在");

  const download = new URL(request.url).searchParams.get("dl") === "1";
  const objectKey = `reports/${key}.pdf`;
  const fileName = [report.student_id, student.name, report.batch_name, report.module]
    .filter(Boolean)
    .join("-") + ".pdf";

  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch) {
    const head = await env.REPORTS.head(objectKey);
    if (!head) return fail(404, "报告文件不存在，请联系老师");
    if (head.httpEtag === ifNoneMatch) {
      return new Response(null, {
        status: 304,
        headers: {
          etag: head.httpEtag,
          "cache-control": "private, max-age=86400, immutable",
        },
      });
    }
  }

  const object = await env.REPORTS.get(objectKey, { range: request.headers });
  if (!object || !("body" in object)) return fail(404, "报告文件不存在，请联系老师");

  const headers = new Headers();
  headers.set("content-type", "application/pdf");
  headers.set("content-disposition", contentDisposition(download ? "attachment" : "inline", fileName, report.student_id));
  headers.set("cache-control", "private, max-age=86400, immutable");
  headers.set("etag", object.httpEtag);
  headers.set("last-modified", new Date(object.uploaded).toUTCString());
  headers.set("accept-ranges", "bytes");
  headers.set("x-content-type-options", "nosniff");

  const range = object.range;
  const hasRange = Boolean(request.headers.get("range"));
  if (hasRange) {
    const offset = (range && "offset" in range && range.offset) || 0;
    const length = (range && "length" in range && range.length) || Math.max(0, object.size - offset);
    headers.set("content-length", String(length));
    headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
  } else {
    headers.set("content-length", String(object.size));
  }

  if (download && session.role === "student") {
    ctx.waitUntil(
      env.DB.prepare("UPDATE students SET download_count = download_count + 1 WHERE student_id = ?")
        .bind(report.student_id)
        .run()
        .catch(() => undefined),
    );
  }

  if (request.method === "HEAD") {
    return new Response(null, { status: hasRange ? 206 : 200, headers });
  }
  return new Response(object.body, { status: hasRange ? 206 : 200, headers });
}
