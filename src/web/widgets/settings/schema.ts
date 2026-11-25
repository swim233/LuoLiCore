/* 设置各组各项的样子：分组、小节、每一项的名称和说明、单位、步长、占位字。字照 .grill/settings/copy-final.json（用户在文案台上改过的定稿）。
   值、默认值、上下限、是不是必填不在这里，用核心服务的接口给的（见 model/settings.ts）；这里的 name 是设置的名字（环境变量名），和接口里的对得上。
   说明（desc）是空的就不写，那一行只有名称。 */

export interface FieldDef {
  /** 设置的名字（环境变量名） */
  name: string;
  label: string;
  desc?: string;
  unit?: string;
  step?: number;
  /** 白名单、唤醒词输入框里的提示字 */
  placeholder?: string;
  /** 控件占满一行（列表） */
  wide?: boolean;
  /** 只读：Bot token（不是设置，在启动项里），写已设置还是未设置 */
  locked?: boolean;
}

export interface SectionDef {
  id: string;
  title: string;
  /** 小节名字后面的小字 */
  note?: string;
  fields: FieldDef[];
}

export type GroupId = 'appearance' | 'general' | 'reply' | 'telegram';

export interface GroupDef {
  id: GroupId;
  name: string;
  /** 大标题下面的一句；没有就不显示 */
  blurb?: string;
  /** browser：存在浏览器里、改了立刻生效；server：存在核心服务里，改一项存一项 */
  scope: 'browser' | 'server';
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
    ],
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
            placeholder: '群 id，例如 -1001234500004',
            wide: true,
          },
          {
            name: 'LUOLI_TELEGRAM_USERS',
            label: '允许私聊的用户',
            placeholder: '用户 id，例如 700000002',
            wide: true,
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
];

/** 全屏左边的小标题（小标题下面是这一段的分组；「只读」那一段这一步还没有分组） */
export const NAV_CAPTIONS: Record<GroupDef['scope'], string> = {
  browser: '本地设置',
  server: '核心服务',
};

export const groupOf = (id: string): GroupDef => GROUPS.find((g) => g.id === id) ?? GROUPS[0];
