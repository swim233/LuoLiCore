import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { ToolError, type ToolDefinition } from '../../core/index.js';
import { prepareDataPluginsDir } from './hooks.js';
import { installedSettingName } from './host.js';
import { listPluginDirs } from './modules.js';
import { trialPlugins, type PluginTrial } from './trial.js';

// 数据目录的插件和重新加载（ADR-0030）：插件写成临时目录里真的文件，经真的宿主找、装、重新加载。
// vitest 的模块加载不走核心服务的解析钩子：插件里的 zod、@luoli/plugin-api 写成绝对的 file: 地址；带新的版本号
// 重新导入时只有入口重新求值（子模块用旧的），所以这里的插件都是一个文件（子模块的重新加载靠真服务验，见回报）

const zodUrl = import.meta.resolve('zod');
const apiUrl = pathToFileURL(fileURLToPath(new URL('../../plugin-api.ts', import.meta.url))).href;

const temps: string[] = [];
const trials: PluginTrial[] = [];
afterEach(async () => {
  for (const trial of trials.splice(0)) await trial.dispose();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 一个插件的入口：工具 <名字>_tool 回 reply（模板里能用 config）；config 是 Config 里的项（整数，默认 1） */
function source({
  name,
  reply = 'v1',
  keys = [`${name.toUpperCase()}_COUNT`],
  before = '',
}: {
  name: string;
  reply?: string;
  keys?: string[];
  /** apply 开头插进去的代码（如抛错） */
  before?: string;
}): string {
  const items = keys
    .map((key) => `${key}: z.int().min(1).max(9).default(1).meta({ title: '${key}' })`)
    .join(', ');
  return `import { z } from '${zodUrl}';
import { defineTool } from '${apiUrl}';
export const name = '${name}';
export const Config = z.object({ ${items} }).meta({ title: '${name} 的名称' });
export const inject = ['tools'];
export async function apply(ctx, config) {
  ${before}
  ctx.tools.register(defineTool({
    name: '${name}_tool',
    description: '${name}',
    input: z.object({}),
    execute: () => \`${reply} \${JSON.stringify(config)}\`,
  }));
}
`;
}

/** 仓库的插件根目录、数据目录的插件根目录（都是临时的） */
function roots() {
  const base = mkdtempSync(join(tmpdir(), 'luoli-data-plugins-'));
  temps.push(base);
  const repo = join(base, 'repo');
  const data = join(base, 'data');
  mkdirSync(repo);
  prepareDataPluginsDir(data);
  const put = (root: string, dir: string, code: string) => {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'index.ts'), code);
    return join(root, dir);
  };
  return {
    repo,
    data,
    repoPlugin: (dir: string, code: string) => put(repo, dir, code),
    dataPlugin: (dir: string, code: string) => put(data, dir, code),
  };
}

async function start(
  where: ReturnType<typeof roots>,
  options: Omit<Parameters<typeof trialPlugins>[0], 'dirs' | 'dataRoot'> = {},
) {
  const trial = await trialPlugins({
    strict: false,
    ...options,
    dirs: listPluginDirs(where.repo),
    dataRoot: where.data,
  });
  trials.push(trial);
  const toolOf = (name: string) =>
    trial
      .plugins()
      .flatMap((plugin) => plugin.tools)
      .find((definition) => definition.name === name);
  const toolNames = () => trial.plugins().flatMap((plugin) => plugin.tools.map(({ name }) => name));
  return { ...trial, toolOf, toolNames };
}

