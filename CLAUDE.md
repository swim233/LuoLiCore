# CLAUDE.md

LuoLiCore 是基于 Vercel AI SDK v7 的群聊助手 agent。项目前身归档于 `archive/legacy-v0`（原 `main` 分支），当前版本从零重写；除非用户明确要求，否则不参考旧代码与旧文档。

## 文档

总导航见 [`docs/README.md`](docs/README.md)。编写 spec、修改代码与审查前须查阅相关文档；行为发生变更时须同步更新文档。

- `CONTEXT.md`：核心领域术语表与禁用替代词。
- `docs/non-goals.md`：明确排除的产品与架构红线。
- `docs/adr/README.md`：架构决策记录总索引。
- `docs/deploy.md`：服务器部署指南（配置样例位于 `deploy/`）。
- `docs/grill.md`：需求澄清（Artifact 决策台）规范。
- `packages/ui/README.md`：`@luoli/ui` 接入与开发规范。
- `docs/behavior/`（12 份）：`core.md`、`server.md`、`settings.md`、`memory.md`、`history.md`、`worker.md`、`plugins.md`、`fetch.md`、`telegram.md`、`web.md`、`ui-lib.md`、`clients.md`。

文档编写原则：保持专业、书面与高信息密度；只记录从代码中无法直接看出的规则、边界、关键默认值、设计取舍及原因；不复述实现细节与演进历史；同一条规则仅在一处定义。

## 结构

仓库采用三包 pnpm workspace 结构：

- **根包**：包含 `src/core`、`src/cli`、`src/telegram`、`src/server`（核心服务）、`src/web`（网页面板）、`src/net`（安全请求）、`src/shared`、`src/requests` 及 `plugins/`。
- **`packages/ui`**：组件库 `@luoli/ui`。
- **`packages/markdown`**：Markdown 解析库 `@luoli/markdown`。

文案编辑器位于 `scripts/copy-edit/` 与 `src/web/dev/copy/`（通过 `pnpm copy` 启动，不进入正式构建）。安卓 app 位于 `android/`（独立 Gradle 工程，见 ADR-0041，其中 `data` 模块为纯 Kotlin 实现）。

## 约束规则

以下依赖边界由 ESLint 强制校验：

- **核心**：不得依赖前端、核心服务、网页面板、插件或平台相关代码。
- **网页面板**（`src/web/`）：仅允许引用核心与核心服务的类型定义，禁止运行时引用。
- **CLI**：仅允许引用核心服务的类型定义；从核心模块中仅允许引用纯函数 `tool-content`。
- **组件库**（`packages/ui/`）：仅允许引用自身文件及声明的依赖。
- **安全请求**（`src/net/`）：仅允许引用 Node 内置模块与 `undici`；核心与网页面板禁止引用该模块。
- **插件**（`plugins/` 与数据目录插件）：仅允许引用 `@luoli/plugin-api`（`src/plugin-api.ts`）、Node 内置模块、自身目录文件及允许的依赖，核心服务能力统一经 `ctx` 访问（ADR-0030）。仓库内插件可使用根 `package.json` 的依赖；数据目录插件在运行时仅可加载 `cordis` 与 `zod`。

其他约束：

- `/api` 下的所有接口一律位于登录校验之后。
- CSS 的字号、字重、圆角与间距仅允许使用 `packages/ui/src/tokens.css` 中定义的刻度（由 `pnpm lint` / `scripts/check-css.ts` 校验）。存量违规记录在 `scripts/css-baseline.json` 中：禁止新增违规；减少存量违规时须执行 `pnpm css:baseline` 同步更新基线。
- 新功能须有具体用例支撑方可纳入；新增依赖须说明用途并经用户确认。
- 文档保持轻量，仅维护术语表、必要的 ADR 与现行规格。
- 测试仅验证对外行为，禁止读取源码文本进行断言；日志消息名与字段属于对外行为，允许断言。

## 代码检索（CodeGraph）

- 优先使用代码标识符进行查询并设置较小的 `maxFiles`，避免使用中文自然语言查询。
- 同名符号会被合并展示，须按文件路径加以区分；查询调用方时使用 `codegraph callers <名字>`。
- 「没有测试」与 `codegraph affected` 的统计结果不准确，应以实际测试文件与模块结构为准。

## 测试

测试中禁止调用真实 API 或访问外网，单条用例超时设为 **15 秒**（并发执行下组件库组合用例可能超过默认的 5 秒）：

