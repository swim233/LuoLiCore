# 架构决策记录（ADR）索引

本目录索引全部 **50 份 ADR（`0001`–`0051`，`0029` 为空号）**：25 份核心架构 ADR 经精简保留于本目录，25 份迭代与局部 ADR 已并入现行 `docs/behavior/*.md`。现行规范以 `docs/behavior/` 及源码为准。

## 保留的核心架构 ADR（25 份）

| 编号                                                   | 标题                             | 状态                                 | 核心结论                                       |
| ------------------------------------------------------ | -------------------------------- | ------------------------------------ | ---------------------------------------------- |
| [0001](0001-uimessage-as-canonical-message.md)         | 会话历史以 UIMessage 为正本      | 已生效                               | 存 `UIMessage`，调用前转 `ModelMessage`。      |
| [0002](0002-core-owns-conversation.md)                 | 核心持有会话，前端不持有历史     | 已生效                               | 核心集中提供记录/回复接口。                    |
| [0003](0003-chat-sdk-for-platforms.md)                 | 平台前端使用 Chat SDK            | 已生效                               | 复用 Chat SDK，禁用其线程历史。                |
| [0004](0004-segmented-context-with-rolling-summary.md) | 按段拼接上下文与滚动摘要         | 已生效                               | 固定前缀保缓存，切段滚动摘要。                 |
| [0005](0005-sqlite-storage-in-core.md)                 | 核心 SQLite 存储与整条 JSON      | 已生效                               | 集中存储会话/段/消息，平台标识透传。           |
| [0007](0007-fetch-tool.md)                             | fetch 工具群聊收窄               | 已生效                               | 抓网页转 Markdown，防内网校验。                |
| [0008](0008-request-log.md)                            | 模型请求原样独立留存             | 已生效                               | 脱敏存 `requests.db` 供追溯统计。              |
| [0009](0009-luoli-service.md)                          | 核心服务单常驻进程               | 已生效                               | 统一托管核心、Telegram 与网页。                |
| [0010](0010-tasks-and-events.md)                       | 任务到点写入会话事件触发         | 已生效                               | 复用既有对话触发链路。                         |
| [0012](0012-telegram-rich-messages.md)                 | Telegram 富文本与 Markdown 解析  | 已生效                               | 统一解析并经 `sendRichMessage` 发送。          |
| [0013](0013-ui-component-library.md)                   | 组件库 `@luoli/ui` 源码包        | 已生效（外观部分由 `ADR-0051` 取代） | 通用组件抽离，桌面外壳留面板。                 |
| [0014](0014-services-and-monitors.md)                  | 声明式监听与插件服务文档         | 已生效（部分由 `ADR-0030` 取代）     | 只读服务与双层文档，引擎轮询存 `feeds.db`。    |
| [0019](0019-conversation-memory.md)                    | 会话记忆与随机编号机制           | 已生效                               | 末尾注入 + 三层防滥用，`#`+6 位 hex。          |
| [0025](0025-browser-rendering.md)                      | 本机浏览器渲染与隔离沙箱         | 已生效                               | 三级抓取，`bwrap`+`slirp4netns` 隔离。         |
| [0030](0030-plugins-on-cordis.md)                      | 插件迁移至 cordis 动态注册       | 已生效（替代 `0006`、`0014` 旧清单） | cordis `4.0.0-rc.15`，双源发现与热重载。       |
| [0033](0033-image-captions-and-files-api.md)           | 历史图片文字描述与 Files API     | 已生效                               | 按哈希独立生成描述并替换；可选 Files API。     |
| [0034](0034-login-and-public-deployment.md)            | 登录鉴权与公网部署               | 已生效                               | 单账号全量鉴权、限速、seccomp 与 Caddy。       |
| [0036](0036-history-search.md)                         | 历史消息字面与语义检索           | 已生效                               | `search.db` 双路不融合，引文边界标注。         |
| [0041](0041-android-app.md)                            | 安卓原生客户端与位置隐私         | 已生效                               | Kotlin/Compose；位置仅限 owner 会话。          |
| [0044](0044-workers.md)                                | 高开销工作委派 worker            | 已生效                               | 隔离执行，等 60s 转后台，存 `workers.db`。     |
| [0047](0047-several-model-sources.md)                  | 多模型来源故障自动切换           | 已生效                               | OpenAI 兼容、5 分钟熔断与同主机跳转。          |
| [0048](0048-telegram-operations.md)                    | Telegram 管理仅限 owner 确认     | 已生效                               | owner 强拦截，按钮确认异步执行。               |
| [0049](0049-components-and-event-bus.md)               | 核心服务组件装配与事件总线       | 已确认，分步实施                     | 底座不引用组件；旁路通知经总线，主线直调。     |
| [0050](0050-conditions-and-event-entry.md)             | 外部变化按条件分档与统一事件入口 | 已确认，尚未实施                     | 四档处理方式；持续判断归程序，模糊判断归助手。 |
| [0051](0051-web-panel-in-app-style.md)                 | 网页面板按安卓客户端风格重写     | 已生效                               | 固定三列，卡片展开为整页；停稳后文字清晰优先。 |

