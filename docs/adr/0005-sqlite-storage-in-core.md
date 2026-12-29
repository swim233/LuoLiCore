# 核心使用 SQLite 存储会话，消息以整条 JSON 持久化

会话、消息、段与摘要均由核心统一存取，延续 ADR-0002 的边界划分：分段、压缩与摘要等逻辑与平台无关，CLI 与 Telegram 共用同一实现。前端仅提供数据库路径，并将平台标识符（群 id、消息 id）作为不透明的附加信息传入核心。前端自身的平台状态（Chat SDK 的订阅、加锁、去重等）不在此库存储。

存储层采用 Node 内置的 `node:sqlite`，单文件 `data/luoli.db`，不引入额外依赖。单机常驻进程场景下 SQLite 已满足需求。

```sql
CREATE TABLE conversations (
  id                       TEXT PRIMARY KEY,
  platform                 TEXT NOT NULL,              -- 'cli' | 'telegram'
  platform_conversation_id TEXT,                       -- 平台侧会话 ID（Telegram 的 chat id）；CLI 为空
  title                    TEXT,                       -- 群聊名称；私聊为对方显示名
  next_seq                 INTEGER NOT NULL DEFAULT 1, -- 下一条消息的序号；回复开始时预留
  created_at               TEXT NOT NULL,
  shared_memory            INTEGER NOT NULL DEFAULT 0 -- 表结构版本 13 加入（ADR-0042）：1 表示使用合并后的共享记忆副本，0 表示使用会话独立记忆
);
CREATE UNIQUE INDEX conversations_platform
  ON conversations(platform, platform_conversation_id) WHERE platform_conversation_id IS NOT NULL;

CREATE TABLE messages (
  id                  TEXT PRIMARY KEY,
  conversation_id     TEXT NOT NULL REFERENCES conversations(id),
  seq                 INTEGER NOT NULL,   -- 会话内的顺序
  role                TEXT NOT NULL,      -- 'user' | 'assistant'；事件也是 'user'
  author_id           TEXT,               -- 发言人 id；助手的消息、事件为空
  platform_message_id TEXT,               -- 平台侧消息 ID；消息编辑时用于定位原记录
  created_at          TEXT NOT NULL,      -- 消息本身的时间（用户消息取平台上的发送时间）
  ui_message          TEXT NOT NULL       -- 完整 UIMessage 的 JSON 序列化；上述标量列为其冗余副本，供索引查询使用
);
CREATE UNIQUE INDEX messages_order    ON messages(conversation_id, seq);
CREATE UNIQUE INDEX messages_platform ON messages(conversation_id, platform_message_id)
  WHERE platform_message_id IS NOT NULL;

CREATE TABLE segments (
  id                 TEXT PRIMARY KEY,
  conversation_id    TEXT NOT NULL REFERENCES conversations(id),
  start_seq          INTEGER NOT NULL,   -- 本段起始消息序号
  start_reason       TEXT NOT NULL,      -- 'first' | 'idle' | 'compress' | 'manual'（手动压缩）| 'clear'（清空）
  conversation_title TEXT,               -- 段开始时会话标题的快照；一段内不变
  prior_summary      TEXT,               -- 本段之前的滚动摘要；首段及清空后的段为空
  created_at         TEXT NOT NULL,
  started_by         TEXT,               -- 表结构版本 6 加入：手动压缩或清空操作的执行人显示名；其他原因及历史记录为空
  started_by_id      TEXT,               -- 表结构版本 6 加入：执行人 ID；平台未提供时为空
  session_id         TEXT                -- 表结构版本 10 加入：session id（UUID v4），写入该段时生成；迁移至版本 10 时为存量段补齐；由程序保证非空
);
CREATE UNIQUE INDEX segments_order ON segments(conversation_id, start_seq);

-- 表结构版本 2 加入
CREATE TABLE model_calls (
  id                INTEGER PRIMARY KEY,
  conversation_id   TEXT NOT NULL REFERENCES conversations(id),
  purpose           TEXT NOT NULL,     -- 'reply' | 'summary' | 'curate'（切段整理记忆，ADR-0026）| 'caption'（图片描述生成）
  summary_reason    TEXT,              -- 摘要与整理记忆原因：'idle' | 'compress' | 'manual'（手动压缩）；回复为空
  reply_id          TEXT,              -- 回复 ID：与写入历史的助手消息 ID 及日志 replyId 一致；整理记忆为该次整理 ID；摘要与图片描述为空
  model             TEXT NOT NULL,     -- 模型 id
  started_at        TEXT NOT NULL,     -- 开始时间（ISO，UTC，与其他表一致）
  duration_ms       INTEGER NOT NULL,  -- 调用总耗时（毫秒）
  first_output_ms   INTEGER,           -- 首段输出耗时（文本、推理或工具调用，毫秒）；无输出时为空
  attempts          INTEGER NOT NULL,  -- HTTP 请求次数：各步的请求，含重试与拒收图片后的恢复
  outcome           TEXT NOT NULL,     -- 'completed' | 'empty' | 'aborted' | 'cancelled' | 'failed'
  finish_reason     TEXT,              -- 最后一步的 'stop'、'length' 等；没有正常结束时为空
  input_tokens      INTEGER,           -- 以下四项 token 列均为各步累计值
  cache_read_tokens INTEGER,           -- 仅当服务端返回时记录
  output_tokens     INTEGER,           -- 输出 token（含推理 token）
  reasoning_tokens  INTEGER,           -- 仅当服务端返回时记录
  error             TEXT,              -- 失败时的错误类型与状态码，如 'APICallError 429'；不含正文
  steps             INTEGER,           -- 表结构版本 3 加入：执行步数；历史记录为空
  tool_calls        INTEGER            -- 表结构版本 3 加入：工具调用总次数；历史记录为空
);
CREATE INDEX model_calls_time         ON model_calls(started_at);
CREATE INDEX model_calls_conversation ON model_calls(conversation_id, started_at);

-- 表结构版本 15 加入：单次模型调用按尝试顺序记录的来源明细（未发生切换者亦记一行）；历史调用无此记录
CREATE TABLE model_call_sources (
  call_id           INTEGER NOT NULL REFERENCES model_calls(id),
  position          INTEGER NOT NULL,  -- 尝试序号，自 1 起始
  source_id         TEXT NOT NULL,     -- 模型来源 ID（非显示名称）
  model             TEXT NOT NULL,
  attempts          INTEGER NOT NULL,  -- 该来源上的 HTTP 请求次数；同一 call_id 之和等于 model_calls.attempts
  failure           TEXT,              -- 导致该来源判定的失败类别（如 'rate-limit'）；正常完成或中止为空
  input_tokens      INTEGER,           -- 四项 token 列含义同 model_calls；同一 call_id 之和等于对应主记录
  cache_read_tokens INTEGER,
  output_tokens     INTEGER,
  reasoning_tokens  INTEGER,
  PRIMARY KEY (call_id, position)
) WITHOUT ROWID;

-- 表结构版本 15 加入：模型来源名称存档（供统计展示）；已删除来源保留最后一次名称
CREATE TABLE model_sources (
  id   TEXT PRIMARY KEY,
  name TEXT NOT NULL
) WITHOUT ROWID;

-- 表结构版本 3 加入
CREATE TABLE tool_calls (
  id              INTEGER PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  reply_id        TEXT NOT NULL,     -- 所在回复的 id，与 model_calls.reply_id 相同
  tool            TEXT NOT NULL,     -- 工具名（若模型调用不存在的工具，则记录模型传入的名称）
  step            INTEGER NOT NULL,  -- 所属步骤序号，自 1 起始
  started_at      TEXT NOT NULL,     -- 开始时间（ISO，UTC）
  duration_ms     INTEGER NOT NULL,  -- 执行耗时（毫秒）；超时场景计至超时时刻
  outcome         TEXT NOT NULL,     -- 'completed' | 'failed' | 'timeout' | 'aborted'
  error           TEXT,              -- 失败时的错误类型，如 'InvalidToolInputError'；不含正文
  output_chars    INTEGER,           -- 工具结果序列化为文本后的字符数（含图片时仅计文本）；无结果时为空
  tool_call_id    TEXT               -- 表结构版本 4 加入：模型生成的调用 ID，与助手消息内工具调用 ID 一致；历史记录为空
);
CREATE INDEX tool_calls_time ON tool_calls(started_at);
CREATE INDEX tool_calls_tool ON tool_calls(tool, started_at);

-- 表结构版本 5 加入
CREATE TABLE tasks (
  id                         INTEGER PRIMARY KEY AUTOINCREMENT, -- 自增主键（不复用），仅用于内部关联（日志、面板接口、feeds.db）；面向模型暴露下方 ref
  conversation_id            TEXT NOT NULL REFERENCES conversations(id), -- 任务所属会话；到点时在此会话写入事件
  action                     TEXT NOT NULL,     -- 任务内容：创建任务时填写的描述
  schedule                   TEXT NOT NULL,     -- 触发计划（JSON 序列化），格式见下文
  source_author_id           TEXT,              -- 请求发起人 ID；平台未提供时为空
  source_author_name         TEXT NOT NULL,     -- 请求发起人当时的显示名
  source_message_id          TEXT NOT NULL,     -- 来源消息 ID（对应 messages.id）
  source_platform_message_id TEXT,              -- 来源消息的平台侧 ID（供到点回复引用）；无则为空
  status                     TEXT NOT NULL,     -- 'active' | 'done' | 'cancelled'
  next_due_at                TEXT,              -- 下次触发时间（ISO，UTC）；仅进行中任务非空
  last_due_at                TEXT,              -- 上次触发时间（ISO，UTC）；尚未触发时为空
  due_count                  INTEGER NOT NULL DEFAULT 0, -- 累计触发次数
  created_at                 TEXT NOT NULL,     -- 建立时间（ISO，UTC）
  ended_at                   TEXT,              -- 完成或取消时间（ISO，UTC）；进行中为空
  ref                        TEXT,              -- 表结构版本 7 加入：对外编号（6 位小写十六进制，全局唯一）；由程序保证非空
  old_ref                    TEXT,              -- 表结构版本 7 加入：迁移至版本 7 前既有任务的旧编号（'t' + id）；新建任务为空
  source_plugin              TEXT               -- 表结构版本 9 加入（ADR-0030）：插件创建的任务记录插件名；其余为空
);
CREATE INDEX tasks_due          ON tasks(status, next_due_at); -- 检索待触发及最近到期任务
CREATE INDEX tasks_conversation ON tasks(conversation_id, status);
CREATE UNIQUE INDEX tasks_ref   ON tasks(ref);                 -- 表结构版本 7 加入

-- 表结构版本 7 加入
CREATE TABLE memories (
  id              INTEGER PRIMARY KEY,  -- 仅用于同时间戳场景下的写入排序，不对外暴露
  conversation_id TEXT NOT NULL REFERENCES conversations(id), -- 记忆所属会话；若为共享记忆副本，则记录创建时的来源会话
  ref             TEXT NOT NULL,        -- 对外编号（6 位小写十六进制，作用域内唯一）
  content         TEXT NOT NULL,        -- 内容
  created_at      TEXT NOT NULL,        -- 新增的时间（ISO，UTC）
  updated_at      TEXT NOT NULL,        -- 最后修改时间（ISO，UTC）
  created_by      TEXT NOT NULL,        -- 创建来源：'assistant'（助手）| 'panel'（面板）| 'curate'（切段整理，ADR-0026）| 'plugin:插件名'（ADR-0030）
  updated_by      TEXT NOT NULL,        -- 最后修改来源，取值同 created_by
  digest          INTEGER NOT NULL DEFAULT 0, -- 表结构版本 12 加入（ADR-0035）：1 表示往事，0 表示常规记忆
  shared          INTEGER NOT NULL DEFAULT 0, -- 表结构版本 13 加入（ADR-0042）：1 表示归属共享记忆副本，0 表示归属会话独立记忆
  own_version     TEXT                  -- 表结构版本 13 加入：共享记忆条目在创建会话以外被修改时，保存外部修改前的快照 JSON（内容、修改时间、修改来源）；其余为空
);
-- 会话独立记忆与共享记忆副本各自独立约束（编号唯一、往事至多一条）；版本 13 起拆分为以下索引（此前由 memories_ref 统一约束）
CREATE UNIQUE INDEX memories_ref           ON memories(conversation_id, ref) WHERE shared = 0;
CREATE UNIQUE INDEX memories_digest        ON memories(conversation_id) WHERE digest = 1 AND shared = 0;
CREATE UNIQUE INDEX memories_shared_ref    ON memories(ref) WHERE shared = 1;
CREATE UNIQUE INDEX memories_shared_digest ON memories(digest) WHERE digest = 1 AND shared = 1;

-- 表结构版本 7 加入
CREATE TABLE memory_backups (
  id              INTEGER PRIMARY KEY AUTOINCREMENT, -- 自增主键（不复用），面板据此定位并恢复
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  kind            TEXT NOT NULL,        -- 'delete'（删除前快照）| 'update'（更新前快照）
  ref             TEXT NOT NULL,        -- 对应记忆的对外编号
  content         TEXT NOT NULL,        -- 以下五列为变更前快照，恢复时按此回写
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  created_by      TEXT NOT NULL,
  updated_by      TEXT NOT NULL,
  changed_at      TEXT NOT NULL,        -- 变更时间（ISO，UTC）；据此清理超过 30 天的记录
  changed_by      TEXT NOT NULL DEFAULT 'assistant', -- 表结构版本 8 加入（ADR-0026）：操作来源，'assistant' | 'curate'；历史记录均为 'assistant'
  digest          INTEGER NOT NULL DEFAULT 0, -- 表结构版本 12 加入：1 表示往事的留底记录
  join_id         INTEGER,              -- 表结构版本 13 加入（ADR-0042）：共享记忆留底关联的合并批次 ID（引入或记录时最近一次合并）；会话独立留底为空
  own_version     TEXT                  -- 表结构版本 13 加入：含义同 memories.own_version
);
CREATE INDEX memory_backups_conversation ON memory_backups(conversation_id, changed_at);
CREATE INDEX memory_backups_time         ON memory_backups(changed_at);

-- 表结构版本 12 加入：单行状态表
CREATE TABLE memory_merge_schedule (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  last_run_at TEXT NOT NULL             -- 最近一次定时合并往事的开始时间（ISO，UTC）
);

-- 表结构版本 13 加入（ADR-0042）：跨会话记忆合并批次记录（撤销后仍保留记录）
CREATE TABLE memory_joins (
  id             INTEGER PRIMARY KEY AUTOINCREMENT, -- 自增主键（不复用），最大值为最近一次合并
  joined_at      TEXT NOT NULL,         -- 合并执行时间（ISO，UTC）
  joined_by      TEXT NOT NULL,         -- 'auto'（核心服务自动触发）| 'panel'（面板手动触发）
  owner          TEXT,                  -- 合并时的 owner 用户 ID；未配置时为空
  existing       INTEGER NOT NULL,      -- 合并前共享副本中的既有条数（以下三项均统计合并时刻的常规记忆）
  duplicates     INTEGER NOT NULL,      -- 因内容完全相同而去重的条数
  total          INTEGER NOT NULL,      -- 合并后的总条数
  has_originals  INTEGER NOT NULL DEFAULT 1, -- 合并前快照是否保留；清理后置 0，此后不可撤销
  tidied_at      TEXT,                  -- 合并后去重整理完成时间
  tidy_attempts  INTEGER NOT NULL DEFAULT 0, -- 去重整理累计尝试次数
  undone_at      TEXT                   -- 撤销时间；未撤销时为空
);
-- 记录每次合并时绑定共享记忆副本的会话
CREATE TABLE memory_join_conversations (
  join_id         INTEGER NOT NULL REFERENCES memory_joins(id),
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  joined          INTEGER NOT NULL,     -- 1 表示本批次新加入，0 表示此前已在使用
  memories        INTEGER NOT NULL,     -- 本批次新加入会话在合并时刻的常规记忆条数
  PRIMARY KEY (join_id, conversation_id)
);
-- 合并前保存的原始记忆快照（含新加入会话与共享副本，各列同 memories），撤销时据此恢复
CREATE TABLE memory_join_originals (
  id              INTEGER PRIMARY KEY,
  join_id         INTEGER NOT NULL REFERENCES memory_joins(id),
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  ref             TEXT NOT NULL,
  content         TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  created_by      TEXT NOT NULL,
  updated_by      TEXT NOT NULL,
  digest          INTEGER NOT NULL,
  shared          INTEGER NOT NULL,
  own_version     TEXT
);
CREATE INDEX memory_join_originals_join ON memory_join_originals(join_id);
CREATE INDEX memory_join_originals_ref  ON memory_join_originals(ref);

-- 表结构版本 11 加入
CREATE TABLE image_captions (
  hash       TEXT PRIMARY KEY,  -- 图片内容 SHA-256（64 位小写十六进制，同文件存储去扩展名后的文件名）
  kind       TEXT NOT NULL,     -- 'image'（图片/照片）| 'sticker'（贴纸），首次写入后不再变更
  status     TEXT NOT NULL,     -- 'done'（已完成）| 'pending'（失败未满 3 次）| 'failed'（生成失败）| 'unreadable'（无法读取）
  text       TEXT,              -- 图片描述正文（已去除首尾空白）；仅已完成状态非空
  failures   INTEGER NOT NULL,  -- 连续失败次数（拒收不计入）；成功后归零
  model      TEXT,              -- 最近一次生成所使用的模型 ID
  updated_at TEXT NOT NULL      -- 最近一次写入完成时间（ISO，UTC）
);
CREATE TABLE file_uploads (
  account    TEXT NOT NULL,     -- 账号哈希：接口地址与 API key 的 SHA-256（不存储明文 key）
  hash       TEXT NOT NULL,     -- 图片内容 SHA-256，含义同 image_captions
  file_id    TEXT NOT NULL,     -- 模型服务 Files API 返回的文件 ID
  expires_at TEXT NOT NULL,     -- 过期时间（ISO，UTC）：上传开始时间叠加保留时长
  PRIMARY KEY (account, hash)
);
```

