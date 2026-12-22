import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Context } from 'cordis';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineTool, ToolError, type ToolDefinition } from '../../core/index.js';
import { closeAll } from '../../net/test-server.js';
import { fakeDocs, fakeService } from '../services/test-services.js';
import { recordingLogger } from '../test-kit.js';
import { installedSettingName } from './host.js';
import { trialPlugins, type PluginTrial } from './trial.js';

// 插件的宿主（ADR-0030）：找插件、安装、卸载、按新的配置重新安装、回滚、出错只影响它自己、超时、启动时最多等多久、
// 回复中途重新安装和卸载、工具的次序。插件是测试里现写的模块（入口文件是空的，导入时换成给定的模块）

const roots: string[] = [];
const trials: PluginTrial[] = [];
afterEach(async () => {
  for (const trial of trials.splice(0)) await trial.dispose();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  await closeAll();
});

type Module = Record<string, unknown> | Error;

/** 一个插件模块：name、Config、inject、apply */
function plugin(
  name: string,
  apply: (ctx: Context, config: Record<string, unknown>) => unknown,
  extra: { Config?: unknown; inject?: string[] } = { inject: ['tools'] },
): Record<string, unknown> {
  return { name, apply, ...extra };
}

const tool = (name: string, execute: ToolDefinition['execute'] = () => 'ok'): ToolDefinition =>
  defineTool({ name, description: name, input: z.object({}), execute });

/** 调一个工具（像核心那样给 ctx） */
const call = (definition: ToolDefinition) =>
  Promise.resolve(
    definition.execute(
      {},
      {
        conversation: {},
        replyId: 'r1',
        triggers: [],
        abortSignal: new AbortController().signal,
        logger: { info() {}, warn() {}, error() {} },
        env: {},
      },
    ),
  );

/** 照目录名放好插件（目录名照给的次序），装上；file 是设置文件里的值（平的） */
async function setup(
  modules: Record<string, Module>,
  options: Omit<Parameters<typeof trialPlugins>[0], 'dirs' | 'importer'> = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'luoli-plugin-host-'));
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
    importer: async (url) => {
      const module = byUrl.get(url);
      if (!module) throw new Error(`没有模块 ${url}`);
      if (module instanceof Error) throw module;
      return module;
    },
  });
  trials.push(trial);
  const toolNames = () => trial.plugins().flatMap((p) => p.tools.map(({ name }) => name));
  const toolOf = (name: string) =>
    trial
      .plugins()
      .flatMap((p) => p.tools)
      .find((definition) => definition.name === name)!;
  return { ...trial, toolNames, toolOf };
}

