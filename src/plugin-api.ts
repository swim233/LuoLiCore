// 插件的入口文件（ADR-0014、ADR-0030）：plugins/ 下的插件经 @luoli/plugin-api（tsconfig 的路径别名，指向这个
// 文件）引核心服务的东西，此外只引 node 模块、自己目录里的文件和包。能引的包：仓库里的插件是根 package.json
// 声明的依赖（lint 规则保证）；数据目录的插件在仓库外面，只有 zod、cordis 引得到（见 server/plugin-host/hooks.ts）。
// 以后插件要单独打包时，把这个文件换成一个包就行。
// 这里只转出核心、安全请求（src/net/）里插件用得到的东西，用到新的再加，另外给 cordis 的 Context 挂上核心服务
// 提供的几样的类型（文末）；这个文件只引这两处和 cordis 的类型，不引前端、服务的代码。插件的测试另有
// src/plugin-test-api.ts
import type {} from 'cordis';
import type {
  Logger,
  ToolContext,
  ToolDefinition,
  ToolQuota,
  ToolSettingValue,
} from './core/index.js';
import type { Requester } from './net/index.js';

export {
  defineTool,
  describeImage,
  durationText,
  imageSize,
  isSupportedImage,
  TextAndImages,
  ToolError,
  type Logger,
  type NewFile,
  type ToolContext,
  type ToolDefinition,
  type ToolQuota,
  type ToolSettingValue,
} from './core/index.js';
export {
  createRequester,
  decodeText,
  defaultUserAgents,
  FetchError,
  type FetchErrorKind,
  type FetchResponse,
  type PostOptions,
  type Requester,
} from './net/index.js';

/**
 * 服务的凭据：只含声明里 env 列出的那几个，值都不为空（由文件给出的凭据是文件的内容）。
 * 取自合并以后的设置（设置文件的盖过环境变量）
 */
export type ServiceEnv = Readonly<Record<string, string>>;

/** 写在声明里的认证：把凭据 env 的值（前面加上 prefix，如 `Bearer `）放进请求头 header */
export type HeaderAuth = {
  readonly type: 'header';
  /** 请求头的名字，如 `Authorization`、`X-Api-Key` */
  readonly header: string;
  /** 放进请求头的凭据，须列在服务的 env 里 */
  readonly env: string;
  readonly prefix?: string;
};

/**
 * 插件自己写的认证（如要签名的）。服务启动时调用一次 setup：拿到这个服务的凭据，可以检查配置，
 * 配置有误时抛 ServiceConfigError（核心服务据此不装这个服务、提示一行）。setup 返回的函数在每次请求前由服务层调用，
 * 拿到当前时间（由服务层给，测试里能换），返回要贴的请求头
 */
export type CustomAuth = {
  readonly type: 'custom';
  readonly setup: (env: ServiceEnv) => (request: { now: Date }) => Readonly<Record<string, string>>;
};

/** 服务放行的一个接口：只有 GET */
export type ServiceEndpoint = {
  /** 接口 id：小写字母、数字、下划线，以字母开头，服务内不重复；文档里这一节是 <id>.md */
  readonly id: string;
  /** 给人看的名称，如「实时天气」 */
  readonly title: string;
  /**
   * 路径，以 / 开头，接在服务的地址后面。路径参数单独占一段，写成 {名字}，
   * 如 `/weather/v1/current/{latitude}/{longitude}`
   */
  readonly path: string;
  /** 允许的查询参数的名字；不在这里、也不是路径参数的参数一律拒绝 */
  readonly query: readonly string[];
};

/**
 * defineService 的结果，插件安装时经 ctx.services.register 注册。服务是洛璃能调用的一个外部接口提供方（ADR-0014）：
 * 洛璃先读文档，再经服务层调放行的接口；凭据贴在请求上，她看不到
 */
