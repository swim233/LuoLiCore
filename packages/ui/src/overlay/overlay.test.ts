import { describe, expect, it } from 'vitest';

/* 这里是 node 环境，没有 window、document：import 入口能成功，说明加载时不碰 DOM */
describe('@luoli/ui/overlay 在没有 DOM 的环境里', () => {
  it('toast() 给了 id 就用这个 id（原地更新靠它）', async () => {
    const { toast } = await import('./index');
    expect(toast('第一次', { id: 'same' })).toBe('same');
    expect(toast('第二次', { id: 'same' })).toBe('same');
    toast.dismiss();
  });
});
