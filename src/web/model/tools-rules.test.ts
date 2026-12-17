import { describe, expect, it } from 'vitest';
import type {
  SettingItem,
  SettingsService,
  SettingsTool,
  SettingsToolGroup,
} from '../../server/types';
import {
  callsLine,
  fieldOfItem,
  fromText,
  groupCredentials,
  groupParams,
  groupProbeTool,
  groupQuotas,
  groupStatus,
  groupToggleValues,
  groupTools,
  itemTitle,
  masterOn,
  missingCount,
  monitorLine,
  quotaView,
  serviceItems,
  serviceOn,
  serviceQuota,
  serviceStatus,
  stopNeedsConfirm,
  stopText,
  toolOn,
  toolSwitch,
  toolSwitchName,
  toolToggleValues,
} from './tools-rules';
import type { ToolsData } from './tools-rules';

/* 「工具与服务」的纯逻辑：组的状态和开关怎么由接口的数据合成、拨开关送什么、服务的状态、用量那一行的字、停用的确认框、
   一组工具和一个服务各自有哪些项。数据都是测试里写的假的，不认具体的插件名、服务名、工具名 */

const sw = (name: string, value: boolean, owner: SettingItem['owner']): SettingItem =>
  ({
    name,
    group: 'tools',
    kind: 'switch',
    source: 'default',
    required: false,
    value,
    owner,
  }) as SettingItem;
const secret = (name: string, set: boolean, owner: SettingItem['owner']): SettingItem =>
  ({
    name,
    group: 'tools',
    kind: 'secret',
    source: 'default',
    required: false,
    set,
    title: name,
    owner,
  }) as SettingItem;
const int = (name: string, value: number, owner: SettingItem['owner'], title = name): SettingItem =>
  ({
    name,
    group: 'tools',
    kind: 'int',
    source: 'default',
    required: false,
    value,
    title,
    owner,
  }) as SettingItem;

const tool = (name: string, over: Partial<SettingsTool> = {}): SettingsTool => ({
  name,
  title: `${name}-显示名`,
  enabled: true,
  installed: true,
  testable: false,
  ...over,
});

const service = (over: Partial<SettingsService> = {}): SettingsService => ({
  name: 'svc',
  title: '某服务',
  summary: '简介',
  plugin: 'plug',
  enabled: true,
  testable: true,
  installed: true,
  endpoints: 2,
  minIntervalSeconds: 300,
  env: [
    { name: 'SVC_HOST', set: true },
    { name: 'SVC_KEY', set: true },
  ],
  ...over,
});

const group = (
  id: string,
  tools: string[],
  over: Partial<SettingsToolGroup> = {},
): SettingsToolGroup => ({
  id,
  title: `${id}-组`,
  tools,
  ...over,
});

function data(over: Partial<ToolsData> = {}): ToolsData {
  const items: SettingItem[] = [
    sw('LUOLI_TOOL_A1', true, { role: 'tool', tool: 'a1', plugin: 'pa' }),
    sw('LUOLI_TOOL_A2', true, { role: 'tool', tool: 'a2', plugin: 'pa' }),
    sw('LUOLI_TOOL_B1', true, { role: 'tool', tool: 'b1' }),
    sw('LUOLI_TOOL_M1', true, { role: 'tool', tool: 'm1' }),
    sw('LUOLI_TOOL_M2', true, { role: 'tool', tool: 'm2' }),
    sw('LUOLI_MASTER', true, undefined),
    sw('SVC_ENABLED', true, { plugin: 'plug', service: 'svc', role: 'enabled' }),
    int('SVC_MAX_REQUESTS_PER_DAY', 100, { plugin: 'plug', service: 'svc', role: 'max-requests' }),
    int('SVC_MIN_INTERVAL_MINUTES', 5, { plugin: 'plug', service: 'svc', role: 'min-interval' }),
    secret('SVC_KEY', true, { plugin: 'plug', service: 'svc', role: 'credential' }),
    secret('PA_KEY', true, { plugin: 'pa', role: 'credential' }),
    int('PA_LIMIT', 3, { plugin: 'pa', role: 'setting' }, '上限'),
  ];
  return {
    items: Object.fromEntries(items.map((i) => [i.name, i])),
    tools: [
      tool('a1', { plugin: 'pa' }),
      tool('a2', { plugin: 'pa' }),
      tool('b1'),
      tool('m1'),
      tool('m2'),
    ],
    groups: [
      group('pa', ['a1', 'a2'], { plugin: 'pa' }),
      group('b', ['b1'], { needsService: true }),
      group('m', ['m1', 'm2'], { master: 'LUOLI_MASTER' }),
    ],
    services: [service()],
    ...over,
  };
}

