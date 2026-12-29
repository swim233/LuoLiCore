import { describe, expect, it } from 'vitest';
import type { SettingItem, SettingsPlugin, SettingsService } from '../../server/types';
import { pluginStatus, uninstallText } from './plugins-rules';

/* 设置里「插件」一节的纯逻辑 */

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

describe('状态和开关', () => {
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

  it('不写「已安装」的值时按状态：运行中算开', () => {
    expect(pluginStatus(plugin(), {}).on).toBe(true);
    expect(pluginStatus(plugin({ status: 'not-installed' }), {}).on).toBe(false);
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

  it('确认框的字', () => {
    expect(uninstallText(p, services)).toEqual({
      title: '卸载示例插件？',
      description: '3 个监听任务正在使用此插件的服务，卸载期间按执行失败处理。',
    });
  });
});
