import { describe, expect, it } from 'vitest';
import { createGlideCtl } from './glide';

/* 悬停高亮的现场：列表元素和 .ll-glide 什么时候出现、换掉、卸掉，接上的总是现在这一对。
   attach 换成假的（记下接了哪一对、收拾了几次），元素用假的对象（不需要 DOM） */
const el = (name: string) => ({ name }) as unknown as HTMLElement;
function setup() {
  const log: string[] = [];
  const ctl = createGlideCtl<HTMLElement>('.row', (l, g, s) => {
    const key = `${(l as unknown as { name: string }).name}+${(g as unknown as { name: string }).name} ${s}`;
    log.push('attach ' + key);
    return () => void log.push('off ' + key);
  });
  return { ctl, log };
}
const tick = () => Promise.resolve();

describe('悬停高亮的现场', () => {
  it('列表晚于挂载才出现（设置卡片 1×1 调成 2×2）：出现的那一刻接上；又卸掉（调回 1×1）：收拾干净；再出现：重新接', async () => {
    const { ctl, log } = setup();
    ctl.sync(); // 挂载时什么都没有
    expect(log).toEqual([]);
    ctl.glide.current = el('G1');
    ctl.list.current = el('L1');
    await tick();
    expect(log).toEqual(['attach L1+G1 .row']);
    ctl.glide.current = null;
    ctl.list.current = null;
    await tick();
    expect(log).toEqual(['attach L1+G1 .row', 'off L1+G1 .row']);
    ctl.glide.current = el('G2');
    ctl.list.current = el('L2');
    await tick();
    expect(log.at(-1)).toBe('attach L2+G2 .row');
    expect(log.filter((x) => x.startsWith('attach'))).toHaveLength(2);
  });
});