export type ServiceDefinition = {
  /** 服务名：小写字母、数字、下划线，以字母开头，全部插件里不能重复 */
  readonly name: string;
  /** 给人看的名称，如「和风天气」 */
  readonly title: string;
  /** 一句话的简介，写进工具说明，告诉洛璃有这个服务、能做什么 */
  readonly summary: string;
  /**
   * 必需的凭据：每个名字都要在所属插件的 credentials 里声明。缺任何一个（空字符串算缺），这个服务不装，
   * 启动时提示一行
   */
  readonly env: readonly string[];
  /**
   * 地址（http、https，可以带路径，不带查询串），接口的路径接在后面。可以由凭据算出来；
   * 算不出来时抛 ServiceConfigError
   */
  readonly baseUrl: string | ((env: ServiceEnv) => string);
  /** 认证；不写时请求不带凭据 */
  readonly auth?: HeaderAuth | CustomAuth;
  readonly endpoints: readonly ServiceEndpoint[];
  /**
   * 护栏的默认值，两个都是正整数。每个服务自动有两项设置（ADR-0023），名字由服务名转大写推出：
   * `<服务名>_MAX_REQUESTS_PER_DAY`（1 到 1000000）、`<服务名>_MIN_INTERVAL_MINUTES`（1 到 10080），
   * 实际用的是这两项设置的值（另有开关 `<服务名>_ENABLED`）
   */
  readonly limits: {
    /** 最短多久查一次（秒）。给监听的引擎用；设置里换成分钟、向上取整 */
    readonly minIntervalSeconds: number;
    /** 每天最多发多少次请求（按服务器的时区算一天），到了当天不再发 */
    readonly maxRequestsPerDay: number;
  };
  /**
   * 文档目录（写给洛璃看的），如 `new URL('./docs/', import.meta.url)`：
   * `overview.md` 是总说明，每个接口一个 `<接口 id>.md`
   */
  readonly docs: URL;
  /**
   * 怎么测试凭据（ADR-0023）：面板里填完凭据点「测试」时，用当前填的值请求一次这个接口（2xx 算通）。
   * endpoint 是放行的接口之一，params 照 call_service 的写法、要过这个接口的参数检查。计入当天的请求数。
   * 不写时这个服务不能测试
   */
  readonly probe?: {
    readonly endpoint: string;
    readonly params?: Readonly<Record<string, string | number | boolean>>;
  };
};

/**
 * 服务的配置有误（凭据的值不对、私钥不是 Ed25519 的……）。说明里写清是哪一项，
 * 不带任何凭据的值、密钥的内容。说得出是哪个凭据的问题时写在 variable 里（变量名）：面板保存凭据没过检查时，
 * 原因记在那一项上
 */
export class ServiceConfigError extends Error {
  readonly variable?: string;
  constructor(message: string, options: { variable?: string } = {}) {
    super(message);
    this.name = 'ServiceConfigError';
    if (options.variable !== undefined) this.variable = options.variable;
  }
}

/** 定义一个服务，插件安装时注册（ADR-0030）。定义有误时注册失败，这个插件装不上 */
export function defineService(definition: ServiceDefinition): ServiceDefinition {
  return {
    ...definition,
    env: [...definition.env],
    endpoints: definition.endpoints.map((endpoint) => ({
      ...endpoint,
      query: [...endpoint.query],
    })),
    limits: { ...definition.limits },
    ...(definition.probe
      ? {
          probe: {
            endpoint: definition.probe.endpoint,
            ...(definition.probe.params ? { params: { ...definition.probe.params } } : {}),
          },
        }
      : {}),
  };
}

// ─── 插件（ADR-0030）───────────────────────────────────────────────────────────
// 插件是 cordis 的插件：入口 plugins/<目录>/index.ts 静态导出 name、Config（Zod 4 的 z.object：字符串是凭据，
// 整数是整数设置项，布尔是开关；名称、说明等写进 .meta()，见 PluginConfigMeta）、inject（要用 ctx 上的哪几样），
// 和 apply(ctx, config)。apply 里经下面这几样注册工具、服务、计数、设置项的状态；插件卸载、按新的配置重新
// 安装时，注册的东西自动撤销。实现在核心服务里（插件不引）

/** Config 里每一项的 .meta() 认的键；整个对象的 .meta() 写插件的名称（title）和简介（description） */
export type PluginConfigMeta = {
  /** 给人看的名称（必填） */
  title: string;
  /** 一句说明 */
  description?: string;
  /** 凭据：是密钥（只写不读，接口里只给有没有设置） */
  secret?: boolean;
  /** 凭据：值可以有换行（如私钥的 PEM），最多 16000 个字符 */
  multiline?: boolean;
  /**
   * 凭据：自己没有值时由这个环境变量（启动项）指的文件给出，读文件由核心服务做。插件经 config 拿不到这样读来的
   * 值：服务、工具要的凭据由核心服务经 env 交给它们
   */
  fileEnv?: string;
  /** 整数设置项：显示用的单位，如「次」 */
  unit?: string;
  /** 整数设置项：面板里数字框的加减钮一次加减多少（正整数） */
  step?: number;
};

