import { describe, expect, it } from 'vitest';
import {
  checkField,
  choiceOf,
  choiceOptions,
  choiceValue,
  draftValues,
  usingSource,
} from './sources-rules';
import { modelSource } from './test-kit';

/* 模型来源的纯逻辑。发请求的那些操作在 sources.test.ts */

describe('草稿', () => {
  const source = modelSource('main');

  it('送出去的值：文字去掉首尾空白，清除送空字符串，附加请求头照原样', () => {
    const drafts = { baseURL: ' https://b.test ', apiKey: null, headers: '\nX-A: 1 ' };
    expect(draftValues(drafts, source)).toEqual({
      baseURL: 'https://b.test',
      apiKey: '',
      headers: '\nX-A: 1 ',
    });
  });

  it('自己先查 name「BACKUP」', () => {
    expect(checkField('name', 'BACKUP', ['backup'])).toEqual({ code: 'name-taken' });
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
});
