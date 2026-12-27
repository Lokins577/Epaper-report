# 班级英语作文批改报告查阅平台

面向"一个班约 60–70 人、每人每批 1–2 份 PDF 批改报告（如应用文、读后续写）"的轻量查阅平台。学生用学号 + 密码登录后在线预览 / 下载自己的报告；老师填写作文批次名称（如「12.26作文练习」）后可一次上传多个压缩包（zip / rar / 7z）；「报告批次」页汇总每批的缺交名单与查看情况，台账只负责学生账号，CSV 分学生名册与批次明细两种。

部署形态固定为 **Cloudflare Workers + D1 + R2**（`wrangler` 管理），无服务器、无固定运维。

## 架构

```
浏览器（学生 / 教师）
   │  HTTPS
   ▼
Cloudflare Workers ── 静态页面（HTML/CSS/JS + 内置 pdf.js、JSZip、libarchive.js）
   │            └── /api/* 会话校验、限流、导入解析
   ├── D1：students（班级）/ reports（批次 × 模块，一人多份）/ settings / rate_limits
   └── R2（私有桶）：reports/<24 字节随机串>.pdf
```

关键取舍：

- **PDF 存私有 R2 桶，不暴露公开链接**。学生每次取文件都要带会话 cookie，Worker 校验"这个会话是否拥有这个随机 key"后才从 R2 读流返回。链接即使外泄，没有登录态也拿不到内容。
- **按「作文批次 + 模块」保留报告**：`reports` 表以 `(学号, 批次, 模块)` 唯一。同一学生可以有「12.26作文练习 · 应用文」「12.26作文练习 · 读后续写」「1.10作文练习 · 应用文」等多份报告，互不覆盖；只有同批次同模块重复导入才会替换那一份。批次名称由教师在导入时填写（1–80 字），历史数据统一归入批次「历史报告」。班级是学生属性，存在 `students.class_name`。
- **压缩包在浏览器端解压，支持一次多包**：zip 用 JSZip；rar / 7z 用 libarchive.js（WebAssembly + Worker，已内置到 `public/vendor/libarchive/`）。可一次选择多个压缩包，页面逐个解压、逐个上传，每个包单独显示/修正班级，解压完一个包就释放内存。解压出的 PDF 逐个 `POST /api/admin/import` 上传，Worker 只处理单个 PDF，避免把几百 MB 的压缩包塞进 Worker（内存 / CPU 限制）。
- **文件名解析只在服务端做一份**（`src/lib/filename.ts`），前端把压缩包内路径（`x-file-path`）带过来，模块名优先取目录、班级优先取表单，避免两套规则不一致；批次名由前端放在 `x-batch-name` 头里（URL 编码）。
- **预览走内置 pdf.js 画布渲染**，不依赖浏览器原生 PDF 插件，微信 / QQ 内置浏览器也能看；渲染失败时给出明确的降级提示 + 下载按钮。

## 目录

```
migrations/0001_init.sql     D1 基础表结构
migrations/0002_class_and_reports.sql  班级维度 + 一个学生多份报告（reports 表）
migrations/0003_report_batches.sql     作文批次维度（reports 主键改为 学号 + 批次 + 模块）
migrations/0004_batch_manage_and_views.sql  batches 表（说明 / 截止 / 可见性）+ 报告查看统计
src/index.ts                 路由入口（/api/* → Worker，其余 → 静态资源）
src/lib/crypto.ts            PBKDF2 密码哈希、HMAC 会话签名、随机对象名
src/lib/session.ts           签名 cookie 会话（学生 / 教师）
src/lib/ratelimit.ts         失败计数与锁定（按学号 + 按 IP 两个维度）
src/lib/filename.ts          压缩包内路径 → 学号 / 姓名 / 模块 / 班级提示（核心规则都在这里）
src/lib/students.ts          学生台账与多批次 / 多模块报告读写
src/routes/auth.ts           学生登录 / 登出 / 当前用户（含报告列表）/ 改密码
src/routes/report.ts         报告预览 / 下载（按 reports 表鉴权，R2 私有读取、Range、ETag、缓存头）
src/routes/admin.ts          教师初始化 / 登录 / 导入 / 台账 / 导出名册与批次明细 / 重置学生密码
src/routes/batches.ts        批次总览、详情（缺交 + 查看情况）、设置、重命名、删除
public/                      学生端、预览器、教师后台、样式
public/vendor/               内置 JSZip + pdf.js + libarchive.js（rar / 7z 解压）
```