/** 改某一项开关的值 */
const withSwitch = (d: ToolsData, name: string, value: boolean): ToolsData => ({
  ...d,
  items: { ...d.items, [name]: { ...d.items[name], value } as SettingItem },
});
const withTool = (d: ToolsData, name: string, patch: Partial<SettingsTool>): ToolsData => ({
  ...d,
  tools: d.tools.map((t) => (t.name === name ? { ...t, ...patch } : t)),
});
const g = (d: ToolsData, id: string) => d.groups.find((x) => x.id === id)!;

describe('开关是哪一项设置、开没开', () => {
  it('工具的开关项由 owner 找到；没有这一项时用工具行上的 enabled', () => {
    const d = data();
    expect(toolSwitchName(d.items, 'a1')).toBe('LUOLI_TOOL_A1');
    expect(toolSwitchName(d.items, 'nope')).toBeUndefined();
    expect(toolOn(d, tool('a1'))).toBe(true);
    expect(toolOn(withSwitch(d, 'LUOLI_TOOL_A1', false), tool('a1'))).toBe(false);
    expect(toolOn(d, tool('nope', { enabled: false }))).toBe(false);
  });

  it('服务的开关项取 <服务名>_ENABLED，没有这一项时用服务行上的 enabled', () => {
    const d = data();
    expect(serviceOn(d, service())).toBe(true);
    expect(serviceOn(withSwitch(d, 'SVC_ENABLED', false), service())).toBe(false);
    expect(serviceOn({ items: {} }, service({ enabled: false }))).toBe(false);
  });

  it('服务的一类项：按 owner 的服务名和 role 找', () => {
    const d = data();
    expect(serviceItems(d.items, 'svc', 'credential').map((i) => i.name)).toEqual(['SVC_KEY']);
    expect(serviceItems(d.items, 'svc', 'max-requests').map((i) => i.name)).toEqual([
      'SVC_MAX_REQUESTS_PER_DAY',
    ]);
    expect(serviceItems(d.items, 'other', 'credential')).toEqual([]);
  });

  it('总开关：没有总开关的组算开着；有的看那一项', () => {
    const d = data();
    expect(masterOn(g(d, 'pa'), d)).toBe(true);
    expect(masterOn(g(d, 'm'), d)).toBe(true);
    expect(masterOn(g(d, 'm'), withSwitch(d, 'LUOLI_MASTER', false))).toBe(false);
  });
});

