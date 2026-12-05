import { describe, expect, it } from 'vitest';
import { createGlideCtl } from './glide';

/* 悬停高亮的现场：列表元素和 .ll-glide 什么时候出现、换掉、卸掉，接上的总是现在这一对。
   attach 换成假的（记下接了哪一对、收拾了几次），元素用假的对象（不需要 DOM） */
const el = (name: string) => ({ name }) as unknown as HTMLElement;
function setup(sel = '.row') {
  const log: string[] = [];
  const ctl = createGlideCtl<HTMLElement>(sel, (l, g, s) => {
    const key = `${(l as unknown as { name: string }).name}+${(g as unknown as { name: string }).name} ${s}`;
    log.push('attach ' + key);
    return () => void log.push('off ' + key);
  });
  return { ctl, log };
}
const tick = () => Promise.resolve();

describe('悬停高亮的现场', () => {
  it('两个元素一起在：接上；只有一个在：不接', async () => {
    const { ctl, log } = setup();
    ctl.list.current = el('L1');
    await tick();
    expect(log).toEqual([]);
    ctl.glide.current = el('G1');
    await tick();
    expect(log).toEqual(['attach L1+G1 .row']);
  });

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

  it('列表换成别的元素：先收拾原来的、再接新的', async () => {
    const { ctl, log } = setup();
    ctl.glide.current = el('G1');
    ctl.list.current = el('L1');
    await tick();
    ctl.list.current = el('L2');
    await tick();
    expect(log).toEqual(['attach L1+G1 .row', 'off L1+G1 .row', 'attach L2+G1 .row']);
  });

  it('同一次提交里先卸后挂同一个元素（回调 ref 换了函数）：算没变，不重接', async () => {
    const { ctl, log } = setup();
    const l = el('L1'),
      g = el('G1');
    ctl.glide.current = g;
    ctl.list.current = l;
    await tick();
    ctl.list.current = null;
    ctl.list.current = l;
    ctl.glide.current = null;
    ctl.glide.current = g;
    await tick();
    expect(log).toEqual(['attach L1+G1 .row']);
  });

  it('同一个元素再写一次：不当作变化', async () => {
    const { ctl, log } = setup();
    const l = el('L1');
    ctl.glide.current = el('G1');
    ctl.list.current = l;
    await tick();
    ctl.list.current = l;
    await tick();
    expect(log).toEqual(['attach L1+G1 .row']);
  });

  it('选择器变了：重新接；没变：什么都不做', async () => {
    const { ctl, log } = setup('.a');
    ctl.glide.current = el('G1');
    ctl.list.current = el('L1');
    await tick();
    ctl.setSel('.a');
    await tick();
    expect(log).toEqual(['attach L1+G1 .a']);
    ctl.setSel('.b');
    await tick();
    expect(log).toEqual(['attach L1+G1 .a', 'off L1+G1 .a', 'attach L1+G1 .b']);
  });

  it('卸载收拾（detach）以后元素还在（严格模式里挂上又卸再挂）：sync 按现在的元素重新接', async () => {
    const { ctl, log } = setup();
    ctl.glide.current = el('G1');
    ctl.list.current = el('L1');
    await tick();
    ctl.detach();
    expect(log).toEqual(['attach L1+G1 .row', 'off L1+G1 .row']);
    ctl.sync();
    expect(log.at(-1)).toBe('attach L1+G1 .row');
  });

  it('读 current 和普通的 ref 一样：拿到最近写进去的', () => {
    const { ctl } = setup();
    const l = el('L1');
    expect(ctl.list.current).toBeNull();
    ctl.list.current = l;
    expect(ctl.list.current).toBe(l);
    ctl.list.current = null;
    expect(ctl.list.current).toBeNull();
  });
});
