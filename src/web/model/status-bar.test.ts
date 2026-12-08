import { describe, expect, it } from 'vitest';
import { barView, fmtElapsed, lastReplyHint, sameBar, streamTail } from './status-bar';
import type { Snap, State } from './status';

const snap = (state: State, over: Partial<Snap> = {}): Snap => ({
  state,
  count: 0,
  list: [],
  tgEnabled: true,
  ended: null,
  ...over,
});
const NOW = new Date(2026, 11, 9, 15, 30).getTime();
const input = (s: Snap, over: { down?: boolean; lastReplyAt?: number } = {}) => ({
  snap: s,
  down: false,
  lastReplyAt: 0,
  now: NOW,
  ...over,
});

describe('状态钮的五种样子', () => {
  it('空闲：写「空闲」，还没有过回复时没有后面那一句', () => {
    const v = barView(input(snap('idle')));
    expect(v).toMatchObject({ kind: 'idle', text: '空闲', tone: 'calm' });
    expect(v.hint).toBeUndefined();
  });
  it('空闲：有过回复时带上「上次回复…」', () => {
    const v = barView(input(snap('idle'), { lastReplyAt: NOW - 20 * 60e3 }));
    expect(v.hint).toBe('上次回复在 20 分钟前');
  });
  it('工作中的五种状态都是金色的一条，状态的字照「此刻」的，调用工具带工具名', () => {
    const one = { count: 1, list: [{ id: 'c1', title: '读书会', state: 'thinking' as State }] };
    for (const [s, text] of [
      ['waiting', '等待合并'],
      ['thinking', '思考中'],
      ['replying', '回复中'],
      ['retry', '重试中'],
    ] as const) {
      const v = barView(input(snap(s, one)));
      expect(v).toMatchObject({ kind: 'work', text, tone: 'gold', where: '读书会', convId: 'c1' });
    }
    expect(barView(input(snap('tool', { ...one, tool: '搜索' }))).text).toBe('调用 搜索');
    expect(barView(input(snap('tool', one))).text).toBe('调用 工具');
  });
  it('几个会话同时在回复：写「N 个会话」，不指向某一个会话', () => {
    const v = barView(
      input(
        snap('replying', {
          count: 2,
          list: [
            { id: 'a', title: '读书会', state: 'replying' },
            { id: 'b', title: '周末打球', state: 'thinking' },
          ],
        }),
      ),
    );
    expect(v).toMatchObject({ kind: 'work', where: '2 个会话' });
    expect(v.convId).toBeUndefined();
  });
  it('出错：出错的颜色，只写「出错」', () => {
    expect(barView(input(snap('error', { count: 1 })))).toMatchObject({
      kind: 'error',
      text: '出错',
      tone: 'red',
    });
  });
  it('离线：连不上 Telegram，照现有的说法', () => {
    expect(barView(input(snap('offline')))).toMatchObject({
      kind: 'offline',
      text: '离线',
      tone: 'calm',
    });
  });
  it('连接中断优先于别的状态', () => {
    for (const s of ['idle', 'offline', 'replying', 'error'] as const) {
      const v = barView(input(snap(s, { count: 1 }), { down: true }));
      expect(v).toMatchObject({ kind: 'down', text: '连接中断', tone: 'red' });
    }
  });
});

describe('上次回复那一句', () => {
  it('没有过回复时没有', () => {
    expect(lastReplyHint(0, NOW)).toBeUndefined();
  });
  it('今天之内写多久之前', () => {
    expect(lastReplyHint(NOW - 30e3, NOW)).toBe('刚刚回复过');
    expect(lastReplyHint(NOW - 5 * 60e3, NOW)).toBe('上次回复在 5 分钟前');
    expect(lastReplyHint(NOW - 3 * 3600e3, NOW)).toBe('上次回复在 3 小时前');
  });
  it('更早的写时间：昨天写「昨天」，再早写月日和时分', () => {
    const yesterday = new Date(2026, 11, 8, 23, 50).getTime();
    expect(lastReplyHint(yesterday, NOW)).toBe('上次回复于昨天');
    const earlier = new Date(2026, 11, 3, 9, 5).getTime();
    expect(lastReplyHint(earlier, NOW)).toBe('上次回复于 12-03 09:05');
  });
  it('不在今年的带年：日期、时间前面空一格', () => {
    const lastYear = new Date(2025, 11, 31, 23, 59).getTime();
    expect(lastReplyHint(lastYear, NOW)).toBe('上次回复于 2025-12-31 23:59');
  });
  it('跨过零点：昨晚的回复哪怕只隔了半小时也写时间，不写「30 分钟前」', () => {
    const now = new Date(2026, 11, 9, 0, 10).getTime();
    const at = new Date(2026, 11, 8, 23, 40).getTime();
    expect(lastReplyHint(at, now)).toBe('上次回复于昨天');
  });
});

describe('正在输出的那一句', () => {
  it('取最后一个非空的行，空白合成一个空格', () => {
    expect(streamTail('第一行\n\n  第二行   有空格 \n')).toBe('第二行 有空格');
  });
  it('只留最后的部分，不在字中间切开', () => {
    const s = '一二三四五六七八九十';
    expect(streamTail(s, 4)).toBe('七八九十');
    expect(streamTail('😀😀😀😀😀', 2)).toBe('😀😀');
  });
  it('没有字时是空的', () => {
    expect(streamTail('')).toBe('');
    expect(streamTail(' \n ')).toBe('');
  });
});

describe('用时', () => {
  it('不到 60 秒写 x.x 秒，向下取到 0.1 秒', () => {
    expect(fmtElapsed(4200)).toBe('4.2 秒');
    expect(fmtElapsed(0)).toBe('0.0 秒');
    expect(fmtElapsed(59_990)).toBe('59.9 秒');
    expect(fmtElapsed(-5)).toBe('0.0 秒');
  });
  it('更长写 x 分 y 秒', () => {
    expect(fmtElapsed(60_000)).toBe('1 分 0 秒');
    expect(fmtElapsed(125_900)).toBe('2 分 5 秒');
  });
});

describe('样子有没有变', () => {
  it('种类、字、后面的小字、所在会话、颜色都一样才算没变', () => {
    const a = barView(input(snap('idle')));
    expect(sameBar(a, barView(input(snap('idle'))))).toBe(true);
    expect(sameBar(a, barView(input(snap('idle'), { lastReplyAt: NOW - 1e6 })))).toBe(false);
    expect(sameBar(a, barView(input(snap('offline'))))).toBe(false);
  });
});