## 部署步骤

### 0. 前置

- Node.js 18+（本项目在 Node 22 下验证）
- Cloudflare 账号，且已 `npx wrangler login`
- **建议开通 Workers Paid（$5/月）**：密码哈希（PBKDF2 2 万次）在免费计划 10ms CPU 限制下处于临界值，付费计划有充足余量。仅想先试跑免费计划的话，把 `src/lib/crypto.ts` 里的 `PASSWORD_ITERATIONS` 降到 `10000`。

### 1. 安装依赖

```bash
npm install          # 同时会把 pdf.js / JSZip / libarchive.js 复制到 public/vendor
```

### 2. 创建 D1 与 R2

```bash
npx wrangler d1 create epaper-report
npx wrangler r2 bucket create epaper-reports
```

把 `d1 create` 输出的 `database_id` 填进 `wrangler.toml` 的 `[[d1_databases]]`（默认是占位全 0，仅本地开发可用）。

R2 桶保持默认（**不要**开启 Public Access / 自定义域名）。

### 3. 执行数据库迁移

```bash
npx wrangler d1 migrations apply epaper-report --remote   # 线上
npm run db:migrate:local                                  # 本地
```

### 4. 配置两个 Secret

```bash
# 会话签名密钥：随便生成 64 位随机串
node -e "console.log(crypto.randomUUID()+crypto.randomUUID())"
npx wrangler secret put SESSION_SECRET

# 管理员初始化 / 重置口令（只在首次设置和忘记密码时用，设置完可轮换）
npx wrangler secret put ADMIN_SETUP_TOKEN
```

### 5. 部署

```bash
npm run check     # tsc 类型检查 + wrangler deploy --dry-run 构建
npm run deploy
```

部署后会得到一个 `https://epaper-report.<你的子域>.workers.dev` 地址。

#### 自动部署（GitHub Actions）

仓库已包含 `.github/workflows/deploy.yml`：推送到 `main`（或在 Actions 里手动 Run workflow）会自动执行 `npm ci` → `npm run check` → D1 迁移 → `wrangler deploy`。

在 GitHub 仓库 **Settings → Secrets and variables → Actions** 添加两个 Repository secrets：

| Secret | 取值 |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Cloudflare Dashboard → My Profile → API Tokens → Create Token，模板选「Edit Cloudflare Workers」，并补上 D1（Edit）、R2（Edit）权限 |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare Dashboard 右侧栏或 `npx wrangler whoami` 里的 32 位 Account ID |

`SESSION_SECRET` 与 `ADMIN_SETUP_TOKEN` 用 `npx wrangler secret put <名称>` 设置一次即可（保存在 Worker 上，不随每次部署变化）。

### 6. 绑定域名（强烈建议）

- Dashboard → Workers & Pages → `epaper-report` → Settings → Domains & Routes → Add → Custom domain，填如 `report.example.com`。
- 或在 `wrangler.toml` 里加：

```toml
routes = [{ pattern = "report.example.com", custom_domain = true }]
```

注意事项：

- `*.workers.dev` 在国内网络（尤其微信）访问不稳定，**正式发给学生前请用自有域名实测**。
- Cloudflare 海外节点在国内的延迟明显，若出现"打开慢"，属于网络链路问题而非 Worker 性能问题；如需国内加速需使用 Cloudflare 中国网络（要求企业备案）或换部署区域。
- 微信内打开的链接必须是可正常访问的 HTTPS 域名，且不要在链接里带非预期参数。

