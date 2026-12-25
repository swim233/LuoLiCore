# 核心用 SQLite 存会话，消息以 JSON 存整条

会话、消息、段与摘要都由核心存取，延续 ADR-0002：分段、压缩、摘要这些逻辑与平台无关，CLI 与 Telegram 共用一份。前端只给出数据库路径，并把平台的 id（群 id、消息 id）作为不解读的附加信息交给核心。前端自己的平台状态（Chat SDK 的订阅、加锁、去重）不在这里。

存储用 Node 自带的 `node:sqlite`，单个文件 `data/luoli.db`，不加依赖。单机常驻进程，SQLite 足够。

```sql
CREATE TABLE conversations (
  id                       TEXT PRIMARY KEY,
  platform                 TEXT NOT NULL,              -- 'cli' | 'telegram'
  platform_conversation_id TEXT,                       -- 平台里的会话 id（Telegram 的 chat id）；CLI 为空
  title                    TEXT,                       -- 群名；私聊为对方名字
  next_seq                 INTEGER NOT NULL DEFAULT 1, -- 下一条消息的序号；回复开始时预留
  created_at               TEXT NOT NULL,
  shared_memory            INTEGER NOT NULL DEFAULT 0 -- 表结构版本 13 加入（ADR-0042）：1 是用合并后的那份记忆，0 是用自己的
);
CREATE UNIQUE INDEX conversations_platform
  ON conversations(platform, platform_conversation_id) WHERE platform_conversation_id IS NOT NULL;

CREATE TABLE messages (
  id                  TEXT PRIMARY KEY,
  conversation_id     TEXT NOT NULL REFERENCES conversations(id),
  seq                 INTEGER NOT NULL,   -- 会话内的顺序
  role                TEXT NOT NULL,      -- 'user' | 'assistant'；事件也是 'user'
  author_id           TEXT,               -- 发言人 id；助手的消息、事件为空
  platform_message_id TEXT,               -- 平台里的消息 id；编辑时靠它找到这条消息
  created_at          TEXT NOT NULL,      -- 消息本身的时间（用户消息取平台上的发送时间）
  ui_message          TEXT NOT NULL       -- 整条消息的 JSON；上面几列是它的副本，用于查询
);
CREATE UNIQUE INDEX messages_order    ON messages(conversation_id, seq);
CREATE UNIQUE INDEX messages_platform ON messages(conversation_id, platform_message_id)
  WHERE platform_message_id IS NOT NULL;

CREATE TABLE segments (
  id                 TEXT PRIMARY KEY,
  conversation_id    TEXT NOT NULL REFERENCES conversations(id),
  start_seq          INTEGER NOT NULL,   -- 本段从这个序号的消息开始
  start_reason       TEXT NOT NULL,      -- 'first' | 'idle' | 'compress' | 'manual'（手动压缩）| 'clear'（清空）
  conversation_title TEXT,               -- 段开始时会话标题的快照；一段内不变
  prior_summary      TEXT,               -- 本段开始之前全部内容的滚动摘要；第一段、清空的段为空
  created_at         TEXT NOT NULL,
  started_by         TEXT,               -- 表结构版本 6 加入：手动压缩、清空的执行人的显示名；其他原因的段、之前的行为空
  started_by_id      TEXT,               -- 表结构版本 6 加入：执行人的 id；平台不提供时为空
  session_id         TEXT                -- 表结构版本 10 加入：session id，UUID v4，写入这一段时生成；升到版本 10 时给已有的段各生成一个；每行都有，由程序保证
);
CREATE UNIQUE INDEX segments_order ON segments(conversation_id, start_seq);

-- 表结构版本 2 加入
CREATE TABLE model_calls (
  id                INTEGER PRIMARY KEY,
  conversation_id   TEXT NOT NULL REFERENCES conversations(id),
  purpose           TEXT NOT NULL,     -- 'reply' | 'summary' | 'curate'（切段时的整理记忆，ADR-0026）| 'caption'（写图片的描述）
  summary_reason    TEXT,              -- 摘要、整理记忆：'idle' | 'compress' | 'manual'（手动压缩）；回复为空
  reply_id          TEXT,              -- 回复 id：与写入历史的助手消息 id、日志里的 replyId 相同；整理记忆是这次整理的 id；摘要、描述图片为空
  model             TEXT NOT NULL,     -- 模型 id
  started_at        TEXT NOT NULL,     -- 开始时间（ISO，UTC，与其他表一致）
  duration_ms       INTEGER NOT NULL,  -- 从开始到结束
  first_output_ms   INTEGER,           -- 从开始到第一段输出（文字、推理或工具调用）；没有输出时为空
  attempts          INTEGER NOT NULL,  -- HTTP 请求次数：各步的请求，含重试与拒收图片后的恢复
  outcome           TEXT NOT NULL,     -- 'completed' | 'empty' | 'aborted' | 'cancelled' | 'failed'
  finish_reason     TEXT,              -- 最后一步的 'stop'、'length' 等；没有正常结束时为空
  input_tokens      INTEGER,           -- token 四列都是各步之和
  cache_read_tokens INTEGER,           -- 服务端报了才有
  output_tokens     INTEGER,           -- 含推理
  reasoning_tokens  INTEGER,           -- 服务端报了才有
  error             TEXT,              -- 失败时的错误类型与状态码，如 'APICallError 429'；不含正文
  steps             INTEGER,           -- 表结构版本 3 加入：步数；之前的行为空
  tool_calls        INTEGER            -- 表结构版本 3 加入：工具调用次数；之前的行为空
);
CREATE INDEX model_calls_time         ON model_calls(started_at);
CREATE INDEX model_calls_conversation ON model_calls(conversation_id, started_at);

-- 表结构版本 15 加入：一次模型调用请求过的各家来源，照先后；没有换过的也有一行。之前的调用没有
CREATE TABLE model_call_sources (
  call_id           INTEGER NOT NULL REFERENCES model_calls(id),
  position          INTEGER NOT NULL,  -- 从 1 数
  source_id         TEXT NOT NULL,     -- 来源的 id，不是名称
  model             TEXT NOT NULL,
  attempts          INTEGER NOT NULL,  -- 在这一家请求了几次，各行加起来等于 model_calls 的 attempts
  failure           TEXT,              -- 算这一家失败的，是哪一种，如 'rate-limit'；正常完成、被中止的为空
  input_tokens      INTEGER,           -- token 四列同 model_calls，各行加起来等于那一行的
  cache_read_tokens INTEGER,
  output_tokens     INTEGER,
  reasoning_tokens  INTEGER,
  PRIMARY KEY (call_id, position)
) WITHOUT ROWID;

-- 表结构版本 15 加入：来源的名称，统计时用；删掉的来源留着最后的名称
CREATE TABLE model_sources (
  id   TEXT PRIMARY KEY,
  name TEXT NOT NULL
) WITHOUT ROWID;

-- 表结构版本 3 加入
CREATE TABLE tool_calls (
  id              INTEGER PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  reply_id        TEXT NOT NULL,     -- 所在回复的 id，与 model_calls.reply_id 相同
  tool            TEXT NOT NULL,     -- 工具名（模型调了不存在的工具时，是模型给的名字）
  step            INTEGER NOT NULL,  -- 第几步，从 1 开始
  started_at      TEXT NOT NULL,     -- 开始时间（ISO，UTC）
  duration_ms     INTEGER NOT NULL,  -- 超时时算到超时为止
  outcome         TEXT NOT NULL,     -- 'completed' | 'failed' | 'timeout' | 'aborted'
  error           TEXT,              -- 失败时的错误类型，如 'InvalidToolInputError'；不含正文
  output_chars    INTEGER,           -- 结果转成文字后的长度（带图片时只算文字部分）；没有结果时为空
  tool_call_id    TEXT               -- 表结构版本 4 加入：模型给的调用 id，与助手消息里工具调用的 id 相同；之前的行为空
);
CREATE INDEX tool_calls_time ON tool_calls(started_at);
CREATE INDEX tool_calls_tool ON tool_calls(tool, started_at);

-- 表结构版本 5 加入
CREATE TABLE tasks (
  id                         INTEGER PRIMARY KEY AUTOINCREMENT, -- 不重用；库里内部用（日志、面板的接口、feeds.db）。给模型看的是下面的 ref
  conversation_id            TEXT NOT NULL REFERENCES conversations(id), -- 任务所在的会话，到点时在这里开口
  action                     TEXT NOT NULL,     -- 做什么：洛璃建任务时写的一句话
  schedule                   TEXT NOT NULL,     -- 什么时候到点，整条 JSON，见下文
  source_author_id           TEXT,              -- 谁让建的：发言人 id；平台不提供时为空
  source_author_name         TEXT NOT NULL,     -- 谁让建的：发言人当时的显示名
  source_message_id          TEXT NOT NULL,     -- 来源消息：让建任务的那条消息在 messages 里的 id
  source_platform_message_id TEXT,              -- 来源消息在平台上的 id；到点的回复引用它；没有时为空
  status                     TEXT NOT NULL,     -- 'active' | 'done' | 'cancelled'
  next_due_at                TEXT,              -- 下次到点（ISO，UTC）；进行中的任务才有
  last_due_at                TEXT,              -- 上次到点（ISO，UTC）；还没到过点时为空
  due_count                  INTEGER NOT NULL DEFAULT 0, -- 到点了几次
  created_at                 TEXT NOT NULL,     -- 建立时间（ISO，UTC）
  ended_at                   TEXT,              -- 完成或取消的时间（ISO，UTC）；进行中为空
  ref                        TEXT,              -- 表结构版本 7 加入：编号，6 位小写十六进制，全库不重复；每行都有，由程序保证
  old_ref                    TEXT,              -- 表结构版本 7 加入：升到版本 7 时已有的任务原来的编号（'t' 加 id）；之后新建的为空
  source_plugin              TEXT               -- 表结构版本 9 加入（ADR-0030）：插件建的任务是插件名；别的为空
);
CREATE INDEX tasks_due          ON tasks(status, next_due_at); -- 要到点的、最近的到点
CREATE INDEX tasks_conversation ON tasks(conversation_id, status);
CREATE UNIQUE INDEX tasks_ref   ON tasks(ref);                 -- 表结构版本 7 加入

-- 表结构版本 7 加入
CREATE TABLE memories (
  id              INTEGER PRIMARY KEY,  -- 只用来排「同一时刻按写入的先后」，不出现在接口里
  conversation_id TEXT NOT NULL REFERENCES conversations(id), -- 记忆所属的会话；合并后的那份里的，是在哪个会话里新增的
  ref             TEXT NOT NULL,        -- 编号，6 位小写十六进制，会话之内不重复
  content         TEXT NOT NULL,        -- 内容
  created_at      TEXT NOT NULL,        -- 新增的时间（ISO，UTC）
  updated_at      TEXT NOT NULL,        -- 最后改动的时间（ISO，UTC）
  created_by      TEXT NOT NULL,        -- 是谁写的：'assistant'（洛璃）| 'panel'（面板）| 'curate'（切段时的整理，ADR-0026）| 'plugin:插件名'（ADR-0030）
  updated_by      TEXT NOT NULL,        -- 谁最后改的，取值同上
  digest          INTEGER NOT NULL DEFAULT 0, -- 表结构版本 12 加入（ADR-0035）：1 是往事，0 是普通的记忆
  shared          INTEGER NOT NULL DEFAULT 0, -- 表结构版本 13 加入（ADR-0042）：1 是合并后的那份里的，0 是会话自己的
  own_version     TEXT                  -- 表结构版本 13 加入：合并后的那份里、在新增它的会话以外动过时，别处动它之前的那一版，JSON（内容、改动的时间、谁改的）；别的为空
);
-- 会话自己的，和合并后的那份，各管各的：编号不重复，往事至多一条。版本 13 起分成两个；之前 memories_ref 管全部
CREATE UNIQUE INDEX memories_ref           ON memories(conversation_id, ref) WHERE shared = 0;
CREATE UNIQUE INDEX memories_digest        ON memories(conversation_id) WHERE digest = 1 AND shared = 0;
CREATE UNIQUE INDEX memories_shared_ref    ON memories(ref) WHERE shared = 1;
CREATE UNIQUE INDEX memories_shared_digest ON memories(digest) WHERE digest = 1 AND shared = 1;

-- 表结构版本 7 加入
CREATE TABLE memory_backups (
  id              INTEGER PRIMARY KEY AUTOINCREMENT, -- 不重用；面板按它恢复
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  kind            TEXT NOT NULL,        -- 'delete'（被删之前的样子）| 'update'（被更新之前的样子）
  ref             TEXT NOT NULL,        -- 那条记忆的编号
  content         TEXT NOT NULL,        -- 以下五项是动之前的样子，恢复时照它放回
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  created_by      TEXT NOT NULL,
  updated_by      TEXT NOT NULL,
  changed_at      TEXT NOT NULL,        -- 动的时间（ISO，UTC）；按它清掉满 30 天的
  changed_by      TEXT NOT NULL DEFAULT 'assistant', -- 表结构版本 8 加入（ADR-0026）：是谁动的，'assistant' | 'curate'；以前的行都是 'assistant'
  digest          INTEGER NOT NULL DEFAULT 0, -- 表结构版本 12 加入：1 是往事的
  join_id         INTEGER,              -- 表结构版本 13 加入（ADR-0042）：合并后的那份的留底，是哪一次合并带进来的，或者记下它时最近的一次；会话自己的为空
  own_version     TEXT                  -- 表结构版本 13 加入：同 memories 的
);
CREATE INDEX memory_backups_conversation ON memory_backups(conversation_id, changed_at);
CREATE INDEX memory_backups_time         ON memory_backups(changed_at);

-- 表结构版本 12 加入：只有一行
CREATE TABLE memory_merge_schedule (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  last_run_at TEXT NOT NULL             -- 上一次定时合并往事开始的时间（ISO，UTC）
);

-- 表结构版本 13 加入（ADR-0042）：几个会话的记忆合并成一份，一次一行，撤销了也留着
CREATE TABLE memory_joins (
  id             INTEGER PRIMARY KEY AUTOINCREMENT, -- 不重用；最近的一次最大
  joined_at      TEXT NOT NULL,         -- 合并的时间（ISO，UTC）
  joined_by      TEXT NOT NULL,         -- 'auto'（核心服务自动）| 'panel'（面板上点的）
  owner          TEXT,                  -- 当时的 owner（用户 id）；没有填写时为空
  existing       INTEGER NOT NULL,      -- 合并后的那份里原来已有几条；这三个数都是合并那一刻的，只数普通的记忆
  duplicates     INTEGER NOT NULL,      -- 内容相同、去掉了几条
  total          INTEGER NOT NULL,      -- 合并以后共几条
  has_originals  INTEGER NOT NULL DEFAULT 1, -- 原样还在不在；清掉以后是 0，不能再撤销
  tidied_at      TEXT,                  -- 合并以后整理重复的做完的时间
  tidy_attempts  INTEGER NOT NULL DEFAULT 0, -- 整理试过几次
  undone_at      TEXT                   -- 撤销的时间；没有撤销过时为空
);
-- 每次合并时在用合并后的那份的会话
CREATE TABLE memory_join_conversations (
  join_id         INTEGER NOT NULL REFERENCES memory_joins(id),
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  joined          INTEGER NOT NULL,     -- 1 是这一次加进来的，0 是之前就在用的
  memories        INTEGER NOT NULL,     -- 这一次加进来的，那一刻有几条普通的记忆
  PRIMARY KEY (join_id, conversation_id)
);
-- 每次合并之前另存的原样：加进来的会话的、合并后的那份的，一条一行，各列同 memories。撤销照它恢复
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
  hash       TEXT PRIMARY KEY,  -- 图的内容的 SHA-256（64 位小写十六进制），即文件存储里的文件名去掉扩展名
  kind       TEXT NOT NULL,     -- 'image'（照片和图片）| 'sticker'（贴纸）：第一次写时的，之后不改
  status     TEXT NOT NULL,     -- 'done'（写好了）| 'pending'（失败过，还不到 3 次）| 'failed'（写不出）| 'unreadable'（读不了）
  text       TEXT,              -- 描述，去掉了首尾空白；写好了的才有
  failures   INTEGER NOT NULL,  -- 连着失败了几次（拒收不算）；写好时清零
  model      TEXT,              -- 最后一次写用的模型 id
  updated_at TEXT NOT NULL      -- 最后一次写完的时间（ISO，UTC）
);
CREATE TABLE file_uploads (
  account    TEXT NOT NULL,     -- 账号：接口地址加 API key 的 SHA-256（不存 key）
  hash       TEXT NOT NULL,     -- 图的内容的 SHA-256，同 image_captions
  file_id    TEXT NOT NULL,     -- 模型服务的 Files API 给的文件 id
  expires_at TEXT NOT NULL,     -- 过期的时间（ISO，UTC）：开始上传时加上保留时间
  PRIMARY KEY (account, hash)
);
```