/** 调一个工具（像核心那样给 ctx） */
const call = (definition: ToolDefinition | undefined) =>
  Promise.resolve(
    definition!.execute(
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

describe('数据目录的插件', () => {
  it('建插件根目录：没有就建，放一份 type: module 的 package.json；已有的不动', () => {
    const base = mkdtempSync(join(tmpdir(), 'luoli-data-root-'));
    temps.push(base);
    const root = join(base, 'data', 'plugins');
    prepareDataPluginsDir(root);
    expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))).toEqual({
      type: 'module',
      private: true,
    });
    writeFileSync(join(root, 'package.json'), '{"type":"module","name":"mine"}');
    prepareDataPluginsDir(root);
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe(
      '{"type":"module","name":"mine"}',
    );
  });

  it('找到、默认不装（仓库的默认装上）；装上能用；仓库的在前，各自照插件名排；重名时先找到的算数（和仓库的重名时用仓库的）', async () => {
    const where = roots();
    where.repoPlugin('zeta', source({ name: 'zeta' }));
    where.dataPlugin('b', source({ name: 'beta' }));
    where.dataPlugin('a', source({ name: 'alpha' }));
    where.dataPlugin('z', source({ name: 'zeta', reply: '数据目录的' }));
    where.dataPlugin('c', source({ name: 'beta', reply: '重名的' }));
    const { host, settings, reported, toolNames, toolOf } = await start(where);

    expect(host.names()).toEqual(['zeta', 'alpha', 'beta']);
    expect(reported).toEqual([
      '插件 beta 加载失败：插件名与数据目录中 data/b 的插件冲突',
      '插件 zeta 加载失败：插件名与仓库中 repo/zeta 的插件冲突',
    ]);
    expect(settings.catalog.get(installedSettingName('zeta'))).toMatchObject({ default: true });
    expect(settings.catalog.get(installedSettingName('alpha'))).toMatchObject({ default: false });
    expect(host.running()).toEqual(['zeta']);

    expect((await settings.update({ LUOLI_PLUGIN_BETA: true, LUOLI_PLUGIN_ALPHA: true })).ok).toBe(
      true,
    );
    expect(toolNames()).toEqual(['zeta_tool', 'alpha_tool', 'beta_tool']);
    expect(await call(toolOf('alpha_tool'))).toBe('v1 {"ALPHA_COUNT":1}');
    expect(await call(toolOf('zeta_tool'))).toBe('v1 {"ZETA_COUNT":1}');
  });
});

