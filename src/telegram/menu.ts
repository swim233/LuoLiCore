import { setTimeout as sleep } from 'node:timers/promises';
import type { Logger } from '../core/index.js';
import { transientFailure } from './adapter.js';
import { ownerCommandsInGroups, type TelegramCommand } from './command.js';
import type { TelegramSettings } from './config.js';

// 指令菜单按人显示（ADR-0040）：成员看到自己能用的，owner 看到全部，靠 Bot API 的 scope 区分，窄的盖过宽的。菜单只管
// 显示，能不能用由 bot 和插件的指令表拦。登记过哪几份只记在内存里：上一次运行留下的不管

/** 给谁看（Bot API 的 BotCommandScope）：所有人、所有私聊、某个群里的某个人、某个私聊 */
export type MenuScope =
  | { type: 'default' }
  | { type: 'all_private_chats' }
  | { type: 'chat_member'; chat_id: number; user_id: number }
  | { type: 'chat'; chat_id: number };

export type MenuCommand = { command: string; description: string };

/** 插件的一条指令里菜单要用的 */
export type MenuPluginCommand = { name: string; description: string; ownerOnly: boolean };

export type MenuTiming = {
  /** 插件的指令、owner、白名单变了以后多久没再变才登记 */
  delayMs: number;
  /** 连不上、5xx、429 没给等多久时，等多久再试 */
  retryMs: number;
  /** 429 给的时间最多等多久 */
  maxWaitMs: number;
};

const defaultTiming: Readonly<MenuTiming> = Object.freeze({
  delayMs: 1000,
  retryMs: 3000,
  maxWaitMs: 60_000,
});

/** 一份最多重试几次 */
const maxRetries = 2;

/** 内置的几条，插件的接在后面 */
const builtinMenu: ReadonlyArray<{ command: TelegramCommand; description: string }> = [
  { command: 'compact', description: '压缩上下文：之前的对话并成摘要' },
  { command: 'clear', description: '清空上下文：忘掉之前的对话，不能撤销' },
  { command: 'dismiss', description: '移除消息：将被回复的消息移出上下文，不能撤销' },
  { command: 'usage', description: '查看上下文的占用情况' },
];

/** 此刻该有的各份菜单：群里的成员、能私聊的人；填写了 owner 时另有白名单里每个群的 owner、和她私聊的 owner */
function menusOf(
  { owner, chats, users }: Pick<TelegramSettings, 'owner' | 'chats' | 'users'>,
  plugins: readonly MenuPluginCommand[],
): Array<{ scope: MenuScope; commands: MenuCommand[] }> {
  // 说明压成一行、最多 256 个字符，一份最多 100 条（Telegram 的上限）
  const menu = (builtin: typeof builtinMenu, extra: readonly MenuPluginCommand[]): MenuCommand[] =>
    [
      ...builtin,
      ...extra.map(({ name, description }) => ({
        command: name,
        description: [...description.replace(/\s+/g, ' ').trim()].slice(0, 256).join(''),
      })),
    ].slice(0, 100);
  const open = plugins.filter(({ ownerOnly }) => !ownerOnly);
  const inGroups = builtinMenu.filter(({ command }) => !ownerCommandsInGroups.has(command));
  const all = menu(builtinMenu, plugins);
  const ownerScopes: MenuScope[] =
    owner === undefined
      ? []
      : [
          ...[...chats].map((chat): MenuScope => ({
            type: 'chat_member',
            chat_id: Number(chat),
            user_id: Number(owner),
          })),
          ...(users.has(owner) ? [{ type: 'chat' as const, chat_id: Number(owner) }] : []),
        ];
  return [
    { scope: { type: 'default' }, commands: menu(inGroups, open) },
    { scope: { type: 'all_private_chats' }, commands: menu(builtinMenu, open) },
    ...ownerScopes.map((scope) => ({ scope, commands: all })),
  ];
}

/**
 * 登记指令菜单：算出此刻该有哪几份，和登记过的比，只发变了的，先撤掉不再需要的。一份一份排着发；一轮还没做完时又
 * 变了，做完以后照最新的再来一轮。一份失败不影响别的（重试的规矩见 attempt）
 */
