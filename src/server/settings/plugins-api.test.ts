import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context } from 'cordis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { defineTool } from '../../core/index.js';
import { closeAll } from '../../net/test-server.js';
import { defineService } from '../../plugin-api.js';
import { installedSettingName } from '../plugin-host/host.js';
import { prepareDataPluginsDir } from '../plugin-host/hooks.js';
import { trialPlugins, type PluginTrial } from '../plugin-host/trial.js';
import { fakeDocs } from '../services/test-services.js';
import { testService } from '../test-kit.js';
import type {
  ErrorResponse,
  SettingsEvent,
  SettingsKeptDeleteResponse,
  SettingsPatchError,
  SettingsPlugin,
  SettingsResponse,
} from '../types.js';
import { pluginRows } from './plugins-view.js';

// 设置的接口里的插件和留着的设置（ADR-0030）：几个插件经真的宿主装上（模块由测试给），设置照核心服务启动时的
// 做法读、写临时目录里真的设置文件；接口经 Hono 的 app.request()

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
});

type Module = {
  name: string;
  Config?: z.ZodObject;
  inject?: string[];
  apply: (ctx: Context, config: Record<string, unknown>) => void | Promise<void>;
};

/** 导入时抛错：这个目录的插件加载失败 */
type Broken = { broken: string };

/** alpha 注册的服务：文档在临时目录里，每次安装现建（测试结束时删掉） */
const service = () =>
  defineService({
    name: 'alpha_feed',
    title: '示例服务',
    summary: '测试用',
    env: [],
    baseUrl: 'http://127.0.0.1:9',
    endpoints: [{ id: 'item', title: '条目', path: '/item', query: [] }],
    limits: { minIntervalSeconds: 600, maxRequestsPerDay: 300 },
    docs: fakeDocs('alpha_feed', ['item']),
  });

/** alpha：有名称和说明、一项凭据一个设置项，注册一个工具、一个服务、两条指令（其中一条和内置的重名），用两个模块 */
const alpha = (): Module => ({
  name: 'alpha',
  Config: z
    .object({
      ALPHA_KEY: z.string().optional().meta({ title: '口令', secret: true }),
      ALPHA_COUNT: z.int().min(1).max(9).default(3).meta({ title: '条数' }),
    })
    .meta({ title: '示例', description: '测试用的插件。' }),
  inject: ['tools', 'services', 'commands', 'memories', 'tasks'],
  apply(ctx) {
    ctx.tools.register(
      defineTool({
        name: 'alpha_tool',
        description: '测试用',
        input: z.object({}),
        execute: () => 'ok',
      }),
    );
    ctx.services.register(service());
    ctx.commands.register('hello', { description: '打招呼', run: () => '你好' });
    ctx.commands.register('clear', { description: '和内置的重名', run: () => '不会生效' });
  },
});

/** beta：没有名称和说明，「已安装」关着（设置文件里写了 off） */
const beta = (): Module => ({
  name: 'beta',
  Config: z.object({ BETA_ID: z.string().optional().meta({ title: '账号 ID' }) }),
  apply(ctx) {
    ctx.tools.register(
      defineTool({
        name: 'beta_tool',
        description: '测试用',
        input: z.object({}),
        execute: () => 'ok',
      }),
    );
  },
});

/** gamma：apply 抛错 */
const gamma = (): Module => ({
  name: 'gamma',
  apply() {
    throw new Error('缺少运行环境');
  },
});

/**
 * 仓库里放 alpha、beta、gamma 和导入就出错的 broken；数据目录里放 delta（默认不装）和一个也叫 alpha 的（和仓库里的
 * 冲突，加载失败）。设置文件的内容由 file 给
 */