describe('一组工具的状态和开关', () => {
  it('都开着：开关开，不写状态', () => {
    const d = data();
    expect(groupStatus(g(d, 'pa'), d)).toEqual({ on: true, locked: false });
  });

  it('关了一部分写「部分关闭」，开关还是开；全关写「已关闭」，开关关', () => {
    const d = data();
    const one = withSwitch(d, 'LUOLI_TOOL_A1', false);
    expect(groupStatus(g(d, 'pa'), one)).toEqual({ on: true, locked: false, text: '部分关闭' });
    const all = withSwitch(one, 'LUOLI_TOOL_A2', false);
    expect(groupStatus(g(d, 'pa'), all)).toEqual({ on: false, locked: false, text: '已关闭' });
  });

  it('缺一项凭据：「未安装：尚未填写 名称」，带警示，开关不能拨', () => {
    const d = withTool(data(), 'a1', { installed: false, missing: ['PA_KEY'] });
    expect(groupStatus(g(d, 'pa'), d)).toEqual({
      on: false,
      locked: true,
      warn: true,
      text: '未安装：尚未填写 PA_KEY',
    });
  });

  it('缺凭据时写凭据的名称（插件声明的 title）；没有 title 的写变量名', () => {
    const d = withTool(data(), 'a1', { installed: false, missing: ['PA_KEY'] });
    const titled = {
      ...d,
      items: { ...d.items, PA_KEY: { ...d.items.PA_KEY, title: 'API key' } as SettingItem },
    };
    expect(groupStatus(g(d, 'pa'), titled).text).toBe('未安装：尚未填写 API key');
    expect(itemTitle(titled.items, 'PA_KEY')).toBe('API key');
    expect(itemTitle(titled.items, 'X')).toBe('X');
  });

  it('缺几项凭据：「未安装：缺少 n 项凭据」；组里几个工具缺同一项只数一次', () => {
    let d = withTool(data(), 'a1', { installed: false, missing: ['K1', 'K2'] });
    expect(groupStatus(g(d, 'pa'), d).text).toBe('未安装：缺少 2 项凭据');
    d = withTool(d, 'a2', { installed: false, missing: ['K2'] });
    expect(groupStatus(g(d, 'pa'), d).text).toBe('未安装：缺少 2 项凭据');
  });

  it('要服务的组：一个服务都没安装写「未安装：请至少安装一个服务」，开关不能拨', () => {
    const d = data({
      services: [
        service({
          installed: false,
          missing: ['SVC_HOST'],
          env: [{ name: 'SVC_HOST', set: false }],
        }),
      ],
    });
    expect(groupStatus(g(d, 'b'), d)).toEqual({
      on: false,
      locked: true,
      warn: true,
      text: '未安装：请至少安装一个服务',
    });
  });

  it('要服务的组：有服务凭据齐了但停用着，写「服务均已停用」（不带警示）', () => {
    const d = withSwitch(
      data({ services: [service({ installed: false, enabled: false })] }),
      'SVC_ENABLED',
      false,
    );
    expect(groupStatus(g(d, 'b'), d)).toEqual({
      on: false,
      locked: true,
      text: '服务均已停用',
    });
  });

  it('一个服务都没有声明：要服务的组同样写「未安装：请至少安装一个服务」', () => {
    const d = data({ services: [] });
    expect(groupStatus(g(d, 'b'), d).text).toBe('未安装：请至少安装一个服务');
  });

  it('有总开关的组：总开关关着写「已关闭」，开关显示关、可以拨；开着、组里的工具全关着也写「已关闭」', () => {
    const d = data();
    const off = withSwitch(d, 'LUOLI_MASTER', false);
    expect(groupStatus(g(d, 'm'), off)).toEqual({ on: false, locked: false, text: '已关闭' });
    const none = withSwitch(withSwitch(d, 'LUOLI_TOOL_M1', false), 'LUOLI_TOOL_M2', false);
    expect(groupStatus(g(d, 'm'), none)).toEqual({ on: false, locked: false, text: '已关闭' });
    expect(groupStatus(g(d, 'm'), d)).toEqual({ on: true, locked: false });
  });

  it('组里的工具行：接口的 tools 里没有的名字跳过', () => {
    const d = data();
    expect(groupTools(group('x', ['a2', 'ghost', 'a1']), d).map((t) => t.name)).toEqual([
      'a2',
      'a1',
    ]);
  });

  it('组里一个工具的开关：组锁着、总开关关着时显示关、不能拨', () => {
    const d = data();
    const a1 = d.tools[0];
    expect(toolSwitch(g(d, 'pa'), d, a1)).toEqual({ on: true, locked: false });
    expect(toolSwitch(g(d, 'm'), withSwitch(d, 'LUOLI_MASTER', false), d.tools[3])).toEqual({
      on: false,
      locked: true,
    });
    const missing = withTool(d, 'a1', { installed: false, missing: ['PA_KEY'] });
    expect(toolSwitch(g(d, 'pa'), missing, a1)).toEqual({ on: false, locked: true });
  });
});

