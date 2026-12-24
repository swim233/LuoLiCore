import { conversationDefaults, segmentDefaults } from '../../core/index.js';
import type { SettingGroup, SettingOwner } from '../types.js';
import { timeZoneName } from '../time-zone.js';
import { checkModelHeaders, leadingBlankLines } from './model-headers.js';

// 设置的定义（ADR-0016）：每项设置的名字（就是环境变量名）、分组、类型、默认值、范围只写在这一张表里。
// 启动时解析环境变量和设置文件、以后保存时校验面板送来的值、接口里列出各项，都用它。
// 值的写法都是字符串（和 .env 里一样）：先去掉首尾空白，空的算「未设置」，用默认值。
// 类型（kind）：text 文字（照原样）；url 地址（http、https）；secret 密钥（照原样，接口里不给值；format 为 headers
// 的另照请求头的写法查，见 model-headers.ts）；int 整数；switch 开关（on、off）；ids 逗号隔开的数字 id；words 逗号
// 隔开的词（转小写）。
// 插件的项（ADR-0023）接在原有的项后面：由插件的配置结构推出来（ADR-0030，见 plugin-settings.ts），和原有的项
// 一起组成定义表（SettingCatalog）。原有的项的名字和值有静态的类型（SettingName、SettingValues）；
// 插件的项按名字取，值的类型是运行时的

type Common = {
  readonly name: string;
  readonly group: SettingGroup;
  /** 合并以后必须有值 */
  readonly required?: true;
  /** 值（去掉首尾空白后）最多多少个字符；没写时是 maxValueChars */
  readonly maxChars?: number;
};

export type SettingDefinition =
  | (Common & {
      readonly kind: 'text';
      readonly default?: string;
      /** 默认值是系统用户名（运行时才知道） */
      readonly systemUserDefault?: true;
      /** 值可以有换行（\r\n、\r 规整成 \n）；别的控制字符照旧不许 */
      readonly multiline?: true;
      /**
       * user-id：值是一个 Telegram 用户 id（正整数），解析好的值去掉前导零。private-user：同 user-id，另须是允许私聊的
       * 用户（只有 LUOLI_LOGIN_NOTIFY，在不在白名单里修改时另查，见 settings.ts）。timezone：值是一个时区（只有
       * LUOLI_TIMEZONE，见 time-zone.ts 的 timeZoneName），解析好的值是规范的写法
       */
      readonly format?: 'user-id' | 'private-user' | 'timezone';
      /**
       * 设置文件里写成空的（""）就是空的，不换成默认值（只有向量服务的两个前缀：空的是不要前缀）；恢复（从文件里
       * 拿掉）才回到默认值，环境变量写空的照旧算未设置
       */
      readonly keepEmpty?: true;
    })
  | (Common & { readonly kind: 'url' })
  | (Common & {
      readonly kind: 'secret';
      readonly multiline?: true;
      /** 值是附加的请求头，每行一个「名称: 值」（只有 LUOLI_MODEL_HEADERS，见 model-headers.ts） */
      readonly format?: 'headers';
    })
  | (Common & {
      readonly kind: 'int';
      readonly default: number;
      readonly min: number;
      /** 没有上限时，值乘上单位（换成毫秒）以后仍要是安全整数 */
      readonly max?: number;
      /** 单位：秒、分钟（环境变量的单位；交给代码时换成毫秒）；没有单位的不写 */
      readonly unit?: 'seconds' | 'minutes';
      /** 只许这几个值（从小到大，都在范围内）：面板上是几个选项；没写时范围内的整数都行 */
      readonly options?: readonly number[];
    })
  | (Common & { readonly kind: 'switch'; readonly default: boolean })
  | (Common & { readonly kind: 'ids' | 'words'; readonly default: readonly string[] });

/** 一个值最多多少个字符（表里另写了的除外） */
export const maxValueChars = 4000;

/** 多行的值（插件的多行凭据、附加请求头）最多多少个字符 */
export const maxMultilineChars = 16_000;

