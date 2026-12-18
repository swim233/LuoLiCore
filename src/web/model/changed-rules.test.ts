import { describe, expect, it } from 'vitest';
import type { PromptItem, SettingItem, SettingValue } from '../../server/types';
import {
  changedRows,
  promptKey,
  restoredText,
  restoreProblemText,
  restoreTo,
  rowName,
  showValue,
  valueBefore,
} from './changed-rules';
import type { GroupMeta } from './changed-rules';
import { CHANGED_LAYOUT } from '../widgets/settings/schema';

/* 「在面板中修改过的项」的纯逻辑：列哪些项、值怎么写、「恢复为」怎么写、行的先后、密钥不显示值 */

const base = { group: 'reply', required: false } as const;
const item = (
  name: string,
  kind: 'text' | 'int' | 'switch' | 'ids' | 'words' | 'url',
  value: SettingValue | undefined,
  source: SettingItem['source'],
  fallback?: { source: 'env' | 'default'; value?: SettingValue },
) => ({ ...base, name, kind, value, source, ...(fallback ? { fallback } : {}) }) as SettingItem;
const secret = (
  name: string,
  set: boolean,
  source: SettingItem['source'],
  fallback?: { source: 'env' | 'default'; set: boolean },
) =>
  ({
    ...base,
    name,
    kind: 'secret',
    set,
    source,
    ...(fallback ? { fallback } : {}),
  }) as SettingItem;
const prompt = (id: string, modified: boolean, restorable = true) =>
  ({
    id,
    file: `prompts/${id}.md`,
    text: 'x',
    variables: { required: [], optional: [] },
    modified,
    restorable,
  }) as PromptItem;

const layout: GroupMeta[] = [
  { id: 'general', name: '通用', fields: [{ name: 'NAME', label: '助手名称' }] },
  {
    id: 'model',
    name: '模型',
    fields: [
      { name: 'KEY', label: 'API key' },
      { name: 'MODEL', label: '模型' },
    ],
  },
  { id: 'prompts', name: '提示词', fields: [], prompts: true },
  {
    id: 'reply',
    name: '回复',
    fields: [
      { name: 'STEPS', label: '最多步数', unit: '步' },
      { name: 'RICH', label: '富文本' },
    ],
  },
  { id: 'telegram', name: 'Telegram', fields: [{ name: 'CHATS', label: '允许的群' }] },
];
const names = (id: string) => `名称:${id}`;

describe('showValue', () => {
  it('数字带单位、开关写开关、列表用顿号、空的写空', () => {
    expect(showValue(80, '步')).toBe('80 步');
    expect(showValue(3)).toBe('3');
    expect(showValue(true)).toBe('开');
    expect(showValue(false)).toBe('关');
    expect(showValue(['a', 'b'])).toBe('a、b');
    expect(showValue([])).toBe('空');
    expect(showValue('')).toBe('空');
    expect(showValue(undefined)).toBe('空');
    expect(showValue('星河')).toBe('星河');
  });
});

