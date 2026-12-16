import { describe, expect, it } from 'vitest';
import type {
  SettingItem,
  SettingsKept,
  SettingsPlugin,
  SettingsService,
  SettingsToolGroup,
} from '../../server/types';
import {
  KEPT_REASON,
  forgetText,
  groupOfTool,
  isRunning,
  keptId,
  keptName,
  keptRequest,
  keptTotal,
  loadFailed,
  monitorsUsing,
  pluginItems,
  pluginReason,
  pluginServices,
  pluginStatus,
  pluginTitle,
  registeredNote,
  rememberRegistered,
  rowFailure,
  serviceCredsTitle,
  shownRegistered,
  sourceText,
  uninstallNeedsConfirm,
  uninstallText,
} from './plugins-rules';
import type { Registered } from './plugins-rules';

/* 「插件」一节的纯逻辑：状态和开关怎么写、卸载要不要先确认、凭据怎么分、留着的设置怎么写 */

const plugin = (over: Partial<SettingsPlugin> = {}): SettingsPlugin => ({
  name: 'demo',
  id: 'data/demo',
  source: 'data',
  installedSetting: 'LUOLI_PLUGIN_DEMO',
  status: 'running',
  settings: [],
  ...over,
});

const item = (name: string, owner: SettingItem['owner'], over: Record<string, unknown> = {}) =>
  ({
    name,
    group: 'tools',
    kind: 'text',
    source: 'default',
    required: false,
    value: '',
    owner,
    ...over,
  }) as SettingItem;

const installed = (value: boolean) => ({
  LUOLI_PLUGIN_DEMO: item('LUOLI_PLUGIN_DEMO', undefined, { kind: 'switch', value }),
});

describe('名称和来源', () => {
  it('名称：Config 写了名称用它，没写用插件名', () => {
    expect(pluginTitle(plugin({ title: '示例插件' }))).toBe('示例插件');
    expect(pluginTitle(plugin())).toBe('demo');
  });
  it('来源', () => {
    expect(sourceText('repo')).toBe('仓库');
    expect(sourceText('data')).toBe('数据目录');
  });
});

describe('状态和开关', () => {
  it('运行中：开关开着，不写状态', () => {
    expect(pluginStatus(plugin(), installed(true))).toEqual({ on: true, locked: false });
  });

  it('未安装：开关关着，写「未安装」，不带警示的点', () => {
    expect(pluginStatus(plugin({ status: 'not-installed' }), installed(false))).toEqual({
      on: false,
      locked: false,
      text: '未安装',
    });
  });

  it('加载失败：开关关着、不能拨，写「加载失败」，带警示的点；没有「已安装」那一项', () => {
    const p = plugin({ status: 'load-failed', installedSetting: undefined });
    expect(pluginStatus(p, {})).toEqual({ on: false, locked: true, text: '加载失败', warn: true });
  });

  it('安装失败：「已安装」开着，开关开着，带警示的点', () => {
    expect(pluginStatus(plugin({ status: 'install-failed' }), installed(true))).toEqual({
      on: true,
      locked: false,
      text: '安装失败',
      warn: true,
    });
  });

  it('安装中（含别的窗口刚拨开、重新安装）：转圈；开关开着，不看「已安装」的值有没有跟上', () => {
    expect(pluginStatus(plugin({ status: 'installing' }), installed(false))).toEqual({
      on: true,
      locked: false,
      text: '安装中',
      spin: true,
    });
  });

  it('本页正在送：打开时开关先显示成开、写「安装中」；关掉时只转圈', () => {
    const p = plugin({ status: 'not-installed' });
    expect(pluginStatus(p, installed(false), { want: true })).toEqual({
      on: true,
      locked: false,
      text: '安装中',
      spin: true,
    });
    expect(pluginStatus(plugin(), installed(true), { want: false })).toEqual({
      on: false,
      locked: false,
      spin: true,
    });
  });

  it('加载失败的，本页的操作不改它的样子', () => {
    const p = plugin({ status: 'load-failed', installedSetting: undefined });
    expect(pluginStatus(p, {}, { want: true }).on).toBe(false);
  });

  it('没有「已安装」那一项的不能拨', () => {
    expect(pluginStatus(plugin({ installedSetting: undefined }), {}).locked).toBe(true);
  });

  it('不写「已安装」的值时按状态：运行中算开', () => {
    expect(pluginStatus(plugin(), {}).on).toBe(true);
    expect(pluginStatus(plugin({ status: 'not-installed' }), {}).on).toBe(false);
  });
});

