# CLAUDE.md

LuoLiCore 是基于 Vercel AI SDK v7 构建的群聊助手 agent。

前身项目归档于 tag `archive/legacy-v0`（原 `main`）。本项目从零重写，不复制旧代码；除非用户明确要求，否则不参考前身项目的代码与文档。

## 文档

- `CONTEXT.md`：领域术语表。
- `docs/non-goals.md`：明确的非目标范围，界定需求与编写 spec 前应先查阅。
- `docs/adr/`：架构决策记录，记载决策理由与被否决的备选方案。
- `docs/deploy.md`：服务器部署指南，样例文件位于 `deploy/`。
- `packages/ui/README.md`：组件库的引用方式与开发规范。
- `docs/behavior/`：按模块划分的现行行为规格。编写 spec、修改代码及审查变更前，须先阅读涉及模块的文档；行为变更须在同一步骤中同步更新对应文档。
  - **编写原则**（用户约定）：项目文档采用专业、书面、结构清晰的技术规格风格；仅记录代码中无法直接看出的规则、边界条件、定义行为的关键数值、用户确认的取舍与非显而易见的原因。不记录文件名、函数名、字段名、日志字段、清单与演进历史，不复述界面布局、尺寸与动画时长；同一规则仅在一处定义，其余位置通过引用指向。已审定的文案标注「原文在 …」（所指 `.grill/`、`.handoff/` 目录不纳入版本库，仅存在于主工作区）。
  - `core.md`：会话、上下文与摘要、送模型的消息、工具接口与多步循环、重试与错误处理、记账与请求记录、图片的描述、Files API。
  - `server.md`：核心服务进程、接口、实时事件、登录、日志接口、数据库与定时任务。
  - `plugins.md`：插件机制。
  - `monitors.md`：外部服务、监听任务与引擎、「自行决定」。
  - `settings.md`：设置、插件凭据与设置项、在线搜索、日志页。
  - `memory.md`：记忆、合并往事、合并所有者多个会话的记忆。
  - `usage-curate.md`：`/usage`、切段时整理记忆、摘要请求命中缓存。
  - `history.md`：检索历史消息。
  - `send-files.md`：发送文件。
  - `worker.md`：分派 worker。
  - `fetch.md`：抓取网页与浏览器渲染。
  - `telegram.md`：Telegram 前端。
  - `web.md`：网页面板。
  - `ui-lib.md`：组件库及其展示页、Markdown 解析。
  - `amap.md`：高德地图。
  - `cli.md`：CLI。
  - `android.md`：安卓 app。
  - `copy-editor.md`：文案编辑器（`pnpm copy`）。

## 现状

以下各轮开发均已完成并提交至 `refactor` 分支。拷问记录位于 `.grill/<目录>/`，结论文件为其中的 `final.md`（早期轮次无此文件）；各步骤的 spec 与回报位于 `.handoff/<目录>/step-N/`。遗留的小问题记录于 `.handoff/ui-fixes/notes-for-later.md`，QA 方法与修改注意事项记录于同目录的 `qa-tips.md`。

两侧目录同名时仅列出目录名：

