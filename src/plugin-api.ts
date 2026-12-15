// 插件的入口文件（ADR-0014、ADR-0030）：plugins/ 下的插件经 @luoli/plugin-api（tsconfig 的路径别名，指向这个
// 文件）引核心服务的东西，此外只引 cordis、zod、node 模块和自己目录里的文件（lint 规则保证）。以后插件要单独
// 打包时，把这个文件换成一个包就行。
// 这里只转出核心、安全请求（src/net/）里插件用得到的东西，用到新的再加，另外给 cordis 的 Context 挂上核心服务
// 提供的几样的类型（文末）；这个文件只引这两处和 cordis 的类型，不引前端、服务的代码。插件的测试另有
// src/plugin-test-api.ts
import type {} from 'cordis';
import type { Logger, ToolDefinition, ToolQuota, ToolSettingValue } from './core/index.js';

export {
  defineTool,
  describeImage,
  imageSize,
  isSupportedImage,
  TextAndImages,
  ToolError,
  type Logger,
  type NewFile,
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
  /** 一句说明（整数设置项、开关） */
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

/** ctx.tools：注册工具 */
export interface ToolRegistry {
  /**
   * 注册一个工具（defineTool 的结果）。工具名不可与核心服务的工具、别的插件的工具重名；env 里的凭据须是本插件
   * Config 里的字符串项。发给模型时插件之间照插件名排，插件里照注册的先后。probe 是测试凭据的办法。
   * 不合规时抛错，这个插件安装失败。返回撤销的函数（卸载时自动撤销）
   */
  register(tool: ToolDefinition, options?: { probe?: ToolProbeRun }): () => void;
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
  /** 返回的文字作为回复发出（Telegram 里引用指令那条消息，排版同她的回复）；不返回、返回空白时不回复 */
  readonly run: (request: PluginCommandRequest) => Promise<string | void> | string | void;
};

/** ctx.commands：注册 `/名字` 指令，Telegram 和 CLI 都能用 */
export interface CommandRegistry {
  /**
   * 名字：小写字母、数字、下划线，字母开头，最多 32 个字符；不合规时抛错，这个插件安装失败。和内置的指令
   * （compact、clear、usage、exit）、别的插件已注册的指令重名时，只有这一条不生效（插件照常安装，核心服务的终端
   * 打一行）。返回撤销的函数（卸载时自动撤销）
   */
  register(name: string, command: PluginCommand): () => void;
}

declare module 'cordis' {
  interface Context {
    tools: ToolRegistry;
    services: ServiceRegistry;
    quotas: QuotaRegistry;
    statuses: StatusRegistry;
    commands: CommandRegistry;
  }
}