describe('changedRows', () => {
  it('只列来历是设置文件的；次序照分组的先后、组里照界面上的先后；提示词排在它那一组的位置', () => {
    const items = Object.fromEntries(
      [
        item('STEPS', 'int', 80, 'file', { source: 'default', value: 50 }),
        item('RICH', 'switch', false, 'file', { source: 'env', value: true }),
        item('NAME', 'text', '星河', 'env'),
        item('MODEL', 'text', 'm2', 'file', { source: 'env', value: 'm1' }),
        item('CHATS', 'ids', ['1', '2'], 'file', { source: 'default', value: [] }),
      ].map((i) => [i.name, i]),
    );
    const rows = changedRows(layout, items, [prompt('a', true), prompt('b', false)], names);
    expect(rows.map((r) => [r.group, r.label])).toEqual([
      ['模型', '模型'],
      ['提示词', '名称:a'],
      ['回复', '最多步数'],
      ['回复', '富文本'],
      ['Telegram', '允许的群'],
    ]);
  });

  it('当前的值和恢复为：数字带单位、开关、列表、默认和 .env 的来历', () => {
    const items = Object.fromEntries(
      [
        item('STEPS', 'int', 80, 'file', { source: 'default', value: 50 }),
        item('RICH', 'switch', false, 'file', { source: 'env', value: true }),
        item('CHATS', 'ids', ['1', '2'], 'file', { source: 'default', value: [] }),
      ].map((i) => [i.name, i]),
    );
    const rows = changedRows(layout, items, [], names);
    expect(rows.map((r) => [r.now, r.to])).toEqual([
      ['80 步', '50 步（默认）'],
      ['关', '开（.env）'],
      ['1、2', '空（默认）'],
    ]);
  });

  it('恢复为没有值（必填的项，环境变量也没设）写未设置', () => {
    const items = { MODEL: item('MODEL', 'text', 'm2', 'file', { source: 'env' }) };
    expect(changedRows(layout, items, [], names)[0].to).toBe('未设置');
    // 接口没给 fallback 时也一样
    const none = { MODEL: item('MODEL', 'text', 'm2', 'file') };
    expect(changedRows(layout, none, [], names)[0].to).toBe('未设置');
  });

  it('密钥：当前写已替换（设置文件里是空的写已清除），恢复为写 .env 中的值，环境变量里也没有写未设置，不带任何值', () => {
    const replaced = { KEY: secret('KEY', true, 'file', { source: 'env', set: true }) };
    const cleared = { KEY: secret('KEY', false, 'file', { source: 'env', set: true }) };
    const bare = { KEY: secret('KEY', true, 'file', { source: 'default', set: false }) };
    const row = (items: Record<string, SettingItem>) => changedRows(layout, items, [], names)[0];
    expect(row(replaced)).toMatchObject({ now: '已替换', to: '.env 中的值', secret: true });
    expect(row(cleared)).toMatchObject({ now: '已清除', to: '.env 中的值' });
    expect(row(bare)).toMatchObject({ now: '已替换', to: '未设置' });
  });

  it('提示词：改过、能恢复的才列，当前写已修改，恢复为默认内容；人设（不能恢复）不列', () => {
    const rows = changedRows(
      layout,
      {},
      [prompt('persona', true, false), prompt('a', true), prompt('b', false), prompt('c', true)],
      names,
    );
    expect(rows.map((r) => [r.key, r.kind, r.id, r.now, r.to])).toEqual([
      [promptKey('a'), 'prompt', 'a', '已修改', '默认内容'],
      [promptKey('c'), 'prompt', 'c', '已修改', '默认内容'],
    ]);
  });

  it('提示词还没读到时只有设置的项；一项都没有时是空的', () => {
    const items = { STEPS: item('STEPS', 'int', 80, 'file', { source: 'default', value: 50 }) };
    expect(changedRows(layout, items, [], names)).toHaveLength(1);
    expect(changedRows(layout, {}, [], names)).toEqual([]);
  });
});

/* ---------- 插件的项（ADR-0023） ---------- */

const toolsLayout: GroupMeta[] = [
  ...layout,
  {
    id: 'tools',
    name: '工具与服务',
    fields: [{ name: 'MEMORY', label: '记忆' }],
    plugins: true,
  },
];
type Ctx = NonNullable<Parameters<typeof changedRows>[4]>;
const ctx: Ctx = {
  services: [{ name: 'svc', title: '和风天气' } as Ctx['services'][number]],
  tools: [
    { name: 'web_search', title: '在线搜索', enabled: true, installed: true, testable: true },
    { name: 'add_memory', title: '新增记忆', enabled: true, installed: true, testable: false },
  ],
  toolGroups: [
    { id: 'exa', title: '在线搜索', plugin: 'exa', tools: ['web_search'] },
    { id: 'fetch', title: '抓取网页', plugin: 'fetch', tools: ['fetch'] },
  ],
};
type Owner = NonNullable<SettingItem['owner']>;
const plug = (
  name: string,
  kind: 'text' | 'int' | 'switch',
  value: SettingValue | undefined,
  owner: Owner,
  extra: Partial<SettingItem> & { title: string },
  fallback?: { source: 'env' | 'default'; value?: SettingValue },
) =>
  ({
    group: 'tools',
    required: false,
    name,
    kind,
    value,
    source: 'file',
    owner,
    ...(fallback ? { fallback } : {}),
    ...extra,
  }) as SettingItem;
