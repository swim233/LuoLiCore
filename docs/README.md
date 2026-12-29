# LuoLiCore 文档导航

仓库文档采用高密度技术规格风格，仅记录架构边界、契约规则、关键阈值与非显然取舍；同一规则仅在一处定义，其余位置通过链接引用。

## 顶层文档

| 文档                                                   | 定位                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------ |
| [`../CLAUDE.md`](../CLAUDE.md)                         | 工程结构、依赖边界、测试约束、AI SDK v7 差异、开发与提交规范 |
| [`../CONTEXT.md`](../CONTEXT.md)                       | 核心领域术语表与禁用替代词                                   |
| [`non-goals.md`](non-goals.md)                         | 明确排除在范围之外的产品与架构红线                           |
| [`deploy.md`](deploy.md)                               | 单台云服务器部署指南（Caddy + systemd + 备份恢复）           |
| [`grill.md`](grill.md)                                 | 需求澄清阶段（Artifact 决策台）工作规范                      |
| [`../packages/ui/README.md`](../packages/ui/README.md) | `@luoli/ui` 组件库接入指南、导出入口与开发规范               |
| [`adr/README.md`](adr/README.md)                       | 架构决策记录（ADR）总索引，含现行与归档条目                  |

## 行为规格（`docs/behavior/`）

编写 spec、修改代码及审核变更前，须先查阅涉及模块的规格；行为变更须同步更新。

| 文档                                  | 覆盖范围                                                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [`core.md`](behavior/core.md)         | 会话与分段、摘要、送模型消息、多步循环、重试与故障转移、记账与请求记录、图片描述、Files API、概括与标题 |
| [`server.md`](behavior/server.md)     | 核心服务进程、HTTP 接口与 SSE 实时事件、登录鉴权、日志、数据库、定时任务与**发送文件**                  |
| [`settings.md`](behavior/settings.md) | 运行时设置与启动项、模型来源、插件凭据与设置项、在线搜索、日志查看器                                    |
| [`memory.md`](behavior/memory.md)     | 会话记忆与留底、合并往事、owner 合并记忆、**`/usage` 与切段时整理记忆**                                 |
| [`history.md`](behavior/history.md)   | 历史消息字面与语义双路检索、分段向量索引                                                                |
| [`worker.md`](behavior/worker.md)     | worker 分派、后台转入与一批汇报、中止与作废、文件交接                                                   |
| [`plugins.md`](behavior/plugins.md)   | cordis 插件宿主与扩展点、**外部服务、监听任务与引擎**、**高德地图**                                     |
| [`fetch.md`](behavior/fetch.md)       | 网页抓取、站点处理器、正文/整页模式与 `obscura` 浏览器渲染降级                                          |
| [`telegram.md`](behavior/telegram.md) | Telegram 前端、消息收发、富文本与退路、在路上的消息、指令与管理操作插件                                 |
| [`web.md`](behavior/web.md)           | 网页面板（桌面、全屏窗口、此刻、看图层与资料卡、日志）与**文案编辑器**                                  |
| [`ui-lib.md`](behavior/ui-lib.md)     | 组件库约束、展示页规范与 `@luoli/markdown` 解析规则                                                     |
| [`clients.md`](behavior/clients.md)   | **CLI 客户端**与**安卓 app**（架构、位置上报/现取、停留与主动提醒）                                     |
