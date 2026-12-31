import type { Requester } from '../../net/index.js';
import type {
  CaptionSettings,
  FileStore,
  GistSettings,
  Logger,
  MemoryMergeSettings,
  PromptSource,
  Storage,
} from '../../core/index.js';
import type { Bus } from '../bus.js';
import type { Clock } from '../clock.js';
import type { Push } from '../events.js';
import type { GistQueue } from '../gists/queue.js';
import type { RouteDeclaration } from '../route-declaration.js';
import type { Deliveries } from '../send-files/deliver.js';
import type { Settings } from '../settings/settings.js';
import type { Slots } from '../slots.js';
import type { ToolDeclaration } from '../tool-declaration.js';
import type { WebState } from '../web-state.js';

// 组件的写法（ADR-0049）。components/ 里一个组件一个文件，只写声明和接线，逻辑留在它自己的模块里；清单在 index.ts。
// 组件文件里看不到 cordis，也不在它的 Context、Events 上加声明：那是全局的，插件的作者会在 ctx 上看到

/** 底座给组件用的东西：名字 → 类型。main.ts 建好一样交给宿主一样（ComponentHost 的 provide） */
export type Foundation = {
  clock: Clock;
  /** 各组件自己的库放在哪里（文件的路径）。requests 给第 2 批的请求记录，迁好以后去掉这一句 */
  paths: { search: string; requests: string };
  /**
   * 设置此刻的值；改了的通知经总线（settings:changed）。addEffect 是保存之前的一步，准备不成时整个修改不存，给第 2 批的请求记录，
   * 迁好以后去掉这一句
   */
  settings: Pick<Settings, 'values' | 'addEffect'>;
  /** 主数据库，包过一层的：写入以后推给面板，经总线通知（storage:changed） */
  storage: Storage;
  fileStore: FileStore;
  /** 网页面板自己的状态（web.db）；关着网页服务时没有 */
  webState: WebState;
  prompts: PromptSource;
  /** 登记的口子（见 ../slots.ts）：底座要用组件的东西时从这里取，组件写成 defer(slots.x.register(…)) */
  slots: Slots;
  /** 概括用哪几家模型来源、怎么重试，每次开始时取一份 */
  gistSettings: () => GistSettings;
  /** 会话的标题、任务和 worker 的概括合用的一个队 */
  gistQueue: GistQueue;
  /** 一次回复还没完（连它派的 worker 一起算）：次数按回复记的，完了才不再记 */
  replyActive: (replyId: string) => boolean;
  /** 抹掉文字里的密钥 */
  redact: (text: string) => string;

  // 下面几样现在还没有人用，是给第 2 批先备好的：那一批几个组件同时迁，都不用再改这里。谁用上了就去掉那一句「给…」

  /** 防内网的安全请求，服务层也用它。给发送文件 */
  requester: Requester;
  /** 各平台发送文件的投递方，网页会话的已经登记，Telegram 的连上以后登记。给发送文件 */
  deliveries: Deliveries;
  /** 写图片描述的开关、用哪几家模型来源、怎么重试，每次开始时取一份。给图片描述 */
  captionSettings: () => CaptionSettings;
  /** 合并往事用哪几家模型来源、怎么重试、时限，每次开始时取一份。给记忆 */
  mergeSettings: () => MemoryMergeSettings;
  /** 推一个事件给面板；没有面板连着、关着网页服务时什么都不做。给记忆 */
  push: Push;
};

/**
 * 组件给出的东西：组件名 → 类型。给出东西的组件在自己的文件里补上自己的一行（见 avatars.ts），这里不用改：
 *
 *   declare module './component.js' {
 *     interface Offers { avatars: Avatars }
 *   }
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- 由各组件的文件往里补
export interface Offers {}

/** needs、optional 里能写的全部名字 */
type Parts = Foundation & Offers;

/**
 * start 的第二个参数。登记的几样都写在取得的旁边：启动到一半失败、停止时宿主照登记的收，不另写一份。
 *
 * 退出时分三段，前两段全部组件同时做，最后一段照依赖倒序一个组件停完再停下一个：
 * quiesce → 会话管理关闭，同时 drain → 推完事件、断开面板、卸载插件 → 撤订阅、defer。
 * 每一段都有上限，到时没做完的不再等（见 host.ts）；抛错只记日志，别的照做
 */
