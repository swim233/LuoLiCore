import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PROFILE_LABELS, useProfileLabels } from './overlay/ProfileCard';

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
});
