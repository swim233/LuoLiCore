import { beforeEach, describe, expect, it } from 'vitest';
import type { ModelSourcesState } from '../../server/types';
import { ApiError } from './api';
import { draftCount } from './drafts';
import { link } from './link';
import { applySettingsEvent, settings } from './settings';
import {
  NEW_SOURCE,
  addModels,
  addToForm,
  applySource,
  blurDraft,
  choosePurpose,
  dropList,
  fetchModels,
  focusDraft,
  formReady,
  moveSource,
  patchModel,
  patchSource,
  probeSource,
  removeModel,
  removeSource,
  resetAdd,
  resetSources,
  setAdd,
  setDraft,
  shownSources,
  sources,
  submitAdd,
} from './sources';
import { bindApi } from './sync';
import { fakeApi, modelSource, resetSettings, tick } from './test-kit';
import type { SourceCall } from './test-kit';

/* 模型来源的操作：点了就存的改动什么时候照改了的显示、弹回去、能撤销；请求和事件的先后；「新来源」表单；获取模型列表的结果
   什么时候作废。草稿、测试、保存和服务凭据共有的规矩在 draft-flows.test.ts。接口换成假的 */

const fake = fakeApi({ settings: () => new Promise(() => {}) });
const { sourceCalls } = fake;

const TWO: ModelSourcesState = {
  sources: [
    modelSource('main', {
      models: [
        { id: 'demo-chat', contextLimit: null, images: true },
        { id: 'demo-large', contextLimit: null, images: true },
      ],
    }),
    modelSource('backup'),
  ],
  purposes: { caption: { source: 'main', model: 'demo-large' } },
};

beforeEach(() => {
  fake.clear();
  bindApi(fake.api);
  link.set({ phase: 'ready' });
  resetSettings([], { modelSources: structuredClone(TWO) });
  resetSources();
});

const ids = () => shownSources()!.sources.map((s) => s.id);
const stored = () => settings.get().modelSources!;
/** 第 n 个请求照现在显示的样子回来 */
const answer = (n: number, extra: object = {}) =>
  sourceCalls[n].ok({ modelSources: shownSources(), ...extra });
const methods = () => sourceCalls.map((c) => c.method);
const last = (method: SourceCall['method']) => sourceCalls.findLast((c) => c.method === method)!;

