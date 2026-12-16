import { describe, expect, it } from 'vitest';
import type { SettingItem, StartupItem } from '../../server/types';
import {
  AP,
  entryTarget,
  sameSel,
  selGone,
  selKey,
  selReady,
  toggleSel,
  viewGroupState,
} from './settings-nav-rules';
import type { NavState, SelContext } from './settings-nav-rules';

/* 全屏设置里选中状态的规则：换分组清掉、再点一次已选中的关右栏、选中的项不在了 */

const item = (name: string): SettingItem =>
  ({ name, group: 'reply', source: 'env', required: false, kind: 'int', value: 1 }) as SettingItem;

const ctx = (over: Partial<SelContext> = {}): SelContext => ({
  settingsReady: true,
  items: { LUOLI_MAX_STEPS: item('LUOLI_MAX_STEPS'), LUOLI_WAKE_WORDS: item('LUOLI_WAKE_WORDS') },
  startup: [{ name: 'LUOLI_TELEGRAM_TOKEN', secret: true, set: true }] as StartupItem[],
  promptsReady: true,
  promptIds: ['persona', 'summary'],
  toolGroups: ['fetch', 'memory'],
  services: ['qweather'],
  plugins: ['repo/fetch', 'data/demo'],
  keptCount: 2,
  appearanceKeys: ['motion', 'fps'],
  ...over,
});

describe('换分组', () => {
  const state: NavState = { group: 'reply', sel: { t: 'about', name: 'LUOLI_MAX_STEPS' } };

  it('换了分组：选中的清掉', () => {
    expect(viewGroupState(state, 'telegram')).toEqual({ group: 'telegram', sel: null });
  });

  it('没看过分组时第一次看：也是清掉（本来就没有）', () => {
    expect(viewGroupState({ group: undefined, sel: null }, 'model')).toEqual({
      group: 'model',
      sel: null,
    });
  });

  it('还是同一个分组（关掉全屏再从卡片进来）：选中的留着', () => {
    expect(viewGroupState(state, 'reply')).toBe(state);
  });
});

describe('点名称', () => {
  const a = { t: 'about', name: 'LUOLI_MAX_STEPS' } as const;
  const b = { t: 'about', name: 'LUOLI_REPLY_TIMEOUT' } as const;

  it('没选中时：选中它；选着别的：换成它；再点选中的：关掉', () => {
    expect(toggleSel(null, a)).toEqual(a);
    expect(toggleSel(a, b)).toEqual(b);
    expect(toggleSel(a, { ...a })).toBeNull();
  });

  it('同名但种类不同的不算同一项', () => {
    expect(sameSel({ t: 'about', name: 'X' }, { t: 'tg', name: 'X' })).toBe(false);
    expect(sameSel({ t: 'prompt', id: 'x' }, { t: 'prompt', id: 'x' })).toBe(true);
    expect(sameSel(null, null)).toBe(true);
    expect(sameSel(null, a)).toBe(false);
  });

  it('选中项的标记各不相同（关掉右栏以后靠它找回那一行）', () => {
    const keys = [
      selKey({ t: 'about', name: 'A' }),
      selKey({ t: 'tg', name: 'A' }),
      selKey({ t: 'prompt', id: 'A' }),
      selKey({ t: 'tool', id: 'A' }),
      selKey({ t: 'service', name: 'A' }),
      selKey({ t: 'plugin', id: 'A' }),
      selKey({ t: 'kept' }),
    ];
    expect(new Set(keys).size).toBe(7);
  });
});

