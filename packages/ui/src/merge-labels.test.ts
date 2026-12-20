import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LABELS, resolveLabels } from './chat/labels';
import { mergeLabels } from './merge-labels';
import { DEFAULT_PROFILE_LABELS, useProfileLabels } from './overlay/ProfileCard';
import { DEFAULT_VIEWER_LABELS, useViewerLabels } from './overlay/viewer/labels';

/* 组件里的 hook 放进服务端渲染里跑一遍（不需要 DOM），拿到它给出的那份文案 */
function labelsOf<T>(use: () => T): T {
  let got: T | undefined;
  function Probe() {
    got = use();
    return null;
  }
  renderToStaticMarkup(h(Probe));
  return got as T;
}

describe('写死的话只写要换的几条：值是 undefined 的键不盖默认的', () => {
  it('资料卡：某项传 undefined 时用默认的，别的照换', () => {
    const L = labelsOf(() => useProfileLabels({ copied: undefined, retry: '再试' }));
    expect(L.copied).toBe(DEFAULT_PROFILE_LABELS.copied);
    expect(L.retry).toBe('再试');
    expect(L.missing).toBe(DEFAULT_PROFILE_LABELS.missing);
  });
  it('资料卡：不给、给空的、只给 undefined 的，都是默认的那个对象', () => {
    expect(labelsOf(() => useProfileLabels())).toBe(DEFAULT_PROFILE_LABELS);
    expect(labelsOf(() => useProfileLabels({}))).toBe(DEFAULT_PROFILE_LABELS);
    expect(labelsOf(() => useProfileLabels({ error: undefined }))).toBe(DEFAULT_PROFILE_LABELS);
  });
  it('看图层：同样', () => {
    const L = labelsOf(() => useViewerLabels({ close: undefined, next: 'Next' }));
    expect(L.close).toBe(DEFAULT_VIEWER_LABELS.close);
    expect(L.next).toBe('Next');
    expect(labelsOf(() => useViewerLabels())).toBe(DEFAULT_VIEWER_LABELS);
    expect(labelsOf(() => useViewerLabels({ prev: undefined }))).toBe(DEFAULT_VIEWER_LABELS);
  });
  it('聊天内容：同样', () => {
    const L = resolveLabels({ copy: undefined, copied: 'Done' });
    expect(L.copy).toBe(DEFAULT_LABELS.copy);
    expect(L.copied).toBe('Done');
    expect(resolveLabels({ copy: undefined })).toBe(DEFAULT_LABELS);
  });
});

describe('mergeLabels', () => {
  const defaults = { a: '甲', b: '乙', c: (n: number) => `丙${n}` };
  it('不给默认值那个对象本身的内容：不改它', () => {
    const before = { ...defaults };
    mergeLabels(defaults, { a: 'A' });
    expect(defaults).toEqual(before);
  });
  it('换的几条生效，没换的用默认的，函数也能换', () => {
    const L = mergeLabels(defaults, { a: 'A', c: (n) => `C${n}` });
    expect(L.a).toBe('A');
    expect(L.b).toBe('乙');
    expect(L.c(2)).toBe('C2');
  });
  it('给的就是默认值那个对象时，原样返回', () => {
    expect(mergeLabels(defaults, defaults)).toBe(defaults);
  });
});
