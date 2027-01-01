import { Service, type Context } from 'cordis';
import {
  formatRef,
  type ConversationOverview,
  type Logger,
  type Memory,
  type Storage,
  type StoredMessage,
  type Task,
  type ToolContext,
} from '../../core/index.js';
import { createRequester as createSafeRequester, type Requester } from '../../net/index.js';
import type {
  ConversationInfo,
  ConversationMessage,
  ConversationMessages,
  ConversationsModule,
  CoreSettingValue,
  FeedsModule,
  HttpModule,
  ManageMemberInput,
  ManageMessagesInput,
  MemoriesModule,
  ModuleResult,
  PluginMemory,
  PluginTask,
  PluginTaskInput,
  SessionsModule,
  SettingsModule,
  TasksModule,
  TelegramModule,
  TelegramScope,
} from '../../plugin-api.js';
import { problemText, type MemoryProblem } from '../memories/texts.js';
import { messageText } from '../parts.js';
import type { SessionEvents } from '../session-events.js';
import { definitionOf, isSettingName } from '../settings/definitions.js';
import type { Settings } from '../settings/settings.js';
import { describeSchedule, type ScheduleInput } from '../tasks/schedule.js';
import { creatorOf, type Failure } from '../tasks/people.js';
import type {
  ConfirmKind,
  ConfirmOutcome,
  ConfirmRequest,
  DeleteOutcome,
  DeleteRequest,
  MemberOutcome,
  MemberRequest,
  PluginSendFailure,
} from '../../telegram/access.js';
import { ownerRequestTexts, refuseUnlessOwner } from './owner-request.js';

// 挂到 ctx 上的核心服务模块（ADR-0030）：八个模块各包一层薄的接口，底下调现有的模块（存储、任务服务、记忆的服务、
// 设置、安全请求、Telegram 前端），规矩照旧。这里只管：认是哪个插件（inject 里要写了模块名、插件还装着）、把结果
// 换成给插件看的样子、记下是哪个插件做的（日志带插件名；事件、任务、记忆由底下的模块记来源）、卸载时撤掉订阅和
// 请求器（经 cordis 的 effect）。密钥不给：设置里 secret 那几项读不到，别的模块本来就不带

/** 挂到 ctx 上的核心服务模块的名字（插件的 inject 可以写这些） */
export const coreModuleNames = [
  'conversations',
  'sessions',
  'tasks',
  'memories',
  'feeds',
  'settings',
  'http',
  'telegram',
] as const;

export type CoreModuleName = (typeof coreModuleNames)[number];

/** 任务给插件用的几样，规矩见任务服务的同名函数 */
export type PluginTaskAccess = {
  createByPlugin(
    input: ScheduleInput & { conversationId: string; plugin: string; action: string },
  ): Promise<{ ok: true; task: Task } | Failure>;
  cancelByPlugin(
    conversationId: string,
    ref: string,
    plugin: string,
  ): Promise<{ ok: true; task: Task } | Failure>;
  readFeed(
    conversationId: string,
    ref: string,
    options: { limit?: number; before?: number },
  ): Promise<{ ok: true; text: string } | Failure>;
};

/** 记忆给插件用的：以这个插件的名义新增 */
export type PluginMemoryAccess = {
  plugin(name: string): {
    add(
      conversationId: string,
      content: string,
    ): Promise<{ ok: true; memory: Memory } | { ok: false; problem: MemoryProblem }>;
  };
};

/** 存储、事件的入口、任务、记忆这几样：建插件宿主时还没有，见 CoreModulesDeps.core */
export type CoreAccess = {
  /** 读会话、记忆（读不写） */
  storage: Pick<
    Storage,
    'overview' | 'overviews' | 'openConversation' | 'listMemories' | 'listTasks'
  >;
  /** 事件经它写进会话、触发 */
  sessionEvents: Pick<SessionEvents, 'post'>;
  /** 任务、记忆两个组件给出的，等到它有结果：没启动时是 undefined，用到它的模块抛错 */
  tasks: () => Promise<PluginTaskAccess | undefined>;
  memories: () => Promise<PluginMemoryAccess | undefined>;
  /** web.db 里的标题（网页、CLI 会话的）；没开网页服务时不给 */
  webTitle?: (conversationId: string) => string | undefined;
};

/**
 * Telegram 前端给插件用的几样（见 bot.ts 的 post、editText、remove，members.ts、messages.ts）；post 的 plain 只给登录通知用
 */