- 消息一条一行，整条 `UIMessage` 存在 `ui_message` 里（ADR-0001）。查询要用的几列是它的副本，写入时一起写，读取以 JSON 为准。消息结构以后加工具调用、图片，不用改表。
- 段是连续的序号区间，从本段的 `start_seq` 到下一段的 `start_seq` 之前。切段只插入一行，不改消息。滚动摘要存在下一段的 `prior_summary` 上，因为它是与下一段一起发给模型的。摘要写好之前不插入新段，中途崩溃只是下次重做。
  - 手动压缩、清空的段（ADR-0011）记下执行人：显示名是当时的快照，和消息里的名字一样；平台有不变的 id 时连同 id。
  - 唯一改写段的情况：清空时当前段还没有消息（如空闲切段之后还没人说话），把这一行改成清空的段，去掉摘要，时间和标题的快照改成清空这一刻的，session id 换新的，不另插一行。这是一条 UPDATE，条件是它仍是当前段、而且没有消息，不满足时不改。
  - session id（版本 10）：发给模型的请求带上它，标明属于同一段对话（见 `docs/behavior/core.md`）。由存储生成。升到版本 10 时给已有的段各生成一个，还给一段都没有的会话（第 2 步建的）写进第一段（从 1 开始，标题取那一刻的会话标题，时间取会话的建立时间）；这一步迁移是一个函数。之后每个会话都至少有一段，读段不写库，一段都没有时当作出错。
