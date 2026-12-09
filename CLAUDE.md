# CLAUDE.md

LuoLiCore：群聊助手 agent，核心基于 Vercel AI SDK v7。

前身项目在 tag `archive/legacy-v0`（原 `main`）。新项目从零重写，不复制旧代码；除非用户明确要求，不参考前身项目的代码与文档。

## 文档

- `CONTEXT.md`：术语表。
- `docs/non-goals.md`：各轮定了不做的事。定范围、写 spec 之前看。
- `docs/adr/`：架构决策，一轮一份，写为什么这样定、没选的方案。
- `docs/behavior/`：现有的行为，按模块分。写 spec、改代码、审改动之前，先读涉及的那几份；行为改了，同一步里把对应的那份改写成新的行为。写法（用户定的）：只写代码里看不出来的规矩、边界情况、定义行为的数、用户定的取舍和不显然的原因；不写文件名、函数名、字段名、日志字段、清单、历史，审过的文案写「原文在 …」。
  - `core.md`：核心。会话、上下文与摘要、手动压缩与清空、送模型的消息、提示词文件、回复的排版、工具接口与显示名、多步循环、重试与出错、用量、模型调用表、日志、请求记录与导出。
  - `server.md`：核心服务（进程、退出、接口、实时事件、访问控制、`web.db`、`feeds.db`、数据接口）和定时任务。
  - `monitors.md`：插件、外部服务（服务层、和风天气）、监听任务与引擎、动态、「自行决定」。
  - `settings.md`：设置（设置文件、运行中生效、提示词的覆盖、设置的接口和面板）和工具设置（插件的凭据与设置项、安装和卸下、工具的开关、测试凭据、在线搜索 `exa`、「工具与服务」的面板）。
  - `memory.md`：记忆。请求末尾那一块、三个工具、防滥用、编号、接口、面板。
  - `usage-curate.md`：Telegram 的 `/usage`、切段时整理记忆、摘要请求命中缓存。
  - `send-files.md`：发送文件。两个工具、下载与认类型、投递、核心的支持、面板。
  - `fetch.md`：抓取网页（fetch 工具、安全请求、r.jina.ai）和浏览器渲染（obscura、沙箱）。
  - `telegram.md`：Telegram 前端。连接池、白名单、触发、等待合并、在路上的消息、发送、富文本、转发与回复、指令。
  - `web.md`：网页面板。顶栏、桌面的四张卡片、全屏窗口、头像，各部件、外观、正文、徽记的行为。
  - `ui-lib.md`：组件库 `@luoli/ui`（面、光面、窗口骨架和版面的零件、滚动、浮层、表单、聊天内容、特效）和它的展示页，Markdown 解析 `@luoli/markdown`。
  - `cli.md`：CLI。

## 现状

下面各轮都已完成，提交在 `refactor`，没有推送。拷问记录在 `.grill/<目录>/`（结论在那里的 `final.md`），每步的 spec 和回报在 `.handoff/<目录>/step-N/`；各轮留下没做的小问题记在 `.handoff/ui-fixes/notes-for-later.md`，QA 的做法和改代码时的提醒在同目录的 `qa-tips.md`。