describe('重新加载', () => {
  it('开着的：按新的代码重新安装，回复开始时取的旧的那一份转给新的；设置的表跟着 Config（多了一项、少了一项，值不丢）', async () => {
    const where = roots();
    const dir = where.dataPlugin('a', source({ name: 'alpha' }));
    const { host, settings, toolOf } = await start(where, { file: { LUOLI_PLUGIN_ALPHA: 'on' } });
    const old = toolOf('alpha_tool');
    expect(await call(old)).toBe('v1 {"ALPHA_COUNT":1}');

    // 多了一项
    writeFileSync(
      dir + '/index.ts',
      source({ name: 'alpha', reply: 'v2', keys: ['ALPHA_COUNT', 'ALPHA_EXTRA'] }),
    );
    await host.reloadDir(dir);
    expect(await call(toolOf('alpha_tool'))).toBe('v2 {"ALPHA_COUNT":1,"ALPHA_EXTRA":1}');
    expect(await call(old)).toBe('v2 {"ALPHA_COUNT":1,"ALPHA_EXTRA":1}');
    expect((await settings.update({ ALPHA_EXTRA: 5 })).ok).toBe(true);
    expect(await call(toolOf('alpha_tool'))).toBe('v2 {"ALPHA_COUNT":1,"ALPHA_EXTRA":5}');

    // 少了一项：出表；再加回来，值还在
    writeFileSync(dir + '/index.ts', source({ name: 'alpha', reply: 'v3' }));
    await host.reloadDir(dir);
    expect(settings.catalog.get('ALPHA_EXTRA')).toBeUndefined();
    expect(await call(toolOf('alpha_tool'))).toBe('v3 {"ALPHA_COUNT":1}');
    writeFileSync(
      dir + '/index.ts',
      source({ name: 'alpha', reply: 'v4', keys: ['ALPHA_COUNT', 'ALPHA_EXTRA'] }),
    );
    await host.reloadDir(dir);
    expect(settings.pluginValue('ALPHA_EXTRA')).toBe(5);
    expect(await call(toolOf('alpha_tool'))).toBe('v4 {"ALPHA_COUNT":1,"ALPHA_EXTRA":5}');
  });

  it('改到一半的（导入失败、导出不对、Config 推不出项）：留着原来的那一份，照常运行，一行', async () => {
    const where = roots();
    const dir = where.dataPlugin('a', source({ name: 'alpha' }));
    const { host, reported, toolOf } = await start(where, { file: { LUOLI_PLUGIN_ALPHA: 'on' } });

    writeFileSync(
      dir + '/index.ts',
      source({ name: 'alpha', reply: 'v2' }) + '\nexport const broken = ;\n',
    );
    await host.reloadDir(dir);
    writeFileSync(dir + '/index.ts', 'export const name = "alpha";\n');
    await host.reloadDir(dir);
    writeFileSync(
      dir + '/index.ts',
      source({ name: 'alpha' }).replace("meta({ title: 'ALPHA_COUNT' })", 'meta({})'),
    );
    await host.reloadDir(dir);

    expect(reported).toHaveLength(3);
    expect(reported[0]).toMatch(/^插件 alpha 重新加载失败，已保留原版本：导入失败：/);
    expect(reported.slice(1)).toEqual([
      '插件 alpha 重新加载失败，已保留原版本：未导出 apply',
      '插件 alpha 重新加载失败，已保留原版本：Config 有误：ALPHA_COUNT 未填写名称（.meta({ title })）',
    ]);
    expect(await call(toolOf('alpha_tool'))).toBe('v1 {"ALPHA_COUNT":1}');
  });

  it('新的代码装不上（apply 抛错、注册冲突）：撤掉新的，换回原来的代码按原来的配置装上，一行', async () => {
    const where = roots();
    const dir = where.dataPlugin('a', source({ name: 'alpha' }));
    where.dataPlugin('b', source({ name: 'beta' }));
    const { host, reported, toolOf, settings } = await start(where, {
      file: { LUOLI_PLUGIN_ALPHA: 'on', LUOLI_PLUGIN_BETA: 'on', ALPHA_COUNT: '2' },
    });

    writeFileSync(
      dir + '/index.ts',
      source({ name: 'alpha', reply: 'v2', before: "throw new Error('新的坏了');" }),
    );
    await host.reloadDir(dir);
    // 工具和别的插件重名
    writeFileSync(
      dir + '/index.ts',
      source({ name: 'alpha', reply: 'v3' }).replace("name: 'alpha_tool'", "name: 'beta_tool'"),
    );
    await host.reloadDir(dir);

    expect(reported).toEqual([
      '插件 alpha 重新加载失败，已保留原版本：新的坏了',
      '插件 alpha 重新加载失败，已保留原版本：工具 beta_tool 与插件 beta 冲突',
    ]);
    expect(host.running()).toEqual(['alpha', 'beta']);
    expect(await call(toolOf('alpha_tool'))).toBe('v1 {"ALPHA_COUNT":2}');
    expect(settings.pluginValue('ALPHA_COUNT')).toBe(2);
  });

  it('关着的：只更新它的项，不安装', async () => {
    const where = roots();
    const dir = where.dataPlugin('a', source({ name: 'alpha' }));
    const { host, settings } = await start(where);

    writeFileSync(
      dir + '/index.ts',
      source({ name: 'alpha', keys: ['ALPHA_COUNT', 'ALPHA_EXTRA'] }),
    );
    await host.reloadDir(dir);
    expect(settings.catalog.get('ALPHA_EXTRA')).toBeDefined();
    expect(host.running()).toEqual([]);
  });

  it('新放进来的目录：找到、进表（默认不装）；删掉的目录：卸载、出表，设置文件里它那一块原样留着，放回来时值还在', async () => {
    const where = roots();
    const { host, settings, toolNames } = await start(where);

    const dir = where.dataPlugin('new', source({ name: 'fresh' }));
    await host.reloadDir(dir);
    expect(host.names()).toEqual(['fresh']);
    expect(settings.pluginValue(installedSettingName('fresh'))).toBe(false);
    expect((await settings.update({ LUOLI_PLUGIN_FRESH: true, FRESH_COUNT: 4 })).ok).toBe(true);
    expect(toolNames()).toEqual(['fresh_tool']);

    rmSync(dir, { recursive: true });
    await host.reloadDir(dir);
    expect(host.names()).toEqual([]);
    expect(toolNames()).toEqual([]);
    expect(settings.catalog.get('FRESH_COUNT')).toBeUndefined();
    expect(settings.kept().keys.get('fresh')).toEqual({
      LUOLI_PLUGIN_FRESH: 'on',
      FRESH_COUNT: '4',
    });

    // 放回来：「已安装」原来是开着的，照它装上
    where.dataPlugin('new', source({ name: 'fresh', reply: '回来了' }));
    await host.reloadDir(dir);
    expect(toolNames()).toEqual(['fresh_tool']);
    expect(settings.pluginValue('FRESH_COUNT')).toBe(4);
  });

  it('和改设置排在同一串里：改设置正在重新安装时，重新加载等它做完', async () => {
    const where = roots();
    const order: string[] = [];
    (globalThis as Record<string, unknown>).__luoliOrder = order;
    const dir = where.dataPlugin(
      'a',
      source({
        name: 'alpha',
        before:
          "globalThis.__luoliOrder.push('v1 ' + config.ALPHA_COUNT); if (config.ALPHA_COUNT === 2) await new Promise((r) => setTimeout(r, 80));",
      }),
    );
    const { host, settings } = await start(where, { file: { LUOLI_PLUGIN_ALPHA: 'on' } });

    const updating = settings.update({ ALPHA_COUNT: 2 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    writeFileSync(
      dir + '/index.ts',
      source({
        name: 'alpha',
        before: "globalThis.__luoliOrder.push('v2 ' + config.ALPHA_COUNT);",
      }),
    );
    const reloading = host.reloadDir(dir);
    await Promise.all([updating, reloading]);

    expect(order).toEqual(['v1 1', 'v1 2', 'v2 2']);
    delete (globalThis as Record<string, unknown>).__luoliOrder;
  });

  it('退出时正在重新加载（新的 apply 还没做完、后来抛错）：退出以后没有插件在运行', async () => {
    const where = roots();
    const dir = where.dataPlugin('a', source({ name: 'alpha' }));
    const trial = await start(where, { file: { LUOLI_PLUGIN_ALPHA: 'on' } });
    trials.splice(trials.indexOf(trial), 1);

    // 新的 apply 开始时告诉测试，80 毫秒以后抛错
    let applying = () => {};
    const started = new Promise<void>((resolve) => (applying = resolve));
    (globalThis as Record<string, unknown>).__luoliApplying = applying;
    writeFileSync(
      dir + '/index.ts',
      source({
        name: 'alpha',
        before:
          "globalThis.__luoliApplying(); await new Promise((r) => setTimeout(r, 80)); throw new Error('新的坏了');",
      }),
    );
    const reloading = trial.host.reloadDir(dir);
    await started;
    await trial.dispose();
    await reloading;

    expect(trial.host.running()).toEqual([]);
    delete (globalThis as Record<string, unknown>).__luoliApplying;
  });

  it('卸载了的插件，回复开始时取的那一份再调：以「工具已卸载，操作未执行」结束', async () => {
    const where = roots();
    const dir = where.dataPlugin('a', source({ name: 'alpha' }));
    const { host, toolOf } = await start(where, { file: { LUOLI_PLUGIN_ALPHA: 'on' } });
    const old = toolOf('alpha_tool');

    rmSync(dir, { recursive: true });
    await host.reloadDir(dir);
    const error = await call(old).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ToolError);
    expect(existsSync(dir)).toBe(false);
  });
});