async function setup({
  file,
  repo = { alpha, beta, gamma, broken: { broken: 'SyntaxError: Unexpected token' } },
  data = {
    delta: (): Module => ({ name: 'delta', apply: () => {} }),
    alpha_copy: alpha,
  },
}: {
  file?: Record<string, unknown>;
  repo?: Record<string, (() => Module) | Broken>;
  data?: Record<string, (() => Module) | Broken>;
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'luoli-plugins-api-'));
  cleanups.push(() => {
    chmodSync(root, 0o700);
    rmSync(root, { recursive: true, force: true });
  });
  const repoRoot = join(root, 'repo');
  const dataRoot = join(root, 'data');
  const settingsDir = join(root, 'settings');
  mkdirSync(settingsDir);
  prepareDataPluginsDir(dataRoot);
  const modules = new Map<string, (() => Module) | Broken>();
  const put = (base: string, dir: string, module: (() => Module) | Broken) => {
    mkdirSync(join(base, dir), { recursive: true });
    writeFileSync(join(base, dir, 'index.ts'), '');
    modules.set(join(base, dir), module);
    return join(base, dir);
  };
  const dirs = Object.entries(repo).map(([dir, module]) => put(repoRoot, dir, module));
  for (const [dir, module] of Object.entries(data)) put(dataRoot, dir, module);
  const settingsPath = join(settingsDir, 'settings.json');
  if (file) writeFileSync(settingsPath, JSON.stringify(file));
  const trial: PluginTrial = await trialPlugins({
    dirs,
    dataRoot,
    settingsPath,
    strict: false,
    importer: async (url) => {
      const module = modules.get(dirname(fileURLToPath(url.split('?')[0]!)));
      if (!module) throw new Error('没有这个模块');
      if ('broken' in module) throw new Error(module.broken);
      return module();
    },
  });
  cleanups.push(() => trial.dispose());
  const view = () => pluginRows({ host: trial.host, settings: trial.settings });
  const svc = await testService({
    settings: {
      current: trial.settings,
      statuses: trial.statuses,
      plugins: view,
      installing: trial.host.onInstalling,
    },
  });
  const broadcast = vi.spyOn(svc.events, 'broadcast');
  const events = () =>
    broadcast.mock.calls.flatMap(([name, body]) =>
      name === 'settings' ? [body as SettingsEvent] : [],
    );
  const read = async () => (await (await svc.request('/api/settings')).json()) as SettingsResponse;
  const patch = (values: Record<string, unknown>) =>
    svc.request('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values }),
    });
  const forget = (body: unknown) =>
    svc.request('/api/settings/kept', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  const content = () => JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
  const put2 = (dir: string, module: (() => Module) | Broken) => put(dataRoot, dir, module);
  return {
    trial,
    svc,
    events,
    read,
    patch,
    forget,
    content,
    settingsPath,
    settingsDir,
    dataRoot,
    put: put2,
  };
}

const byId = (plugins: readonly SettingsPlugin[] | undefined, id: string) =>
  plugins?.find((plugin) => plugin.id === id);

