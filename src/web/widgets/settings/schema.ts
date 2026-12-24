/* 设置各组各项的样子：分组、小节、每一项的名称和说明、单位、步长、占位字。字照 .grill/settings/copy-final.json（用户在文案台上改过的定稿）。
   值、默认值、上下限、是不是必填不在这里，用核心服务的接口给的（见 model/settings.ts）；这里的 name 是设置的名字（环境变量名），和接口里的对得上。
   说明（desc）是空的就不写，那一行只有名称。 */

import type { GroupMeta } from '../../model/changed-rules';

export interface FieldDef {
  /** 设置的名字（环境变量名） */
  name: string;
  label: string;
  desc?: string;
  unit?: string;
  step?: number;
  /** 插件给这一项报的一行状态（ADR-0025）：照原样显示在说明下面；只有插件的项可能有 */
  status?: string;
  /** 输入框里的提示字（白名单、唤醒词、文字项）；文字项里写 {systemTimeZone} 的地方换成接口给的系统时区（时区一项的「系统时区 Asia/Singapore」） */
  placeholder?: string;
  /** 控件占满一行（列表） */
  wide?: boolean;
  /** 只读：Bot token（不是设置，在启动项里），写已设置还是未设置 */
  locked?: boolean;
  /** 输入框用等宽字（地址） */
  mono?: boolean;
}

export interface SectionDef {
  id: string;
  title: string;
  /** endpoint：模型的接口四项（草稿、测试连接、保存），不逐项保存 */
  kind?: 'endpoint';
  /** 小节名字后面的小字 */
  note?: string;
  fields: FieldDef[];
}

type GroupId =
  | 'appearance'
  | 'general'
  | 'model'
  | 'prompts'
  | 'reply'
  | 'telegram'
  | 'tools'
  | 'account'
  | 'about'
  | 'logs';

export interface GroupDef {
  id: GroupId;
  name: string;
  /** 大标题下面的一句；没有就不显示 */
  blurb?: string;
  /** browser：存在浏览器里、改了立刻生效；server：存在核心服务里，改一项存一项（接口四项、提示词、服务的凭据除外，见 SectionDef.kind）；info：只读 */
  scope: 'browser' | 'server' | 'info';
  /** 整个分组是自己的版面（提示词：列表，编辑器在右栏；工具与服务：工具的组和服务的列表；账号：改密码、通行密钥、登录通知、退出登录；运行信息：只读的几节），不是一节节的行；
   自己有版面的分组里 sections 只给版面里要用的设置项（账号里是登录通知） */
  custom?: 'prompts' | 'tools' | 'account' | 'about' | 'logs';
  sections: SectionDef[];
}