- **消息存储**：每条消息占一行，完整的 `UIMessage` 序列化后存入 `ui_message`（ADR-0001）。用于查询的若干列为冗余副本，写入时同步更新，读取以 JSON 为准。后续扩展工具调用或图片字段时无需变更表结构。
- **段与滚动摘要**：段为连续的序号区间，自本段 `start_seq` 起至下一段 `start_seq` 之前。切段仅插入新行，不修改历史消息。滚动摘要存入下一段的 `prior_summary`，因其随下一段一并发送给模型；摘要生成完成前不插入新段，中途崩溃仅需下次重试。
  - **执行人记录**：手动压缩与清空产生的段（ADR-0011）记录执行人——显示名为当时快照（与消息中的显示名一致）；平台提供不变 id 时一并保存。
  - **空段覆写例外**：清空时若当前段尚无消息（例如空闲切段后尚无人发言），直接将该行更新为清空段，清除摘要，将时间戳与标题快照更新为清空时刻并重新生成 session id，不另行插入新段。该 `UPDATE` 仅在目标行仍为当前段且无消息时生效。
  - **session id**（版本 10）：发给模型的请求携带该标识以表明属于同一段对话（见 `docs/behavior/core.md`），由存储层生成。升级至版本 10 时为既有各段补全，同时为尚无任何段的会话（第 2 步创建）补写首段（`start_seq` 为 1，标题取当前会话标题，时间取会话创建时间）；该迁移通过函数执行。此后保证每个会话至少存在一段，读段不触发写库，若无段则视为异常。
