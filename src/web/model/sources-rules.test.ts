import { describe, expect, it } from 'vitest';
import type { ModelSourcesState } from '../../server/types';
import { ApiError } from './api';
import {
  applyOp,
  checkField,
  choiceOf,
  choiceOptions,
  choiceValue,
  dragAt,
  draftValues,
  draftedFields,
  failureText,
  fieldRejection,
  listFailureText,
  listedInfo,
  movedIds,
  pauseMinutes,
  searchModels,
  toModel,
  usingSource,
} from './sources-rules';
import { modelSource } from './test-kit';

/* 模型来源的纯逻辑：点了就存的改动怎么叠到显示上、拖到第几个、草稿和自己先查的几条、没存进去时写什么、下拉框和模型列表里的字 */

const state = (): ModelSourcesState => ({
  sources: [
    modelSource('main', {
      models: [
        { id: 'demo-chat', contextLimit: null, images: true },
        { id: 'demo-large', contextLimit: 128000, images: true },
      ],
    }),
    modelSource('backup'),
  ],
  purposes: {
    caption: { source: 'main', model: 'demo-large' },
    title: { source: 'main', model: 'demo-large' },
    worker: { source: 'backup', model: 'demo-chat' },
  },
});

describe('点了就存的改动叠到显示上', () => {
  it('调先后照给的 id；叠两次和叠一次一样', () => {
    const op = { t: 'order', ids: ['backup', 'main'] } as const;
    const once = applyOp(state(), { ...op, ids: [...op.ids] });
    expect(once.sources.map((s) => s.id)).toEqual(['backup', 'main']);
    expect(applyOp(once, { ...op, ids: [...op.ids] })).toEqual(once);
  });

  it('关掉支持图片：只有图片描述改回与回复相同', () => {
    const next = applyOp(state(), {
      t: 'model',
      id: 'main',
      model: 'demo-large',
      patch: { images: false },
    });
    expect(Object.keys(next.purposes)).toEqual(['title', 'worker']);
  });

  it('移除模型、删除来源：指着它的用途一起改回；当前的模型不移除', () => {
    const removed = applyOp(state(), {
      t: 'remove-models',
      id: 'main',
      models: ['demo-chat', 'demo-large'],
    });
    expect(removed.sources[0].models.map((m) => m.id)).toEqual(['demo-chat']);
    expect(Object.keys(removed.purposes)).toEqual(['worker']);
    const gone = applyOp(state(), { t: 'remove', id: 'backup' });
    expect(Object.keys(gone.purposes)).toEqual(['caption', 'title']);
  });

  it('加模型：已经有的跳过、不改它；没写上限的是不限、支持图片', () => {
    const next = applyOp(state(), {
      t: 'add-models',
      id: 'main',
      models: [{ id: 'demo-large', contextLimit: 1000 }, { id: 'demo-new' }],
    });
    expect(next.sources[0].models.slice(1)).toEqual([
      { id: 'demo-large', contextLimit: 128000, images: true },
      { id: 'demo-new', contextLimit: null, images: true },
    ]);
  });
});