describe('插件的清单', () => {
  it('照插件的次序列出找到的和加载失败的；状态、原因、名称、设置项，运行中的另给注册的东西', async () => {
    const s = await setup({ file: { plugins: { beta: { LUOLI_PLUGIN_BETA: 'off' } } } });
    const { plugins } = await s.read();

    expect(plugins?.map((plugin) => [plugin.id, plugin.status])).toEqual([
      ['repo/alpha', 'running'],
      ['repo/beta', 'not-installed'],
      ['repo/broken', 'load-failed'],
      ['repo/gamma', 'install-failed'],
      ['data/alpha_copy', 'load-failed'],
      ['data/delta', 'not-installed'],
    ]);
    expect(byId(plugins, 'repo/alpha')).toEqual({
      name: 'alpha',
      id: 'repo/alpha',
      source: 'repo',
      installedSetting: 'LUOLI_PLUGIN_ALPHA',
      status: 'running',
      title: '示例',
      description: '测试用的插件。',
      settings: ['ALPHA_KEY', 'ALPHA_COUNT'],
      registered: {
        tools: ['alpha_tool'],
        services: ['alpha_feed'],
        // 和内置的重名的那条没生效，不列
        commands: [{ name: 'hello', description: '打招呼' }],
        modules: ['memories', 'tasks'],
      },
    } satisfies SettingsPlugin);
    expect(byId(plugins, 'repo/beta')).toEqual({
      name: 'beta',
      id: 'repo/beta',
      source: 'repo',
      installedSetting: 'LUOLI_PLUGIN_BETA',
      status: 'not-installed',
      settings: ['BETA_ID'],
    });
    expect(byId(plugins, 'repo/broken')).toEqual({
      name: 'broken',
      id: 'repo/broken',
      source: 'repo',
      status: 'load-failed',
      reason: '导入失败：SyntaxError: Unexpected token',
      settings: [],
    });
    expect(byId(plugins, 'repo/gamma')).toMatchObject({
      status: 'install-failed',
      reason: '缺少运行环境',
    });
    // 数据目录里和仓库的插件同名：加载失败，名字相同、id 不同
    expect(byId(plugins, 'data/alpha_copy')).toEqual({
      name: 'alpha',
      id: 'data/alpha_copy',
      source: 'data',
      status: 'load-failed',
      reason: '插件名与仓库中 repo/alpha 的插件冲突',
      settings: [],
    });
    // 原因同终端那一行冒号后面的部分
    expect(s.trial.reported).toContain(
      `插件 alpha 加载失败：${byId(plugins, 'data/alpha_copy')!.reason}`,
    );
    expect(s.trial.reported).toContain(
      `插件 gamma 安装失败：${byId(plugins, 'repo/gamma')!.reason}`,
    );
  });

  it('打开「已安装」：PATCH 等装好才回，推的 settings 事件里是运行中；装不上回 400 带原因，清单里照旧未安装', async () => {
    const s = await setup({ file: { plugins: { beta: { LUOLI_PLUGIN_BETA: 'off' } } } });

    const response = await s.patch({ [installedSettingName('beta')]: true });
    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(s.events()).toHaveLength(1));
    expect(byId(s.events()[0]!.plugins, 'repo/beta')).toMatchObject({
      status: 'running',
      registered: { tools: ['beta_tool'] },
    });
    expect(s.events()[0]!.kept).toEqual([]);

    const failed = await s.patch({ [installedSettingName('gamma')]: false });
    expect(failed.status).toBe(200);
    const again = await s.patch({ [installedSettingName('gamma')]: true });
    expect(again.status).toBe(400);
    expect(((await again.json()) as SettingsPatchError).problems).toEqual([
      {
        name: 'LUOLI_PLUGIN_GAMMA',
        code: 'config',
        text: '插件设置更新失败，已回滚：缺少运行环境',
      },
    ]);
    // 回滚以后「已安装」关着：未安装（原因在 PATCH 的返回里）
    expect(byId((await s.read()).plugins, 'repo/gamma')).toMatchObject({ status: 'not-installed' });
    expect(byId((await s.read()).plugins, 'repo/gamma')).not.toHaveProperty('reason');
  });

  it('数据目录里运行中放进来的：加载失败时出现在清单里，改好以后换成找到的插件；删掉的目录不再列', async () => {
    const s = await setup();
    let changes = 0;
    s.trial.host.onChange(() => void changes++);
    await s.trial.host.settled();
    changes = 0;

    s.put('epsilon', { broken: '还没写完' });
    await s.trial.host.reloadDir(join(s.dataRoot, 'epsilon'));
    await s.trial.host.settled();
    expect(byId((await s.read()).plugins, 'data/epsilon')).toMatchObject({
      name: 'epsilon',
      status: 'load-failed',
      reason: '导入失败：还没写完',
    });
    expect(changes).toBe(1);

    s.put('epsilon', () => ({ name: 'epsilon', apply: () => {} }));
    await s.trial.host.reloadDir(join(s.dataRoot, 'epsilon'));
    await s.trial.host.settled();
    expect(byId((await s.read()).plugins, 'data/epsilon')).toMatchObject({
      name: 'epsilon',
      status: 'not-installed',
      installedSetting: 'LUOLI_PLUGIN_EPSILON',
    });

    rmSync(join(s.dataRoot, 'alpha_copy'), { recursive: true, force: true });
    await s.trial.host.reloadDir(join(s.dataRoot, 'alpha_copy'));
    await s.trial.host.settled();
    expect(byId((await s.read()).plugins, 'data/alpha_copy')).toBeUndefined();
  });

  it('安装中：apply 还没做完时是 installing，做完是 running；超时是安装失败，原因是「安装超时（1 分钟）」', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const root = mkdtempSync(join(tmpdir(), 'luoli-plugins-slow-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const slowDir = join(root, 'slow');
    const stuckDir = join(root, 'stuck');
    for (const dir of [slowDir, stuckDir]) {
      mkdirSync(dir);
      writeFileSync(join(dir, 'index.ts'), '');
    }
    const trial = await trialPlugins({
      dirs: [slowDir, stuckDir],
      strict: false,
      timing: { applyMs: 300, startWaitMs: 20 },
      importer: async (url) =>
        basename(dirname(fileURLToPath(url))) === 'slow'
          ? { name: 'slow', apply: () => gate }
          : { name: 'stuck', apply: () => new Promise(() => {}) },
    });
    cleanups.push(() => trial.dispose());
    const states = () => pluginRows({ host: trial.host, settings: trial.settings }).plugins;

    expect(states().map((plugin) => plugin.status)).toEqual(['installing', 'installing']);
    release();
    await vi.waitFor(() => expect(states()[0]!.status).toBe('running'));
    await vi.waitFor(() =>
      expect(states()[1]).toMatchObject({
        status: 'install-failed',
        reason: '安装超时（1 分钟）',
      }),
    );
  });
});