- **序号预留**：回复开始生成时从 `next_seq` 预留序号，确保该回复位于其可见的最后一条消息之后。若回复失败或无输出，对应序号留空，序号仅用于排序。
- **文件存储**：图片存储为 `data/files/<内容哈希>.<扩展名>`，消息内以 `luoli-file:` 开头的引用地址占位，发起请求时替换为图片数据；相同内容仅存一份。不单独建立文件表或成员表，发言人名称随各条消息保存快照。
- **模型调用记录**：每次模型调用占一行（包括回复与摘要），期间所有重试合并统计，成功、失败与中止均记录。表内只追加不修改，用于统计 token、缓存命中率与失败率；不存储金额，费用核算时按当时单价现算。正常完成回复的用量仍同步保存于助手消息中。常用查询见 `docs/queries/usage.sql`。
- **工具调用记录**：每次工具调用占一行（ADR-0006），归属于所在回复，用于统计各工具的调用频次、失败与超时率、耗时及结果长度（据此调整历史呈现策略）。模型传错参数或调用不存在的工具亦记录一行（`outcome` 为 `failed`）。表内不存储参数与结果——其属于对话内容，完整记录位于助手消息中。调用 id 非对话内容，记录该字段供面板将耗时精确关联至消息内的对应调用；历史旧行缺失该字段时，仅能按步数、工具名及先后顺序匹配，同一时刻发起的同名调用可能出现错位。
- **事件存储**：事件（ADR-0010）按用户消息写入 `messages` 表，`author_id` 与 `platform_message_id` 置空，`ui_message` 的 `metadata` 携带 `event`（含类型与任务 id）。不另建表，与普通消息统一排序、分段与入摘要。计算未读数等需排除事件的场景按 `ui_message` 中的 `metadata.event` 过滤；因仅在统计已读位置后的少量消息时触发，无需为此冗余列或升级表结构。
- **任务存储**：每个任务占一行（ADR-0010），核心仅负责存取，不参与调度、限额与平台校验及下次到点计算，上述职责均归属核心服务。已取消或已完成的任务不删除。
  - **`schedule` 字段**：整条存储为 JSON，与消息表做法一致。涵盖多种时间形态：一次性 `{ kind: 'once', at }`，周期性 `daily`、`weekdays`、`weekly`（附加 `weekday`，1 为周一、7 为周日）、`monthly`（附加 `day`，1–31），均带 `time`（`HH:mm`，按服务器时区）及可选截止时刻 `until`。SQL 层不按其中任何字段筛选，仅核心服务计算下次到点时解析。第八阶段引入的监听任务（ADR-0014）采用新 `kind`：`{ kind: 'monitor', monitor }`，`monitor` 为助手生成的描述 JSON（含间隔、条件、处理方式等），核心视其为不透明数据，校验由核心服务负责，因此未新增迁移。监听任务无 `next_due_at`，定时器不扫描之；`last_due_at` 与 `due_count` 照常维护。来源、动态及各监听任务的游标均存于核心服务的 `feeds.db`。
  - **索引列拆分**：需查询或频繁更新的字段拆分为独立列（状态、下次到点、上次到点、到点次数、结束时间）。定时器仅按「进行中 + 下次到点」查询（`tasks_due`），面板与工具按会话查询。
  - **来源信息**：记录创建任务那次回复的触发者（发言人 id、显示名快照、核心消息 id 与平台消息 id）。插件通过 `ctx.tasks` 创建的任务（ADR-0030，版本 9）无对应触发消息，此时发言人显示名记为插件名、消息 id 置空字符串（该两列为 `NOT NULL`，不为之修改表结构），并单独在 `source_plugin` 中记录插件名。
  - **时间格式**：所有时间戳均为 ISO UTC 格式，写入时统一使用 `toISOString` 输出（含 `schedule` 内的 `at` 与 `until`），避免字符串比较出错。`schedule` 内的 `time` 为本地墙上时间，不做换算。
  - **编号**（ADR-0019，版本 7）：新建时由存储层随机生成，发生碰撞则重试，并由唯一索引保障。升级至版本 7 时为所有既有任务（不论状态）生成编号，同时于 `old_ref` 记录原编号；该迁移为函数形式，与其他迁移步骤同处一个事务内，出错则整体回滚。整数 `id` 仍作为主键供日志、面板接口及 `feeds.db` 内部使用。