const plugSecret = (
  name: string,
  set: boolean,
  owner: Owner,
  extra: Partial<SettingItem> & { title: string },
  fallback?: { source: 'env' | 'default'; set: boolean },
) =>
  ({
    group: 'tools',
    required: false,
    name,
    kind: 'secret',
    set,
    source: 'file',
    owner,
    ...(fallback ? { fallback } : {}),
    ...extra,
  }) as SettingItem;
const svcOwner = (role: 'credential' | 'enabled' | 'max-requests' | 'min-interval'): Owner => ({
  plugin: 'qweather',
  service: 'svc',
  role,
});
const pluginItems = (): SettingItem[] => [
  plug(
    'HOST',
    'text',
    'a.example.invalid',
    svcOwner('credential'),
    { title: '主机名' },
    {
      source: 'env',
      value: 'b.example.invalid',
    },
  ),
  plugSecret(
    'PK',
    true,
    svcOwner('credential'),
    { title: '私钥' },
    { source: 'default', set: false },
  ),
  plug(
    'SVC_ENABLED',
    'switch',
    false,
    svcOwner('enabled'),
    { title: '启用' },
    {
      source: 'default',
      value: true,
    },
  ),
  plug(
    'SVC_MAX',
    'int',
    800,
    svcOwner('max-requests'),
    { title: '每日请求上限', unit: '次' },
    {
      source: 'default',
      value: 1500,
    },
  ),
  plug(
    'SVC_MIN',
    'int',
    10,
    svcOwner('min-interval'),
    { title: '监听最短间隔', unit: '分钟' },
    {
      source: 'default',
      value: 5,
    },
  ),
  plugSecret(
    'EXA_KEY',
    false,
    { plugin: 'exa', role: 'credential' },
    { title: 'API key' },
    {
      source: 'env',
      set: true,
    },
  ),
  plug(
    'FETCH_MAX',
    'int',
    30000,
    { plugin: 'fetch', role: 'setting' },
    {
      title: '单次返回的字数上限',
      unit: '字符',
    },
    { source: 'default', value: 20000 },
  ),
  plug(
    'LUOLI_TOOL_WEB_SEARCH',
    'switch',
    false,
    { role: 'tool', tool: 'web_search', plugin: 'exa' },
    {
      title: '在线搜索',
    },
    { source: 'default', value: true },
  ),
];