/**
 * 一个要凭据的工具怎么测试凭据（ADR-0023）：面板里填完凭据点「测试」时，核心服务用当前填的值调它一次。
 * 用给它的凭据值（env：这个工具声明的那几项，都不为空）做一次最小的真实请求：成功就正常返回；不通就抛
 * ToolError，说明是给人看的一句话（不带凭据的值、地址）。最长 30 秒，客户端断开、到时间都经 signal 中止。
 * settings 是这个插件的设置项此刻的值，quota 是这个工具每天的计数口子（注册了计数时，同工具执行时的 ctx）
 */
export type ToolProbeRun = (context: {
  env: Readonly<Record<string, string>>;
  signal: AbortSignal;
  logger: Logger;
  settings: Readonly<Record<string, ToolSettingValue>>;
  quota?: ToolQuota;
}) => Promise<void> | void;

/** 只有哪几种 Telegram 会话有一个工具：群；群，和 owner（在核心服务的设置里填写的那个用户）自己的私聊 */
export type TelegramScope = 'groups' | 'groups-and-owner';

/** 注册工具时写明的、和会话有关的两项（见 ToolRegistry 的 register） */
export type ToolPlacement = {
  readonly telegramOnly?: TelegramScope;
  readonly messageIds?: boolean;
};

/** ctx.tools：注册工具 */
export interface ToolRegistry {
  /**
   * 注册一个工具（defineTool 的结果）。工具名不可与核心服务的工具、别的插件的工具重名；env 里的凭据须是本插件
   * Config 里的字符串项。发给模型时插件之间照插件名排，插件里照注册的先后。probe 是测试凭据的办法。
   * telegramOnly 给了时只有这几种 Telegram 会话有这个工具，别的会话和 worker 都没有。messageIds 为 true 时，有这个工具的
   * 会话里用户消息带着编号（<message> 标签的 id、reply_id），工具的参数可以照它认是哪一条。
   * 不合规时抛错，这个插件安装失败。返回撤销的函数（卸载时自动撤销）
   */
  register(tool: ToolDefinition, options?: ToolPlacement & { probe?: ToolProbeRun }): () => void;
}

/** ctx.services：注册外部服务（defineService 的结果） */
export interface ServiceRegistry {
  /** 服务名不可为 monitor、不可与别的服务重名，env 里的凭据须是本插件 Config 里的字符串项。返回撤销的函数 */
  register(service: ServiceDefinition): () => void;
}

/** ctx.quotas：给本插件的一个工具设每天的上限（按服务器的时区算一天，和服务的请求数记在一处，重启后接着算） */
export interface QuotaRegistry {
  /**
   * 先注册工具，再注册它的计数。setting 是上限：本插件 Config 里的一项整数；title 是给人看的名称，如「今日
   * 搜索」。返回计数的口子（同工具执行时的 ctx.quota）
   */
  register(tool: string, options: { setting: string; title: string }): ToolQuota;
}

/** ctx.statuses：设置项的状态和提示 */
export interface StatusRegistry {
  /**
   * 给本插件的一个设置项报一行状态（换行压成空格，最多 100 个字符），经设置的接口带给面板，显示在那一项下面。
   * 卸载时撤掉。不是本插件的设置项时丢掉
   */
  set(setting: string, text: string): void;
  /** 提示一句：核心服务的 stderr 与日志各一行 */
  notice(text: string): void;
}

/** 插件的指令执行时拿到的 */
export type PluginCommandRequest = {
  /** 指令所在的会话；Telegram 里这个聊天还没有会话、CLI 还没发过第一句时没有 */
  readonly conversationId?: string;
  readonly platform: 'telegram' | 'cli';
  /** 指令后面的文字（去掉首尾空白）；没有时是空字符串 */
  readonly args: string;
  /** 发指令的人（显示名） */
  readonly author: string;
  /** 30 秒到时、核心服务退出时中止 */
  readonly signal: AbortSignal;
};

/** 插件的一条指令 */
export type PluginCommand = {
  /** 一句说明（Telegram 的指令菜单里显示，最多 256 个字符，多的截掉） */
  readonly description: string;
  /**
   * 仅限 owner（在核心服务的设置里填写的那个 Telegram 用户）执行：在 Telegram 的群里、私聊里，别人发了都不执行，
   * 由核心服务回一句；没有填写 owner 时谁都不能执行。Telegram 的指令菜单里也只有 owner 看得到。CLI 不受限制。
   * 不写时谁都能执行
   */
  readonly ownerOnly?: boolean;
  /** 返回的文字作为回复发出（Telegram 里引用指令那条消息，排版同她的回复）；不返回、返回空白时不回复 */
  readonly run: (request: PluginCommandRequest) => Promise<string | void> | string | void;
};