export const GROUPS: GroupDef[] = [
  {
    id: 'appearance',
    name: '外观',
    blurb: '本地设置，修改后立即生效。',
    scope: 'browser',
    sections: [],
  },
  {
    id: 'general',
    name: '通用',
    scope: 'server',
    sections: [
      {
        id: 'names',
        title: '名称',
        fields: [
          {
            name: 'LUOLI_NAME',
            label: '助手名称',
            desc: '面板上显示的名称。不影响人设与发给模型的内容。',
          },
          {
            name: 'LUOLI_WEB_NAME',
            label: '网页会话的发言人名称',
            desc: '在网页会话中发言时使用的名称。未填写时为系统用户名。',
          },
        ],
      },
      {
        id: 'reqlog',
        title: '请求记录',
        fields: [
          {
            name: 'LUOLI_REQUEST_LOG',
            label: '记录请求',
            desc: '保存每一次发给模型的请求与响应，供导出排查。',
          },
          {
            name: 'LUOLI_REQUEST_LOG_DAYS',
            label: '保留天数',
            desc: '超过此天数的记录在每日清理时删除。0 为永久保留。',
            unit: '天',
          },
        ],
      },
      {
        id: 'time',
        title: '时间',
        fields: [
          {
            name: 'LUOLI_TIMEZONE',
            label: '时区',
            desc: '任务、数据统计与发给模型的时间所用的时区，如 Asia/Singapore。未填写时为系统时区。',
            placeholder: '系统时区 {systemTimeZone}',
          },
        ],
      },
    ],
  },
  {
    id: 'model',
    name: '模型',
    scope: 'server',
    sections: [
      {
        id: 'endpoint',
        title: '接口',
        kind: 'endpoint',
        note: '四项一并保存，同时生效。',
        fields: [
          {
            name: 'LUOLI_BASE_URL',
            label: '接口地址',
            desc: 'OpenAI 兼容接口的地址。',
            placeholder: 'https://example.invalid/v1',
            mono: true,
          },
          {
            name: 'LUOLI_API_KEY',
            label: 'API key',
            desc: '仅可替换，保存后不再显示。',
          },
          {
            name: 'LUOLI_MODEL_HEADERS',
            label: '附加请求头',
            desc: '连接模型时附加的请求头，每行一个，写作「名称: 值」。',
          },
          {
            name: 'LUOLI_MODEL',
            label: '模型',
            desc: '回复与摘要使用的模型 id。',
            placeholder: 'demo-chat',
            mono: true,
          },
        ],
      },
      {
        id: 'session',
        title: '会话 id',
        fields: [
          {
            name: 'LUOLI_SESSION_HEADER',
            label: '附加会话请求头',
            desc: '开启时，连接模型的请求附加请求头 X-Session-Id，值为会话 id：同一会话内相同，会话压缩、清空或空闲过久后更换。',
          },
        ],
      },
      {
        id: 'files',
        title: 'Files API',
        fields: [
          {
            name: 'LUOLI_FILES_API',
            label: '通过 Files API 发送图片',
            desc: '开启时，图片先上传到模型服务的 Files API，请求中仅引用文件，不再重复上传图片数据。须模型服务支持（如 DeepSeek 官方 API）；上传失败时照常发送图片数据。',
          },
          {
            name: 'LUOLI_FILES_API_DAYS',
            label: 'Files API 文件保留时间',
            desc: '上传到模型服务的图片保留的时间，过期后需要时重新上传。',
            unit: '天',
          },
        ],
      },
      {
        id: 'retry',
        title: '重试与超时',
        fields: [
          {
            name: 'LUOLI_MAX_RETRIES',
            label: '重试次数',
            desc: '请求失败或输出中途出错时的重试次数。',
            unit: '次',
          },
          {
            name: 'LUOLI_FIRST_CHUNK_TIMEOUT',
            label: '首段输出超时',
            desc: '等待第一段输出超过此时长，按失败处理。',
            unit: '秒',
          },
          {
            name: 'LUOLI_CHUNK_TIMEOUT',
            label: '输出间隔超时',
            desc: '两段输出之间超过此时长，按失败处理。',
            unit: '秒',
          },
        ],
      },
    ],
  },
  {
    id: 'prompts',
    name: '提示词',
    scope: 'server',
    custom: 'prompts',
    sections: [],
  },
  {
    id: 'reply',
    name: '回复',
    scope: 'server',
    sections: [
      {
        id: 'loop',
        title: '多步循环',
        fields: [
          {
            name: 'LUOLI_MAX_STEPS',
            label: '最多步数',
            desc: '一次回复中请求模型的次数上限。到达后不再提供工具。',
            unit: '步',
          },
          {
            name: 'LUOLI_REPLY_TIMEOUT',
            label: '回复时间限制',
            desc: '一次回复的总时长上限，在每一步开始前检查。',
            unit: '秒',
            step: 10,
          },
          {
            name: 'LUOLI_TOOL_TIMEOUT',
            label: '工具默认时间限制',
            desc: '未声明时间限制的工具，单次调用的时间限制。',
            unit: '秒',
          },
          {
            name: 'LUOLI_TOOL_HISTORY_CHARS',
            label: '工具结果的保留长度',
            unit: '字符',
            step: 500,
          },
        ],
      },
      {
        id: 'context',
        title: '上下文',
        fields: [
          {
            name: 'LUOLI_IDLE_MINUTES',
            label: '空闲压缩',
            desc: '会话空闲超过此时长后压缩。',
            unit: '分钟',
            step: 10,
          },
          {
            name: 'LUOLI_COMPRESS_TOKENS',
            label: '压缩阈值',
            desc: '上一轮回复最后一步的输入超过此数量时将自动压缩。',
            unit: 'token',
            step: 10000,
          },
          {
            name: 'LUOLI_KEEP_MESSAGES',
            label: '压缩时保留的原始消息',
            desc: '压缩后保留最近的原始消息条数。',
            unit: '条',
          },
          {
            name: 'LUOLI_SUMMARY_MAX_CHARS',
            label: '摘要长度上限',
            desc: '写入摘要指令，要求模型将摘要控制在此长度内。',
            unit: '字符',
            step: 100,
          },
        ],
      },
    ],
  },
  {
    id: 'telegram',
    name: 'Telegram',
    scope: 'server',
    sections: [
      {
        id: 'bot',
        title: '机器人',
        fields: [
          {
            name: 'LUOLI_TELEGRAM_TOKEN',
            label: 'Bot token',
            desc: '在 .env 中修改，重启核心服务后生效。',
            locked: true,
          },
        ],
      },
      {
        id: 'allow',
        title: '白名单',
        note: '仅在列出的群、与列出的用户的私聊中工作。移出白名单的会话，其任务在下次触发时取消。',
        fields: [
          {
            name: 'LUOLI_TELEGRAM_CHATS',
            label: '允许的群',
          },
          {
            name: 'LUOLI_TELEGRAM_USERS',
            label: '允许私聊的用户',
          },
        ],
      },
      {
        id: 'permission',
        title: '权限',
        fields: [
          {
            name: 'LUOLI_TELEGRAM_OWNER',
            label: '所有者',
            desc: '设定后该用户拥有最高权限，允许执行所有操作，请谨慎操作。',
          },
        ],
      },
      {
        id: 'trigger',
        title: '触发',
        fields: [
          {
            name: 'LUOLI_WAKE_WORDS',
            label: '唤醒词',
            desc: '群消息中出现任一唤醒词时触发回复，不区分大小写。',
            placeholder: '唤醒词',
            wide: true,
          },
          {
            name: 'LUOLI_TELEGRAM_WAIT_SECONDS',
            label: '等待合并',
            desc: '触发后等待此时长；期间群内有新消息则继续等待。',
            unit: '秒',
          },
          {
            name: 'LUOLI_TELEGRAM_MAX_WAIT_SECONDS',
            label: '最长等待',
            desc: '自触发起最多等待此时长，然后开始回复。',
            unit: '秒',
          },
          {
            name: 'LUOLI_TELEGRAM_STALE_MINUTES',
            label: '离线积压的时间限制',
            desc: '发送时间早于此时长的触发消息仅记录，不回复。',
            unit: '分钟',
          },
        ],
      },
      {
        id: 'message',
        title: '消息',
        fields: [
          {
            name: 'LUOLI_TELEGRAM_RICH',
            label: '富文本消息',
            desc: '回复按 Markdown 排版后发送。关闭后发送原样文字。',
          },
          {
            name: 'LUOLI_TELEGRAM_USAGE',
            label: '用量尾部',
            desc: '回复的最后一条消息下方显示 token 用量与用时。',
          },
          {
            name: 'LUOLI_TELEGRAM_ERROR_TEXT',
            label: '出错提示',
            desc: '回复失败时发送的固定文字。',
          },
        ],
      },
    ],
  },
  {
    id: 'tools',
    name: '工具与服务',
    scope: 'server',
    custom: 'tools',
    sections: [],
  },
  {
    id: 'account',
    name: '账号',
    scope: 'server',
    custom: 'account',
    sections: [
      {
        id: 'notify',
        title: '通知',
        fields: [
          {
            name: 'LUOLI_LOGIN_NOTIFY',
            label: '登录通知',
            desc: '登录成功、尝试次数过多、密码或通行密钥变更时，由 bot 私聊通知此用户。',
            placeholder: '用户 id，例如 700000002',
          },
        ],
      },
    ],
  },
  {
    id: 'about',
    name: '运行信息',
    scope: 'info',
    custom: 'about',
    sections: [],
  },
  {
    id: 'logs',
    name: '日志',
    scope: 'info',
    custom: 'logs',
    sections: [],
  },
];

