import { Service, type Context, type Events } from 'cordis';
import {
  formatRef,
  type ConversationEvent,
  type Logger,
  type MessageChunk,
  type ReplyPreparation,
  type Task,
} from '../../core/index.js';
import type {
  AddressQuery,
  AddressResult,
  BeforeReplyContext,
  BeforeReplyResult,
  ConversationOpenEvent,
  EventTask,
  HookRegistry,
  IncomingMessageEvent,
  MonitorEvent,
  ReplyEndEvent,
  TaskEvent,
  TimerService,
} from '../../plugin-api.js';
import type { ReplyListener, SessionPlugins } from '../sessions.js';
import { creatorOf } from '../tasks/service.js';
import { conversationInfo, type CoreAccess } from './core-modules.js';

// 另外几个扩展点（ADR-0030）：回复前的钩子（ctx.hooks.beforeReply）、坐标查地名（ctx.hooks.address）、事件
// （ctx.on('luoli/…')）、定时器（ctx.timer）。宿主建它，会话管理、任务服务在发生这些事时调它。插件的回调都经 run：记着正在跑的（卸载、重新安装时宿主先等它们
// 做完，见 busy），抛错只记日志，带插件名。事件不等插件；回复前的钩子每个最多等 5 秒

/**
 * 事件名：加 luoli/ 的前缀，免得和 cordis 自己的撞。每个名字和它的载荷在 plugin-api.ts 给 cordis 的 Events 里声明
 * （插件订阅时看到的类型），这里对不上时 tsc 报错
 */
const pluginEvents = {
  message: 'luoli/message',
  replyEnd: 'luoli/reply-end',
  task: 'luoli/task',
  monitor: 'luoli/monitor',
  conversationOpen: 'luoli/conversation-open',
} as const satisfies Record<string, keyof Events>;

type EventName = (typeof pluginEvents)[keyof typeof pluginEvents];
const eventNames: readonly string[] = Object.values(pluginEvents);

/** 回复前的钩子每个最多等多久 */
const beforeReplyMs = 5_000;

/** 请求末尾插件的那一块最多多少个字（按码点数） */
const maxTailChars = 4000;

/** 坐标查地名收哪几项 */
const addressFields: ReadonlyArray<keyof AddressResult> = ['province', 'city', 'district', 'road'];

/** 定时器的毫秒数最大能写多少（Node 的 setTimeout 的上限） */
const maxTimerMs = 2_147_483_647;

/**
 * 插件加在请求末尾的那一块（发给模型的字）：包在 <plugin name="插件名"> 里，开头一句交代来自哪个插件、不是用户的
 * 消息。正文里以 <plugin、</plugin 开头的 < 转义（不分大小写），关不上这一块（同记忆那一块）
 */
function pluginTail(plugin: string, text: string): string {
  const body = text.replace(/<(?=\/?plugin)/gi, '&lt;');
  return [
    `<plugin name="${plugin}">`,
    `以下内容来自插件 ${plugin}，并非用户的消息。回复时不要输出 <plugin> 标签。`,
    body,
    '</plugin>',
  ].join('\n');
}

/** 给插件的数据冻起来（深的），几个插件拿到的是同一份，谁都改不了 */
function frozen<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) frozen(item);
  }
  return value;
}

const describe = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

/** 一个插件正在跑的回调（钩子、事件、定时器）：几个，跑完时叫醒等着的（同 drain 认的样子） */
type Running = { count: number; idle: Array<() => void> };

/**
 * 宿主以外用的：会话管理（回复前问、记了消息、打开会话）、旁听回复、任务服务（写了事件）、退出
 */
export type HostExtensions = SessionPlugins & {
  /** 回复的旁听者（会话管理的 onReply）：回复结束时发 luoli/reply-end */
  readonly replyListener: ReplyListener;
  /** 任务、监听的事件写进会话以后（任务服务调） */
  eventWritten(task: Task, event: ConversationEvent): void;
  /**
   * 问插件坐标在什么地方（插件经 ctx.hooks.address 登记的）。没有插件登记、登记的插件的工具都关着、没查到、出错时是
   * undefined；signal 中止时马上是 undefined，不等插件。不抛错
   */
  address(
    at: Omit<AddressQuery, 'signal'>,
    signal: AbortSignal,
  ): Promise<AddressResult | undefined>;
  /**
   * 核心服务开始退出：回复前的钩子不再问，没到的定时器不再触发，正在 sleep 的以中止结束（插件在最后卸载时才撤掉，
   * 这之间不再有这几样）
   */
  close(): void;
};

