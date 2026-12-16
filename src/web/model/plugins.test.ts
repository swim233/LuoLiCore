import { beforeEach, describe, expect, it } from 'vitest';
import type {
  SettingItem,
  SettingValue,
  SettingsKept,
  SettingsKeptDeleteRequest,
  SettingsKeptDeleteResponse,
  SettingsPlugin,
  SettingsService,
} from '../../server/types';
import { ApiError } from './api';
import type { Api } from './api';
import { link } from './link';
import {
  askForget,
  cancelForget,
  cancelUninstall,
  confirmForget,
  confirmUninstall,
  pluginsUi,
  togglePlugin,
} from './plugins';
import { settings } from './settings';
import { setSource } from './source';
import type { DataSource } from './source';
import { bindApi } from './sync';

/* 「插件」一节里的操作：拨「已安装」送什么、存的时候的样子、没装上的原因、关掉先过确认框，删留着的设置。
   数据源、接口换成假的，结果由测试里的 deferred 控制 */

const installedItem = (value: boolean): SettingItem =>
  ({
    name: 'LUOLI_PLUGIN_DEMO',
    group: 'tools',
    kind: 'switch',
    source: 'default',
    required: false,
    value,
    owner: { plugin: 'demo', role: 'installed' },
  }) as SettingItem;

const demo = (over: Partial<SettingsPlugin> = {}): SettingsPlugin => ({
  name: 'demo',
  id: 'data/demo',
  source: 'data',
  installedSetting: 'LUOLI_PLUGIN_DEMO',
  status: 'not-installed',
  reason: '清单里的原因',
  settings: [],
  ...over,
});

const svc = (monitorTasks: number): SettingsService =>
  ({
    name: 'feed',
    title: '动态',
    summary: '',
    plugin: 'demo',
    enabled: true,
    testable: false,
    installed: true,
    endpoints: 1,
    minIntervalSeconds: 60,
    env: [],
    monitorTasks,
  }) as SettingsService;

interface SaveCall {
  values: Record<string, SettingValue | null>;
  ok(items: SettingItem[]): void;
  fail(e: unknown): void;
}
let saves: SaveCall[] = [];
const source = {
  kind: 'mock',
  saveSettings: (values: Record<string, SettingValue | null>) =>
    new Promise<SettingItem[]>((ok, fail) => saves.push({ values, ok, fail })),
  loadSettings: () => {},
} as unknown as DataSource;

interface DeleteCall {
  req: SettingsKeptDeleteRequest;
  ok(res: SettingsKeptDeleteResponse): void;
  fail(e: unknown): void;
}
let deletes: DeleteCall[] = [];
const api = {
  deleteKept: (req: SettingsKeptDeleteRequest) =>
    new Promise<SettingsKeptDeleteResponse>((ok, fail) => deletes.push({ req, ok, fail })),
} as unknown as Api;

const KEPT: SettingsKept[] = [
  { block: 'gone', reason: 'missing', keys: ['A', 'B'] },
  { reason: 'unclaimed', keys: ['LUOLI_TOOL_X'] },
];

const status = () => settings.get().plugins[0].status;
const stored = () => (settings.get().items.LUOLI_PLUGIN_DEMO as { value: boolean }).value;

function load(plugin = demo(), on = false, services: SettingsService[] = []) {
  settings.set({
    load: 'ready',
    loadError: '',
    items: { LUOLI_PLUGIN_DEMO: installedItem(on) },
    startup: [],
    tools: [],
    toolGroups: [],
    services,
    plugins: [plugin],
    kept: KEPT,
    pending: {},
    errors: {},
    busy: {},
    flash: {},
  });
}

beforeEach(() => {
  saves = [];
  deletes = [];
  setSource(source);
  bindApi(api);
  link.set({ phase: 'ready' });
  pluginsUi.set({
    want: {},
    failed: {},
    uninstalling: null,
    forgetting: null,
    forgetBusy: null,
    ran: {},
  });
  load();
});

describe('拨「已安装」', () => {
  it('打开：马上送「已安装」那一项；等装好的时候记着新的值；装好以后状态换成运行中、去掉原因', async () => {
    const done = togglePlugin(demo(), true);
    expect(saves).toHaveLength(1);
    expect(saves[0].values).toEqual({ LUOLI_PLUGIN_DEMO: true });
    expect(pluginsUi.get().want).toEqual({ 'data/demo': true });
    saves[0].ok([installedItem(true)]);
    await done;
    expect(pluginsUi.get().want).toEqual({});
    expect(stored()).toBe(true);
    expect(status()).toBe('running');
    expect(settings.get().plugins[0].reason).toBeUndefined();
  });

  it('装不上（核心服务回的原因）：记在这个插件上，存着的值不动，状态不变；下一次拨时去掉', async () => {
    const done = togglePlugin(demo(), true);
    saves[0].fail(
      new ApiError('设置有误', 400, [
        {
          name: 'LUOLI_PLUGIN_DEMO',
          code: 'config',
          text: '插件设置更新失败，已回滚：缺少运行环境',
        },
      ]),
    );
    await done;
    expect(pluginsUi.get().failed).toEqual({
      'data/demo': '插件设置更新失败，已回滚：缺少运行环境',
    });
    expect(pluginsUi.get().want).toEqual({});
    expect(stored()).toBe(false);
    expect(status()).toBe('not-installed');
    const again = togglePlugin(demo(), true);
    expect(pluginsUi.get().failed).toEqual({});
    saves[1].ok([installedItem(true)]);
    await again;
  });

  it('核心服务没响应：写「核心服务未响应」', async () => {
    const done = togglePlugin(demo(), true);
    saves[0].fail(new ApiError('请求失败（HTTP 500）', 500));
    await done;
    expect(pluginsUi.get().failed['data/demo']).toBe('未保存：核心服务未响应');
  });

  it('正在送时再拨、连不上核心服务、加载失败（没有「已安装」那一项）的：什么都不做', async () => {
    const done = togglePlugin(demo(), true);
    await togglePlugin(demo(), false);
    expect(saves).toHaveLength(1);
    saves[0].ok([installedItem(true)]);
    await done;
    link.set({ phase: 'down' });
    await togglePlugin(demo(), true);
    link.set({ phase: 'ready' });
    await togglePlugin(demo({ status: 'load-failed', installedSetting: undefined }), true);
    expect(saves).toHaveLength(1);
  });
});

