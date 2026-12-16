import { beforeEach, describe, expect, it } from 'vitest';
import type { SettingItem, SettingValue, SettingsTestResponse } from '../../server/types';
import { ApiError } from './api';
import { draftCount } from './drafts';
import {
  applyEndpoint,
  blurEndpoint,
  dropEndpointDrafts,
  dropKeyDraft,
  endpoint,
  focusEndpoint,
  probeEndpoint,
  setEndpointDraft,
  startKeyEdit,
} from './endpoint';
import { API_KEY, BASE_URL, HEADERS, MODEL } from './endpoint-rules';
import { link } from './link';
import { settings } from './settings';
import { setSource } from './source';
import type { DataSource } from './source';

/* 接口四项的草稿、测试连接和应用：草稿怎么记、测试送什么、应用送什么、成败以后草稿怎么样、别处改了同一项草稿不动。
   数据源换成假的，结果由测试里的 deferred 控制 */

const item = (name: string, kind: 'url' | 'text', value: string) =>
  ({ name, group: 'model', kind, source: 'env', required: true, value }) as SettingItem;
const fixtures = (): SettingItem[] => [
  item(BASE_URL, 'url', 'https://llm.example.invalid/v1'),
  { name: API_KEY, group: 'model', kind: 'secret', source: 'env', required: false, set: true },
  {
    name: HEADERS,
    group: 'model',
    kind: 'secret',
    source: 'default',
    required: false,
    multiline: true,
    set: false,
  },
  item(MODEL, 'text', 'demo-chat'),
];

interface SaveCall {
  values: Record<string, SettingValue | null>;
  ok(items: SettingItem[]): void;
  fail(e: unknown): void;
}
interface TestCall {
  values: Record<string, SettingValue | null>;
  ok(r: SettingsTestResponse): void;
  fail(e: unknown): void;
}
let saves: SaveCall[] = [];
let tests: TestCall[] = [];
const source = {
  kind: 'mock',
  saveSettings: (values: Record<string, SettingValue | null>) =>
    new Promise<SettingItem[]>((ok, fail) => saves.push({ values, ok, fail })),
  testSettings: (values: Record<string, SettingValue | null>) =>
    new Promise<SettingsTestResponse>((ok, fail) => tests.push({ values, ok, fail })),
  loadSettings: () => {},
} as unknown as DataSource;

/** 服务端那样应用一次修改 */
function applied(values: Record<string, SettingValue | null>): SettingItem[] {
  return Object.values(settings.get().items).map((it) => {
    if (!(it.name in values)) return it;
    const v = values[it.name];
    if (it.kind === 'secret') return { ...it, set: v !== '' } as SettingItem;
    return { ...it, source: 'file', value: v } as SettingItem;
  });
}
const tick = () => new Promise<void>((res) => setTimeout(res, 0));

beforeEach(() => {
  saves = [];
  tests = [];
  setSource(source);
  link.set({ phase: 'ready' });
  settings.set({
    load: 'ready',
    loadError: '',
    items: Object.fromEntries(fixtures().map((it) => [it.name, it])),
    startup: [],
    pending: {},
    errors: {},
    busy: {},
    flash: {},
  });
  endpoint.set({
    drafts: {},
    focused: null,
    errors: {},
    footError: null,
    applying: false,
    probe: { phase: 'idle' },
  });
});