### 7. 首次设置管理员密码

打开 `https://report.example.com/admin`，页面会进入"初始化管理员密码"，填入：

- 设置口令：第 4 步的 `ADMIN_SETUP_TOKEN`
- 新密码：至少 8 位（自己记住）

提交后即登录后台。忘记密码时，在登录页点"忘记密码？用设置口令重置"即可重置。

### 8. 上线前自测清单

1. `/admin` 登录 → 填写批次名称（如「自测批次」）→ 上传一个只含 1 个 PDF 的小 zip / rar → 看到"成功 1 份"。
2. `/admin` → 报告批次 → 出现该批次，进度显示「已交 / 应交」，点进去能看到缺交名单。
3. 再上传同一份 PDF 但换一个批次名称 → 批次列表多一条，说明批次之间不会互相覆盖。
4. `/app` 用该学号 + 学号作为密码登录 → 能看到两份报告 → 在线预览能出图 → 下载得到 PDF。
5. 学生打开报告后回批次详情，「已查看」应 +1；把批次设为「对学生可见」关闭后，学生端该报告消失、旧链接返回 404。
6. 手机微信里打开 `/app`，确认预览可用或至少能看到降级提示。
7. 分别导出学生名册与批次明细 CSV，确认 Excel / WPS 打开无乱码（文件带 UTF-8 BOM）。

## 老师怎么操作

1. **打开后台**：`/admin` → 输入管理员密码。
2. **填写批次并上传报告**：
   - 先填「作文批次名称」（如 `12.26作文练习`，1–80 字），同一次导入的所有压缩包共用该批次；默认按当天日期预填，可改；
   - 选择压缩包（`.zip` / `.rar` / `.7z`），**可一次多选**，一个压缩包对应一个班级；
   - 页面会从包名自动识别班级（`7班.rar` → `7班`），识别不到时在对应包里手动填写（必填）；
   - 每个包会显示"找到 N 个 PDF / 跳过 M 个非 PDF 文件"；确认无误后点"开始导入"；
   - 上传期间**不要关闭页面**（浏览器会提示），进度条实时显示"已处理 / 成功 / 失败"，每个包也会显示自己的进度。
3. **结果核对**（不会静默丢文件）：
   - **无法识别、未导入**：列出每个文件名与原因（如 `写作指导.pdf` 没有学号），改名后重新上传即可；
   - **上传失败**：网络 / 服务端错误，可直接重试；
   - **非 PDF 文件，已跳过**：xlsx / pptx 等原样列出，确认不是报告后忽略即可；
   - 同一"学号 + 模块"在同一批次里出现多次会额外提示，最终保留最后上传的一份；**不同批次**、同一批次的**不同模块**都会分别保留。
4. **补传或替换**：把该学生需要更新的 PDF 单独打个包、填**同一个批次名称**上传即可；同一"学号 + 批次 + 模块"会覆盖旧报告且**不会重置密码**。填新批次名则新增一份，不影响旧报告。
5. **报告批次总览**：切到"报告批次"，一行一个批次，能看到班级覆盖、模块、报告进度（`5 / 8`，缺几份标红）、查看率与最近上传时间。
   - 点批次名进详情：缺交名单按班列出"谁缺哪个模块"，学生明细里每个模块是绿/红徽章，并标出是否查看、最近查看时间（含"只看缺交或未查看"筛选）；
   - 「批次设置」可填学生可见的说明、截止日期，或关掉「对学生可见」把整批暂时下架（学生端立即消失，旧链接返回 404）；
   - 「重命名」会同步改所有报告的批次名；「删除整批」会删掉该批次所有报告与 R2 文件，需输入批次名二次确认，不可恢复；
   - 「导出该批次明细」得到 CSV：班级、学号、姓名、模块、文件名、上传时间、查看次数、最近查看、查阅入口。