describe('changedRows：插件的项', () => {
  const all = (extra: SettingItem[] = []) =>
    Object.fromEntries(
      [
        item('MEMORY', 'switch', false, 'file', { source: 'default', value: true }),
        ...pluginItems(),
        ...extra,
      ].map((i) => [i.name, i]),
    );
  const rows = (items: Record<string, SettingItem>) =>
    changedRows(toolsLayout, items, [], names, ctx);

  it('排在「工具与服务」那一组里：记忆的总开关后面，照接口 items 的次序；分组名写属于谁，名称写这一项的名称', () => {
    const r = rows(all());
    expect(r.map((x) => [x.key, x.group, x.label])).toEqual([
      ['MEMORY', '工具与服务', '记忆'],
      ['HOST', '和风天气', '主机名'],
      ['PK', '和风天气', '私钥'],
      ['SVC_ENABLED', '和风天气', '启用'],
      ['SVC_MAX', '和风天气', '每日请求上限'],
      ['SVC_MIN', '和风天气', '监听最短间隔'],
      ['EXA_KEY', '在线搜索', 'API key'],
      ['FETCH_MAX', '抓取网页', '单次返回的字数上限'],
      ['LUOLI_TOOL_WEB_SEARCH', '工具', '在线搜索'],
    ]);
  });

  it('恢复成功的提示、钮的读屏名：插件的项带归属（「已恢复：和风天气 启用」），原有的项和提示词只写名称', () => {
    const r = rows(all());
    const by = Object.fromEntries(r.map((x) => [x.key, x]));
    expect(restoredText(by.SVC_ENABLED)).toBe('已恢复：和风天气 启用');
    expect(restoredText(by.EXA_KEY)).toBe('已恢复：在线搜索 API key');
    expect(restoredText(by.LUOLI_TOOL_WEB_SEARCH)).toBe('已恢复：工具 在线搜索');
    expect(rowName(by.FETCH_MAX)).toBe('抓取网页 单次返回的字数上限');
    // 原有的 28 项（记忆也是）、提示词：照旧
    expect(by.MEMORY.plugin).toBeUndefined();
    expect(restoredText(by.MEMORY)).toBe('已恢复：记忆');
    const own = changedRows(
      layout,
      { STEPS: item('STEPS', 'int', 80, 'file', { source: 'default', value: 50 }) },
      [prompt('summary', true)],
      names,
    );
    expect(own.map(restoredText)).toEqual(['已恢复：名称:summary', '已恢复：最多步数']);
    // 插件的项都带这个标记
    expect(r.filter((x) => x.plugin).length).toBe(8);
  });

  it('排在 Telegram 的项后面（左边分组的先后）', () => {
    const r = rows(all([item('CHATS', 'ids', ['1'], 'file', { source: 'default', value: [] })]));
    expect(r.map((x) => x.key).slice(-9)).toEqual([
      'MEMORY',
      'HOST',
      'PK',
      'SVC_ENABLED',
      'SVC_MAX',
      'SVC_MIN',
      'EXA_KEY',
      'FETCH_MAX',
      'LUOLI_TOOL_WEB_SEARCH',
    ]);
    expect(r.findIndex((x) => x.key === 'CHATS')).toBeLessThan(
      r.findIndex((x) => x.key === 'MEMORY'),
    );
  });

  it('当前的值、恢复为：数字带接口给的单位，开关写开关，默认和 .env 的来历', () => {
    const byKey = Object.fromEntries(rows(all()).map((x) => [x.key, x]));
    expect(byKey.HOST).toMatchObject({ now: 'a.example.invalid', to: 'b.example.invalid（.env）' });
    expect(byKey.SVC_ENABLED).toMatchObject({ now: '关', to: '开（默认）' });
    expect(byKey.SVC_MAX).toMatchObject({ now: '800 次', to: '1500 次（默认）' });
    expect(byKey.SVC_MIN).toMatchObject({ now: '10 分钟', to: '5 分钟（默认）' });
    expect(byKey.FETCH_MAX).toMatchObject({ now: '30000 字符', to: '20000 字符（默认）' });
    expect(byKey.LUOLI_TOOL_WEB_SEARCH).toMatchObject({ now: '关', to: '开（默认）' });
  });

  it('密钥：只写已替换、已清除，恢复为 .env 中的值或未设置，不带任何值', () => {
    const byKey = Object.fromEntries(rows(all()).map((x) => [x.key, x]));
    expect(byKey.PK).toMatchObject({ now: '已替换', to: '未设置', secret: true });
    expect(byKey.EXA_KEY).toMatchObject({ now: '已清除', to: '.env 中的值', secret: true });
  });

  it('来历不是设置文件的不列；核心服务原有的项（没有 owner）只由 layout 列', () => {
    const items = all();
    items.HOST = { ...items.HOST, source: 'env' } as SettingItem;
    items.SVC_ENABLED = { ...items.SVC_ENABLED, source: 'default' } as SettingItem;
    const keys = rows(items).map((x) => x.key);
    expect(keys).not.toContain('HOST');
    expect(keys).not.toContain('SVC_ENABLED');
    // 原有的项来历是设置文件但不在 layout 里：不列（owner 是 undefined，不当插件的项）
    const stray = rows({ ...items, STRAY: item('STRAY', 'text', 'x', 'file') });
    expect(stray.map((x) => x.key)).not.toContain('STRAY');
  });

  it('认不出的服务、插件：写服务名、插件名；工具的开关认不出工具时写项自己的名称', () => {
    const lonely = Object.fromEntries(
      [
        plug(
          'A',
          'text',
          'x',
          { plugin: 'p', service: 'gone', role: 'credential' },
          { title: '名称' },
        ),
        plug('B', 'text', 'x', { plugin: 'solo', role: 'setting' }, { title: '参数' }),
        plug('C', 'switch', false, { role: 'tool', tool: 'ghost' }, { title: '幽灵' }),
      ].map((i) => [i.name, i]),
    );
    expect(rows(lonely).map((x) => [x.group, x.label])).toEqual([
      ['gone', '名称'],
      ['solo', '参数'],
      ['工具', '幽灵'],
    ]);
  });

  it('没给插件的上下文时只列 layout 里的项（原有的调用方式不变）', () => {
    const r = changedRows(toolsLayout, all(), [], names);
    expect(r.map((x) => x.key)).toEqual(['MEMORY']);
  });
});

