import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineTool } from '../../core/index.js';
import { closeAll } from '../../net/test-server.js';
import { defineService } from '../../plugin-api.js';
import { declarePlugin, type PluginDeclaration } from '../plugin-host/declaration.js';
import { loadServerConfig, migrateSettingsFile, parseServerConfig } from '../config.js';
import { checkPlugins } from '../plugins.js';
import { fakeDocs } from '../services/test-services.js';
import { keptKeyNotices } from './layout.js';
import { patchSource } from './model-sources.js';
import { toolSwitchDefinitions } from './plugin-settings.js';

// 设置文件分块（ADR-0030）：插件的项写在 plugins.<插件名> 那一块里；老的写法读进来以后迁移；没装的插件的块、
// 块里插件没定义的键原样留着

afterEach(closeAll);
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-settings-layout-'));
  dirs.push(dir);
  return dir;
}

const base = { LUOLI_BASE_URL: 'https://api.example.com/v1', LUOLI_MODEL: 'some-model' };

/** 插件 acme：两项凭据（私钥能由 ACME_KEY_FILE 指的文件给出）、一个设置项、一个服务 acme（自动有三项）、一个工具 */
function acme(): PluginDeclaration {
  return declarePlugin({
    name: 'acme',
    credentials: [
      { name: 'ACME_HOST', title: '主机名' },
      { name: 'ACME_KEY', title: '私钥', secret: true, fileEnv: 'ACME_KEY_FILE' },
    ],
    settings: [{ name: 'ACME_COUNT', title: '条数', kind: 'int', default: 5, min: 1, max: 10 }],
    services: [
      defineService({
        name: 'acme',
        title: '示例',
        summary: '测试用',
        env: ['ACME_HOST', 'ACME_KEY'],
        baseUrl: 'http://127.0.0.1:9',
        endpoints: [{ id: 'item', title: '条目', path: '/item', query: [] }],
        limits: { minIntervalSeconds: 600, maxRequestsPerDay: 300 },
        docs: fakeDocs('acme', ['item']),
      }),
    ],
    tools: [
      defineTool({
        name: 'acme_tool',
        description: '测试用',
        input: z.object({}),
        env: ['ACME_HOST'],
        execute: () => 'ok',
      }),
    ],
  });
}

/** 插件 beta：一项凭据、一个工具 */
function beta(): PluginDeclaration {
  return declarePlugin({
    name: 'beta',
    credentials: [{ name: 'BETA_ID', title: '账号 ID' }],
    tools: [
      defineTool({
        name: 'beta_tool',
        description: '测试用',
        input: z.object({}),
        env: ['BETA_ID'],
        execute: () => 'ok',
      }),
    ],
  });
}

/** 清单里的插件：acme 在前、beta 在后 */
const manifest = ['acme', 'beta'];

/** 插件的项，加上三个工具的开关：两个插件的工具、一个核心服务自己的工具（create_task） */
function pluginSettings() {
  const checked = checkPlugins([acme(), beta()]);
  if (!checked.ok) throw new Error(checked.error);
  return [
    ...checked.settings,
    ...toolSwitchDefinitions([
      { name: 'acme_tool', title: '示例工具', plugin: 'acme' },
      { name: 'beta_tool', title: '另一个工具', plugin: 'beta' },
      { name: 'create_task', title: '创建任务' },
    ]),
  ];
}

function parse(file: Record<string, unknown>, env: Record<string, string> = {}) {
  return parseServerConfig(
    { ...base, ...env },
    {
      systemUser: () => 'alice',
      pluginSettings: pluginSettings(),
      plugins: manifest,
      file: { ok: true, content: file },
    },
  );
}

function errorOf(file: Record<string, unknown>): string {
  const result = parse(file);
  if (result.ok) throw new Error('应当报错');
  return result.error;
}

/** 设置文件在临时目录里，照启动时的做法读、解析 */
function load(file: Record<string, unknown>) {
  const dir = tempDir();
  const path = join(dir, 'settings.json');
  writeFileSync(path, JSON.stringify(file));
  const env = { ...base, LUOLI_DB: join(dir, 'luoli.db') };
  const parsed = loadServerConfig(env, { pluginSettings: pluginSettings(), plugins: manifest });
  if (!parsed.ok) throw new Error(parsed.error);
  const text = () => readFileSync(path, 'utf8');
  const content = () => JSON.parse(text()) as Record<string, unknown>;
  return { ...parsed, dir, path, env, text, content };
}