/**
 * 「工具与服务」里核心服务自己的组带的设置项（右栏「参数」一节，排在插件的设置项前面；组的 id 同接口的 toolGroups）。
 * 记忆的几项不在「回复」里，只在这里出现（ADR-0026：切段时整理记忆；定期合并久远的记忆；总开关 LUOLI_MEMORY 是这一组标题行的开关）
 */
export const TOOL_GROUP_FIELDS: Record<string, FieldDef[]> = {
  memory: [
    {
      name: 'LUOLI_MEMORY_CURATE',
      label: '切段时整理记忆',
      desc: '空闲切段、压缩上下文时，先整理记忆，再生成摘要。',
    },
    {
      name: 'LUOLI_MEMORY_MERGE',
      label: '定期合并久远的记忆',
      desc: '每天 04:00 将 14 天前的事件合并为往事，仅保留大概。',
    },
  ],
};

/**
 * 「工具与服务」里「历史消息」一组的右栏「语义检索」一节：五项设置（向量服务，POST /api/settings/history/test 测试连接），
 * 照界面上的次序。这五项在接口里的分组是「模型」，但只在这里出现，不在「模型」页。字是用户审过的
 * （.grill/history-search/final.md「面板上的字」）：地址、模型的输入框提示，API key 可选，两个前缀的默认值由接口给
 */