/** 超时的上限（秒）：setTimeout 超过 2^31-1 毫秒会被当成 1 毫秒，立刻超时 */
const maxTimeoutSeconds = Math.floor((2 ** 31 - 1) / 1000);

/** 单位换成毫秒 */
export const unitMs = { seconds: 1000, minutes: 60_000 } as const;

/**
 * 全部设置，照这个次序列出（接口、设置文件的键）。核心的默认值引用核心导出的常量，不另写一份
 */
export const settingDefinitions = [
  // 通用
  { name: 'LUOLI_NAME', group: 'general', kind: 'text', default: '洛璃', maxChars: 100 },
  {
    name: 'LUOLI_WEB_NAME',
    group: 'general',
    kind: 'text',
    systemUserDefault: true,
    maxChars: 100,
  },
  { name: 'LUOLI_REQUEST_LOG', group: 'general', kind: 'switch', default: true },
  // 上限：清理时的截止时间要在 Date 的范围内，天数太大时算不出来。0 为永久保留
  {
    name: 'LUOLI_REQUEST_LOG_DAYS',
    group: 'general',
    kind: 'int',
    default: 30,
    min: 0,
    max: 36_500,
  },
  // 核心服务的时区（ADR-0034，见 time-zone.ts）：未设置时是系统时区
  { name: 'LUOLI_TIMEZONE', group: 'general', kind: 'text', format: 'timezone' },
  // 模型
  { name: 'LUOLI_BASE_URL', group: 'model', kind: 'url', required: true },
  { name: 'LUOLI_API_KEY', group: 'model', kind: 'secret' },
  // 连模型时附加的请求头：整项是密钥，每行一个「名称: 值」
  {
    name: 'LUOLI_MODEL_HEADERS',
    group: 'model',
    kind: 'secret',
    multiline: true,
    format: 'headers',
    maxChars: maxMultilineChars,
  },
  { name: 'LUOLI_MODEL', group: 'model', kind: 'text', required: true },
  // 连模型的请求附加 session id（X-Session-Id，见 runtime.ts 的 sessionHeadersOf）
  { name: 'LUOLI_SESSION_HEADER', group: 'model', kind: 'switch', default: true },
  // 通过 Files API 发送图片（见核心的 file-refs.ts）和上传的文件保留几天
  { name: 'LUOLI_FILES_API', group: 'model', kind: 'switch', default: false },
  {
    name: 'LUOLI_FILES_API_DAYS',
    group: 'model',
    kind: 'int',
    default: 7,
    min: 1,
    max: 30,
    options: [1, 7, 30],
  },
  {
    name: 'LUOLI_MAX_RETRIES',
    group: 'model',
    kind: 'int',
    default: conversationDefaults.maxRetries,
    min: 0,
  },
  {
    name: 'LUOLI_FIRST_CHUNK_TIMEOUT',
    group: 'model',
    kind: 'int',
    unit: 'seconds',
    default: conversationDefaults.firstChunkMs / unitMs.seconds,
    min: 1,
    max: maxTimeoutSeconds,
  },
  {
    name: 'LUOLI_CHUNK_TIMEOUT',
    group: 'model',
    kind: 'int',
    unit: 'seconds',
    default: conversationDefaults.chunkMs / unitMs.seconds,
    min: 1,
    max: maxTimeoutSeconds,
  },
  // 语义检索的向量服务（检索历史消息，见 history/embedding.ts）：地址和模型都填了才启用。两个前缀的默认值是
  // EmbeddingGemma 2 模型卡的写法（拼的时候和正文隔一个空格，所以这里不带末尾的空格）；设置文件里写成空的是不要
  // 前缀（keepEmpty）
  { name: 'LUOLI_EMBEDDING_BASE_URL', group: 'model', kind: 'url' },
  { name: 'LUOLI_EMBEDDING_MODEL', group: 'model', kind: 'text' },
  { name: 'LUOLI_EMBEDDING_API_KEY', group: 'model', kind: 'secret' },
  {
    name: 'LUOLI_EMBEDDING_QUERY_PREFIX',
    group: 'model',
    kind: 'text',
    default: 'task: search result | query:',
    maxChars: 200,
    keepEmpty: true,
  },
  {
    name: 'LUOLI_EMBEDDING_DOCUMENT_PREFIX',
    group: 'model',
    kind: 'text',
    default: 'title: none | text:',
    maxChars: 200,
    keepEmpty: true,
  },
  // 回复。步数为 1 时第一步就是收尾步：模型一次工具都没调过，却被告知已到上限
  {
    name: 'LUOLI_MAX_STEPS',
    group: 'reply',
    kind: 'int',
    default: conversationDefaults.maxSteps,
    min: 2,
  },
  {
    name: 'LUOLI_REPLY_TIMEOUT',
    group: 'reply',
    kind: 'int',
    unit: 'seconds',
    default: conversationDefaults.replyMs / unitMs.seconds,
    min: 1,
    max: maxTimeoutSeconds,
  },
  {
    name: 'LUOLI_TOOL_TIMEOUT',
    group: 'reply',
    kind: 'int',
    unit: 'seconds',
    default: conversationDefaults.toolMs / unitMs.seconds,
    min: 1,
    max: maxTimeoutSeconds,
  },
  {
    name: 'LUOLI_TOOL_HISTORY_CHARS',
    group: 'reply',
    kind: 'int',
    default: conversationDefaults.toolHistoryChars,
    min: 1,
  },
  {
    name: 'LUOLI_IDLE_MINUTES',
    group: 'reply',
    kind: 'int',
    unit: 'minutes',
    default: segmentDefaults.idleMs / unitMs.minutes,
    min: 1,
  },
  {
    name: 'LUOLI_COMPRESS_TOKENS',
    group: 'reply',
    kind: 'int',
    default: segmentDefaults.compressTokens,
    min: 1,
  },
  {
    name: 'LUOLI_KEEP_MESSAGES',
    group: 'reply',
    kind: 'int',
    default: segmentDefaults.keepMessages,
    min: 1,
  },
  {
    name: 'LUOLI_SUMMARY_MAX_CHARS',
    group: 'reply',
    kind: 'int',
    default: segmentDefaults.summaryMaxChars,
    min: 1,
  },
  // 记忆（ADR-0019）：关着时回复的请求末尾不带记忆，也不给记忆的三个工具；已有的记忆留着
  { name: 'LUOLI_MEMORY', group: 'reply', kind: 'switch', default: conversationDefaults.memory },
  // 切段时整理记忆（ADR-0026）：空闲切段、压缩时写摘要之前先整理一次记忆。记忆的总开关关着、三个记忆工具都关着
  // 时不整理
  { name: 'LUOLI_MEMORY_CURATE', group: 'reply', kind: 'switch', default: true },
  // 定期合并久远的记忆：每天 04:00 把 14 天前的事件合并成往事（见 memories/merge.ts）。记忆的总开关关着时不合并；
  // 面板的「合并往事」不看这两个开关
  { name: 'LUOLI_MEMORY_MERGE', group: 'reply', kind: 'switch', default: true },
  // 图像描述生成：开着时图片放进描述的队列，由回复所用的模型另写一段描述（核心的 captions.ts）
  { name: 'LUOLI_IMAGE_CAPTIONS', group: 'reply', kind: 'switch', default: true },
  // worker：开着时给分派、中止 worker 的工具（见 worker/tool.ts）；关着时不给，请求和没有这个功能时相同
  { name: 'LUOLI_WORKER', group: 'reply', kind: 'switch', default: true },
  // Telegram：不管设没设 Bot token 都解析、检查（面板里总能看、能改）
  { name: 'LUOLI_TELEGRAM_CHATS', group: 'telegram', kind: 'ids', default: [] },
  { name: 'LUOLI_TELEGRAM_USERS', group: 'telegram', kind: 'ids', default: [] },
  // owner：群里的 /compact、/clear、/dismiss 和插件标明仅限 owner 的指令只有这个用户能用；未设置时谁都不能用。不要求在
  // LUOLI_TELEGRAM_USERS 里
  { name: 'LUOLI_TELEGRAM_OWNER', group: 'telegram', kind: 'text', format: 'user-id' },
  { name: 'LUOLI_WAKE_WORDS', group: 'telegram', kind: 'words', default: ['nori'] },
  // 等待合并：触发后这么久内没有新消息才开始生成；最长等待：从第一条触发算起最多等这么久
  {
    name: 'LUOLI_TELEGRAM_WAIT_SECONDS',
    group: 'telegram',
    kind: 'int',
    unit: 'seconds',
    default: 2,
    min: 1,
    max: 60,
  },
  {
    name: 'LUOLI_TELEGRAM_MAX_WAIT_SECONDS',
    group: 'telegram',
    kind: 'int',
    unit: 'seconds',
    default: 8,
    min: 1,
    max: 120,
  },
  {
    name: 'LUOLI_TELEGRAM_STALE_MINUTES',
    group: 'telegram',
    kind: 'int',
    unit: 'minutes',
    default: 60,
    min: 1,
  },
  { name: 'LUOLI_TELEGRAM_RICH', group: 'telegram', kind: 'switch', default: true },
  { name: 'LUOLI_TELEGRAM_USAGE', group: 'telegram', kind: 'switch', default: true },
  {
    name: 'LUOLI_TELEGRAM_ERROR_TEXT',
    group: 'telegram',
    kind: 'text',
    default: '（出了点问题，稍后再试）',
    maxChars: 1000,
  },
  // 账号：登录通知（ADR-0034）发给哪个 Telegram 用户（私聊）；未设置时不发。修改时须在 LUOLI_TELEGRAM_USERS 里
  // （见 settings.ts 的修改），启动时、以后从白名单里删掉不查
  { name: 'LUOLI_LOGIN_NOTIFY', group: 'account', kind: 'text', format: 'private-user' },
] as const satisfies readonly SettingDefinition[];

