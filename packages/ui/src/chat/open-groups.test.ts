import { describe, expect, it } from 'vitest';
import { openMark, openPlan, slotOf } from './open-groups';
import type { ChatFile, ChatPart } from './types';

const img = (src: string, w = 100, h = 80): ChatPart => ({
  kind: 'image',
  info: { src, width: w, height: h },
});
const tool = (
  name: string,
  srcs: (string | null)[],
  state: 'ok' | 'running' | 'error' = 'ok',
): ChatPart => ({
  kind: 'tool',
  name,
  label: '',
  state,
  input: {},
  images: srcs.map((s) => (s ? { src: s } : null)),
});
const file = (kind: ChatFile['kind'], name: string, src?: string): ChatFile => ({
  kind,
  name,
  meta: '',
  src,
  download: src ? src + '?download=' + name : undefined,
});
const files = (groups: ChatFile[][], caption?: string): ChatPart => ({
  kind: 'files',
  groups: groups.map((files) => ({ kind: 'album', files })),
  caption,
});

describe('点开看大图：一组图怎么取', () => {
  it('图片块和工具结果里的图连着按先后排成一组，中间的文字、思考不打断', () => {
    const plan = openPlan([
      img('a'),
      { kind: 'text', text: '看看这个' },
      img('b'),
      tool('抓取网页', ['c', 'd']),
    ]);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]!.map((g) => g.src)).toEqual(['a', 'b', 'c', 'd']);
    expect(plan.at.get(slotOf(0))).toEqual([0, 0]);
    expect(plan.at.get(slotOf(2))).toEqual([0, 1]);
    expect(plan.at.get(slotOf(3, 0))).toEqual([0, 2]);
    expect(plan.at.get(slotOf(3, 1))).toEqual([0, 3]);
  });

  it('工具结果里的图带工具的显示名；没成功的调用里的图不算', () => {
    const plan = openPlan([
      tool('抓取网页', ['c']),
      tool('抓取网页', ['x'], 'error'),
      tool('别的', ['y'], 'running'),
    ]);
    expect(plan.groups[0]).toEqual([
      { src: 'c', width: undefined, height: undefined, tool: '抓取网页' },
    ]);
    expect(plan.at.has(slotOf(1, 0))).toBe(false);
    expect(plan.at.has(slotOf(2, 0))).toBe(false);
  });

  it('读不到的图（没有信息、没有地址）不进组，后面的序号往前补', () => {
    const plan = openPlan([
      { kind: 'image', info: null },
      { kind: 'image', info: undefined },
      img('a'),
      tool('t', [null, 'b']),
    ]);
    expect(plan.groups[0]!.map((g) => g.src)).toEqual(['a', 'b']);
    expect(plan.at.has(slotOf(0))).toBe(false);
    expect(plan.at.get(slotOf(2))).toEqual([0, 0]);
    expect(plan.at.get(slotOf(3, 1))).toEqual([0, 1]);
  });

  it('她发出的文件：一个文件块里的图片和动图是一组，视频、音频、文档不进组，没保存的不进组', () => {
    const plan = openPlan([
      files(
        [
          [
            file('image', '1.jpg', '/f/1'),
            file('video', 'v.mp4', '/f/v'),
            file('image', '2.jpg', '/f/2'),
          ],
          [
            file('animation', '3.gif', '/f/3'),
            file('image', 'gone.jpg'),
            file('document', 'a.pdf', '/f/a'),
          ],
        ],
        '三张图',
      ),
    ]);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]!.map((g) => g.name)).toEqual(['1.jpg', '2.jpg', '3.gif']);
    expect(plan.groups[0]![0]).toMatchObject({
      src: '/f/1',
      download: '/f/1?download=1.jpg',
      caption: '三张图',
    });
    expect(plan.at.get(slotOf(0, 0, 0))).toEqual([0, 0]);
    expect(plan.at.has(slotOf(0, 0, 1))).toBe(false);
    expect(plan.at.get(slotOf(0, 0, 2))).toEqual([0, 1]);
    expect(plan.at.get(slotOf(0, 1, 0))).toEqual([0, 2]);
    expect(plan.at.has(slotOf(0, 1, 1))).toBe(false);
  });

  it('几个文件块、再加消息里的图，各是各的一组，按第一次出现的先后编号', () => {
    const plan = openPlan([
      files([[file('image', 'a.jpg', '/f/a')]]),
      img('m'),
      files([[file('image', 'b.jpg', '/f/b')]]),
      tool('t', ['n']),
    ]);
    expect(plan.groups.map((g) => g.map((x) => x.src))).toEqual([['/f/a'], ['m', 'n'], ['/f/b']]);
    expect(plan.at.get(slotOf(0, 0, 0))).toEqual([0, 0]);
    expect(plan.at.get(slotOf(1))).toEqual([1, 0]);
    expect(plan.at.get(slotOf(2, 0, 0))).toEqual([2, 0]);
    expect(plan.at.get(slotOf(3, 0))).toEqual([1, 1]);
  });

  it('只有视频的文件块、没有图的消息：没有组', () => {
    expect(openPlan([files([[file('video', 'v.mp4', '/f/v')]])]).groups).toEqual([]);
    expect(openPlan([{ kind: 'text', text: 'hi' }]).groups).toEqual([]);
    expect(openPlan([]).at.size).toBe(0);
  });

  it('小图的标记是「组号:序号」', () => {
    expect(openMark(2, 3)).toBe('2:3');
  });
});