- 回复开始生成时从 `next_seq` 预留序号，所以回复排在它看到的最后一条消息之后。回复失败或没有输出时序号空着，序号只用于排序。
- 图片存为 `data/files/<内容哈希>.<扩展名>`，消息里以 `luoli-file:` 开头的地址引用，发请求时换成图片数据。同一张图只存一份。不建文件表、成员表：名字随每条消息存快照。
- 模型调用一次一行：一次回复或一次摘要，期间的重试都合在这一行，成功、失败、中止都记。只追加，用来统计 token、缓存命中与失败率；不记金额，要算钱时按当时的单价现算。正常完成的回复的用量仍随助手消息存一份。常用查询在 `docs/queries/usage.sql`。
- 工具调用一次一行（ADR-0006），挂在所在回复下，用来统计每个工具的次数、失败与超时、耗时，以及结果长度（据此调整历史呈现）。模型传错参数、调了不存在的工具也记一行（结果 `failed`）。不存参数和结果：它们是对话内容，完整的在助手消息里。调用 id 不是对话内容，记下它，面板才能把耗时对上消息里的那次调用；以前的行没有，只能按第几步、工具名和先后对，同一时刻开始的同名调用可能对反。
- 事件（ADR-0010）按用户消息存在 messages 里：`author_id`、`platform_message_id` 为空，`ui_message` 的 metadata 带 `event`（类型与任务 id）。不另建表，它和消息一起排序号、进段、进摘要。要把事件除开时（如未读数只算人发的），按 `ui_message` 里的 `metadata.event` 判断，不另存一列：只在数已读位置之后的几条时用到，不值得升表结构。
- 任务一个一行（ADR-0010），核心只存取：不调度、不检查限额与平台、不计算下次到点，这些在洛璃服务里。取消、完成的任务不删。
  - `schedule` 整条存 JSON，和消息的做法一样：时间有几种形状（一次性的 `{ kind: 'once', at }`；周期的 `daily`、`weekdays`、`weekly`（加 `weekday`，1 是周一，7 是周日）、`monthly`（加 `day`，1–31），都带 `time`（`HH:mm`，按服务器所在时区），可以带截止时刻 `until`），SQL 不按其中任何一项筛选，只有服务算下次到点时读它。第八阶段的监听任务（ADR-0014）是另一种 `kind`：`{ kind: 'monitor', monitor }`，`monitor` 是洛璃写的那份描述，整份放在这段 JSON 里（间隔、条件、处理方式都在里面），核心只当它是数据，校验在洛璃服务里。所以那一次没有加迁移。监听任务没有下次到点，`next_due_at` 为空，定时器取不到它；上次到点、到点次数照常记。来源、动态、每个监听任务看到了哪里不在这个库里，在洛璃服务的 `feeds.db`。
  - 要查的、会改的拆成列：状态、下次到点、上次到点、到点次数、结束时间。定时器只按「进行中 + 下次到点」查（`tasks_due`），面板与工具按会话查。
  - 来源是建任务那次回复的触发者：发言人的 id 与名字（快照，和消息里的名字一样）、核心的消息 id 与平台消息 id。插件经 `ctx.tasks` 建的（ADR-0030，版本 9）没有这样的消息：发言人的名字写插件名、消息 id 为空字符串（两列都是 NOT NULL，不为它改表），另在 `source_plugin` 记插件名。
  - 时间都是 ISO 的 UTC，写入时统一成 `toISOString` 的写法（含 `schedule` 里的 `at`、`until`）：到点按字符串比较，写法不一会比错。`schedule` 里的 `time` 是墙上时间，不换。
  - 编号（ADR-0019，版本 7）：新建时由存储随机生成，撞上已有的就重新生成，唯一索引兜底。升到版本 7 时给已有的每个任务（不管什么状态）各生成一个，并在 `old_ref` 记下它原来的写法；这一步迁移是一个函数，不是一句 SQL，和别的步一样在同一个事务里，中途出错整个不生效。整数 `id` 照旧是主键，日志、面板的接口、`feeds.db` 继续用它。
