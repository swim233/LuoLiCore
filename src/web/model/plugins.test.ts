import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  SettingItem,
  SettingsKept,
  SettingsKeptDeleteRequest,
  SettingsKeptDeleteResponse,
  SettingsPlugin,
  SettingsService,
} from '../../server/types';
import { ApiError } from './api';
import { link } from './link';
import {
  askForget,
  cancelUninstall,
  confirmForget,
  pluginsUi,
  togglePlugin,
  watchPlugin,
} from './plugins';
import { settings } from './settings';
import { bindApi } from './sync';
import { fakeApi, resetSettings } from './test-kit';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@luoli/ui/overlay', () => ({ toast }));

/* 「插件」一节里的操作：拨「已安装」送什么、存的时候的样子、没装上的原因、关掉先过确认框，删留着的设置。
   接口换成假的，结果由测试里的 deferred 控制 */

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

interface DeleteCall {
  req: SettingsKeptDeleteRequest;
  ok(res: SettingsKeptDeleteResponse): void;
  fail(e: unknown): void;
}
let deletes: DeleteCall[] = [];
const fake = fakeApi({
  deleteKept: (req) => new Promise((ok, fail) => deletes.push({ req, ok, fail })),
});
const { saves } = fake;

const KEPT: SettingsKept[] = [
  { block: 'gone', reason: 'missing', keys: ['A', 'B'] },
  { reason: 'unclaimed', keys: ['LUOLI_TOOL_X'] },
];

const status = () => settings.get().plugins[0].status;
const stored = () => (settings.get().items.LUOLI_PLUGIN_DEMO as { value: boolean }).value;

function load(plugin = demo(), on = false, services: SettingsService[] = []) {
  resetSettings([installedItem(on)], { services, plugins: [plugin], kept: KEPT });
}

beforeEach(() => {
  toast.mockClear();
  fake.clear();
  deletes = [];
  bindApi(fake.api);
  link.set({ phase: 'ready' });
  pluginsUi.set({
    want: {},
    failed: {},
    fresh: {},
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
});

describe('装完以后写在哪', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const refuse = () => new ApiError('设置有误', 400);

  it('这一行在眼前：开关旁边写两秒「已安装」，没装上的原因也在行上，都不出提示条', async () => {
    const off = watchPlugin('data/demo', () => true);
    const done = togglePlugin(demo(), true);
    saves[0].ok([installedItem(true)]);
    await done;
    expect(pluginsUi.get().fresh).toEqual({ 'data/demo': true });
    vi.advanceTimersByTime(2000);
    expect(pluginsUi.get().fresh).toEqual({});
    load();
    const again = togglePlugin(demo(), true);
    saves[1].fail(refuse());
    await again;
    expect(toast).not.toHaveBeenCalled();
    off();
  });

  it('不在眼前（换了分页、关了设置）：装好、没装上都用提示条说', async () => {
    const off = watchPlugin('data/demo', () => false);
    const done = togglePlugin(demo(), true);
    saves[0].ok([installedItem(true)]);
    await done;
    expect(pluginsUi.get().fresh).toEqual({});
    expect(toast.mock.lastCall?.[0]).toBe('已安装：demo');
    off();
    load();
    const again = togglePlugin(demo(), true);
    saves[1].fail(refuse());
    await again;
    expect(toast.mock.lastCall).toEqual([
      '安装失败：demo',
      expect.objectContaining({ tone: 'danger' }),
    ]);
  });

  it('不在眼前时断线：装没装上说不准，不说安装失败', async () => {
    const done = togglePlugin(demo(), true);
    saves[0].fail(new ApiError('与核心服务的连接中断', 0));
    await done;
    expect(toast).not.toHaveBeenCalled();
  });

  it('没卸掉：插件照旧在运行，原因用提示条说', async () => {
    load(demo({ status: 'running' }), true);
    const done = togglePlugin(settings.get().plugins[0], false);
    saves[0].fail(refuse());
    await done;
    expect(status()).toBe('running');
    expect(toast).toHaveBeenCalledWith(
      pluginsUi.get().failed['data/demo'],
      expect.objectContaining({ tone: 'danger' }),
    );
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
});

describe('删留着的设置', () => {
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
});