export type ComponentTools = {
  /** 总线；订阅在组件停止、启动失败时自动撤销，不用管返回的函数 */
  bus: Bus;
  logger: Logger;
  /** 不再接新的工作，手上正在做的那一件做完（可以返回 Promise）。这时会话管理还开着，可以往会话里写 */
  quiesce(stop: () => unknown): void;
  /**
   * 等进行中的工作收尾（返回 Promise）。和会话管理的关闭同时开始；要等进行中的回复都结束以后才能收尾的，先等
   * sessionsClosed
   */
  drain(settle: (sessionsClosed: Promise<void>) => unknown): void;
  /** 清理：关库、撤掉登记在底座上的东西。后登记的先做，一个做完再做下一个 */
  defer(cleanup: () => unknown): void;
  /**
   * 占住端口以后才做的事：会改数据的、会发请求的。写在 start 里的话，端口被占用时（又起了一个）已经动了正在运行的那个的
   * 数据。抛错只告警，组件照常。不等它做完，退出时也不等：做到一半时库可能已经关了，要等的自己登记 drain。开始退出以后还没
   * 做的不再做
   */
  run(work: () => unknown): void;
};

/** start 要返回的：补过 Offers 的组件返回那样东西，别的不返回 */
type Given<Name extends string> = Name extends keyof Offers ? Offers[Name] : void;

/** 一个组件的声明。启动之前就读得到，start 以外的都不依赖它启动没有 */
export type Component = {
  readonly name: string;
  readonly title: string;
  readonly affects: string;
  readonly needs: readonly string[];
  readonly optional?: readonly string[];
  readonly tools?: ToolDeclaration<never>;
  readonly routes?: RouteDeclaration<never>;
  // 各组件要的不同，具体的类型由 defineComponent 查过
  start(parts: never, tools: ComponentTools): unknown;
};

/**
 * 声明一个组件：
 * - name：组件名，别的组件在 needs、optional 里写它，日志里也是它。title、affects 是告警里给人看的：叫什么、没启动时
 *   影响什么（不带句号）；
 * - needs：少一样都启动不了的。全部到齐才启动；要的组件没启动，它也不启动；底座说这次没有的（如关着网页服务），它就不启用，
 *   不告警；
 * - optional：可有可无的，等它有了结果（启动好、启动失败、这次没有）再启动，没有时拿到 undefined；
 * - tools：它的工具（见 ../tool-declaration.ts）。没启动时留在清单和设置里，哪个会话都不给；
 * - routes：它的接口（见 ../route-declaration.ts）。没启动时当作没有这些接口；
 * - start：第一个参数里只有 needs、optional 写了的。可以是异步的，但不要等网络：抛错、超过一分钟都算启动失败，登记过的全部
 *   收掉，核心服务照常运行
 */
export function defineComponent<
  const Name extends string,
  const Need extends keyof Parts = never,
  const Option extends keyof Parts = never,
>(component: {
  name: Name;
  title: string;
  affects: string;
  needs: readonly Need[];
  optional?: readonly Option[];
  tools?: ToolDeclaration<Given<Name>>;
  routes?: RouteDeclaration<Given<Name>>;
  start(
    parts: Pick<Parts, Need> & { [K in Option]: Parts[K] | undefined },
    tools: ComponentTools,
  ): Given<Name> | Promise<Given<Name>>;
}): Component {
  return component;
}

/**
 * 还没迁成组件、已经写进清单的：只有名字、工具和接口。main.ts 里有它的一块，用宿主的 toolsFor 登记收尾，建好的东西和底座的一样
 * 交给宿主（provide），组件照常依赖它
 */
export type PendingComponent = Pick<Component, 'name' | 'tools' | 'routes'> & {
  readonly start?: undefined;
};

export function declareComponent<const Name extends keyof Offers>(component: {
  name: Name;
  tools?: ToolDeclaration<Offers[Name]>;
  routes?: RouteDeclaration<Offers[Name]>;
}): PendingComponent {
  return component;
}
