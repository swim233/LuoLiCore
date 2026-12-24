import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadServerConfig, migrateSettingsFile } from '../config.js';
import type { PluginSettingDefinition } from './definitions.js';
import { keptKeyNotices } from './layout.js';
import { toolSwitchDefinitions } from './plugin-settings.js';
import type { SettingsChange } from './settings.js';
import { brokenItems } from './test-model.js';

// 设置跟着插件变（ADR-0030）：插件的工具的开关、服务的三项在插件注册以后才进定义表、卸载以后出表，设置文件里的
// 值不丢；修改以后插件按新的配置重新安装，装不上时设置文件和内存都改回去

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const base = { LUOLI_BASE_URL: 'https://api.example.com/v1', LUOLI_MODEL: 'some-model' };

/** 插件 demo 一直在的项：「已安装」和一项整数设置 */
const always: PluginSettingDefinition[] = [
  {
    name: 'LUOLI_PLUGIN_DEMO',
    group: 'tools',
    kind: 'switch',
    default: true,
    title: '已安装',
    owner: { plugin: 'demo', role: 'installed' },
  },
  {
    name: 'DEMO_COUNT',
    group: 'tools',
    kind: 'int',
    default: 3,
    min: 1,
    max: 9,
    title: '条数',
    owner: { plugin: 'demo', role: 'setting' },
  },
];
/** 插件 demo 注册了工具以后才有的：工具的开关 */
const registered = toolSwitchDefinitions([{ name: 'demo_tool', title: '示例', plugin: 'demo' }]);

/** 核心服务自己的工具的开关（不属于哪个插件，写在最外层） */
const core = toolSwitchDefinitions([{ name: 'call_service', title: '调用服务' }]);

/** 设置文件里单独存着的模型来源 */
const modelSources = {
  sources: [
    {
      id: 'default',
      name: '默认',
      baseURL: 'http://a.test/v1',
      models: [{ id: 'model-a', contextLimit: null, images: true }],
      currentModel: 'model-a',
      sessionHeader: true,
      filesApi: false,
      filesApiDays: 7,
    },
  ],
  purposes: {},
};

function load(
  file: Record<string, unknown>,
  env: Record<string, string> = {},
  definitions: PluginSettingDefinition[] = always,
) {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-settings-define-'));
  dirs.push(dir);
  const path = join(dir, 'settings.json');
  writeFileSync(path, JSON.stringify(file));
  const parsed = loadServerConfig(
    { ...base, ...env, LUOLI_DB: join(dir, 'luoli.db') },
    { pluginSettings: definitions, plugins: ['demo'] },
  );
  if (!parsed.ok) throw new Error(parsed.error);
  const content = () => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  return { ...parsed, path, content };
}