export const HISTORY_GROUP = 'history';
export const HISTORY_SECTION = '语义检索';
export const HISTORY_FIELDS: FieldDef[] = [
  {
    name: 'LUOLI_EMBEDDING_BASE_URL',
    label: '接口地址',
    placeholder: 'http://127.0.0.1:11434/v1',
    mono: true,
  },
  {
    name: 'LUOLI_EMBEDDING_MODEL',
    label: '模型',
    placeholder: 'embeddinggemma-2:270m',
    mono: true,
  },
  { name: 'LUOLI_EMBEDDING_API_KEY', label: 'API key', desc: '可选' },
  { name: 'LUOLI_EMBEDDING_QUERY_PREFIX', label: '查询前缀', mono: true },
  { name: 'LUOLI_EMBEDDING_DOCUMENT_PREFIX', label: '文档前缀', mono: true },
];

/** 填用户 id 的三项：中栏的概况写头像和名字，不手填，从发过言的用户里选 */
export const USER_PICK = new Set([
  'LUOLI_TELEGRAM_USERS',
  'LUOLI_TELEGRAM_OWNER',
  'LUOLI_LOGIN_NOTIFY',
]);

/** 其中只选一个人的两项：点中栏的值弹出小面板，不开右栏 */
export const SINGLE_PICK = new Set(['LUOLI_TELEGRAM_OWNER', 'LUOLI_LOGIN_NOTIFY']);

/** 点开才能改的项（Telegram 的几项和登录通知）：中栏一行概况，编辑控件在右栏 */
export const TG_PICK = new Set([
  'LUOLI_TELEGRAM_CHATS',
  'LUOLI_TELEGRAM_USERS',
  'LUOLI_TELEGRAM_OWNER',
  'LUOLI_LOGIN_NOTIFY',
  'LUOLI_WAKE_WORDS',
  'LUOLI_TELEGRAM_ERROR_TEXT',
]);

/**
 * 这一项的控件在右栏里（Telegram 的几项、登录通知；工具、服务的参数和限制；核心服务自己的组带的设置项）：
 * 存的时候控件旁边只有一个转圈，存好以后出底部的提示条（带撤销），没存进去的原因写在这一行下面，行上不写状态
 */
export const inDetailColumn = (name: string, item: { owner?: unknown } | undefined): boolean =>
  TG_PICK.has(name) ||
  item?.owner !== undefined ||
  Object.values(TOOL_GROUP_FIELDS).some((fs) => fs.some((f) => f.name === name));

/** 按设置的名字找它在面板里的字段和所在分组的名称 */
export function fieldOf(name: string): { f: FieldDef; group: string } | undefined {
  for (const g of GROUPS) {
    for (const sec of g.sections) {
      const f = sec.fields.find((x) => x.name === name);
      if (f) return { f, group: g.name };
    }
  }
  return undefined;
}