- 第一至第七阶段（ADR-0001 至 0010）：`.grill/` 下的 `kickoff/`、`phase-2/`、`tools/`、`fetch/`、`requests/`、`webui/`、`ui/`、`badge/`、`tasks/`，以及 `.handoff/` 下的 `step-N/`、`phase-N/`、`webui-demo/`
- 面板修复与打磨：`ui-fixes/`、`ui-polish/`
- 指令（ADR-0011）、Telegram 富文本（ADR-0012）：无对应目录
- 组件库（ADR-0013）：`.grill/component-lib/`、`.handoff/ui-lib/`
- 第八阶段：插件、监听（ADR-0014）：`phase-8/`，文案记录于 `.grill/copy-edit/`
- 监听引擎改进（ADR-0015）：`monitor-engine/`
- 第十阶段：设置（ADR-0016）：`settings/`
- 展示页改版（ADR-0017）：`showcase/`
- 面板卡片改版（ADR-0018）：`cards/`
- 第十一阶段：记忆（ADR-0019）：`memory/`
- Telegram 转发、回复与排版说明（ADR-0020）：`.grill/forward-markdown/`、`.handoff/forward/`
- 内置提示词调整：`prompt-tuning/`
- 待办清理与消息标签（ADR-0021）：`backlog/`
- 上下文变化提示（ADR-0022）：`.handoff/context-notice/`
- 第十二阶段：工具设置、在线搜索（ADR-0023）：`tool-settings/`
- 发送文件（ADR-0024）：`send-files/`
- 浏览器渲染（ADR-0025）：`obscura/`
- `/usage` 与整理记忆（ADR-0026）：`usage-curate/`，另见 `.handoff/summary-cache/`
- 面板体验与视觉优化（ADR-0027）：`ux/`
- 形变顺滑优化：`.handoff/morph-smooth/`
- 桌面改版（ADR-0028）：`desk-merge/`
- 插件迁移至 cordis（ADR-0030）：`cordis/`
- 附加请求头：`model-headers/`
- session id：`session-id/`
- 今日概况动画（ADR-0031）：`today-anim/`
- 窗口部件色（ADR-0032）：`widget-accent/`
- 定时任务「自行决定」：`task-decide/`
- 图片换成描述（ADR-0033）：`image-caption/`
- 精简设置面板：`about-trim/`
- 第九阶段：登录与部署（ADR-0034）：`phase-9/`
- 久远记忆合并（ADR-0035）：`memory-digest/`
- 检索历史消息（ADR-0036）：`history-search/`
- 点开查看详情（ADR-0037）：`detail-popup/`
- 代码清理：`.handoff/code-cleanup/`，遗留项见 `audit.md`
- 全屏动画减负：`.handoff/fs-lag/`
- 今日概况样式（会话统计）：`session-stats/`
- 今日概况图表（ADR-0038）：`today-charts/`
- 面板日志查看器：`log-viewer/`
- 「此刻」展开思考与工具调用：`.handoff/now-expand/`
- 原图编号、贴纸播放与「此刻」图片预览：`.handoff/image-issues/`
- 数据统计时间范围与今日概况更名（ADR-0039）：`stats-range/`
- 精简演示控制面板：`debug-panel/`
- 精简测试：`.handoff/test-trim/`，第二次见 `.handoff/test-trim-2/`
- 标题生成：`title/`
- 指令权限（ADR-0040）：`tg-permission/`
- 会话类型标签：`.handoff/conv-kind/`
- 精简设置来历信息：`.handoff/settings-facts/`
- 设置内选择用户与群，收集白名单外的用户与群（ADR-0043）：`.handoff/user-admin/`
- worker（ADR-0044）：`worker/`
- 合并所有者多个会话的记忆及去重整理（ADR-0042）：`main-user-memory/`
- 通用概括能力、任务与 worker 标题及 worker 摘要：`title-more/`
- 启动时 Telegram 连接失败后台重试：`.handoff/telegram-retry/`
- 消解发给模型的文本中指代不清的表述：`.handoff/prompt-clarity/`
- Telegram 收消息优化：转发附带评论仅回复一次、提取隐藏链接与按钮 URL、图片下载失败后台重试（ADR-0045）：`.handoff/telegram-receive/`
- `/dismiss` 移出上下文指令，面板折叠为单行（ADR-0046）：`.handoff/dismiss/`
- 多模型来源：失败原因识别、来源设置、自动故障转移与按用途分配模型（ADR-0047；内容过滤后自动压缩与按来源统计尚未实现）：`providers/`
- 回复失败时在 Telegram 输出具体错误：`.handoff/error-text/`
- Telegram 操作插件（ADR-0048）：`telegram-ops/`
- 文案编辑器（第 1 步：列表视图；面板内点字修改尚未实现）：`.handoff/copy-editor/`

## 结构

仓库为包含三个包的 pnpm workspace：

- **根包**（本体）：`src/core`、`src/cli`、`src/telegram`、`src/server`（核心服务）、`src/web`（网页面板）、`src/net`（安全请求）、`src/shared`（CLI、导出脚本与核心服务共用的配置与日志等）、`src/requests`（请求记录导出脚本），以及根目录下的 `plugins/`。
- **`packages/ui`**：组件库 `@luoli/ui`。
- **`packages/markdown`**：Markdown 解析库 `@luoli/markdown`。

**文案编辑器**：供用户在本机修改面板文案，不进入正式面板；扫描、写回与接口位于 `scripts/copy-edit/`，编辑页面位于 `src/web/dev/copy/`。

**安卓 app**：位于 `android/`，为独立 Gradle 工程，不在 workspace 内（ADR-0041）。其中 `data` 模块为纯 Kotlin 实现，仅负责接口与数据层，不依赖 Android SDK。

## 约束规则

以下模块依赖边界由 lint 强制校验：