- **记忆存储**：每条记忆占一行（ADR-0019），核心仅负责存取，不校验条数上限、内容长度或重复性，相关业务规则由核心服务维护。
  - **编号唯一性**：单会话内编号唯一，生成时避开现有记忆及留底中的编号（恢复被删记忆须复用原编号，故留底亦占用编号）。经面板删除且留底过期后的编号理论上可能被复用，碰撞概率约为一千六百余万分之一。
  - **删除语义**：删除为物理删除；批量删除具有原子性（任一编号不存在则全部不删）。
  - **留底与恢复**：更新或删除时可要求在同一事务内写入变更前的留底快照（核心服务仅在助手自行操作或切段整理记忆操作时开启，并记录操作来源，ADR-0026）。恢复留底亦为单事务：被删记忆按原样放回，被改记忆还原内容，成功后删除该条留底；若目标记忆已不存在或编号被占用，则拒绝恢复且不做任何变更。清空操作与面板撤销均不产生留底。
  - **合并记忆**（ADR-0042，版本 13）：合并与撤销各为单个事务。
    - 会话归属由 `conversations.shared_memory` 决定；按会话存取时先读取该标记，调用方无需感知。纳入合并的会话范围由核心服务决定，核心在事务内向其查询，不直接判断平台类型。
    - 以「会话 + 编号」标识同一条记忆，通常仅存于其中一份。撤销时依据是否不存在于原样中识别合并后新增的记忆，因此新编号生成须避开原样集合；合并时若发生编号冲突则先更换编号再保存原样，关联留底与既往原样一并同步更新。
    - 撤销时，若合并后新增的记忆曾在其他会话被修改，则恢复为首次跨会话修改前的版本。该版本（`own_version`）随记忆本身及留底、原样、面板撤销恢复的数据一并流转，不单独清理，随对应记忆或留底消失而销毁——即便首次合并满 30 天后再次合并并撤销仍可使用。
    - 原样表不保存留底；留底恢复一次即删除，撤销时通过 `join_id` 识别并仅归还本次合并带入的留底。
    - 原样与留底同步清理：已撤销的以及满 30 天的。
