import type { ToolDefinition } from '../../core/index.js';
import type { ServiceDefinition, TelegramScope, ToolProbeRun } from '../../plugin-api.js';

// 插件的声明（ADR-0014、ADR-0023）：插件改成 cordis 的插件（ADR-0030）以后，核心服务内部照旧用这一份声明算工具箱、
// 设置的表、面板的接口。插件不写它：宿主照插件的 Config 和插件运行时注册的东西整理出来（见 host.ts）

/** 插件此刻的设置项的状态（插件经 ctx.statuses 报的）：设置项名 → 一行字 */
export type PluginStatuses = ReadonlyMap<string, string>;

/**
 * 一个插件此刻的声明：插件的宿主把 Config 推出的凭据和设置项、插件运行时注册的工具、服务、计数、测试凭据的
 * 办法整理成这一份，交给工具箱、设置、面板的接口
 */
export type PluginDeclaration = {
  /** 插件名：小写字母、数字、下划线，以字母开头，不重复 */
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
  /** 只在哪几种 Telegram 会话里给的工具（ADR-0048）；没有时是空的 */
  readonly telegramOnly: ReadonlyArray<{ tool: string; scope: TelegramScope }>;
  /** 要用消息编号的工具（名字，ADR-0048）；没有时是空的 */
  readonly messageIds: readonly string[];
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
  readonly run: ToolProbeRun;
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
  /** 一句说明，如在哪里创建 */
  readonly desc?: string;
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

/** 整理出一份插件的声明（没写的是空的；宿主和测试用） */
export function declarePlugin({
  name,
  title,
  summary,
  tools = [],
  services = [],
  credentials = [],
  settings = [],
  probes = [],
  quotas = [],
  telegramOnly = [],
  messageIds = [],
}: {
  /** 插件名：小写字母、数字、下划线，以字母开头，不重复 */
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
  /** 只在哪几种 Telegram 会话里给的工具 */
  telegramOnly?: PluginDeclaration['telegramOnly'];
  /** 要用消息编号的工具（名字） */
  messageIds?: readonly string[];
}): PluginDeclaration {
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
    telegramOnly: telegramOnly.map((entry) => ({ ...entry })),
    messageIds: [...messageIds],
  };
}
