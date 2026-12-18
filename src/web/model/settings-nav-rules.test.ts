import { describe, expect, it } from 'vitest';
import type { SettingItem } from '../../server/types';
import { GROUPS, TG_PICK } from '../widgets/settings/schema';
import {
  entryTarget,
  groupHasPick,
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
  promptsReady: true,
  promptIds: ['persona', 'summary'],
  toolGroups: ['fetch', 'memory'],
  services: ['qweather'],
  plugins: ['repo/fetch', 'data/demo'],
  keptCount: 2,
  ...over,
});

describe('换分组', () => {
  const state: NavState = { group: 'telegram', sel: { t: 'tg', name: 'LUOLI_WAKE_WORDS' } };

  it('换了分组：选中的清掉', () => {
    expect(viewGroupState(state, 'model')).toEqual({ group: 'model', sel: null });
  });

  it('没看过分组时第一次看：也是清掉（本来就没有）', () => {
    expect(viewGroupState({ group: undefined, sel: null }, 'model')).toEqual({
      group: 'model',
      sel: null,
    });
  });

  it('还是同一个分组（关掉全屏再从卡片进来）：选中的留着', () => {
    expect(viewGroupState(state, 'telegram')).toBe(state);
  });
});

describe('点名称', () => {
  const a = { t: 'tg', name: 'LUOLI_WAKE_WORDS' } as const;
  const b = { t: 'tg', name: 'LUOLI_TELEGRAM_CHATS' } as const;

  it('没选中时：选中它；选着别的：换成它；再点选中的：关掉', () => {
    expect(toggleSel(null, a)).toEqual(a);
    expect(toggleSel(a, b)).toEqual(b);
    expect(toggleSel(a, { ...a })).toBeNull();
  });

  it('同名但种类不同的不算同一项', () => {
    expect(sameSel({ t: 'service', name: 'X' }, { t: 'tg', name: 'X' })).toBe(false);
    expect(sameSel({ t: 'prompt', id: 'x' }, { t: 'prompt', id: 'x' })).toBe(true);
    expect(sameSel(null, null)).toBe(true);
    expect(sameSel(null, a)).toBe(false);
  });

  it('选中项的标记各不相同（关掉右栏以后靠它找回那一行）', () => {
    const keys = [
      selKey({ t: 'tg', name: 'A' }),
      selKey({ t: 'prompt', id: 'A' }),
      selKey({ t: 'tool', id: 'A' }),
      selKey({ t: 'service', name: 'A' }),
      selKey({ t: 'plugin', id: 'A' }),
      selKey({ t: 'kept' }),
    ];
    expect(new Set(keys).size).toBe(6);
  });
});

describe('选中的项不在了', () => {
  it('设置里有的：在', () => {
    expect(selGone({ t: 'tg', name: 'LUOLI_WAKE_WORDS' }, ctx())).toBe(false);
  });

  it('核心服务没给这一项：不在', () => {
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

  it('设置、提示词还没读到（重连、刚打开）时不能说不在了', () => {
    const waiting = ctx({
      settingsReady: false,
      items: {},
      promptsReady: false,
      promptIds: [],
    });
    expect(selGone({ t: 'tg', name: 'LUOLI_WAKE_WORDS' }, waiting)).toBe(false);
    expect(selGone({ t: 'prompt', id: 'summary' }, waiting)).toBe(false);
  });
});

describe('右栏能不能显示', () => {
  it('提示词看提示词读到没有，设置里的项看设置读到没有', () => {
    const both = { settingsReady: true, promptsReady: true };
    const none = { settingsReady: false, promptsReady: false };
    const onlySettings = { settingsReady: true, promptsReady: false };
    expect(selReady({ t: 'prompt', id: 'summary' }, both)).toBe(true);
    expect(selReady({ t: 'prompt', id: 'summary' }, onlySettings)).toBe(false);
    expect(selReady({ t: 'tg', name: 'LUOLI_WAKE_WORDS' }, onlySettings)).toBe(true);
    expect(selReady({ t: 'tg', name: 'LUOLI_WAKE_WORDS' }, none)).toBe(false);
    expect(selReady({ t: 'tool', id: 'fetch' }, none)).toBe(false);
    expect(selReady({ t: 'service', name: 'qweather' }, onlySettings)).toBe(true);
  });

  it('没读到时右栏先不显示、选中的不丢：读到以后还在就照旧', () => {
    const sel = { t: 'tg', name: 'LUOLI_WAKE_WORDS' } as const;
    const waiting = ctx({ settingsReady: false, items: {} });
    expect(selReady(sel, waiting)).toBe(false);
    expect(selGone(sel, waiting)).toBe(false);
    const loaded = ctx();
    expect(selReady(sel, loaded)).toBe(true);
    expect(selGone(sel, loaded)).toBe(false);
  });
});

describe('分组的主栏里有没有能点的行', () => {
  const field = (name: string) => ({ name });
  const plain = { sections: [{ fields: [field('A'), field('B')] }] };

  it('一节节的行里没有点开才能改的字段：没有', () => {
    expect(groupHasPick({ sections: [] }, TG_PICK)).toBe(false);
    expect(groupHasPick(plain, new Set(['X']))).toBe(false);
    expect(groupHasPick(plain, new Set())).toBe(false);
  });

  it('任何一节里有这样的字段：有', () => {
    const two = { sections: [{ fields: [field('A')] }, { fields: [field('B'), field('C')] }] };
    expect(groupHasPick(two, new Set(['C']))).toBe(true);
    expect(groupHasPick(plain, new Set(['A', 'X']))).toBe(true);
  });

  it('自己有版面的分组：看版面，提示词、工具与服务的列表有，运行信息的只读几节没有', () => {
    expect(groupHasPick({ custom: 'prompts', sections: [] }, TG_PICK)).toBe(true);
    expect(groupHasPick({ custom: 'tools', sections: [] }, TG_PICK)).toBe(true);
    expect(groupHasPick({ custom: 'about', sections: [] }, TG_PICK)).toBe(false);
    // 有版面的分组不再看一节节的行
    expect(groupHasPick({ custom: 'about', sections: plain.sections }, new Set(['A']))).toBe(false);
  });

  it('面板里的各个分组：提示词、Telegram、工具与服务有，别的没有', () => {
    const withPick = GROUPS.filter((g) => groupHasPick(g, TG_PICK)).map((g) => g.id);
    expect(withPick).toEqual(['prompts', 'telegram', 'tools']);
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