describe('失败的原因', () => {
  it('右栏：这一页刚才没装上的优先，其次是清单里的；运行中的没有', () => {
    const p = plugin({ status: 'not-installed', reason: '清单里的' });
    expect(pluginReason(p, '刚才没装上')).toBe('刚才没装上');
    expect(pluginReason(p, undefined)).toBe('清单里的');
    expect(pluginReason(plugin({ reason: '旧的' }), '刚才没装上')).toBeUndefined();
  });

  it('中栏的行：只写这一页刚才没装上的，清单里的失败原因不写；运行中的不写', () => {
    const failed = plugin({ status: 'install-failed', reason: '清单里的' });
    expect(rowFailure(failed, undefined)).toBeUndefined();
    expect(rowFailure(plugin({ status: 'not-installed' }), '刚才没装上')).toBe('刚才没装上');
    expect(rowFailure(plugin(), '刚才没装上')).toBeUndefined();
  });

  it('运行中、加载失败的判断', () => {
    expect(isRunning(plugin())).toBe(true);
    expect(isRunning(plugin({ status: 'installing' }))).toBe(false);
    expect(loadFailed(plugin({ status: 'load-failed' }))).toBe(true);
  });
});

describe('卸载', () => {
  const svc = (name: string, plugin_: string, monitorTasks?: number): SettingsService =>
    ({
      name,
      title: name,
      summary: '',
      plugin: plugin_,
      enabled: true,
      testable: false,
      installed: true,
      endpoints: 1,
      minIntervalSeconds: 60,
      env: [],
      ...(monitorTasks === undefined ? {} : { monitorTasks }),
    }) as SettingsService;
  const p = plugin({
    title: '示例插件',
    registered: { tools: [], services: ['a', 'b'], commands: [], modules: [] },
  });
  const services = [svc('a', 'demo', 2), svc('b', 'demo', 1), svc('c', 'other', 9)];

  it('找这个插件注册的服务（清单里给的名字）；没给名字时按服务所属的插件', () => {
    expect(pluginServices(p, services).map((s) => s.name)).toEqual(['a', 'b']);
    expect(pluginServices(plugin(), services).map((s) => s.name)).toEqual(['a', 'b']);
  });

  it('监听任务数：它的服务各自的相加，接口没给数的当 0', () => {
    expect(monitorsUsing(pluginServices(p, services))).toBe(3);
    expect(monitorsUsing([svc('x', 'demo')])).toBe(0);
  });

  it('有监听任务在用才先确认', () => {
    expect(uninstallNeedsConfirm(p, services)).toBe(true);
    expect(uninstallNeedsConfirm(p, [svc('a', 'demo', 0), svc('b', 'demo')])).toBe(false);
    expect(uninstallNeedsConfirm(plugin(), [])).toBe(false);
  });

  it('确认框的字', () => {
    expect(uninstallText(p, services)).toEqual({
      title: '卸载示例插件？',
      description: '3 个监听任务正在使用此插件的服务，卸载期间按执行失败处理。',
    });
  });
});

describe('它注册的东西', () => {
  const groups: SettingsToolGroup[] = [
    { id: 'demo', title: '示例', plugin: 'demo', tools: ['a', 'b'] },
    { id: 'tasks', title: '任务', tools: ['c'] },
  ];

  it('工具在哪一组（点了跳过去）；没有组的没有', () => {
    expect(groupOfTool(groups, 'b')?.id).toBe('demo');
    expect(groupOfTool(groups, 'zzz')).toBeUndefined();
  });

  it('没在运行的写一句说明，运行中的、加载失败的不写', () => {
    expect(registeredNote(plugin({ status: 'not-installed' }))).toBe(
      '安装后才能看到此插件注册的工具、服务与指令。',
    );
    expect(registeredNote(plugin({ status: 'install-failed' }))).toBeDefined();
    expect(registeredNote(plugin())).toBeUndefined();
    expect(registeredNote(plugin({ status: 'load-failed' }))).toBeUndefined();
  });

  describe('运行中的插件重新安装的几秒里', () => {
    const was: Registered = {
      tools: ['a'],
      services: ['svc'],
      commands: [{ name: 'go', description: '走' }],
      modules: [],
    };
    const running = plugin({ registered: was });
    const installing = plugin({ status: 'installing' });

    it('右栏照记下的画，不写没在运行的那句；运行中的用此刻的', () => {
      expect(shownRegistered(installing, was)).toBe(was);
      expect(registeredNote(installing, was)).toBeUndefined();
      const now: Registered = { ...was, tools: [] };
      expect(shownRegistered(plugin({ registered: now }), was)).toBe(now);
    });

    it('原来就没在运行的（第一次装）没有记下的，仍写那句；别的状态不拿记下的画', () => {
      expect(shownRegistered(installing, undefined)).toBeUndefined();
      expect(registeredNote(installing)).toBe('安装后才能看到此插件注册的工具、服务与指令。');
      expect(shownRegistered(plugin({ status: 'install-failed' }), was)).toBeUndefined();
      expect(registeredNote(plugin({ status: 'install-failed' }), was)).toBeDefined();
    });

    it('记下运行中的；安装中的留着；别的状态和清单里没有的去掉；没有变化时原样返回', () => {
      const first = rememberRegistered({}, [running]);
      expect(first).toEqual({ 'data/demo': was });
      expect(rememberRegistered(first, [plugin({ registered: { ...was } })])).toBe(first);
      expect(rememberRegistered(first, [installing])).toBe(first);
      expect(rememberRegistered(first, [plugin({ status: 'install-failed' })])).toEqual({});
      expect(rememberRegistered(first, [plugin({ status: 'not-installed' })])).toEqual({});
      expect(rememberRegistered(first, [])).toEqual({});
      const changed = rememberRegistered(first, [plugin({ registered: { ...was, tools: [] } })]);
      expect(changed['data/demo'].tools).toEqual([]);
    });

    it('装上之前没运行过的、卸掉再装的拿不到更早一次运行的东西', () => {
      const down = rememberRegistered(rememberRegistered({}, [running]), [
        plugin({ status: 'not-installed' }),
      ]);
      expect(rememberRegistered(down, [installing])).toEqual({});
    });
  });
});

