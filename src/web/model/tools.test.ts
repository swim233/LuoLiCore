import { beforeEach, describe, expect, it } from 'vitest';
import type {
  SettingItem,
  SettingValue,
  SettingsService,
  SettingsTool,
  SettingsToolGroup,
} from '../../server/types';
import { ApiError } from './api';
import { link } from './link';
import { settings } from './settings';
import { setSource } from './source';
import type { DataSource } from './source';
import {
  cancelStop,
  confirmStop,
  switchFailText,
  toggleGroup,
  toggleService,
  toggleTool,
  toolsUi,
} from './tools';

/* 「工具与服务」里开关的操作：拨一组、一个工具、启用和停用服务各送什么，存的时候转圈（busy）、不能再拨，成败回什么，
   停用先过确认框。数据源换成假的，结果由测试里的 deferred 控制 */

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

const tool = (name: string): SettingsTool => ({
  name,
  title: name,
  enabled: true,
  installed: true,
  testable: false,
});
const group: SettingsToolGroup = { id: 'g', title: '组', tools: ['t1', 't2'] };
const memory: SettingsToolGroup = { id: 'm', title: '记忆', tools: ['m1'], master: 'MASTER' };
const svc = (over: Partial<SettingsService> = {}): SettingsService => ({
  name: 'svc',
  title: '某服务',
  summary: '简介',
  plugin: 'p',
  enabled: true,
  testable: true,
  installed: true,
  endpoints: 1,
  minIntervalSeconds: 300,
  env: [],
  ...over,
});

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

function applied(values: Record<string, SettingValue | null>): SettingItem[] {
  return Object.values(settings.get().items).map((it) =>
    it.name in values ? ({ ...it, source: 'file', value: values[it.name] } as SettingItem) : it,
  );
}

function load(services: SettingsService[] = [svc({ monitorTasks: 2 })]) {
  const items = [
    sw('LUOLI_TOOL_T1', true, { role: 'tool', tool: 't1' }),
    sw('LUOLI_TOOL_T2', true, { role: 'tool', tool: 't2' }),
    sw('LUOLI_TOOL_M1', true, { role: 'tool', tool: 'm1' }),
    sw('MASTER', true, undefined),
    sw('SVC_ENABLED', true, { plugin: 'p', service: 'svc', role: 'enabled' }),
  ];
  settings.set({
    load: 'ready',
    loadError: '',
    items: Object.fromEntries(items.map((i) => [i.name, i])),
    startup: [],
    tools: [tool('t1'), tool('t2'), tool('m1')],
    toolGroups: [group, memory],
    services,
    pending: {},
    errors: {},
    busy: {},
    flash: {},
  });
}

beforeEach(() => {
  saves = [];
  setSource(source);
  link.set({ phase: 'ready' });
  toolsUi.set({ busy: {}, stopping: null });
  load();
});

