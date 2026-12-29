import { describe, expect, it } from 'vitest';
import { syncOpen } from './fold-sync';

describe('折叠的开合和浏览器自己的开合对上', () => {
  it('不受控：查找命中把收着的打开了 → 记着的跟着改成开，并通知一次', () => {
    expect(syncOpen({ dom: true, now: false, controlled: false })).toEqual({
      adopt: true,
      notify: true,
    });
  });
});