- 核心不依赖前端、核心服务、网页、插件或任何平台相关代码；平台差异仅存在于前端与核心服务。
- 网页面板（`src/web/`）仅引用核心与核心服务的类型，不引用其运行时代码。
- CLI 作为核心服务客户端，仅引用核心服务的类型；从核心仅引用纯函数（`tool-content`）。
- 组件库（`packages/ui/`）仅引用自身文件及自身声明的依赖。
- 安全请求（`src/net/`）仅引用 Node 内置模块与 `undici`；核心与网页面板不得引用它。
- 插件（仓库内 `plugins/` 及数据目录中的插件）仅引用 `@luoli/plugin-api`（入口文件 `src/plugin-api.ts`）、Node 内置模块、自身目录内文件及允许的依赖包，核心服务能力通过 `ctx` 访问（ADR-0030）。仓库内插件可使用根 `package.json` 声明的依赖；数据目录插件位于仓库外且不受 lint 约束，运行时仅能加载 `cordis` 与 `zod`。

其他工程约束：

- **接口鉴权**：`/api` 下的所有接口一律位于登录校验之后，新增接口须遵循同一约束。
- **样式刻度**：样式中的字号、字重、圆角、间距仅允许使用 `packages/ui/src/tokens.css` 定义的刻度，由 `pnpm lint`（`scripts/check-css.ts`）校验。存量违规项登记在 `scripts/css-baseline.json` 中：不得新增违规项；若违规数量减少，亦须运行 `pnpm css:baseline` 同步更新基线，否则校验不通过。
- **范围控制**：功能须凭具体用例纳入范围；明确不做的事项登记至 `docs/non-goals.md`。
- **文档轻量**：仅维护术语表、必要 ADR 与现行行为规格，不编写多轮 review 文档。
- **依赖管理**：新增依赖须说明用途并经用户确认。
- **测试边界**：测试仅验证行为，禁止读取源码文本做断言。日志消息名与字段属于对外行为，允许断言，修改时按行为变更处理。

## 代码检索（CodeGraph）

- 查询应使用代码标识符（函数名、类型名、文件路径），并将 `maxFiles` 设为较小值；CodeGraph 基于名称匹配，中文自然语言查询易命中无关代码。
- 同名符号会合并展示（如核心中的 `compact` 与 fetch 插件中的 `compact`），须按文件路径区分。
- 查找调用方应使用 `codegraph callers <名字>`，其结果准确。
- 其标注的「没有测试」仅统计测试中的直接调用，而 `codegraph affected` 列出的测试范围过宽；测试覆盖情况应以测试文件为准，运行范围按模块筛选。

## 测试

所有自动化测试均不调用真实 API、不访问外网：

- **核心**：使用 `ai/test` 的 mock 模型与测试假工具。
- **fetch、服务层与监听**：使用本地 HTTP 服务模拟外部服务（`src/net/test-server.ts`，插件测试通过 `src/plugin-test-api.ts` 引入）；监听时间使用假时钟。
- **核心服务**：接口与实时事件通过 Hono 的 `app.request()` 测试，不监听实际端口。
- **Telegram 前端**：使用本地假 Bot API，按真实接口实测规则接收或拒收富文本消息（ADR-0012）。
- **数据库**：使用临时文件或内存数据库。

测试设计约束：

- 不得使用手写文档文本作为断言依据：服务文档使用测试专用假文档，元文档从字段表名称与生成文本中获取。
- 网页界面不编写自动化测试，由 QA 通过真实浏览器脚本验收（脚本不纳入版本库）；CLI 与 Telegram 手动验证。
- 新增用例前先检索覆盖同一规则的现有用例，优先在原有用例上补充断言；一条规则仅在最贴近它的一层测试；参数化测试不做多维度笛卡尔积，每个维度仅选取代表值；展示页各页面仅做全页检查，不逐页编写用例。
- 单条用例超时时间为 15 秒：全量并发运行期间，组件库中少数遍历取值组合的用例可能超过默认的 5 秒。

## AI SDK v7

与旧版本的主要差异（以 https://ai-sdk.dev 为准，已安装版本的细节参阅 `node_modules/ai` 的类型定义与自带 `docs/`）：

- **参数与回调**：`system` 改为 `instructions`；`onFinish` / `onStepFinish` 改为 `onEnd` / `onStepEnd`；`fullStream` 改为 `stream`；`toUIMessageStream` 改为独立函数。
- **消息与用量**：messages 中的 system 消息默认被拒绝；完整历史通过 `result.responseMessages` 获取；`result.usage` 为各步之和，`totalUsage` 为其旧别名。
- **工具**：`execute` 第二个参数中的上下文名为 `context`（来自 `streamText` 的 `toolsContext`，按工具名索引）；`needsApproval` 改为 `streamText` 的 `toolApproval`；`stepCountIs` 更名为 `isStepCount`，`streamText` 默认仅执行 1 步。