- 记忆一条一行（ADR-0019），核心只存取：不检查条数的上限、内容的长度、有没有重复的内容，这些规矩在洛璃服务里。
  - 编号在一个会话之内不重复：生成时避开这个会话现有的记忆和留底里的编号（恢复被删的记忆要拿回原来的编号，所以留底里的也占着）。面板里删掉的、留底过期以后的编号以后可能再被用到，一千六百多万分之几的事。
  - 删除是真删。删除几条是全有或全无：有一个编号不存在就什么都不删。
  - 留底：更新、删除时可以要求在同一个事务里把动之前的样子记一行（洛璃服务只在洛璃自己动、切段时的整理动的时候要求，留底记着是哪一种，ADR-0026）。恢复一条留底也是一个事务：被删的照原样放回，被改的把内容换回去，成功以后这一行留底删掉；那条记忆已经不在了、编号被占了时不能恢复，什么都不动。清空和「原样放回」（面板的撤销用）不产生留底。
  - 几个会话的记忆合并成一份（ADR-0042，版本 13）：合并、撤销各是一个事务。
    - 哪个会话用哪一份记在 `conversations.shared_memory`，按会话的存取先看它，调用的人不用知道。哪些会话该用由洛璃服务定，核心在事务里问它，核心不判断平台。
    - 「会话加编号」认是不是同一条，同一条通常只在一份里。撤销时凭它不在原样里认出哪些是合并以后新增的，所以新编号避开原样里的；合并时编号撞上的先换开再存原样，这一条的留底、以前存的原样一起换。
    - 撤销时新增的那几条，在别处动过的放回别处动它之前的那一版。这一版跟着记忆走（`own_version`），留底、原样、面板撤销删除时放回的都带着，删了又恢复也不丢。不单独清，那条记忆、那条留底没了才没：第一次合并满 30 天以后，再合并、再撤销时还用得上。
    - 原样里不存留底。留底恢复一次就没了，撤销时只把这一次带进来的还给会话，靠 `join_id` 分清。
    - 原样和留底一起清：撤销过的，和满 30 天的。