/** 等一会儿（让排着的安装、通知跑完） */
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('找插件', () => {
  it('按目录找、照插件名排；Config 推出凭据和设置项、名称和简介；每个插件一项「已安装」，默认开', async () => {
    const { plugins, host, settings } = await setup({
      a: plugin('zeta', (ctx) => ctx.tools.register(tool('zeta_tool'))),
      b: plugin('alpha', (ctx) => ctx.tools.register(tool('alpha_tool')), {
        inject: ['tools'],
        Config: z
          .object({
            ALPHA_KEY: z.string().optional().meta({ title: '密钥', secret: true }),
            ALPHA_COUNT: z.int().min(1).max(9).default(3).meta({ title: '条数', unit: '条' }),
            ALPHA_ON: z.boolean().default(false).meta({ title: '开关', description: '说明' }),
          })
          .meta({ title: '阿尔法', description: '简介' }),
      }),
    });

    expect(host.names()).toEqual(['alpha', 'zeta']);
    expect(plugins().map(({ name }) => name)).toEqual(['alpha', 'zeta']);
    expect(plugins()[0]).toMatchObject({
      title: '阿尔法',
      summary: '简介',
      credentials: [{ name: 'ALPHA_KEY', title: '密钥', secret: true }],
      settings: [
        { name: 'ALPHA_COUNT', title: '条数', kind: 'int', default: 3, min: 1, max: 9, unit: '条' },
        { name: 'ALPHA_ON', title: '开关', desc: '说明', kind: 'switch', default: false },
      ],
    });
    expect(
      host
        .settingDefinitions()
        .filter(({ owner }) => owner.plugin === 'alpha')
        .map(({ name }) => name),
    ).toEqual(['LUOLI_PLUGIN_ALPHA', 'ALPHA_KEY', 'ALPHA_COUNT', 'ALPHA_ON']);
    expect(host.settingDefinitions()[0]).toMatchObject({
      name: 'LUOLI_PLUGIN_ALPHA',
      kind: 'switch',
      default: true,
      title: '已安装',
      owner: { plugin: 'alpha', role: 'installed' },
    });
    expect(settings.pluginValue(installedSettingName('zeta'))).toBe(true);
  });

  it('加载失败的只是这个插件不进表，各一行：导入出错、没有 name 或 apply、inject 了没有的、Config 推不出项、重名、和核心服务的项重名', async () => {
    const { host, reported } = await setup({
      a: new Error('语法错误'),
      b: { apply: () => {} },
      c: { name: 'no_apply' },
      d: plugin('injects', () => {}, { inject: ['tools', 'nosuch'] }),
      e: plugin('untitled', () => {}, { Config: z.object({ X_KEY: z.string().optional() }) }),
      f: plugin('fine', () => {}),
      g: plugin('fine', () => {}),
      h: plugin('clash', () => {}, {
        Config: z.object({ LUOLI_MODEL: z.string().optional().meta({ title: '模型' }) }),
      }),
    });

    expect(host.names()).toEqual(['fine']);
    expect(reported).toEqual([
      '插件 a 加载失败：导入失败：语法错误',
      '插件 b 加载失败：未导出 name',
      '插件 c 加载失败：未导出 apply',
      '插件 d 加载失败：inject 中的 nosuch 不存在',
      '插件 e 加载失败：Config 有误：X_KEY 未填写名称（.meta({ title })）',
      `插件 fine 加载失败：插件名与仓库中 ${basename(roots[0]!)}/f 的插件冲突`,
      '插件 clash 加载失败：凭据名 LUOLI_MODEL 不可以 LUOLI_ 开头',
    ]);
  });
});