/** ctx.commands：注册 `/名字` 指令，Telegram 和 CLI 都能用 */
export interface CommandRegistry {
  /**
   * 名字：小写字母、数字、下划线，字母开头，最多 32 个字符；不合规时抛错，这个插件安装失败。和内置的指令
   * （compact、clear、dismiss、usage、exit）、别的插件已注册的指令重名时，只有这一条不生效（插件照常安装，核心服务的终端
   * 打一行）。返回撤销的函数（卸载时自动撤销）
   */
  register(name: string, command: PluginCommand): () => void;
}

// ─── 核心服务的模块（ADR-0030）───────────────────────────────────────────────────
// 核心服务把自己的八个模块各包一层薄的接口挂在 ctx 上：插件在 inject 里写了模块名才能用（没写时调用抛错）。规矩
// 同底下的模块（上限、白名单、CLI 会话不能创建任务等），不为插件放宽。没成的返回 { ok: false, error }，error 是
// 一句原因；参数的类型不对时也是（「time 须为字符串」），没有返回失败的口子的方法（只读的）抛错。不是插件、未在
// inject 中声明时抛错；插件卸载、重新加载时，宿主等着做完的调用照常能用，撤掉以后再调抛错。经模块写下的事件、
// 任务、记忆记明来自哪个插件，日志带插件名。插件读不到密钥（模型的 API key、Bot token、插件和服务的凭据）。
// 插件安装时存储、任务、记忆已经准备好；会话管理（写事件要用）在插件装好以后才建，这之前写事件的等它，Telegram
// 也在插件装好以后才启动

/** 经模块做的一件事的结果：没成时 error 是一句原因 */
export type ModuleResult<T extends object = object> =
  ({ ok: true } & T) | { ok: false; error: string };

/** 一个会话的概况 */
export type ConversationInfo = {
  readonly id: string;
  /** telegram、web、cli */
  readonly platform: string;
  /** 标题：Telegram 群的群名、网页和 CLI 会话的标题（回复完成后可能换成生成的）；没有时没有 */
  readonly title?: string;
  /** Telegram 的聊天 id（群是负数，私聊是对方的用户 id）；别的平台没有 */
  readonly chatId?: string;
  /** 消息条数（含事件） */
  readonly messages: number;
  /** 段数 */
  readonly segments: number;
  /** 建立的时间（ISO） */
  readonly createdAt: string;
  /** 最后一条消息的时间（ISO）；没有消息时没有 */
  readonly lastMessageAt?: string;
};

/** 会话里的一条消息（给插件看的样子） */
export type ConversationMessage = {
  /** 序号：往前翻时 before 填最早那条的序号 */
  readonly seq: number;
  /** user：人发的；assistant：她的回复；event：事件（任务触发、插件写的等） */
  readonly kind: 'user' | 'assistant' | 'event';
  /** 人发的才有：发言人当时的显示名，有时有 id（不变）、用户名 */
  readonly author?: { readonly name: string; readonly id?: string; readonly username?: string };
  /** 事件才有：事件的类型（task、task-missed、monitor、monitor-failed、plugin、worker、worker-stopped、worker-voided） */
  readonly event?: string;
  /**
   * 文字：各段按顺序用换行连起来。图片写成「[图片]」，贴纸写成「[贴纸 😂]」（没有 emoji 时「[贴纸]」），别的文件写成
   * 「[文件]」；她的回复只有文字，工具调用不给
   */
  readonly text: string;
  /** 时间（ISO） */
  readonly createdAt: string;
};

/** 一页消息：按序号升序；hasMore 说明更早的还有没有 */
export type ConversationMessages = {
  readonly messages: readonly ConversationMessage[];
  readonly hasMore: boolean;
};

/** ctx.conversations：读会话（只读） */
export interface ConversationsModule {
  /** 一个会话的概况；没有这个会话时是 undefined */
  get(conversationId: string): Promise<ConversationInfo | undefined>;
  /** 全部会话的概况，按建立的先后；给了 platform 时只要这个平台的 */
  list(options?: { platform?: string }): Promise<ConversationInfo[]>;
  /**
   * 一个会话的消息，从最新的往前翻：before 给了时只要序号小于它的；limit 默认 50，最多 200（超出按 200，小于 1
   * 按 1）。移出了上下文的消息不给，也不占条数。没有这个会话时是 undefined
   */
  messages(
    conversationId: string,
    options?: { before?: number; limit?: number },
  ): Promise<ConversationMessages | undefined>;
}

