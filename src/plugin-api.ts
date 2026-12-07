// 插件的入口文件（ADR-0014）：plugins/ 下的插件要用的东西只从这里引，不引 src/ 下别的文件，
// 也不引别的插件（lint 规则保证）。以后插件要单独打包时，把这个文件换成一个包就行。
// 这里只转出核心、安全请求（src/net/）里插件用得到的东西，用到新的再加；这个文件只引这两处，
// 不引前端、服务的代码。插件的测试另有 src/plugin-test-api.ts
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

/** definePlugin 的结果，插件清单（plugins/index.ts）里列的就是它 */
export type Plugin = {
  /** 插件名：小写字母、数字、下划线，以字母开头，清单里不能重复 */
  readonly name: string;
  /**
   * 给人看的名称（ADR-0023）：插件的工具在面板里是一组，这是组的名称，如「抓取网页」。没写时用第一个工具的显示名
   */
  readonly title?: string;
  /** 一句话的简介：面板里那一组工具的说明 */
  readonly summary?: string;
  /** 插件里的工具，按这个顺序发给模型；没有时是空的 */
  readonly tools: readonly ToolDefinition[];
  /** 插件声明的服务（defineService 的结果）；没有时是空的 */
  readonly services: readonly ServiceDefinition[];
  /** 插件的凭据（照声明的次序）；没有时是空的 */
  readonly credentials: readonly PluginCredential[];
  /**
   * 插件的设置项（照声明的次序）；没有时是空的。插件的工具执行时 ctx.settings 是它们的值（这次回复开始时的那一份，
   * int 是数字、switch 是布尔）
   */
  readonly settings: readonly PluginSetting[];
  /** 插件的工具怎么测试凭据（ADR-0023）；没有时是空的 */
  readonly probes: readonly ToolProbe[];
  /** 插件的工具每天的上限（ADR-0023）；没有时是空的 */
  readonly quotas: readonly PluginQuota[];
  /** 启动钩子（ADR-0025）；没有时核心服务启动时不调 */
  readonly start?: PluginStart;
};

/**
 * 插件的启动钩子（ADR-0025）：核心服务启动时（插件的声明检查通过以后、开始收请求以前）调一次、等它完成，
 * 插件在这里查自己运行要的东西（如本机有没有某个程序）。logger 带着插件名（日志的 plugin 字段）；signal 在
 * 核心服务退出时、钩子超时时触发。最长 10 秒；抛错、超时时这个插件的状态都没有（核心服务的 stderr 与日志
 * 各一行），启动照常，插件要自己当作「没查成」处理
 */
export type PluginStart = (context: {
  logger: Logger;
  signal: AbortSignal;
}) => Promise<PluginStartResult | void> | PluginStartResult | void;

/** 启动钩子的结果 */
export type PluginStartResult = {
  /**
   * 设置项的状态：键是这个插件自己的设置项名，值是一行给人看的字（换行压成空格，最多 100 个字符），经
   * GET /api/settings 带给面板，显示在那一项下面。启动时算好，这次运行里不变。键不是本插件的设置项时丢掉
   */
  readonly statuses?: Readonly<Record<string, string>>;
  /** 要提示的话：每句在核心服务的 stderr 打一行、日志记一行（plugins.notice） */
  readonly notices?: readonly string[];
};

/**
 * 插件的一个工具每天有上限（ADR-0023）：上限是这个插件自己的一项 int 设置项，按服务器的时区算一天，计数和服务的
 * 请求数记在同一处（重启后接着算）。声明了的工具执行时 ctx.quota 是它的计数口子：发出要计数的请求之前
 * take() 占一次（到了上限占不到，返回 false），used() 是今天的数，limit() 是此刻的上限（当前的设置值）
 */
export type PluginQuota = {
  /** 这个插件里一个工具的名字 */
  readonly tool: string;
  /** 上限是哪一项设置：这个插件自己的 int 设置项 */
  readonly setting: string;
  /** 给人看的名称，如「今日搜索」 */
  readonly title: string;
};

/**
 * 一个要凭据的工具怎么测试凭据（ADR-0023）：面板里填完凭据点「测试」时，核心服务用当前填的值调 run 一次。
 * run 用给它的凭据值（env：这个工具声明的那几项，都不为空）做一次最小的真实请求：成功就正常返回；不通就抛
 * ToolError，说明是给人看的一句话（不带凭据的值、地址）。最长 30 秒，客户端断开、到时间都经 signal 中止。
 * settings 是这个插件的设置项此刻的值，quota 是这个工具每天的计数口子（声明了 quotas 时，同工具执行时的 ctx）
 */