describe('切段时整理记忆（ADR-0026）：记忆那一组的设置项', () => {
  const curate = item('LUOLI_MEMORY_CURATE', 'switch', false, 'file', {
    source: 'default',
    value: true,
  });
  const memory = item('LUOLI_MEMORY', 'switch', false, 'file', { source: 'default', value: true });

  it('排在「工具与服务 记忆」后面、插件的项前面，「项」那一栏写「记忆 切段时整理记忆」', () => {
    const items = { [memory.name]: memory, [curate.name]: curate };
    const r = changedRows(CHANGED_LAYOUT, items, [], names);
    expect(r.map((x) => [x.key, x.group, x.label])).toEqual([
      ['LUOLI_MEMORY', '工具与服务', '记忆'],
      ['LUOLI_MEMORY_CURATE', '记忆', '切段时整理记忆'],
    ]);
    expect(r[1]).toMatchObject({ now: '关', to: '开（默认）', secret: false });
    // 恢复成功的提示写名称（不带归属：名称自己分得清）
    expect(restoredText(r[1])).toBe('已恢复：切段时整理记忆');
  });

  it('来历不是设置文件时不列；「回复」组里没有这一项', () => {
    const r = changedRows(
      CHANGED_LAYOUT,
      { [curate.name]: { ...curate, source: 'default' } },
      [],
      names,
    );
    expect(r).toEqual([]);
    const reply = CHANGED_LAYOUT.find((g) => g.id === 'reply');
    expect(reply?.fields.map((f) => f.name)).not.toContain('LUOLI_MEMORY_CURATE');
    expect(reply?.fields.map((f) => f.name)).not.toContain('LUOLI_MEMORY');
  });

  it('排在插件的项前面', () => {
    const items = Object.fromEntries([memory, curate, ...pluginItems()].map((i) => [i.name, i]));
    const keys = changedRows(CHANGED_LAYOUT, items, [], names, ctx).map((x) => x.key);
    expect(keys.slice(0, 3)).toEqual(['LUOLI_MEMORY', 'LUOLI_MEMORY_CURATE', 'HOST']);
  });

  it('定期合并久远的记忆：列在切段时整理记忆后面，「项」那一栏写「记忆 定期合并久远的记忆」，「回复」里没有这一项', () => {
    const merge = item('LUOLI_MEMORY_MERGE', 'switch', false, 'file', {
      source: 'default',
      value: true,
    });
    const items = Object.fromEntries([memory, merge, curate].map((i) => [i.name, i]));
    const r = changedRows(CHANGED_LAYOUT, items, [], names);
    expect(r.map((x) => [x.key, x.group, x.label])).toEqual([
      ['LUOLI_MEMORY', '工具与服务', '记忆'],
      ['LUOLI_MEMORY_CURATE', '记忆', '切段时整理记忆'],
      ['LUOLI_MEMORY_MERGE', '记忆', '定期合并久远的记忆'],
    ]);
    expect(r[2]).toMatchObject({ now: '关', to: '开（默认）', secret: false });
    expect(restoredText(r[2])).toBe('已恢复：定期合并久远的记忆');
    const reply = CHANGED_LAYOUT.find((g) => g.id === 'reply');
    expect(reply?.fields.map((f) => f.name)).not.toContain('LUOLI_MEMORY_MERGE');
  });
});