| 轮次                 | 做了什么                                                                                                               | ADR       | `.grill/`                                                                                    | `.handoff/`                          |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------- | ------------------------------------ |
| 第一到第七阶段       | CLI MVP、持久化与 Telegram、工具接口与多步循环、fetch 与工具结果里的图片、请求记录与导出、洛璃服务与网页面板、定时任务 | 0001–0010 | `kickoff/`、`phase-2/`、`tools/`、`fetch/`、`requests/`、`webui/`、`ui/`、`badge/`、`tasks/` | `step-N/`、`phase-N/`、`webui-demo/` |
| 面板修复、打磨       | 网页面板的 11 个问题；模糊的曲线、平滑滚动、毛玻璃气泡、逐字输出时气泡的形变                                           | —         | `ui-fixes/`、`ui-polish/`                                                                    | `ui-fixes/`、`ui-polish/`            |
| 指令                 | Telegram 和 CLI 的 `/compact`、`/clear`                                                                                | 0011      | —                                                                                            | —                                    |
| Telegram 富文本      | 回复按 Markdown 用富文本消息发出、用量尾部、读别人的富文本消息；新建 `@luoli/markdown`                                 | 0012      | —                                                                                            | —                                    |
| 组件库               | 面板的组件抽成 `@luoli/ui`                                                                                             | 0013      | `component-lib/`                                                                             | `ui-lib/`                            |
| 第八阶段             | 插件、外部服务、监听、动态；任务、监听在面板上和发给模型的字改过一轮                                                   | 0014      | `phase-8/`、`copy-edit/`                                                                     | `phase-8/`                           |
| 监听引擎的改进       | 条件成立的触发、截止日期、警告                                                                                         | 0015      | `monitor-engine/`                                                                            | `monitor-engine/`                    |
| 第十阶段：设置       | 面板里改配置，存进设置文件、盖过环境变量、运行中生效                                                                   | 0016      | `settings/`                                                                                  | `settings/`                          |
| 展示页改版           | 组件库的展示页一页一个组件、大舞台、自动演示                                                                           | 0017      | `showcase/`                                                                                  | `showcase/`                          |
| 面板卡片改版         | 六个部件换成光面，小、大两种形态，入场、退场                                                                           | 0018      | `cards/`                                                                                     | `cards/`                             |
| 第十一阶段：记忆     | 会话的记忆和三个工具；任务和记忆的编号改成随机的                                                                       | 0019      | `memory/`                                                                                    | `memory/`                            |
| Telegram 修补        | 转发相册加评论只回一次、转发的来源和被回复的消息、回复的排版说明、单个 `~`                                             | 0020      | `forward-markdown/`                                                                          | `forward/`                           |
| 内置提示词的调整     | 监听字段的短说明、元文档精简、摘要里称她为「你」                                                                       | —         | `prompt-tuning/`                                                                             | `prompt-tuning/`                     |
| 待办清理             | 四百多条待办逐条定去向；消息标签带星期、用户名，代发的群和频道当发言人                                                 | 0021      | `backlog/`                                                                                   | `backlog/`                           |
| 上下文变化的提示     | `/compact`、`/clear` 成功时画出前后的大小                                                                              | 0022      | —                                                                                            | `context-notice/`                    |
| 第十二阶段：工具设置 | 「工具与服务」能设置、全屏设置三栏、Exa 在线搜索、凭据存进设置文件                                                     | 0023      | `tool-settings/`                                                                             | `tool-settings/`                     |
| 发送文件             | `send_file`、`send_text_file`；Telegram 的请求改走自己的 HTTP/1.1 连接池                                               | 0024      | `send-files/`                                                                                | `send-files/`                        |
| 浏览器渲染           | 抓取网页先在 bwrap 里用 obscura 渲染，再交给 r.jina.ai                                                                 | 0025      | `obscura/`                                                                                   | `obscura/`                           |
| `/usage` 与整理记忆  | Telegram 的 `/usage`；切段前另发一次请求整理记忆；摘要请求改用 `auto`                                                  | 0026      | `usage-curate/`                                                                              | `usage-curate/`、`summary-cache/`    |
| 面板的体验和美观     | 霓虹配色和刻度、样式检查；零件进组件库；顶栏的状态钮；桌面四张固定的卡片；六个全屏一副骨架；Telegram 的头像            | 0027      | `ux/`                                                                                        | `ux/`                                |

登录与公网部署是第九阶段，开始前再拷问。上公网之前必须有登录：设置的接口（能改外部服务的凭据、能让核心服务往外发测试请求）、记忆的接口不能在没有登录的情况下暴露出去；要看的几条记在 `.handoff/phase-9/before-start.md`。

## 结构

三个包（pnpm workspace）：根包是洛璃本体，`src/core`、`src/cli`、`src/telegram`、`src/server`（洛璃服务）、`src/web`（网页面板），加上根目录的 `plugins/`（插件，也在根包里）；`packages/ui` 是组件库 `@luoli/ui`；`packages/markdown` 是 Markdown 解析 `@luoli/markdown`。core 不得引用前端、服务、网页、插件或任何平台代码，由 lint 规则保证。网页只能引用 core 与服务的类型，不能引用它们的代码。CLI 是服务的客户端，只引用服务的类型，core 只用纯函数（`tool-content`），也由 lint 规则保证。

## 约束规则

- 核心不 import 任何平台代码。平台差异只存在于前端与洛璃服务。
- 网页面板（`src/web/`）只 import 核心与服务的类型，不 import 它们的代码。
- 组件库（`packages/ui/`）不 import 面板、核心、服务的代码，只 import 自己声明的依赖。
- 插件（`plugins/`）只从入口文件 `src/plugin-api.ts` 引核心的东西，不 import `src/` 下别的代码，也不 import 别的插件。只有洛璃服务 import 插件的清单。
- 安全请求（`src/net/`）只 import node 模块和 undici；核心、网页面板不 import 它。
- 样式（`src/web/styles/`、`packages/ui/src/`、`packages/ui/showcase/` 下的 `.css`）里的字号、字重、圆角、间距只许用 `packages/ui/src/tokens.css` 的刻度；`pnpm lint` 在 eslint 之后跑 `scripts/check-css.ts` 查这四样。现有不合的记在基线清单 `scripts/css-baseline.json`（按文件、属性、值、处数记，每条写明为什么留着）：不许比清单多，某一条比清单少了也不过，须运行 `pnpm css:baseline` 更新（更新只许变小）。控件高度和版面尺寸没法按属性查，由组件库的零件保证。
- 功能凭具体用例进入范围。非目标写进 `docs/non-goals.md`。
- 文档轻量：`CONTEXT.md` 术语表、必要的 ADR、`docs/behavior/` 里现有的行为，不写多轮 review 文档。
- 新增依赖需说明用途并经用户确认。
- 测试只测行为，不写读源码文本做断言的测试。

