import { beforeEach, describe, expect, it } from 'vitest';
import type { ModelSourcesState } from '../../server/types';
import { ApiError } from './api';
import { draftCount } from './drafts';
import { link } from './link';
import { settings } from './settings';
import {
  addToForm,
  commitName,
  editName,
  fetchModels,
  moveSource,
  patchSource,
  probeAdd,
  probeSource,
  removeModel,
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

  it('移除模型的撤销：连同指着它的用途一起改回', async () => {
    const done = removeModel('main', 'demo-large');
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
    expect(methods()).toEqual(['removeModels', 'addModels', 'choose']);
    expect(shownSources()!.purposes.caption).toEqual({ source: 'main', model: 'demo-large' });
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

  it('不合规的不送，字和原因留着、只能放弃："  "', async () => {
    await rename('  ');
    expect(entry()).toMatchObject({ text: '  ', problem: { code: 'required' }, retry: false });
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

  it('测试连接：用填的接口和第一个模型，不带来源；没填地址、没有模型时不送', async () => {
    const probe = () => sources.get().add.probe;
    expect(await probeAdd()).toBe('baseURL');
    setAdd('baseURL', ' https://c.test/v1 ');
    await probeAdd();
    expect(probe().phase).toBe('invalid');
    expect(sourceCalls).toEqual([]);
    fill();
    expect(probe()).toEqual({ phase: 'idle' });
    const done = probeAdd();
    await tick();
    expect(sourceCalls[0].args).toEqual([{ baseURL: 'https://c.test/v1', model: 'demo-chat' }]);
    sourceCalls[0].ok({ ok: true, model: 'demo-chat', durationMs: 812 });
    await done;
    expect(probe()).toEqual({ phase: 'ok', model: 'demo-chat', seconds: '0.8' });
  });

  it('测的过程中改了密钥：回来的结果作废', async () => {
    fill();
    const done = probeAdd();
    await tick();
    setAdd('apiKey', 'k');
    sourceCalls[0].ok({ ok: true, model: 'demo-chat', durationMs: 812 });
    await done;
    expect(sources.get().add.probe).toEqual({ phase: 'idle' });
  });
});

describe('获取模型列表', () => {
  const listed = { result: 'ok', models: [{ id: 'demo-new' }] };

  it('取的过程中改了地址：回来的结果作废', async () => {
    setAdd('baseURL', 'https://c.test/v1');
    const done = fetchModels('main');
    await tick();
    setDraft('main', 'baseURL', 'https://x.test');
    sourceCalls[0].ok(listed);
    await done;
    expect(sources.get().adder).toEqual({ phase: 'idle' });
  });
});