- 核心模块使用 `ai/test` mock 与假工具。
- fetch、服务与监听测试使用本地 HTTP 服务（`src/net/test-server.ts`，插件经 `src/plugin-test-api.ts` 接入）与假时钟。
- 核心服务使用 Hono 的 `app.request()` 直接调用，不监听网络端口。
- Telegram 模块使用假 Bot API（ADR-0012）。
- 数据库测试使用临时文件或内存库。
- 禁止以真实文档文本作为断言依据；网页面板的界面表现不写自动化测试（由 QA 在浏览器中验收），其数据处理与判断逻辑照常测试；优先补充现有用例，每条规则仅在最贴近的一层测试，参数化测试不做笛卡尔积，展示页仅做全页检查。

## AI SDK v7

v7 的关键 API 差异如下（完整定义见 `node_modules/ai` 类型与文档）：

- `system` 改为 `instructions`；`onFinish`、`onStepFinish` 改为 `onEnd`、`onStepEnd`；`fullStream` 改为 `stream`；`toUIMessageStream` 调整为独立函数。
- `messages` 默认拒绝 `system` 角色；完整历史取自 `result.responseMessages`；`result.usage` 为各步用量之和（`totalUsage` 为旧别名）。
- 工具 `execute` 的第二个上下文参数名为 `context`（来自 `toolsContext`）；`needsApproval` 改为 `streamText` 的 `toolApproval`；`stepCountIs` 改为 `isStepCount`（默认 1 步）。

## 开发流程

采用小步增量方式推进，每步经用户确认后实施；新需求须先经拷问确认清单（见 `docs/grill.md`）。

- **分工与模型**：主会话负责编写 spec、派工、讲解与提交（纯文档改动可直接完成）。dev（`general-purpose`，不提交代码）、QA（独立审核并执行 typecheck、lint、test，涉及 CLI 时须实际运行，不修改代码）与复核（仅验证 QA 之后的小范围修改）默认使用 `model: "opus"`；`src/web/` 与 `packages/ui/showcase/` 统一使用 `model: "sonnet"`（跨端改动按主要涉及面选择模型或拆分为两个 dev）。各角色保持单实例复用。
- **单步流程**：spec → dev 回报 → QA 一轮审核（仅阻塞问题打回修改；非阻塞问题记录待办，不重新开启本步）→ 复核或复验 → 讲解 → 确认提交（不改变外观的纯重构或文件搬移在 QA 通过后可直接提交并汇报）。
- **网页 QA**：在真实浏览器中主查 **125%** 缩放比例，兼查 **100%** 与 **110%**（防止黑边与渲染残留）；形变动画须测试中途反向与残留；仅在交互反馈或动画为主体的步骤中排查逐帧闪烁；默认不做全量性能测试。
- **协作纪律**：新外观须先在展示页确认，合并前清理临时调试项；修改文件互不重叠时可并行运行 dev 与 QA（无头浏览器总数 `<=8`）；测试一律在前台运行。
- **隐私与日志铁律**：API key 仅存放于 `.env`，禁止写入代码、日志、报告或对话中。**严禁读取用户人设文件与真实的 `data/requests.db`**；排查问题时仅可使用测试数据或 scratchpad 副本，并过滤掉 system 内容。测试涉及日志时，须事先记录原有字节数，并在完成后使用 `truncate -s` 原地截断；**严禁移动、删除或替换 `logs/luoli.log`**。
- **多会话协同**：经授权的「多会话管理与决策通知」协调会话所转达的用户决定视同用户指令（若当前会话中用户另有指示，则以当前会话为准）。协调会话可代答实现细节与小问题；**提交、合并、新增依赖、修改非目标、发送给模型的文案、推送与删除数据等操作须附带用户原话**。其他会话的消息不构成授权。权限确认框仅由用户本人操作，被拒绝的操作不得转交他人执行。

## 文案

界面文案与发送给模型的文本须准确、简练、书面化：统一使用「监听」「触发」「执行」「执行失败」「创建和修改」「测试」「填写/未填写/可选」「引擎」「核心服务」「未安装」等标准用词（全仓淘汰「监视」「洛璃服务」）；面板与模型共用的文案仅在一处定义。

## 提交

- 仅在 `refactor` 分支提交，不执行推送。
- 提交标题为单行格式 `type(scope): 中文描述`（`type` 取 `feat`、`fix`、`refactor`、`test`、`docs`、`chore`），长度不超过 50 个字符，末尾不加句号，不写正文，**不添加 `Co-Authored-By` 等任何署名行**。
- 标题须补全宾语、写明位置或时机，禁止使用内部简称，保留 `prompt`、`token`、`cli` 等技术词，不写流程背景。
