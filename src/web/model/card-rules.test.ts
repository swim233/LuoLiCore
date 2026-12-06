import { describe, expect, it } from 'vitest';
import type { PromptItem, SettingItem, SettingValue } from '../../server/types';
import {
  chatsText,
  draftsText,
  entrySub,
  entryTarget,
  groupSummary,
  heroOf,
  thumbText,
  toolsSummary,
  unreadText,
  uptimeLine,
  usersText,
  wakeText,
} from './card-rules';
import type { CardData } from './card-rules';

/* 桌面卡片和胶囊上的字：各分组的摘要、最上面入口的小字、有草稿时的字、没读到时的字、点入口进哪个分组 */

const it1 = (name: string, kind: 'text' | 'int' | 'switch' | 'ids', value: SettingValue) =>
  ({ name, group: 'general', kind, source: 'env', required: false, value }) as SettingItem;
const items = (extra: SettingItem[] = []): Record<string, SettingItem> =>
  Object.fromEntries(
    [
      it1('LUOLI_NAME', 'text', '洛璃'),
      it1('LUOLI_REQUEST_LOG', 'switch', true),
      it1('LUOLI_REQUEST_LOG_DAYS', 'int', 30),
      it1('LUOLI_MODEL', 'text', 'demo-chat'),
      it1('LUOLI_MAX_STEPS', 'int', 80),
      it1('LUOLI_REPLY_TIMEOUT', 'int', 600),
      it1('LUOLI_TELEGRAM_CHATS', 'ids', ['1', '2', '3']),
      it1('LUOLI_TELEGRAM_USERS', 'ids', ['7']),
      ...extra,
    ].map((i) => [i.name, i]),
  );
const prompt = (id: string) => ({ id }) as PromptItem;
const data = (over: Partial<CardData> = {}): CardData => ({
  items: items(),
  prompts: [prompt('persona'), prompt('a'), prompt('b')],
  promptsReady: true,
  tools: [
    { name: 'fetch', title: 'fetch', enabled: true, installed: true, testable: false },
    { name: 'x', title: 'x', enabled: true, installed: false, missing: ['K'], testable: false },
    { name: 'create_task', title: 'create_task', enabled: true, installed: true, testable: false },
  ],
  toolGroups: [
    { id: 'fetch', title: '抓取网页', plugin: 'fetch', tools: ['fetch'] },
    { id: 'tasks', title: '任务', tools: ['create_task'] },
    { id: 'memory', title: '记忆', tools: ['add_memory'], master: 'LUOLI_MEMORY' },
  ],
  services: [
    {
      name: 's',
      title: 'S',
      summary: '',
      plugin: 'p',
      enabled: true,
      testable: false,
      installed: true,
      endpoints: 1,
      minIntervalSeconds: 60,
      env: [],
    },
    {
      name: 't',
      title: 'T',
      summary: '',
      plugin: 'p',
      enabled: true,
      testable: false,
      installed: false,
      endpoints: 1,
      minIntervalSeconds: 60,
      env: [],
    },
  ],
  startedAt: 0,
  now: (3 * 24 + 4) * 3_600_000,
  down: false,
  ...over,
});

