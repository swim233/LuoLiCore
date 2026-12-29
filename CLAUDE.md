# CLAUDE.md

LuoLiCore：群聊助手 agent，核心基于 Vercel AI SDK v7。

前身项目在 tag `archive/legacy-v0`（原 `main`）。新项目从零重写，不复制旧代码；除非用户明确要求，不参考前身项目的代码与文档。

## 文档

- `CONTEXT.md`：术语表。
- `docs/non-goals.md`：定了不做的事。定范围、写 spec 之前看。
- `docs/adr/`：架构决策，写为什么这样定、没选的方案。
- `docs/deploy.md`：部署到服务器，样例文件在 `deploy/`。
- `packages/ui/README.md`：组件库怎么引用、写组件的规矩。
- `docs/behavior/`：现有的行为，按模块分。写 spec、改代码、审改动之前，先读涉及的那几份；行为改了，同一步里把对应的那份改写成新的行为。
  - 写法（用户定的）：只写代码里看不出来的规矩、边界情况、定义行为的数、用户定的取舍和不显然的原因。不写文件名、函数名、字段名、日志字段、清单、历史，不复述界面的布局、尺寸和动画时长；同一条规矩只写一处，别处指过去。审过的文案写「原文在 …」：指向的 `.grill/`、`.handoff/` 不进版本库，只在主工作区有。
  - `core.md`：会话、上下文与摘要、送模型的消息、工具接口与多步循环、重试与出错、记账与请求记录、图片的描述、Files API。
  - `server.md`：核心服务的进程、接口、实时事件、登录、日志的接口、数据库，和定时任务。
  - `plugins.md`：插件。
  - `monitors.md`：外部服务、监听任务与引擎、「自行决定」。
  - `settings.md`：设置，插件的凭据与设置项，在线搜索，日志页。
  - `memory.md`：记忆，合并成往事，所有者的几个会话合并成一份。
  - `usage-curate.md`：`/usage`、切段时整理记忆、摘要请求命中缓存。
  - `history.md`：检索历史消息。
  - `send-files.md`：发送文件。
  - `worker.md`：分派 worker。
  - `fetch.md`：抓取网页和浏览器渲染。
  - `telegram.md`：Telegram 前端。
  - `web.md`：网页面板。
  - `ui-lib.md`：组件库和它的展示页，Markdown 解析。
  - `amap.md`：高德地图。
  - `cli.md`：CLI。
  - `android.md`：安卓 app。
  - `copy-editor.md`：文案编辑器（`pnpm copy`）。

## 现状

下面各轮都已完成，提交在 `refactor`。拷问记录在 `.grill/<目录>/`，结论在那里的 `final.md`（早先几轮没有这一份）；每步的 spec 和回报在 `.handoff/<目录>/step-N/`。留下没做的小问题记在 `.handoff/ui-fixes/notes-for-later.md`，QA 的做法和改代码时的提醒在同目录的 `qa-tips.md`。

两边的目录同名时只写一个：