/** ctx.sessions：往会话里写事件 */
export interface SessionsModule {
  /**
   * 往会话里写一条事件（同任务触发的事件，正文开头是「来自插件 {插件名}：」），text 去掉首尾空白以后不能为空，
   * 最多 4000 个字。reply 时写完让她回一次（和任务触发走同一条路）。会话所在平台的前端不收（如 Telegram 的群
   * 已移出白名单）时不写；reply 时会话所在的平台须能触发回复（CLI 会话、未启动或尚未连接的 Telegram 不能，
   * 返回失败、不写）。核心服务启动时会话管理在插件装好以后才建：apply 里等它会拖住启动
   */
  event(conversationId: string, text: string, options?: { reply?: boolean }): Promise<ModuleResult>;
}

/** 给插件看的一个任务 */
export type PluginTask = {
  /** 编号，如 #a3f9c2 */
  readonly ref: string;
  /** 触发时做什么 */
  readonly action: string;
  readonly kind: 'once' | 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'monitor';
  /** 时间写成的人话（同列出任务），如「每天 08:00」 */
  readonly schedule: string;
  /** 下次触发的时间（ISO）；监听任务没有 */
  readonly nextDueAt?: string;
  /** 由谁创建：发言人的显示名（有 uid 时后面括号里写上，如「小明（uid 42）」），插件创建的是「插件 {插件名}」 */
  readonly createdBy: string;
  /** 由插件创建时是插件名 */
  readonly plugin?: string;
  readonly createdAt: string;
};

/** 创建定时任务：写法同创建任务的工具 */
export type PluginTaskInput = {
  /** 触发时做什么，一句话，最多 200 个字 */
  readonly action: string;
  readonly kind: 'once' | 'daily' | 'weekdays' | 'weekly' | 'monthly';
  /** once：本地时刻 YYYY-MM-DD HH:mm */
  readonly at?: string;
  /** 周期的：HH:mm */
  readonly time?: string;
  /** weekly：1–7，1 是周一 */
  readonly weekday?: number;
  /** monthly：1–31 */
  readonly day?: number;
  /** 周期的，可选：截止的日期 YYYY-MM-DD，含这一天 */
  readonly until?: string;
};

/** ctx.tasks：一个会话的任务 */
export interface TasksModule {
  /** 这个会话进行中的任务，按创建的先后（CLI 会话照常列出，没有任务） */
  list(conversationId: string): Promise<ModuleResult<{ tasks: PluginTask[] }>>;
  /**
   * 创建定时任务，记作由本插件创建。检查同创建任务的工具：会话须存在、不是 CLI 会话，每个会话最多 20 个进行中的
   * 任务，时间的写法。另照触发的规矩问会话所在平台的前端收不收（移出白名单的群、未启动的 Telegram 不建；
   * Telegram 尚未连接时先创建，连接后触发时再问）。不能创建监听任务
   */
  create(
    conversationId: string,
    input: PluginTaskInput,
  ): Promise<ModuleResult<{ task: PluginTask }>>;
  /** 取消这个会话进行中的一个任务（ref 如 #a3f9c2）。别的会话的任务算不存在 */
  cancel(conversationId: string, ref: string): Promise<ModuleResult<{ task: PluginTask }>>;
}

/** 给插件看的一条记忆 */
export type PluginMemory = {
  /** 编号，如 #a3f9c2 */
  readonly ref: string;
  readonly content: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** 是谁写的：assistant（她）、panel（面板）、curate（切段时的整理）、plugin:插件名 */
  readonly createdBy: string;
};

/**
 * ctx.memories：一个会话的记忆。owner 的私聊、网页、CLI 会话的合并成了一份（ADR-0042），对其中一个列出、新增的就是那
 * 一份。记忆功能关着（LUOLI_MEMORY）时都返回失败
 */
export interface MemoriesModule {
  /** 这个会话的全部记忆，按新增的先后 */
  list(conversationId: string): Promise<ModuleResult<{ memories: PluginMemory[] }>>;
  /**
   * 新增一条，记作由本插件新增。检查同记忆的工具：内容整理以后不能为空、最多 200 个字，每个会话最多 100 条（合并成的那一份
   * 200 条），内容相同的不重复记，成对的日期和星期要对得上
   */
  add(conversationId: string, content: string): Promise<ModuleResult<{ memory: PluginMemory }>>;
}

