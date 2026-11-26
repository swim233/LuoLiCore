import { describe, expect, it } from 'vitest';
import type { PromptItem, SettingItem, SettingValue } from '../../server/types';
import {
  draftsText,
  entrySub,
  entryTarget,
  groupSummary,
  thumbText,
  unreadText,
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
    { name: 'fetch', installed: true },
    { name: 'x', installed: false, missing: ['K'] },
    { name: 'create_task', installed: true },
  ],
  services: [
    {
      name: 's',
      title: 'S',
      summary: '',
      plugin: 'p',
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
    expect(groupSummary('tools', d)).toBe('2 个工具 · 1 个服务');
    expect(groupSummary('about', d)).toBe('已运行 3 天 4 小时');
    expect(groupSummary('about', data({ now: 3 * 24 * 3_600_000 }))).toBe('已运行 3 天');
    expect(groupSummary('appearance', d)).toBeUndefined();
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