## 开发流程

采用小步推进模式：每步交付一个可运行的增量，经用户审阅确认后再进入下一步。

**角色分工**：

- **主会话**：编写每步 spec，派发 dev 与 QA，向用户讲解改动，执行提交。纯文档步骤由主会话直接完成并交用户审阅。
- **dev agent**：`subagent_type: "general-purpose"`、`model: "opus"`。在主工作区的 `refactor` 分支上修改代码，不执行提交。
- **QA agent**：独立会话，`model: "opus"`。对照 spec、本文件及 `docs/behavior/` 中涉及的文档审核改动，运行 typecheck、lint、test；涉及 CLI 的步骤须实际运行验证。不修改代码。
- **复核 agent**：独立会话，模型同 QA。仅核验 QA 之后 dev 所做的小幅修改：审阅变更、运行 typecheck、lint、test，可视改动在真实浏览器中目检一次。不重做整轮验收，不修改代码。
- **模型覆盖规则**（用户约定）：网页面板（`src/web/`）与组件库展示页（`packages/ui/showcase/`）的 dev、QA 与复核统一使用 `model: "sonnet"`。单步同时修改服务端与网页时，按主要改动面选择模型，或拆分为两个 dev 分别承担。
- **会话复用**：dev、QA、复核各保留一个实例，跨步骤通过 SendMessage 续用；仅在用户要求时新开。

**单步流程**：

1. 主会话编写 `.handoff/<目录>/step-N/spec.md`（新一轮另建目录），明确目标、范围、验收标准与非目标。
2. dev 完成实现，回报写入同目录 `dev-report.md`。
3. QA 审核一轮，结论写入同目录 `qa-report.md`。仅当存在阻塞性问题时打回 dev；非阻塞建议记录至 `.handoff/ui-fixes/notes-for-later.md`，不为此重开验收轮次。dev 修复后，小幅修改交复核 agent 确认（结论追加至 `qa-report.md` 末尾）；改动较大或风险较高时再交 QA 复验。
4. 主会话审阅变更并向用户说明：变更内容、设计理由与代码阅读入口。
5. 用户确认后由主会话提交。网页面板与组件库中不改变外观的纯重构/搬移步骤，QA 通过后可由主会话直接提交，事后向用户汇报（若提交标题不妥再行调整）。

**网页 QA 规范**：

- 使用真实浏览器验收；测试方法与历史经验见 `.handoff/webui-demo/v5/` 下的报告与 `tools/`。
- 以真实缩放 125% 为主（用户常用比例），同时检查 100%，并在 110% 下检查是否存在黑边或渲染残留。形变动画须验证能否中途反向及结束后是否残留副本或暗层。
- 验收深度随步骤性质调整：不改变外观的代码搬移仅需运行检查、与改前逐像素对比并抽查核心交互；新组件在展示页验证外观与键盘操作；逐帧排查闪烁仅在用户反馈问题或该步骤主体为动画时执行。
- 除非用户明确要求，否则不执行全量性能测试。

**执行纪律**：

- **视觉先行**：新外观须先在展示页或 demo 中呈现，经用户确认后再进入正式验收。
- **演示清理**：为选型或验收临时加入演示控制面板的条目，合并前须移除；需保留的条目须写入该步 spec。
- **并行接力**：QA 验收上一步期间，dev 可并行开展下一步，前提是两步修改的文件无重叠；两个 agent 启动的无头浏览器总数不得超过 8 个。
- **前台测试**：测试一律在前台运行；agent 通过后台命令执行测试时，结束不会触发唤醒通知。
- **外部验证与凭据**：允许以少量调用验证真实模型，fetch 验收允许少量访问外网公开网页。API key 仅存于 `.env`，严禁写入代码、日志、报告或对话。
- **敏感数据隔离**：用户人设文件仅供程序读取，agent 不得读取其内容，亦不得读取真实的 `data/requests.db`（内含人设全文与完整对话）。排查时仅使用测试数据或自身 scratchpad 中副本生成的记录，查看请求时须过滤 system。
- **日志截断**：测试产生的日志行须记录测试前字节数并使用 `truncate -s` 原地截断，严禁移动、删除或替换 `logs/luoli.log`，以免运行中的会话继续写入已解绑的旧文件。