6. **分发名册**：切到"学生台账" → 按班级筛选 → 点"导出名册"。CSV 列：班级、学号、姓名、初始密码是否已修改、最近登录时间、查阅入口（已带 `?id=` 预填学号）。
7. **学生忘记密码**：台账里点该行的"重置密码"，密码恢复为学号，学生下次登录需重新设置；"学生视角"可在新窗口打开该学生的登录页。

台账只负责账号基础数据：按班级分组显示（`7班 · 3 名学生`）、密码状态、最近登录与重置密码；"谁交没交、谁还没看"统一在报告批次页里看。

## 学生怎么用

1. 打开 `/app`（或老师给的 `?id=学号` 直达链接）。
2. 学号 + 密码登录；**首次密码 = 学号**，登录后页面顶部会提示修改密码（"修改密码"卡片，需输入当前密码）。
3. 登录后可以看到本人**全部报告卡片**，标题形如「12.26作文练习 · 应用文」；批次有说明或截止日期时会在卡片上一并显示；每份都可以"在线预览"或"下载 PDF"（下载文件名带批次）。
4. 微信 / QQ 内置浏览器的兼容处理：
   - 预览统一走 pdf.js 画布渲染，不依赖 WebView 原生 PDF 能力；
   - 页面会主动提示"若显示空白，请下载后用 WPS 打开，或右上角「···」→ 在浏览器打开"；
   - 万一 pdf.js 不可用，会自动降级为"下载 PDF"。
5. 同一设备重复预览 / 下载会命中浏览器缓存（`Cache-Control: private, max-age=86400, immutable` + ETag/304），不再回到服务器。

## 命名解析规则（按真实样本校准）

真实样本 `7班.rar` 的结构（姓名、学号已脱敏）：

```
7班/
├── 应用文/
│   ├── 写作指导.pdf            ← 教师用，不是学生报告
│   ├── 学生成绩_7班.xlsx
│   └── 学生报告/
│       └── 200101_张小明_应用文.pdf
└── 读后续写/
    ├── 写作指导.pdf
    ├── 学生成绩_7班.xlsx
    └── 学生报告/
        └── 200101_张小明_读后续写.pdf
```

规律：`<班级>/<模块>/学生报告/<学号>_<姓名>_<模块>.pdf`；学号 6 位数字；姓名 2–3 个汉字；一人两个模块各一份。同名学生会加数字后缀（`张小明1` / `张小明2`），解析时数字后缀会被丢弃，两位同学仍靠学号区分。

处理顺序（`src/lib/filename.ts`）：

1. **班级**：页面输入优先；未填时从压缩包内路径第一层的 `...班` 目录识别（页面选择压缩包后也会从包名预填）。
2. **模块**：优先取最深层、且不是通用目录（`学生报告` 等）/ 班级目录的文件夹名（`应用文` / `读后续写`）；没有目录层级时按文件名里的模块关键词兜底；都对不上记为「报告」。
3. 取文件名，去掉 `.pdf`，Unicode NFKC 归一：全角数字 / 标点转半角（`２０２５００１－张小明` → `2025001-张小明`）。
4. 分隔符（空格、`-_`、`·`、各类中英文括号、顿号等）统一成空格，并去掉噪声词（作文 / 批改报告 / 已批改 / 最终版 / 修改版 / 扫描件 / 副本 / 年级 / 班级 / 应用文 / 读后续写 …，完整列表见 `NOISE_WORDS`）。
5. **学号** = 连续 5–20 位数字（取最长的一段；若出现多个等长且不同的候选，判为无法识别）。
6. **姓名** = 中文连续片段（2–6 字，剔除"语文 / 数学 / 报告 / 批改 / 应用文 / 读后续写"等停用词），按"是否与学号紧邻 + 长度是否像姓名"打分；最高分并列不同的，判为无法识别。
7. 与命中姓名紧挨着的中文片段会拼成一个名字（处理"阿卜杜拉·买买提"这类）。

