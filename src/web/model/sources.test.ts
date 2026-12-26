import { beforeEach, describe, expect, it } from 'vitest';
import type { ModelSourcesState } from '../../server/types';
import { ApiError } from './api';
import { draftCount } from './drafts';
import { link } from './link';
import { applyModelSourcesEvent, applySettingsEvent, loadSettings, settings } from './settings';
import {
  NEW_SOURCE,
  addModels,
  addToForm,
  applySource,
  blurDraft,
  choosePurpose,
  commitName,
  dropList,
  editName,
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
  revertName,
  setAdd,
  setDraft,
  shownSources,
  sources,
  submitAdd,
  undoName,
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

  it('暂停的事件只换各来源的暂停；取整份设置、改来源期间到的，取回来的旧内容不盖掉它', async () => {
    const paused = { until: '2026-12-26T08:05:00.000Z', failure: 'unreachable' } as const;
    const pause = () =>
      applyModelSourcesEvent({
        using: 'backup',
        sources: [
          { id: 'main', name: '事件里的名称不用', paused },
          { id: 'gone', name: '手里没有', paused },
        ],
      });
    const fetched: ((res: unknown) => void)[] = [];
    bindApi(
      fakeApi({
        settings: () => new Promise((ok) => fetched.push(ok as (res: unknown) => void)),
        modelSources: fake.api.modelSources,
      }).api,
    );
    const response = {
      items: [],
      startup: [],
      tools: [],
      services: [],
      modelSources: structuredClone(TWO),
    };

    const loading = loadSettings();
    pause();
    fetched[0]!(response);
    await loading;
    expect(stored().sources).toEqual([{ ...TWO.sources[0], paused }, TWO.sources[1]]);

    void patchSource('main', { sessionHeader: true });
    await tick();
    pause();
    sourceCalls[0]!.ok({ modelSources: TWO });
    await tick();
    expect(stored().sources[0]!.paused).toEqual(paused);
    expect(fetched).toHaveLength(2);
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
    setDraft('main', 'baseURL', 'https://new.test/v1');
    editName('main', '打到一半');
    setDraft('backup', 'apiKey', 'k');
    expect(draftCount('model')).toBe(2);
    applySettingsEvent({ items: [], modelSources: { ...TWO, sources: [TWO.sources[0]] } });
    expect(Object.keys(sources.get().by)).toEqual(['main']);
    expect(Object.keys(sources.get().names)).toEqual(['main']);
    expect(draftCount('model')).toBe(1);
    applySettingsEvent({ items: [], modelSources: { ...TWO, sources: [TWO.sources[1]] } });
    expect(sources.get().names).toEqual({});
  });

  it('失焦时查这一项；清空了、不是网址的写在下面', () => {
    focusDraft('main', 'baseURL');
    setDraft('main', 'baseURL', 'x');
    blurDraft('main', 'baseURL');
    expect(sources.get().by['main'].errors.baseURL).toEqual({ code: 'url-bad' });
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
    editName('main', '改名');
    void probeSource('main');
    await tick();
    expect(last('test').args).toEqual([{ source: 'main' }]);
    setDraft('main', 'baseURL', '');
    expect(await probeSource('main')).toBe('baseURL');
  });
});