/** ctx.feeds：读监听任务保存的条目（只读，不发请求） */
export interface FeedsModule {
  /**
   * 读这个会话的一个监听任务（task 如 #a3f9c2）保存的条目，结果同 read_feed 的文字（由新到旧，按任务现在的监听
   * 范围过滤）。limit 是 1 到 20 条，默认 10；before 给了时只要序号小于它的。别的会话的任务算不存在
   */
  read(
    conversationId: string,
    task: string,
    options?: { limit?: number; before?: number },
  ): Promise<ModuleResult<{ text: string }>>;
}

/** 核心服务自己的一项设置的值 */
export type CoreSettingValue = string | number | boolean | readonly string[] | undefined;

/**
 * ctx.settings：读核心服务自己的设置（只读）。密钥（LUOLI_API_KEY、LUOLI_MODEL_HEADERS）读不到；LUOLI_BASE_URL、LUOLI_MODEL
 * 等模型的接口几项是排在第一的模型来源的；插件自己的项从 apply 的 config 拿
 */
export interface SettingsModule {
  /** 一项此刻的值；密钥、不是核心服务自己的项是 undefined */
  get(name: string): CoreSettingValue;
  /** 能读的各项此刻的值 */
  values(): Readonly<Record<string, CoreSettingValue>>;
  /**
   * 设置修改成功以后调用 listener，changed 是值变了的、能读的项；只有密钥、插件的项变了时不调用。插件卸载时自动
   * 撤掉。返回撤销的函数
   */
  subscribe(listener: (change: { readonly changed: readonly string[] }) => void): () => void;
}

/** ctx.http：安全请求 */
export interface HttpModule {
  /**
   * 创建一个请求器（同 createRequester：不连内网、本机的地址）。插件卸载时自动关闭。每调一次新建一个（连接池各自
   * 一份，卸载时才关）：在 apply 里建一个，反复用
   */
  requester(): Requester;
}

/** 管理一名成员：做什么、对谁（Telegram 的用户 id）、多久（分钟，仅 ban、mute；未填写时为永久） */
export type ManageMemberInput = {
  action: 'ban' | 'kick' | 'mute' | 'unban' | 'unmute';
  uid: string;
  minutes?: number | undefined;
};

/**
 * 删除消息：删哪几条。ids、from、last 填写且仅填写其中一项，编号是 Telegram 的 message_id。to 和 from 一同填写，最多到
 * 要求删除的那条前面一条，未填写时也到那里；last 是要求删除的那条之前最近的几条；uid 和 from 或 last 一同填写，只删这个用户发的，self 是她自己
 */
export type ManageMessagesInput = {
  action: 'delete';
  ids?: readonly number[] | undefined;
  from?: number | undefined;
  to?: number | undefined;
  last?: number | undefined;
  uid?: string | undefined;
};

/** ctx.telegram：经 bot 往白名单里的群、私聊发消息，管理成员，删除消息。发出的消息不进历史，她看不到 */
export interface TelegramModule {
  /**
   * 发一段文字，排版同她的回复（富文本的开关照旧，长的分成几条）；replyTo 是这个聊天里要回复（引用）的那条
   * 消息的 id。返回发出的各条消息的 id。chatId 是群的 id（负数）或私聊对方的用户 id，须在白名单中
   */
  send(
    chatId: string | number,
    text: string,
    options?: { replyTo?: number },
  ): Promise<ModuleResult<{ messageIds: number[] }>>;
  /** 把本插件经 send 发出的一条消息换成 text（纯文本）。仅本次启动后发出的 */
  edit(chatId: string | number, messageId: number, text: string): Promise<ModuleResult>;
  /** 删掉本插件经 send 发出的一条消息。仅本次启动后发出的 */
  delete(chatId: string | number, messageId: number): Promise<ModuleResult>;
  /**
   * 照这次回复的请求，在会话所在的群里管理一名成员（ADR-0048）。context 是工具执行时拿到的那一份：是不是 owner 要求的、
   * 是哪个群都从它看。ban、kick、mute 只发出带按钮的确认消息就返回，点击以后执行，结果作为本插件的事件写进会话；
   * unban、unmute 当场执行。text、error 是给模型看的字
   */
  manageMember(
    context: ToolContext,
    input: ManageMemberInput,
  ): Promise<ModuleResult<{ text: string }>>;
  /**
   * 照这次回复的请求，删除会话所在的群、owner 的私聊里的消息（ADR-0048）。规矩同 manageMember：发出带按钮的确认消息就返回，
   * 点击以后执行。删除了的移出她的上下文
   */
  manageMessages(
    context: ToolContext,
    input: ManageMessagesInput,
  ): Promise<ModuleResult<{ text: string }>>;
}