describe('凭据、设置项怎么分', () => {
  const p = plugin({ settings: ['A_KEY', 'A_HOST', 'A_NOTE', 'B_KEY', 'A_N', 'GONE'] });
  const items = Object.fromEntries(
    [
      item('A_KEY', { plugin: 'demo', service: 'a', role: 'credential' }, { kind: 'secret' }),
      item('A_HOST', { plugin: 'demo', service: 'a', role: 'credential' }),
      item('A_NOTE', { plugin: 'demo', role: 'credential' }),
      item('B_KEY', { plugin: 'demo', service: 'b', role: 'credential' }, { kind: 'secret' }),
      item('A_N', { plugin: 'demo', role: 'setting' }, { kind: 'int', value: 2 }),
    ].map((i) => [i.name, i]),
  );

  it('不属于服务的凭据、一个服务一份的凭据、设置项，各按声明的次序；接口里找不到的跳过', () => {
    const got = pluginItems(p, items);
    expect(got.plain.map((i) => i.name)).toEqual(['A_NOTE']);
    expect(got.byService.map((g) => [g.service, g.items.map((i) => i.name)])).toEqual([
      ['a', ['A_KEY', 'A_HOST']],
      ['b', ['B_KEY']],
    ]);
    expect(got.params.map((i) => i.name)).toEqual(['A_N']);
  });

  it('没有凭据的插件：三样都是空的', () => {
    expect(pluginItems(plugin(), items)).toEqual({ plain: [], byService: [], params: [] });
  });

  it('服务的凭据一节的标题：只有一节凭据时写「凭据」，有别的凭据一节时带上服务的名称', () => {
    expect(serviceCredsTitle(true, '和风天气')).toBe('凭据');
    expect(serviceCredsTitle(false, '和风天气')).toBe('和风天气的凭据');
  });
});

describe('设置文件中保留的设置', () => {
  const kept: SettingsKept[] = [
    { block: 'gone', reason: 'missing', keys: ['A', 'B', 'C'] },
    { block: 'demo', reason: 'undefined', keys: ['D'] },
    { reason: 'unclaimed', keys: ['LUOLI_TOOL_X', 'Y'] },
  ];

  it('一共几项：各处的键数相加', () => {
    expect(keptTotal(kept)).toBe(6);
    expect(keptTotal([])).toBe(0);
  });

  it('一处的名字、标记、删除时送的请求：最外层的没有块名', () => {
    expect(keptName(kept[0])).toBe('gone');
    expect(keptName(kept[2])).toBe('最外层');
    expect(new Set(kept.map(keptId)).size).toBe(3);
    expect(keptRequest(kept[0])).toEqual({ block: 'gone' });
    expect(keptRequest(kept[2])).toEqual({});
  });

  it('为什么留着：四种各一句', () => {
    expect(KEPT_REASON).toEqual({
      missing: '插件不存在',
      'load-failed': '插件加载失败',
      undefined: '插件未定义此项',
      unclaimed: '无法归入插件',
    });
  });

  it('删除确认框的字：写明几项、无法恢复', () => {
    expect(forgetText(kept[0])).toEqual({
      title: '删除 gone 保留的设置？',
      description: '将从设置文件中删除 3 项设置，删除后无法恢复，之后这些项使用默认值。',
    });
    expect(forgetText(kept[2]).title).toBe('删除最外层保留的设置？');
  });
});