type Definitions = (typeof settingDefinitions)[number];

/** 设置的名字（环境变量名） */
export type SettingName = Definitions['name'];

/** 一项解析好的值：整数是数字（环境变量的单位），开关是布尔，两种列表是字符串数组，其余是字符串 */
type ValueOf<D> = D extends { kind: 'int' }
  ? number
  : D extends { kind: 'switch' }
    ? boolean
    : D extends { kind: 'ids' | 'words' }
      ? readonly string[]
      : D extends { default: string } | { systemUserDefault: true }
        ? string
        : string | undefined;

/** 全部设置解析好的值。必填的两项合并以后一定有值；API key、附加请求头未设置时是 undefined */
export type SettingValues = { [D in Definitions as D['name']]: ValueOf<D> };

const byName = new Map<string, SettingDefinition>(
  settingDefinitions.map((definition) => [definition.name, definition]),
);

/** 是原有的项之一（插件的项不算） */
export function isSettingName(name: string): name is SettingName {
  return byName.has(name);
}

export function definitionOf(name: SettingName): SettingDefinition {
  return byName.get(name)!;
}

/**
 * 插件的一项的定义（ADR-0023）：定义表里的一项（分组是 tools，都不是必填），加上给人看的名称、说明，
 * 属于哪个插件、哪个服务。由插件的声明推出来（见 plugin-settings.ts）
 */
