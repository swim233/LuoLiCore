import { describe, expect, it } from 'vitest';
import type { SettingItem } from '../../server/types';
import { selGone, selReady, viewGroupState } from './settings-nav-rules';
import type { NavState, SelContext } from './settings-nav-rules';

/* 全屏设置里选中状态的规则：同一分组里选中的留着、选中的项不在了、右栏能不能显示 */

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
  sources: ['main'],
  ...over,
});

describe('换分组', () => {
  const state: NavState = { group: 'telegram', sel: { t: 'tg', name: 'LUOLI_WAKE_WORDS' } };

  it('还是同一个分组（关掉全屏再从卡片进来）：选中的留着', () => {
    expect(viewGroupState(state, 'telegram')).toBe(state);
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

  it('一个模型来源：删掉了就不在了，没读到时不能说不在了；「新来源」表单一直在', () => {
    expect(selGone({ t: 'source', id: 'main' }, ctx())).toBe(false);
    expect(selGone({ t: 'source', id: 'gone' }, ctx())).toBe(true);
    expect(selGone({ t: 'source', id: 'main' }, ctx({ settingsReady: false, sources: [] }))).toBe(
      false,
    );
    expect(selGone({ t: 'source-new' }, ctx({ sources: [] }))).toBe(false);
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