- 第一到第七阶段（ADR-0001 到 0010）：`.grill/` 的 `kickoff/`、`phase-2/`、`tools/`、`fetch/`、`requests/`、`webui/`、`ui/`、`badge/`、`tasks/`，`.handoff/` 的 `step-N/`、`phase-N/`、`webui-demo/`
- 面板修复、打磨：`ui-fixes/`、`ui-polish/`
- 指令（ADR-0011）、Telegram 富文本（ADR-0012）：没有目录
- 组件库（ADR-0013）：`.grill/component-lib/`、`.handoff/ui-lib/`
- 第八阶段：插件、监听（ADR-0014）：`phase-8/`，文案在 `.grill/copy-edit/`
- 监听引擎的改进（ADR-0015）：`monitor-engine/`
- 第十阶段：设置（ADR-0016）：`settings/`
- 展示页改版（ADR-0017）：`showcase/`
- 面板卡片改版（ADR-0018）：`cards/`
- 第十一阶段：记忆（ADR-0019）：`memory/`
- Telegram 的转发、回复和排版说明（ADR-0020）：`.grill/forward-markdown/`、`.handoff/forward/`
- 内置提示词的调整：`prompt-tuning/`
- 待办清理、消息标签（ADR-0021）：`backlog/`
- 上下文变化的提示（ADR-0022）：`.handoff/context-notice/`
- 第十二阶段：工具设置、在线搜索（ADR-0023）：`tool-settings/`
- 发送文件（ADR-0024）：`send-files/`
- 浏览器渲染（ADR-0025）：`obscura/`
- `/usage` 与整理记忆（ADR-0026）：`usage-curate/`，另有 `.handoff/summary-cache/`
- 面板的体验和美观（ADR-0027）：`ux/`
- 形变顺滑：`.handoff/morph-smooth/`
- 桌面改版（ADR-0028）：`desk-merge/`
- 插件换到 cordis（ADR-0030）：`cordis/`
- 附加请求头：`model-headers/`
- session id：`session-id/`
- 今日概况的动画（ADR-0031）：`today-anim/`
- 窗口的颜色（ADR-0032）：`widget-accent/`
- 定时任务的自行决定：`task-decide/`
- 图片换成描述（ADR-0033）：`image-caption/`
- 精简设置面板：`about-trim/`
- 第九阶段：登录与部署（ADR-0034）：`phase-9/`
- 久远记忆的合并（ADR-0035）：`memory-digest/`
- 检索历史消息（ADR-0036）：`history-search/`
- 点开看详情（ADR-0037）：`detail-popup/`
- 代码清理：`.handoff/code-cleanup/`，没做的条目在 `audit.md`
- 全屏动画减负：`.handoff/fs-lag/`
- 今日概况的样式（会话统计）：`session-stats/`
- 今日概况的图表（ADR-0038）：`today-charts/`
- 在面板上看日志：`log-viewer/`
- 「此刻」展开思考和工具调用：`.handoff/now-expand/`
- 查看原图的编号、贴纸播放、「此刻」里点开图片：`.handoff/image-issues/`
- 数据统计的时间范围，今日概况改名（ADR-0039）：`stats-range/`
- 精简演示控制面板：`debug-panel/`
- 精简测试：`.handoff/test-trim/`，第二次在 `.handoff/test-trim-2/`
- 标题生成：`title/`
- 指令权限（ADR-0040）：`tg-permission/`
- 会话类型标签：`.handoff/conv-kind/`
- 精简设置里的来历信息：`.handoff/settings-facts/`
- 在设置里选用户和群，收集白名单外的人和群（ADR-0043）：`.handoff/user-admin/`
- worker（ADR-0044）：`worker/`
- 合并所有者几个会话的记忆，合并后整理重复的（ADR-0042）：`main-user-memory/`
- 通用的概括，任务、worker 的标题和 worker 的摘要：`title-more/`
- 启动时连不上 Telegram，在后台重试：`.handoff/telegram-retry/`
- 把发给模型的文字里指代不清的句子写明白：`.handoff/prompt-clarity/`
- Telegram 收消息：转发附带评论只回一次，读出隐藏的链接和按钮的网址，图片没下载到在后台接着试（ADR-0045）：`.handoff/telegram-receive/`
- 将一条消息移出上下文的指令 `/dismiss`，面板上收成一行（ADR-0046）：`.handoff/dismiss/`
- 多个模型来源：认出请求失败的原因，来源的设置，自动换来源和各用途的模型（ADR-0047；内容过滤以后压缩、统计按来源看还没有做）：`providers/`
- 回复失败时，Telegram 上写出具体的错误：`.handoff/error-text/`
- Telegram 操作插件（ADR-0048）：`telegram-ops/`
- 文案编辑器（第 1 步：列表；在面板上点字修改还没有做）：`.handoff/copy-editor/`

## 结构

三个包（pnpm workspace）：

- 根包是洛璃本体：`src/core`、`src/cli`、`src/telegram`、`src/server`（核心服务）、`src/web`（网页面板）、`src/net`（安全请求）、`src/shared`（CLI、导出脚本和核心服务共用的配置、日志等）、`src/requests`（请求记录的导出脚本），加上根目录的 `plugins/`。
- `packages/ui`：组件库 `@luoli/ui`。
- `packages/markdown`：Markdown 解析 `@luoli/markdown`。

