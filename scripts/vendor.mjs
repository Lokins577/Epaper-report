// 把运行期需要的第三方前端库复制到 public/vendor，
// 避免在国内网络 / 微信内置浏览器里依赖外部 CDN。
import { copyFile, cp, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const target = path.join(root, "public", "vendor");

const files = [
  ["jszip/dist/jszip.min.js", "jszip.min.js"],
  ["pdfjs-dist/legacy/build/pdf.min.js", "pdf.min.js"],
  ["pdfjs-dist/legacy/build/pdf.worker.min.js", "pdf.worker.min.js"],
  // libarchive.js：浏览器端解压 rar / 7z（worker 与 wasm 必须同目录）
  ["libarchive.js/dist/libarchive.js", "libarchive/libarchive.js"],
  ["libarchive.js/dist/worker-bundle.js", "libarchive/worker-bundle.js"],
  ["libarchive.js/dist/libarchive.wasm", "libarchive/libarchive.wasm"],
  ["libarchive.js/LICENSE", "libarchive/LICENSE"],
];

// 中文 PDF 常用 CMap / 标准字体，pdf.js 按需懒加载
const dirs = [
  ["pdfjs-dist/cmaps", "cmaps"],
  ["pdfjs-dist/standard_fonts", "standard_fonts"],
];

await mkdir(target, { recursive: true });

for (const [from, to] of files) {
  const src = path.join(root, "node_modules", from);
  if (!existsSync(src)) {
    console.warn(`[vendor] 跳过（未安装）：${from}`);
    continue;
  }
  const dest = path.join(target, to);
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(src, dest);
  console.log(`[vendor] ${from} -> public/vendor/${to}`);
}

for (const [from, to] of dirs) {
  const src = path.join(root, "node_modules", from);
  if (!existsSync(src)) {
    console.warn(`[vendor] 跳过（未安装）：${from}`);
    continue;
  }
  await cp(src, path.join(target, to), { recursive: true });
  console.log(`[vendor] ${from}/ -> public/vendor/${to}/`);
}
