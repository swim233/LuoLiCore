import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  SettingItem,
  SettingValue,
  SettingsKept,
  SettingsPlugin,
  SettingsResponse,
} from '../../server/types';
import { ApiError } from './api';
import type { Api } from './api';
import { link } from './link';
import {
  FLASH_MS,
  applySettingsEvent,
  commit,
  loadSettings,
  markPluginInstalled,
  retry,
  revert,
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

  it('「已保存」几秒后消失', async () => {
    vi.useFakeTimers();
    const done = commit('LUOLI_TELEGRAM_RICH', false);
    await vi.advanceTimersByTimeAsync(0);
    saves[0].ok(appliedWithFallback(saves[0].values));
    await done;
    expect(settings.get().flash['LUOLI_TELEGRAM_RICH']).toBeDefined();
    await vi.advanceTimersByTimeAsync(FLASH_MS - 1);
    expect(settings.get().flash['LUOLI_TELEGRAM_RICH']).toBeDefined();
    await vi.advanceTimersByTimeAsync(2);
    expect(settings.get().flash).toEqual({});
  });

  it('文字整理以后和存着的一样，什么都不送', async () => {
    expect(await commit('LUOLI_MODEL', '  demo-chat ')).toBe(false);
    expect(saves).toHaveLength(0);
    expect(settings.get().busy).toEqual({});
  });

  it('自己先查的几条不过：不送，原因留在控件里，放弃以后回到存着的值', async () => {
    expect(await commit('LUOLI_MODEL', '   ')).toBe(false);
    expect(saves).toHaveLength(0);
    let s = settings.get();
    expect(s.errors['LUOLI_MODEL']).toMatchObject({ code: 'required' });
    expect(valueOf(s, 'LUOLI_MODEL')).toBe('');

    revert('LUOLI_MODEL');
    s = settings.get();
    expect(s.errors).toEqual({});
    expect(valueOf(s, 'LUOLI_MODEL')).toBe('demo-chat');
  });

  it('唤醒词一个不剩、等待合并比最长等待长：不送', async () => {
    await commit('LUOLI_WAKE_WORDS', []);
    expect(settings.get().errors['LUOLI_WAKE_WORDS']).toMatchObject({ code: 'words' });
    await commit(WAIT, 20);
    expect(settings.get().errors[WAIT]).toMatchObject({ code: 'wait-long' });
    expect(saves).toHaveLength(0);
  });

  it('刚存好的「已保存 · 撤销」随后被自己查出的错误顶掉：一行不同时写已保存和没存进去', async () => {
    const done = commit('LUOLI_WAKE_WORDS', ['nori', '洛璃']);
    await tick();
    saves[0].ok(appliedWithFallback(saves[0].values));
    await done;
    expect(settings.get().flash['LUOLI_WAKE_WORDS']).toBeDefined();

    // 六秒内又删光了
    await commit('LUOLI_WAKE_WORDS', []);
    const s = settings.get();
    expect(s.errors['LUOLI_WAKE_WORDS']).toMatchObject({ code: 'words' });
    expect(s.flash['LUOLI_WAKE_WORDS']).toBeUndefined();
    expect(saves).toHaveLength(1);
  });

  it('刚存好以后等待合并改得比最长等待长：同样去掉「已保存」', async () => {
    const done = commit(WAIT, 3);
    await tick();
    saves[0].ok(appliedWithFallback(saves[0].values));
    await done;
    expect(settings.get().flash[WAIT]).toBeDefined();
    await commit(WAIT, 20);
    expect(settings.get().errors[WAIT]).toMatchObject({ code: 'wait-long' });
    expect(settings.get().flash[WAIT]).toBeUndefined();
  });

  it('改回存着的值：清掉没存进去的残留', async () => {
    await commit(WAIT, 20);
    expect(settings.get().errors[WAIT]).toBeDefined();
    await commit(WAIT, 2);
    expect(settings.get().errors).toEqual({});
    expect(settings.get().pending).toEqual({});
  });
});