describe('图像描述生成：「工具与服务」里这一组的总开关，Files API 两项在「模型」里', () => {
  const captions = item('LUOLI_IMAGE_CAPTIONS', 'switch', false, 'file', {
    source: 'default',
    value: true,
  });
  const memory = item('LUOLI_MEMORY', 'switch', false, 'file', { source: 'default', value: true });
  const curate = item('LUOLI_MEMORY_CURATE', 'switch', false, 'file', {
    source: 'default',
    value: true,
  });
  const filesApi = item('LUOLI_FILES_API', 'switch', true, 'file', {
    source: 'default',
    value: false,
  });
  const days = item('LUOLI_FILES_API_DAYS', 'int', 30, 'file', { source: 'default', value: 7 });

  it('总开关列在「工具与服务」下，排在记忆的几项后面；「回复」里没有它', () => {
    const items = Object.fromEntries([captions, memory, curate].map((i) => [i.name, i]));
    const r = changedRows(CHANGED_LAYOUT, items, [], names);
    expect(r.map((x) => [x.key, x.group, x.label])).toEqual([
      ['LUOLI_MEMORY', '工具与服务', '记忆'],
      ['LUOLI_MEMORY_CURATE', '记忆', '切段时整理记忆'],
      ['LUOLI_IMAGE_CAPTIONS', '工具与服务', '图像描述生成'],
    ]);
    expect(r[2]).toMatchObject({ now: '关', to: '开（默认）', secret: false });
    const reply = CHANGED_LAYOUT.find((x) => x.id === 'reply');
    expect(reply?.fields.map((f) => f.name)).not.toContain('LUOLI_IMAGE_CAPTIONS');
  });

  it('Files API 两项列在「模型」下，带单位', () => {
    const items = Object.fromEntries([filesApi, days].map((i) => [i.name, i]));
    const r = changedRows(CHANGED_LAYOUT, items, [], names);
    expect(r.map((x) => [x.key, x.group, x.label, x.now, x.to])).toEqual([
      ['LUOLI_FILES_API', '模型', '通过 Files API 发送图片', '开', '关（默认）'],
      ['LUOLI_FILES_API_DAYS', '模型', 'Files API 文件保留时间', '30 天', '7 天（默认）'],
    ]);
  });
});

describe('restoreTo：由文件给出的密钥', () => {
  it('没有 .env 的值时，指向文件的环境变量设了就写「{变量名} 指向的文件」；.env 里有值时仍写 .env 中的值', () => {
    const file = { env: 'PK_FILE', set: true };
    const withFile = (set: boolean, fallbackSet?: boolean) =>
      plugSecret(
        'PK',
        true,
        svcOwner('credential'),
        { title: '私钥', file: { ...file, set } },
        fallbackSet === undefined ? undefined : { source: 'env', set: fallbackSet },
      );
    expect(restoreTo(withFile(true))).toBe('PK_FILE 指向的文件');
    expect(restoreTo(withFile(true, false))).toBe('PK_FILE 指向的文件');
    expect(restoreTo(withFile(true, true))).toBe('.env 中的值');
    expect(restoreTo(withFile(false))).toBe('未设置');
  });
});

describe('valueBefore', () => {
  it('撤销存回去的值：数组复制一份，密钥、没有值的没有', () => {
    const list = item('CHATS', 'ids', ['1'], 'file');
    const before = valueBefore(list);
    expect(before).toEqual(['1']);
    expect(before).not.toBe((list as { value: string[] }).value);
    expect(valueBefore(item('STEPS', 'int', 80, 'file'))).toBe(80);
    expect(valueBefore(item('RICH', 'switch', false, 'file'))).toBe(false);
    expect(valueBefore(secret('KEY', true, 'file'))).toBeUndefined();
    expect(valueBefore(undefined)).toBeUndefined();
  });
});

describe('restoreProblemText', () => {
  it('核心服务没收：未恢复 + 它说的那一句', () => {
    expect(restoreProblemText({ code: 'rejected', detail: '须填写' })).toBe('未恢复：须填写');
  });
  it('没响应（以及没带原因的）：未恢复：核心服务未响应', () => {
    expect(restoreProblemText({ code: 'failed' })).toBe('未恢复：核心服务未响应');
    expect(restoreProblemText({ code: 'rejected' })).toBe('未恢复：核心服务未响应');
  });
});