export type PluginSettingDefinition = SettingDefinition & {
  readonly group: 'tools';
  /** 给人看的名称（插件声明的；服务的两项限制由服务端给） */
  readonly title: string;
  /** 插件的设置项的一句说明 */
  readonly desc?: string;
  /**
   * 显示用的单位：插件的设置项声明了时有；服务的两项限制是「次」「分钟」。和 int 的 unit（换算成毫秒用的）
   * 不是一回事
   */
  readonly displayUnit?: string;
  /** 插件的整数设置项声明了步长时有：面板里数字框的加减钮一次加减多少（只给人用，不参与校验） */
  readonly step?: number;
  readonly owner: SettingOwner;
  /** 能由文件给出的凭据：自己没有值时读这个环境变量指的文件（这个环境变量是启动项） */
  readonly fileEnv?: string;
};

/**
 * 定义表（ADR-0023）：原有的项在前，插件的项在后（照插件名的先后）。启动时由找到的插件建一次，插件注册、
 * 卸载工具和服务时换一份（ADR-0030）；解析、校验、写设置文件、接口里列出各项都照它
 */
export type SettingCatalog = {
  /** 全部的项，照表里的次序 */
  readonly definitions: readonly SettingDefinition[];
  /** 插件的项，照表里的次序 */
  readonly plugin: readonly PluginSettingDefinition[];
  /** 一项的定义；不在表里时 undefined */
  get(name: string): SettingDefinition | undefined;
  /** 插件的一项的定义；不是插件的项时 undefined */
  pluginOf(name: string): PluginSettingDefinition | undefined;
};

