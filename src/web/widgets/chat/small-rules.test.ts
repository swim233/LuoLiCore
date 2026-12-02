import { describe, expect, it } from 'vitest';
import { endMark, latestReply, plainOf, smallLines, smallNote } from './small-rules';

/* 历史里的消息 at 是写入的时刻；进行中的回复 end 是结束的时刻（还在生成是 null） */
const row = (id: string, role: string, event = false, at = 0) => ({ id, role, event, at });
const req = (id: string, end: number | null) => ({ id, end });
const isEvent = (r: { event: boolean }) => r.event;
const at = { row: (r: { at: number }) => r.at, req: (q: { end: number | null }) => q.end };

describe('最近的一句取哪一条', () => {
  it('这个标签页发的、还没写进历史的回复优先，有几个取最后一个', () => {
    const rows = [row('a', 'user'), row('b', 'assistant', false, 5)];
    const r1 = req('r1', null);
    const r2 = req('r2', null);
    expect(latestReply(rows, isEvent, [r1, r2], at)).toEqual({ kind: 'req', req: r2 });
  });
  it('没有进行中的：历史里洛璃最后一条回复，事件和用户的消息不算', () => {
    const rows = [
      row('a', 'assistant'),
      row('b', 'user'),
      row('c', 'assistant'),
      row('d', 'user', true),
      row('e', 'user'),
    ];
    expect(latestReply(rows, isEvent, [], at)).toEqual({ kind: 'row', row: rows[2] });
  });
  it('洛璃的消息是事件的不算回复', () => {
    const rows = [row('a', 'assistant'), row('b', 'assistant', true)];
    expect(latestReply(rows, isEvent, [], at)).toEqual({ kind: 'row', row: rows[0] });
  });
  it('还没有洛璃的回复（新对话、只发了一句）：没有', () => {
    expect(latestReply([row('a', 'user')], isEvent, [], at)).toBeNull();
    expect(latestReply([], isEvent, [], at)).toBeNull();
  });
  it('还在生成的回复一定取它，哪怕历史里已经有更晚写入的消息', () => {
    const rows = [row('a', 'assistant', false, 100)];
    const live = req('r', null);
    expect(latestReply(rows, isEvent, [live], at)).toEqual({ kind: 'req', req: live });
  });
  it('没出过字就中止的回复（写不进历史）：后来又有了正常的回复，取更新的那条', () => {
    const aborted = req('r1', 50);
    const rows = [row('a', 'assistant', false, 10), row('b', 'assistant', false, 80)];
    expect(latestReply(rows, isEvent, [aborted], at)).toEqual({ kind: 'row', row: rows[1] });
  });
  it('出错没写进历史的回复，比历史里的回复新：取它；后来又有更新的回复：取新的', () => {
    const failed = req('r1', 50);
    const old = [row('a', 'assistant', false, 10)];
    expect(latestReply(old, isEvent, [failed], at)).toEqual({ kind: 'req', req: failed });
    const next = [...old, row('b', 'assistant', false, 60)];
    expect(latestReply(next, isEvent, [failed], at)).toEqual({ kind: 'row', row: next[1] });
  });
  it('历史里还没有洛璃的回复：取结束了的那条', () => {
    const aborted = req('r1', 50);
    expect(latestReply([row('u', 'user')], isEvent, [aborted], at)).toEqual({
      kind: 'req',
      req: aborted,
    });
  });
});

describe('一句话显示的字', () => {
  const marks = { abort: '（已中止）', fail: '（回复出错中断）' };
  it('去掉 Markdown 符号，几块文字之间一个空格', () => {
    expect(plainOf(['**早呀**，今天 9 度', '- 围巾\n- 手套'])).toBe('早呀，今天 9 度 围巾 手套');
  });
  it('没有文字块：空串', () => {
    expect(plainOf([])).toBe('');
  });
  it('标记：中止、出错各一句，出错优先，正常结束没有', () => {
    expect(endMark({}, marks)).toBe('');
    expect(endMark({ aborted: true }, marks)).toBe('（已中止）');
    expect(endMark({ failed: true }, marks)).toBe('（回复出错中断）');
    expect(endMark({ aborted: true, failed: true }, marks)).toBe('（回复出错中断）');
  });
  const base = {
    text: '好呀',
    mark: '',
    streaming: false,
    typing: '正在回复',
    time: '11-14 15:02',
  };
  it('正在生成：名字旁写「正在回复」，正文是已到的字，标记不出现', () => {
    expect(smallLines({ ...base, streaming: true })).toEqual({ who: '正在回复', body: '好呀' });
    expect(smallLines({ ...base, streaming: true, mark: '（已中止）' }).who).toBe('正在回复');
  });
  it('正常结束：名字旁写时间', () => {
    expect(smallLines(base)).toEqual({ who: '11-14 15:02', body: '好呀' });
  });
  it('中止、出错：标记接在时间后面，正文照常（不被截断吃掉）', () => {
    expect(smallLines({ ...base, mark: '（已中止）' })).toEqual({
      who: '11-14 15:02 · （已中止）',
      body: '好呀',
    });
  });
  it('没出过字就结束：正文位置写标记，名字旁只有时间', () => {
    expect(smallLines({ ...base, text: '', mark: '（已中止）' })).toEqual({
      who: '11-14 15:02',
      body: '（已中止）',
    });
  });
});

describe('没有最近的一句时写什么', () => {
  const base = {
    cur: 'c1',
    hasConv: true,
    phase: 'ready' as const,
    info: 'ready' as const,
    hasLatest: false,
  };
  it('新对话、已经有最近的一句：不写（交给空状态那句或那一句本身）', () => {
    expect(smallNote({ ...base, cur: null })).toBeNull();
    expect(smallNote({ ...base, hasLatest: true, info: 'loading' })).toBeNull();
  });
  it('消息还没取到：加载中；取失败：写对话里同样的标题', () => {
    expect(smallNote({ ...base, info: 'loading' })).toBe('加载中…');
    expect(smallNote({ ...base, info: undefined })).toBe('加载中…');
    expect(smallNote({ ...base, info: 'error' })).toBe('这个对话的消息没取到');
  });
  it('连不上核心服务：消息没取到时写连接中断；已经取到的照常显示', () => {
    expect(smallNote({ ...base, phase: 'down', info: 'loading' })).toBe('与核心服务的连接中断');
    expect(smallNote({ ...base, phase: 'down', info: 'ready' })).toBeNull();
  });
  it('选中的会话不在了；取到了、只是还没有洛璃的回复：不写', () => {
    expect(smallNote({ ...base, hasConv: false })).toBe('没有选中的对话');
    expect(smallNote(base)).toBeNull();
  });
});