describe('quiet：存好不出行上的「已保存 · 撤销」', () => {
  it('quiet 的修改存好以后没有「已保存」，值照换', async () => {
    const done = commit('LUOLI_WAKE_WORDS', ['nori', '洛璃'], { quiet: true });
    await tick();
    saves[0].ok(appliedWithFallback(saves[0].values));
    expect(await done).toBe(true);
    const s = settings.get();
    expect(s.flash).toEqual({});
    expect(s.items['LUOLI_WAKE_WORDS']).toMatchObject({ value: ['nori', '洛璃'] });
  });

  it('quiet 的修改没存进去：重试成功以后也没有「已保存」', async () => {
    const done = commit('LUOLI_WAKE_WORDS', ['nori', '洛璃'], { quiet: true });
    await tick();
    saves[0].fail(new ApiError('出错', 500));
    await done;
    expect(settings.get().errors['LUOLI_WAKE_WORDS']).toMatchObject({
      code: 'failed',
      retry: 'commit',
      quiet: true,
    });
    retry('LUOLI_WAKE_WORDS');
    await tick();
    saves[1].ok(appliedWithFallback(saves[1].values));
    await tick();
    expect(settings.get().flash).toEqual({});
    expect(settings.get().errors).toEqual({});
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

  it('不认得的代号写「未接受」加服务给的原话', async () => {
    const done = commit('LUOLI_MAX_STEPS', 1);
    await tick();
    saves[0].fail(
      new ApiError('有项不合规', 400, [
        { name: 'LUOLI_MAX_STEPS', code: 'int-min', text: '须为不小于 2 的整数', min: 2 },
      ]),
    );
    await done;
    expect(settings.get().errors['LUOLI_MAX_STEPS']).toMatchObject({
      code: 'rejected',
      detail: '须为不小于 2 的整数',
    });
  });

  it('连不上、500、503：核心服务没响应', async () => {
    for (const status of [0, 500, 503]) {
      const done = commit('LUOLI_REPLY_TIMEOUT', 700 + status);
      await tick();
      saves.at(-1)!.fail(new ApiError('出错', status));
      await done;
      expect(settings.get().errors['LUOLI_REPLY_TIMEOUT']).toMatchObject({ code: 'failed' });
      revert('LUOLI_REPLY_TIMEOUT');
    }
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

  it('又交来的是正在存的那个值（失焦两次）：不用再排一次', async () => {
    const first = commit('LUOLI_REPLY_TIMEOUT', 700);
    await tick();
    void commit('LUOLI_REPLY_TIMEOUT', 700);
    saves[0].fail(new ApiError('出错', 500));
    await first;
    await tick();
    expect(saves).toHaveLength(1);
    expect(settings.get().errors['LUOLI_REPLY_TIMEOUT']).toMatchObject({ code: 'failed' });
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

  it('自己存好以后到的事件只换值，不再闪一次「已保存」', async () => {
    const done = commit('LUOLI_REPLY_TIMEOUT', 900);
    await tick();
    const after = appliedWithFallback(saves[0].values);
    saves[0].ok(after);
    await done;
    const n = settings.get().flash['LUOLI_REPLY_TIMEOUT']?.n;
    applySettingsEvent({
      modelSources: MODELS,
      items: after,
    });
    expect(settings.get().flash['LUOLI_REPLY_TIMEOUT']?.n).toBe(n);

    // 反过来：事件先到，响应后到
    const done2 = commit('LUOLI_TELEGRAM_RICH', false);
    await tick();
    const after2 = appliedWithFallback(saves[1].values);
    applySettingsEvent({
      modelSources: MODELS,
      items: after2,
    });
    expect(settings.get().flash['LUOLI_TELEGRAM_RICH']).toBeUndefined();
    saves[1].ok(after2);
    await done2;
    expect(settings.get().flash['LUOLI_TELEGRAM_RICH']).toBeDefined();
  });

  it('响应里只取自己送的那一项，不盖掉先到的别项的新值', async () => {
    const done = commit('LUOLI_REPLY_TIMEOUT', 900);
    await tick();
    const stale = appliedWithFallback(saves[0].values); // 别的项还是旧的
    applySettingsEvent({
      modelSources: MODELS,
      items: stale.map((it) =>
        it.name === 'LUOLI_MAX_STEPS' ? ({ ...it, value: 95 } as SettingItem) : it,
      ),
    });
    saves[0].ok(stale);
    await done;
    expect(settings.get().items['LUOLI_MAX_STEPS']).toMatchObject({ value: 95 });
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

  it('系统时区只在取设置时给：取到了记下，之后取到的没给就沿用，settings 事件和保存的返回不动它', async () => {
    const res = (extra: Partial<SettingsResponse>): SettingsResponse => ({
      items: fixtures(),
      modelSources: MODELS,
      startup: [],
      tools: [],
      toolGroups: [],
      services: [],
      ...extra,
    });
    settings.set({ load: 'loading', items: {}, systemTimeZone: '' });
    bindApi(api({ settings: async () => res({ systemTimeZone: 'Asia/Singapore' }) }));
    await loadSettings();
    expect(settings.get().systemTimeZone).toBe('Asia/Singapore');
    applySettingsEvent({
      modelSources: MODELS,
      items: fixtures(),
    });
    expect(settings.get().systemTimeZone).toBe('Asia/Singapore');
    bindApi(api({ settings: async () => res({}) }));
    await loadSettings();
    expect(settings.get().systemTimeZone).toBe('Asia/Singapore');
    bindApi(api({ settings: async () => res({ systemTimeZone: 'Europe/Berlin' }) }));
    await loadSettings();
    expect(settings.get().systemTimeZone).toBe('Europe/Berlin');
  });

  it('第一次就取不到：读取失败，带原因；已经取到过的，重连后再取失败照旧', async () => {
    settings.set({ load: 'loading', items: {} });
    bindApi(
      api({
        settings: async () => {
          throw new ApiError('请求失败（HTTP 404）', 404);
        },
      }),
    );
    await loadSettings();
    expect(settings.get()).toMatchObject({ load: 'error', loadError: '请求失败（HTTP 404）' });

    settings.set({
      load: 'ready',
      items: Object.fromEntries(fixtures().map((it) => [it.name, it])),
    });
    await loadSettings();
    expect(settings.get().load).toBe('ready');
    expect(Object.keys(settings.get().items).length).toBeGreaterThan(0);
  });

  it('取的期间有 settings 事件到了：事件的比取回来的新，各项用事件的', async () => {
    settings.set({ load: 'loading', items: {} });
    let finish: (items: SettingItem[]) => void = () => {};
    bindApi(
      api({
        settings: () =>
          new Promise((res) => {
            finish = (items) =>
              res({
                items,
                modelSources: MODELS,
                startup: [],
                tools: [],
                toolGroups: [],
                services: [],
              });
          }),
      }),
    );
    const loading = loadSettings();
    applySettingsEvent({
      modelSources: MODELS,
      items: fixtures().map((it) =>
        it.name === 'LUOLI_MAX_STEPS' ? ({ ...it, value: 90 } as SettingItem) : it,
      ),
    });
    finish(fixtures());
    await loading;
    expect(settings.get().load).toBe('ready');
    expect(settings.get().items['LUOLI_MAX_STEPS']).toMatchObject({ value: 90 });
  });
});

describe('插件、留着的设置', () => {
  const api = (over: Partial<Api>) => over as Api;
  const plugin = (over: Partial<SettingsPlugin> = {}): SettingsPlugin => ({
    name: 'demo',
    id: 'data/demo',
    source: 'data',
    status: 'not-installed',
    reason: '原来的原因',
    settings: [],
    ...over,
  });
  const kept: SettingsKept[] = [{ block: 'gone', reason: 'missing', keys: ['A'] }];
  const response = (extra: Partial<SettingsResponse>): SettingsResponse => ({
    items: fixtures(),
    modelSources: MODELS,
    startup: [],
    tools: [],
    toolGroups: [],
    services: [],
    ...extra,
  });

  it('取到以后换成接口给的；老的核心服务没给就是空的', async () => {
    settings.set({ load: 'loading', items: {} });
    bindApi(api({ settings: async () => response({ plugins: [plugin()], kept }) }));
    await loadSettings();
    expect(settings.get().plugins).toEqual([plugin()]);
    expect(settings.get().kept).toEqual(kept);
    bindApi(api({ settings: async () => response({}) }));
    await loadSettings();
    expect(settings.get().plugins).toEqual([]);
    expect(settings.get().kept).toEqual([]);
  });

  it('settings 事件每次整份换掉；事件里没带的（老的核心服务）不动', () => {
    applySettingsEvent({
      modelSources: MODELS,
      items: fixtures(),
      plugins: [plugin()],
      kept,
    });
    expect(settings.get().plugins).toEqual([plugin()]);
    expect(settings.get().kept).toEqual(kept);
    applySettingsEvent({
      modelSources: MODELS,
      items: fixtures(),
      plugins: [plugin({ status: 'running' })],
      kept: [],
    });
    expect(settings.get().plugins[0].status).toBe('running');
    expect(settings.get().kept).toEqual([]);
    applySettingsEvent({
      modelSources: MODELS,
      items: fixtures(),
    });
    expect(settings.get().plugins).toHaveLength(1);
  });

  it('取的期间有事件到了：事件的比取回来的新', async () => {
    settings.set({ load: 'loading', items: {} });
    let finish: (res: SettingsResponse) => void = () => {};
    bindApi(api({ settings: () => new Promise((res) => (finish = res)) }));
    const loading = loadSettings();
    applySettingsEvent({
      modelSources: MODELS,
      items: fixtures(),
      plugins: [plugin({ status: 'running' })],
      kept: [],
    });
    finish(response({ plugins: [plugin()], kept }));
    await loading;
    expect(settings.get().plugins[0].status).toBe('running');
    expect(settings.get().kept).toEqual([]);
  });

  it('开关送成功以后先把这个插件换成装好、卸掉的样子（带走失败的原因），别的插件不动', () => {
    settings.set({
      plugins: [plugin(), plugin({ name: 'other', id: 'repo/other', status: 'running' })],
    });
    markPluginInstalled('data/demo', true);
    expect(settings.get().plugins[0]).toEqual({
      name: 'demo',
      id: 'data/demo',
      source: 'data',
      status: 'running',
      settings: [],
    });
    markPluginInstalled('data/demo', false);
    expect(settings.get().plugins[0].status).toBe('not-installed');
    expect(settings.get().plugins[1].status).toBe('running');
  });
});
