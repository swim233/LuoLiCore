import type { Logger } from '../../core/index.js';
import type { PluginCommand, PluginCommandRequest } from '../../plugin-api.js';
import { commandDeniedText, telegramCommands } from '../../telegram/command.js';
import { oneLine } from './modules.js';

// 插件的指令（ADR-0030）：插件在 apply 里经 ctx.commands 注册 `/名字`，Telegram 和 CLI 都能用（见 PluginCommands）。
// 和内置的、别的插件已注册的重名时只有这一条不生效，插件照常安装。执行最多 30 秒，核心服务退出时中止；卸载、
// 重新安装时先等正在执行的做完（同工具调用，由宿主的 drain 等）

/**
 * 内置的指令（Telegram、CLI 自己的）：插件的指令不能用这些名字。Telegram 的照它认指令的那一份拼进来；
 * CLI 的 compact、clear 和 Telegram 的同名，另有一条 exit（结束 CLI）写在这里：CLI 是核心服务的客户端，这里不引它的代码
 */
export const builtinCommands: readonly string[] = [...telegramCommands, 'exit'];

/** 指令名：小写字母、数字、下划线，字母开头，最多 32 个字符（Telegram 指令菜单的规矩） */
const commandNamePattern = /^[a-z][a-z0-9_]{0,31}$/;

/** 一条指令最多执行多久 */
const commandTimeoutMs = 30_000;

/** 执行出错、到时的那一句（Telegram 引用指令回它，CLI 照内置指令的样子显示它） */
const commandFailedText = '指令执行失败';
const commandTimedOutText = '指令执行超时';

/**
 * 找插件注册的一样东西（工具、指令）：没找到、而它所属的插件正在安装、重新安装、重新加载（settling 给出要等的）时，
 * 等它做完再找。重新安装失败时接着按原来的配置装回去，所以最多等三轮
 */
export async function findAfterSettling<T>(
  find: () => T | undefined,
  settling: () => Promise<unknown> | undefined,
): Promise<T | undefined> {
  let found = find();
  for (let round = 0; !found && round < 3; round++) {
    const wait = settling();
    if (!wait) break;
    await wait;
    found = find();
  }
  return found;
}

/** 一条指令执行的结果：text 是要回的文字（插件没回、回的是空白时没有）；失败时 error 是给人看的那一句 */
export type CommandOutcome =
  | { ok: true; text?: string }
  | {
      ok: false;
      error: string;
      /** 没有这条指令（CLI 照普通消息发出去） */
      missing?: true;
      /** 被中止（核心服务退出、调用方断开）：不用回 */
      aborted?: true;
      /** 到时了（error 是「指令执行超时」） */
      timedOut?: true;
      /** 仅限 owner 的指令，发指令的人不是：没有执行 */
      denied?: true;
    };

/** 插件的指令（给 Telegram、CLI 的接口用） */
export type PluginCommands = {
  /** 此刻有没有这条指令（插件正在重新安装、重新加载时也算有：run 等它做完） */
  has(name: string): boolean;
  /** 此刻的全部指令：照插件的次序，插件里照注册的先后。ownerOnly：仅限 owner */
  list(): Array<{ name: string; description: string; plugin: string; ownerOnly: boolean }>;
  /**
   * 执行一条指令（最多 30 秒）。signal：调用方的中止（Telegram 关闭、CLI 断开）。isOwner：发指令的人能不能用仅限
   * owner 的指令，由调用方说（Telegram 看是不是 owner，CLI 总是能），不传给插件。在这里、找到了要执行的那一条以后
   * 才判断：插件正在重新安装时，收到指令的那一刻还不知道它限不限
   */
  run(
    name: string,
    request: Omit<PluginCommandRequest, 'signal'> & { isOwner: boolean; signal?: AbortSignal },
  ): Promise<CommandOutcome>;
  /** 核心服务开始退出：正在执行的中止，之后的不再执行 */
  close(): void;
};

/** 一条注册着的指令。install 是哪一次安装（宿主的 Install） */
export type CommandRecord<O extends { plugin: string }> = {
  install: O;
  name: string;
  description: string;
  /** 仅限 owner */
  ownerOnly: boolean;
  run: PluginCommand['run'];
  /** 还注册着（撤掉以后为 false） */
  live: boolean;
  /** 正在执行的次数；降到 0 时叫醒 idle 里等着的（卸载前的 drain） */
  inflight: number;
  idle: Array<() => void>;
};

/**
 * 指令的表。active：这次安装此刻还算数（没撤掉，含正在 apply 的）；usable：此刻能用（还算数、apply 做完过）；
 * settlingOf：这个插件正在安装、重新安装、重新加载时等它做完；order：插件的次序
 */
