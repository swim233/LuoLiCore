# 核心使用 SQLite 存储会话，消息以整条 JSON 持久化

> 状态：已生效

会话、消息、段与摘要均由核心统一存取，延续 ADR-0002 确立的边界：分段、压缩与摘要均与平台无关，CLI 与 Telegram 共用同一实现。前端仅提供数据库路径并传入不透明的平台标识符；平台自身状态（如订阅、加锁、去重等）不存入此库。存储层采用 Node 内置的 `node:sqlite`，以单文件 `data/luoli.db` 持久化，无外部依赖。

> 权威表结构与全部迁移步骤以 `src/core/storage/sqlite.ts` 为准。

## 表职责一览

| 表名                                               | 职责                                                          | 关键约束/索引                                       |
| -------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------- |
| `conversations`                                    | 会话元数据、`next_seq`、`shared_memory`                       | `(platform, platform_conversation_id)` 局部唯一     |
| `messages`                                         | 完整 `UIMessage` JSON 及查询冗余列                            | `(conversation_id, seq)` 唯一；平台消息 ID 局部唯一 |
| `segments`                                         | 起点、`start_reason`、标题快照、摘要、执行人、`session_id`    | `(conversation_id, start_seq)` 唯一                 |
| `model_calls`                                      | 单次模型调用的用量、耗时与结果（只追加）                      | 时间、`(conversation_id, started_at)`               |
| `model_call_sources` / `model_sources`             | 各模型来源的尝试明细与名称存档                                | `(call_id, position)` / `id`（`WITHOUT ROWID`）     |
| `tool_calls`                                       | 工具耗时、状态、输出长度与 `tool_call_id`（不存参数/结果）    | 时间、`(tool, started_at)`                          |
| `tasks`                                            | 定时与监听任务（`schedule` JSON）、状态、下次到点时间与 `ref` | `ref` 唯一；`(status, next_due_at)`、会话状态       |
| `memories`                                         | 常规记忆与往事（`digest`）、`shared` 与 `own_version`         | 独立与共享各自约束 `ref` 唯一与单条 `digest`        |
| `memory_backups`                                   | 更新或删除前的留底与来源（满 30 天清理）                      | 会话时间、全局时间                                  |
| `memory_merge_schedule`                            | 往事定时合并的上次运行时间                                    | 单行 `CHECK (id = 1)`                               |
| `memory_joins` / `*_conversations` / `*_originals` | 跨会话记忆合并批次、绑定会话及原样快照                        | `originals` 按 `join_id`、`ref`                     |
| `image_captions`                                   | 图片与贴纸描述缓存（按 SHA-256 跨会话共享）                   | `hash` 主键                                         |
| `file_uploads`                                     | Files API 句柄与过期时间                                      | `(account, hash)` 主键，不存明文 key                |
| `unanswered_events`                                | 须触发回复、尚未回复的事件及再次触发所需信息                  | `message_id` 主键（`WITHOUT ROWID`）                |

## 核心存储设计决策

- **JSON 正本 + 标量冗余列**：`messages.ui_message` 保存完整的 `UIMessage`，标量列仅作为索引查询副本，写入时同步更新，读取时以 JSON 为准；`tasks.schedule` 采用同样设计（监听任务 `monitor` 对核心不透明）。后续扩展字段时无需修改表结构。
- **WAL 与版本迁移**：数据库启用 WAL 模式，版本号存放于 `PRAGMA user_version`；函数式迁移与表变更在同一事务中执行，出错时整体回滚。时间戳统一采用 ISO UTC 格式（`schedule.time` 例外，采用本地墙上时间）。
- **多库与文件分离**：
  - 主库 `data/luoli.db` 存放长期业务数据。
  - 请求体原文体积庞大，因此独立存放在 `data/requests.db`（ADR-0008）。
  - 监听来源、动态与游标存放在服务侧的 `feeds.db`。
  - 图片原文件存放在 `data/files/<哈希>.<扩展名>`，消息内通过 `luoli-file:` 引用。
- **段、序号与事件**：回复开始时从 `next_seq` 预留序号（失败时留空，仅用于排序）。切段仅追加记录而不修改历史，待摘要完成后才插入新段；执行清空时若当前段为空，则原地覆写并重新生成 `session_id`。事件（ADR-0010）以 `user` 角色写入 `messages`，并以 `metadata.event` 标识类型，无需新建数据表；尚未回复的另记于 `unanswered_events`（ADR-0050）。
- **任务与记忆不变量**：核心仅负责存取，限额、调度与校验逻辑归核心服务负责。任务与记忆对外暴露 6 位小写十六进制 `ref`（避开留底与原样快照已占用的编号）。记忆合并与撤销均在单事务中执行，`own_version` 随记忆、留底与原样快照流转以支持撤销回退；留底与原样快照在满 30 天时一并清理。
- **统计与资产缓存**：`model_calls` 按整次调用记录一行（不存金额，查询示例见 `docs/queries/usage.sql`）；`tool_calls` 记录 `tool_call_id` 供面板精确关联。图片描述与 Files API 句柄按内容哈希跨会话共享（细节见 `docs/behavior/core.md`）。

## Considered Options

- **各前端自存消息**：会导致重复实现分段与摘要逻辑。
- **better-sqlite3 / PostgreSQL**：前者引入原生编译依赖；后者属于外部服务，单机常驻进程无需引入。
- **消息或任务时间全量拆列**：表结构变更频繁，难以容纳多形态数据与监听描述。
- **图片存库或仅存 Telegram file_id**：前者导致数据库体积膨胀；后者每次须重新下载且链接暴露 bot token。
- **仅存用户 id、展示时取最新昵称**：用户改名会改写整段历史，进而破坏前缀缓存。
- **用量/工具调用仅写日志或按请求建行**：日志会被轮转；失败请求无用量，按整次调用记一行更便于核算。

## Consequences

- 用户改名后在模型视角下可能呈现为两个发言人，须依赖标签内不变的 `uid` 进行区分。
- `data/` 目录不纳入版本控制，备份时须完整复制（包含 `luoli.db` 与 `files/`）。
