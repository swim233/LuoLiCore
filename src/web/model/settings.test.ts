import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingItem, SettingValue } from '../../server/types';
import { ApiError } from './api';
import type { Api } from './api';
import { link } from './link';
import {
  applySettingsEvent,
  commit,
  loadSettings,
  retry,
  settings,
  undo,
  valueOf,
} from './settings';
import { bindApi } from './sync';
import { MODELS, fakeApi, resetSettings, tick } from './test-kit';

/* 设置的数据层：改一项存一项、已保存和撤销、没存进去的原因、正在存时又改了、事件不再闪「已保存」、连不上时不改。
   接口换成假的，保存的结果由测试里的 deferred 控制 */

const base = { group: 'telegram', required: false } as const;
const item = (
  name: string,
  kind: 'text' | 'int' | 'switch' | 'ids' | 'words',
  value: SettingValue,
  source: SettingItem['source'] = 'env',
  more: Record<string, unknown> = {},
) => ({ ...base, name, kind, value, source, ...more }) as SettingItem;

const WAIT = 'LUOLI_TELEGRAM_WAIT_SECONDS';
const MAX_WAIT = 'LUOLI_TELEGRAM_MAX_WAIT_SECONDS';
function fixtures(): SettingItem[] {
  return [
    item('LUOLI_MAX_STEPS', 'int', 80, 'file', {
      min: 2,
      fallback: { source: 'default', value: 50 },
    }),
    item('LUOLI_REPLY_TIMEOUT', 'int', 600, 'default', { min: 1 }),
    item('LUOLI_TELEGRAM_RICH', 'switch', true, 'default'),
    item('LUOLI_MODEL', 'text', 'demo-chat', 'env', { required: true }),
    item('LUOLI_WAKE_WORDS', 'words', ['nori'], 'default'),
    item(WAIT, 'int', 2, 'default', { min: 1, max: 60 }),
    item(MAX_WAIT, 'int', 8, 'default', { min: 1, max: 120 }),
  ];
}

const fake = fakeApi();
const { saves } = fake;

/** 服务端那样应用一次修改，返回改完以后的各项：密钥不动，null 是恢复（退到 fallback），别的写进设置文件 */
function appliedWithFallback(values: Record<string, SettingValue | null>): SettingItem[] {
  return Object.values(settings.get().items).map((it) => {
    if (!(it.name in values) || it.kind === 'secret') return it;
    const v = values[it.name];
    if (v === null) {
      return {
        ...it,
        source: it.fallback?.source ?? 'default',
        value: it.fallback?.value,
      } as SettingItem;
    }
    return { ...it, source: 'file', value: v } as SettingItem;
  });
}

beforeEach(() => {
  fake.clear();
  bindApi(fake.api);
  link.set({ phase: 'ready' });
  resetSettings(fixtures());
});
afterEach(() => {
  vi.useRealTimers();
});

describe('改一项存一项', () => {
  it('存的时候是保存中，存好以后换成响应里的值，出「已保存」，撤销要送的是 null（原来不在设置文件里）', async () => {
    const done = commit('LUOLI_REPLY_TIMEOUT', 900);
    await tick();
    expect(settings.get().busy['LUOLI_REPLY_TIMEOUT']).toBe(true);
    expect(saves).toHaveLength(1);
    expect(saves[0].values).toEqual({ LUOLI_REPLY_TIMEOUT: 900 });
    // 保存中控件里显示的是新值
    expect(valueOf(settings.get(), 'LUOLI_REPLY_TIMEOUT')).toBe(900);
    saves[0].ok(appliedWithFallback(saves[0].values));
    expect(await done).toBe(true);
    const s = settings.get();
    expect(s.busy).toEqual({});
    expect(s.pending).toEqual({});
    expect(s.items['LUOLI_REPLY_TIMEOUT']).toMatchObject({ value: 900, source: 'file' });
    expect(s.flash['LUOLI_REPLY_TIMEOUT']).toMatchObject({ undo: null });
  });

  it('存之前这一项在设置文件里：撤销送原来的值，存好以后回到原来的值，不再出「已保存」', async () => {
    const done = commit('LUOLI_MAX_STEPS', 100);
    await tick();
    saves[0].ok(appliedWithFallback(saves[0].values));
    await done;
    expect(settings.get().flash['LUOLI_MAX_STEPS']).toMatchObject({ undo: 80 });

    undo('LUOLI_MAX_STEPS');
    await tick();
    expect(saves[1].values).toEqual({ LUOLI_MAX_STEPS: 80 });
    expect(settings.get().flash['LUOLI_MAX_STEPS']).toBeUndefined();
    saves[1].ok(appliedWithFallback(saves[1].values));
    await tick();
    const s = settings.get();
    expect(s.items['LUOLI_MAX_STEPS']).toMatchObject({ value: 80 });
    expect(s.flash).toEqual({});
  });

  it('撤销一项原来不在设置文件里的：送 null，回到恢复以后的值', async () => {
    const done = commit('LUOLI_REPLY_TIMEOUT', 900);
    await tick();
    saves[0].ok(appliedWithFallback(saves[0].values));
    await done;
    undo('LUOLI_REPLY_TIMEOUT');
    await tick();
    expect(saves[1].values).toEqual({ LUOLI_REPLY_TIMEOUT: null });
  });
});