/**
 * 建定义表：原有的项加上插件的项。插件的项和原有的项、彼此之间重名时抛错（插件的声明在启动时已经查过，
 * 走到这里不该重名）
 */
export function createCatalog(plugin: readonly PluginSettingDefinition[] = []): SettingCatalog {
  const definitions: readonly SettingDefinition[] = [...settingDefinitions, ...plugin];
  const all = new Map(definitions.map((definition) => [definition.name, definition]));
  if (all.size !== definitions.length) throw new Error('设置的名字重复');
  const plugins = new Map(plugin.map((definition) => [definition.name, definition]));
  return {
    definitions,
    plugin: [...plugin],
    get: (name) => all.get(name),
    pluginOf: (name) => plugins.get(name),
  };
}

/** 只有原有的项的定义表（没有插件时） */
export const coreCatalog: SettingCatalog = createCatalog();

/**
 * 一项校验不过的原因：代号加上要填进说明的数。代号会经接口带给面板，面板认得的换成自己的说法。
 * required、wait-order、max-wait-order 是合并以后才查的（两项之间的约束）；ids 不带第几项时是一个 id 的项
 * （LUOLI_LOGIN_NOTIFY、LUOLI_TELEGRAM_OWNER）；not-private-user 是 LUOLI_LOGIN_NOTIFY 不是正整数，或者修改时不在 LUOLI_TELEGRAM_USERS 里；unknown、startup、comma
 * 只出在运行中修改（PATCH /api/settings）和测试连接、测试凭据时；type 也出在这几处，另外换定义（插件注册以后）时
 * 设置文件里留着的值不是字符串也是它（见 Settings 的 define）；not-testable 只出在测试连接、测试凭据时
 * （说法由那两处给：不是这个服务、工具的凭据，没有声明测试方法等；unknown 带 text 时是没有这个服务、工具）；
 * config（一个服务的
 * 凭据一起检查没过，ADR-0023；text 是检查给的那句话，不带值、路径）只出在修改时；control-multiline 是多行的
 * 项里有换行以外的控制字符（别的项是 control）。header-line、header-escape、header-ascii、header-reserved、
 * header-duplicate 只出在附加请求头（见 model-headers.ts）：带第几行或请求头的名称，不带值。masked-url 只出在
 * 修改和测试连接：地址里有写成 *** 的部分、又不是原样送回的抹过的样子（见 mask-url.ts）。timezone 是 LUOLI_TIMEZONE
 * 不是认得的时区（见 time-zone.ts 的 timeZoneName）。最后九个只出在模型来源（见 model-sources.ts），意思见 types.ts
 * 的 SettingProblemCode
 */