/** 全屏左边的小标题（小标题下面是这一段的分组） */
export const NAV_CAPTIONS: Record<GroupDef['scope'], string> = {
  browser: '本地设置',
  server: '核心服务',
  info: '只读',
};

export const groupOf = (id: string): GroupDef => GROUPS.find((g) => g.id === id) ?? GROUPS[0];

/**
 * 提示词的名称和用途（id 同接口；字照 .grill/settings/copy-final.json 的 prompt.*，三个回复的排版说明照
 * .grill/forward-markdown/final.md）。文件的路径用接口给的
 */
export const PROMPT_COPY: Record<string, { name: string; use: string }> = {
  persona: { name: '人设', use: '位于 system 的最前面。' },
  'message-format': { name: '消息格式说明', use: '紧随人设之后，说明用户消息与事件的标签。' },
  'image-caption-note': {
    name: '图片描述的说明',
    use: '图像描述生成开启时，接在消息格式说明里附带图片的那一条之后。',
  },
  'reply-caption-note': {
    name: '被回复图片的说明',
    use: '图像描述生成开启时，接在消息格式说明里 reply_text 那一条之后。',
  },
  'reply-format-markdown-math': {
    name: '回复的排版 · Markdown 与公式',
    use: 'Telegram 会话在富文本开启时使用，说明回复会如何排版。',
  },
  'reply-format-markdown': {
    name: '回复的排版 · Markdown',
    use: '网页会话使用，说明回复会如何排版。',
  },
  'reply-format-plain': {
    name: '回复的排版 · 纯文字',
    use: 'CLI 会话与关闭富文本的 Telegram 会话使用。',
  },
  conversation: { name: '当前会话', use: '说明当前所在的会话。' },
  'prior-summary': {
    name: '之前的对话摘要',
    use: '压缩后，承接更早对话的摘要。可选变量 note：开启历史消息的检索时，填入可检索原文的提示。',
  },
  cleared: {
    name: '清空后的说明',
    use: '清空上下文后，替代摘要的一句说明。可选变量 note：同上。',
  },
  summary: { name: '摘要指令', use: '压缩时，追加在请求末尾。' },
  'summary-memory': {
    name: '摘要 · 不重复记忆',
    use: '摘要请求带着记忆时，填入摘要指令的 memoryNote。',
  },
  'summary-scope-idle': {
    name: '摘要范围 · 空闲压缩',
    use: '填入摘要指令、整理记忆指令的 scope：空闲切段、手动压缩时。',
  },
  'summary-scope-before': {
    name: '摘要范围 · 指定时刻之前',
    use: '填入摘要指令、整理记忆指令的 scope：超出压缩阈值时。',
  },
  'summary-scope-recent': {
    name: '摘要范围 · 保留最近消息',
    use: '填入摘要指令、整理记忆指令的 scope：超出压缩阈值、无法按时间划分时。',
  },
  'tool-limit': { name: '工具收尾提示', use: '到达步数或时间限制后，追加在请求末尾。' },
  memory: { name: '记忆', use: '会话存在记忆时，追加在每次回复的请求末尾。' },
  'memory-off': {
    name: '记忆已关闭',
    use: '记忆功能关闭且会话存在记忆时，追加在每次回复的请求末尾。',
  },
  'memory-curate': {
    name: '整理记忆指令',
    use: '切段时、生成摘要之前，追加在整理记忆请求的末尾。',
  },
  'memory-shared': {
    name: '记忆（已合并的会话）',
    use: '记忆已合并且存在记忆时，追加在已合并会话每次回复的请求末尾。',
  },
  'memory-groups': {
    name: '记忆 · 来自群聊',
    use: '群聊的记忆中有与所有者有关的内容时，填入「记忆（已合并的会话）」的 groups。',
  },
  'memory-curate-shared': {
    name: '整理记忆指令（已合并的会话）',
    use: '已合并的会话切段时、生成摘要之前，追加在整理记忆请求的末尾。',
  },
  'memory-digest': {
    name: '记忆 · 往事',
    use: '会话存在往事时，填入记忆的 digest。',
  },
  'memory-merge': {
    name: '合并往事指令',
    use: '定时或手动合并往事时，作为合并请求的指令。',
  },
  'memory-merge-input': {
    name: '合并往事 · 记忆列表',
    use: '合并请求中的 user 消息，列出往事与各条记忆。',
  },
  'memory-join': {
    name: '合并记忆后的整理指令',
    use: '合并记忆后整理重复的内容时，作为整理请求的指令。',
  },
  'image-caption': {
    name: '图片描述指令',
    use: '另行请求为照片和图片生成描述时使用。',
  },
  'sticker-caption': {
    name: '贴纸描述指令',
    use: '另行请求为贴纸生成描述时使用。',
  },
  'sticker-emoji': {
    name: '贴纸的 emoji',
    use: '贴纸带有 emoji 时，追加在贴纸描述指令之后。',
  },
  worker: { name: 'worker', use: '分派 worker 时，作为 worker 请求的指令。' },
  'worker-input': {
    name: 'worker 的工作说明',
    use: 'worker 请求中的 user 消息，写明现在的时间与工作说明。',
  },
  gist: { name: '概括指令', use: '另行请求生成标题和摘要时使用。' },
};