describe('失败的原因抹掉密钥', () => {
  const secret = 'sk-leaky-secret-0123456789';
  const fresh = 'sk-leaky-fresh-9876543210';
  /** leaky：apply 抛的错里带着它自己的凭据 */
  const leaky = (): Module => ({
    name: 'leaky',
    Config: z.object({
      LEAKY_KEY: z.string().optional().meta({ title: 'API key', secret: true }),
    }),
    apply(_ctx, config) {
      throw new Error(`认证失败：${String(config.LEAKY_KEY)}`);
    },
  });

  it('清单里的原因、settings 事件、改设置的返回里都没有原文，同终端那一行', async () => {
    const s = await setup({
      file: { plugins: { leaky: { LEAKY_KEY: secret } } },
      repo: { leaky },
      data: {},
    });
    expect(s.trial.reported).toContain('插件 leaky 安装失败：认证失败：***');
    const response = await s.read();
    expect(byId(response.plugins, 'repo/leaky')).toMatchObject({
      status: 'install-failed',
      reason: '认证失败：***',
    });
    expect(JSON.stringify(response)).not.toContain(secret);

    // 「已安装」开着、没在运行时改它的凭据：照新的配置装一次，装不上回滚；新的那把也抹
    const changed = await s.patch({ LEAKY_KEY: fresh });
    expect(changed.status).toBe(400);
    const changedBody = (await changed.json()) as SettingsPatchError;
    expect(changedBody.problems).toEqual([
      {
        name: 'LEAKY_KEY',
        code: 'config',
        text: '插件设置更新失败，已回滚：认证失败：***',
      },
    ]);

    // 关掉再打开：装不上回 400，原因同样抹掉
    expect((await s.patch({ [installedSettingName('leaky')]: false })).status).toBe(200);
    const reopened = await s.patch({ [installedSettingName('leaky')]: true });
    expect(reopened.status).toBe(400);
    expect(((await reopened.json()) as SettingsPatchError).problems?.[0]?.text).toBe(
      '插件设置更新失败，已回滚：认证失败：***',
    );

    await s.trial.host.settled();
    const all = JSON.stringify([s.events(), await s.read(), s.trial.reported]);
    expect(all).not.toContain(secret);
    expect(all).not.toContain(fresh);
  });
});

describe('进入安装中时推事件', () => {
  // 装好以后那一次由核心服务接在宿主的 onChange 上推（main.ts），测试服务没接，这里装好以后读接口看
  it('打开「已安装」、改配置重新安装、数据目录的插件重新加载：进入安装中那一刻推一次（事件里是安装中）', async () => {
    const gates: Array<() => void> = [];
    const waiting = () => new Promise<void>((resolve) => gates.push(resolve));
    const slow = (): Module => ({
      name: 'slow',
      Config: z.object({ SLOW_COUNT: z.int().min(1).max(9).default(1).meta({ title: '条数' }) }),
      apply: () => waiting(),
    });
    // lazy 启动时马上装好，之后（重新加载）的等放行
    let started = false;
    const lazy = (): Module => ({ name: 'lazy', apply: () => (started ? waiting() : undefined) });
    const s = await setup({
      file: { plugins: { slow: { LUOLI_PLUGIN_SLOW: 'off' }, lazy: { LUOLI_PLUGIN_LAZY: 'on' } } },
      repo: { slow },
      data: { lazy },
    });
    started = true;
    await s.trial.host.settled();
    const statusIn = (event: SettingsEvent | undefined, id: string) =>
      byId(event?.plugins, id)?.status;
    /** 等到推出一次这个插件是 status 的事件 */
    let from = 0;
    const until = (id: string, status: string) =>
      vi.waitFor(() =>
        expect(
          s
            .events()
            .slice(from)
            .some((event) => statusIn(event, id) === status),
        ).toBe(true),
      );
    const step = async (run: () => Promise<unknown>, id: string) => {
      // 只看这一步推的
      from = s.events().length;
      const done = run();
      await until(id, 'installing');
      await vi.waitFor(() => expect(gates).toHaveLength(1));
      gates.shift()!();
      await done;
      await s.trial.host.settled();
      expect(byId((await s.read()).plugins, id)?.status).toBe('running');
    };

    // 打开「已安装」
    await step(async () => s.patch({ [installedSettingName('slow')]: true }), 'repo/slow');
    // 改配置：按新的配置重新安装
    await step(async () => s.patch({ SLOW_COUNT: 2 }), 'repo/slow');
    // 数据目录的插件重新加载
    await step(() => s.trial.host.reloadDir(join(s.dataRoot, 'lazy')), 'data/lazy');
  });
});