describe('草稿', () => {
  it('改一项、再改一项，数字跟着涨；改回存着的值就不算了；取消全丢', () => {
    setEndpointDraft(BASE_URL, 'https://llm.example.invalid/v2');
    expect(draftCount('model')).toBe(1);
    setEndpointDraft(MODEL, 'demo-chat-pro');
    expect(draftCount('model')).toBe(2);
    setEndpointDraft(MODEL, 'demo-chat');
    expect(draftCount('model')).toBe(1);
    dropEndpointDrafts();
    expect(draftCount('model')).toBe(0);
    expect(endpoint.get().drafts).toEqual({});
  });

  it('密钥：开输入框不算，粘贴了新值算，清除算；撤销清除、取消替换去掉', () => {
    startKeyEdit();
    expect(draftCount('model')).toBe(0);
    setEndpointDraft(API_KEY, 'k-new');
    expect(draftCount('model')).toBe(1);
    setEndpointDraft(API_KEY, null);
    expect(draftCount('model')).toBe(1);
    dropKeyDraft();
    expect(draftCount('model')).toBe(0);
    expect(API_KEY in endpoint.get().drafts).toBe(false);
  });

  it('附加请求头同密钥：开输入框不算，写了算；放弃去掉', () => {
    startKeyEdit(HEADERS);
    expect(HEADERS in endpoint.get().drafts).toBe(true);
    expect(draftCount('model')).toBe(0);
    setEndpointDraft(HEADERS, 'X-Demo-Team: t1');
    expect(draftCount('model')).toBe(1);
    dropKeyDraft(HEADERS);
    expect(draftCount('model')).toBe(0);
    expect(HEADERS in endpoint.get().drafts).toBe(false);
  });

  it('别处把同一项改成了和草稿一样的值：不再算草稿，键也去掉', () => {
    setEndpointDraft(MODEL, 'demo-chat-pro');
    settings.set((s) => ({
      items: { ...s.items, [MODEL]: { ...s.items[MODEL], value: 'demo-chat-pro' } as SettingItem },
    }));
    expect(draftCount('model')).toBe(0);
    expect(endpoint.get().drafts).toEqual({});
  });

  it('别处改了同一项（和草稿不一样）：草稿不动', () => {
    setEndpointDraft(MODEL, 'mine');
    settings.set((s) => ({
      items: { ...s.items, [MODEL]: { ...s.items[MODEL], value: 'theirs' } as SettingItem },
    }));
    expect(endpoint.get().drafts[MODEL]).toBe('mine');
    expect(draftCount('model')).toBe(1);
  });

  it('正在输入的那项，改成和存着的一样时键先留着，失焦才去掉', () => {
    focusEndpoint(MODEL);
    setEndpointDraft(MODEL, 'demo-chat');
    settings.set((s) => ({ items: { ...s.items } }));
    expect(endpoint.get().drafts[MODEL]).toBe('demo-chat');
    blurEndpoint(MODEL);
    expect(endpoint.get().drafts).toEqual({});
  });

  it('失焦时查这一项：清空了在下面写红字，再改一下红字就去掉', () => {
    focusEndpoint(MODEL);
    setEndpointDraft(MODEL, '  ');
    blurEndpoint(MODEL);
    expect(endpoint.get().errors[MODEL]).toEqual({ code: 'model-empty' });
    setEndpointDraft(MODEL, 'x');
    expect(endpoint.get().errors[MODEL]).toBeUndefined();
  });
});

describe('测试连接', () => {
  it('只送有草稿的项（没改的不送），请求期间是 busy，通了给服务端报的模型名和秒数', async () => {
    setEndpointDraft(MODEL, ' demo-chat-pro ');
    const done = probeEndpoint();
    await tick();
    expect(tests).toHaveLength(1);
    expect(tests[0].values).toEqual({ [MODEL]: 'demo-chat-pro' });
    expect(endpoint.get().probe).toEqual({ phase: 'busy' });
    tests[0].ok({ ok: true, model: 'demo-chat-pro-0613', durationMs: 812 });
    await done;
    expect(endpoint.get().probe).toEqual({
      phase: 'ok',
      model: 'demo-chat-pro-0613',
      seconds: '0.8',
    });
  });

  it('没有草稿时送空的（测当前的四项）；要清除的密钥送空字符串；附加请求头的草稿照送', async () => {
    void probeEndpoint();
    await tick();
    expect(tests[0].values).toEqual({});
    tests[0].ok({ ok: true, model: 'demo-chat', durationMs: 100 });
    await tick();
    setEndpointDraft(API_KEY, null);
    void probeEndpoint();
    await tick();
    expect(tests[1].values).toEqual({ [API_KEY]: '' });
    tests[1].ok({ ok: true, model: 'demo-chat', durationMs: 100 });
    await tick();
    setEndpointDraft(HEADERS, 'X-Demo-Team: t1\n');
    void probeEndpoint();
    await tick();
    expect(tests[2].values).toEqual({ [API_KEY]: '', [HEADERS]: 'X-Demo-Team: t1\n' });
  });

  it('不通：写核心服务报的那一行', async () => {
    const done = probeEndpoint();
    await tick();
    tests[0].ok({ ok: false, durationMs: 300, error: '请求失败（401）' });
    await done;
    expect(endpoint.get().probe).toEqual({ phase: 'fail', error: '请求失败（401）' });
  });

  it('核心服务没响应：连接失败，原因写「核心服务未响应」', async () => {
    const done = probeEndpoint();
    await tick();
    tests[0].fail(new ApiError('与核心服务的连接中断', 0));
    await done;
    expect(endpoint.get().probe).toEqual({ phase: 'fail', error: '核心服务未响应' });
  });

  it('送的值不合规（400）：原因写到对应的那一行下面，结果回到没测过', async () => {
    setEndpointDraft(BASE_URL, 'https://x.example.invalid');
    const done = probeEndpoint();
    await tick();
    tests[0].fail(
      new ApiError('有项不合规', 400, [{ name: BASE_URL, code: 'too-long', text: '太长了' }]),
    );
    await done;
    expect(endpoint.get().errors[BASE_URL]).toEqual({ code: 'rejected', detail: '太长了' });
    expect(endpoint.get().probe).toEqual({ phase: 'idle' });
  });

  it('测试连接时核心服务不收密钥（400）：原因记在密钥那一行', async () => {
    setEndpointDraft(API_KEY, 'abc\tdef');
    const done = probeEndpoint();
    await tick();
    tests[0].fail(
      new ApiError('有项不合规', 400, [
        { name: API_KEY, code: 'too-long', text: '不可超过 4000 个字符' },
      ]),
    );
    await done;
    expect(endpoint.get().errors[API_KEY]).toEqual({
      code: 'rejected',
      detail: '不可超过 4000 个字符',
    });
    expect(endpoint.get().footError).toBeNull();
    expect(endpoint.get().probe).toEqual({ phase: 'idle' });
  });

  it('自己先查不过的不送，返回是哪一项（界面把焦点放过去）', async () => {
    setEndpointDraft(BASE_URL, 'not a url');
    expect(await probeEndpoint()).toBe(BASE_URL);
    expect(tests).toHaveLength(0);
    expect(endpoint.get().errors[BASE_URL]).toEqual({ code: 'url-bad' });
  });

  it('草稿变了以后上一次的结果清掉；还在请求的那一次回来也作废', async () => {
    setEndpointDraft(MODEL, 'a');
    const done = probeEndpoint();
    await tick();
    setEndpointDraft(MODEL, 'b');
    expect(endpoint.get().probe).toEqual({ phase: 'idle' });
    tests[0].ok({ ok: true, model: 'a', durationMs: 100 });
    await done;
    expect(endpoint.get().probe).toEqual({ phase: 'idle' });
  });

  it('正在请求时、连不上核心服务时不再发', async () => {
    void probeEndpoint();
    await tick();
    void probeEndpoint();
    await tick();
    expect(tests).toHaveLength(1);
    tests[0].ok({ ok: true, model: 'm', durationMs: 1 });
    await tick();
    link.set({ phase: 'down' });
    void probeEndpoint();
    await tick();
    expect(tests).toHaveLength(1);
  });
});