export type SettingProblem =
  | { code: 'unknown'; text?: string }
  | { code: 'startup' }
  | { code: 'not-testable'; text?: string }
  | { code: 'config'; text: string }
  | { code: 'type' }
  | { code: 'comma' }
  | { code: 'max-wait-order' }
  | { code: 'required' }
  | { code: 'url' }
  | { code: 'url-scheme' }
  | { code: 'masked-url' }
  | { code: 'int-range'; min: number; max: number }
  | { code: 'int-min'; min: number }
  | { code: 'int-options'; options: number[] }
  | { code: 'switch' }
  | { code: 'words' }
  | { code: 'ids'; item?: number }
  | { code: 'not-private-user' }
  | { code: 'timezone' }
  | { code: 'too-long'; max: number }
  | { code: 'control' }
  | { code: 'control-multiline' }
  | { code: 'header-line'; line: number }
  | { code: 'header-escape'; line: number }
  | { code: 'header-ascii'; line: number }
  | { code: 'header-reserved'; header: string }
  | { code: 'header-duplicate'; header: string }
  | { code: 'wait-order' }
  | { code: 'name-taken' }
  | { code: 'context-limit' }
  | { code: 'too-many'; max: number; text: string }
  | { code: 'no-images' }
  | { code: 'last-source' }
  | { code: 'model-in-use' }
  | { code: 'order-stale' }
  | { code: 'source-missing' }
  | { code: 'model-missing' };

/** 原因的说法（不带变量名；启动时前面接变量名和一个空格）。不回显值 */
export function problemText(problem: SettingProblem): string {
  switch (problem.code) {
    case 'unknown':
    case 'not-testable':
      return problem.text ?? '不认识的项';
    case 'startup':
      return '是启动项，不可在运行中修改';
    case 'config':
      return problem.text;
    case 'type':
      return '值的类型有误';
    case 'comma':
      return '不可包含逗号';
    case 'max-wait-order':
      return '不可小于 LUOLI_TELEGRAM_WAIT_SECONDS';
    case 'required':
      return '须填写';
    case 'url':
      return '不是合法的 URL';
    case 'url-scheme':
      return '须以 http:// 或 https:// 开头';
    case 'masked-url':
      return '地址中的 *** 是隐藏的原值，请填写完整的地址';
    case 'int-range':
      return `须为 ${problem.min} 至 ${problem.max} 之间的整数`;
    case 'int-min':
      return `须为不小于 ${problem.min} 的整数`;
    case 'int-options':
      return `仅可为 ${problem.options.slice(0, -1).join('、')} 或 ${problem.options.at(-1)}`;
    case 'switch':
      return '仅可为 on 或 off';
    case 'words':
      return '须至少包含一个唤醒词';
    case 'ids':
      return problem.item === undefined ? '不是数字 id' : `第 ${problem.item} 项不是数字 id`;
    case 'not-private-user':
      return '须为允许私聊的用户';
    case 'timezone':
      return '时区无效';
    case 'too-long':
      return `不可超过 ${problem.max} 个字符`;
    case 'control':
      return '不可包含换行等控制字符';
    case 'control-multiline':
      return '不可包含换行以外的控制字符';
    case 'header-line':
      return `第 ${problem.line} 行须写作「名称: 值」`;
    case 'header-escape':
      return `第 ${problem.line} 行的值含有 \\n；分行须换行，.env 中须写在双引号里`;
    case 'header-ascii':
      return `第 ${problem.line} 行的值仅可包含 ASCII 字符`;
    case 'header-reserved':
      return `${problem.header} 不可写在附加请求头中`;
    case 'header-duplicate':
      return `请求头 ${problem.header} 重复`;
    case 'wait-order':
      return '不可大于 LUOLI_TELEGRAM_MAX_WAIT_SECONDS';
    case 'name-taken':
      return '此名称已在使用';
    case 'context-limit':
      return '须为 1000 的整数倍，且不小于 1000';
    case 'too-many':
      return problem.text;
    case 'no-images':
      return '不支持图片';
    case 'last-source':
      return '须至少保留一个来源';
    case 'model-in-use':
      return '使用中的模型无法移除';
    case 'order-stale':
      return '来源已有变动，请重新调整顺序';
    case 'source-missing':
      return '此来源已不存在';
    case 'model-missing':
      return '此模型已不存在';
  }
}

/**
 * 接口送来的值换成原始值的写法（和 .env 里一样的字符串），之后照启动时的规矩解析、校验。
 * 值的写法同 GET /api/settings 的 items：整数给数字（写成十进制），开关给布尔（写成 on、off），
 * 两种列表给字符串数组（用逗号连起来；项里不能有逗号，那是分隔符），文字、地址、密钥给字符串。
 * 类型不对时给出原因（type、comma）
 */