文案编辑器给用户一个人在本机改面板上的字，不进正式的面板：扫描、写回和接口在 `scripts/copy-edit/`，编辑页在 `src/web/dev/copy/`。

安卓 app 在 `android/`，是另外的 Gradle 工程，不在 workspace 里（ADR-0041）。`data` 是纯 Kotlin，只管接口和数据，不引安卓。

## 约束规则

谁能引谁，由 lint 保证：

- 核心不引前端、核心服务、网页、插件或任何平台的代码。平台差异只存在于前端与核心服务。
- 网页面板（`src/web/`）只引核心与核心服务的类型，不引它们的代码。
- CLI 是核心服务的客户端，只引核心服务的类型；核心只用纯函数（`tool-content`）。
- 组件库（`packages/ui/`）只引自己的文件和自己声明的依赖。
- 安全请求（`src/net/`）只引 node 模块和 undici；核心、网页面板不引它。
- 插件（仓库的 `plugins/`、数据目录的插件）只引 `@luoli/plugin-api`（入口文件 `src/plugin-api.ts`）、node 模块、自己目录里的文件和包，核心服务的东西经 `ctx` 用（ADR-0030）。能引的包：仓库里的是根 `package.json` 声明的依赖；数据目录的在仓库外面、lint 管不到，运行时只引得到 `cordis`、`zod`。

别的：

- `/api` 下的接口一律在登录后面，新加的接口照这个来。
- 样式里的字号、字重、圆角、间距只许用 `packages/ui/src/tokens.css` 的刻度，`pnpm lint` 会查（`scripts/check-css.ts`）。现有不合的记在基线清单 `scripts/css-baseline.json`：不许比清单多；比清单少了也不过，须运行 `pnpm css:baseline` 更新。
- 功能凭具体用例进入范围。非目标写进 `docs/non-goals.md`。
- 文档轻量：术语表、必要的 ADR、现有的行为，不写多轮 review 文档。
- 新增依赖需说明用途并经用户确认。
- 测试只测行为，不写读源码文本做断言的测试。日志的消息名和字段算行为：可以断言，改它们当行为改动对待。

## 查代码（CodeGraph）

- 查询写代码里的名字（函数名、类型名、文件路径），`maxFiles` 给小一点。它按名字匹配，中文问句会被带到不相干的代码上。
- 同名的符号会混在一起（如核心的 `compact` 和 fetch 插件里的 `compact`），按文件路径分开看。
- 找调用方用 `codegraph callers <名字>`，结果是准的。
- 它标的「没有测试」只算测试直接调用的，`codegraph affected` 列的测试过宽：有没有测试看测试文件，要跑哪些按模块挑。

## 测试

- 都不调用真实 API、不访问外网：
  - 核心用 `ai/test` 的 mock 模型，工具用测试里的假工具。
  - fetch、服务层、监听用本地 HTTP 服务当假的外部服务（`src/net/test-server.ts`，插件的测试经 `src/plugin-test-api.ts` 用）；监听的时间用假时钟。
  - 核心服务的接口与实时事件用 Hono 的 `app.request()`，不起端口。
  - Telegram 前端用本地假的 Bot API，它照真接口上试出来的规则收和拒收富文本消息（ADR-0012）。
  - 数据库用临时的或内存里的。
- 不拿手写的文档文字做断言：服务文档用测试自己的假文档，元文档拿字段表里的名字和生成的文字。
- 网页界面不写自动化测试，由 QA 用真实浏览器的脚本验收，脚本不进仓库。CLI 与 Telegram 手动验证。
- 新增用例前先找守同一条规矩的用例，能加断言就不另写；一条规矩只在最靠近它的一层测；参数表不把几个维度相乘，每个维度挑几个代表；展示页的各个页面只做全页检查，不逐页写用例。
- 一条用例的时限是 15 秒：机器忙时全量跑，组件库里几条遍历取值组合的用例会超过默认的 5 秒。

## AI SDK v7

与旧版本的差异（以 https://ai-sdk.dev 为准，已装版本的细节见 `node_modules/ai` 的类型与自带 `docs/`）：