- **图片的描述**（版本 11）：每张图片占一行，以内容哈希为主键，不区分会话（同一张图片在所有会话间共享同一描述）。尚未生成描述的图片无对应行；生成描述的模型调用记于请求该图的会话下（`model_calls.purpose = 'caption'`）。核心仅负责存取，生成时机与策略由核心的描述队列决定（见 `docs/behavior/core.md`）。消息中哪些图片属于贴纸、对应 emoji 及动态/视频贴纸的原文件位置记录于 `ui_message.metadata`，不另设列。
- **Files API 上传记录**（版本 11，与图片的描述同一迁移）：按账号与内容哈希合为主键，不区分会话（同一张图片随处复用同一文件 id）。核心仅负责存取，上传与失效清理时机由核心控制（见 `docs/behavior/core.md`「通过 Files API 发送图片」）。
- **其他约定**：原文永久保留。启用 WAL 模式，表结构版本号存于 `PRAGMA user_version`。每次发给模型的请求原文不存于本库，而独立存储于 `data/requests.db`（ADR-0008）。

## Considered Options

- **各前端自行存储消息，核心仅接收拼装后的历史**：导致每个前端均需重复实现分段与摘要逻辑。
- **better-sqlite3**：虽更为成熟，但需引入额外依赖并依赖原生模块编译。
- **PostgreSQL**：属于外部服务依赖，仅在多实例部署时有引入必要。
- **将消息完全拆解为表与列**：消息结构变更即需调整表结构。
- **将图片存入数据库，或仅记录 Telegram 文件 id**：前者造成数据库体积膨胀；后者每次请求均需重新下载，且下载地址包含 bot token，不宜直接交由模型服务访问。
- **消息仅存用户 id、展示时取最新昵称**：用户改名将改写整段历史，导致前缀缓存失效。
- **用量仅记录于日志或消息 `metadata`**：日志会被轮转清理且不便统计；仅存于消息 `metadata` 则摘要及失败调用无处安放。
- **模型调用按 HTTP 请求或按步建行**：失败的 HTTP 请求服务端通常不返回用量，细节已存在于请求记录中；按整次模型调用一行便于直观核算费用。
- **工具调用仅写日志不建表**：日志易被清理，不利于统计各工具的成功率与耗时。
- **将任务时间拆解为独立列（类型、时刻、星期几、日期、截止等）**：每新增一种时间形状即需扩列，且无法容纳监听任务描述。
- **任务全量存 JSON、查询列存副本**：状态与下次到点等高频更新字段需连同 JSON 一并同步修改，维护繁琐。

## Consequences

- 用户改名后在模型视角可能呈现为两个发言人，须依赖标签中保持不变的 `uid` 进行区分。
- 整个 `data/` 目录不纳入版本控制，备份时须一并复制。