describe('拨一组、一个工具的开关', () => {
  it('拨一组：一次请求送这一组全部工具的开关；存的时候这一组转圈；成功后换进存着的值', async () => {
    const done = toggleGroup(group, false);
    expect(toolsUi.get().busy).toEqual({ 'g:g': true });
    expect(saves).toHaveLength(1);
    expect(saves[0].values).toEqual({ LUOLI_TOOL_T1: false, LUOLI_TOOL_T2: false });
    saves[0].ok(applied(saves[0].values));
    expect(await done).toBeNull();
    expect(toolsUi.get().busy).toEqual({});
    expect((settings.get().items.LUOLI_TOOL_T1 as { value: boolean }).value).toBe(false);
  });

  it('这一组正在存时再拨：什么都不做', async () => {
    const done = toggleGroup(group, false);
    expect(await toggleGroup(group, true)).toBeUndefined();
    expect(saves).toHaveLength(1);
    saves[0].ok(applied(saves[0].values));
    await done;
  });

  it('有总开关的组：关只送总开关，开送总开关加各工具', async () => {
    const off = toggleGroup(memory, false);
    expect(saves[0].values).toEqual({ MASTER: false });
    saves[0].ok(applied(saves[0].values));
    await off;
    const on = toggleGroup(memory, true);
    expect(saves[1].values).toEqual({ MASTER: true, LUOLI_TOOL_M1: true });
    saves[1].ok(applied(saves[1].values));
    await on;
  });

  it('拨一个工具：只送它自己的开关；没有开关项的工具什么都不送', async () => {
    const done = toggleTool('t2', false);
    expect(toolsUi.get().busy).toEqual({ 't:t2': true });
    expect(saves[0].values).toEqual({ LUOLI_TOOL_T2: false });
    saves[0].ok(applied(saves[0].values));
    expect(await done).toBeNull();
    expect(await toggleTool('ghost', true)).toBeUndefined();
    expect(saves).toHaveLength(1);
  });

  it('没存进去：返回原因，开关回到存着的样子（存着的值没动），不再转圈', async () => {
    const done = toggleGroup(group, false);
    saves[0].fail(new ApiError('请求失败（HTTP 500）', 500));
    expect(await done).toBe('未保存：核心服务未响应');
    expect((settings.get().items.LUOLI_TOOL_T1 as { value: boolean }).value).toBe(true);
    expect(toolsUi.get().busy).toEqual({});
  });

  it('核心服务没收（400）：写它给的话；config 的原因直接写那句', async () => {
    const a = toggleGroup(group, false);
    saves[0].fail(
      new ApiError('有项不合规', 400, [
        { name: 'LUOLI_TOOL_T1', code: 'type', text: '值的类型有误' },
      ]),
    );
    expect(await a).toBe('未保存：核心服务未接受此值（值的类型有误）');
    const b = toggleGroup(group, false);
    saves[1].fail(
      new ApiError('有项不合规', 400, [
        { name: 'SVC_HOST', code: 'config', text: '主机名的写法不对' },
      ]),
    );
    expect(await b).toBe('主机名的写法不对');
  });

  it('连接中断时不能拨', async () => {
    link.set({ phase: 'down' });
    expect(await toggleGroup(group, false)).toBeUndefined();
    expect(await toggleTool('t1', false)).toBeUndefined();
    expect(saves).toHaveLength(0);
  });

  it('switchFailText：没响应、没收、config', () => {
    expect(switchFailText(new Error('x'))).toBe('未保存：核心服务未响应');
    expect(switchFailText(new ApiError('有项不合规', 400))).toBe(
      '未保存：核心服务未接受此值（有项不合规）',
    );
  });
});

describe('启用、停用服务', () => {
  it('启用：马上送 <服务名>_ENABLED', async () => {
    const done = toggleService(svc({ enabled: false }), true);
    expect(saves[0].values).toEqual({ SVC_ENABLED: true });
    expect(toolsUi.get().busy).toEqual({ 's:svc': true });
    saves[0].ok(applied(saves[0].values));
    expect(await done).toBeNull();
  });

  it('停用：有监听任务在用就先开确认框，不送请求；点「停用」才送，确认框关掉', async () => {
    expect(await toggleService(svc({ monitorTasks: 2 }), false)).toBe('confirm');
    expect(toolsUi.get().stopping).toBe('svc');
    expect(saves).toHaveLength(0);
    const done = confirmStop('svc');
    expect(toolsUi.get().stopping).toBeNull();
    expect(saves[0].values).toEqual({ SVC_ENABLED: false });
    saves[0].ok(applied(saves[0].values));
    expect(await done).toBeNull();
  });

  it('点「返回」：确认框关掉，什么都不送', async () => {
    await toggleService(svc({ monitorTasks: 1 }), false);
    cancelStop();
    expect(toolsUi.get().stopping).toBeNull();
    expect(saves).toHaveLength(0);
  });

  it('没有监听任务在用（0 个或接口没给）：直接停用，不弹', async () => {
    const a = toggleService(svc({ monitorTasks: 0 }), false);
    expect(toolsUi.get().stopping).toBeNull();
    expect(saves[0].values).toEqual({ SVC_ENABLED: false });
    saves[0].ok(applied(saves[0].values));
    await a;
    const b = toggleService(svc(), false);
    expect(saves).toHaveLength(2);
    saves[1].ok(applied(saves[1].values));
    await b;
  });

  it('停用没存进去：返回原因，服务仍是启用着', async () => {
    const done = toggleService(svc({ monitorTasks: 0 }), false);
    saves[0].fail(new ApiError('连接中断', 0));
    expect(await done).toBe('未保存：核心服务未响应');
    expect((settings.get().items.SVC_ENABLED as { value: boolean }).value).toBe(true);
  });

  it('确认框开着时服务已经不在了：不送请求', async () => {
    load([]);
    expect(await confirmStop('svc')).toBeUndefined();
    expect(saves).toHaveLength(0);
  });
});
