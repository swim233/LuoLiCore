// 监听任务的描述（ADR-0014）的规则，只在这里写一份：字段表、比法表、上限。描述的校验、试跑的工具、
// 元文档里的 {{fields}}、{{ops}}、{{limits}} 都从这里取，改了规则，文档跟着变

/** 上限 */
export const monitorLimits = {
  /** interval_minutes、rearm_minutes 最长多少分钟（7 天） */
  maxIntervalMinutes: 10_080,
  /** show 最多几个路径 */
  maxShow: 12,
  /** all、any 最多套几层 */
  maxDepth: 4,
  /** 一个 where 里最多几个比较 */
  maxComparisons: 20,
  /** in 的 value 最多几个值 */
  maxInValues: 50,
  /** where 里字符串的 value 最多几个字 */
  maxValueChars: 200,
  /** 路径最多几个字 */
  maxPathChars: 200,
  /** 一次查到的条目最多处理几条 */
  maxItems: 500,
  /** 条目写成文字时，每个值最多几个字 */
  maxShownChars: 1000,
  /** 到点的事件里最多写几条的内容，其余只列标题 */
  maxEventItems: 5,
  /** 整条事件最多几个字，写不下时从后面的条目起改成只列标题 */
  maxEventChars: 6000,
} as const;

const limits = monitorLimits;

/**
 * 「自行决定」（mode 为 decide）的回复里约定的标记：洛璃判断不值得告知时只回它，这次回复不发出、
 * 不写入。给模型看的字、判断都从这里取
 */
export const discardMarker = '[不回复]';

/**
 * 处理方式是自行决定的任务触发时，事件正文第一行后面的那一行。监听任务和定时任务共用这一处
 */
export const decideEventLine = `此任务的处理方式为自行决定：任务的结果值得告知用户时，照任务内容去做；不值得告知时，仅回复 ${discardMarker}，此次回复不会发出，也不会保留在会话中。`;