describe('只有一个工具、带总开关的组（图像描述生成：总开关加查看原图）', () => {
  const one = (d: ToolsData) => ({
    ...d,
    groups: [...d.groups, group('c', ['m1'], { master: 'LUOLI_MASTER' })],
  });

  it('状态只看总开关：总开关关着写「已关闭」、工具的开关显示关且不能拨；单独关掉这个工具，组不写「已关闭」、开关仍是开，工具的开关可以拨', () => {
    const d = one(data());
    const c = g(d, 'c');
    expect(groupStatus(c, d)).toEqual({ on: true, locked: false });
    expect(toolSwitch(c, d, d.tools[3])).toEqual({ on: true, locked: false });
    const master = withSwitch(d, 'LUOLI_MASTER', false);
    expect(groupStatus(c, master)).toEqual({ on: false, locked: false, text: '已关闭' });
    expect(toolSwitch(c, master, d.tools[3])).toEqual({ on: false, locked: true });
    const tool = withSwitch(d, 'LUOLI_TOOL_M1', false);
    expect(groupStatus(c, tool)).toEqual({ on: true, locked: false });
    expect(toolSwitch(c, tool, d.tools[3])).toEqual({ on: false, locked: false });
  });

  it('几个工具的组（记忆）照旧：总开关开着、工具全关着写「已关闭」', () => {
    const d = data();
    const none = withSwitch(withSwitch(d, 'LUOLI_TOOL_M1', false), 'LUOLI_TOOL_M2', false);
    expect(groupStatus(g(d, 'm'), none)).toEqual({ on: false, locked: false, text: '已关闭' });
  });

  it('组的开关：关只送总开关，开送总开关和这个工具的开关；工具自己的开关只送它', () => {
    const d = one(data());
    const c = g(d, 'c');
    expect(groupToggleValues(c, d, false)).toEqual({ LUOLI_MASTER: false });
    expect(groupToggleValues(c, d, true)).toEqual({ LUOLI_MASTER: true, LUOLI_TOOL_M1: true });
    expect(toolToggleValues(d, 'm1', false)).toEqual({ LUOLI_TOOL_M1: false });
  });
});

describe('拨开关送什么', () => {
  it('没有总开关的组：关送这一组全部工具的开关为关，开送全开', () => {
    const d = data();
    expect(groupToggleValues(g(d, 'pa'), d, false)).toEqual({
      LUOLI_TOOL_A1: false,
      LUOLI_TOOL_A2: false,
    });
    // 组关掉再打开：各工具全部是开，不管之前关了哪个
    const one = withSwitch(d, 'LUOLI_TOOL_A1', false);
    expect(groupToggleValues(g(d, 'pa'), one, true)).toEqual({
      LUOLI_TOOL_A1: true,
      LUOLI_TOOL_A2: true,
    });
  });

  it('有总开关的组：关只送总开关；开送总开关加各工具的开关，一次请求', () => {
    const d = data();
    expect(groupToggleValues(g(d, 'm'), d, false)).toEqual({ LUOLI_MASTER: false });
    expect(groupToggleValues(g(d, 'm'), d, true)).toEqual({
      LUOLI_MASTER: true,
      LUOLI_TOOL_M1: true,
      LUOLI_TOOL_M2: true,
    });
  });

  it('组里没有开关项的工具不送；一个工具的开关送它自己', () => {
    const d = data();
    expect(groupToggleValues(group('x', ['a1', 'ghost']), d, false)).toEqual({
      LUOLI_TOOL_A1: false,
    });
    expect(toolToggleValues(d, 'a2', false)).toEqual({ LUOLI_TOOL_A2: false });
    expect(toolToggleValues(d, 'ghost', true)).toBeUndefined();
  });
});