## 已归档的迭代与局部 ADR（25 份）

> 完整历史原文保留于 Git 历史；`0029` 为空号。下表目标文件均位于 `docs/behavior/`。

| 编号 | 原主题                                 | 现行去向                                            |
| ---- | -------------------------------------- | --------------------------------------------------- |
| 0006 | 工具作为仓库内代码模块，清单装配       | 被 `ADR-0030` 替代；见 `plugins.md`                 |
| 0011 | 指令由入口识别，核心提供压缩与清空     | `core.md`、`telegram.md`、`clients.md`              |
| 0015 | 监听「条件成立」规则与截止日期         | `plugins.md`                                        |
| 0016 | 面板修改配置（覆盖环境变量）           | `settings.md`                                       |
| 0017 | 组件库展示页改版                       | `ui-lib.md`；外观部分已由 `ADR-0051` 取代           |
| 0018 | 面板卡片改版（配色与双形态）           | `web.md`；外观部分已由 `ADR-0051` 取代              |
| 0020 | 转发加评论合并、标签与回复排版         | `telegram.md`、`core.md`                            |
| 0021 | 待办清理；时间带星期、用户名与频道代发 | `telegram.md`、`core.md`                            |
| 0022 | Telegram 压缩与清空回执体积变化        | `telegram.md`                                       |
| 0023 | 工具与服务面板配置、凭据与在线搜索     | `settings.md`、`plugins.md`                         |
| 0024 | 助手发送文件（转发与生成文本文件）     | `server.md`、`telegram.md`                          |
| 0026 | Telegram `/usage` 与切段整理记忆       | `memory.md`、`telegram.md`                          |
| 0027 | 面板体验与视觉重构（霓虹与三栏）       | `web.md`、`ui-lib.md`；外观部分已由 `ADR-0051` 取代 |
| 0028 | 桌面改版：合并会话与对话卡片           | `web.md`；外观部分已由 `ADR-0051` 取代              |
| 0031 | 今日概况入场与更新动效                 | `web.md`；外观部分已由 `ADR-0051` 取代              |
| 0032 | 取消悬停浮起与控件配色/触屏减负        | `web.md`；外观部分已由 `ADR-0051` 取代              |
| 0035 | 久远事件类记忆定期合并为往事           | `memory.md`                                         |
| 0037 | 查看大图与资料卡                       | `web.md`                                            |
| 0038 | 趋势图支持回复与 token 切换            | `web.md`                                            |
| 0039 | 「今日概况」更名「数据统计」与历史范围 | `web.md`                                            |
| 0040 | Telegram 操作类指令仅限 owner          | `telegram.md`（部分由 `ADR-0048` 演进）             |
| 0042 | owner 多会话合并记忆                   | `memory.md`                                         |
| 0043 | 记录白名单外私聊用户与 bot 所在群      | `server.md`、`telegram.md`                          |
| 0045 | 下载失败图片后台重试并回填             | `telegram.md`                                       |
| 0046 | 单条消息移出上下文（仅标记不删除）     | `core.md`、`telegram.md`                            |