export function createCommandTable<O extends { plugin: string }>({
  logger,
  report,
  active,
  usable,
  settlingOf,
  order,
  timeoutMs = commandTimeoutMs,
}: {
  logger: Logger;
  /** 打到 stderr 的一行 */
  report: (line: string) => void;
  active: (install: O) => boolean;
  usable: (install: O) => boolean;
  settlingOf: (plugin: string) => Promise<unknown> | undefined;
  order: () => readonly string[];
  timeoutMs?: number;
}) {
  const records: Array<CommandRecord<O>> = [];
  /** 每个名字最后是哪个插件的（它正在重新安装时，这个名字的指令等它做完） */
  const owners = new Map<string, string>();
  const stopping = new AbortController();

  const find = (name: string) =>
    records.find((record) => record.name === name && record.live && usable(record.install));

  /**
   * 注册前检查：名字、说明、run 不对时抛错（这个插件安装失败）；和内置的、别的插件此刻注册着的重名时打一行、
   * 记日志，返回 undefined（只有这一条不生效）。都没问题时返回要登记的那一条（还没登记，见 claim）
   */
  function prepare(owner: O, name: unknown, command: unknown): CommandRecord<O> | undefined {
    const { plugin } = owner;
    if (typeof name !== 'string' || !commandNamePattern.test(name)) {
      throw new Error(
        `指令名 ${String(name)} 须由小写字母、数字、下划线组成，以字母开头，最多 32 个字符`,
      );
    }
    const given = (command ?? {}) as Partial<PluginCommand>;
    if (typeof given.description !== 'string' || !given.description.trim()) {
      throw new Error(`指令 /${name} 未填写说明（description）`);
    }
    if (typeof given.run !== 'function') throw new Error(`指令 /${name} 未填写 run`);
    const ignore = (line: string, clash: string) => {
      report(line);
      logger.warn({ plugin, command: name, clash }, 'plugins.command_ignored');
      return undefined;
    };
    if (builtinCommands.includes(name)) {
      return ignore(`插件 ${plugin} 的指令 /${name} 与内置指令冲突，已忽略`, 'builtin');
    }
    const taken = records.find(
      (record) => record.name === name && record.live && active(record.install),
    );
    if (taken?.install === owner) throw new Error(`指令 /${name} 重复注册`);
    if (taken) {
      return ignore(
        `插件 ${plugin} 的指令 /${name} 与插件 ${taken.install.plugin} 冲突，已忽略`,
        taken.install.plugin,
      );
    }
    return {
      install: owner,
      name,
      description: given.description,
      ownerOnly: Boolean(given.ownerOnly),
      run: given.run,
      live: true,
      inflight: 0,
      idle: [],
    };
  }

  /** 登记好了（宿主放进 records 以后）：这个名字归它 */
  function claim(record: CommandRecord<O>): void {
    owners.set(record.name, record.install.plugin);
  }

  /** 这次安装正在执行的指令 */
  const busy = (owner: O) =>
    records.filter((record) => record.install === owner && record.inflight > 0);

  const done = (record: CommandRecord<O>) => {
    record.inflight--;
    if (record.inflight === 0) for (const resolve of record.idle.splice(0)) resolve();
  };

  const aborted = Symbol('aborted');

  const commands: PluginCommands = {
    has(name) {
      if (find(name)) return true;
      const plugin = owners.get(name);
      return plugin !== undefined && settlingOf(plugin) !== undefined;
    },
    list() {
      return order().flatMap((plugin) =>
        records
          .filter(
            (record) => record.install.plugin === plugin && record.live && usable(record.install),
          )
          .map(({ name, description, ownerOnly }) => ({ name, description, plugin, ownerOnly })),
      );
    },
    async run(name, { signal: caller, isOwner, ...request }) {
      // 插件正在重新安装、重新加载：等它做完再找
      const record = await findAfterSettling(
        () => find(name),
        () => {
          const plugin = owners.get(name);
          return plugin === undefined ? undefined : settlingOf(plugin);
        },
      );
      if (!record) return { ok: false, error: commandFailedText, missing: true };
      const { plugin } = record.install;
      if (stopping.signal.aborted) return { ok: false, error: commandFailedText, aborted: true };
      if (record.ownerOnly && !isOwner)
        return { ok: false, error: commandDeniedText, denied: true };
      const timer = new AbortController();
      const timeout = setTimeout(() => timer.abort(new Error('timeout')), timeoutMs);
      const signal = AbortSignal.any([stopping.signal, timer.signal, ...(caller ? [caller] : [])]);
      const startedAt = Date.now();
      const log = (result: string, extra: object = {}) =>
        logger[result === 'done' ? 'info' : 'warn'](
          { plugin, command: name, result, durationMs: Date.now() - startedAt, ...extra },
          'plugins.command',
        );
      const current = record;
      current.inflight++;
      const running = (async () => current.run({ ...request, signal }))();
      void running.then(
        () => done(current),
        () => done(current),
      );
      try {
        const value = await Promise.race([
          running,
          new Promise<typeof aborted>((resolve) => {
            if (signal.aborted) resolve(aborted);
            signal.addEventListener('abort', () => resolve(aborted), { once: true });
          }),
        ]);
        if (value === aborted) {
          if (timer.signal.aborted) {
            log('timeout');
            return { ok: false, error: commandTimedOutText, timedOut: true };
          }
          log('aborted');
          return { ok: false, error: commandFailedText, aborted: true };
        }
        log('done');
        return typeof value === 'string' && value.trim() ? { ok: true, text: value } : { ok: true };
      } catch (error) {
        log('failed', { error: oneLine(error) });
        return { ok: false, error: commandFailedText };
      } finally {
        clearTimeout(timeout);
      }
    },
    close() {
      stopping.abort(new Error('closing'));
    },
  };

  return { records, prepare, claim, busy, commands };
}