## 查代码（CodeGraph）

仓库建了 CodeGraph 的索引。在这里用它要注意：

- 查询写代码里的名字：函数名、类型名、文件路径，如 `curate curateInstruction memoryCurate`，`maxFiles` 给小一点。它按名字匹配，这里的注释和文档是中文，中文问句只剩句子里夹的英文词能匹配，会被带到不相干的代码上。
- 同名的符号会混在一起，结果和影响范围都是（如核心的 `compact` 和 fetch 插件里的 `compact`），按文件路径分开看。
- 找调用方用 `codegraph callers <名字>`，结果是准的。
- 测试覆盖看测试文件本身：它标「没有测试」只算测试直接调用的（`curate` 经 `compact` 测到了，照样标没有）。`codegraph affected` 列的测试过宽，连不能引用核心的包都算进去，挑要跑的测试按模块找。

## 测试

核心用 `ai/test` 的 mock 模型写行为测试，不调用真实 API；工具用测试里的假工具。fetch 的测试用本地 HTTP 服务，不访问外网（IP 检查在测试里可以替换），站点处理器的接口也用本地服务模拟。服务层的测试同样用本地 HTTP 服务当假的外部服务，文档用测试自己的假文档，不拿真文档的文字做断言；和风天气的 JWT 用测试里现生成的密钥对验。监听的测试同样经真的服务层和本地 HTTP 服务，`feeds.db` 用内存里的，时间用假时钟；元文档的测试拿出处里的名字和生成的文字做断言，不拿手写的文字。测试用的本地 HTTP 服务在 `src/net/test-server.ts`，插件的测试经 `src/plugin-test-api.ts` 用它。请求记录用临时数据库测试，截获用 provider 的自定义 fetch 模拟服务端；导出脚本用临时的两个数据库测试。服务的接口与实时事件用 Hono 的 `app.request()` 加 mock 模型写行为测试，不起端口。Telegram 前端的测试用本地假的 Bot API；它对富文本消息照真接口上试出来的规则收和拒收（上限、层数、空的标题和代码块等，见 ADR-0012）。网页界面不写自动化测试，由 QA 用真实浏览器的脚本验收，脚本不进仓库。CLI 与 Telegram 手动验证。一条用例的时限是 15 秒（根上唯一的一份 `vitest.config.ts`，管全部测试）：机器忙时全量跑，组件库里几条遍历取值组合的用例会超过默认的 5 秒。

## AI SDK v7

AI SDK v7 与旧版本的差异（以 https://ai-sdk.dev 为准）：`system` 改为 `instructions`；`onFinish` / `onStepFinish` 改为 `onEnd` / `onStepEnd`；`fullStream` 改为 `stream`；`toUIMessageStream` 是独立函数；messages 中的 system 消息默认被拒绝；完整历史取 `result.responseMessages`。工具相关：`execute` 第二个参数里的上下文叫 `context`（来自 `streamText` 的 `toolsContext`，按工具名分）；`needsApproval` 改为 `streamText` 的 `toolApproval`；`stepCountIs` 改名 `isStepCount`，`streamText` 默认只走 1 步；`result.usage` 是各步之和，`totalUsage` 是它的旧名。已装版本的细节见 `node_modules/ai` 的类型与自带 `docs/`。

## 开发流程

小步推进：每步一个可运行的增量，用户读懂并确认后再进入下一步（网页面板和组件库里不改样子的步骤例外，见每步流程第 5 条）。

角色：