describe('安装', () => {
  it('「已安装」关着的不装；apply 抛错、注册冲突的装不上，已注册的撤掉，各一行；别的照常', async () => {
    const { toolNames, reported, host } = await setup(
      {
        a: plugin('off', (ctx) => ctx.tools.register(tool('off_tool'))),
        b: plugin('broken', (ctx) => {
          ctx.tools.register(tool('broken_tool'));
          throw new Error('坏了');
        }),
        c: plugin('first', (ctx) => ctx.tools.register(tool('same'))),
        d: plugin('second', (ctx) => {
          ctx.tools.register(tool('second_tool'));
          ctx.tools.register(tool('same'));
        }),
        e: plugin('core', (ctx) => ctx.tools.register(tool('create_task'))),
        f: plugin('svc', (ctx) => ctx.services.register(fakeService({ name: 'monitor' })), {
          inject: ['services'],
        }),
      },
      { file: { LUOLI_PLUGIN_OFF: 'off' }, coreToolNames: ['create_task'] },
    );

    expect(toolNames()).toEqual(['same']);
    expect(host.running()).toEqual(['first']);
    expect(reported).toEqual([
      '插件 broken 安装失败：坏了',
      '插件 core 安装失败：工具 create_task 与核心服务的工具冲突',
      '插件 second 安装失败：工具 same 与插件 first 冲突',
      '插件 svc 安装失败：服务名 monitor 与监听任务的文档冲突',
    ]);
  });

  it('apply 超时：算安装失败，已注册的撤掉，一行；它后来再注册的也不算', async () => {
    let release = () => {};
    const { toolNames, reported } = await setup(
      {
        a: plugin('slow', async (ctx) => {
          ctx.tools.register(tool('slow_early'));
          await new Promise<void>((resolve) => (release = resolve));
          ctx.tools.register(tool('slow_late'));
        }),
        b: plugin('quick', (ctx) => ctx.tools.register(tool('quick_tool'))),
      },
      { timing: { applyMs: 50, startWaitMs: 1000 } },
    );

    expect(reported).toEqual(['插件 slow 安装超时（1 分钟）']);
    expect(toolNames()).toEqual(['quick_tool']);
    release();
    await wait(20);
    expect(toolNames()).toEqual(['quick_tool']);
  });

  it('启动时最多等 startWaitMs：没装好的装好以后再出现，晚了的失败直接打出一行', async () => {
    const gates: Record<string, () => void> = {};
    const gated = (name: string, fail = false) =>
      plugin(name, async (ctx) => {
        await new Promise<void>((resolve) => (gates[name] = resolve));
        if (fail) throw new Error('晚了也坏了');
        ctx.tools.register(tool(`${name}_tool`));
      });
    const started = Date.now();
    const { toolNames, reported, host } = await setup(
      { a: gated('late'), b: gated('later', true) },
      { timing: { startWaitMs: 50 } },
    );

    expect(Date.now() - started).toBeLessThan(1000);
    expect(toolNames()).toEqual([]);
    expect(reported).toEqual([]);
    gates.late!();
    gates.later!();
    await host.settled();
    expect(toolNames()).toEqual(['late_tool']);
    expect(reported).toEqual(['插件 later 安装失败：晚了也坏了']);
  });

  it('发给模型的次序：插件之间照插件名，插件里照注册的先后', async () => {
    const { toolNames } = await setup({
      a: plugin('beta', (ctx) => {
        ctx.tools.register(tool('b_second'));
        ctx.tools.register(tool('b_first'));
      }),
      b: plugin('alpha', (ctx) => ctx.tools.register(tool('a_only'))),
    });

    expect(toolNames()).toEqual(['a_only', 'b_second', 'b_first']);
  });

  it('设置项的状态、提示：只收本插件的设置项，压成一行、最多 100 字，别的记日志；提示打出、记日志（带插件名）；卸载时撤掉。计数：注册了工具才能注册，上限是本插件的整数项', async () => {
    const { logger, entries } = recordingLogger();
    const { statuses, reported, settings, toolNames } = await setup(
      {
        a: plugin(
          'stat',
          (ctx) => {
            ctx.statuses.set('STAT_ON', ' 能用\n  了 ');
            ctx.statuses.set('OTHER', '不收');
            ctx.statuses.set('STAT_LONG', '长'.repeat(150));
            ctx.statuses.notice('提示一句\n话');
            ctx.tools.register(tool('stat_tool'));
            const quota = ctx.quotas.register('stat_tool', { setting: 'STAT_MAX', title: '今日' });
            ctx.statuses.set('STAT_MAX', `上限 ${quota.limit()}`);
          },
          {
            inject: ['tools', 'quotas', 'statuses'],
            Config: z.object({
              STAT_ON: z.boolean().default(true).meta({ title: '开关' }),
              STAT_MAX: z.int().min(1).max(9).default(4).meta({ title: '上限' }),
              STAT_LONG: z.boolean().default(true).meta({ title: '长的' }),
            }),
          },
        ),
        b: plugin(
          'badquota',
          (ctx) => {
            ctx.quotas.register('nope', { setting: 'X', title: '今日' });
          },
          { inject: ['quotas'] },
        ),
      },
      { logger },
    );

    expect([...statuses]).toEqual([
      ['STAT_ON', '能用 了'],
      ['STAT_LONG', '长'.repeat(100)],
      ['STAT_MAX', '上限 4'],
    ]);
    expect(entries.filter(({ msg }) => msg === 'plugins.status_dropped')).toEqual([
      {
        level: 'warn',
        msg: 'plugins.status_dropped',
        fields: { plugin: 'stat', setting: 'OTHER' },
      },
    ]);
    expect(entries.filter(({ msg }) => msg === 'plugins.notice')).toEqual([
      { level: 'info', msg: 'plugins.notice', fields: { plugin: 'stat', notice: '提示一句 话' } },
    ]);
    // 提示在安装时就打出，安装失败的那一行在启动时一起列出
    expect(reported).toEqual([
      '提示一句 话',
      '插件 badquota 安装失败：计数的工具 nope 不是本插件注册的工具',
    ]);
    expect(toolNames()).toEqual(['stat_tool']);
    expect((await settings.update({ LUOLI_PLUGIN_STAT: false })).ok).toBe(true);
    expect([...statuses]).toEqual([]);
  });
});