describe('调先后', () => {
  it('挪到别的位置给出新次序；出界、没挪是 null', () => {
    expect(movedIds(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(movedIds(['a', 'b'], 0, -1)).toBeNull();
    expect(movedIds(['a', 'b'], 1, 2)).toBeNull();
    expect(movedIds(['a', 'b'], 1, 1)).toBeNull();
  });

  const rows = [0, 1, 2].map((i) => ({ top: i * 50, height: 50 }));
  it.each([
    ['没过中线不换', 0, 20, { dy: 20, to: 0 }],
    ['下边过了下一行的中线换一个', 0, 30, { dy: 30, to: 1 }],
    ['拖过头夹在最后一行，换到最后', 0, 500, { dy: 100, to: 2 }],
    ['往上看上边，夹在第一行', 2, -500, { dy: -100, to: 0 }],
  ])('拖动：%s', (_name, from, moved, want) => {
    expect(dragAt(rows, from, moved)).toEqual(want);
  });
});

describe('草稿', () => {
  const source = modelSource('main');
  it('和存着的一样、只开了密钥的输入框不算；清除算；次序是地址、API key、附加请求头', () => {
    const drafts = { headers: null, apiKey: '  ', baseURL: 'https://b.test' };
    expect(draftedFields(drafts, source)).toEqual(['baseURL', 'headers']);
  });

  it('送出去的值：文字去掉首尾空白，清除送空字符串，附加请求头照原样', () => {
    const drafts = { baseURL: ' https://b.test ', apiKey: null, headers: '\nX-A: 1 ' };
    expect(draftValues(drafts, source)).toEqual({
      baseURL: 'https://b.test',
      apiKey: '',
      headers: '\nX-A: 1 ',
    });
  });

  it.each([
    ['name', '  ', 'required'],
    ['name', 'BACKUP', 'name-taken'],
    ['baseURL', '', 'required'],
    ['baseURL', 'not a url', 'url-bad'],
    ['baseURL', 'ftp://a.test', 'url-scheme'],
  ] as const)('自己先查 %s「%s」', (name, value, code) => {
    expect(checkField(name, value, ['backup'])).toEqual({ code });
  });

  it('核心服务不收：认得的代号换成面板的说法，别的带原话；没有这一项是 undefined', () => {
    const problems = [
      { name: 'name', code: 'name-taken', text: '名称重复' },
      { name: 'apiKey', code: 'too-long', text: '太长了' },
    ] as const;
    expect(fieldRejection('name', [...problems])).toEqual({ code: 'name-taken' });
    expect(fieldRejection('apiKey', [...problems])).toEqual({ code: 'rejected', detail: '太长了' });
    expect(fieldRejection('baseURL', [...problems])).toBeUndefined();
  });
});

describe('点了就存的改动没存进去时写什么', () => {
  const rejected = (code: 'order-stale' | 'too-long', text: string) =>
    new ApiError('有项不合规', 400, [{ name: 'ids', code, text }]);
  it.each([
    ['连不上', new ApiError('与核心服务的连接中断', 0), '未保存：核心服务未响应'],
    [
      '说来源本身的：照核心服务的话',
      rejected('order-stale', '来源已有变动，请重新调整顺序'),
      '来源已有变动，请重新调整顺序',
    ],
    ['别的不合规', rejected('too-long', '太长了'), '未保存：核心服务未接受此值（太长了）'],
    [
      '没写进文件',
      new ApiError('设置未保存：设置文件写入失败', 500),
      '设置未保存：设置文件写入失败',
    ],
  ])('%s', (_name, error, want) => {
    expect(failureText(error)).toBe(want);
  });
});

describe('下拉框和模型列表', () => {
  it('用途的选项值换得回来源和模型（名字里带斜杠也行）；图片描述里不支持图片的不能选', () => {
    const choice = { source: 'main', model: 'org/model' };
    expect(choiceOf(choiceValue(choice))).toEqual(choice);
    expect(choiceOf(choiceValue(undefined))).toBeNull();
    const noImages = modelSource('main', {
      models: [{ id: 'demo-mini', contextLimit: null, images: false }],
    });
    expect(choiceOptions([noImages], 'caption')[1]).toMatchObject({
      source: 'main',
      model: 'demo-mini',
      disabled: true,
      hint: '不支持图片',
    });
    expect(choiceOptions([noImages], 'title')[1]).toMatchObject({ disabled: false });
  });

  it('名单里只写接口给了的；勾选的照着填，没给的不限、支持图片', () => {
    expect(listedInfo({ id: 'a', contextLimit: 1048000, images: false })).toBe(
      '1048k · 不支持图片',
    );
    expect(listedInfo({ id: 'a' })).toBe('');
    expect(toModel({ id: 'a' })).toEqual({ id: 'a', contextLimit: null, images: true });
  });

  it('搜索不分大小写，按包含匹配', () => {
    const list = [{ id: 'Demo-Chat' }, { id: 'demo-large' }];
    expect(searchModels(list, ' chat ')).toEqual([list[0]]);
    expect(searchModels(list, '')).toBe(list);
  });

  it('列表没取到：三种说法', () => {
    expect(listFailureText({ result: 'unsupported' })).toBe('此接口未提供模型列表，请手动填写。');
    expect(listFailureText({ result: 'empty' })).toBe('模型列表为空，请手动填写。');
    expect(listFailureText({ result: 'failed', error: '30 秒内未完成' })).toBe(
      '无法获取模型列表：30 秒内未完成',
    );
  });
});

describe('暂停', () => {
  const until = '2026-12-26T08:05:00.000Z';
  const paused = { until, failure: 'unreachable' } as const;

  it('此刻先用的是照先后第一个没有暂停的，都暂停着时是第一个', () => {
    const [a, b, c] = [modelSource('a', { paused }), modelSource('b'), modelSource('c')];
    expect(usingSource([a, b, c])).toBe('b');
    expect(usingSource([c, a, b])).toBe('c');
    expect(usingSource([a, { ...b, paused }, { ...c, paused }])).toBe('a');
  });

  it('剩几分钟往上取整，最少写 1', () => {
    const at = (iso: string) => pauseMinutes(until, Date.parse(iso));
    expect(at('2026-12-26T08:00:00.000Z')).toBe(5);
    expect(at('2026-12-26T08:01:00.001Z')).toBe(4);
    expect(at('2026-12-26T08:04:59.000Z')).toBe(1);
    expect(at('2026-12-26T08:06:00.000Z')).toBe(1);
  });
});