export function rawFromValue(
  definition: SettingDefinition,
  value: unknown,
): { ok: true; raw: string } | { ok: false; problem: SettingProblem } {
  const type = { ok: false, problem: { code: 'type' } } as const;
  switch (definition.kind) {
    case 'int':
      // BigInt 写出十进制（很大的数不写成 1e+21），之后照范围报错
      return typeof value === 'number' && Number.isInteger(value)
        ? { ok: true, raw: BigInt(value).toString() }
        : type;
    case 'switch':
      return typeof value === 'boolean' ? { ok: true, raw: value ? 'on' : 'off' } : type;
    case 'ids':
    case 'words':
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) return type;
      if ((value as string[]).some((item) => item.includes(','))) {
        return { ok: false, problem: { code: 'comma' } };
      }
      return { ok: true, raw: value.join(',') };
    case 'text':
    case 'url':
    case 'secret':
      return typeof value === 'string' ? { ok: true, raw: value } : type;
  }
}

/** 原始值规整：去掉首尾空白；没有、空的算未设置（undefined） */
export function normalizeRaw(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * 规范的写法（写进设置文件、比较有没有变化时用）：先规整（见 normalizeRaw）；多行的再把 \r\n、\r 换成 \n；
 * 两种列表再换成解析以后的样子（id 去掉前导零等、去重；唤醒词去掉首尾空白、转小写、去掉空的），用逗号连起来；
 * 一个用户 id、时区换成解析以后的样子（去掉前导零；时区的规范写法）。
 * 未设置（空的，含规范以后一项都没有的列表）是 undefined；不合规的照规整过的原样
 */
export function canonicalRaw(
  definition: SettingDefinition,
  raw: string | undefined,
): string | undefined {
  const normalized = normalizeRaw(raw);
  if (normalized === undefined) return undefined;
  if (isMultiline(definition)) return normalizeNewlines(normalized);
  if (definition.kind === 'text' && definition.format !== undefined) {
    const parsed = parseValue(definition, normalized);
    return parsed.ok ? (parsed.value as string) : normalized;
  }
  const { kind } = definition;
  if (kind !== 'ids' && kind !== 'words') return normalized;
  const parsed = parseValue(definition, normalized);
  return parsed.ok ? normalizeRaw((parsed.value as readonly string[]).join(',')) : normalized;
}

// 控制字符（含换行、制表符）和 Unicode 的行、段分隔符
const controlChars = /[\p{Cc}\u2028\u2029]/u;

/** 值可以有换行（插件的多行凭据） */
export function isMultiline(definition: SettingDefinition): boolean {
  return (definition.kind === 'text' || definition.kind === 'secret') && !!definition.multiline;
}

/** \r\n、\r 换成 \n */
const normalizeNewlines = (text: string) => text.replace(/\r\n?/g, '\n');

export type ParseResult<V> = { ok: true; value: V } | { ok: false; problem: SettingProblem };

/**
 * 照一项的定义（原有的、插件的都是）解析一个已经规整过、不为空的原始值（见 normalizeRaw）：先查控制字符、长度，再按
 * 类型查，合规时给出解析好的值。多行的先把 \r\n、\r 换成 \n，换行可以有，解析好的值是换过的。original 是规整之前的原文（附加请求头报的行号照它数，见 leadingBlankLines）；不给时照 raw 数
 */
export function parseValue(
  definition: SettingDefinition,
  raw: string,
  original?: string,
): ParseResult<unknown> {
  const multiline = isMultiline(definition);
  const text = multiline ? normalizeNewlines(raw) : raw;
  // 多行的值里换行（\n）可以有，别的控制字符照旧不许
  if (controlChars.test(multiline ? text.replaceAll('\n', '') : text)) {
    return { ok: false, problem: { code: multiline ? 'control-multiline' : 'control' } };
  }
  const maxChars = definition.maxChars ?? maxValueChars;
  if ([...text].length > maxChars)
    return { ok: false, problem: { code: 'too-long', max: maxChars } };
  switch (definition.kind) {
    case 'text':
      if (definition.format === 'user-id' || definition.format === 'private-user') {
        return parseUserId(text, definition.format);
      }
      if (definition.format === 'timezone') {
        const name = timeZoneName(text);
        return name === undefined
          ? { ok: false, problem: { code: 'timezone' } }
          : { ok: true, value: name };
      }
      return { ok: true, value: text };
    case 'secret': {
      const problem =
        definition.format === 'headers'
          ? checkModelHeaders(text, leadingBlankLines(original))
          : undefined;
      return problem ? { ok: false, problem } : { ok: true, value: text };
    }
    case 'url': {
      if (!URL.canParse(raw)) return { ok: false, problem: { code: 'url' } };
      const { protocol } = new URL(raw);
      if (protocol !== 'http:' && protocol !== 'https:') {
        return { ok: false, problem: { code: 'url-scheme' } };
      }
      return { ok: true, value: raw };
    }
    case 'int': {
      const { min, max, unit, options } = definition;
      const value = Number(raw);
      const scaled = value * (unit ? unitMs[unit] : 1);
      const inRange =
        /^\d+$/.test(raw) &&
        value >= min &&
        (max === undefined || value <= max) &&
        Number.isSafeInteger(scaled);
      if (inRange && options && !options.includes(value)) {
        return { ok: false, problem: { code: 'int-options', options: [...options] } };
      }
      if (inRange) return { ok: true, value };
      if (options) return { ok: false, problem: { code: 'int-options', options: [...options] } };
      return {
        ok: false,
        problem: max === undefined ? { code: 'int-min', min } : { code: 'int-range', min, max },
      };
    }
    case 'switch':
      if (raw === 'on') return { ok: true, value: true };
      if (raw === 'off') return { ok: true, value: false };
      return { ok: false, problem: { code: 'switch' } };
    case 'ids': {
      // 规范成与 String(chat.id) 相同的写法（去掉前导零、-0），去重；第几项按逗号隔开的位置数（空的也算）
      const ids = new Set<string>();
      for (const [index, item] of raw.split(',').entries()) {
        const id = item.trim();
        if (!id) continue;
        if (!/^-?\d+$/.test(id)) return { ok: false, problem: { code: 'ids', item: index + 1 } };
        ids.add(BigInt(id).toString());
      }
      return { ok: true, value: [...ids] };
    }
    case 'words': {
      const words = raw
        .split(',')
        .map((word) => word.trim().toLowerCase())
        .filter(Boolean);
      if (words.length === 0) return { ok: false, problem: { code: 'words' } };
      return { ok: true, value: words };
    }
  }
}

/**
 * 一个 Telegram 用户 id：不是数字时同 id 的列表的报法（不带第几项）；是数字但不是正整数（群、频道的 id 是负的）时，
 * 须是允许私聊的用户的那一项（private-user）报不是能私聊的用户，别的同不是数字
 */
function parseUserId(raw: string, format: 'user-id' | 'private-user'): ParseResult<unknown> {
  if (!/^-?\d+$/.test(raw)) return { ok: false, problem: { code: 'ids' } };
  const id = BigInt(raw);
  if (id <= 0n) {
    return { ok: false, problem: { code: format === 'user-id' ? 'ids' : 'not-private-user' } };
  }
  return { ok: true, value: id.toString() };
}

/** 一项的默认值；没有默认值的（必填的两项、API key、附加请求头）是 undefined */
export function defaultOf<N extends SettingName>(
  name: N,
  systemUser: () => string,
): SettingValues[N] {
  return defaultFor(definitionOf(name), systemUser) as SettingValues[N];
}

/** 照一项的定义取默认值（插件的项也用它）：同 defaultOf；凭据没有默认值，是 undefined */
export function defaultFor(definition: SettingDefinition, systemUser: () => string): unknown {
  if (definition.kind === 'text' && definition.systemUserDefault) return systemUser();
  return 'default' in definition ? definition.default : undefined;
}