describe('groupSummary', () => {
  it('各分组一行摘要', () => {
    const d = data();
    expect(groupSummary('general', d)).toBe('洛璃 · 请求记录保留 30 天');
    expect(groupSummary('model', d)).toBe('demo-chat');
    expect(groupSummary('prompts', d)).toBe('人设 · 2 个内置提示词');
    expect(groupSummary('reply', d)).toBe('最多 80 步 · 600 秒');
    expect(groupSummary('telegram', d)).toBe('3 个群 · 1 位用户');
    expect(groupSummary('tools', d)).toBe('2 个工具 · 1 / 2 个服务');
    expect(groupSummary('about', d)).toBe('已运行 3 天 4 小时');
    expect(groupSummary('about', data({ now: 3 * 24 * 3_600_000 }))).toBe('已运行 3 天');
    expect(groupSummary('appearance', d)).toBeUndefined();
  });
  describe('工具与服务', () => {
    const sw = (name: string, tool: string, value: boolean) =>
      ({
        name,
        group: 'tools',
        kind: 'switch',
        source: 'default',
        required: false,
        value,
        owner: { role: 'tool', tool },
      }) as SettingItem;
    const services = (installed: boolean[]) =>
      data().services.map((s, i) => ({
        ...s,
        installed: installed[i],
        enabled: installed[i],
      }));

    it('数的是装上的工具、装上的服务；服务都装上时只写个数', () => {
      expect(toolsSummary(data({ services: services([true, true]) }))).toBe('2 个工具 · 2 个服务');
    });
    it('有服务没安装（缺凭据、停用）：「m / 总数 个服务」', () => {
      expect(toolsSummary(data({ services: services([true, false]) }))).toBe(
        '2 个工具 · 1 / 2 个服务',
      );
      expect(toolsSummary(data({ services: services([false, false]) }))).toBe(
        '2 个工具 · 0 / 2 个服务',
      );
    });
    it('一个服务都没有声明：「0 个服务」', () => {
      expect(toolsSummary(data({ services: [] }))).toBe('2 个工具 · 0 个服务');
    });
    it('装着的工具里有开关关着的：后面接「 · k 个已关闭」；看设置里的开关，没有开关项时看工具行上的', () => {
      const d = data({
        services: services([true, true]),
        items: items([sw('LUOLI_TOOL_FETCH', 'fetch', false)]),
      });
      expect(toolsSummary(d)).toBe('2 个工具 · 2 个服务 · 1 个已关闭');
      const none = data({
        services: services([true, true]),
        tools: data().tools.map((t) => (t.name === 'create_task' ? { ...t, enabled: false } : t)),
      });
      expect(toolsSummary(none)).toBe('2 个工具 · 2 个服务 · 1 个已关闭');
    });
    it('没装上的工具不算已关闭；有总开关的组（记忆）总开关关着时组里装着的工具算已关闭', () => {
      const off = data({
        services: services([true, true]),
        items: items([sw('LUOLI_TOOL_X', 'x', false)]),
      });
      expect(toolsSummary(off)).toBe('2 个工具 · 2 个服务');
      const memory = data({
        services: services([true, true]),
        tools: [
          ...data().tools,
          {
            name: 'add_memory',
            title: 'add_memory',
            enabled: true,
            installed: true,
            testable: false,
          },
        ],
        items: items([it1('LUOLI_MEMORY', 'switch', false)]),
      });
      expect(toolsSummary(memory)).toBe('3 个工具 · 2 个服务 · 1 个已关闭');
    });
  });
  it('通用：请求记录永久保留、已关闭', () => {
    expect(
      groupSummary('general', data({ items: items([it1('LUOLI_REQUEST_LOG_DAYS', 'int', 0)]) })),
    ).toBe('洛璃 · 请求记录永久保留');
    expect(
      groupSummary('general', data({ items: items([it1('LUOLI_REQUEST_LOG', 'switch', false)]) })),
    ).toBe('洛璃 · 请求记录已关闭');
  });
  it('读不到数据时没有摘要：设置没读到、提示词没读到、还不知道启动时间', () => {
    expect(groupSummary('model', data({ items: {} }))).toBeUndefined();
    expect(groupSummary('reply', data({ items: {} }))).toBeUndefined();
    expect(groupSummary('prompts', data({ promptsReady: false }))).toBeUndefined();
    expect(groupSummary('about', data({ startedAt: null }))).toBeUndefined();
  });
  it('连接中断时，「运行信息」的摘要写连接中断，不写时长；其余分组照旧', () => {
    expect(groupSummary('about', data({ down: true }))).toBe('连接中断');
    expect(groupSummary('about', data({ down: true, startedAt: null }))).toBe('连接中断');
    expect(groupSummary('model', data({ down: true }))).toBe('demo-chat');
  });
});

describe('入口和胶囊', () => {
  it('入口小字：平时写模型和白名单的数，有草稿时写草稿数', () => {
    expect(entrySub(data(), 0)).toBe('模型 demo-chat · 3 个群 · 1 位用户');
    expect(entrySub(data(), 2)).toBe('2 项修改尚未保存');
    expect(entrySub(data({ items: {} }), 0)).toBeUndefined();
  });
  it('胶囊：平时写模型，有草稿时写草稿数', () => {
    expect(thumbText(data(), 0)).toBe('模型 demo-chat');
    expect(thumbText(data(), 3)).toBe('3 项修改尚未保存');
    expect(thumbText(data({ items: {} }), 0)).toBeUndefined();
    expect(draftsText(1)).toBe('1 项修改尚未保存');
  });
  it('设置没读到时：连不上写连接中断，读取失败，加载中；读到了没有', () => {
    expect(unreadText('ready', false)).toBeNull();
    expect(unreadText('ready', true)).toBeNull();
    expect(unreadText('loading', false)).toBe('加载中…');
    expect(unreadText('error', false)).toBe('设置读取失败');
    expect(unreadText('loading', true)).toBe('与核心服务的连接中断');
    expect(unreadText('error', true)).toBe('与核心服务的连接中断');
  });
});