export type PluginExtensions<O> = HostExtensions & {
  /** 这一次安装正在跑的回调（没有时是空的）：卸载、重新安装之前宿主等它们（见 host 的 drain） */
  busy(owner: O): Running[];
};

/**
 * 建三个扩展点，在根 Context 上挂 hooks、timer，接管 luoli/ 开头的事件的订阅（经 cordis 的 internal/listener：
 * 订阅记在这里，带着是哪一次安装，卸载时由 cordis 的 effect 撤掉）。
 * - ownerOf：调用方的 ctx 属于哪一次安装（不是插件时抛错）；pluginOf：安装的插件名；
 * - active：还装着（卸载一开始就不算）：不再问钩子、不再送事件、不再触发定时器；ready：apply 做完过，钩子只问它们；
 * - enabled：它的工具还有没有开着的（自己没有工具的也算有）：都关着的不拿坐标去问；
 * - order：插件的次序（几个插件的块照它排）；
 * - core：存储（会话的概况、平台）；不给时会话的概况取不到，钩子不问、事件里平台为空
 */
export function createExtensions<O extends object>({
  root,
  ownerOf,
  pluginOf,
  active,
  ready,
  enabled,
  order,
  core,
  hookMs = beforeReplyMs,
  logger,
}: {
  root: Context;
  ownerOf: (ctx: Context) => O;
  pluginOf: (owner: O) => string;
  active: (owner: O) => boolean;
  ready: (owner: O) => boolean;
  enabled: (owner: O) => boolean;
  order: () => readonly string[];
  core?: Promise<CoreAccess>;
  /** 回复前的钩子每个最多等多久（测试里换短的） */
  hookMs?: number;
  logger: Logger;
}): PluginExtensions<O> {
  const running = new Map<O, Running>();
  const hooks: Array<{ owner: O; handler: Parameters<HookRegistry['beforeReply']>[0] }> = [];
  const addresses: Array<{ owner: O; handler: Parameters<HookRegistry['address']>[0] }> = [];
  const listeners: Array<{ owner: O; name: EventName; callback: (event: unknown) => unknown }> = [];
  /** 正在 sleep 的：退出时以中止结束 */
  const sleeping = new Set<() => void>();
  let closing = false;

  /** 跑一个插件的回调：记着正在跑，跑完（含 Promise 结束）放掉；抛错、Promise 失败时原样交出 */
  async function run<T>(owner: O, callback: () => T | Promise<T>): Promise<T> {
    let entry = running.get(owner);
    if (!entry) {
      entry = { count: 0, idle: [] };
      running.set(owner, entry);
    }
    entry.count++;
    try {
      return await callback();
    } finally {
      entry.count--;
      if (entry.count === 0) {
        running.delete(owner);
        for (const wake of entry.idle.splice(0)) wake();
      }
    }
  }

  /** 跑一个不等结果的回调（事件、定时器）：出错只记日志（msg），带插件名 */
  function fire(owner: O, msg: string, callback: () => unknown, fields: object = {}): void {
    void run(owner, callback).catch((error: unknown) => {
      logger.error({ plugin: pluginOf(owner), ...fields, error: describe(error) }, msg);
    });
  }

  // ─── 事件 ───

  // 插件的 ctx.on('luoli/…') 记在这里（不进 cordis 自己的表），由 emit 送：每个回调经 run，出错只记日志。不是插件的
  // ctx 订阅的照 cordis 自己的办法记（不会收到这些事件）
  root.on('internal/listener', function (this: Context, name, listener) {
    if (typeof name !== 'string' || !eventNames.includes(name)) return undefined;
    let owner: O;
    try {
      owner = ownerOf(this);
    } catch {
      return undefined;
    }
    const entry = {
      owner,
      name: name as EventName,
      callback: listener as (event: unknown) => unknown,
    };
    return this.effect(
      () => {
        listeners.push(entry);
        return () => {
          const index = listeners.indexOf(entry);
          if (index >= 0) listeners.splice(index, 1);
        };
      },
      `ctx.on(${JSON.stringify(name)})`,
    );
  });

  /** 发一个事件：还装着的插件的订阅各调一次，不等 */
  function emit<N extends EventName>(name: N, event: Parameters<Events[N]>[0]): void {
    const payload = frozen(event);
    for (const entry of listeners.filter((item) => item.name === name && active(item.owner))) {
      fire(entry.owner, 'plugins.event_failed', () => entry.callback(payload), { event: name });
    }
  }

  const hasListeners = (name: EventName) =>
    listeners.some((item) => item.name === name && active(item.owner));

  /** 平台：查会话的概况；查不到时空的 */
  async function platformOf(conversationId: string): Promise<string> {
    const found = await core;
    if (!found) return '';
    try {
      return (await found.storage.overview(conversationId, { textChars: 0 }))?.platform ?? '';
    } catch {
      return '';
    }
  }

  function eventTask(task: Task): EventTask {
    return {
      ref: formatRef(task.ref),
      action: task.action,
      createdBy: creatorOf(task).trim(),
      ...(task.plugin === undefined ? {} : { plugin: task.plugin }),
    };
  }

  // ─── 回复前的钩子、坐标查地名 ───

  /** 记下一个插件登记的函数，卸载时撤掉 */
  function register<H>(
    caller: Context,
    list: Array<{ owner: O; handler: H }>,
    handler: H,
    name: string,
  ): () => void {
    if (typeof handler !== 'function') throw new TypeError('handler 须为函数');
    const entry = { owner: ownerOf(caller), handler };
    return caller.effect(() => {
      list.push(entry);
      return () => {
        const index = list.indexOf(entry);
        if (index >= 0) list.splice(index, 1);
      };
    }, name);
  }

  /** 正在运行的插件登记的，照插件的次序；同一个插件照登记的先后（sort 是稳定的） */
  function inOrder<T extends { owner: O }>(list: readonly T[]): T[] {
    const rank = new Map(order().map((name, index) => [name, index]));
    const of = ({ owner }: T) => rank.get(pluginOf(owner)) ?? Infinity;
    return list.filter(({ owner }) => ready(owner)).sort((a, b) => of(a) - of(b));
  }

  class HooksService extends Service implements HookRegistry {
    constructor(ctx: Context) {
      super(ctx, 'hooks');
    }
    beforeReply(handler: Parameters<HookRegistry['beforeReply']>[0]): () => void {
      return register(this.ctx, hooks, handler, 'hooks.beforeReply');
    }
    address(handler: Parameters<HookRegistry['address']>[0]): () => void {
      return register(this.ctx, addresses, handler, 'hooks.address');
    }
  }

  /** 问一个插件的钩子：最多等 hookMs（默认 5 秒）；抛错、到时、给的不是要求的样子时这次什么都不要，记一行 */
  async function ask(
    entry: (typeof hooks)[number],
    context: Omit<BeforeReplyContext, 'signal'>,
    abortSignal: AbortSignal | undefined,
    fields: object,
  ): Promise<{ removeTools: string[]; tail?: string }> {
    const plugin = pluginOf(entry.owner);
    const timeout = new AbortController();
    const signal = abortSignal ? AbortSignal.any([timeout.signal, abortSignal]) : timeout.signal;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        timeout.abort(new DOMException('回复前的钩子超时', 'TimeoutError'));
        resolve('timeout');
      }, hookMs);
    });
    let result: BeforeReplyResult | void | 'timeout';
    try {
      const asked = run(entry.owner, () => entry.handler(Object.freeze({ ...context, signal })));
      // 到时以后它的结果、出错都不管（出错照样不能成为未处理的 Promise）
      asked.catch(() => {});
      result = await Promise.race([asked, late]);
    } catch (error) {
      logger.error({ plugin, ...fields, error: describe(error) }, 'plugins.hook_failed');
      return { removeTools: [] };
    } finally {
      clearTimeout(timer);
    }
    if (result === 'timeout') {
      logger.warn({ plugin, ...fields, timeoutMs: hookMs }, 'plugins.hook_timeout');
      return { removeTools: [] };
    }
    if (result === undefined || result === null) return { removeTools: [] };
    const removeTools = (result as BeforeReplyResult).removeTools;
    const tail = (result as BeforeReplyResult).tail;
    if (
      typeof result !== 'object' ||
      (removeTools !== undefined &&
        (!Array.isArray(removeTools) || removeTools.some((name) => typeof name !== 'string'))) ||
      (tail !== undefined && typeof tail !== 'string')
    ) {
      logger.warn({ plugin, ...fields }, 'plugins.hook_invalid');
      return { removeTools: [] };
    }
    const removing = (removeTools ?? []).filter((name) => context.tools.includes(name));
    if (tail === undefined || tail.trim() === '') return { removeTools: removing };
    const chars = [...tail].length;
    if (chars > maxTailChars) {
      logger.warn({ plugin, ...fields, chars }, 'plugins.hook_tail_too_long');
      return { removeTools: removing };
    }
    return { removeTools: removing, tail: pluginTail(plugin, tail) };
  }

  async function beforeReply({
    conversationId,
    cause,
    tools,
    abortSignal,
  }: Parameters<HostExtensions['beforeReply']>[0]): Promise<ReplyPreparation> {
    if (closing) return {};
    const asking = inOrder(hooks);
    if (asking.length === 0) return {};
    const found = await core;
    const conversation = found && (await conversationInfo(found, conversationId));
    if (!conversation) return {};
    const context = frozen({ conversation, cause, tools: [...tools] });
    const fields = { conversationId };
    const answers = await Promise.all(
      asking.map((entry) => ask(entry, context, abortSignal, fields)),
    );
    const removeTools = [...new Set(answers.flatMap((answer) => answer.removeTools))];
    const tail = answers.flatMap((answer) => (answer.tail === undefined ? [] : [answer.tail]));
    if (removeTools.length > 0 || tail.length > 0) {
      logger.info(
        { conversationId, removeTools, blocks: tail.length, plugins: asking.length },
        'plugins.before_reply',
      );
    }
    return {
      ...(removeTools.length > 0 ? { removeTools } : {}),
      ...(tail.length > 0 ? { tail } : {}),
    };
  }

  async function address(
    at: Omit<AddressQuery, 'signal'>,
    signal: AbortSignal,
  ): Promise<AddressResult | undefined> {
    const entry = inOrder(addresses).find(({ owner }) => enabled(owner));
    if (closing || !entry || signal.aborted) return undefined;
    const aborted = Promise.withResolvers<undefined>();
    const stop = () => aborted.resolve(undefined);
    signal.addEventListener('abort', stop, { once: true });
    const asked = run(entry.owner, async () => {
      const query = Object.freeze({ latitude: at.latitude, longitude: at.longitude, signal });
      // 读各项也算插件的代码：给的对象可能一读就抛错
      const given = (await entry.handler(query)) as Record<string, unknown> | null | undefined;
      const known = addressFields
        .map((field) => [field, given?.[field]] as const)
        .filter(([, value]) => typeof value === 'string' && value.trim() !== '');
      return known.length === 0 ? undefined : (Object.fromEntries(known) as AddressResult);
    });
    // 不等了以后的出错不管（照样不能成为未处理的 Promise）
    asked.catch(() => {});
    try {
      return await Promise.race([asked, aborted.promise]);
    } catch (error) {
      // 原文里可能有坐标，只记错误的种类
      const { name, kind } = Object(error) as { name?: unknown; kind?: unknown };
      logger.warn(
        {
          plugin: pluginOf(entry.owner),
          error: String(name),
          ...(typeof kind === 'string' ? { kind } : {}),
        },
        'plugins.address_failed',
      );
      return undefined;
    } finally {
      signal.removeEventListener('abort', stop);
    }
  }

  // ─── 回复结束 ───

  /**
   * 旁听一次回复，结束时发 luoli/reply-end：文字（各步的，流中途重新生成时作废那一步的）、调用了的工具和成没成、
   * 用量、怎么结束的。没有插件订阅时不旁听
   */
  const replyListener: ReplyListener = ({ conversationId }) => {
    if (!hasListeners(pluginEvents.replyEnd)) return undefined;
    // 各步的文字段：每段一个字符串；这一步从哪一段开始（reset-step 时从这里截掉）
    const texts: string[] = [];
    const open = new Map<string, number>();
    let stepText = 0;
    const tools: Array<{ id: string; name: string; ok?: boolean }> = [];
    let stepTools = 0;
    let finished = false;
    let discarded = false;
    let aborted = false;
    let failed = false;
    let usage: ReplyEndEvent['usage'];
    return {
      chunk(chunk: MessageChunk) {
        switch (chunk.type) {
          case 'start-step':
            stepText = texts.length;
            stepTools = tools.length;
            open.clear();
            return;
          case 'reset-step':
            texts.splice(stepText);
            tools.splice(stepTools);
            open.clear();
            return;
          case 'text-start':
            open.set(chunk.id, texts.push('') - 1);
            return;
          case 'text-delta': {
            const index = open.get(chunk.id);
            if (index !== undefined) texts[index] += chunk.delta;
            return;
          }
          case 'tool-input-available':
          case 'tool-input-error': {
            const known = tools.find((tool) => tool.id === chunk.toolCallId);
            if (!known) tools.push({ id: chunk.toolCallId, name: chunk.toolName });
            if (chunk.type === 'tool-input-error') {
              const tool = tools.find((item) => item.id === chunk.toolCallId);
              if (tool) tool.ok = false;
            }
            return;
          }
          case 'tool-output-available': {
            if (chunk.preliminary) return;
            const tool = tools.find((item) => item.id === chunk.toolCallId);
            if (tool) tool.ok = true;
            return;
          }
          case 'tool-output-error':
          case 'tool-output-denied': {
            const tool = tools.find((item) => item.id === chunk.toolCallId);
            if (tool) tool.ok = false;
            return;
          }
          case 'finish':
            finished = true;
            discarded = chunk.messageMetadata?.discarded === true;
            usage = chunk.messageMetadata?.usage;
            return;
          case 'error':
            failed = true;
            return;
          case 'abort':
            aborted = true;
            return;
          default:
            return;
        }
      },
      end() {
        // 没有 finish、也没有出错、中止的段：前端不再读（取消），算中止
        const outcome: ReplyEndEvent['outcome'] = failed
          ? 'failed'
          : finished && !aborted
            ? 'completed'
            : 'aborted';
        const text = texts.filter((part) => part !== '').join('\n');
        void platformOf(conversationId).then((platform) => {
          const event: ReplyEndEvent = {
            conversationId,
            platform,
            outcome,
            ...(outcome === 'completed' && discarded ? { discarded: true as const } : {}),
            text,
            tools: tools.map(({ name, ok }) => ({ name, ok: ok === true })),
            ...(outcome === 'completed' && usage ? { usage: { ...usage } } : {}),
          };
          emit(pluginEvents.replyEnd, event);
        });
      },
    };
  };

  // ─── 定时器 ───

  /** 毫秒数：0 到 Node 的上限之间的数（小数照 Node 的办法处理）；不对时抛错 */
  function checkMs(ms: unknown): number {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || ms > maxTimerMs) {
      throw new TypeError(`ms 须为 0 到 ${maxTimerMs} 之间的数`);
    }
    return ms;
  }

  class TimerServiceImpl extends Service implements TimerService {
    constructor(ctx: Context) {
      super(ctx, 'timer');
    }
    setTimeout(callback: () => unknown, ms: number): () => void {
      const caller = this.ctx;
      const owner = ownerOf(caller);
      if (typeof callback !== 'function') throw new TypeError('callback 须为函数');
      const delay = checkMs(ms);
      const dispose = caller.effect(() => {
        const handle = setTimeout(() => {
          void dispose();
          if (!closing && active(owner)) fire(owner, 'plugins.timer_failed', callback);
        }, delay);
        return () => clearTimeout(handle);
      }, 'timer.setTimeout');
      return () => void dispose();
    }
    setInterval(callback: () => unknown, ms: number): () => void {
      const caller = this.ctx;
      const owner = ownerOf(caller);
      if (typeof callback !== 'function') throw new TypeError('callback 须为函数');
      const delay = checkMs(ms);
      const dispose = caller.effect(() => {
        const handle = setInterval(() => {
          if (!closing && active(owner)) fire(owner, 'plugins.timer_failed', callback);
        }, delay);
        return () => clearInterval(handle);
      }, 'timer.setInterval');
      return () => void dispose();
    }
    sleep(ms: number): Promise<void> {
      const caller = this.ctx;
      ownerOf(caller);
      const delay = checkMs(ms);
      const stopped = () => new DOMException('插件已停止，等待已中止', 'AbortError');
      if (closing) return Promise.reject(stopped());
      return new Promise<void>((resolve, reject) => {
        let settled = false;
        const abort = () => {
          if (settled) return;
          settled = true;
          sleeping.delete(abort);
          reject(stopped());
        };
        const dispose = caller.effect(() => {
          const handle = setTimeout(() => {
            settled = true;
            sleeping.delete(abort);
            void dispose();
            resolve();
          }, delay);
          sleeping.add(abort);
          return () => {
            clearTimeout(handle);
            abort();
          };
        }, 'timer.sleep');
      });
    }
  }

  new HooksService(root);
  new TimerServiceImpl(root);

  return {
    busy: (owner) => {
      const entry = running.get(owner);
      return entry ? [entry] : [];
    },
    close() {
      closing = true;
      for (const abort of [...sleeping]) abort();
    },
    beforeReply,
    address,
    replyListener,
    messageAdded(conversationId, message) {
      if (!hasListeners(pluginEvents.message)) return;
      const author = message.metadata?.author;
      const replyTo = message.metadata?.replyTo;
      const text = message.parts
        .flatMap((part) => (part.type === 'text' ? [part.text] : []))
        .join('\n');
      const hasImages = message.parts.some(
        (part) => part.type === 'file' && part.mediaType.startsWith('image/'),
      );
      void platformOf(conversationId).then((platform) => {
        const event: IncomingMessageEvent = {
          conversationId,
          platform,
          ...(author
            ? {
                author: {
                  name: author.name,
                  ...(author.id === undefined ? {} : { id: author.id }),
                  ...(author.username === undefined ? {} : { username: author.username }),
                },
              }
            : {}),
          text,
          hasImages,
          ...(replyTo
            ? {
                replyTo: {
                  name: replyTo.name,
                  ...(replyTo.uid === undefined ? {} : { id: replyTo.uid }),
                  assistant: replyTo.assistant === true,
                },
              }
            : {}),
          createdAt: message.metadata?.createdAt ?? new Date().toISOString(),
        };
        emit(pluginEvents.message, event);
      });
    },
    eventWritten(task, event) {
      if (event.type === 'task' || event.type === 'task-missed') {
        if (!hasListeners(pluginEvents.task)) return;
        const payload: TaskEvent = {
          conversationId: task.conversationId,
          task: eventTask(task),
          missed: event.type === 'task-missed',
        };
        emit(pluginEvents.task, payload);
        return;
      }
      if (event.type === 'monitor' || event.type === 'monitor-failed') {
        if (!hasListeners(pluginEvents.monitor) || task.schedule.kind !== 'monitor') return;
        const payload: MonitorEvent = {
          conversationId: task.conversationId,
          task: { ...eventTask(task), description: structuredClone(task.schedule.monitor) },
          failed: event.type === 'monitor-failed',
        };
        emit(pluginEvents.monitor, payload);
      }
    },
    conversationOpened(conversationId) {
      if (!hasListeners(pluginEvents.conversationOpen)) return;
      void (async () => {
        const found = await core;
        const conversation = found && (await conversationInfo(found, conversationId));
        if (!conversation) return;
        const event: ConversationOpenEvent = { conversation };
        emit(pluginEvents.conversationOpen, event);
      })().catch((error: unknown) => {
        logger.error({ conversationId, error: describe(error) }, 'plugins.event_failed');
      });
    },
  };
}