/** 启动项的名目（照 startup.*）；没有名目的写环境变量名 */
export const STARTUP_LABELS: Record<string, string> = {
  LUOLI_WEB_PORT: '监听地址',
  LUOLI_PUBLIC_URL: '公网地址',
  LUOLI_PROMPT: '人设文件',
  LUOLI_DB: '主库',
  LUOLI_FILES_DIR: '文件目录',
  LUOLI_REQUESTS_DB: '请求记录库',
  LUOLI_WEB_DB: '面板状态库',
  LUOLI_FEEDS_DB: '服务与监听库',
  LUOLI_WORKERS_DB: 'worker 库',
  LUOLI_LOCATION_DB: '位置库',
  LUOLI_SEARCH_DB: '历史检索库',
  LUOLI_TELEGRAM_DB: 'Telegram 库',
  LUOLI_TELEGRAM_API_URL: 'Bot API 地址',
};

/**
 * 「在面板中修改过的项」那张表要的分组和各项的名称、单位（照左边分组的先后、组里界面上的先后；Bot token 不是设置，不在里面）。
 * 记忆的总开关现在是「工具与服务」里「记忆」那一组的开关，不在「回复」里，但这张表照旧列它，写在「工具与服务」下面；
 * 「切段时整理记忆」「定期合并久远的记忆」（记忆那一组的设置项）列在它后面，「项」那一栏写「记忆 切段时整理记忆」「记忆 定期合并久远的记忆」；
 * 「历史消息」那一组的五项设置（接口地址、模型、API key、两个前缀，在接口里属于「模型」分组，面板上只在这一组里改）列在记忆后面（照两组的先后），
 * 「项」那一栏写「历史消息 接口地址」等；图像描述生成、worker 的总开关同样是「工具与服务」里各自那一组的开关，列在这些后面；
 * 那一组后面接插件的项（凭据、设置项、服务的三项、工具的开关，由接口的 owner 认，见 changed-rules.ts 的 pluginRows）
 */
export const CHANGED_LAYOUT: GroupMeta[] = GROUPS.filter((g) => g.scope === 'server').map((g) => ({
  id: g.id,
  name: g.name,
  prompts: g.custom === 'prompts',
  plugins: g.id === 'tools',
  fields:
    g.id === 'tools'
      ? [
          { name: 'LUOLI_MEMORY', label: '记忆' },
          ...TOOL_GROUP_FIELDS.memory.map((f) => ({ name: f.name, label: f.label, group: '记忆' })),
          ...HISTORY_FIELDS.map((f) => ({ name: f.name, label: f.label, group: '历史消息' })),
          { name: 'LUOLI_IMAGE_CAPTIONS', label: '图像描述生成' },
          { name: 'LUOLI_WORKER', label: 'worker' },
        ]
      : g.sections
          .flatMap((sec) => sec.fields)
          .filter((f) => !f.locked)
          .map((f) => ({ name: f.name, label: f.label, unit: f.unit })),
}));