/** 标记后面可以去掉的一个字符：空白、句号、反引号、星号 */
const trailing = /^[\s。.`*]$/u;

/**
 * 回复的最后一步以标记结尾：这次回复丢掉。先去掉末尾的空白、句号（。.）和包在标记外面的反引号、
 * 星号（如 `[不回复]`、**[不回复]**），这几样可以叠着，去到没有为止；标记前面有什么不管。
 * 别的写法（全角括号、换了字）不算。
 * 从末尾一个字符一个字符往前去，不用「一串到结尾」的正则：那样遇到中间一长串这几样字符时
 * 耗时是长度的平方（模型陷进重复时会吐出一大片），期间整个服务卡着
 */
export function endsWithMarker(text: string): boolean {
  let end = text.length;
  while (end > 0 && trailing.test(text[end - 1]!)) end--;
  return text.endsWith(discardMarker, end);
}

/** 连续执行失败满这么多小时，在会话里说一次：引擎照它判断，事件正文里写这个数 */
export const failureReportHours = 6;

/** 处理方式：reply 触发回复，record 只记录，decide 触发回复、由洛璃判断说不说（不说时回约定的标记） */
export const monitorModes = ['reply', 'record', 'decide'] as const;
export type MonitorMode = (typeof monitorModes)[number];

/** 触发规则（ADR-0015）：new 出现新条目时触发；match 条件成立时触发。描述里没写时是 new */
export const monitorTriggers = ['new', 'match'] as const;
export type MonitorTrigger = (typeof monitorTriggers)[number];

/**
 * 描述的字段，按这个先后。required：yes 必填；task 建任务时必填，试跑时可以不写；no 可以不写；
 * 后三种随触发规则：newOnly 为 new 时必填、为 match 时无需填写（key），matchRequired 为 new 时可选、
 * 为 match 时必填（where），matchOptional 可选、仅用于 match（rearm_minutes）。
 * text 是短说明，工具参数里只用它；range 是范围或取值的要求（只有三个字段有），接在短说明后面，
 * 只出现在元文档的字段表和缺字段的报错里（见 fieldRuleText）
 */
export const monitorFields = [
  { name: 'service', required: 'yes', text: '服务名' },
  { name: 'endpoint', required: 'yes', text: '接口 id' },
  { name: 'params', required: 'no', text: '接口的参数，写法同 call_service' },
  {
    name: 'interval_minutes',
    required: 'task',
    text: '监听间隔，单位分钟',
    range: `；整数，不得小于此服务的最短间隔，最长 ${limits.maxIntervalMinutes}（7 天）`,
  },
  { name: 'trigger', required: 'no', text: '触发规则：new 或 match，未填写时为 new' },
  { name: 'items', required: 'yes', text: '条目列表在返回数据中的路径' },
  {
    name: 'key',
    required: 'newOnly',
    text: '用作编号的字段的路径',
    range: '；其值须为字符串或数字',
  },
  { name: 'where', required: 'matchRequired', text: '监听范围：一个条件' },
  {
    name: 'rearm_minutes',
    required: 'matchOptional',
    text: '重新待命前条件须连续不成立的分钟数',
    range: `；整数，1 到 ${limits.maxIntervalMinutes}`,
  },
  { name: 'title', required: 'yes', text: '用作条目标题的字段的路径' },
  {
    name: 'show',
    required: 'yes',
    text: `触发时写入事件的字段的路径，1 到 ${limits.maxShow} 个`,
  },
  { name: 'mode', required: 'task', text: '处理方式：reply、record 或 decide' },
] as const satisfies ReadonlyArray<{
  name: string;
  required: keyof typeof requiredText;
  text: string;
  range?: string;
}>;

/** 短说明加上范围或取值的要求（有的话）：元文档字段表的一行、缺字段的报错用它 */
export function fieldRuleText(field: { text: string; range?: string }): string {
  return `${field.text}${field.range ?? ''}`;
}

export type MonitorField = (typeof monitorFields)[number]['name'];

/** 「必填」那一列的说法 */
export const requiredText = {
  yes: '必填',
  task: '创建任务时必填，测试时可选',
  no: '可选',
  newOnly: 'trigger 为 new 时必填，为 match 时无需填写',
  matchRequired: 'trigger 为 new 时可选，为 match 时必填',
  matchOptional: '可选，仅用于 trigger 为 match',
} as const;

const compareRule =
  '两边都能当作数字时按数值比较（含 "12" 这样写成字符串的数字）；否则两边都是字符串时按字典序比较（格式相同的时间可以这样比较）；其他情况不成立';

/** 比法。rule 相同、挨着的几种在元文档里合成一行（见 opsText） */
export const monitorOps = [
  {
    op: 'eq',
    name: '等于',
    rule: '按文本比较，数字、布尔值、字符串均可（200 等于 "200"），区分大小写；字段不存在时不成立',
  },
  { op: 'ne', name: '不等于', rule: '与 eq 相反；字段不存在时成立' },
  {
    op: 'in',
    name: '是这几个值之一',
    rule: `value 填 1 到 ${limits.maxInValues} 个值的数组，与其中任意一个 eq 即成立`,
  },
  { op: 'gt', name: '大于', rule: compareRule },
  { op: 'gte', name: '大于等于', rule: compareRule },
  { op: 'lt', name: '小于', rule: compareRule },
  { op: 'lte', name: '小于等于', rule: compareRule },
  {
    op: 'contains',
    name: '包含',
    rule: '字段为字符串时，判断是否包含 value 这段文本，不区分大小写；字段为列表时，判断是否有元素与 value eq；其他情况不成立',
  },
] as const satisfies ReadonlyArray<{ op: string; name: string; rule: string }>;

export type MonitorOp = (typeof monitorOps)[number]['op'];

/** 元文档里 {{fields}}：每个字段一行，短说明后面接范围或取值的要求 */
export function fieldsText(): string {
  return monitorFields
    .map((field) => `- ${field.name}（${requiredText[field.required]}）：${fieldRuleText(field)}`)
    .join('\n');
}

/**
 * 元文档里 {{ops}}：挨着的、rule 相同的几种合成一行（「- gt、gte（大于、大于等于）：规则」），
 * 其余每种一行
 */
export function opsText(): string {
  const groups: Array<{ ops: string[]; names: string[]; rule: string }> = [];
  for (const { op, name, rule } of monitorOps) {
    const last = groups.at(-1);
    if (last?.rule === rule) {
      last.ops.push(op);
      last.names.push(name);
    } else {
      groups.push({ ops: [op], names: [name], rule });
    }
  }
  return groups
    .map(({ ops, names, rule }) => `- ${ops.join('、')}（${names.join('、')}）：${rule}`)
    .join('\n');
}

/** 元文档里 {{limits}}：层数、个数这些上限（元文档里它单独一节，有自己的标题） */
export function limitsText(): string {
  return [
    `- all、any 最多嵌套 ${limits.maxDepth} 层（\`{ "all": [ { "any": [ … ] } ] }\` 算 2 层），里面至少有一个条件；一个 where 最多 ${limits.maxComparisons} 个比较。`,
    `- value 只能是字符串（最多 ${limits.maxValueChars} 个字）、数字或布尔值；gt、gte、lt、lte 的 value 不能是布尔值，contains 的 value 不能是空字符串。`,
    `- 路径最多 ${limits.maxPathChars} 个字，每一段都不能为空，不支持数组下标（如 \`alerts[0]\`）。`,
    `- 每次请求最多处理 ${limits.maxItems} 个条目，超出的丢弃；写入事件的每个值最多 ${limits.maxShownChars} 个字，超出的部分截断。`,
    `- 一次触发的条目较多时，事件里只写前 ${limits.maxEventItems} 条的内容，其余仅列标题；整条事件最多 ${limits.maxEventChars} 个字。`,
  ].join('\n');
}