describe('名称', () => {
  const entry = () => sources.get().names['main'];
  const rename = (text: string) => {
    editName('main', text);
    return commitName('main');
  };
  const arrive = (name: string) =>
    answer(sourceCalls.length - 1, {
      modelSources: { ...stored(), sources: [{ ...stored().sources[0], name }, TWO.sources[1]] },
    });

  it('只送名称，别的草稿和测试结果不动；不算草稿；回来以后能撤销', async () => {
    setDraft('main', 'baseURL', 'https://new.test/v1');
    void probeSource('main');
    await tick();
    sourceCalls[0].ok({ ok: true, model: 'demo-chat', durationMs: 100 });
    await tick();
    const done = rename('  狐狸  ');
    expect(draftCount('model')).toBe(1);
    await tick();
    expect(sourceCalls[1].args).toEqual(['main', { name: '狐狸' }]);
    arrive('狐狸');
    expect(await done).toEqual({ before: 'main' });
    expect(entry()).toBeUndefined();
    expect(sources.get().by['main']).toMatchObject({
      drafts: { baseURL: 'https://new.test/v1' },
      probe: { phase: 'ok' },
    });
    void undoName('main', 'main');
    await tick();
    expect(sourceCalls[2].args).toEqual(['main', { name: 'main' }]);
  });

  it('整理后和存着的一样不送；离开两次只送一次', async () => {
    await rename(' main ');
    expect(entry()).toBeUndefined();
    void rename('狐狸');
    void commitName('main');
    await tick();
    expect(sourceCalls).toHaveLength(1);
  });

  it.each([
    ['  ', 'required'],
    ['BACKUP', 'name-taken'],
  ])('不合规的不送，字和原因留着、只能放弃：%j', async (text, code) => {
    await rename(text);
    expect(entry()).toMatchObject({ text, problem: { code }, retry: false });
    expect(sourceCalls).toHaveLength(0);
    revertName('main');
    expect(entry()).toBeUndefined();
  });

  it.each([
    [new ApiError('与核心服务的连接中断', 0), { code: 'failed' }],
    [
      new ApiError('有项不合规', 400, [{ name: 'name', code: 'too-long', text: '太长了' }]),
      { code: 'rejected', detail: '太长了' },
    ],
  ])('没存进去：字和原因留着，能重试（%o）', async (error, want) => {
    const done = rename('狐狸');
    await tick();
    sourceCalls[0].fail(error);
    expect(await done).toBeUndefined();
    expect(entry()).toMatchObject({ text: '狐狸', problem: want, retry: true });
    // 没再改过就离开：不自己重送
    await commitName('main');
    expect(sourceCalls).toHaveLength(1);
    void commitName('main', { retry: true });
    await tick();
    expect(sourceCalls[1].args).toEqual(['main', { name: '狐狸' }]);
  });

  it('连不上时不送，记成没存进去', async () => {
    link.set({ phase: 'down' });
    await rename('狐狸');
    expect(entry()).toMatchObject({ text: '狐狸', problem: { code: 'failed' }, retry: true });
    expect(sourceCalls).toHaveLength(0);
  });

  it('正在存时又改了：等回来再送最后的那个，一次一个', async () => {
    const first = rename('甲');
    await tick();
    void rename('乙');
    void rename('丙');
    await tick();
    expect(sourceCalls).toHaveLength(1);
    arrive('甲');
    await tick();
    expect(sourceCalls.map((c) => c.args[1])).toEqual([{ name: '甲' }, { name: '丙' }]);
    arrive('丙');
    expect(await first).toEqual({ before: '甲' });
  });

  it('正在存时放弃修改：只丢还没交去存的字，排队的照样存', async () => {
    void rename('甲');
    await tick();
    editName('main', '打到一半');
    revertName('main');
    expect(entry()).toMatchObject({ text: '甲', busy: true, dirty: false });
    void rename('乙');
    editName('main', '丙');
    revertName('main');
    expect(entry()).toMatchObject({ text: '乙', busy: true, queued: '乙' });
    expect(sourceCalls).toHaveLength(1);
    arrive('甲');
    await tick();
    expect(sourceCalls[1].args[1]).toEqual({ name: '乙' });
  });

  it('回来时正在打字：排队的照样送，打下的字不动', async () => {
    void rename('甲');
    await tick();
    void rename('乙');
    editName('main', '丙');
    arrive('甲');
    await tick();
    expect(sourceCalls[1].args[1]).toEqual({ name: '乙' });
    expect(entry()).toMatchObject({ text: '丙', dirty: true, busy: true });
  });

  it('排队的那个送不出去（清空了）：撤销还是先存下的那次，原因写出来', async () => {
    const done = rename('甲');
    await tick();
    void rename(' ');
    arrive('甲');
    expect(await done).toEqual({ before: 'main' });
    expect(entry()).toMatchObject({ problem: { code: 'required' } });
  });

  it('没存进去的再交一次（Ctrl+S）：重名的只再写原因，别处让出名称后就送出去', async () => {
    await rename('backup');
    await commitName('main', { retry: true });
    expect(entry()).toMatchObject({ problem: { code: 'name-taken' } });
    expect(sourceCalls).toHaveLength(0);
    applySettingsEvent({
      items: [],
      modelSources: { ...TWO, sources: [TWO.sources[0], { ...TWO.sources[1], name: '别的' }] },
    });
    void commitName('main', { retry: true });
    await tick();
    expect(sourceCalls[0].args[1]).toEqual({ name: 'backup' });
  });

  it('别处把名称改成和没存下的字一样：这份字和原因清掉', async () => {
    const done = rename('狐狸');
    await tick();
    sourceCalls[0].fail(new ApiError('与核心服务的连接中断', 0));
    await done;
    applySettingsEvent({
      items: [],
      modelSources: { ...TWO, sources: [{ ...TWO.sources[0], name: '狐狸' }, TWO.sources[1]] },
    });
    expect(entry()).toBeUndefined();
  });

  it('回来时正在打字：不盖掉打下的字', async () => {
    const done = rename('甲');
    await tick();
    editName('main', '甲乙');
    arrive('甲');
    await done;
    expect(entry()).toMatchObject({ text: '甲乙', dirty: true, busy: false });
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
    editName('main', '改名');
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
