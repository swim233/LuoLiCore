import { describe, expect, it } from 'vitest';
import type { Line, Session } from '../../model/nowModel';
import { foldSteps, isOpen, noteReplies, noteToggle, stepText } from './step-view';

const step = (extra: Partial<Line> = {}): Line => ({ id: 'x', kind: 'think', at: 0, ...extra });
const sess = (replyId: string, active: boolean, lines: Line[]) =>
  ({ convId: 'c', replyId, active, lines }) as Session;

describe('一步开没开', () => {
  const none = new Set<string>();

  it('整页里：打开时在回复的、打开期间开始的都展开；以前的、历史消息里的收着。卡片里都收着', () => {
    const old = step({ live: true, replyId: 'r1' });
    const cur = step({ live: true, replyId: 'r2' });
    const fresh = noteReplies(new Set(), [sess('r1', false, [old]), sess('r2', true, [cur])]);
    expect([isOpen(old, 'full', fresh), isOpen(cur, 'full', fresh)]).toEqual([false, true]);
    noteReplies(fresh, [sess('r3', true, [])]);
    expect(isOpen(step({ live: true, replyId: 'r3' }), 'full', fresh)).toBe(true);
    expect(isOpen(step({ replyId: 'r3' }), 'full', fresh)).toBe(false);
    expect(isOpen(cur, 'card', fresh)).toBe(false);
  });

  it('在卡片里点开的两边都开着，关掉整页也还在；在整页里点开的只管这一次，卡片里不跟着开', () => {
    const click = (l: Line, host: 'card' | 'full', open: boolean) => {
      noteToggle(l, host, { open });
      l.open = open;
    };
    const inCard = step();
    const inFull = step();
    const both = step();
    click(inCard, 'card', true);
    click(inFull, 'full', true);
    click(both, 'card', true);
    click(both, 'full', false);
    const seen = () =>
      [inCard, inFull, both].map((l) => [isOpen(l, 'card', none), isOpen(l, 'full', none)]);
    expect(seen()).toEqual([
      [true, true],
      [false, true],
      [false, false],
    ]);
    foldSteps([sess('r1', false, [inCard, inFull, both])]);
    expect(seen()).toEqual([
      [true, true],
      [false, false],
      [false, false],
    ]);
  });
});

it('一步怎么写', () => {
  const tool = { kind: 'tool', toolName: '抓取网页' } as const;
  expect(stepText(step({ ...tool, label: 'a.example' }))).toBe('抓取网页 · a.example');
  expect(stepText(step(tool))).toBe('抓取网页');
  expect(stepText(step())).toBe('思考中');
  expect(stepText(step({ done: true, sec: 3 }))).toBe('思考了 3 秒');
  expect(stepText(step({ done: true }))).toBe('思考过程');
  expect(stepText(step({ done: true, aborted: true }))).toBe('思考被中止');
});