describe('留着的设置', () => {
  const file = {
    LUOLI_TOOL_NOBODY: 'off',
    plugins: {
      alpha: { ALPHA_COUNT: '5', ALPHA_OLD: 'x', LUOLI_TOOL_ALPHA_GONE: 'off' },
      beta: {
        LUOLI_PLUGIN_BETA: 'off',
        BETA_OLD: 'y',
        LUOLI_TOOL_BETA_TOOL: 'off',
        BETA_FEED_ENABLED: 'off',
      },
      gone: { GONE_HOST: 'h.example', GONE_SECRET: 'sk-gone-secret' },
      broken: { BROKEN_COUNT: '2' },
    },
  };

  it('列出：找到的插件未定义的键、整块留着的（插件不存在、加载失败）、最外层没人认领的；不给值', async () => {
    const s = await setup({ file });
    const response = await s.read();

    expect(response.kept).toEqual([
      { block: 'alpha', reason: 'undefined', keys: ['ALPHA_OLD', 'LUOLI_TOOL_ALPHA_GONE'] },
      // beta 没在运行：像是工具开关、服务三项的键要等它装上才定义，不算
      { block: 'beta', reason: 'undefined', keys: ['BETA_OLD'] },
      { block: 'gone', reason: 'missing', keys: ['GONE_HOST', 'GONE_SECRET'] },
      { block: 'broken', reason: 'load-failed', keys: ['BROKEN_COUNT'] },
      { reason: 'unclaimed', keys: ['LUOLI_TOOL_NOBODY'] },
    ]);
    const text = JSON.stringify(response);
    expect(text).not.toContain('sk-gone-secret');
    expect(text).not.toContain('h.example');
    // 启动时那一行：加载失败的插件不说未安装
    expect(s.trial.reported).toContain('设置文件中保留了加载失败的插件 broken 的 1 项设置');
    expect(s.trial.reported).toContain('设置文件中保留了未安装插件 gone 的 2 项设置');
  });

  it('删一整块：从设置文件里拿掉，回删完以后留着的，推一次 settings 事件；插件后来又出现时它的项是默认值', async () => {
    const s = await setup({ file });

    const response = await s.forget({ block: 'gone' });
    expect(response.status).toBe(200);
    const { kept } = (await response.json()) as SettingsKeptDeleteResponse;
    expect(kept.map((row) => row.block)).toEqual(['alpha', 'beta', 'broken', undefined]);
    const written = s.content().plugins as Record<string, unknown>;
    expect(written).not.toHaveProperty('gone');
    // 别的照原样写回
    expect(written.alpha).toEqual({
      ALPHA_COUNT: '5',
      ALPHA_OLD: 'x',
      LUOLI_TOOL_ALPHA_GONE: 'off',
    });
    expect(written.broken).toEqual({ BROKEN_COUNT: '2' });
    expect(s.content().LUOLI_TOOL_NOBODY).toBe('off');
    await vi.waitFor(() => expect(s.events()).toHaveLength(1));
    expect(s.events()[0]!.kept).toEqual(kept);
    expect(s.events()[0]!.plugins).toHaveLength(6);

    // 数据目录里放进来一个叫 gone 的插件：它的项是默认值
    s.put('gone', () => ({
      name: 'gone',
      Config: z.object({ GONE_HOST: z.string().optional().meta({ title: '主机名' }) }),
      apply: () => {},
    }));
    await s.trial.host.reloadDir(join(s.dataRoot, 'gone'));
    expect(s.trial.settings.pluginItems().find((item) => item.name === 'GONE_HOST')).toMatchObject({
      source: 'default',
    });
  });

  it('运行中拿走数据目录里的插件：它的块算插件不存在（整块、键全列），能整块删掉', async () => {
    const zeta = (): Module => ({
      name: 'zeta',
      Config: z.object({ ZETA_KEY: z.string().optional().meta({ title: '口令', secret: true }) }),
      apply: () => {},
    });
    const s = await setup({
      file: {
        plugins: { zeta: { LUOLI_PLUGIN_ZETA: 'on', ZETA_KEY: 'sk-zeta-secret', ZETA_OLD: 'x' } },
      },
      repo: {},
      data: { zeta },
    });
    expect((await s.read()).kept).toEqual([
      { block: 'zeta', reason: 'undefined', keys: ['ZETA_OLD'] },
    ]);

    rmSync(join(s.dataRoot, 'zeta'), { recursive: true, force: true });
    await s.trial.host.reloadDir(join(s.dataRoot, 'zeta'));
    await s.trial.host.settled();

    const { plugins, kept } = await s.read();
    expect(plugins).toEqual([]);
    expect(kept).toHaveLength(1);
    expect(kept![0]).toMatchObject({ block: 'zeta', reason: 'missing' });
    expect([...kept![0]!.keys].sort()).toEqual(['LUOLI_PLUGIN_ZETA', 'ZETA_KEY', 'ZETA_OLD']);
    // 块写回原处，值照旧
    expect((s.content().plugins as Record<string, unknown>).zeta).toMatchObject({
      ZETA_KEY: 'sk-zeta-secret',
    });

    expect((await s.forget({ block: 'zeta' })).status).toBe(200);
    expect(s.content()).not.toHaveProperty('plugins');
    expect((await s.read()).kept).toEqual([]);
  });

  it('删一块里的几个键、最外层的；生效的项、没列出来的键、没有的块删不了', async () => {
    const s = await setup({ file });

    expect((await s.forget({ block: 'alpha', keys: ['ALPHA_OLD'] })).status).toBe(200);
    expect((s.content().plugins as Record<string, unknown>).alpha).toEqual({
      ALPHA_COUNT: '5',
      LUOLI_TOOL_ALPHA_GONE: 'off',
    });
    expect((await s.forget({})).status).toBe(200);
    expect(s.content()).not.toHaveProperty('LUOLI_TOOL_NOBODY');

    const notFound = async (body: unknown) => {
      const response = await s.forget(body);
      expect(response.status).toBe(404);
      expect((await response.json()) as ErrorResponse).toEqual({ error: '未找到这项保留的设置' });
    };
    await notFound({ block: 'alpha', keys: ['ALPHA_COUNT'] });
    await notFound({ block: 'beta', keys: ['LUOLI_TOOL_BETA_TOOL'] });
    await notFound({ block: 'nosuch' });
    await notFound({});
    expect(s.trial.settings.pluginValue('ALPHA_COUNT')).toBe(5);
    expect((s.content().plugins as Record<string, Record<string, unknown>>).beta).toMatchObject({
      LUOLI_TOOL_BETA_TOOL: 'off',
    });
  });

  it('请求体不对回 400；写设置文件失败回 500、什么都没删；正在退出回 503', async () => {
    const s = await setup({ file });
    for (const body of ['不是 JSON', { block: 3 }, { keys: [] }, { keys: ['A', 1] }, [1]]) {
      const response = await s.forget(body);
      expect(response.status).toBe(400);
      expect((await response.json()) as ErrorResponse).toEqual({
        error: '请求体有误，应为 { "block": 块名, "keys": [键名] }',
      });
    }

    chmodSync(s.settingsDir, 0o500);
    const failed = await s.forget({ block: 'gone' });
    chmodSync(s.settingsDir, 0o700);
    expect(failed.status).toBe(500);
    expect((await failed.json()) as ErrorResponse).toEqual({ error: '未删除：设置文件写入失败' });
    expect((await s.read()).kept?.some((row) => row.block === 'gone')).toBe(true);
    expect(s.events()).toHaveLength(0);

    s.svc.closing();
    expect((await s.forget({ block: 'gone' })).status).toBe(503);
  });
});