export function createCommandMenus({
  settings,
  plugins,
  set,
  remove,
  logger,
  timing = {},
}: {
  /** 此刻的设置（owner、两个白名单） */
  settings: () => TelegramSettings;
  /** 此刻插件的指令 */
  plugins: () => readonly MenuPluginCommand[];
  /** 登记一份、撤掉一份；失败时抛错，中止时不等回应 */
  set: (scope: MenuScope, commands: readonly MenuCommand[], signal: AbortSignal) => Promise<void>;
  remove: (scope: MenuScope, signal: AbortSignal) => Promise<void>;
  logger: Logger;
  timing?: Partial<MenuTiming>;
}) {
  const { delayMs, retryMs, maxWaitMs } = { ...defaultTiming, ...timing };
  /**
   * Telegram 那边有的，按 scope。content 是登记成了的内容；没有时是说不准（登记或撤掉没成，那边可能是旧的、新的或已经
   * 没有）：还要的下次重新登记，不要的下次再撤。撤掉时被明确拒绝的（如 bot 已经不在那个群里）当作没有了，不再撤
   */
  const known = new Map<string, { scope: MenuScope; content?: string }>();
  const stopping = new AbortController();
  const { signal } = stopping;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let again = false;

  /** 设置里和菜单有关的几项写成一段文字，比有没有变 */
  const audience = () => {
    const { owner, chats, users } = settings();
    return JSON.stringify([owner ?? null, [...chats].sort(), [...users].sort()]);
  };
  let seen = audience();

  /**
   * 发一次请求，过一会儿可能会好的失败（见 transientFailure）等一会儿再试，最多重试 maxRetries 次。最后没成时记一行
   * telegram.commands_failed；停下了马上放弃，不记。refused：Telegram 明确拒绝了，再发也一样；unsure：可能其实改了
   * （5xx、连不上），或者一直是 429、还没有执行，值得下次再发
   */
  async function attempt(
    method: 'setMyCommands' | 'deleteMyCommands',
    scope: MenuScope,
    send: () => Promise<void>,
  ): Promise<'done' | 'refused' | 'unsure'> {
    let unsure = false;
    for (let retries = 0; ; retries++) {
      try {
        await send();
        return 'done';
      } catch (error) {
        if (signal.aborted) return 'unsure';
        const transient = transientFailure(error);
        if (transient?.kind === 'network') unsure = true;
        if (transient && retries < maxRetries) {
          const ms = Math.min(transient.retryAfterMs ?? retryMs, maxWaitMs);
          await sleep(ms, undefined, { signal }).catch(() => {});
          if (signal.aborted) return 'unsure';
          continue;
        }
        logger.warn(
          {
            method,
            error: error instanceof Error ? error.message : String(error),
            scope: scope.type,
            ...('chat_id' in scope ? { chatId: String(scope.chat_id) } : {}),
          },
          'telegram.commands_failed',
        );
        return unsure || transient ? 'unsure' : 'refused';
      }
    }
  }

  async function round(): Promise<void> {
    const wanted = menusOf(settings(), plugins()).map(({ scope, commands }) => ({
      key: JSON.stringify(scope),
      scope,
      commands,
      content: JSON.stringify(commands),
    }));
    const keys = new Set(wanted.map(({ key }) => key));
    let menus = 0;
    let removed = 0;
    for (const [key, { scope }] of [...known]) {
      if (signal.aborted) break;
      if (keys.has(key)) continue;
      const outcome = await attempt('deleteMyCommands', scope, () => remove(scope, signal));
      if (outcome === 'unsure') known.set(key, { scope });
      else known.delete(key);
      if (outcome === 'done') removed++;
    }
    for (const { key, scope, commands, content } of wanted) {
      if (signal.aborted) break;
      if (known.get(key)?.content === content) continue;
      const outcome = await attempt('setMyCommands', scope, () => set(scope, commands, signal));
      if (outcome === 'done') {
        known.set(key, { scope, content });
        menus++;
      } else if (outcome === 'unsure' || known.has(key)) known.set(key, { scope });
    }
    if (menus > 0 || removed > 0) {
      logger.info({ menus, ...(removed > 0 ? { removed } : {}) }, 'telegram.commands_registered');
    }
  }

  /** 马上来一轮；正在进行时，做完以后照最新的再来一轮 */
  function run(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        await round();
      } while (again && !signal.aborted);
      running = undefined;
    })();
    return running;
  }

  /** 插件的指令可能变了：delayMs 内没再变就来一轮（都没变时什么都不发） */
  function changed(): void {
    if (signal.aborted) return;
    clearTimeout(timer);
    timer = setTimeout(() => void run(), delayMs);
  }

  return {
    /** 启动时的那一轮；返回的 promise 在做完时兑现（成功或失败都算），从不拒绝 */
    start: run,
    changed,
    /** 设置改了：owner、两个白名单没变时什么都不做，连上次没成的也不重试 */
    settingsChanged(): void {
      const now = audience();
      if (now === seen) return;
      seen = now;
      changed();
    },
    /** 正在进行的一轮做完（测试用） */
    settled: () => running ?? Promise.resolve(),
    /** 停下：不再登记，正在发的、正在等重试的立即放弃 */
    async stop(): Promise<void> {
      clearTimeout(timer);
      stopping.abort();
      await running;
    },
  };
}
