import { describe, expect, it } from 'vitest';
import { addGhost, dropGhost, placeGhosts, pruneGhosts } from './ghost-rules';
import type { Ghost } from './ghost-rules';

const g = (ref: string, after: string | null, done = true): Ghost => ({
  ref,
  after,
  height: 40,
  done,
});
const it_ = (...refs: string[]) => refs.map((ref) => ({ ref }));
const show = (slots: ReturnType<typeof placeGhosts<{ ref: string }>>) =>
  slots.map((s) => (s.kind === 'item' ? s.item.ref : `~${s.ghost.ref}`));

describe('删除后的占位', () => {
  it('占位排在它原来的位置：排在记下的那一格后面，排在最前面的在最前', () => {
    expect(show(placeGhosts(it_('a', 'c'), [g('b', 'a')]))).toEqual(['a', '~b', 'c']);
    expect(show(placeGhosts(it_('b', 'c'), [g('a', null)]))).toEqual(['~a', 'b', 'c']);
    expect(show(placeGhosts(it_('a', 'b'), [g('c', 'b')]))).toEqual(['a', 'b', '~c']);
  });

  it('接口还没回来（done 为假）或这一条又回来了（撤销）：不放占位', () => {
    expect(show(placeGhosts(it_('a', 'b', 'c'), [g('b', 'a', false)]))).toEqual(['a', 'b', 'c']);
    expect(show(placeGhosts(it_('a', 'b', 'c'), [g('b', 'a')]))).toEqual(['a', 'b', 'c']);
  });

  it('连着删几条：各在各的位置，相邻的几条占位依次排', () => {
    // a b c d 里先删 b、再删 c：b 的占位排在 a 后面，c 删的时候前一格是 b 的占位
    const ghosts = [g('b', 'a'), g('c', 'b')];
    expect(show(placeGhosts(it_('a', 'd'), ghosts))).toEqual(['a', '~b', '~c', 'd']);
  });

  it('往事排在列表最前面：删了往事，它的占位在最前（带着「往事」的标记）；接着删后面那条，占位排在往事的占位后面', () => {
    // 往事（编号 d1）和两条普通的记忆 a、b：先删往事、再删 a
    const gone: Ghost = { ...g('d1', null), digest: true };
    const slots = placeGhosts(it_('b'), [gone, g('a', 'd1')]);
    expect(show(slots)).toEqual(['~d1', '~a', 'b']);
    const first = slots[0];
    expect(first?.kind === 'ghost' && first.ghost.digest).toBe(true);
    // 往事撤销回来了：它的占位清掉，后面那条的占位仍在往事后面
    expect(show(placeGhosts(it_('d1', 'b'), [gone, g('a', 'd1')]))).toEqual(['d1', '~a', 'b']);
  });

  it('前一格找不到了（被别处删掉）：不显示这一条占位', () => {
    expect(show(placeGhosts(it_('c'), [g('b', 'a')]))).toEqual(['c']);
  });

  it('去掉一条占位：后面的占位接到它前面那一格后面，位置不乱', () => {
    const ghosts = [g('b', 'a'), g('c', 'b')];
    const left = dropGhost(ghosts, 'b');
    expect(left.map((x) => [x.ref, x.after])).toEqual([['c', 'a']]);
    expect(show(placeGhosts(it_('a', 'd'), left))).toEqual(['a', '~c', 'd']);
    // 没有这一条：原样
    expect(dropGhost(ghosts, 'z')).toEqual(ghosts);
  });

  it('同一个编号再记一次（删了、撤销、又删）换成新的；撤销回来的占位清掉', () => {
    const once = addGhost([g('b', 'a', false)], g('b', 'x'));
    expect(once).toHaveLength(1);
    expect(once[0].after).toBe('x');
    expect(
      pruneGhosts([g('b', 'a'), g('c', 'b', false)], ['a', 'b', 'c']).map((x) => x.ref),
    ).toEqual(['c']);
  });
});