真实样本回归结果：**134 个 PDF 中，132 份学生报告全部解析正确（132/132 = 100%）**；另外 2 份 `写作指导.pdf` 不是学生报告，明确列为"无法识别，未导入"，不会静默丢弃。历史通用样例（`张小明-2025001.pdf`、`2025001_王五_英语作文_批改报告.pdf`、全角数字等）7/7 通过。

命中的示例：

| 文件名 / 路径 | 学号 | 姓名 | 模块 |
| --- | --- | --- | --- |
| `7班/应用文/学生报告/200101_张小明_应用文.pdf` | 200101 | 张小明 | 应用文 |
| `7班/读后续写/学生报告/200102_李四1_读后续写.pdf` | 200102 | 李四 | 读后续写 |
| `张小明-2025001.pdf` | 2025001 | 张小明 | 报告（无目录信息） |
| `2025001_王五_英语作文_批改报告.pdf` | 2025001 | 王五 | 报告 / 作文（按关键词） |
| `【已批改】高一(3)班 赵六 2025001.pdf` | 2025001 | 赵六 | 报告 |
| `２０２５００１－张小明.pdf` | 2025001 | 张小明 | 报告 |

会明确报"无法识别"（不会静默丢弃，也不会乱挂）的情况：

- 没有 5 位以上连续数字（如 `写作指导.pdf`、`report.pdf`、`PDF合并.pdf`）；
- 没有中文姓名（如 `IMG_2025001.pdf`）；
- 出现多个等长学号，或两个都像姓名的候选（如 `张三-2025001-李四.pdf`）；
- 姓名被空格拆开（如 `2025001 张 伟.pdf`）。

调整规则的位置：

- 学号位数：`STUDENT_ID_MIN_DIGITS` / `STUDENT_ID_MAX_DIGITS`（`src/lib/filename.ts` 顶部）；
- 噪声词 / 模块关键词 / 通用目录：同文件 `NOISE_WORDS`、`MODULE_WORDS`、`GENERIC_DIRS`；
- 判定阈值：`parseReportFilename` 内的打分逻辑。

## 安全设计

| 面 | 做法 |
| --- | --- |
| 密码存储 | PBKDF2-SHA256，每人独立随机盐，迭代次数随行存储（便于日后升级） |
| 会话 | HMAC-SHA256 签名的 HttpOnly + SameSite=Lax cookie；payload 带密码版本号，改密后其它设备会话立即失效 |
| 学生限流 | 同一学号 10 分钟内失败 5 次 → 锁定 15 分钟 |
| 遍历防护 | 只有"学号不存在"的失败才计入 IP 维度（10 分钟 40 次），避免全校共用出口 IP 被连带锁定 |
| 管理员限流 | 8 次 / 15 分钟失败锁定；初始化接口同样限流 |
| CSRF | 所有写操作校验 `Origin` 同源，配合 SameSite=Lax |
| 猜测链接 | R2 对象名 20 字节随机数（约 124 bit），且取文件必须带有效会话 |
| 枚举学号 | 学号不存在时也执行一次同代价哈希，避免靠响应时间区分 |
| 缓存 | PDF 响应 `private`，不进 Cloudflare 共享缓存；每个报告 URL 唯一（重新上传即换 key），因此可安全 `immutable` |

可选加固：在 Cloudflare 侧给 `/api/auth/login`、`/api/admin/login` 加 WAF Rate Limiting 规则，成本低、效果直接。

## 并发与成本

发布成绩后的典型峰值（以全年级 690 人、每人 2 份报告为例）：690 次登录 + 每人 1–3 次 PDF 请求 ≈ 2500 请求，集中在几小时内。

- Worker 水平自动扩容，无共享单点；单请求只做"验签 + 一次 D1 查询 + R2 读流"，PDF 字节从不经过 D1。
- 首次取 PDF 后才写一次 `download_count`、登录写一次 `last_login_at`，D1 写入量约 1400 行，远低于限额。
- 浏览器 24 小时缓存 + ETag，重复预览不再回源。
- 支持 `Range` 请求（原生 PDF 阅读器、断点续传场景）。