// ─── 回复前后的钩子、事件、定时器（ADR-0030）──────────────────────────────────────────
// 插件卸载、重新加载、按新的配置重新安装时：回复前的钩子当场不再问、事件不再送到、没到的定时器不再触发；正在跑的
// 钩子、事件的回调、定时器的回调先等它们做完（同工具调用、指令，合计最多 30 秒），再撤掉

/** 这次回复是什么引起的：有人发的消息（含合并回复里夹着任务的）、任务（定时、监听）、插件写的事件 */
export type ReplyCause = 'message' | 'task' | 'plugin';

/** 回复前的钩子拿到的：这一次回复的概况（只读） */
export type BeforeReplyContext = {
  /** 会话的概况（同 ctx.conversations.get），平台在里面 */
  readonly conversation: ConversationInfo;
  readonly cause: ReplyCause;
  /** 这一次清单里的工具名（关掉的不在里面；能分派 worker 时只归 worker 的也在，去掉了 worker 就没有） */
  readonly tools: readonly string[];
  /** 5 秒到时、这次回复被中止时中止 */
  readonly signal: AbortSignal;
};

/** 回复前的钩子对这一次回复的要求；什么都不要时不返回 */
export type BeforeReplyResult = {
  /** 这一次不带的工具：只能去掉 tools 里有的，不能加；各插件的合在一起 */
  readonly removeTools?: readonly string[];
  /**
   * 请求末尾加的一块文字，最多 4000 个字（超了这一块不加）：包在 <plugin name="插件名"> 标签里，排在记忆那一块
   * 后面，几个插件的照插件的次序。不进历史、不进给前端的流、不改 system，这一次的每一步、每次重试都带同一块
   */
  readonly tail?: string;
};

/** 要查地名的坐标（WGS-84，和手机给的一样） */
export type AddressQuery = {
  readonly latitude: number;
  readonly longitude: number;
  /** 不等了：到时、这次回复被中止 */
  readonly signal: AbortSignal;
};

/** 坐标查到的地方，查不到的项不给 */
export type AddressResult = {
  /** 省、直辖市 */
  readonly province?: string;
  /** 市。直辖市、省直辖的县没有这一级 */
  readonly city?: string;
  /** 区、县 */
  readonly district?: string;
  /** 附近的道路，只要路名 */
  readonly road?: string;
};

/** ctx.hooks：回复前的钩子、坐标查地名 */
export interface HookRegistry {
  /**
   * 每次回复（不含摘要、整理记忆）读完历史、发第一步之前问一次。各插件同时问，每个最多等 5 秒；抛错、到时的
   * 这一次什么都不加，回复照常。核心服务正在退出时不问。返回撤销的函数（卸载时自动撤销）
   */
  beforeReply(
    handler: (
      context: BeforeReplyContext,
    ) => BeforeReplyResult | void | Promise<BeforeReplyResult | void>,
  ): () => void;
  /**
   * 给核心服务查坐标在什么地方：她查询用户的位置时问，最多等 2 秒；她查询历史位置时，各处没有标记的地方也问，一次最多
   * 20 处，合计最多等 10 秒。几个插件都登记时只问第一个（照插件的次序）。
   * 这个插件有工具、又都被用户关着时不问。抛错、到时的当作没有查到；日志只记错误的 name 和 kind（是字符串时），不记
   * 原文，里面可能有坐标。返回撤销的函数（卸载时自动撤销）
   */
  address(
    handler: (query: AddressQuery) => AddressResult | void | Promise<AddressResult | void>,
  ): () => void;
}

/** 事件里的发言人（同 ConversationMessage 的 author） */
export type EventAuthor = {
  readonly name: string;
  readonly id?: string;
  readonly username?: string;
};

/** luoli/message：一条人发的消息记进会话以后（白名单外的、插件的指令不记，也就没有） */
export type IncomingMessageEvent = {
  readonly conversationId: string;
  readonly platform: string;
  readonly author?: EventAuthor;
  /** 文字段按顺序用换行连起来 */
  readonly text: string;
  readonly hasImages: boolean;
  /** 回复了某一条时：被回复的人（assistant 是回复了她） */
  readonly replyTo?: { readonly name: string; readonly id?: string; readonly assistant: boolean };
  readonly createdAt: string;
};

