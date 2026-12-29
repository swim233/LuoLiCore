import { describe, expect, it } from 'vitest';
import type {
  SettingItem,
  SettingsService,
  SettingsTool,
  SettingsToolGroup,
} from '../../server/types';
import {
  callsLine,
  groupStatus,
  groupToggleValues,
  serviceStatus,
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

function data(): ToolsData {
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
});

describe('一组工具的状态和开关', () => {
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

  it('有总开关的组：总开关关着写「已关闭」，开关显示关、可以拨；开着、组里的工具全关着也写「已关闭」', () => {
    const d = data();
    const off = withSwitch(d, 'LUOLI_MASTER', false);
    expect(groupStatus(g(d, 'm'), off)).toEqual({ on: false, locked: false, text: '已关闭' });
    const none = withSwitch(withSwitch(d, 'LUOLI_TOOL_M1', false), 'LUOLI_TOOL_M2', false);
    expect(groupStatus(g(d, 'm'), none)).toEqual({ on: false, locked: false, text: '已关闭' });
    expect(groupStatus(g(d, 'm'), d)).toEqual({ on: true, locked: false });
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
});

describe('用量', () => {
  it('今日调用 n 次，失败 m 次：组里各工具之和', () => {
    let d = withTool(data(), 'a1', { callsToday: { total: 5, failed: 1 } });
    d = withTool(d, 'a2', { callsToday: { total: 2, failed: 0 } });
    expect(callsLine(g(d, 'pa'), d)).toBe('今日调用 7 次，失败 1 次');
  });
});