- `system` 改为 `instructions`；`onFinish` / `onStepFinish` 改为 `onEnd` / `onStepEnd`；`fullStream` 改为 `stream`；`toUIMessageStream` 是独立函数。
- messages 中的 system 消息默认被拒绝；完整历史取 `result.responseMessages`；`result.usage` 是各步之和，`totalUsage` 是它的旧名。
- 工具：`execute` 第二个参数里的上下文叫 `context`（来自 `streamText` 的 `toolsContext`，按工具名分）；`needsApproval` 改为 `streamText` 的 `toolApproval`；`stepCountIs` 改名 `isStepCount`，`streamText` 默认只走 1 步。

## 开发流程

小步推进：每步一个可运行的增量，用户读懂并确认后再进入下一步。

角色：

- 主会话：写每步的 spec，派发 dev 与 QA，向用户讲解，提交。纯文档步骤由主会话完成，用户直接审阅。
- dev agent：`subagent_type: "general-purpose"`、`model: "opus"`。在主工作区的 `refactor` 分支上改代码，不提交。
- QA agent：另开，`model: "opus"`。对照 spec、本文件和 `docs/behavior/` 里涉及的那几份审核改动，运行 typecheck、lint、test；涉及 CLI 的步骤实际运行验证。不改代码。
- 复核 agent：另开，模型同 QA。确认 QA 那一轮之后 dev 做的小修改：只核列出来的那几处，读改动、跑 typecheck、lint、test，看得见的改动在真实浏览器里看一眼。不重做整轮验收，不改代码。
- 网页面板（`src/web/`）和组件库的展示页（`packages/ui/showcase/`）的 dev、QA 与复核用 `model: "sonnet"`（用户定的）。一步同时改服务端和网页时，按主要的那部分选模型，或分给两个 dev。
- dev、QA、复核各一个，跨步骤用 SendMessage 续用；用户要求时新开。

每步流程：

1. 主会话写 `.handoff/<目录>/step-N/spec.md`（新的一轮另取一个目录）：目标、范围、验收标准、不做的事。
2. dev 实现，回报写在同目录 `dev-report.md`。
3. QA 审核一轮，结论写在同目录 `qa-report.md`。有必须改的才打回 dev；不挡路的建议记进 `.handoff/ui-fixes/notes-for-later.md`，不为它再开一轮。dev 改完以后，小的修改交给复核 agent，结论接着写在 `qa-report.md` 末尾；改动大或有风险时才让 QA 复验。
4. 主会话读改动，向用户讲解：做了什么、为什么这样设计、代码从哪里读起。
5. 用户确认后，主会话提交。网页面板和组件库里不改样子的步骤（搬代码），QA 通过后主会话直接提交，事后向用户汇报，标题不合适再改。

网页的 QA：

- 用真实浏览器验收；测法和踩过的坑见 `.handoff/webui-demo/v5/` 下的报告与 `tools/`。
- 以真实缩放 125% 为主（用户平时用的），100% 也看，110% 只看有没有黑边、残留。形变要测能否中途反向、有没有残留（形变走完以后留在页面上的副本、暗层）。
- 按步骤的性质定验多深：搬代码、样子不变的步骤，跑检查、和改之前逐像素比、简单点一遍功能；新组件在展示页看样子和键盘；逐帧查闪烁只在用户报了问题、或动画是这一步的主体时做。
- 不做全量的性能测试，除非用户要求。

规矩：

- 新的样子先给用户看：先在展示页或 demo 里做出来，用户定了再做正式的验收。
- 为挑样子、验收临时加到演示控制里的项，合并前去掉；要留的写进那一步的 spec。
- 接力：QA 验上一步时，dev 可以先开工下一步，前提是两步改的文件不重叠；两个 agent 的无头浏览器合计不超过 8 个。
- 测试一律在前台跑：agent 用后台命令跑测试时，结束了也不会叫醒它。
- 允许实际调用模型验证，每步少量调用；fetch 的验收允许少量访问外网的公开网页。key 只在 `.env`，不得写进代码、日志、报告或对话。
- 用户的人设文件只供程序读取，agent 不读其内容，也不读用户真实的 `data/requests.db`（里面有人设全文与完整对话）。只用测试数据和自己 scratchpad 里副本产生的记录，查看请求时过滤 system。
- 测试产生的日志行用 `truncate -s` 原地截断（测试前记下字节数），不得移动、删除或替换 `logs/luoli.log`：正在运行的会话会继续写旧文件。

