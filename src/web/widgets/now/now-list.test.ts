import { describe, expect, it } from 'vitest';
import type { Line, Session } from '../../model/nowModel';
import { outcomeText, pickCard, replyOf } from './now-list';

const line = (kind: Line['kind'], at: number, extra: Partial<Line> = {}): Line => ({
  id: `${kind}${at}`,
  kind,
  at,
  ...extra,
});
const sess = (id: string, extra: Partial<Session> = {}): Session =>
  ({
    convId: id,
    title: id,
    web: false,
    lines: [],
    started: 0,
    active: false,
    cur: null,
    think: null,
    tools: new Map(),
    rows: new Set(),
    steps: 0,
    ...extra,
  }) as Session;

describe('状态怎么写', () => {
  it('outcomeText：已回复、未回复、已中止、出错', () => {
    expect(outcomeText('end')).toBe('已回复');
    expect(outcomeText('discard')).toBe('未回复');
    expect(outcomeText('cancel')).toBe('未回复');
    expect(outcomeText('abort')).toBe('已中止');
    expect(outcomeText('error')).toBe('出错');
    expect(outcomeText(undefined)).toBe('已回复');
  });
});

describe('replyOf：右栏「这次回复」的各项', () => {
  const base = (extra: Partial<Session>) =>
    sess('c', {
      lines: [
        line('user', 100, { name: '小明' }),
        line('status', 200, { text: '等待合并' }),
        line('tool', 210, { toolName: '抓取网页', label: 'a.example', ms: 600, ok: true }),
        line('tool', 220, { toolName: '新增记忆', label: 'x', ms: 0, ok: true }),
        line('luoli', 230, { text: '好' }),
      ],
      ...extra,
    });
  it('结束了：触发的人、开始、用时和用量来自结束的事件，步数是见到的最大一步，工具是这次回复里的', () => {
    const v = replyOf(
      base({
        replyAt: 200,
        steps: 3,
        result: { kind: 'end', ms: 4200, usage: { input: 1798, cache: 768, output: 75 } },
      }),
      9999,
    );
    expect(v.trigger).toBe('小明');
    expect(v.startAt).toBe(200);
    expect(v.durationMs).toBe(4200);
    expect(v.steps).toBe(3);
    expect(v.usage).toEqual({ input: 1798, cache: 768, output: 75 });
    expect(v.tools.map((t) => t.toolName)).toEqual(['抓取网页', '新增记忆']);
  });
  it('进行中：用时是现在减发出请求的时间（不含等待合并），用量还没有', () => {
    const v = replyOf(base({ active: true, replyAt: 200, requestAt: 2400, steps: 2 }), 3300);
    expect(v.durationMs).toBe(900);
    expect(v.startAt).toBe(200);
    expect(v.usage).toBeNull();
    expect(v.steps).toBe(2);
  });
  it('有触发时间的会话不用历史消息的数（那是上一次回复的）', () => {
    const v = replyOf(
      base({ replyAt: 200, active: true, seedReply: { usage: { input: 1 }, steps: 9 } }),
      300,
    );
    expect(v.usage).toBeNull();
    expect(v.steps).toBeNull();
  });
});

describe('pickCard：卡片看哪个会话', () => {
  const a = { convId: 'a', active: false };
  const b = { convId: 'b', active: true };
  const c = { convId: 'c', active: true };
  it('没点过时看后开始回复的，都停着时看最近结束的，再没有看服务说的上次回复所在的', () => {
    expect(pickCard(null, [b, c, a], [b, c, a], 'x')).toBe('c');
    expect(pickCard(null, [a], [a], 'x')).toBe('a');
    expect(pickCard(null, [], [], 'x')).toBe('x');
  });
  it('点过标签的一直看它；在整页里点过、不在标签里的，有会话开始回复就让出来', () => {
    expect(pickCard('b', [b, c], [b, c], null)).toBe('b');
    expect(pickCard('old', [a], [a, { convId: 'old' }], null)).toBe('old');
    expect(pickCard('old', [a, b], [a, b, { convId: 'old' }], null)).toBe('b');
    expect(pickCard('gone', [a], [a], null)).toBe('a');
  });
});