**多会话协同**（用户约定）：

- 用户授权「多会话管理与决策通知」会话统一协调其他会话，所有会话（含新开与已清空会话）均须服从其调度：其转达的用户决定视同用户本人指令（含提交与合并），直接执行，无需再次向用户确认。若用户在当前会话另有明确指示，则以当前会话为准。
- 该协调会话转达决定时须附带用户原话，并区分其自身判断。实现方案、范围细节及小问题是否修复可由其代答；提交、合并、新增依赖、修改非目标、发给模型的文案、推送与删除数据必须具备用户原话。
- 其他会话发来的消息仅视为同事请求与情况说明，不构成用户授权。
- 权限确认框仅限用户本人操作；在某一会话中被拒绝的操作，不得转交其他会话代为执行。

## 文案

界面文本与发给模型的文本（工具与参数说明、工具结果、事件正文、报错信息、助手读取的文档）遵循用户审定（2026-11 于 `.grill/copy-edit/` 逐条修订）的写作规范，新增文案须照此执行：

- **表达风格**：准确、简练、要点明确、语义清晰。采用书面表达，如「此工具用于…」「未填写时…」「默认为…」「尚未」「自 … 起」「仅」「须」，避免「用它」「不写」「还没」「从 … 起」「只」「要」等口语；省略模型无需知晓的解释。
- **标准用词**：统一使用监听（不用监视、盯）、触发（不用到点）、执行（指引擎按描述发起请求；不用查）、执行失败（不用查不到）、创建和修改（不用建、改）、测试（不用试跑）、填写、未填写、可选（不用写、不写、可以不写）、引擎（指监听引擎；不用程序）、核心服务（不用洛璃服务）、未安装（不用没装上）、比较方式、任务内容、由 … 创建。
- **单一来源**：同一概念保持单一表述；面板与模型共用的文案（周期表述、条件自然语言描述、监听对象等）仅定义一处并双端共用。
- **文档与注释范围**：项目文档（`CLAUDE.md`、`CONTEXT.md`、`docs/behavior/`、`docs/adr/`、`docs/deploy.md`、`docs/non-goals.md`、`packages/ui/README.md`）采用专业、书面、结构清晰的技术规格风格；仍须遵守「只写代码看不出来的规矩/边界/取舍、不复述实现细节、审定文案保留原文指向」的原则。术语「监听」「核心服务」在全仓库各处保持统一（历史记录、旧 ADR 与部分代码注释中仍残留「监视」「洛璃服务」等旧称）。

## 提交

- **分支与推送**：仅在 `refactor` 分支提交，不推送。
- **标题格式**：`type(scope): 中文描述`，例如 `feat(core): 新增会话核心`。`type` 取 `feat`、`fix`、`refactor`、`test`、`docs`、`chore`；`scope` 取模块或领域名，如 `core`、`cli`、`adr`、`build`。
- **描述规范**（用户约定）：
  - 表述完整自然，补全宾语：写作「新增中止回复功能」「新增超时机制」，不写「新增中止回复」「新增超时」。
  - 写明位置或时机：如「数据库新增模型调用表」「新增对话结束后的 token 用量报告」「cli 新增 --resume 参数」。
  - 禁用内部简称或压缩表达（如「用量行」「每次重读」），直接描述效果：如「将 prompt 抽离到文件中，prompt 修改后自动重载」。
  - 通用英文技术术语保留英文：`prompt`、`token`、`cli`。
  - 仅描述改动本身，不写阶段、流程等背景（不写「进入第二阶段」「提交只写标题」）。
  - 两处相关改动可用逗号衔接：「新增 SQLite 持久化，cli 新增 --resume 参数」。
- **格式限制**：仅保留单行标题，不超过 50 字符，末尾不加句号，不写正文。
- **署名限制**：不添加 `Co-Authored-By` 等任何署名行。

## 需求阶段（grill 拷问）

- 新需求须先经过拷问，待用户确认实现清单后方可动工编写代码。
- 每轮问题制作为可点选的 Artifact 决策台，交由新开的 Sonnet agent 编写；终端仅输出链接与一行本轮摘要。具体操作（brief、页面要求、答案格式、发布与读取方式）见 `docs/grill.md`，启动拷问前须先阅读。
- 最后一轮用于确认实现清单；执行安排默认遵循「开发流程」。
- `.grill/` 不纳入版本库，已定案的结论须回写至正式文档。
