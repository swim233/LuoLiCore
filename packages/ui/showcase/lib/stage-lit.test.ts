import { describe, expect, it } from 'vitest';
import { CATEGORIES } from '../entries';
import { CATEGORY_HUE } from './stage-lit';

describe('这一页的光', () => {
  it('每个组件类别都有颜色（entries.tsx 里的类别 id 对着查，少一个就挂）', () => {
    const ids = CATEGORIES.map((c) => c.id).filter((id) => id !== 'base');
    for (const id of ids) expect(CATEGORY_HUE[id], id).toBeTruthy();
  });
});
