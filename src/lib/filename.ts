/**
 * 从老师上传的 PDF 路径里解析「学号 + 姓名 + 模块」。
 *
 * 目标：尽量容错，同时避免"猜错"——宁可判定为无法识别，也不要把报告挂到错误的学生名下。
 *
 * 真实样本（7班.rar，姓名学号已脱敏）的命名：`7班/应用文/学生报告/200101_张小明_应用文.pdf`，
 * 即「班级/模块/学生报告/学号_姓名_模块.pdf」。因此模块优先取目录名，
 * 没有目录层级时（老师把 PDF 拉平了）再按文件名里的模块关键词兜底。
 *
 * 同时兼容的常见写法（全角/半角、括号、前后缀都能处理）：
 *   张小明-2025001.pdf
 *   2025001-张小明.pdf
 *   2025001_张小明_英语作文_批改报告.pdf
 *   【已批改】高一(3)班 张小明 2025001.pdf
 *   张小明2025001(1).pdf
 *   2025001 张小明 副本.pdf
 */
export type ParseOk = { ok: true; studentId: string; name: string; cleaned: string };
export type ParseFail = { ok: false; reason: string };
export type ParseResult = ParseOk | ParseFail;
export type ParsedReport = ParseOk & { module: string; classHint: string | null };

/** 学号：连续 5~20 位数字。如学校学号为其它长度，改这里即可。 */
const STUDENT_ID_MIN_DIGITS = 5;
const STUDENT_ID_MAX_DIGITS = 20;

/** 出现在文件名里的非姓名/非学号噪声词，按长度倒序替换，避免"修改版"被"修改"先吃掉一半。 */
const NOISE_WORDS = [
  "英语作文",
  "作文批改",
  "批改报告",
  "读后续写",
  "概要写作",
  "应用文",
  "续写",
  "扫描件",
  "最终版",
  "修改版",
  "修改稿",
  "已批改",
  "未批改",
  "批阅",
  "评阅",
  "扫描",
  "初稿",
  "终稿",
  "定稿",
  "副本",
  "附件",
  "上传",
  "英语",
  "作文",
  "批改",
  "报告",
  "年级",
  "班级",
  "班别",
  "学号",
  "考号",
  "座号",
  "编号",
  "姓名",
  "学生",
  "老师",
  "教师",
  "学校",
  "中学",
  "附中",
  "高中",
  "初中",
  "小学",
  "级",
  "届",
  "期中",
  "期末",
  "月考",
  "试卷",
  "答案",
  "原文",
  "成绩",
  "评价",
  "评语",
  "点评",
  "批注",
  "版本",
  "语文",
  "数学",
  "物理",
  "化学",
  "生物",
  "政治",
  "历史",
  "地理",
  "体育",
  "音乐",
  "美术",
  "信息",
  "综合",
  "素质",
  "班主任",
  "同学",
  "家长",
  "签名",
  "分数",
  "等级",
  "建议",
  "内容",
  "题目",
  "提纲",
  "结构",
  "语法",
  "拼写",
  "书写",
  "卷面",
  "格式",
  "字数",
  "高一",
  "高二",
  "高三",
  "初一",
  "初二",
  "初三",
  "班",
].sort((a, b) => b.length - a.length);

const ASCII_NOISE = /\b(?:copy|final|draft|rev(?:ision)?|version|ver|pdf|docx?|scan(?:ned)?)\b/gi;

/** 分隔符：空格、各种横线、下划线、括号、顿号、全角标点等。 */
const SEPARATORS = /[\s_\-—–~～·．,，.。、:：;；|/\\()（）\[\]【】{}<>《》「」『』"'“”‘’+＋=＝*&@#＃!！?？%％※]+/g;

const CJK_RUN = /[\u4e00-\u9fa5]{2,6}/g;

/** 姓名不可能是这些词，命中则丢弃（噪声表删完后剩下的同级干扰词）。 */
const NAME_STOPWORDS = new Set([
  "英语",
  "应用文",
  "读后续写",
  "续写",
  "概要写作",
  "语文",
  "数学",
  "物理",
  "化学",
  "生物",
  "政治",
  "历史",
  "地理",
  "年级",
  "班级",
  "学校",
  "同学",
  "老师",
  "教师",
  "家长",
  "报告",
  "作文",
  "批改",
  "成绩",
  "分数",
  "等级",
  "评语",
  "建议",
  "签名",
  "版本",
]);

/** 目录层级里不属于「模块名」的通用目录。 */
const GENERIC_DIRS = new Set([
  "学生报告",
  "学生",
  "报告",
  "文档",
  "文件",
  "成绩",
  "写作指导",
  "讲课文档",
  "新建文件夹",
  "output",
  "out",
  "pdf",
  "reports",
  "report",
]);

/** 文件名里能明确识别的模块关键词（仅在没有目录信息时兜底）。 */
const MODULE_WORDS = ["读后续写", "概要写作", "应用文", "续写", "作文", "写作", "听说", "阅读", "完形填空", "语法填空"];

function splitPath(rawPath: string): string[] {
  return rawPath.split(/[\\/]/).filter((part) => part.length > 0);
}

function looksLikeClass(segment: string): boolean {
  return segment.length <= 12 && /班$/.test(segment);
}

/**
 * 模块名（「应用文」「读后续写」…）：优先用最深层、且不是通用目录 / 班级目录的文件夹名；
 * 拉平上传时退回到文件名里的模块关键词；都对不上返回「报告」。
 */
export function extractModuleName(rawPath: string): string {
  const parts = splitPath(rawPath);
  const base = parts.pop() ?? rawPath;

  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const segment = parts[i]!.normalize("NFKC").trim();
    if (!segment || segment.length > 12) continue;
    if (segment.startsWith(".") || GENERIC_DIRS.has(segment.toLowerCase())) continue;
    if (/^\d+$/.test(segment) || looksLikeClass(segment)) continue;
    return segment;
  }

  const baseText = base.normalize("NFKC");
  for (const word of MODULE_WORDS) {
    if (baseText.includes(word)) return word;
  }
  return "报告";
}