describe('运行中改设置', () => {
  /** 一个带一项整数设置的插件：每次 apply 记下拿到的配置；配置是 bad 里的值时抛错 */
  function counted(name: string, applied: number[], bad: number | number[] = []) {
    const upper = name.toUpperCase();
    const rejected = Array.isArray(bad) ? bad : [bad];
    return plugin(
      name,
      (ctx, config) => {
        const count = config[`${upper}_COUNT`] as number;
        applied.push(count);
        if (rejected.includes(count)) throw new Error(`不收 ${count}`);
        ctx.tools.register(tool(`${name}_tool`, () => `count=${count}`));
      },
      {
        inject: ['tools'],
        Config: z.object({
          [`${upper}_COUNT`]: z.int().min(1).max(9).default(1).meta({ title: '数' }),
        }),
      },
    );
  }

  it('改了 Config 里的项：按新的配置重新安装；关掉、打开「已安装」就卸载、安装', async () => {
    const applied: number[] = [];
    const { settings, toolNames, toolOf } = await setup({ a: counted('alpha', applied) });

    expect((await settings.update({ ALPHA_COUNT: 5 })).ok).toBe(true);
    expect(applied).toEqual([1, 5]);
    expect(await call(toolOf('alpha_tool'))).toBe('count=5');

    expect((await settings.update({ LUOLI_PLUGIN_ALPHA: false })).ok).toBe(true);
    expect(toolNames()).toEqual([]);
    expect((await settings.update({ LUOLI_PLUGIN_ALPHA: true })).ok).toBe(true);
    expect(toolNames()).toEqual(['alpha_tool']);
    expect(applied).toEqual([1, 5, 5]);
  });

  it('同一次里送了「已安装」为开（文件里原来没写，值实际没变）和它的项：照样按新的配置重新安装', async () => {
    const applied: number[] = [];
    const { settings, toolOf } = await setup({ a: counted('alpha', applied) });

    expect((await settings.update({ LUOLI_PLUGIN_ALPHA: true, ALPHA_COUNT: 4 })).ok).toBe(true);
    expect(applied).toEqual([1, 4]);
    expect(await call(toolOf('alpha_tool'))).toBe('count=4');
  });

  it('同一次里「已安装」从开恢复成默认的开和它的项：照样按新的配置重新安装', async () => {
    const applied: number[] = [];
    const { settings, toolOf } = await setup(
      { a: counted('alpha', applied) },
      { file: { LUOLI_PLUGIN_ALPHA: 'on' } },
    );

    expect((await settings.update({ LUOLI_PLUGIN_ALPHA: null, ALPHA_COUNT: 6 })).ok).toBe(true);
    expect(applied).toEqual([1, 6]);
    expect(await call(toolOf('alpha_tool'))).toBe('count=6');
  });

  it('按新的配置装不上：设置改回去、插件按原来的配置重新装上，原因写在那一项上', async () => {
    const applied: number[] = [];
    const { settings, toolOf } = await setup({ a: counted('alpha', applied, 7) });

    const result = await settings.update({ ALPHA_COUNT: 7 });
    expect(result).toEqual({
      ok: false,
      problems: [
        {
          name: 'ALPHA_COUNT',
          problem: { code: 'config', text: '插件设置更新失败，已回滚：不收 7' },
        },
      ],
    });
    expect(settings.pluginValue('ALPHA_COUNT')).toBe(1);
    expect(applied).toEqual([1, 7, 1]);
    expect(await call(toolOf('alpha_tool'))).toBe('count=1');
  });

  it('一次改了两个插件、后一个装不上：前一个也按原来的配置装回去；打开「已安装」装不上同样回滚', async () => {
    const alpha: number[] = [];
    const beta: number[] = [];
    const { settings, toolOf, host } = await setup(
      { a: counted('alpha', alpha), b: counted('beta', beta, 3), c: counted('gamma', [], 1) },
      { file: { LUOLI_PLUGIN_GAMMA: 'off' } },
    );

    const result = await settings.update({ ALPHA_COUNT: 2, BETA_COUNT: 3 });
    expect(result.ok ? [] : result.problems.map(({ name }) => name)).toEqual(['BETA_COUNT']);
    expect(alpha).toEqual([1, 2, 1]);
    expect(await call(toolOf('alpha_tool'))).toBe('count=1');
    expect(settings.pluginValue('ALPHA_COUNT')).toBe(1);

    const turnedOn = await settings.update({ LUOLI_PLUGIN_GAMMA: true });
    expect(turnedOn).toEqual({
      ok: false,
      problems: [
        {
          name: 'LUOLI_PLUGIN_GAMMA',
          problem: { code: 'config', text: '插件设置更新失败，已回滚：不收 1' },
        },
      ],
    });
    expect(settings.pluginValue('LUOLI_PLUGIN_GAMMA')).toBe(false);
    expect(host.running()).toEqual(['alpha', 'beta']);
  });

  it('「已安装」开着、但没在运行（启动时装不上）：改了它的项就照新的配置安装；改成另一个装不上的值照旧回滚、回错误', async () => {
    const applied: number[] = [];
    const { settings, host, toolOf, reported } = await setup(
      { a: counted('alpha', applied, [7, 8]) },
      { file: { ALPHA_COUNT: '7' } },
    );
    expect(reported).toEqual(['插件 alpha 安装失败：不收 7']);
    expect(host.running()).toEqual([]);

    expect(await settings.update({ ALPHA_COUNT: 8 })).toEqual({
      ok: false,
      problems: [
        {
          name: 'ALPHA_COUNT',
          problem: { code: 'config', text: '插件设置更新失败，已回滚：不收 8' },
        },
      ],
    });
    expect(settings.pluginValue('ALPHA_COUNT')).toBe(7);
    expect(host.running()).toEqual([]);

    expect((await settings.update({ ALPHA_COUNT: 3 })).ok).toBe(true);
    expect(host.running()).toEqual(['alpha']);
    expect(await call(toolOf('alpha_tool'))).toBe('count=3');
    expect(applied).toEqual([7, 8, 3]);
  });

  it('按新的配置安装超时：同样回滚', async () => {
    const { settings, toolOf } = await setup(
      {
        a: plugin(
          'alpha',
          async (ctx, config) => {
            if (config.ALPHA_COUNT === 2) await new Promise(() => {});
            ctx.tools.register(tool('alpha_tool', () => `count=${String(config.ALPHA_COUNT)}`));
          },
          {
            inject: ['tools'],
            Config: z.object({
              ALPHA_COUNT: z.int().min(1).max(9).default(1).meta({ title: '数' }),
            }),
          },
        ),
      },
      { timing: { applyMs: 50 } },
    );

    const result = await settings.update({ ALPHA_COUNT: 2 });
    expect(result.ok ? undefined : result.problems[0]!.problem).toEqual({
      code: 'config',
      text: '插件设置更新失败，已回滚：安装超时（1 分钟）',
    });
    expect(await call(toolOf('alpha_tool'))).toBe('count=1');
  });
});