describe('定义表在运行中换', () => {
  it('块里留着的键进了表就生效（值从文件来），出表就转回留着的，写文件时原样写回', async () => {
    const { settings, content } = load({
      LUOLI_NAME: '小璃',
      plugins: { demo: { DEMO_COUNT: '5', LUOLI_TOOL_DEMO_TOOL: 'off' } },
    });
    expect(settings.pluginValue('LUOLI_TOOL_DEMO_TOOL')).toBeUndefined();
    expect(keptKeyNotices(settings.kept(), [])).toEqual([]);

    expect(await settings.define([...always, ...registered])).toEqual({ dropped: [], claimed: [] });
    expect(settings.pluginValue('LUOLI_TOOL_DEMO_TOOL')).toBe(false);
    expect(settings.catalog.get('LUOLI_TOOL_DEMO_TOOL')).toBeDefined();
    expect((await settings.update({ LUOLI_TOOL_DEMO_TOOL: true })).ok).toBe(true);
    expect(content()).toEqual({
      LUOLI_NAME: '小璃',
      plugins: { demo: { DEMO_COUNT: '5', LUOLI_TOOL_DEMO_TOOL: 'on' } },
    });

    // 卸载：出表，值不丢
    await settings.define(always);
    expect(settings.pluginValue('LUOLI_TOOL_DEMO_TOOL')).toBeUndefined();
    expect(settings.pluginItems().map(({ name }) => name)).toEqual([
      'LUOLI_PLUGIN_DEMO',
      'DEMO_COUNT',
    ]);
    expect((await settings.update({ DEMO_COUNT: 6 })).ok).toBe(true);
    expect(content()).toEqual({
      LUOLI_NAME: '小璃',
      plugins: { demo: { DEMO_COUNT: '6', LUOLI_TOOL_DEMO_TOOL: 'on' } },
    });
    // 再装上：变回生效的
    await settings.define([...always, ...registered]);
    expect(settings.pluginValue('LUOLI_TOOL_DEMO_TOOL')).toBe(true);
  });

  it.each([
    ['', {}, {}],
    ['；模型来源单独存着、环境变量里接口那七项写错时也一样', { modelSources }, brokenItems],
  ])(
    '新进表的项的值不合规：当作没写，各给一条；文件里的原样留着，环境变量里的以后修改时也不再查%s',
    async (_, others, env) => {
      const { settings, content } = load(
        { plugins: { demo: { LUOLI_TOOL_DEMO_TOOL: 'maybe' } }, ...others },
        { LUOLI_TOOL_OTHER_TOOL: 'yes', ...env },
      );
      const other = toolSwitchDefinitions([{ name: 'other_tool', title: '别的', plugin: 'demo' }]);

      const { dropped } = await settings.define([...always, ...registered, ...other]);
      expect(dropped).toEqual([
        { source: 'env', name: 'LUOLI_TOOL_OTHER_TOOL', problem: { code: 'switch' } },
        { source: 'file', name: 'LUOLI_TOOL_DEMO_TOOL', problem: { code: 'switch' } },
      ]);
      expect(settings.pluginValue('LUOLI_TOOL_DEMO_TOOL')).toBe(true);
      expect(settings.pluginValue('LUOLI_TOOL_OTHER_TOOL')).toBe(true);
      expect((await settings.update({ DEMO_COUNT: 4 })).ok).toBe(true);
      expect(content()).toEqual({
        plugins: { demo: { DEMO_COUNT: '4', LUOLI_TOOL_DEMO_TOOL: 'maybe' } },
        ...others,
      });
    },
  );

  it('最外层老的写法里插件运行时才定义的项：启动时先留着、不报不认识；插件注册以后认领，迁移时写进它的块；没人认领的照原样留在最外层', async () => {
    const { settings, content, migrate } = load({
      LUOLI_TOOL_DEMO_TOOL: 'off',
      LUOLI_TOOL_GONE_TOOL: 'off',
      DEMO_COUNT: '5',
    });
    expect(migrate).toBe(true);

    expect(await settings.define([...always, ...registered])).toEqual({
      dropped: [],
      claimed: ['LUOLI_TOOL_DEMO_TOOL'],
    });
    expect(settings.pluginValue('LUOLI_TOOL_DEMO_TOOL')).toBe(false);
    expect(await migrateSettingsFile(settings)).toBe('设置文件已迁移：插件设置已移入各插件的分块');
    expect(content()).toEqual({
      LUOLI_TOOL_GONE_TOOL: 'off',
      plugins: { demo: { DEMO_COUNT: '5', LUOLI_TOOL_DEMO_TOOL: 'off' } },
    });
    expect(keptKeyNotices(settings.kept(), ['demo'])).toEqual([
      '设置文件中有 1 项设置无法归入插件，已保留：LUOLI_TOOL_GONE_TOOL',
    ]);
  });

  it('核心服务自己的工具开关一开始就在表里：写在最外层不算老的写法、不迁移；万一出了表也留在最外层，值不丢，回来时不算认领', async () => {
    const { settings, content, migrate } = load({ LUOLI_TOOL_CALL_SERVICE: 'off' }, {}, [
      ...always,
      ...core,
    ]);
    expect(migrate).toBe(false);
    expect(settings.pluginValue('LUOLI_TOOL_CALL_SERVICE')).toBe(false);

    await settings.define(always);
    expect((await settings.update({ DEMO_COUNT: 4 })).ok).toBe(true);
    expect(content()).toEqual({
      LUOLI_TOOL_CALL_SERVICE: 'off',
      plugins: { demo: { DEMO_COUNT: '4' } },
    });
    expect(await settings.define([...always, ...core])).toEqual({ dropped: [], claimed: [] });
    expect(settings.pluginValue('LUOLI_TOOL_CALL_SERVICE')).toBe(false);
  });
});