describe('点了就存', () => {
  it('没回来以前照改了的显示；存下了能撤销', async () => {
    const done = moveSource(1, 0);
    expect(ids()).toEqual(['backup', 'main']);
    expect(stored().sources[0].id).toBe('main');
    await tick();
    expect(sourceCalls[0].args).toEqual([['backup', 'main']]);
    answer(0);
    const out = await done;
    expect(stored().sources[0].id).toBe('backup');
    if (!out?.ok) throw new Error('应当存下了');
    void out.undo!();
    await tick();
    expect(sourceCalls[1].args).toEqual([['main', 'backup']]);
  });

  it('没存进去：弹回去，给出原因', async () => {
    const done = patchSource('main', { sessionHeader: true });
    expect(shownSources()!.sources[0].sessionHeader).toBe(true);
    await tick();
    sourceCalls[0].fail(new ApiError('与核心服务的连接中断', 0));
    expect(await done).toEqual({ ok: false, reason: '未保存：核心服务未响应' });
    expect(shownSources()!.sources[0].sessionHeader).toBe(false);
  });

  it('请求排着一个个发；前一个没存进去不耽误后一个', async () => {
    void patchSource('main', { currentModel: 'demo-large' });
    void patchSource('main', { filesApi: true });
    await tick();
    expect(sourceCalls).toHaveLength(1);
    sourceCalls[0].fail(new ApiError('与核心服务的连接中断', 0));
    await tick();
    expect(sourceCalls).toHaveLength(2);
    expect(shownSources()!.sources[0]).toMatchObject({
      currentModel: 'demo-chat',
      filesApi: true,
    });
  });

  it('发出以后事件先到了：回复的整份不盖掉它，另取一次设置', async () => {
    let fetched = 0;
    bindApi(
      fakeApi({
        settings: () => {
          fetched++;
          return new Promise(() => {});
        },
        modelSources: fake.api.modelSources,
      }).api,
    );
    void patchSource('main', { sessionHeader: true });
    await tick();
    const newer = { ...stored(), sources: [modelSource('main', { name: '别处改的' })] };
    applySettingsEvent({ items: [], modelSources: newer });
    sourceCalls[0].ok({ modelSources: TWO });
    await tick();
    expect(stored()).toEqual(newer);
    expect(fetched).toBe(1);
  });

  it('没有变化、连不上核心服务时不发', async () => {
    await patchSource('main', { currentModel: 'demo-chat' });
    await choosePurpose('title', null);
    await moveSource(0, -1);
    link.set({ phase: 'down' });
    await patchSource('main', { sessionHeader: true });
    await removeSource('backup');
    expect(sourceCalls).toHaveLength(0);
    expect(shownSources()).toEqual(TWO);
  });

  it('当前的模型不移除；换掉以后移除了，撤销换模型时不再送', async () => {
    expect(await removeModel('main', 'demo-chat')).toBeUndefined();
    expect(sourceCalls).toHaveLength(0);
    const switched = patchSource('main', { currentModel: 'demo-large' });
    await tick();
    answer(0);
    const out = await switched;
    const removed = removeModel('main', 'demo-chat');
    await tick();
    answer(1);
    await removed;
    if (!out?.ok) throw new Error('应当存下了');
    expect(await out.undo!()).toBeUndefined();
    expect(sourceCalls).toHaveLength(2);
  });

  it.each([
    ['移除模型', () => removeModel('main', 'demo-large'), ['removeModels', 'addModels', 'choose']],
    [
      '关掉支持图片',
      () => patchModel('main', 'demo-large', { images: false }),
      ['patchModel', 'patchModel', 'choose'],
    ],
  ] as const)('%s的撤销：连同指着它的用途一起改回', async (_name, act, want) => {
    const done = act();
    await tick();
    expect(shownSources()!.purposes.caption).toBeUndefined();
    answer(0);
    const out = await done;
    if (!out?.ok) throw new Error('应当存下了');
    const undone = out.undo!();
    await tick();
    answer(1, { added: ['demo-large'] });
    await tick();
    await tick();
    answer(2);
    await undone;
    expect(methods()).toEqual(want);
    expect(shownSources()!.purposes.caption).toEqual({ source: 'main', model: 'demo-large' });
  });

  it('加模型：个数照核心服务真的加了的，撤销只移除那几个', async () => {
    const done = addModels('main', [{ id: 'demo-large' }, { id: 'demo-new' }]);
    await tick();
    answer(0, { added: ['demo-new'] });
    const out = await done;
    if (!out?.ok) throw new Error('应当存下了');
    expect(out.count).toBe(1);
    void out.undo!();
    await tick();
    expect(sourceCalls[1].args).toEqual(['main', ['demo-new']]);
  });
});

describe('草稿', () => {
  it('每个来源各一份；来源被别处删了，草稿跟着丢', () => {
    setDraft('main', 'name', '改名');
    setDraft('backup', 'apiKey', 'k');
    expect(draftCount('model')).toBe(2);
    applySettingsEvent({ items: [], modelSources: { ...TWO, sources: [TWO.sources[0]] } });
    expect(Object.keys(sources.get().by)).toEqual(['main']);
    expect(draftCount('model')).toBe(1);
  });

  it('失焦时查这一项；清空了、和别的来源重名写在下面', () => {
    focusDraft('main', 'name');
    setDraft('main', 'name', 'Backup');
    blurDraft('main', 'name');
    expect(sources.get().by['main'].errors.name).toEqual({ code: 'name-taken' });
  });

  it('保存以后分别说密钥、请求头是替换还是清除', async () => {
    setDraft('main', 'apiKey', null);
    setDraft('main', 'headers', 'X-A: 1');
    const done = applySource('main');
    await tick();
    answer(0);
    expect(await done).toEqual({ ok: true, apiKey: 'cleared', headers: 'replaced' });
  });

  it('测试连接不送名称和当前的模型；自己先查不过的不发，返回是哪一项', async () => {
    setDraft('main', 'name', '改名');
    void probeSource('main');
    await tick();
    expect(last('test').args).toEqual([{ source: 'main' }]);
    setDraft('main', 'baseURL', '');
    expect(await probeSource('main')).toBe('baseURL');
  });
});