describe('分块的写法', () => {
  it('块里的项照它所属的插件认，和最外层的一样合并；不用迁移，没有要打的行', () => {
    const result = parse(
      {
        LUOLI_MAX_STEPS: '80',
        LUOLI_TOOL_CREATE_TASK: 'off',
        plugins: {
          acme: { ACME_HOST: 'h.example', ACME_COUNT: '', LUOLI_TOOL_ACME_TOOL: 'off' },
          beta: { BETA_ID: 'id-1' },
        },
      },
      { ACME_COUNT: '3' },
    );
    if (!result.ok) throw new Error(result.error);
    const { settings } = result;

    expect(settings.values().LUOLI_MAX_STEPS).toBe(80);
    expect(settings.pluginValue('ACME_HOST')).toBe('h.example');
    // 块里写成 "" 也是未设置、用默认值，不退回环境变量
    expect(settings.pluginValue('ACME_COUNT')).toBe(5);
    expect(settings.pluginValue('LUOLI_TOOL_ACME_TOOL')).toBe(false);
    expect(settings.pluginValue('LUOLI_TOOL_CREATE_TASK')).toBe(false);
    expect(settings.pluginItems().find((item) => item.name === 'BETA_ID')).toMatchObject({
      source: 'file',
      raw: 'id-1',
    });
    expect(result.migrate).toBe(false);
    expect(result.notices).toEqual([]);
  });

  it('写文件：最外层照定义表的次序、plugins 放最后；块照插件清单的次序，块里的键照定义表的次序', async () => {
    const { settings, text } = load({
      plugins: {
        beta: { BETA_ID: 'id-1' },
        acme: { LUOLI_TOOL_ACME_TOOL: 'off', ACME_COUNT: '7', ACME_HOST: 'h.example' },
      },
      LUOLI_TOOL_CREATE_TASK: 'off',
      LUOLI_NAME: '小璃',
    });

    const result = await settings.update({ LUOLI_MAX_STEPS: 90 });
    expect(result.ok).toBe(true);
    expect(text()).toBe(
      [
        '{',
        '  "LUOLI_NAME": "小璃",',
        '  "LUOLI_MAX_STEPS": "90",',
        '  "LUOLI_TOOL_CREATE_TASK": "off",',
        '  "plugins": {',
        '    "acme": {',
        '      "ACME_HOST": "h.example",',
        '      "ACME_COUNT": "7",',
        '      "LUOLI_TOOL_ACME_TOOL": "off"',
        '    },',
        '    "beta": {',
        '      "BETA_ID": "id-1"',
        '    }',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
  });

  it('修改插件的项写进它的块，恢复从它的块里拿掉；块空了去掉这一块，plugins 空了去掉 plugins', async () => {
    const { settings, content } = load({ LUOLI_NAME: '小璃' });

    expect(
      (
        await settings.update({
          ACME_MAX_REQUESTS_PER_DAY: 20,
          BETA_ID: 'id-1',
          LUOLI_TOOL_BETA_TOOL: false,
          LUOLI_TOOL_CREATE_TASK: false,
        })
      ).ok,
    ).toBe(true);
    expect(content()).toEqual({
      LUOLI_NAME: '小璃',
      LUOLI_TOOL_CREATE_TASK: 'off',
      plugins: {
        acme: { ACME_MAX_REQUESTS_PER_DAY: '20' },
        beta: { BETA_ID: 'id-1', LUOLI_TOOL_BETA_TOOL: 'off' },
      },
    });

    expect((await settings.update({ BETA_ID: null, LUOLI_TOOL_BETA_TOOL: null })).ok).toBe(true);
    expect(content()).toEqual({
      LUOLI_NAME: '小璃',
      LUOLI_TOOL_CREATE_TASK: 'off',
      plugins: { acme: { ACME_MAX_REQUESTS_PER_DAY: '20' } },
    });

    expect((await settings.update({ ACME_MAX_REQUESTS_PER_DAY: null })).ok).toBe(true);
    expect(content()).toEqual({ LUOLI_NAME: '小璃', LUOLI_TOOL_CREATE_TASK: 'off' });
  });
});

describe('老的写法', () => {
  const legacy = {
    ACME_COUNT: '7',
    LUOLI_NAME: '小璃',
    LUOLI_TOOL_ACME_TOOL: 'off',
    BETA_ID: 'id-1',
    LUOLI_TOOL_CREATE_TASK: 'off',
  };

  it('最外层的插件的项照常认；迁移照新的写法整份写一次，内容不变，打一行；再启动时不用迁移', async () => {
    const loaded = load(legacy);
    expect(loaded.migrate).toBe(true);
    expect(loaded.settings.pluginValue('ACME_COUNT')).toBe(7);
    expect(loaded.settings.pluginValue('LUOLI_TOOL_ACME_TOOL')).toBe(false);

    expect(await migrateSettingsFile(loaded.settings)).toBe(
      '设置文件已迁移：插件设置已移入各插件的分块',
    );
    expect(loaded.content()).toEqual({
      LUOLI_NAME: '小璃',
      LUOLI_TOOL_CREATE_TASK: 'off',
      plugins: {
        acme: { ACME_COUNT: '7', LUOLI_TOOL_ACME_TOOL: 'off' },
        beta: { BETA_ID: 'id-1' },
      },
    });
    expect(readdirSync(loaded.dir)).toEqual(['settings.json']);

    const again = loadServerConfig(loaded.env, {
      pluginSettings: pluginSettings(),
      plugins: manifest,
    });
    if (!again.ok) throw new Error(again.error);
    expect(again.migrate).toBe(false);
    expect(again.settings.pluginValue('ACME_COUNT')).toBe(7);
    expect(again.settings.pluginValue('BETA_ID')).toBe('id-1');
  });

  it('块里和最外层混着写（一部分迁移过）也照常认，要迁移', () => {
    const result = parse({ ACME_COUNT: '7', plugins: { beta: { BETA_ID: 'id-1' } } });
    expect(result.ok && result.migrate).toBe(true);
  });

  // 以 root 跑时目录挡不住写，跳过
  it.skipIf(process.getuid?.() === 0)(
    '迁移写失败：打一行、照常启动，文件保持原样；下次修改设置时照新的写法写',
    async () => {
      const loaded = load(legacy);
      const before = loaded.text();
      chmodSync(loaded.dir, 0o500);

      const line = await migrateSettingsFile(loaded.settings);
      expect(line).toMatch(/^设置文件迁移失败，已保持原样：.+$/);
      expect(line).not.toContain('id-1');
      expect(loaded.text()).toBe(before);
      expect(loaded.settings.pluginValue('BETA_ID')).toBe('id-1');

      chmodSync(loaded.dir, 0o700);
      expect((await loaded.settings.update({ LUOLI_MAX_STEPS: 90 })).ok).toBe(true);
      expect(loaded.content()).toEqual({
        LUOLI_NAME: '小璃',
        LUOLI_MAX_STEPS: '90',
        LUOLI_TOOL_CREATE_TASK: 'off',
        plugins: {
          acme: { ACME_COUNT: '7', LUOLI_TOOL_ACME_TOOL: 'off' },
          beta: { BETA_ID: 'id-1' },
        },
      });
    },
  );
});

describe('原样留着的部分', () => {
  const file = {
    LUOLI_NAME: '小璃',
    plugins: {
      gone: { GONE_KEY: 'k-1', GONE_LIMIT: 3, nested: { a: ['x'] } },
      acme: { ACME_HOST: 'h.example', ACME_OLD: 'old-1', LUOLI_TOOL_OLD_TOOL: 'off' },
      beta: { BETA_RETIRED: { any: true } },
      empty: {},
    },
  };

  it('没装的插件的块、块里插件没定义的键：不校验、不进合并、不在设置里；每个插件打一行，只说几项', () => {
    const result = parse(file);
    if (!result.ok) throw new Error(result.error);
    const names = [
      ...result.settings.items().map((item) => item.name),
      ...result.settings.pluginItems().map((item) => item.name),
    ];
    for (const name of ['GONE_KEY', 'GONE_LIMIT', 'nested', 'ACME_OLD', 'BETA_RETIRED']) {
      expect(names).not.toContain(name);
      expect(result.settings.catalog.get(name)).toBeUndefined();
    }
    expect(result.settings.pluginValue('ACME_HOST')).toBe('h.example');
    expect(result.migrate).toBe(false);
    // 空的块不算留着的。块里没定义的键要等插件安装好才说（ADR-0030：插件的工具的开关、服务的三项要等插件
    // 注册以后才进表），只说正在运行的插件的
    const lines = [...result.notices, ...keptKeyNotices(result.settings.kept(), ['acme', 'beta'])];
    expect(lines).toEqual([
      '设置文件中保留了未安装插件 gone 的 3 项设置',
      '设置文件中保留了插件 acme 未定义的 2 项设置',
      '设置文件中保留了插件 beta 未定义的 1 项设置',
    ]);
    expect(lines.join('\n')).not.toMatch(/k-1|old-1|ACME_OLD|GONE_KEY/);
    expect(keptKeyNotices(result.settings.kept(), ['beta'])).toEqual([
      '设置文件中保留了插件 beta 未定义的 1 项设置',
    ]);
  });

  it('写文件时原样写回：没定义的键接在插件的块的后面，没装的插件的块接在清单里的插件后面；块里别的项都恢复了也留着', async () => {
    const { settings, content } = load(file);

    expect((await settings.update({ ACME_COUNT: 6, LUOLI_MAX_STEPS: 90 })).ok).toBe(true);
    const written = content() as { plugins: Record<string, Record<string, unknown>> };
    expect(written).toEqual({
      LUOLI_NAME: '小璃',
      LUOLI_MAX_STEPS: '90',
      plugins: {
        acme: {
          ACME_HOST: 'h.example',
          ACME_COUNT: '6',
          ACME_OLD: 'old-1',
          LUOLI_TOOL_OLD_TOOL: 'off',
        },
        beta: { BETA_RETIRED: { any: true } },
        gone: { GONE_KEY: 'k-1', GONE_LIMIT: 3, nested: { a: ['x'] } },
      },
    });
    expect(Object.keys(written.plugins.acme)).toEqual([
      'ACME_HOST',
      'ACME_COUNT',
      'ACME_OLD',
      'LUOLI_TOOL_OLD_TOOL',
    ]);

    // 第一次改模型来源：只多出来源那一块
    const changed = await settings.updateModelSources(patchSource('default', { name: '网关' }));
    expect(changed.ok).toBe(true);
    const modelSources = settings.modelSources();
    expect(content()).toEqual({ ...written, modelSources });
    expect(settings.pluginValue('ACME_COUNT')).toBe(6);

    expect((await settings.update({ ACME_HOST: null, ACME_COUNT: null })).ok).toBe(true);
    expect(content()).toEqual({
      LUOLI_NAME: '小璃',
      LUOLI_MAX_STEPS: '90',
      plugins: {
        acme: { ACME_OLD: 'old-1', LUOLI_TOOL_OLD_TOOL: 'off' },
        beta: { BETA_RETIRED: { any: true } },
        gone: { GONE_KEY: 'k-1', GONE_LIMIT: 3, nested: { a: ['x'] } },
      },
      modelSources,
    });
  });

  it('修改时不收留着的键：照旧回不认识', async () => {
    const { settings } = load(file);
    const result = await settings.update({ ACME_OLD: 'x', GONE_KEY: 'y' });
    expect(result.ok ? [] : result.problems).toEqual([
      { name: 'ACME_OLD', problem: { code: 'unknown' } },
      { name: 'GONE_KEY', problem: { code: 'unknown' } },
    ]);
  });

  it('没装的插件的块名、块里没定义的键叫 __proto__ 时也是普通的键：打一行，写文件时原样写回，不丢', async () => {
    const odd = JSON.parse(
      '{"plugins": {"__proto__": {"OLD_KEY": "k-1"}, "acme": {"__proto__": "old-1"}}}',
    ) as Record<string, unknown>;
    const { settings, notices, text } = load(odd);
    expect([...notices, ...keptKeyNotices(settings.kept(), ['acme'])]).toEqual([
      '设置文件中保留了未安装插件 __proto__ 的 1 项设置',
      '设置文件中保留了插件 acme 未定义的 1 项设置',
    ]);

    expect((await settings.update({ ACME_COUNT: 6 })).ok).toBe(true);
    expect(text()).toBe(
      [
        '{',
        '  "plugins": {',
        '    "acme": {',
        '      "ACME_COUNT": "6",',
        '      "__proto__": "old-1"',
        '    },',
        '    "__proto__": {',
        '      "OLD_KEY": "k-1"',
        '    }',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
  });
});

describe('报错退出', () => {
  it('同一项最外层和块里都写了、写在别的插件的块里、核心服务的项写在块里：说明是哪一项、应写在哪一块', () => {
    expect(
      errorOf({
        ACME_HOST: 'a.example',
        LUOLI_TOOL_CREATE_TASK: 'off',
        plugins: {
          acme: { ACME_HOST: 'b.example', BETA_ID: 'id-1', LUOLI_MAX_STEPS: '80' },
          beta: { LUOLI_TOOL_ACME_TOOL: 'off', LUOLI_TOOL_CREATE_TASK: 'on' },
        },
      }),
    ).toMatch(
      new RegExp(
        [
          '^设置文件有误（.+）：',
          '- ACME_HOST 重复，须仅写在 plugins.acme 中',
          '- BETA_ID 不可写在 plugins.acme 中，须写在 plugins.beta 中',
          '- LUOLI_MAX_STEPS 不可写在 plugins.acme 中，须写在最外层',
          '- LUOLI_TOOL_ACME_TOOL 不可写在 plugins.beta 中，须写在 plugins.acme 中',
          '- LUOLI_TOOL_CREATE_TASK 不可写在 plugins.beta 中，须写在最外层$',
        ].join('\\n'),
      ),
    );
  });

  it('plugins 不是对象、某一块不是对象', () => {
    for (const plugins of ['x', ['acme'], null, 3]) {
      expect(errorOf({ plugins })).toMatch(/^设置文件有误（.+）：\n- plugins 须为一个 JSON 对象$/);
    }
    expect(errorOf({ plugins: { acme: 'x', gone: [1], beta: { BETA_ID: 'id-1' } } })).toMatch(
      /^设置文件有误（.+）：\n- plugins\.acme 须为一个 JSON 对象\n- plugins\.gone 须为一个 JSON 对象$/,
    );
  });

  it('块里的项照它所属的插件校验：值不合规、不是字符串、写了启动项照旧报错；报错里没有值', () => {
    const secret = 'acme-secret-9f8e7d6c5b4a';
    const error = errorOf({
      plugins: {
        acme: { ACME_COUNT: secret, ACME_HOST: 7, ACME_KEY_FILE: `/srv/${secret}.pem` },
        beta: { LUOLI_DB: '/srv/luoli.db' },
      },
    });
    expect(error).toMatch(
      new RegExp(
        [
          '^设置文件有误（.+）：',
          '- ACME_HOST 的值须为字符串',
          '- ACME_COUNT 须为 1 至 10 之间的整数',
          '- ACME_KEY_FILE 是启动项，不可写在设置文件中',
          '- LUOLI_DB 是启动项，不可写在设置文件中$',
        ].join('\\n'),
      ),
    );
    expect(error).not.toContain(secret);
  });

  it('最外层不认识的键照旧报错（没装的插件的项写在最外层也是）', () => {
    expect(errorOf({ LUOLI_MAX_STPES: '80', GONE_KEY: 'k-1' })).toMatch(
      /^设置文件有误（.+）：\n- 不认识的项 LUOLI_MAX_STPES\n- 不认识的项 GONE_KEY$/,
    );
    // 键是 __proto__ 时也是普通的键
    expect(errorOf(JSON.parse('{"__proto__": "x"}') as Record<string, unknown>)).toMatch(
      /^设置文件有误（.+）：\n- 不认识的项 __proto__$/,
    );
  });
});