export type ToolProbe = {
  /** 这个插件里一个工具的名字 */
  readonly tool: string;
  readonly run: (context: {
    env: Readonly<Record<string, string>>;
    signal: AbortSignal;
    logger: Logger;
    settings: Readonly<Record<string, ToolSettingValue>>;
    quota?: ToolQuota;
  }) => Promise<void> | void;
};

/**
 * 插件的一项凭据（ADR-0023）：访问外部一方要用的值，如主机名、各种 ID、私钥、API key。它是设置的一项：
 * 默认值、环境变量、设置文件三层合并（设置文件的盖过环境变量），助手看不到。
 * 名字（name、fileEnv）：大写字母、数字、下划线，以字母开头，不能以 LUOLI_ 开头，全部插件里不重复
 */
export type PluginCredential = {
  /** 变量名（也是环境变量名、设置文件里的键），如 `QWEATHER_KEY_ID` */
  readonly name: string;
  /** 给人看的名称，如「主机名」「私钥」 */
  readonly title: string;
  /** 是密钥：只写不读（接口里只给有没有设置）。没标的在接口里给值 */
  readonly secret?: boolean;
  /** 值可以有换行（如私钥的 PEM）：最多 16000 个字符 */
  readonly multiline?: boolean;
  /**
   * 这一项也可以由一个环境变量指的文件给出：写那个环境变量的名字（它是启动项，只认环境变量）。
   * 自己有值时用自己的、不读文件；自己没有值时读那个文件，内容就是值。读文件由核心服务做，插件拿到的就是内容
   */
  readonly fileEnv?: string;
};

/**
 * 插件的一项设置（ADR-0023）：能在面板里调的一项，和别的设置同样对待（三层合并、存进设置文件）。
 * 名字的规矩同凭据。int 的默认值须在 min、max 之间
 */
export type PluginSetting =
  | {
      readonly name: string;
      readonly title: string;
      /** 一句说明 */
      readonly desc?: string;
      readonly kind: 'int';
      readonly default: number;
      readonly min: number;
      readonly max: number;
      /** 显示用的单位，如「次」 */
      readonly unit?: string;
      /** 面板里数字框的加减钮一次加减多少（正整数）；不写时是 1 */
      readonly step?: number;
    }
  | {
      readonly name: string;
      readonly title: string;
      readonly desc?: string;
      readonly kind: 'switch';
      readonly default: boolean;
    };

/**
 * 定义一个插件：一个插件一个目录（plugins/<名字>/），入口 index.ts 用它导出插件，
 * 再列进 plugins/index.ts 的清单。名字、重名和凭据、设置项的声明由洛璃服务启动时检查
 */
export function definePlugin({
  name,
  title,
  summary,
  tools = [],
  services = [],
  credentials = [],
  settings = [],
  probes = [],
  quotas = [],
  start,
}: {
  /** 插件名：小写字母、数字、下划线，以字母开头，清单里不能重复 */
  name: string;
  /** 给人看的名称：面板里这个插件的工具那一组的名称；没写时用第一个工具的显示名 */
  title?: string;
  /** 一句话的简介：面板里那一组工具的说明 */
  summary?: string;
  /** 插件里的工具（defineTool 的结果），按这个顺序发给模型 */
  tools?: readonly ToolDefinition[];
  /** 插件声明的服务（defineService 的结果） */
  services?: readonly ServiceDefinition[];
  /** 插件的凭据：服务、工具的 env 里的每个名字都要在这里声明 */
  credentials?: readonly PluginCredential[];
  /** 插件的设置项 */
  settings?: readonly PluginSetting[];
  /** 插件的工具怎么测试凭据：每项写工具名和 run（见 ToolProbe） */
  probes?: readonly ToolProbe[];
  /** 插件的工具每天的上限：每项写工具名、上限是哪一项设置、名称（见 PluginQuota） */
  quotas?: readonly PluginQuota[];
  /** 启动钩子：核心服务启动时调一次（见 PluginStart） */
  start?: PluginStart;
}): Plugin {
  return {
    name,
    ...(title !== undefined ? { title } : {}),
    ...(summary !== undefined ? { summary } : {}),
    tools: [...tools],
    services: [...services],
    credentials: credentials.map((credential) => ({ ...credential })),
    settings: settings.map((setting) => ({ ...setting })),
    probes: probes.map((probe) => ({ ...probe })),
    quotas: quotas.map((quota) => ({ ...quota })),
    ...(start !== undefined ? { start } : {}),
  };
}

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
 * 配置有误时抛 ServiceConfigError（服务据此报错退出）。setup 返回的函数在每次请求前由服务层调用，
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
 * defineService 的结果，列进插件的 services。服务是洛璃能调用的一个外部接口提供方（ADR-0014）：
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

/** 定义一个服务，列进插件的 services。声明有误由洛璃服务启动时检查，一次把问题列全 */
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