- 图片的描述（版本 11）一张图一行，按内容哈希，不属于哪个会话：同一张图在哪个会话里出现都是同一份。还没写过的图没有这一行；写的模型调用记在要这张图的会话下（`model_calls` 的 `purpose` 为 `caption`）。核心只存取，什么时候写、写成什么由核心的描述队列定（见 `docs/behavior/core.md`）。消息上哪几张图是贴纸、带什么 emoji、动态和视频贴纸的原文件在哪，记在 `ui_message` 的 metadata 里，不另存列。
- 上传到 Files API 的图（版本 11，和图片的描述同一次迁移）按账号和内容哈希一行，不属于哪个会话：同一张图在哪里出现都引用同一个文件 id。核心只存取，什么时候上传、失效时删哪几行由核心的上传定（见 `docs/behavior/core.md`「通过 Files API 发送图片」）。
- 原文永久保留。开 WAL 模式，表结构版本记在 `PRAGMA user_version`。
- 每次发给模型的请求原文不在这个库里，存在单独的 `data/requests.db`（ADR-0008）。

## Considered Options

- 各前端自己存消息、核心只接收拼好的历史：每个前端都要重写分段与摘要。
- better-sqlite3：更成熟，但要加依赖并允许原生编译。
- Postgres：外部服务，多实例部署时才需要。
- 消息完全拆成表和列：消息结构一变就要改表。
- 图片存进数据库，或只记 Telegram 的文件 id：前者让数据库变大；后者每次请求都要重新下载，且下载地址含 bot token，不能交给模型服务。
- 消息只存用户 id、按最新名字显示：有人改名会改写整段历史，缓存失效。
- 用量只看日志：日志会被清理，也不便统计；只存在消息 metadata 里：摘要与失败的调用没有地方放。
- 模型调用按 HTTP 请求一行：失败的请求服务端多半不返回用量，每次请求的细节日志里已有。按步一行同理：一次回复算一次模型调用，费用一眼可见。
- 工具调用只记日志、不建表：日志会被清理，统计每个工具的成功率与耗时不方便。
- 任务的时间拆成列（种类、时刻、星期几、几号、截止）：多一种形状就要加列，监听任务的参数更放不下。
- 整个任务存 JSON、查询的列存副本：状态、下次到点这些常改的项，每次都要连同 JSON 一起改。

## Consequences

- 改名的人在模型看来可能是两个人，靠标签里不变的 `uid` 区分。
- `data/` 整个目录不进仓库，备份时一起拷走。