describe('运行中多出一个插件（数据目录里新放进来的，ADR-0030）', () => {
  /** 插件 extra 的项：「已安装」和一项整数设置 */
  const extra: PluginSettingDefinition[] = [
    {
      name: 'LUOLI_PLUGIN_EXTRA',
      group: 'tools',
      kind: 'switch',
      default: false,
      title: '已安装',
      owner: { plugin: 'extra', role: 'installed' },
    },
    {
      name: 'EXTRA_COUNT',
      group: 'tools',
      kind: 'int',
      default: 1,
      min: 1,
      max: 9,
      title: '数',
      owner: { plugin: 'extra', role: 'setting' },
    },
  ];

  it('启动时整块留着的（没找到这个插件）：进了表就生效，块里没定义的键照旧留着；写文件时块接在启动时找到的后面', async () => {
    const { settings, content } = load({
      plugins: {
        extra: { LUOLI_PLUGIN_EXTRA: 'on', EXTRA_COUNT: '4', EXTRA_GONE: 'x' },
        demo: { DEMO_COUNT: '5' },
      },
    });
    expect(settings.pluginValue('EXTRA_COUNT')).toBeUndefined();

    await settings.define([...always, ...extra]);
    expect(settings.pluginValue('LUOLI_PLUGIN_EXTRA')).toBe(true);
    expect(settings.pluginValue('EXTRA_COUNT')).toBe(4);
    expect(settings.kept().blocks).toEqual([]);
    expect(settings.kept().keys.get('extra')).toEqual({ EXTRA_GONE: 'x' });

    expect((await settings.update({ EXTRA_COUNT: 6 })).ok).toBe(true);
    expect(JSON.stringify(content())).toBe(
      JSON.stringify({
        plugins: {
          demo: { DEMO_COUNT: '5' },
          extra: { LUOLI_PLUGIN_EXTRA: 'on', EXTRA_COUNT: '6', EXTRA_GONE: 'x' },
        },
      }),
    );

    // 又没了：值转回留着的
    await settings.define(always);
    expect(settings.pluginValue('EXTRA_COUNT')).toBeUndefined();
    expect(settings.kept().keys.get('extra')).toEqual({
      EXTRA_GONE: 'x',
      LUOLI_PLUGIN_EXTRA: 'on',
      EXTRA_COUNT: '6',
    });
  });

  it('exclusive：排在修改的那一串里，不和一次修改交错；里面的 define 当场换表', async () => {
    const { settings } = load({});
    const order: string[] = [];
    let release = () => {};
    settings.addApplier(async () => {
      order.push('修改：生效的步骤开始');
      await new Promise<void>((resolve) => (release = resolve));
      order.push('修改：生效的步骤做完');
      return [];
    });

    const updating = settings.update({ DEMO_COUNT: 7 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const exclusive = settings.exclusive(async (define) => {
      order.push('重新加载');
      define([...always, ...extra]);
      return settings.pluginValue('LUOLI_PLUGIN_EXTRA');
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();

    expect(await exclusive).toBe(false);
    await updating;
    expect(order).toEqual(['修改：生效的步骤开始', '修改：生效的步骤做完', '重新加载']);
  });
});

describe('值不合规、当作没写的项', () => {
  it('块里的：不说「未定义」；存了新值以后文件里只留新值，重新读文件照新值', async () => {
    const first = load({ plugins: { demo: { LUOLI_TOOL_DEMO_TOOL: 'maybe' } } });
    const { dropped } = await first.settings.define([...always, ...registered]);
    expect(dropped.map(({ name }) => name)).toEqual(['LUOLI_TOOL_DEMO_TOOL']);
    const defined = (name: string) => !!first.settings.catalog.get(name);
    expect(keptKeyNotices(first.settings.kept(), ['demo'], defined)).toEqual([]);

    expect((await first.settings.update({ LUOLI_TOOL_DEMO_TOOL: false })).ok).toBe(true);
    expect(first.content()).toEqual({ plugins: { demo: { LUOLI_TOOL_DEMO_TOOL: 'off' } } });

    const again = load(first.content());
    expect(await again.settings.define([...always, ...registered])).toEqual({
      dropped: [],
      claimed: [],
    });
    expect(again.settings.pluginValue('LUOLI_TOOL_DEMO_TOOL')).toBe(false);
  });

  it('最外层老的写法里的：存了新值以后只写进块里，最外层的拿掉', async () => {
    const { settings, content } = load({ LUOLI_TOOL_DEMO_TOOL: 'maybe' });
    const { dropped, claimed } = await settings.define([...always, ...registered]);
    expect(dropped.map(({ name }) => name)).toEqual(['LUOLI_TOOL_DEMO_TOOL']);
    expect(claimed).toEqual([]);
    const defined = (name: string) => !!settings.catalog.get(name);
    expect(keptKeyNotices(settings.kept(), ['demo'], defined)).toEqual([]);

    expect((await settings.update({ LUOLI_TOOL_DEMO_TOOL: false })).ok).toBe(true);
    expect(content()).toEqual({ plugins: { demo: { LUOLI_TOOL_DEMO_TOOL: 'off' } } });
  });

  it('恢复它：文件里那个不合规的值也拿掉', async () => {
    const { settings, content } = load({
      plugins: { demo: { DEMO_COUNT: '5', LUOLI_TOOL_DEMO_TOOL: 'maybe' } },
    });
    await settings.define([...always, ...registered]);

    const result = await settings.update({ LUOLI_TOOL_DEMO_TOOL: null });
    expect(result.ok && result.change?.restored).toEqual(['LUOLI_TOOL_DEMO_TOOL']);
    expect(content()).toEqual({ plugins: { demo: { DEMO_COUNT: '5' } } });
  });

  it('改动作废（生效的步骤给出问题）时，留着的照旧留着', async () => {
    const { settings, content } = load({ plugins: { demo: { LUOLI_TOOL_DEMO_TOOL: 'maybe' } } });
    await settings.define([...always, ...registered]);
    settings.addApplier(async () => [
      { name: 'LUOLI_TOOL_DEMO_TOOL', problem: { code: 'config', text: '不行' } },
    ]);

    expect((await settings.update({ LUOLI_TOOL_DEMO_TOOL: false })).ok).toBe(false);
    expect(content()).toEqual({ plugins: { demo: { LUOLI_TOOL_DEMO_TOOL: 'maybe' } } });
    expect(settings.kept().keys.get('demo')).toEqual({ LUOLI_TOOL_DEMO_TOOL: 'maybe' });
  });
});

describe('生效的步骤（插件按新的配置重新安装）', () => {
  it('给出问题时这次修改作废：设置文件和内存改回去，准备好的副作用放弃，不通知订阅的人', async () => {
    const { settings, content } = load({ plugins: { demo: { DEMO_COUNT: '5' } } });
    const seen: string[] = [];
    settings.addEffect(() => ({
      commit: () => void seen.push('commit'),
      abort: () => void seen.push('abort'),
    }));
    const changes: SettingsChange[] = [];
    settings.subscribe((change) => changes.push(change));
    let inside: unknown;
    settings.addApplier(async (change) => {
      // 调用时文件和内存已经是新的
      inside = {
        value: settings.pluginValue('DEMO_COUNT'),
        file: content(),
        change: change.changed,
      };
      return [
        { name: 'DEMO_COUNT', problem: { code: 'config', text: '插件设置更新失败，已回滚：不行' } },
      ];
    });

    const result = await settings.update({ DEMO_COUNT: 7, LUOLI_NAME: '新名字' });
    expect(result).toEqual({
      ok: false,
      problems: [
        { name: 'DEMO_COUNT', problem: { code: 'config', text: '插件设置更新失败，已回滚：不行' } },
      ],
    });
    expect(inside).toEqual({
      value: 7,
      file: { LUOLI_NAME: '新名字', plugins: { demo: { DEMO_COUNT: '7' } } },
      change: ['DEMO_COUNT', 'LUOLI_NAME'],
    });
    expect(settings.pluginValue('DEMO_COUNT')).toBe(5);
    expect(settings.values().LUOLI_NAME).toBe('洛璃');
    expect(content()).toEqual({ plugins: { demo: { DEMO_COUNT: '5' } } });
    expect(seen).toEqual(['abort']);
    expect(changes).toEqual([]);
  });

  it('没有问题时照常：副作用在它之后生效，通知订阅的人；没有变化的修改不调用它', async () => {
    const { settings } = load({});
    const seen: string[] = [];
    settings.addEffect(() => ({
      commit: () => void seen.push('commit'),
      abort: () => void seen.push('abort'),
    }));
    settings.subscribe(() => void seen.push('notify'));
    settings.addApplier(async () => {
      seen.push('apply');
      return [];
    });

    expect((await settings.update({ DEMO_COUNT: 7 })).ok).toBe(true);
    expect((await settings.update({ DEMO_COUNT: 7 })).ok).toBe(true);
    expect(seen).toEqual(['apply', 'commit', 'notify']);
  });
});