export type TelegramAccess = {
  post(
    chatId: string,
    text: string,
    replyTo?: number,
    options?: { plain?: boolean },
  ): Promise<{ ok: true; messageIds: number[] } | { ok: false; reason: PluginSendFailure }>;
  editText(
    chatId: string,
    messageId: number,
    text: string,
  ): Promise<{ ok: true } | { ok: false; reason: PluginSendFailure }>;
  remove(
    chatId: string,
    messageId: number,
  ): Promise<{ ok: true } | { ok: false; reason: PluginSendFailure }>;
  /** 管理一名成员；调用之前先看过是 owner 要求的（refuseUnlessOwner） */
  manageMember(request: MemberRequest): Promise<MemberOutcome>;
  /** 删除消息；同上 */
  deleteMessages(request: DeleteRequest): Promise<DeleteOutcome>;
};

/**
 * 调用方是哪个插件：名字、inject 里写了什么、此刻还能不能用模块（alive），调用时的那一次安装还算不算数（installed：开始卸载、
 * 重新安装过就不算了）
 */
export type ModuleCaller = {
  plugin: string;
  inject: readonly string[];
  alive: () => boolean;
  installed: () => boolean;
};

export type CoreModulesDeps = {
  /** 调用方的 ctx 属于哪个插件；不是插件时抛错 */
  callerOf: (ctx: Context) => ModuleCaller;
  /**
   * 存储打开以后兑现；用到它的调用等它。不给时这几个模块的调用抛错
   * （只测别的模块的测试）
   */
  core?: Promise<CoreAccess>;
  /** Telegram 前端；没启动时 undefined */
  telegram: () => TelegramAccess | undefined;
  /** 当前的设置 */
  settings: () => Settings;
  /** 建请求器的办法：默认是安全请求的 createRequester（测试里换） */
  createRequester?: () => Requester;
  logger: Logger;
};

/** 一次最多给多少条消息、默认给多少条 */
const maxPluginMessages = 200;
const defaultPluginMessages = 50;

/** 插件写的事件正文最多多少个字（按码点数） */
const maxPluginEventChars = 4000;
/** 触发回复时「此刻」上写的是正文第一行，最多几个字（同任务的「做什么」） */
const maxHeadChars = 200;

/** 经 ctx.telegram 发出的消息，每个插件记最近这么多条（能编辑、删除的） */
const maxTrackedMessages = 1000;

const failed = (error: string) => ({ ok: false as const, error });

/** Telegram 那边没成的原因换成给插件的一句 */
function telegramFailure(reason: PluginSendFailure, failedText: string): string {
  switch (reason) {
    case 'closing':
      return '核心服务正在退出';
    case 'not-allowed':
      return '此聊天不在白名单中';
    case 'failed':
      return failedText;
  }
}

/**
 * 一个会话的概况（给插件看的样子，ctx.conversations 和回复前的钩子、事件共用）；没有这个会话时 undefined
 */
export async function conversationInfo(
  access: Pick<CoreAccess, 'storage' | 'webTitle'>,
  conversationId: string,
): Promise<ConversationInfo | undefined> {
  if (conversationId === '') return undefined;
  const overview = await access.storage.overview(conversationId, { textChars: 0 });
  return overview && infoOf(access, overview);
}

/** 一个会话的概况（给插件看的样子）：标题先取 web.db 里的，没有时取存储里的（群名、私聊的名称） */
function infoOf(
  access: Pick<CoreAccess, 'webTitle'>,
  overview: ConversationOverview,
): ConversationInfo {
  const title = access.webTitle?.(overview.id) ?? overview.title;
  const chatId =
    overview.platform === 'telegram' && overview.platformConversationId !== undefined
      ? overview.platformConversationId
      : undefined;
  return {
    id: overview.id,
    platform: overview.platform,
    ...(title === undefined ? {} : { title }),
    ...(chatId === undefined ? {} : { chatId }),
    messages: overview.messages,
    segments: overview.segments,
    createdAt: overview.createdAt,
    ...(overview.last === undefined ? {} : { lastMessageAt: overview.last.createdAt }),
  };
}

/** 一条消息（给插件看的样子）；system 的、移出了上下文的不给 */
function messageOf({ seq, createdAt, message }: StoredMessage): ConversationMessage | undefined {
  const { metadata } = message;
  if (metadata?.dismissed) return undefined;
  if (message.role === 'assistant') {
    return { seq, kind: 'assistant', text: messageText(message), createdAt };
  }
  if (message.role !== 'user') return undefined;
  if (metadata?.event) {
    return {
      seq,
      kind: 'event',
      event: metadata.event.type,
      text: messageText(message),
      createdAt,
    };
  }
  const author = metadata?.author;
  return {
    seq,
    kind: 'user',
    ...(author
      ? {
          author: {
            name: author.name,
            ...(author.id === undefined ? {} : { id: author.id }),
            ...(author.username === undefined ? {} : { username: author.username }),
          },
        }
      : {}),
    text: messageText(message),
    createdAt,
  };
}