/** luoli/reply-end：一次回复结束（就是回复后的钩子） */
export type ReplyEndEvent = {
  readonly conversationId: string;
  readonly platform: string;
  /** completed：正常完成；aborted：被中止（含前端不再读）；failed：出错 */
  readonly outcome: 'completed' | 'aborted' | 'failed';
  /** 正常完成，但「自行决定」的回复回了约定的标记：没有发出、没有写进历史 */
  readonly discarded?: true;
  /**
   * 她回的文字：各步的合起来（段与段之间换行），不含思考；流中途重新生成时作废的那一截不算。出错、中止时是出错、
   * 中止之前已经输出的
   */
  readonly text: string;
  /** 调用了的工具，按先后；ok 是有没有成功拿到结果 */
  readonly tools: readonly { readonly name: string; readonly ok: boolean }[];
  /** 用量（各步之和，项同消息的用量）；正常完成、服务端报了时才有 */
  readonly usage?: {
    readonly input?: number;
    readonly output?: number;
    readonly total?: number;
    readonly cacheRead?: number;
    readonly reasoning?: number;
  };
};

/** 事件里的任务 */
export type EventTask = {
  /** 编号，如 #a3f9c2 */
  readonly ref: string;
  readonly action: string;
  /** 由谁创建：发言人的显示名（有 uid 时后面括号里写上，如「小明（uid 42）」），插件创建的是「插件 {插件名}」 */
  readonly createdBy: string;
  readonly plugin?: string;
};

/** luoli/task：任务的事件写进会话以后 */
export type TaskEvent = {
  readonly conversationId: string;
  readonly task: EventTask;
  /** 错过了（触发时核心服务没在运行，或没连上 Telegram）：写的是任务超时的事件，不会触发回复 */
  readonly missed: boolean;
};

/** luoli/monitor：监听的事件写进会话以后。不给获取到的数据 */
export type MonitorEvent = {
  readonly conversationId: string;
  /** description 是监听任务的描述（她写的那一份） */
  readonly task: EventTask & { readonly description: Readonly<Record<string, unknown>> };
  /** 连续执行失败（写的是监听失败的事件）；不是时是触发了 */
  readonly failed: boolean;
};

/** luoli/conversation-open：会话在这次运行里第一次被载入或新建 */
export type ConversationOpenEvent = {
  readonly conversation: ConversationInfo;
};

/** ctx.timer：插件卸载、重新加载、核心服务退出时自动停 */
export interface TimerService {
  /** ms 毫秒后调一次 callback（抛错只记日志）。返回取消的函数 */
  setTimeout(callback: () => unknown, ms: number): () => void;
  /** 每 ms 毫秒调一次 callback（抛错只记日志，照常接着走）。返回停掉的函数 */
  setInterval(callback: () => unknown, ms: number): () => void;
  /** 等 ms 毫秒。插件卸载、重新加载、核心服务退出时以中止的错误（AbortError）结束 */
  sleep(ms: number): Promise<void>;
}

declare module 'cordis' {
  interface Events {
    /** 一条人发的消息记进会话以后（ADR-0030） */
    'luoli/message'(event: IncomingMessageEvent): void;
    /** 一次回复结束（ADR-0030） */
    'luoli/reply-end'(event: ReplyEndEvent): void;
    /** 任务的事件写进会话以后（ADR-0030） */
    'luoli/task'(event: TaskEvent): void;
    /** 监听的事件写进会话以后（ADR-0030） */
    'luoli/monitor'(event: MonitorEvent): void;
    /** 会话在这次运行里第一次被载入或新建（ADR-0030） */
    'luoli/conversation-open'(event: ConversationOpenEvent): void;
  }
}

declare module 'cordis' {
  interface Context {
    tools: ToolRegistry;
    services: ServiceRegistry;
    quotas: QuotaRegistry;
    statuses: StatusRegistry;
    commands: CommandRegistry;
    conversations: ConversationsModule;
    sessions: SessionsModule;
    tasks: TasksModule;
    memories: MemoriesModule;
    feeds: FeedsModule;
    settings: SettingsModule;
    http: HttpModule;
    telegram: TelegramModule;
    hooks: HookRegistry;
    timer: TimerService;
  }
}
