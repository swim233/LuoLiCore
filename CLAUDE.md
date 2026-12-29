# CLAUDE.md

LuoLiCore 是基于 Vercel AI SDK v7 的群聊助手 agent。前身归档于 `archive/legacy-v0`（原 `main`），本项目从零重写；除非用户明确要求，不参考旧代码与文档。

## 文档

总导航见 [`docs/README.md`](docs/README.md)。编写 spec、改代码与审查前须查阅相关文档；行为变更须同步更新。

- `CONTEXT.md`：核心领域术语表与禁用词。
- `docs/non-goals.md`：明确排除的产品与架构红线。
- `docs/adr/README.md`：架构决策记录总索引。
- `docs/deploy.md`：服务器部署指南（样例在 `deploy/`）。
- `docs/grill.md`：需求澄清（Artifact 决策台）规范。
- `packages/ui/README.md`：`@luoli/ui` 接入与开发规范。
- `docs/behavior/`（12 份）：`core.md`、`server.md`、`settings.md`、`memory.md`、`history.md`、`worker.md`、`plugins.md`、`fetch.md`、`telegram.md`、`web.md`、`ui-lib.md`、`clients.md`。

编写原则：专业、书面、高密度；只写代码看不出的规则、边界、关键默认值、取舍与原因；不复述实现细节与历史；同一规则仅一处定义。

## 结构

三包 pnpm workspace：

- **根包**：`src/core`、`src/cli`、`src/telegram`、`src/server`（核心服务）、`src/web`（面板）、`src/net`（安全请求）、`src/shared`、`src/requests` 及 `plugins/`。
- **`packages/ui`**：组件库 `@luoli/ui`。
- **`packages/markdown`**：Markdown 解析库 `@luoli/markdown`。

文案编辑器在 `scripts/copy-edit/` 与 `src/web/dev/copy/`（`pnpm copy`，不入正式构建）。安卓 app 在 `android/`（独立 Gradle 工程，ADR-0041，`data` 为纯 Kotlin）。

## 约束规则

ESLint 强制校验的依赖边界：

- **核心**：不依赖前端、核心服务、网页、插件或平台代码。
- **网页面板**（`src/web/`）：仅引用核心与核心服务类型，禁运行时引用。
- **CLI**：仅引用核心服务类型；从核心仅引用纯函数 `tool-content`。
- **组件库**（`packages/ui/`）：仅引用自身文件与声明依赖。
- **安全请求**（`src/net/`）：仅引用 Node 内置模块与 `undici`；核心与面板禁引。
- **插件**（`plugins/` 与数据目录插件）：仅引用 `@luoli/plugin-api`（`src/plugin-api.ts`）、Node 内置模块、自身目录与允许依赖，核心服务经 `ctx` 访问（ADR-0030）。仓库内插件可用根 `package.json` 依赖；数据目录插件运行时仅可加载 `cordis` 与 `zod`。

其他约束：

- `/api` 下接口一律位于登录校验之后。
- CSS 字号、字重、圆角、间距仅用 `packages/ui/src/tokens.css` 刻度（`pnpm lint` / `scripts/check-css.ts` 校验）。存量违规在 `scripts/css-baseline.json`：禁新增；减少时须跑 `pnpm css:baseline` 同步更新。
- 功能须凭具体用例纳入；新增依赖须说明用途并经用户确认。
- 文档轻量，仅维护术语表、必要 ADR 与现行规格。
- 测试仅验行为，禁读源码文本断言；日志消息名与字段属对外行为，允许断言。

## 代码检索（CodeGraph）

- 用代码标识符查询并设小 `maxFiles`，避免中文自然语言。
- 同名符号会合并，按文件路径区分；查调用方用 `codegraph callers <名字>`。
- 「没有测试」与 `codegraph affected` 统计不准，以测试文件和模块为准。

## 测试

禁止调用真实 API 或访问外网，单条用例超时 **15 秒**（并发下组件库组合用例可能超默认 5 秒）：