describe('新来源', () => {
  const fill = () => {
    setAdd('name', ' 第三个 ');
    setAdd('baseURL', ' https://c.test/v1 ');
    addToForm([{ id: 'demo-chat' }, { id: 'demo-chat' }]);
  };

  it('名称、地址、至少一个模型齐了才能添加；填过就算一份草稿，「放弃」清掉', () => {
    setAdd('name', 'x');
    expect(formReady(sources.get().add)).toBe(false);
    expect(draftCount('model')).toBe(1);
    resetAdd();
    expect(draftCount('model')).toBe(0);
    fill();
    expect(formReady(sources.get().add)).toBe(true);
    expect(sources.get().add.models).toHaveLength(1);
  });

  it('添加：送整理过的值，没填的密钥不送；成了返回新来源的 id，表单清掉', async () => {
    fill();
    const done = submitAdd();
    await tick();
    expect(sourceCalls[0].args).toEqual([
      {
        name: '第三个',
        baseURL: 'https://c.test/v1',
        models: [{ id: 'demo-chat', contextLimit: null, images: true }],
      },
    ]);
    answer(0, { id: 'n1' });
    expect(await done).toBe('n1');
    expect(draftCount('model')).toBe(0);
  });

  it('重名的不送；核心服务不收的写在那一项下面，表单留着', async () => {
    fill();
    setAdd('name', 'MAIN');
    expect(await submitAdd()).toBeUndefined();
    expect(sources.get().add.errors.name).toEqual({ code: 'name-taken' });
    expect(sourceCalls).toHaveLength(0);

    setAdd('name', '第三个');
    const done = submitAdd();
    await tick();
    sourceCalls[0].fail(
      new ApiError('有项不合规', 400, [{ name: 'headers', code: 'header-line', text: '写法有误' }]),
    );
    expect(await done).toBeUndefined();
    expect(sources.get().add).toMatchObject({
      name: '第三个',
      foot: null,
      errors: { headers: { code: 'rejected', detail: '写法有误' } },
    });
  });
});

describe('获取模型列表', () => {
  const listed = { result: 'ok', models: [{ id: 'demo-new' }] };

  it('用没保存的地址和密钥去取；取到了展开', async () => {
    setDraft('main', 'baseURL', 'https://other.test/v1');
    setDraft('main', 'apiKey', null);
    setDraft('main', 'name', '改名');
    const done = fetchModels('main');
    await tick();
    expect(sourceCalls[0].args).toEqual([
      { source: 'main', baseURL: 'https://other.test/v1', apiKey: '' },
    ]);
    sourceCalls[0].ok(listed);
    await done;
    expect(sources.get().adder).toMatchObject({ phase: 'open', owner: 'main' });
  });

  it('新来源没填地址时不取', async () => {
    await fetchModels(NEW_SOURCE);
    expect(sourceCalls).toHaveLength(0);
  });

  it.each([
    ['收起（关掉右栏、换了来源）', 'main', () => dropList('main')],
    ['改了地址', 'main', () => setDraft('main', 'baseURL', 'https://x.test')],
    ['改了 key', 'main', () => setDraft('main', 'apiKey', 'k')],
    ['在新来源里改了地址', NEW_SOURCE, () => setAdd('baseURL', 'https://y.test')],
  ])('取的过程中%s：回来的结果作废', async (_name, owner, act) => {
    setAdd('baseURL', 'https://c.test/v1');
    const done = fetchModels(owner);
    await tick();
    act();
    sourceCalls[0].ok(listed);
    await done;
    expect(sources.get().adder).toEqual({ phase: 'idle' });
  });

  it.each([
    [{ result: 'failed', error: 'API key 无效或无权限' }, '无法获取模型列表：API key 无效或无权限'],
    [{ result: 'unsupported' }, '此接口未提供模型列表，请手动填写。'],
  ])('没取到：%o', async (res, error) => {
    const done = fetchModels('main');
    await tick();
    sourceCalls[0].ok(res);
    await done;
    expect(sources.get().adder).toEqual({ phase: 'fail', owner: 'main', error });
  });
});