describe('服务的状态', () => {
  it('缺凭据：「未安装：缺少 n 项凭据」，带警示，开关不能拨', () => {
    const s = service({ installed: false, missing: ['SVC_HOST', 'SVC_KEY'] });
    expect(missingCount(s)).toBe(2);
    expect(serviceStatus(s, data())).toEqual({
      on: false,
      locked: true,
      warn: true,
      text: '未安装：缺少 2 项凭据',
      tag: '未安装',
    });
  });

  it('接口没给缺的凭据时数 env 里没设的', () => {
    const s = service({
      installed: false,
      env: [
        { name: 'A', set: false },
        { name: 'B', set: true },
      ],
    });
    expect(missingCount(s)).toBe(1);
  });

  it('凭据齐了、开关关着：「已停用」，开关可以拨', () => {
    const d = withSwitch(data(), 'SVC_ENABLED', false);
    expect(serviceStatus(service({ installed: false, enabled: false }), d)).toEqual({
      on: false,
      locked: false,
      text: '已停用',
      tag: '已停用',
    });
  });

  it('凭据齐了、开关开着却没安装上：「未安装」', () => {
    expect(serviceStatus(service({ installed: false }), data())).toEqual({
      on: true,
      locked: false,
      text: '未安装',
      warn: true,
      tag: '未安装',
    });
  });

  it('装上了：开、不写状态、标签「已安装」', () => {
    expect(serviceStatus(service(), data())).toEqual({ on: true, locked: false, tag: '已安装' });
  });

  it('今天的请求数：上限用设置里此刻的值，没有时用服务行上的；服务行没给请求数时当 0', () => {
    const d = data();
    const s = service({ maxRequestsPerDay: 50, requestsToday: 20 });
    expect(serviceQuota(s, d)).toMatchObject({
      title: '今日请求',
      used: 20,
      cap: 100,
      text: '20 / 100',
    });
    expect(serviceQuota(s, { items: {} })).toMatchObject({ cap: 50, text: '20 / 50' });
    expect(serviceQuota(service({ maxRequestsPerDay: 50 }), { items: {} })?.text).toBe('0 / 50');
    expect(serviceQuota(service(), { items: {} })).toBeUndefined();
  });

  it('监听任务的一行：个数大于 0、等于 0、接口没给', () => {
    expect(monitorLine(3)).toBe('3 个监听任务正在使用此服务');
    expect(monitorLine(0)).toBe('无监听任务使用此服务');
    expect(monitorLine(undefined)).toBeUndefined();
  });

  it('停用先确认：有监听任务在用才弹；确认框的字写明个数', () => {
    expect(stopNeedsConfirm(service({ monitorTasks: 2 }))).toBe(true);
    expect(stopNeedsConfirm(service({ monitorTasks: 0 }))).toBe(false);
    expect(stopNeedsConfirm(service())).toBe(false);
    expect(stopText(service({ monitorTasks: 2 }))).toEqual({
      title: '停用某服务？',
      description: '2 个监听任务正在使用此服务，停用期间按执行失败处理。',
    });
  });
});