费用（按 690 人、每人 2 份、每份 1MB 估算）：

- R2 存储约 1.4GB、读取约 2500 次/月 → 免费额度内；超出也仅 $0.015/GB/月量级。
- Workers / D1 请求量同样在免费额度内。
- 结论：**免费计划可跑通，付费 $5/月主要为了密码哈希的 CPU 余量**。

## 运维

```bash
npx wrangler tail                                   # 看线上日志
npx wrangler d1 execute epaper-report --remote --command "SELECT s.student_id,s.name,s.class_name,COUNT(r.module) AS reports FROM students s LEFT JOIN reports r ON r.student_id=s.student_id GROUP BY s.student_id LIMIT 5"
npx wrangler d1 execute epaper-report --remote --command "SELECT COUNT(*) FROM students"   # 台账人数
npx wrangler d1 execute epaper-report --remote --command "SELECT batch_name, COUNT(*) FROM reports GROUP BY batch_name"   # 各批次份数
npx wrangler d1 execute epaper-report --remote --command "SELECT module, COUNT(*) FROM reports GROUP BY module"   # 各模块份数
npx wrangler secret put SESSION_SECRET              # 轮换会话密钥（所有人需重新登录）
npx wrangler secret put ADMIN_SETUP_TOKEN           # 轮换初始化口令
```

- **单个模块报告异常**：填同一批次名、单独上传该学生该模块的 PDF 覆盖即可，其它模块 / 其它批次不受影响。
- **旧数据升级**：`migrations/0003_report_batches.sql` 会把已有报告整体归入批次「历史报告」，之后新上传的批次与之并存，不会覆盖。
- **清空台账重来**：`DELETE FROM reports; DELETE FROM students; DELETE FROM rate_limits;`，并删除 R2 中的对象（或在 Dashboard 里清空桶）。
- **备份**：数据本身可从源头重建（原始 PDF 一直在老师手里），D1 只有密码与映射，最坏情况重新上传即可。
- **限流误锁**：`DELETE FROM rate_limits WHERE bucket = 'stu:<学号>'` 立即解锁。

## 本地开发

```bash
cp .dev.vars.example .dev.vars     # SESSION_SECRET / ADMIN_SETUP_TOKEN
npm run db:migrate:local           # 会依次执行 0001–0004
npm run dev                        # http://127.0.0.1:8787
```

本地 D1 / R2 数据落在 `.wrangler/state`（已 git 忽略）。`npm run check` 会执行 `tsc --noEmit` 与 `wrangler deploy --dry-run`。

`npm install` 的 `postinstall` 会把 pdf.js、JSZip、libarchive.js 复制到 `public/vendor/`；libarchive 的 worker 与 wasm 必须同目录（`public/vendor/libarchive/`），不要单独移动。

## 需要你补充 / 确认的信息

1. **学号规则**：位数、是否纯数字、是否有前导零、是否与"登录账号"完全一致（当前按 5–20 位纯数字解析，真实样本为 6 位）。
2. 是否要"学号 + 姓名"双重校验才能登录（现在只校验学号 + 密码，姓名仅用于展示与台账）。
3. 是否**强制**首次登录必须改密码（现状：提示但不阻断，学生可以先看报告）。
4. 域名与备案情况（微信内访问必须可用），以及是否需要 `www` / 二级域名。
5. 单份报告平均大小、单个班级压缩包总体积（zip / rar 建议整包 < 300MB；rar / 7z 在浏览器端整包解压，内存占用约为解压后大小）。
6. 老师用的设备与浏览器（Windows + Chrome / Edge 最稳；Safari 也可，但大压缩包解压更吃内存）。
7. 除「应用文」「读后续写」外是否还有其它模块名；如有，把关键词加到 `src/lib/filename.ts` 的 `MODULE_WORDS` 即可。