describe('关掉', () => {
  it('它的服务没有监听任务在用：直接送，成功后状态换成未安装', async () => {
    load(demo({ status: 'running' }), true, [svc(0)]);
    const done = togglePlugin(settings.get().plugins[0], false);
    expect(saves[0].values).toEqual({ LUOLI_PLUGIN_DEMO: false });
    expect(pluginsUi.get().uninstalling).toBeNull();
    saves[0].ok([installedItem(false)]);
    await done;
    expect(status()).toBe('not-installed');
  });

  it('有监听任务在用：先开确认框，什么都不送；返回就关掉确认框', async () => {
    const running = demo({
      status: 'running',
      registered: { tools: [], services: ['feed'], commands: [], modules: [] },
    });
    load(running, true, [svc(2)]);
    await togglePlugin(running, false);
    expect(pluginsUi.get().uninstalling).toBe('data/demo');
    expect(saves).toHaveLength(0);
    cancelUninstall();
    expect(pluginsUi.get().uninstalling).toBeNull();
  });

  it('确认框里点「卸载」：确认框关掉，送出去', async () => {
    const running = demo({
      status: 'running',
      registered: { tools: [], services: ['feed'], commands: [], modules: [] },
    });
    load(running, true, [svc(1)]);
    await togglePlugin(running, false);
    const done = confirmUninstall('data/demo');
    expect(pluginsUi.get().uninstalling).toBeNull();
    expect(saves[0].values).toEqual({ LUOLI_PLUGIN_DEMO: false });
    saves[0].ok([installedItem(false)]);
    await done;
    expect(status()).toBe('not-installed');
  });
});

describe('删留着的设置', () => {
  it('点「删除」开确认框，返回关掉', () => {
    askForget(KEPT[0]);
    expect(pluginsUi.get().forgetting).toBe('gone');
    cancelForget();
    expect(pluginsUi.get().forgetting).toBeNull();
    askForget(KEPT[1]);
    expect(pluginsUi.get().forgetting).toBe('*');
  });

  it('确认：一块送块名，最外层的不写块名；成功后换成返回的清单', async () => {
    askForget(KEPT[0]);
    const done = confirmForget(KEPT[0]);
    expect(pluginsUi.get().forgetting).toBeNull();
    expect(pluginsUi.get().forgetBusy).toBe('gone');
    expect(deletes[0].req).toEqual({ block: 'gone' });
    deletes[0].ok({ kept: [KEPT[1]] });
    expect(await done).toBeNull();
    expect(settings.get().kept).toEqual([KEPT[1]]);
    expect(pluginsUi.get().forgetBusy).toBeNull();

    const outer = confirmForget(KEPT[1]);
    expect(deletes[1].req).toEqual({});
    deletes[1].ok({ kept: [] });
    await outer;
    expect(settings.get().kept).toEqual([]);
  });

  it('没删成：返回核心服务给的话（没有这一处等），清单不动；没响应写「核心服务未响应」', async () => {
    const a = confirmForget(KEPT[0]);
    deletes[0].fail(new ApiError('未找到这项保留的设置', 404));
    expect(await a).toBe('未找到这项保留的设置');
    const b = confirmForget(KEPT[0]);
    deletes[1].fail(new ApiError('Failed to fetch', 0));
    expect(await b).toBe('核心服务未响应');
    expect(settings.get().kept).toEqual(KEPT);
    expect(pluginsUi.get().forgetBusy).toBeNull();
  });

  it('正在删、连不上核心服务时什么都不做', async () => {
    const first = confirmForget(KEPT[0]);
    expect(await confirmForget(KEPT[1])).toBeUndefined();
    expect(deletes).toHaveLength(1);
    deletes[0].ok({ kept: [KEPT[1]] });
    await first;
    link.set({ phase: 'down' });
    expect(await confirmForget(KEPT[1])).toBeUndefined();
    expect(deletes).toHaveLength(1);
  });
});

describe('运行中的插件注册着的东西', () => {
  const registered = { tools: ['a'], services: [], commands: [], modules: [] };

  it('设置里的插件清单一变就记下；重新安装的几秒里留着，装不上、卸掉后去掉', () => {
    settings.set({ plugins: [demo({ status: 'running', registered })] });
    expect(pluginsUi.get().ran).toEqual({ 'data/demo': registered });
    settings.set({ plugins: [demo({ status: 'installing' })] });
    expect(pluginsUi.get().ran).toEqual({ 'data/demo': registered });
    settings.set({ plugins: [demo({ status: 'install-failed' })] });
    expect(pluginsUi.get().ran).toEqual({});
  });
});