describe('没存进去', () => {
  it('核心服务回 400：认得的代号换成面板的说法，值留在控件里，重试再送一次', async () => {
    const done = commit(WAIT, 3);
    await tick();
    saves[0].fail(
      new ApiError('有项不合规', 400, [
        { name: WAIT, code: 'wait-order', text: '不可大于 LUOLI_TELEGRAM_MAX_WAIT_SECONDS' },
      ]),
    );
    expect(await done).toBe(false);
    let s = settings.get();
    expect(s.busy).toEqual({});
    expect(s.errors[WAIT]).toMatchObject({ code: 'wait-long', retry: 'commit' });
    expect(valueOf(s, WAIT)).toBe(3);
    expect(s.items[WAIT]).toMatchObject({ value: 2 });

    retry(WAIT);
    await tick();
    expect(saves).toHaveLength(2);
    expect(saves[1].values).toEqual({ [WAIT]: 3 });
    saves[1].ok(appliedWithFallback(saves[1].values));
    await tick();
    s = settings.get();
    expect(s.errors).toEqual({});
    expect(s.items[WAIT]).toMatchObject({ value: 3 });
  });

  it('撤销没存进去：重试送的还是撤销的那个值', async () => {
    const done = commit('LUOLI_MAX_STEPS', 100);
    await tick();
    saves[0].ok(appliedWithFallback(saves[0].values));
    await done;
    undo('LUOLI_MAX_STEPS');
    await tick();
    saves[1].fail(new ApiError('出错', 500));
    await tick();
    expect(settings.get().errors['LUOLI_MAX_STEPS']).toMatchObject({
      code: 'failed',
      retry: { undo: 80 },
    });
    retry('LUOLI_MAX_STEPS');
    await tick();
    expect(saves[2].values).toEqual({ LUOLI_MAX_STEPS: 80 });
  });
});

describe('正在存的时候又改了', () => {
  it('等这一次回来再存后一次，不并发；前一次不出「已保存」', async () => {
    const first = commit('LUOLI_REPLY_TIMEOUT', 700);
    await tick();
    const second = commit('LUOLI_REPLY_TIMEOUT', 800);
    await tick();
    expect(saves).toHaveLength(1);
    // 排着的那个值在控件里
    expect(valueOf(settings.get(), 'LUOLI_REPLY_TIMEOUT')).toBe(800);
    expect(await second).toBe(false);

    saves[0].ok(appliedWithFallback(saves[0].values));
    await first;
    await tick();
    expect(saves).toHaveLength(2);
    expect(saves[1].values).toEqual({ LUOLI_REPLY_TIMEOUT: 800 });
    expect(settings.get().flash['LUOLI_REPLY_TIMEOUT']).toBeUndefined();

    saves[1].ok(appliedWithFallback(saves[1].values));
    await tick();
    const s = settings.get();
    expect(s.items['LUOLI_REPLY_TIMEOUT']).toMatchObject({ value: 800 });
    expect(s.flash['LUOLI_REPLY_TIMEOUT']).toBeDefined();
    expect(s.busy).toEqual({});
  });

  it('排着的值和存着的一样（改回去了）：不再送', async () => {
    const first = commit('LUOLI_REPLY_TIMEOUT', 700);
    await tick();
    void commit('LUOLI_REPLY_TIMEOUT', 600);
    saves[0].fail(new ApiError('出错', 500));
    await first;
    await tick();
    expect(saves).toHaveLength(1);
    expect(settings.get().errors).toEqual({});
    expect(settings.get().pending).toEqual({});
  });
});

describe('别处改了（settings 事件）', () => {
  it('各项整份换掉，不出「已保存」', () => {
    const next = fixtures().map((it) =>
      it.name === 'LUOLI_MAX_STEPS' ? ({ ...it, value: 90 } as SettingItem) : it,
    );
    applySettingsEvent({
      modelSources: MODELS,
      items: next,
    });
    const s = settings.get();
    expect(s.items['LUOLI_MAX_STEPS']).toMatchObject({ value: 90 });
    expect(s.flash).toEqual({});
  });
});

describe('连不上核心服务', () => {
  it('不改、不送', async () => {
    link.set({ phase: 'down' });
    expect(await commit('LUOLI_REPLY_TIMEOUT', 900)).toBe(false);
    expect(saves).toHaveLength(0);
    expect(settings.get().pending).toEqual({});
  });
});

describe('读', () => {
  const api = (over: Partial<Api>) => over as Api;
  it('取到以后各项和启动项换成接口给的', async () => {
    settings.set({ load: 'loading', items: {} });
    bindApi(
      api({
        settings: async () => ({
          items: fixtures(),
          modelSources: MODELS,
          startup: [{ name: 'LUOLI_TELEGRAM_TOKEN', secret: true, set: true }],
          tools: [],
          toolGroups: [],
          services: [],
        }),
      }),
    );
    await loadSettings();
    const s = settings.get();
    expect(s.load).toBe('ready');
    expect(Object.keys(s.items)).toHaveLength(fixtures().length);
    expect(s.startup).toEqual([{ name: 'LUOLI_TELEGRAM_TOKEN', secret: true, set: true }]);
  });
});