describe('回复中途插件变了', () => {
  it('进行中的调用做完再撤（插件后面的撤销排在它后面）；这次回复再调旧的那一份时转给新的一份，卸载了就以错误结束', async () => {
    const events: string[] = [];
    let finish = () => {};
    const { settings, toolOf } = await setup({
      a: plugin(
        'alpha',
        (ctx, config) => {
          const count = config.ALPHA_COUNT as number;
          ctx.effect(() => () => void events.push(`关掉 ${count}`), 'alpha.close');
          ctx.tools.register(
            tool('alpha_tool', async () => {
              if (count === 1) await new Promise<void>((resolve) => (finish = resolve));
              events.push(`做完 ${count}`);
              return `count=${count}`;
            }),
          );
        },
        {
          inject: ['tools'],
          Config: z.object({ ALPHA_COUNT: z.int().min(1).max(9).default(1).meta({ title: '数' }) }),
        },
      ),
    });

    const old = toolOf('alpha_tool');
    const running = call(old);
    const updating = settings.update({ ALPHA_COUNT: 2 });
    await wait(20);
    expect(events).toEqual([]);
    finish();
    expect(await running).toBe('count=1');
    expect((await updating).ok).toBe(true);
    expect(events).toEqual(['做完 1', '关掉 1']);

    // 回复开始时取的旧的那一份：转给新的
    expect(await call(old)).toBe('count=2');
    expect((await settings.update({ LUOLI_PLUGIN_ALPHA: false })).ok).toBe(true);
    const error = await call(old).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ToolError);
    expect((error as Error).message).toBe('工具已卸载，操作未执行');
  });

  it('重新安装还没注册完时调旧的那一份：等装好再转给新的一份，不回「工具已卸载」', async () => {
    const { settings, toolOf } = await setup({
      a: plugin(
        'alpha',
        async (ctx, config) => {
          if (config.ALPHA_COUNT === 2) await wait(40);
          ctx.tools.register(tool('alpha_tool', () => `count=${String(config.ALPHA_COUNT)}`));
        },
        {
          inject: ['tools'],
          Config: z.object({
            ALPHA_COUNT: z.int().min(1).max(9).default(1).meta({ title: '数' }),
          }),
        },
      ),
    });
    const old = toolOf('alpha_tool');
    const updating = settings.update({ ALPHA_COUNT: 2 });
    await wait(10);
    expect(await call(old)).toBe('count=2');
    expect((await updating).ok).toBe(true);
  });

  it('进行中的调用最多等 drainMs', async () => {
    const { settings, toolOf } = await setup(
      {
        a: plugin('alpha', (ctx) =>
          ctx.tools.register(tool('alpha_tool', () => new Promise(() => {}))),
        ),
      },
      { timing: { drainMs: 30 } },
    );
    void call(toolOf('alpha_tool'));
    const started = Date.now();
    expect((await settings.update({ LUOLI_PLUGIN_ALPHA: false })).ok).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('服务', () => {
  it('注册的服务进声明；它的三项只在插件运行时进设置的定义', async () => {
    const { plugins, host, settings } = await setup({
      a: plugin(
        'weather',
        (ctx) =>
          ctx.services.register(
            fakeService({ name: 'demo', env: [], docs: fakeDocs('demo', ['item', 'search']) }),
          ),
        { inject: ['services'] },
      ),
    });

    expect(plugins()[0]!.services.map(({ name }) => name)).toEqual(['demo']);
    const names = () =>
      host
        .settingDefinitions()
        .map(({ name }) => name)
        .filter((name) => name.startsWith('DEMO_'));
    expect(names()).toEqual([
      'DEMO_ENABLED',
      'DEMO_MAX_REQUESTS_PER_DAY',
      'DEMO_MIN_INTERVAL_MINUTES',
    ]);
    expect((await settings.update({ LUOLI_PLUGIN_WEATHER: false })).ok).toBe(true);
    expect(names()).toEqual([]);
  });
});

describe('正在运行、通知、退出', () => {
  it('apply 还没做完的插件不算：先注册的工具等它做完才交出去；最后装不上的从头到尾不出现，报过的状态撤掉', async () => {
    const gates: Record<string, () => void> = {};
    const gated = (name: string, fail = false) =>
      plugin(
        name,
        async (ctx) => {
          ctx.tools.register(tool(`${name}_tool`));
          ctx.statuses.set(`${name.toUpperCase()}_ON`, '查过了');
          await new Promise<void>((resolve) => (gates[name] = resolve));
          if (fail) throw new Error('后来坏了');
        },
        {
          inject: ['tools', 'statuses'],
          Config: z.object({
            [`${name.toUpperCase()}_ON`]: z.boolean().default(true).meta({ title: '开关' }),
          }),
        },
      );
    const { toolNames, host, statuses } = await setup(
      { a: gated('good'), b: gated('bad', true) },
      { timing: { startWaitMs: 20 } },
    );

    expect(toolNames()).toEqual([]);
    expect(host.running()).toEqual([]);
    gates.good!();
    gates.bad!();
    await host.settled();
    expect(toolNames()).toEqual(['good_tool']);
    expect(host.running()).toEqual(['good']);
    expect([...statuses]).toEqual([['GOOD_ON', '查过了']]);
  });

  it('登记得晚的 onChange 也收到一次通知（不漏掉登记之前装好的）', async () => {
    const { host } = await setup({
      a: plugin('alpha', (ctx) => ctx.tools.register(tool('alpha_tool'))),
    });
    // 装好以后的那次通知已经发过了
    await host.settled();
    let notified = 0;
    host.onChange(() => void notified++);
    await host.settled();
    expect(notified).toBe(1);
  });

  it('退出：卸载全部插件，它们登记的撤销（关请求器等）都做了', async () => {
    const closed: string[] = [];
    const closing = (name: string) =>
      plugin(name, (ctx) => {
        ctx.effect(() => () => void closed.push(name), `${name}.close`);
        ctx.tools.register(tool(`${name}_tool`));
      });
    const { host, toolNames } = await setup({ a: closing('alpha'), b: closing('beta') });
    expect(toolNames()).toEqual(['alpha_tool', 'beta_tool']);

    await host.dispose();
    expect(closed.sort()).toEqual(['alpha', 'beta']);
    expect(toolNames()).toEqual([]);
    expect(host.running()).toEqual([]);
  });
});