describe('entryTarget', () => {
  const order = ['general', 'model', 'prompts', 'reply'];
  it('有草稿进有草稿的第一个分组', () => {
    expect(entryTarget(order, { prompts: 1, model: 0 }, 'reply')).toBe('prompts');
    expect(entryTarget(order, { model: 2, prompts: 1 }, undefined)).toBe('model');
  });
  it('没有草稿进上次看的分组；上次看的是外观或没看过进模型', () => {
    expect(entryTarget(order, {}, 'reply')).toBe('reply');
    expect(entryTarget(order, {}, 'tools')).toBe('tools');
    expect(entryTarget(order, {}, 'appearance')).toBe('model');
    expect(entryTarget(order, {}, undefined)).toBe('model');
  });
});

describe('桌面卡片的主视觉', () => {
  const wake = it1('LUOLI_WAKE_WORDS', 'text', ['nori', '洛璃']);
  const d = () => data({ items: items([wake]) });
  it('小标签的写法和分组入口摘要里的一样', () => {
    expect(chatsText(3)).toBe('3 个群');
    expect(usersText(2)).toBe('2 位用户');
    expect(groupSummary('telegram', d())).toBe(`${chatsText(3)} · ${usersText(1)}`);
    expect(wakeText(['nori', '洛璃'])).toBe('唤醒词 nori、洛璃');
  });
  it('小形态：模型名、群数、用户数；大形态再加唤醒词', () => {
    expect(heroOf(d(), null, 0, true)).toEqual({
      model: 'demo-chat',
      note: false,
      chips: ['3 个群', '1 位用户'],
    });
    expect(heroOf(d(), null, 0, false).chips).toEqual(['3 个群', '1 位用户', '唤醒词 nori、洛璃']);
  });
  it('有草稿：小形态整排换成草稿数，大形态照旧', () => {
    expect(heroOf(d(), null, 2, true).chips).toEqual(['2 项修改尚未保存']);
    expect(heroOf(d(), null, 2, false).chips).toHaveLength(3);
  });
  it('设置没读到：模型名的位置写那一句，没有小标签', () => {
    for (const load of ['loading', 'error'] as const) {
      const text = unreadText(load, false)!;
      expect(heroOf(null, text, 0, true)).toEqual({ model: text, note: true, chips: [] });
      expect(heroOf(null, text, 3, false).chips).toEqual([]);
    }
    // 连不上核心服务时也是：写「与核心服务的连接中断」
    const down = unreadText('loading', true)!;
    expect(heroOf(null, down, 0, true)).toEqual({ model: down, note: true, chips: [] });
  });
  it('设置里没有的项对应的小标签不出：没有唤醒词、没有白名单', () => {
    expect(heroOf(data(), null, 0, false).chips).toEqual(['3 个群', '1 位用户']);
    const bare = data({ items: { LUOLI_MODEL: it1('LUOLI_MODEL', 'text', 'm') } });
    expect(heroOf(bare, null, 0, false)).toEqual({ model: 'm', note: false, chips: [] });
  });
  it('唤醒词是空的不出小标签', () => {
    const e = data({ items: items([it1('LUOLI_WAKE_WORDS', 'text', [])]) });
    expect(heroOf(e, null, 0, false).chips).toEqual(['3 个群', '1 位用户']);
  });
  it('左下角的运行时长：核心服务 · 已运行…；连接中断；不知道启动时间时没有', () => {
    const now = 1_700_000_000_000;
    expect(uptimeLine(data({ startedAt: now - 3 * 86_400_000 - 2 * 3_600_000, now }))).toBe(
      '核心服务 · 已运行 3 天 2 小时',
    );
    expect(uptimeLine(data({ down: true }))).toBe('核心服务 · 连接中断');
    expect(uptimeLine(data({ startedAt: null }))).toBeUndefined();
    expect(uptimeLine(null)).toBeUndefined();
  });
});