describe('选中的项不在了', () => {
  it('设置里有的、启动项里有的（Bot token）：在', () => {
    expect(selGone({ t: 'about', name: 'LUOLI_MAX_STEPS' }, ctx())).toBe(false);
    expect(selGone({ t: 'tg', name: 'LUOLI_WAKE_WORDS' }, ctx())).toBe(false);
    expect(selGone({ t: 'about', name: 'LUOLI_TELEGRAM_TOKEN' }, ctx())).toBe(false);
  });

  it('核心服务没给这一项：不在', () => {
    expect(selGone({ t: 'about', name: 'LUOLI_GONE' }, ctx())).toBe(true);
    expect(selGone({ t: 'tg', name: 'LUOLI_GONE' }, ctx())).toBe(true);
  });

  it('提示词的 id 没了：不在；有的在', () => {
    expect(selGone({ t: 'prompt', id: 'summary' }, ctx())).toBe(false);
    expect(selGone({ t: 'prompt', id: 'gone' }, ctx())).toBe(true);
  });

  it('一组工具、一个服务：接口的 toolGroups、services 里没有就不在了', () => {
    expect(selGone({ t: 'tool', id: 'fetch' }, ctx())).toBe(false);
    expect(selGone({ t: 'tool', id: 'gone' }, ctx())).toBe(true);
    expect(selGone({ t: 'service', name: 'qweather' }, ctx())).toBe(false);
    expect(selGone({ t: 'service', name: 'gone' }, ctx())).toBe(true);
    const waiting = ctx({ settingsReady: false, toolGroups: [], services: [] });
    expect(selGone({ t: 'tool', id: 'fetch' }, waiting)).toBe(false);
    expect(selGone({ t: 'service', name: 'qweather' }, waiting)).toBe(false);
  });

  it('一个插件、留着的设置：插件清单里没有、留着的一处都没有了就不在了', () => {
    expect(selGone({ t: 'plugin', id: 'repo/fetch' }, ctx())).toBe(false);
    expect(selGone({ t: 'plugin', id: 'data/gone' }, ctx())).toBe(true);
    expect(selGone({ t: 'kept' }, ctx())).toBe(false);
    expect(selGone({ t: 'kept' }, ctx({ keptCount: 0 }))).toBe(true);
    const waiting = ctx({ settingsReady: false, plugins: [], keptCount: 0 });
    expect(selGone({ t: 'plugin', id: 'repo/fetch' }, waiting)).toBe(false);
    expect(selGone({ t: 'kept' }, waiting)).toBe(false);
    expect(
      selReady({ t: 'plugin', id: 'repo/fetch' }, { settingsReady: false, promptsReady: true }),
    ).toBe(false);
  });

  it('「外观」的项看浏览器里有没有这个键', () => {
    expect(selGone({ t: 'about', name: AP + 'fps' }, ctx())).toBe(false);
    expect(selGone({ t: 'about', name: AP + 'hover' }, ctx())).toBe(true);
  });

  it('设置、提示词还没读到（重连、刚打开）时不能说不在了', () => {
    const waiting = ctx({
      settingsReady: false,
      items: {},
      startup: [],
      promptsReady: false,
      promptIds: [],
    });
    expect(selGone({ t: 'about', name: 'LUOLI_MAX_STEPS' }, waiting)).toBe(false);
    expect(selGone({ t: 'tg', name: 'LUOLI_WAKE_WORDS' }, waiting)).toBe(false);
    expect(selGone({ t: 'prompt', id: 'summary' }, waiting)).toBe(false);
  });
});

describe('右栏能不能显示', () => {
  it('提示词看提示词读到没有，设置里的项看设置读到没有，「外观」的项不看', () => {
    const both = { settingsReady: true, promptsReady: true };
    const none = { settingsReady: false, promptsReady: false };
    const onlySettings = { settingsReady: true, promptsReady: false };
    expect(selReady({ t: 'prompt', id: 'summary' }, both)).toBe(true);
    expect(selReady({ t: 'prompt', id: 'summary' }, onlySettings)).toBe(false);
    expect(selReady({ t: 'tg', name: 'LUOLI_WAKE_WORDS' }, onlySettings)).toBe(true);
    expect(selReady({ t: 'tg', name: 'LUOLI_WAKE_WORDS' }, none)).toBe(false);
    expect(selReady({ t: 'about', name: 'LUOLI_MAX_STEPS' }, none)).toBe(false);
    expect(selReady({ t: 'about', name: AP + 'fps' }, none)).toBe(true);
    expect(selReady({ t: 'tool', id: 'fetch' }, none)).toBe(false);
    expect(selReady({ t: 'service', name: 'qweather' }, onlySettings)).toBe(true);
  });

  it('没读到时右栏先不显示、选中的不丢：读到以后还在就照旧', () => {
    const sel = { t: 'about', name: 'LUOLI_MAX_STEPS' } as const;
    const waiting = ctx({ settingsReady: false, items: {}, startup: [] });
    expect(selReady(sel, waiting)).toBe(false);
    expect(selGone(sel, waiting)).toBe(false);
    const loaded = ctx();
    expect(selReady(sel, loaded)).toBe(true);
    expect(selGone(sel, loaded)).toBe(false);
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