describe('用量', () => {
  it('条的比例：超过上限时画满，数照实写', () => {
    expect(quotaView('今日搜索', 12, 50)).toMatchObject({ ratio: 0.24, text: '12 / 50' });
    expect(quotaView('今日搜索', 11, 10)).toMatchObject({ ratio: 1, text: '11 / 10' });
    expect(quotaView('今日搜索', 0, 0)).toMatchObject({ ratio: 0 });
    expect(quotaView('今日搜索', 3, 0)).toMatchObject({ ratio: 1 });
  });

  it('一组里声明了每天上限的工具才有用量条', () => {
    const d = withTool(data(), 'a1', { quota: { title: '今日搜索', today: 12, max: 50 } });
    expect(groupQuotas(g(d, 'pa'), d).map((q) => q.text)).toEqual(['12 / 50']);
    expect(groupQuotas(g(d, 'm'), d)).toEqual([]);
  });

  it('今日调用 n 次，失败 m 次：组里各工具之和', () => {
    let d = withTool(data(), 'a1', { callsToday: { total: 5, failed: 1 } });
    d = withTool(d, 'a2', { callsToday: { total: 2, failed: 0 } });
    expect(callsLine(g(d, 'pa'), d)).toBe('今日调用 7 次，失败 1 次');
  });

  it('一次都没有：「今日尚未调用」；接口没给调用数时没有这一行', () => {
    let d = withTool(data(), 'a1', { callsToday: { total: 0, failed: 0 } });
    d = withTool(d, 'a2', { callsToday: { total: 0, failed: 0 } });
    expect(callsLine(g(d, 'pa'), d)).toBe('今日尚未调用');
    expect(callsLine(g(data(), 'pa'), data())).toBeUndefined();
  });

  it('只有部分工具给了调用数时，按给了的算', () => {
    const d = withTool(data(), 'a1', { callsToday: { total: 4, failed: 2 } });
    expect(callsLine(g(d, 'pa'), d)).toBe('今日调用 4 次，失败 2 次');
  });
});

describe('一组工具、一个服务各自有哪些项', () => {
  it('一组的凭据：所属插件声明的、不属于哪个服务的凭据', () => {
    const d = data();
    expect(groupCredentials(g(d, 'pa'), d).map((i) => i.name)).toEqual(['PA_KEY']);
    // 属于服务的凭据不算；没有所属插件的组没有凭据
    expect(groupCredentials(g(d, 'b'), d)).toEqual([]);
  });

  it('一组的参数：所属插件的设置项', () => {
    const d = data();
    expect(groupParams(g(d, 'pa'), d).map((i) => i.name)).toEqual(['PA_LIMIT']);
    expect(groupParams(g(d, 'm'), d)).toEqual([]);
  });

  it('测试凭据测哪个工具：组里第一个能测试的', () => {
    const d = withTool(withTool(data(), 'a1', { testable: false }), 'a2', { testable: true });
    expect(groupProbeTool(g(d, 'pa'), d)?.name).toBe('a2');
    expect(groupProbeTool(g(d, 'm'), d)).toBeUndefined();
  });

  it('设置项给人看的字段：名称（没有时写变量名）、说明、单位、步长、插件报的状态', () => {
    const base = data().items.PA_LIMIT;
    expect(fieldOfItem(base)).toEqual({ name: 'PA_LIMIT', label: '上限' });
    expect(fieldOfItem({ ...base, desc: '一句', unit: '次', step: 10 } as SettingItem)).toEqual({
      name: 'PA_LIMIT',
      label: '上限',
      desc: '一句',
      unit: '次',
      step: 10,
    });
    const bare = { ...base } as Record<string, unknown>;
    delete bare.title;
    expect(fieldOfItem(bare as unknown as SettingItem).label).toBe('PA_LIMIT');
    // 状态照原样带上，不做任何加工；没有或是空字符串时没有这一项
    expect(fieldOfItem({ ...base, status: 'obscura 0.2.8' } as SettingItem).status).toBe(
      'obscura 0.2.8',
    );
    expect('status' in fieldOfItem(base)).toBe(false);
    expect('status' in fieldOfItem({ ...base, status: '' } as SettingItem)).toBe(false);
  });

  it('来源的小字：插件写「插件 名字」，核心服务自己的写「核心服务」', () => {
    expect(fromText('exa')).toBe('插件 exa');
    expect(fromText(undefined)).toBe('核心服务');
  });
});