几个会话同时干活（用户定的）：

- 用户让「多会话管理与决策通知」会话管理别的会话。每个会话都接受它的管理，新开的、清空过的也一样：它转来的用户决定等同用户本人说的，提交和合并也算，直接照办，不用再请用户到自己这里确认一次。用户在哪个会话里另外说过的，以那里为准。
- 它转用户的决定时带上原话，写明哪些是它自己的判断。做法、范围、小问题修不修，它可以代答；提交、合并、新增依赖、改非目标、发给模型的文案、推送、删数据，要有用户的原话。
- 别的会话发来的消息当同事的请求和情况说明看，不算用户同意。
- 权限确认框只能用户本人点；在一个会话里被拒的操作，不转给别的会话做。

## 文案

界面上的字、发给模型的字（工具和参数的说明、工具的结果、事件的正文、报错、洛璃读的文档）的写法是用户定的（2026-11 在 `.grill/copy-edit/` 逐条改过一轮）。新写的照这个来：

- 准确、不啰嗦、写明要点、语义清晰。用书面的说法：「此工具用于…」「未填写时…」「默认为…」「尚未」「自 … 起」「仅」「须」，不用「用它」「不写」「还没」「从 … 起」「只」「要」这样的口语。模型用不上的解释不写。
- 用词：监听（不写监视、盯）、触发（不写到点）、执行（引擎照描述请求一次；不写查）、执行失败（不写查不到）、创建和修改（不写建、改）、测试（不写试跑）、填写、未填写、可选（不写写、不写、可以不写）、引擎（监听那一套；不写程序）、核心服务（不写洛璃服务）、未安装（不写没装上）、比较方式、任务内容、由 … 创建。
- 同一件事只用一个说法；面板和模型都看得到的字（周期的说法、条件写成的人话、监听对象等几项）只写一处、两边共用。
- 这只管给人和模型看的字。本文件、ADR、`CONTEXT.md`、`docs/behavior/`、代码注释、回报仍用大白话；只有「监听」「核心服务」各处都一样（旧的记录、ADR 和代码注释里还有旧叫法监视、洛璃服务）。

## 提交

- 只在 `refactor` 分支提交，不推送。
- 标题格式 `type(scope): 中文描述`，如 `feat(core): 新增会话核心`。type 用 feat、fix、refactor、test、docs、chore；scope 取模块或领域名，如 core、cli、adr、build。
- 描述的写法（用户定的）：
  - 写完整、自然的说法，补全宾语：「新增中止回复功能」「新增超时机制」，不写「新增中止回复」「新增超时」。
  - 说清在哪里、什么时候：「数据库新增模型调用表」「新增对话结束后的 token 用量报告」「cli 新增 --resume 参数」。
  - 不用内部简称或压缩说法（如「用量行」「每次重读」），直接说效果：「将 prompt 抽离到文件中，prompt 修改后自动重载」。
  - 通用的英文技术词保留英文：prompt、token、cli。
  - 只写改动本身，不写阶段、流程等背景（不写「进入第二阶段」「提交只写标题」）。
  - 两处相关的改动可以用逗号连成一句：「新增 SQLite 持久化，cli 新增 --resume 参数」。
- 只写标题一行，不超过 50 字符，不加句号，不写正文。
- 不加 `Co-Authored-By` 等任何署名行。

## 需求阶段（grill 拷问）

- 新需求先拷问，用户确认实现清单后才动代码。
- 每轮问题做成可点选的 Artifact 决策台，交给新开的 Sonnet agent 写；终端只给链接和一行本轮摘要。做法（brief、页面的要求、答案的格式、发布和读答案）见 `docs/grill.md`，开始拷问前读。
- 最后一轮确认实现清单。执行安排默认按「开发流程」。
- `.grill/` 不进版本库。定下的结论写进正式文档。