/** 一个任务（给插件看的样子） */
function taskOf(task: Task, now: Date): PluginTask {
  return {
    ref: formatRef(task.ref),
    action: task.action,
    kind: task.schedule.kind,
    schedule: describeSchedule(task.schedule, now),
    ...(task.nextDueAt === undefined ? {} : { nextDueAt: task.nextDueAt }),
    createdBy: creatorOf(task).trim(),
    ...(task.plugin === undefined ? {} : { plugin: task.plugin }),
    createdAt: task.createdAt,
  };
}

/** 一条记忆（给插件看的样子） */
function memoryOf(memory: Memory): PluginMemory {
  return {
    ref: formatRef(memory.ref),
    content: memory.content,
    createdAt: memory.createdAt,
    updatedAt: memory.updatedAt,
    createdBy: memory.createdBy,
  };
}

/** 设置项能不能给插件读：核心服务自己的（原有的那些）、不是密钥的 */
function readable(name: string): boolean {
  return isSettingName(name) && definitionOf(name).kind !== 'secret';
}

/** 设置项的值交给插件：数组复制一份冻上 */
function copyValue(value: unknown): CoreSettingValue {
  if (Array.isArray(value)) return Object.freeze([...(value as string[])]);
  return value as CoreSettingValue;
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 参数的类型不对时的说法：参数名接在前面，如「time 须为字符串」 */
const mustBe = {
  string: '须为字符串',
  integer: '须为整数',
  integers: '须为整数的数组',
  positive: '须为正整数',
  number: '须为数字',
  boolean: '须为布尔值',
  object: '须为对象',
  function: '须为函数',
  chat: '须为整数或数字字符串',
} as const;

type Check = readonly [name: string, ok: boolean, rule: keyof typeof mustBe];

/** 第一个不对的参数写成一句（如「time 须为字符串」）；都对时 undefined */
function wrongArg(checks: readonly Check[]): string | undefined {
  const bad = checks.find(([, ok]) => !ok);
  return bad && `${bad[0]} ${mustBe[bad[2]]}`;
}

const isString = (value: unknown): value is string => typeof value === 'string';
const optional = (value: unknown, check: (value: unknown) => boolean) =>
  value === undefined || check(value);
const isInteger = (value: unknown) => Number.isSafeInteger(value);
const isIntegers = (value: unknown) => Array.isArray(value) && value.every(isInteger);
const isPositive = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0;
const isNumber = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
const isObject = (value: unknown) => typeof value === 'object' && value !== null;
/** 可选的参数对象：不给、给对象都行 */
const isOptions = (value: unknown) => value === undefined || isObject(value);

/** 只读的方法没有返回失败的口子：参数不对时抛错 */
function assertArgs(checks: readonly Check[]): void {
  const wrong = wrongArg(checks);
  if (wrong) throw new TypeError(wrong);
}

/**
 * 在根 Context 上挂八个模块。每个方法先认调用方（callerOf）：不是插件、inject 里没写这个模块、已经撤掉了的抛错。
 * 再查参数的类型：返回结果的方法以失败返回（「time 须为字符串」），只读的方法抛错；不让底下模块的报错漏出去
 */
export function registerCoreModules(root: Context, deps: CoreModulesDeps): void {
  const { callerOf, logger, settings } = deps;
  const makeRequester = deps.createRequester ?? (() => createSafeRequester());
  /** 每个插件经 ctx.telegram 发出的消息：插件名 → 「chatId:messageId」，按发出的先后 */
  const sentByPlugin = new Map<string, Set<string>>();

  /** 认调用方：不是插件、没在 inject 里写 module、已经撤掉了的抛错 */
  function use(ctx: Context, module: CoreModuleName): ModuleCaller {
    const caller = callerOf(ctx);
    if (!caller.inject.includes(module)) {
      throw new Error(`插件 ${caller.plugin} 未在 inject 中声明 ${module}`);
    }
    if (!caller.alive()) throw new Error(`插件 ${caller.plugin} 已卸载`);
    return caller;
  }

  const missing = () => new Error('核心服务未提供此模块');
  async function core(): Promise<CoreAccess> {
    if (!deps.core) throw missing();
    return deps.core;
  }
  /** 任务、记忆：组件没启动时抛错 */
  async function tasksOf(): Promise<PluginTaskAccess> {
    const tasks = await (await core()).tasks();
    if (!tasks) throw missing();
    return tasks;
  }
  async function memoriesOf(): Promise<PluginMemoryAccess> {
    const memories = await (await core()).memories();
    if (!memories) throw missing();
    return memories;
  }

  /** 写的操作记一行日志：哪个插件、哪个模块、做了什么、成没成 */
  function logged<T extends ModuleResult>(
    plugin: string,
    module: CoreModuleName,
    action: string,
    fields: object,
    result: T,
  ): T {
    const entry = {
      plugin,
      module,
      action,
      ...fields,
      ok: result.ok,
      ...(result.ok ? {} : { error: result.error }),
    };
    logger.info(entry, 'plugins.module');
    return result;
  }

  /** 会话的概况；没有这个会话（含空的 id）时 undefined */
  async function overviewOf(conversationId: string): Promise<ConversationOverview | undefined> {
    if (conversationId === '') return undefined;
    return (await core()).storage.overview(conversationId, { textChars: 0 });
  }

  class ConversationsService extends Service implements ConversationsModule {
    constructor(ctx: Context) {
      super(ctx, 'conversations');
    }
    async get(conversationId: string): Promise<ConversationInfo | undefined> {
      use(this.ctx, 'conversations');
      assertArgs([['conversationId', isString(conversationId), 'string']]);
      return conversationInfo(await core(), conversationId);
    }
    async list(options: { platform?: string } = {}): Promise<ConversationInfo[]> {
      use(this.ctx, 'conversations');
      assertArgs([
        ['options', isOptions(options), 'object'],
        ['platform', optional(options?.platform, isString), 'string'],
      ]);
      const platform = options?.platform;
      const access = await core();
      const overviews = await access.storage.overviews({ textChars: 0 });
      return overviews
        .filter((overview) => platform === undefined || overview.platform === platform)
        .map((overview) => infoOf(access, overview));
    }
    async messages(
      conversationId: string,
      options: { before?: number; limit?: number } = {},
    ): Promise<ConversationMessages | undefined> {
      use(this.ctx, 'conversations');
      assertArgs([
        ['conversationId', isString(conversationId), 'string'],
        ['options', isOptions(options), 'object'],
        ['before', optional(options?.before, isNumber), 'number'],
        ['limit', optional(options?.limit, isNumber), 'number'],
      ]);
      const access = await core();
      if (!(await overviewOf(conversationId))) return undefined;
      const wanted = options?.limit;
      const limit =
        wanted === undefined
          ? defaultPluginMessages
          : Math.min(maxPluginMessages, Math.max(1, Math.floor(wanted)));
      const store = await access.storage.openConversation(conversationId);
      // 不给的那些不占条数，接着往前取：一页全是不给的时，插件拿不到序号，就翻不下去了
      const messages: ConversationMessage[] = [];
      let before = options?.before;
      let hasMore = true;
      while (hasMore && messages.length < limit) {
        const page = await store.page({
          ...(before === undefined ? {} : { before }),
          limit: limit - messages.length,
        });
        messages.unshift(...page.entries.flatMap((entry) => messageOf(entry) ?? []));
        before = page.entries[0]?.seq;
        ({ hasMore } = page);
      }
      return { messages, hasMore };
    }
  }

  class SessionsService extends Service implements SessionsModule {
    constructor(ctx: Context) {
      super(ctx, 'sessions');
    }
    async event(
      conversationId: string,
      text: string,
      options: { reply?: boolean } = {},
    ): Promise<ModuleResult> {
      const { plugin } = use(this.ctx, 'sessions');
      const reply = options?.reply === true;
      const done = (result: ModuleResult) =>
        logged(
          plugin,
          'sessions',
          'event',
          { conversationId: String(conversationId), reply },
          result,
        );
      const wrong = wrongArg([
        ['conversationId', isString(conversationId), 'string'],
        ['text', isString(text), 'string'],
        ['options', isOptions(options), 'object'],
        ['reply', optional(options?.reply, (value) => typeof value === 'boolean'), 'boolean'],
      ]);
      if (wrong) return done(failed(wrong));
      const body = text.trim();
      if (!body) return done(failed('事件正文不能为空'));
      if ([...body].length > maxPluginEventChars) {
        return done(failed(`事件正文超过 ${maxPluginEventChars} 字`));
      }
      if (conversationId === '') return done(failed('会话不存在'));
      try {
        const problem = await writeEvent(plugin, conversationId, body, reply);
        return done(problem === undefined ? { ok: true } : failed(problem));
      } catch (error) {
        logger.error({ plugin, conversationId, error: String(error) }, 'plugins.module_failed');
        return done(failed('事件写入失败'));
      }
    }
  }

  const memberActions: readonly string[] = ['ban', 'kick', 'mute', 'unban', 'unmute'];
  const taskKinds: readonly string[] = ['once', 'daily', 'weekdays', 'weekly', 'monthly'];

  class TasksService extends Service implements TasksModule {
    constructor(ctx: Context) {
      super(ctx, 'tasks');
    }
    async list(conversationId: string): Promise<ModuleResult<{ tasks: PluginTask[] }>> {
      use(this.ctx, 'tasks');
      const wrong = wrongArg([['conversationId', isString(conversationId), 'string']]);
      if (wrong) return failed(wrong);
      // 只是列出：CLI 会话也照常列（列出来是空的），不照建任务的检查
      await tasksOf();
      const access = await core();
      if (!(await overviewOf(conversationId))) return failed('会话不存在');
      const tasks = await access.storage.listTasks({ conversationId, status: 'active' });
      const now = new Date();
      return { ok: true, tasks: tasks.map((task) => taskOf(task, now)) };
    }
    async create(
      conversationId: string,
      input: PluginTaskInput,
    ): Promise<ModuleResult<{ task: PluginTask }>> {
      const { plugin } = use(this.ctx, 'tasks');
      const done = (result: ModuleResult<{ task: PluginTask }>) =>
        logged(
          plugin,
          'tasks',
          'create',
          {
            conversationId: String(conversationId),
            ...(result.ok ? { ref: result.task.ref } : {}),
          },
          result,
        );
      const wrong = wrongArg([
        ['conversationId', isString(conversationId), 'string'],
        ['input', isObject(input), 'object'],
      ]);
      if (wrong) return done(failed(wrong));
      if (!taskKinds.includes(input.kind)) {
        return done(failed('kind 须为 once、daily、weekdays、weekly、monthly 之一'));
      }
      const wrongField = wrongArg([
        ['action', isString(input.action), 'string'],
        ['at', optional(input.at, isString), 'string'],
        ['time', optional(input.time, isString), 'string'],
        ['weekday', optional(input.weekday, isInteger), 'integer'],
        ['day', optional(input.day, isInteger), 'integer'],
        ['until', optional(input.until, isString), 'string'],
      ]);
      if (wrongField) return done(failed(wrongField));
      const tasks = await tasksOf();
      const result = await tasks.createByPlugin({
        kind: input.kind,
        ...(input.at === undefined ? {} : { at: input.at }),
        ...(input.time === undefined ? {} : { time: input.time }),
        ...(input.weekday === undefined ? {} : { weekday: input.weekday }),
        ...(input.day === undefined ? {} : { day: input.day }),
        ...(input.until === undefined ? {} : { until: input.until }),
        conversationId,
        plugin,
        action: input.action,
      });
      if (!result.ok) return done(failed(result.error));
      return done({ ok: true, task: taskOf(result.task, new Date()) });
    }
    async cancel(conversationId: string, ref: string): Promise<ModuleResult<{ task: PluginTask }>> {
      const { plugin } = use(this.ctx, 'tasks');
      const done = (result: ModuleResult<{ task: PluginTask }>) =>
        logged(
          plugin,
          'tasks',
          'cancel',
          { conversationId: String(conversationId), ref: String(ref) },
          result,
        );
      const wrong = wrongArg([
        ['conversationId', isString(conversationId), 'string'],
        ['ref', isString(ref), 'string'],
      ]);
      if (wrong) return done(failed(wrong));
      const result = await (await tasksOf()).cancelByPlugin(conversationId, ref, plugin);
      return done(
        result.ok ? { ok: true, task: taskOf(result.task, new Date()) } : failed(result.error),
      );
    }
  }

  /** 记忆功能关着时是失败 */
  const memoryOff = () => !settings().values().LUOLI_MEMORY;

  class MemoriesService extends Service implements MemoriesModule {
    constructor(ctx: Context) {
      super(ctx, 'memories');
    }
    async list(conversationId: string): Promise<ModuleResult<{ memories: PluginMemory[] }>> {
      use(this.ctx, 'memories');
      const wrong = wrongArg([['conversationId', isString(conversationId), 'string']]);
      if (wrong) return failed(wrong);
      if (memoryOff()) return failed('记忆功能已关闭');
      await memoriesOf();
      const access = await core();
      if (!(await overviewOf(conversationId))) return failed('会话不存在');
      const memories = await access.storage.listMemories(conversationId);
      return { ok: true, memories: memories.map(memoryOf) };
    }
    async add(
      conversationId: string,
      content: string,
    ): Promise<ModuleResult<{ memory: PluginMemory }>> {
      const { plugin } = use(this.ctx, 'memories');
      const done = (result: ModuleResult<{ memory: PluginMemory }>) =>
        logged(
          plugin,
          'memories',
          'add',
          {
            conversationId: String(conversationId),
            ...(result.ok ? { ref: result.memory.ref } : {}),
          },
          result,
        );
      const wrong = wrongArg([
        ['conversationId', isString(conversationId), 'string'],
        ['content', isString(content), 'string'],
      ]);
      if (wrong) return done(failed(wrong));
      if (memoryOff()) return done(failed('记忆功能已关闭'));
      const memories = await memoriesOf();
      if (!(await overviewOf(conversationId))) return done(failed('会话不存在'));
      const result = await memories.plugin(plugin).add(conversationId, content);
      if (!result.ok) return done(failed(problemText(result.problem, 'add')));
      return done({ ok: true, memory: memoryOf(result.memory) });
    }
  }

  class FeedsService extends Service implements FeedsModule {
    constructor(ctx: Context) {
      super(ctx, 'feeds');
    }
    async read(
      conversationId: string,
      task: string,
      options: { limit?: number; before?: number } = {},
    ): Promise<ModuleResult<{ text: string }>> {
      use(this.ctx, 'feeds');
      const wrong = wrongArg([
        ['conversationId', isString(conversationId), 'string'],
        ['task', isString(task), 'string'],
        ['options', isOptions(options), 'object'],
      ]);
      if (wrong) return failed(wrong);
      const limit = options?.limit;
      const before = options?.before;
      if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= 20)) {
        return failed('limit 须为 1 到 20 的整数');
      }
      if (before !== undefined && !isPositive(before)) return failed('before 须为正整数');
      const tasks = await tasksOf();
      const result = await tasks.readFeed(conversationId, task, {
        ...(limit === undefined ? {} : { limit }),
        ...(before === undefined ? {} : { before }),
      });
      return result.ok ? { ok: true, text: result.text } : failed(result.error);
    }
  }

  class SettingsService extends Service implements SettingsModule {
    constructor(ctx: Context) {
      super(ctx, 'settings');
    }
    get(name: string): CoreSettingValue {
      use(this.ctx, 'settings');
      assertArgs([['name', isString(name), 'string']]);
      if (!readable(name)) return undefined;
      return copyValue((settings().values() as Record<string, unknown>)[name]);
    }
    values(): Readonly<Record<string, CoreSettingValue>> {
      use(this.ctx, 'settings');
      const values = settings().values() as Record<string, unknown>;
      return Object.freeze(
        Object.fromEntries(
          Object.keys(values)
            .filter((name) => readable(name))
            .map((name) => [name, copyValue(values[name])]),
        ),
      );
    }
    subscribe(listener: (change: { readonly changed: readonly string[] }) => void): () => void {
      const caller = this.ctx;
      const { plugin } = use(caller, 'settings');
      assertArgs([['listener', typeof listener === 'function', 'function']]);
      return caller.effect(
        () =>
          settings().subscribe(({ before, after }) => {
            const changed = Object.keys(after).filter(
              (name) =>
                readable(name) &&
                !sameValue(
                  (before as Record<string, unknown>)[name],
                  (after as Record<string, unknown>)[name],
                ),
            );
            if (changed.length === 0) return;
            const report = (error: unknown) =>
              logger.error({ plugin, error: String(error) }, 'plugins.settings_listener_failed');
            try {
              const result: unknown = listener({ changed: Object.freeze(changed) });
              if (result instanceof Promise) result.catch(report);
            } catch (error) {
              report(error);
            }
          }),
        'settings.subscribe',
      );
    }
  }

  class HttpService extends Service implements HttpModule {
    constructor(ctx: Context) {
      super(ctx, 'http');
    }
    requester(): Requester {
      const caller = this.ctx;
      const { plugin } = use(caller, 'http');
      let created: Requester | undefined;
      caller.effect(() => {
        created = makeRequester();
        return () => {
          created!.close().catch((error: unknown) => {
            logger.warn({ plugin, error: String(error) }, 'plugins.requester_close_failed');
          });
        };
      }, 'http.requester');
      return created!;
    }
  }

  /** chatId 写成字符串：整数（群是负数）、整数的字符串才认；不认时 undefined */
  function chatOf(chatId: unknown): string | undefined {
    if (typeof chatId !== 'string' && typeof chatId !== 'number') return undefined;
    const text = String(chatId).trim();
    return /^-?\d+$/.test(text) && Number.isSafeInteger(Number(text)) ? text : undefined;
  }

  class TelegramService extends Service implements TelegramModule {
    constructor(ctx: Context) {
      super(ctx, 'telegram');
    }
    async send(
      chatId: string | number,
      text: string,
      options: { replyTo?: number } = {},
    ): Promise<ModuleResult<{ messageIds: number[] }>> {
      const { plugin } = use(this.ctx, 'telegram');
      const chat = chatOf(chatId);
      const done = (result: ModuleResult<{ messageIds: number[] }>) =>
        logged(
          plugin,
          'telegram',
          'send',
          { chatId: chat ?? String(chatId), ...(result.ok ? { messages: result.messageIds } : {}) },
          result,
        );
      const wrong = wrongArg([
        ['chatId', chat !== undefined, 'chat'],
        ['text', isString(text), 'string'],
        ['options', isOptions(options), 'object'],
        ['replyTo', optional(options?.replyTo, isPositive), 'positive'],
      ]);
      if (wrong) return done(failed(wrong));
      const bot = deps.telegram();
      if (!bot) return done(failed('Telegram 未启动'));
      if (!text.trim()) return done(failed('消息内容不能为空'));
      const result = await bot.post(chat!, text, options?.replyTo);
      if (!result.ok) return done(failed(telegramFailure(result.reason, '消息发送失败')));
      const sent = sentByPlugin.get(plugin) ?? new Set<string>();
      for (const id of result.messageIds) sent.add(`${chat}:${id}`);
      // 只记最近的 maxTrackedMessages 条：Set 按加入的先后，删掉最早的
      for (const key of sent) {
        if (sent.size <= maxTrackedMessages) break;
        sent.delete(key);
      }
      sentByPlugin.set(plugin, sent);
      return done({ ok: true, messageIds: [...result.messageIds] });
    }
    async edit(chatId: string | number, messageId: number, text: string): Promise<ModuleResult> {
      const { plugin } = use(this.ctx, 'telegram');
      const chat = chatOf(chatId);
      const done = (result: ModuleResult) =>
        logged(plugin, 'telegram', 'edit', { chatId: chat ?? String(chatId), messageId }, result);
      const wrong = wrongArg([
        ['chatId', chat !== undefined, 'chat'],
        ['messageId', isPositive(messageId), 'positive'],
        ['text', isString(text), 'string'],
      ]);
      if (wrong) return done(failed(wrong));
      const bot = deps.telegram();
      if (!bot) return done(failed('Telegram 未启动'));
      if (!sentByPlugin.get(plugin)?.has(`${chat}:${messageId}`)) {
        return done(failed('仅能编辑本插件本次启动后发出的消息'));
      }
      if (!text.trim()) return done(failed('消息内容不能为空'));
      const result = await bot.editText(chat!, messageId, text);
      return done(
        result.ok ? { ok: true } : failed(telegramFailure(result.reason, '消息编辑失败')),
      );
    }
    async delete(chatId: string | number, messageId: number): Promise<ModuleResult> {
      const { plugin } = use(this.ctx, 'telegram');
      const chat = chatOf(chatId);
      const done = (result: ModuleResult) =>
        logged(plugin, 'telegram', 'delete', { chatId: chat ?? String(chatId), messageId }, result);
      const wrong = wrongArg([
        ['chatId', chat !== undefined, 'chat'],
        ['messageId', isPositive(messageId), 'positive'],
      ]);
      if (wrong) return done(failed(wrong));
      const bot = deps.telegram();
      if (!bot) return done(failed('Telegram 未启动'));
      const key = `${chat}:${messageId}`;
      if (!sentByPlugin.get(plugin)?.has(key)) {
        return done(failed('仅能删除本插件本次启动后发出的消息'));
      }
      const result = await bot.remove(chat!, messageId);
      if (!result.ok) return done(failed(telegramFailure(result.reason, '消息删除失败')));
      sentByPlugin.get(plugin)?.delete(key);
      return done({ ok: true });
    }
    async manageMember(
      context: ToolContext,
      input: ManageMemberInput,
    ): Promise<ModuleResult<{ text: string }>> {
      const caller = use(this.ctx, 'telegram');
      const wrong = wrongArg([
        ['context', isObject(context), 'object'],
        ['input', isObject(input), 'object'],
        ['uid', isString(input?.uid), 'string'],
        ['minutes', optional(input?.minutes, isPositive), 'positive'],
      ]);
      if (wrong) return failed(wrong);
      const { action, uid } = input;
      if (!memberActions.includes(action)) {
        return failed(`action 须为 ${memberActions.join('、')} 之一`);
      }
      // 别的操作没有时长
      const minutes = action === 'ban' || action === 'mute' ? input.minutes : undefined;
      // 写法不一样的同一个 id（如前面带 0）先变成一样的，后面才比得出是不是 owner、是不是她自己
      const target = /^\d+$/.test(uid) && isPositive(Number(uid)) ? String(Number(uid)) : undefined;
      const fields = {
        action,
        ...(target === undefined ? {} : { uid: target }),
        ...(minutes === undefined ? {} : { minutes }),
      };
      return asOwner(caller, context, 'member', { scope: 'groups', fields }, async (request) => {
        if (target === undefined) {
          return { ok: false, reason: 'bad-uid', error: `uid ${mustBe.positive}` };
        }
        return deps.telegram()?.manageMember({
          ...request,
          action,
          uid: target,
          ...(minutes === undefined ? {} : { minutes }),
        });
      });
    }
    async manageMessages(
      context: ToolContext,
      input: ManageMessagesInput,
    ): Promise<ModuleResult<{ text: string }>> {
      const caller = use(this.ctx, 'telegram');
      const wrong = wrongArg([
        ['context', isObject(context), 'object'],
        ['input', isObject(input), 'object'],
        ['ids', optional(input?.ids, isIntegers), 'integers'],
        ['from', optional(input?.from, isInteger), 'integer'],
        ['to', optional(input?.to, isInteger), 'integer'],
        ['last', optional(input?.last, isPositive), 'positive'],
        ['uid', optional(input?.uid, isString), 'string'],
      ]);
      if (wrong) return failed(wrong);
      const { action, ids, from, to, last, uid } = input;
      if (action !== 'delete') return failed('action 须为 delete');
      const options = { scope: 'groups-and-owner', fields: { action } } as const;
      return asOwner(caller, context, 'message', options, async (request) =>
        deps.telegram()?.deleteMessages({
          ...request,
          select: { ids, from, to, last, uid },
          triggers: context.triggers.map(({ messageId, platformMessageId }) => ({
            messageId,
            ...(platformMessageId === undefined ? {} : { platformMessageId }),
          })),
        }),
      );
    }
  }

  /**
   * 一次管理 Telegram 的要求（ADR-0048）：是 owner 要求的（refuseUnlessOwner）才走到 run，由它交给 Telegram 前端，前端没启动
   * 时给 undefined。没做的记一行 telegram.*_refused，fields 是日志另带的几项
   */
  async function asOwner(
    { plugin, installed }: ModuleCaller,
    context: ToolContext,
    kind: ConfirmKind,
    { scope, fields }: { scope: TelegramScope; fields: object },
    run: (request: ConfirmRequest) => Promise<ConfirmOutcome<string> | undefined>,
  ): Promise<ModuleResult<{ text: string }>> {
    const conversationId = context.conversation.id ?? '';
    const place = await overviewOf(conversationId);
    const chatId = place?.platformConversationId;
    const refused = (reason: string, error: string) => {
      logger.info(
        {
          plugin,
          conversationId,
          ...(chatId === undefined ? {} : { chatId }),
          ...fields,
          reason,
        },
        `telegram.${kind}_refused`,
      );
      return failed(error);
    };
    const owner = settings().values().LUOLI_TELEGRAM_OWNER;
    const refusal = refuseUnlessOwner({ owner, place, scope, context });
    if (refusal || owner === undefined || chatId === undefined) {
      const reason = refusal ?? 'not-owner';
      return refused(reason, ownerRequestTexts[reason]);
    }
    const outcome = await run({
      conversationId,
      chatId,
      requester: owner,
      ...(context.toolCallId === undefined ? {} : { toolCallId: context.toolCallId }),
      signal: context.abortSignal,
      installed,
      record: (text) => recordEvent(plugin, conversationId, kind, text),
    });
    if (!outcome) return refused('not-started', 'Telegram 未启动');
    if (outcome.ok) return { ok: true, text: outcome.text };
    if ('error' in outcome) return refused(outcome.reason, outcome.error);
    return refused(
      outcome.reason,
      outcome.reason === 'not-owner'
        ? ownerRequestTexts['not-owner']
        : telegramFailure(outcome.reason, ''),
    );
  }

  /**
   * 替插件往会话里写一条事件，正文开头写明来自哪个插件；reply 时触发一次回复，会话的平台这时触发不了的不写。text 已经去掉首尾
   * 空白、不为空。返回没写成的原因，写成了没有
   */
  async function writeEvent(
    plugin: string,
    conversationId: string,
    text: string,
    reply: boolean,
  ): Promise<string | undefined> {
    if (!(await overviewOf(conversationId))) return '会话不存在';
    const { outcome, events } = await (
      await core()
    ).sessionEvents.post(conversationId, [
      {
        event: { type: 'plugin', plugin },
        text: `来自插件 ${plugin}：${text}`,
        mode: reply ? 'reply' : 'record',
        about: { ref: '', action: [...text.split('\n', 1)[0]!].slice(0, maxHeadChars).join('') },
      },
    ]);
    switch (outcome) {
      case 'delivered':
        logger.info({ conversationId, plugin, reply }, 'task.plugin_event');
        return undefined;
      case 'refused':
        return '此会话不接收事件';
      case 'unreachable':
      case 'waiting':
        return '此会话无法触发回复';
      case 'failed': {
        const [written] = events;
        const error = written && 'error' in written ? written.error : undefined;
        logger.error({ conversationId, plugin, error }, 'task.plugin_event_failed');
        return '事件写入失败';
      }
    }
  }

  /** 替插件往会话里写一条事件，不叫她说话；写不进去只记日志 */
  async function recordEvent(
    plugin: string,
    conversationId: string,
    kind: ConfirmKind,
    text: string,
  ): Promise<void> {
    try {
      const problem = await writeEvent(plugin, conversationId, text, false);
      if (problem !== undefined) {
        logger.warn({ plugin, conversationId, error: problem }, `telegram.${kind}_event_failed`);
      }
    } catch (error) {
      logger.error(
        { plugin, conversationId, error: String(error) },
        `telegram.${kind}_event_failed`,
      );
    }
  }

  new ConversationsService(root);
  new SessionsService(root);
  new TasksService(root);
  new MemoriesService(root);
  new FeedsService(root);
  new SettingsService(root);
  new HttpService(root);
  new TelegramService(root);
}