/** 从压缩包内路径猜测班级（如 `7班/应用文/...` 的第一层目录）。 */
export function extractClassHint(rawPath: string): string | null {
  for (const part of splitPath(rawPath).slice(0, -1)) {
    const segment = part.normalize("NFKC").trim();
    if (looksLikeClass(segment)) return segment;
  }
  return null;
}

function cleanBaseName(rawName: string): string {
  const base = rawName.split(/[\\/]/).pop() ?? rawName;
  let text = base.normalize("NFKC");
  text = text.replace(/[\u200b-\u200d\ufeff]/g, "");
  text = text.replace(/\.pdf$/i, "");
  text = text.replace(SEPARATORS, " ");
  for (const word of NOISE_WORDS) {
    if (text.includes(word)) text = text.split(word).join(" ");
  }
  text = text.replace(ASCII_NOISE, " ");
  return text.replace(/\s+/g, " ").trim();
}

type Span = { text: string; start: number; end: number };

function collect(text: string, pattern: RegExp): Span[] {
  const spans: Span[] = [];
  const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    spans.push({ text: match[0], start: match.index, end: match.index + match[0].length });
    if (match[0].length === 0) re.lastIndex += 1;
  }
  return spans;
}

function gapBetween(a: Span, b: Span): number {
  if (a.end <= b.start) return b.start - a.end;
  if (b.end <= a.start) return a.start - b.end;
  return 0;
}

export function parseReportFilename(rawName: string): ParseResult {
  const cleaned = cleanBaseName(rawName);
  if (!cleaned) return { ok: false, reason: "文件名中没有可用信息" };

  // ---- 学号 ----
  const idPattern = new RegExp(`\\d{${STUDENT_ID_MIN_DIGITS},${STUDENT_ID_MAX_DIGITS}}`, "g");
  const ids = collect(cleaned, idPattern);
  if (ids.length === 0) {
    return { ok: false, reason: `未找到 ${STUDENT_ID_MIN_DIGITS} 位以上的连续数字学号` };
  }
  const maxLen = Math.max(...ids.map((item) => item.text.length));
  const longest = ids.filter((item) => item.text.length === maxLen);
  const distinctIds = [...new Set(longest.map((item) => item.text))];
  if (distinctIds.length > 1) {
    return { ok: false, reason: `检测到多个等长学号，无法确定：${distinctIds.join(" / ")}` };
  }
  const studentId = distinctIds[0]!;
  const idSpan = longest[0]!;

  // ---- 姓名 ----
  const nameSpans = collect(cleaned, CJK_RUN).filter((span) => !NAME_STOPWORDS.has(span.text));
  if (nameSpans.length === 0) {
    return { ok: false, reason: "未识别到中文姓名" };
  }

  const scored = nameSpans.map((span) => {
    const length = span.text.length;
    let score = 0;
    if (gapBetween(span, idSpan) <= 2) score += 3; // 与学号紧邻，最可信
    if (length >= 2 && length <= 4) score += 2; // 常见中文姓名长度
    else score += 1;
    return { span, score };
  });
  const bestScore = Math.max(...scored.map((item) => item.score));
  const best = scored.filter((item) => item.score === bestScore);
  const distinctNames = [...new Set(best.map((item) => item.span.text))];
  if (distinctNames.length > 1) {
    return { ok: false, reason: `检测到多个候选人名，无法确定：${distinctNames.join(" / ")}` };
  }
  const chosen = best[0]!.span;

  // 与命中姓名紧挨着的其它中文片段可能属于同一个（少数民族）姓名，如「阿卜杜拉·买买提」
  const cluster = nameSpans
    .filter((span) => gapBetween(span, chosen) <= 1)
    .sort((a, b) => a.start - b.start);
  const joined = cluster.map((span) => span.text).join("");
  const name = joined.length <= 8 ? joined : chosen.text;

  return { ok: true, studentId, name, cleaned };
}

/** 解析整个压缩包内路径：除学号 / 姓名外，再给出模块名与班级提示。 */
export function parseReportPath(rawPath: string): ParsedReport | ParseFail {
  const parsed = parseReportFilename(rawPath);
  if (!parsed.ok) return parsed;
  return {
    ...parsed,
    module: extractModuleName(rawPath),
    classHint: extractClassHint(rawPath),
  };
}

/** 学生登录时输入的学号归一化：全角转半角、去掉空格和常见分隔符。 */
export function normalizeStudentIdInput(input: string): string {
  return input
    .normalize("NFKC")
    .replace(/[\s_\-—–·]/g, "")
    .trim();
}