- 主会话：写每步的 spec，派发 dev 与 QA，向用户讲解，提交。
- dev agent：`subagent_type: "general-purpose"`、`model: "opus"`。在主工作区的 `refactor` 分支上改代码，不提交。
- QA agent：另开，`model: "opus"`。对照 spec、本文件和 `docs/behavior/` 里涉及的那几份审核改动，运行 typecheck、lint、test；涉及 CLI 的步骤实际运行验证。不改代码。
- 复核 agent：另开，模型同 QA，不是 dev、QA，也不是主会话。QA 那一轮之后 dev 做的小修改由它确认：只核列出来的那几处，读改动、跑 typecheck、lint、test，看得见的改动在真实浏览器里对着改的地方看一眼；不重做整轮验收，不改代码，结论接着写在 `qa-report.md` 末尾。
- 网页面板（`src/web/`）和组件库的展示页（`packages/ui/showcase/`）的 dev、QA 与复核用 `model: "sonnet"`（用户定的）。一步同时改服务端和网页时，按主要的那部分选模型，或分给两个 dev。
- 网页的 QA：
  - 用真实浏览器验收，脚本不进仓库；测法和踩过的坑见 `.handoff/webui-demo/v5/` 下的报告与 `tools/`。
  - 用户平时用 125% 缩放：以真实缩放 125% 为主验收，100% 也看，110% 只看黑边和残留。形变要测能否中途反向、有没有残留。
  - 按步骤的性质定验多深：搬代码、样子不变的步骤，跑检查、和改之前逐像素比、简单点一遍功能；新组件在展示页看样子和键盘；逐帧查闪烁只在用户报了问题、或动画是这一步的主体时做。
  - 不做全量的性能测试，除非用户要求。
- 测试一律在前台跑：agent 用后台命令跑测试时，结束了也不会叫醒它。

每步流程：

1. 主会话写 `.handoff/<目录>/step-N/spec.md`（各轮的目录见「现状」那张表，新的一轮另取一个）：目标、范围、验收标准、不做的事。
2. dev 实现，回报写在同目录 `dev-report.md`。
3. QA 审核一轮，结论写在同目录 `qa-report.md`。有必须改的才打回 dev；不挡路的建议记进 `.handoff/ui-fixes/notes-for-later.md`，不为它再开一轮。dev 改完以后，小的修改交给复核 agent 确认，改动大或有风险时才让 QA 复验。
4. 主会话读改动，向用户讲解：做了什么、为什么这样设计、代码从哪里读起。
5. 用户确认后，主会话提交。网页面板和组件库里不改样子的步骤（搬代码），QA 通过后主会话直接提交，事后向用户汇报，标题不合适再改。

- 新的样子先给用户看：新的外观、动画先在展示页或 demo 里做出来，用户定了再做正式的验收，不验收还会被推翻的东西。
- 接力：QA 验上一步时，dev 可以先开工下一步，前提是两步改的文件不重叠；这时两个 agent 的无头浏览器合计仍不超过 8 个。
- dev、QA、复核各一个，跨步骤用 SendMessage 续用；用户要求时新开。
- 纯文档步骤由主会话完成，用户直接审阅。
- 允许实际调用模型验证，每步少量调用。key 只在 `.env`，不得写进代码、日志、报告或对话。fetch 的验收允许少量访问外网的公开网页。
- 用户的人设文件只供程序读取，agent 不读其内容；查看请求时过滤 system。agent 不读用户真实的 `data/requests.db`（里面有人设全文与完整对话），只用测试数据和自己 scratchpad 里副本产生的记录，查看时同样过滤 system。
- 测试产生的日志行用 `truncate -s` 原地截断（测试前记下字节数），不得移动、删除或替换 `logs/luoli.log`：正在运行的会话会继续写旧文件。

## 文案

界面上的字、发给模型的字（工具和参数的说明、工具的结果、事件的正文、报错、洛璃读的文档）的写法是用户定的（2026-11 在 `.grill/copy-edit/` 逐条改过一轮）。新写的照这个来：

- 准确、不啰嗦、写明要点、语义清晰。用书面的说法：「此工具用于…」「未填写时…」「默认为…」「尚未」「自 … 起」「仅」「须」，不用「用它」「不写」「还没」「从 … 起」「只」「要」这样的口语。模型用不上的解释不写。
- 用词：监听（不写监视、盯）、触发（不写到点）、执行（引擎照描述请求一次；不写查）、执行失败（不写查不到）、创建和修改（不写建、改）、测试（不写试跑）、填写、未填写、可选（不写写、不写、可以不写）、引擎（监听那一套；不写程序）、核心服务（不写洛璃服务）、未安装（不写没装上）、比较方式、任务内容、由 … 创建。
- 同一件事只用一个说法；面板和模型都看得到的字（周期的说法、条件写成的人话、监听对象等几项）只写一处、两边共用。
- 这只管给人和模型看的字。本文件、ADR、`CONTEXT.md`、`docs/behavior/`、代码注释、回报仍用大白话；只有「监听」这个叫法各处都一样（以前叫监视，`.grill/`、`.handoff/` 里旧的记录还是旧叫法）。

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