describe('应用', () => {
  it('有草稿的几项一次送出（一个请求），应用中不能再应用；成功后草稿清掉、存着的值换成新的', async () => {
    setEndpointDraft(BASE_URL, ' https://llm.example.invalid/v2 ');
    setEndpointDraft(MODEL, 'demo-chat-pro');
    setEndpointDraft(API_KEY, ' k-new ');
    const done = applyEndpoint();
    await tick();
    expect(saves).toHaveLength(1);
    expect(saves[0].values).toEqual({
      [BASE_URL]: 'https://llm.example.invalid/v2',
      [API_KEY]: 'k-new',
      [MODEL]: 'demo-chat-pro',
    });
    expect(endpoint.get().applying).toBe(true);
    void applyEndpoint();
    await tick();
    expect(saves).toHaveLength(1);
    saves[0].ok(applied(saves[0].values));
    expect(await done).toEqual({ ok: true, key: 'replaced' });
    expect(endpoint.get().applying).toBe(false);
    expect(endpoint.get().drafts).toEqual({});
    const items = settings.get().items;
    expect(items[MODEL]).toMatchObject({ value: 'demo-chat-pro', source: 'file' });
    expect(items[API_KEY]).toMatchObject({ set: true });
    expect(draftCount('model')).toBe(0);
  });

  it('附加请求头和 key 一起存：照原样送整份文字，结果说两项各是替换还是清除', async () => {
    setEndpointDraft(HEADERS, ' X-Demo-Team: t1\nX-Demo-Region: r1 ');
    setEndpointDraft(API_KEY, null);
    const done = applyEndpoint();
    await tick();
    expect(saves[0].values).toEqual({
      [API_KEY]: '',
      [HEADERS]: ' X-Demo-Team: t1\nX-Demo-Region: r1 ',
    });
    saves[0].ok(applied(saves[0].values));
    expect(await done).toEqual({ ok: true, key: 'cleared', headers: 'replaced' });
    expect(settings.get().items[HEADERS]).toMatchObject({ set: true });

    setEndpointDraft(HEADERS, null);
    const again = applyEndpoint();
    await tick();
    expect(saves[1].values).toEqual({ [HEADERS]: '' });
    saves[1].ok(applied(saves[1].values));
    expect(await again).toEqual({ ok: true, headers: 'cleared' });
  });

  it('清除密钥送空字符串，成功后密钥是没设置', async () => {
    setEndpointDraft(API_KEY, null);
    const done = applyEndpoint();
    await tick();
    expect(saves[0].values).toEqual({ [API_KEY]: '' });
    saves[0].ok(applied(saves[0].values));
    expect(await done).toEqual({ ok: true, key: 'cleared' });
    expect(settings.get().items[API_KEY]).toMatchObject({ set: false });
  });

  it('没有草稿、连不上核心服务时什么都不做', async () => {
    expect(await applyEndpoint()).toBeUndefined();
    setEndpointDraft(MODEL, 'x');
    link.set({ phase: 'down' });
    expect(await applyEndpoint()).toBeUndefined();
    expect(saves).toHaveLength(0);
    expect(draftCount('model')).toBe(1);
  });

  it('清空了的项不能应用：不送，返回第一个不过的项，红字写在那一行下面', async () => {
    setEndpointDraft(MODEL, '');
    setEndpointDraft(BASE_URL, 'http://ok.example.invalid');
    const out = await applyEndpoint();
    expect(out).toEqual({ ok: false, focus: MODEL });
    expect(saves).toHaveLength(0);
    expect(endpoint.get().errors[MODEL]).toEqual({ code: 'model-empty' });
  });

  it('核心服务没收（400，说了是哪一项）：草稿留着，原因写到那一行下面', async () => {
    setEndpointDraft(MODEL, 'bad');
    const done = applyEndpoint();
    await tick();
    saves[0].fail(
      new ApiError('有项不合规', 400, [{ name: MODEL, code: 'required', text: '须填写' }]),
    );
    expect(await done).toEqual({ ok: false });
    expect(endpoint.get().errors[MODEL]).toEqual({ code: 'model-empty' });
    expect(endpoint.get().drafts[MODEL]).toBe('bad');
    expect(endpoint.get().applying).toBe(false);
    expect(endpoint.get().footError).toBeNull();
  });

  it('核心服务没收密钥（400，原因落在 API key 上）：原因记在密钥那一行，底下一条不写，草稿留着', async () => {
    setEndpointDraft(API_KEY, 'abc\tdef');
    const done = applyEndpoint();
    await tick();
    saves[0].fail(
      new ApiError('有项不合规', 400, [{ name: API_KEY, code: 'control', text: '不可含控制字符' }]),
    );
    expect(await done).toEqual({ ok: false });
    expect(endpoint.get().errors[API_KEY]).toEqual({ code: 'rejected', detail: '不可含控制字符' });
    expect(endpoint.get().footError).toBeNull();
    expect(endpoint.get().drafts[API_KEY]).toBe('abc\tdef');
    // 再改一下密钥，这一行的红字去掉
    setEndpointDraft(API_KEY, 'abc');
    expect(endpoint.get().errors[API_KEY]).toBeUndefined();
  });

  it('核心服务没响应：草稿留着，底下一条写「未响应」；再点一次能重新送', async () => {
    setEndpointDraft(MODEL, 'x');
    setEndpointDraft(API_KEY, 'k-1');
    const done = applyEndpoint();
    await tick();
    saves[0].fail(new ApiError('与核心服务的连接中断', 0));
    expect(await done).toEqual({ ok: false });
    expect(endpoint.get().footError).toEqual({ code: 'failed' });
    expect(endpoint.get().drafts).toEqual({ [MODEL]: 'x', [API_KEY]: 'k-1' });
    void applyEndpoint();
    await tick();
    expect(saves).toHaveLength(2);
    expect(endpoint.get().footError).toBeNull();
  });

  it('再应用一次时，上一次核心服务没收留下的红字去掉', async () => {
    setEndpointDraft(MODEL, 'bad');
    const first = applyEndpoint();
    await tick();
    saves[0].fail(
      new ApiError('有项不合规', 400, [{ name: MODEL, code: 'required', text: '须填写' }]),
    );
    await first;
    expect(endpoint.get().errors[MODEL]).toBeDefined();
    void applyEndpoint();
    await tick();
    expect(endpoint.get().errors).toEqual({});
    expect(saves).toHaveLength(2);
  });

  it('应用时上一次测试连接的结果清掉', async () => {
    setEndpointDraft(MODEL, 'x');
    const probing = probeEndpoint();
    await tick();
    tests[0].ok({ ok: true, model: 'x', durationMs: 100 });
    await probing;
    expect(endpoint.get().probe.phase).toBe('ok');
    void applyEndpoint();
    await tick();
    expect(endpoint.get().probe).toEqual({ phase: 'idle' });
  });
});
