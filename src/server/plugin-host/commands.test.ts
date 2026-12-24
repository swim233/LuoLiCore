import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Context } from 'cordis';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { PluginCommandRequest } from '../../plugin-api.js';
import { recordingLogger } from '../test-kit.js';
import { trialPlugins, type PluginTrial } from './trial.js';

// 插件的指令（ADR-0030）：经真的宿主和设置注册、执行、撤掉；名字不合规、重名、出错、到时、卸载时等正在执行的、
// 重新安装时等它做完、退出时中止。插件是测试里现写的模块（入口文件是空的，导入时换成给定的模块）

const roots: string[] = [];
const trials: PluginTrial[] = [];
afterEach(async () => {
  for (const trial of trials.splice(0)) await trial.dispose();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Module = Record<string, unknown>;

/** 一个插件模块：注册指令（inject 里有 commands） */
const plugin = (
  name: string,
  apply: (ctx: Context, config: Record<string, unknown>) => unknown,
  Config?: unknown,
): Module => ({ name, apply, inject: ['commands'], ...(Config ? { Config } : {}) });

/** 照目录名放好插件，装上；file 是设置文件里的值（平的） */
async function setup(
  modules: Record<string, Module>,
  options: Omit<Parameters<typeof trialPlugins>[0], 'dirs' | 'importer'> = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'luoli-plugin-commands-'));
  roots.push(root);
  const byUrl = new Map<string, Module>();
  const dirs = Object.entries(modules).map(([dirName, module]) => {
    const dir = join(root, dirName);
    mkdirSync(dir);
    writeFileSync(join(dir, 'index.ts'), '');
    byUrl.set(pathToFileURL(join(dir, 'index.ts')).href, module);
    return dir;
  });
  const trial = await trialPlugins({
    strict: false,
    ...options,
    dirs,
    importer: async (url) => byUrl.get(url)!,
  });
  trials.push(trial);
  return { ...trial, commands: trial.host.commands };
}

