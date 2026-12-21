import { beforeEach, describe, expect, it } from 'vitest';
import type { SettingItem } from '../../server/types';
import { ApiError } from './api';
import { draftCount } from './drafts';
import {
  applyEndpoint,
  blurEndpoint,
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
import { bindApi } from './sync';
import { applyPatch, fakeApi, resetSettings, tick } from './test-kit';

/* 接口四项独有的规矩：附加请求头和 API key 一样是密钥、失焦先校验、测试结果带模型名、测试和应用送什么（附加请求头照原样）、
   核心服务不收时认得的代号换成面板的说法。和服务凭据共有的草稿、测试、应用的规矩在 draft-flows.test.ts。
   接口换成假的，结果由测试里的 deferred 控制 */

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

const fake = fakeApi();
const { saves, tests } = fake;

beforeEach(() => {
  fake.clear();
  bindApi(fake.api);
  link.set({ phase: 'ready' });
  resetSettings(fixtures());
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
  it('通了：结果里带核心服务报的模型名和秒数', async () => {
    setEndpointDraft(MODEL, 'demo-chat-pro');
    const done = probeEndpoint();
    await tick();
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

  it('自己先查不过的不送，返回是哪一项（界面把焦点放过去）', async () => {
    setEndpointDraft(BASE_URL, 'not a url');
    expect(await probeEndpoint()).toBe(BASE_URL);
    expect(tests).toHaveLength(0);
    expect(endpoint.get().errors[BASE_URL]).toEqual({ code: 'url-bad' });
  });
});

describe('应用', () => {
  it('替换 API key：去掉首尾空白再送，结果说 key 是替换', async () => {
    setEndpointDraft(API_KEY, ' k-new ');
    const done = applyEndpoint();
    await tick();
    expect(saves[0].values).toEqual({ [API_KEY]: 'k-new' });
    saves[0].ok(applyPatch(saves[0].values));
    expect(await done).toEqual({ ok: true, key: 'replaced' });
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
    saves[0].ok(applyPatch(saves[0].values));
    expect(await done).toEqual({ ok: true, key: 'cleared', headers: 'replaced' });
    expect(settings.get().items[HEADERS]).toMatchObject({ set: true });

    setEndpointDraft(HEADERS, null);
    const again = applyEndpoint();
    await tick();
    expect(saves[1].values).toEqual({ [HEADERS]: '' });
    saves[1].ok(applyPatch(saves[1].values));
    expect(await again).toEqual({ ok: true, headers: 'cleared' });
  });

  it('清空了的项不能应用：不送，返回第一个不过的项，红字写在那一行下面', async () => {
    setEndpointDraft(MODEL, '');
    setEndpointDraft(BASE_URL, 'http://ok.example.invalid');
    const out = await applyEndpoint();
    expect(out).toEqual({ ok: false, focus: MODEL });
    expect(saves).toHaveLength(0);
    expect(endpoint.get().errors[MODEL]).toEqual({ code: 'model-empty' });
  });

  it('核心服务没收（400）：认得的代号换成面板的说法，模型没填是 model-empty', async () => {
    setEndpointDraft(MODEL, 'bad');
    const done = applyEndpoint();
    await tick();
    saves[0].fail(
      new ApiError('有项不合规', 400, [{ name: MODEL, code: 'required', text: '须填写' }]),
    );
    await done;
    expect(endpoint.get().errors[MODEL]).toEqual({ code: 'model-empty' });
  });
});