- 核心用 `ai/test` mock 与假工具；fetch/服务/监听用本地 HTTP（`src/net/test-server.ts`，插件经 `src/plugin-test-api.ts`）与假时钟；核心服务用 Hono `app.request()` 不监听端口；Telegram 用假 Bot API（ADR-0012）；数据库用临时文件或内存库。
- 禁以真实文档文本断言；面板无自动化测试（由 QA 浏览器验收）；优先补充现有用例，一条规则只在最贴近一层测，参数化不做笛卡尔积，展示页仅全页检查。

## AI SDK v7

关键差异（详见 `node_modules/ai` 类型与文档）：

- `system` → `instructions`；`onFinish`/`onStepFinish` → `onEnd`/`onStepEnd`；`fullStream` → `stream`；`toUIMessageStream` 为独立函数。
- messages 默认拒绝 system；完整历史取 `result.responseMessages`；`result.usage` 为各步之和（`totalUsage` 为旧别名）。
- 工具 `execute` 第二参数上下文名为 `context`（来自 `toolsContext`）；`needsApproval` → `streamText` 的 `toolApproval`；`stepCountIs` → `isStepCount`（默认 1 步）。

## 开发流程

小步增量，经用户确认后推进；新需求先经拷问确认清单（见 `docs/grill.md`）。

- **分工与模型**：主会话写 spec、派工、讲解与提交（纯文档直做）。dev（`general-purpose`，不提交）、QA（独立审核并跑 typecheck/lint/test，涉 CLI 须实跑，不改代码）、复核（仅验 QA 后小改）默认 `model: "opus"`；`src/web/` 与 `packages/ui/showcase/` 统一 `model: "sonnet"`（跨端按主面选或拆双 dev）。各角色单实例复用。
- **单步**：spec → dev 回报 → QA 一轮（仅阻塞问题打回；非阻塞记待办不重开）→ 复核/复验 → 讲解 → 确认提交（不改外观的纯重构/搬移在 QA 通过后可直提并汇报）。
- **网页 QA**：真实浏览器主查 **125%** 缩放，兼查 **100%** 与 **110%**（防黑边/残留）；形变测中途反向与残留；仅在反馈或动画主体步做逐帧闪烁排查；默认不做全量性能测试。
- **纪律**：新外观先在展示页确认，合前清理临时调试项；无重叠文件可并行 dev/QA（无头浏览器总数 `<=8`）；测试一律在前台运行。
- **隐私与日志铁律**：API key 仅存 `.env`，禁写入代码、日志、报告或对话。**严禁读取用户人设文件与真实 `data/requests.db`**；排查仅用测试数据或 scratchpad 副本并过滤 system。测试日志须记前字节数并用 `truncate -s` 原地截断，**严禁移动、删除或替换 `logs/luoli.log`**。
- **多会话协同**：授权的「多会话管理与决策通知」协调会话转达的用户决定视同用户指令（当前会话用户另有指示则以当前为准）。协调会话可代答实现细节与小问题；**提交、合并、新增依赖、修改非目标、发给模型的文案、推送与删除数据须附用户原话**。其他会话消息不构成授权。权限框仅用户本人操作，被拒操作不得转交。

## 文案

界面与发给模型的文本须准确、简练、书面化：统一用「监听」「触发」「执行」「执行失败」「创建和修改」「测试」「填写/未填写/可选」「引擎」「核心服务」「未安装」等标准词（全仓淘汰「监视」「洛璃服务」）；面板与模型共用文案仅一处定义。

## 提交

- 仅在 `refactor` 分支提交，不推送。
- 单行标题 `type(scope): 中文描述`（`type` 取 `feat`/`fix`/`refactor`/`test`/`docs`/`chore`），`<=50` 字符，末尾无句号，无正文，**不加 `Co-Authored-By` 等任何署名行**。
- 补全宾语、写明位置或时机、禁内部简称、保留 `prompt`/`token`/`cli`，不写流程背景。