const request = (args = '') => ({
  platform: 'telegram' as const,
  args,
  author: 'Alice',
  conversationId: 'c1',
  isOwner: true,
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

describe('注册和执行', () => {
  it('注册了就能用：拿到会话、平台、参数、发指令的人；回的文字照原样，不回、回空白时没有；卸载以后没有了', async () => {
    const seen: Array<Omit<PluginCommandRequest, 'signal'> & { signal: boolean }> = [];
    const { commands, settings } = await setup({
      g: plugin('greeter', (ctx) => {
        ctx.commands.register('hello', {
          description: '打个招呼',
          run: ({ signal, ...rest }) => {
            seen.push({ ...rest, signal: signal instanceof AbortSignal });
            return `你好，${rest.args}`;
          },
        });
        ctx.commands.register('quiet', { description: '不回', run: () => {} });
        ctx.commands.register('blank', { description: '回空白', run: async () => '  \n' });
      }),
    });

    expect(commands.has('hello')).toBe(true);
    expect(commands.list()).toEqual([
      { name: 'hello', description: '打个招呼', plugin: 'greeter', ownerOnly: false },
      { name: 'quiet', description: '不回', plugin: 'greeter', ownerOnly: false },
      { name: 'blank', description: '回空白', plugin: 'greeter', ownerOnly: false },
    ]);
    expect(await commands.run('hello', request('世界'))).toEqual({ ok: true, text: '你好，世界' });
    expect(seen).toEqual([
      { platform: 'telegram', args: '世界', author: 'Alice', conversationId: 'c1', signal: true },
    ]);
    expect(await commands.run('quiet', request())).toEqual({ ok: true });
    expect(await commands.run('blank', request())).toEqual({ ok: true });

    expect((await settings.update({ LUOLI_PLUGIN_GREETER: false })).ok).toBe(true);
    expect(commands.has('hello')).toBe(false);
    expect(commands.list()).toEqual([]);
    expect(await commands.run('hello', request())).toMatchObject({ ok: false, missing: true });
  });

  it('名字、说明、run 不合规：这个插件安装失败，一行', async () => {
    const register = (name: unknown, command: unknown) => (ctx: Context) =>
      ctx.commands.register(name as string, command as never);
    const fine = { description: '说明', run: () => 'ok' };
    const { reported, host } = await setup({
      a: plugin('upper', register('Hello', fine)),
      b: plugin('digit', register('1abc', fine)),
      c: plugin('long', register('a'.repeat(33), fine)),
      d: plugin('dash', register('with-dash', fine)),
      e: plugin('nodesc', register('nodesc', { run: () => 'ok' })),
      f: plugin('norun', register('norun', { description: '说明' })),
      g: plugin('twice', (ctx) => {
        ctx.commands.register('twice', fine);
        ctx.commands.register('twice', fine);
      }),
      h: plugin('okay', register(`a${'b'.repeat(31)}`, fine)),
    });

    expect(host.running()).toEqual(['okay']);
    expect([...reported].sort()).toEqual(
      [
        '插件 upper 安装失败：指令名 Hello 须由小写字母、数字、下划线组成，以字母开头，最多 32 个字符',
        '插件 digit 安装失败：指令名 1abc 须由小写字母、数字、下划线组成，以字母开头，最多 32 个字符',
        `插件 long 安装失败：指令名 ${'a'.repeat(33)} 须由小写字母、数字、下划线组成，以字母开头，最多 32 个字符`,
        '插件 dash 安装失败：指令名 with-dash 须由小写字母、数字、下划线组成，以字母开头，最多 32 个字符',
        '插件 nodesc 安装失败：指令 /nodesc 未填写说明（description）',
        '插件 norun 安装失败：指令 /norun 未填写 run',
        '插件 twice 安装失败：指令 /twice 重复注册',
      ].sort(),
    );
  });
});

describe('重名', () => {
  it('和内置的重名：只有这一条不生效，插件照常安装，一行、日志一行', async () => {
    const { logger, entries } = recordingLogger();
    const { reported, host, commands } = await setup(
      {
        a: plugin('clash', (ctx) => {
          for (const name of ['compact', 'clear', 'dismiss', 'usage', 'exit', 'mine']) {
            ctx.commands.register(name, { description: name, run: () => name });
          }
        }),
      },
      { logger },
    );

    expect(host.running()).toEqual(['clash']);
    expect(reported).toEqual(
      ['compact', 'clear', 'dismiss', 'usage', 'exit'].map(
        (name) => `插件 clash 的指令 /${name} 与内置指令冲突，已忽略`,
      ),
    );
    expect(commands.list().map(({ name }) => name)).toEqual(['mine']);
    expect(commands.has('compact')).toBe(false);
    expect(entries.filter((entry) => entry.msg === 'plugins.command_ignored')).toHaveLength(5);
  });

  it('和别的插件的重名：先注册的有效；它撤掉以后后来那条不自动补上，后来那个插件重新安装才补上', async () => {
    const shared = (who: string) => (ctx: Context, config: Record<string, unknown>) => {
      ctx.commands.register('shared', { description: who, run: () => `${who} ${config.N ?? ''}` });
      ctx.commands.register(`${who}_only`, { description: who, run: () => who });
    };
    const Config = z.object({ BETA_N: z.int().min(1).max(9).default(1).meta({ title: '数' }) });
    const { reported, host, commands, settings } = await setup(
      { a: plugin('alpha', shared('alpha')), b: plugin('beta', shared('beta'), Config) },
      // 先只装 alpha，再装 beta：先后是确定的
      { file: { LUOLI_PLUGIN_BETA: 'off' } },
    );
    expect((await settings.update({ LUOLI_PLUGIN_BETA: true })).ok).toBe(true);

    expect(host.running()).toEqual(['alpha', 'beta']);
    expect(reported).toEqual(['插件 beta 的指令 /shared 与插件 alpha 冲突，已忽略']);
    expect(await commands.run('shared', request())).toEqual({ ok: true, text: 'alpha ' });
    expect(await commands.run('beta_only', request())).toEqual({ ok: true, text: 'beta' });

    expect((await settings.update({ LUOLI_PLUGIN_ALPHA: false })).ok).toBe(true);
    expect(commands.has('shared')).toBe(false);
    expect(commands.has('beta_only')).toBe(true);

    // beta 按新的配置重新安装：这次没人占着，补上
    expect((await settings.update({ BETA_N: 2 })).ok).toBe(true);
    expect(commands.list().map(({ name, plugin }) => [name, plugin])).toEqual([
      ['shared', 'beta'],
      ['beta_only', 'beta'],
    ]);
    expect(reported).toHaveLength(1);
  });
});

describe('仅限 owner 的指令（ownerOnly）', () => {
  it('不是 owner 的人发的不执行，回「没有足够的权限这么做」；owner 能用；没标明的谁都能用', async () => {
    const ran: string[] = [];
    const { commands } = await setup({
      a: plugin('admin', (ctx) => {
        const register = (name: string, extra: object) =>
          ctx.commands.register(name, {
            description: name,
            ...extra,
            run: () => void ran.push(name),
          });
        register('restart', { ownerOnly: true });
        register('open', { ownerOnly: false });
        register('plain', {});
      }),
    });
    const other = { ...request(), isOwner: false };

    expect(commands.list().map(({ name, ownerOnly }) => [name, ownerOnly])).toEqual([
      ['restart', true],
      ['open', false],
      ['plain', false],
    ]);
    expect(await commands.run('restart', other)).toEqual({
      ok: false,
      error: '没有足够的权限这么做',
      denied: true,
    });
    expect(ran).toEqual([]);
    expect(await commands.run('open', other)).toEqual({ ok: true });
    expect(await commands.run('plain', other)).toEqual({ ok: true });
    expect(await commands.run('restart', request())).toEqual({ ok: true });
    expect(ran).toEqual(['open', 'plain', 'restart']);
  });
});

describe('执行的结果', () => {
  it('抛错：「指令执行失败」；到时：「指令执行超时」，run 拿到的信号中止了；日志记成败，不记参数和回的字', async () => {
    const { logger, entries } = recordingLogger();
    let signal: AbortSignal | undefined;
    const { commands } = await setup(
      {
        a: plugin('bad', (ctx) => {
          ctx.commands.register('boom', {
            description: '抛错',
            run: () => {
              throw new Error('坏了');
            },
          });
          ctx.commands.register('slow', {
            description: '很慢',
            run: (request) => {
              signal = request.signal;
              return new Promise(() => {});
            },
          });
          ctx.commands.register('fine', { description: '好的', run: () => '秘密的回复' });
        }),
      },
      // 很慢的那条一直不结束：卸载时只等 50 毫秒
      { logger, timing: { commandMs: 50, drainMs: 50 } },
    );

    expect(await commands.run('boom', request('秘密的参数'))).toEqual({
      ok: false,
      error: '指令执行失败',
    });
    expect(await commands.run('slow', request())).toEqual({
      ok: false,
      error: '指令执行超时',
      timedOut: true,
    });
    expect(signal?.aborted).toBe(true);
    await commands.run('fine', request('秘密的参数'));

    const logged = entries.filter((entry) => entry.msg === 'plugins.command');
    expect(logged.map(({ fields }) => [fields.command, fields.result])).toEqual([
      ['boom', 'failed'],
      ['slow', 'timeout'],
      ['fine', 'done'],
    ]);
    expect(logged[0]!.fields.error).toBe('坏了');
    expect(JSON.stringify(entries)).not.toContain('秘密');
  });

  it('退出：正在执行的中止（不用回），之后的不再执行', async () => {
    let ran = 0;
    const { commands } = await setup({
      a: plugin('waits', (ctx) => {
        ctx.commands.register('wait', {
          description: '等着',
          run: ({ signal }) => {
            ran++;
            return new Promise<string>((resolve) =>
              signal.addEventListener('abort', () => resolve('不该发出')),
            );
          },
        });
      }),
    });

    const running = commands.run('wait', request());
    await wait(10);
    commands.close();
    expect(await running).toEqual({ ok: false, error: '指令执行失败', aborted: true });
    expect(await commands.run('wait', request())).toMatchObject({ ok: false, aborted: true });
    expect(ran).toBe(1);
  });
});

describe('卸载、重新安装', () => {
  it('卸载时先等正在执行的指令做完，再撤掉插件', async () => {
    const order: string[] = [];
    const release = gate();
    const { commands, settings } = await setup({
      a: plugin('busy', (ctx) => {
        ctx.effect(() => () => order.push('撤掉'));
        ctx.commands.register('work', {
          description: '干活',
          run: async () => {
            await release.promise;
            order.push('指令做完');
            return '做完了';
          },
        });
      }),
    });

    const running = commands.run('work', request());
    await wait(10);
    const updating = settings.update({ LUOLI_PLUGIN_BUSY: false });
    await wait(50);
    expect(order).toEqual([]);
    release.open();

    expect(await running).toEqual({ ok: true, text: '做完了' });
    expect((await updating).ok).toBe(true);
    expect(order).toEqual(['指令做完', '撤掉']);
  });

  it('退出：各插件同时卸载，等正在执行的指令（不理会中止的）一起等，合计最多一个时限，不一个一个等', async () => {
    const stuck = (name: string) => (ctx: Context) =>
      ctx.commands.register(name, { description: name, run: () => new Promise<never>(() => {}) });
    const trial = await setup(
      { a: plugin('one', stuck('one')), b: plugin('two', stuck('two')) },
      { timing: { drainMs: 300 } },
    );
    trials.pop();
    const runs = [trial.commands.run('one', request()), trial.commands.run('two', request())];
    await wait(10);

    const startedAt = Date.now();
    await trial.dispose();
    const took = Date.now() - startedAt;

    expect(took).toBeGreaterThanOrEqual(290);
    // 一个一个等要 600 毫秒以上
    expect(took).toBeLessThan(550);
    expect(trial.host.running()).toEqual([]);
    expect(await Promise.all(runs)).toEqual([
      { ok: false, error: '指令执行失败', aborted: true },
      { ok: false, error: '指令执行失败', aborted: true },
    ]);
  });

  it('插件正在按新的配置重新安装时来的指令：等它装好，交给新的那一份；仅限 owner 也照新的那一份', async () => {
    let ran = 0;
    const Config = z.object({ SLOW_N: z.int().min(1).max(9).default(1).meta({ title: '数' }) });
    const { commands, settings } = await setup({
      a: plugin(
        'slow',
        async (ctx, config) => {
          if (config.SLOW_N === 2) await wait(80);
          ctx.commands.register('which', {
            description: '哪一份',
            // 第 2 份才标明仅限 owner
            ownerOnly: config.SLOW_N === 2,
            run: () => {
              ran++;
              return `第 ${config.SLOW_N} 份`;
            },
          });
        },
        Config,
      ),
    });

    const updating = settings.update({ SLOW_N: 2 });
    await wait(20);
    expect(commands.has('which')).toBe(true);
    const refused = commands.run('which', { ...request(), isOwner: false });
    expect(await commands.run('which', request())).toEqual({ ok: true, text: '第 2 份' });
    expect(await refused).toMatchObject({ ok: false, denied: true });
    expect(ran).toBe(1);
    expect((await updating).ok).toBe(true);
  });
});
