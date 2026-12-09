import { describe, expect, it } from 'vitest';
import type { Line, Session } from '../../model/nowModel';
import {
  fmtClockSec,
  fmtInput,
  fmtInt,
  lastActivity,
  orderSessions,
  outcomeText,
  pickSelected,
  replyOf,
  replySlice,
  rowStatus,
  stateLabel,
  usageLine,
} from './now-list';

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

describe('orderSessions：左栏的顺序', () => {
  it('进行中的排最前，先开始的在上；结束了的接在后面，最近结束的在前', () => {
    const a = sess('a', { active: true, replyAt: 300 });
    const b = sess('b', { active: true, replyAt: 100 });
    const c = sess('c', { endedAt: 500 });
    const d = sess('d', { endedAt: 900 });
    const e = sess('e', { endedAt: 200 });
    expect(orderSessions([c, a, d, b, e]).map((s) => s.convId)).toEqual(['b', 'a', 'd', 'c', 'e']);
  });
  it('没有触发时间的进行中的按它开始被记下的时间；同一时刻保持原来的顺序', () => {
    const a = sess('a', { active: true, started: 10 });
    const b = sess('b', { active: true, started: 10 });
    expect(orderSessions([b, a]).map((s) => s.convId)).toEqual(['b', 'a']);
  });
  it('结束时间没有的按最后一行的时间，再没有的按被记下的时间', () => {
    const a = sess('a', { lines: [line('user', 700)] });
    const b = sess('b', { started: 800 });
    const c = sess('c', { endedAt: 750 });
    expect(lastActivity(a)).toBe(700);
    expect(orderSessions([a, b, c]).map((s) => s.convId)).toEqual(['b', 'c', 'a']);
  });
});

describe('pickSelected：选中哪个', () => {
  const ids = ['x', 'y', 'z'];
  it('什么都没选：选最前面的', () => {
    expect(pickSelected(null, null, ids)).toBe('x');
  });
  it('选中的还在：不换（新的回复开始、列表顺序变了也不换）', () => {
    expect(pickSelected('z', null, ['y', 'x', 'z'])).toBe('z');
  });
  it('选中的已经不在了：选最前面的', () => {
    expect(pickSelected('gone', null, ids)).toBe('x');
  });
  it('小窗点「全屏」带来的会话优先；它不在列表里就当没带', () => {
    expect(pickSelected('x', 'y', ids)).toBe('y');
    expect(pickSelected('x', 'nope', ids)).toBe('x');
  });
  it('列表是空的：没有选中的', () => {
    expect(pickSelected('x', 'y', [])).toBeNull();
  });
});

describe('状态怎么写', () => {
  it('stateLabel：调用工具带工具名，没有工具名写「调用工具」；没有状态时当回复中', () => {
    expect(stateLabel({ state: 'tool', tool: '抓取网页' })).toBe('调用 抓取网页');
    expect(stateLabel({ state: 'tool' })).toBe('调用工具');
    expect(stateLabel({ state: 'thinking' })).toBe('思考中');
    expect(stateLabel({ state: 'waiting' })).toBe('等待合并');
    expect(stateLabel({ state: 'retry' })).toBe('重试中');
    expect(stateLabel(undefined)).toBe('回复中');
  });
  it('outcomeText：已回复、未回复、已中止、出错', () => {
    expect(outcomeText('end')).toBe('已回复');
    expect(outcomeText('discard')).toBe('未回复');
    expect(outcomeText('cancel')).toBe('未回复');
    expect(outcomeText('abort')).toBe('已中止');
    expect(outcomeText('error')).toBe('出错');
    expect(outcomeText(undefined)).toBe('已回复');
  });
  it('rowStatus：进行中是金色的现状；出错是出错色；回复完的按多久以前写', () => {
    const now = 10_000_000;
    expect(
      rowStatus(sess('a', { active: true, requestAt: now - 3000 }), { state: 'replying' }, now),
    ).toEqual({ text: '回复中', tone: 'run', since: now - 3000 });
    /* 还在等待合并：没有发出请求，不跟用时 */
    expect(rowStatus(sess('a', { active: true }), { state: 'waiting' }, now).since).toBeUndefined();
    expect(
      rowStatus(sess('a', { result: { kind: 'error', ms: 1 }, endedAt: now }), undefined, now),
    ).toEqual({ text: '出错', tone: 'err' });
    expect(rowStatus(sess('a', { endedAt: now - 5000 }), undefined, now).text).toBe('刚刚回复过');
    expect(rowStatus(sess('a', { endedAt: now - 20 * 60e3 }), undefined, now).text).toBe(
      '20 分钟前回复过',
    );
    expect(
      rowStatus(sess('a', { result: { kind: 'discard', ms: 1 }, endedAt: now }), undefined, now)
        .text,
    ).toBe('未回复');
    expect(
      rowStatus(sess('a', { result: { kind: 'abort', ms: 1 }, endedAt: now }), undefined, now).text,
    ).toBe('已中止');
  });
});

describe('replySlice：这次回复从哪一行起、谁触发的', () => {
  const lines = [
    line('user', 100, { name: '小明' }),
    line('luoli', 150),
    line('user', 200, { name: '小雨' }),
    line('status', 210, { text: '等待合并' }),
    line('tool', 220),
    line('luoli', 230),
  ];
  it('知道触发时间：不早于它的是这次回复，最后一条不晚于它的用户消息是触发的', () => {
    const r = replySlice(lines, 210);
    expect(r.from).toBe(3);
    expect(r.trigger?.name).toBe('小雨');
  });
  it('只有历史消息（不知道触发时间）：最后一条用户消息之后是这次回复', () => {
    const r = replySlice(lines.slice(0, 2), undefined);
    expect(r.from).toBe(1);
    expect(r.trigger?.name).toBe('小明');
  });
  it('一条用户消息都没有：没有触发的', () => {
    expect(replySlice([line('luoli', 5)], undefined)).toEqual({ from: 0, trigger: null });
    expect(replySlice([line('luoli', 5)], 5).trigger).toBeNull();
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
  it('进行中、还在等待合并：没有发出请求，用时没有', () => {
    expect(replyOf(base({ active: true, replyAt: 200 }), 3300).durationMs).toBeNull();
  });
  it('任务到点触发的：触发写那几个任务的一句话，不写谁发的消息', () => {
    const s = base({
      replyAt: 200,
      lines: [
        line('user', 100, { name: '小明' }),
        line('status', 200, { text: '任务触发 · 提醒小明带书', task: true }),
        line('status', 200, { text: '监听触发 · 盯着天气', task: true }),
      ],
    });
    expect(replyOf(s, 300).trigger).toBe('任务触发 · 提醒小明带书；监听触发 · 盯着天气');
  });
  it('只有历史消息：用量、步数取最后一条助手消息里的，开始、用时没有', () => {
    const v = replyOf(
      base({ seedReply: { usage: { input: 2400, cache: 1900, output: 90 }, steps: 2 } }),
      9999,
    );
    expect(v.startAt).toBeNull();
    expect(v.durationMs).toBeNull();
    expect(v.usage).toEqual({ input: 2400, cache: 1900, output: 90 });
    expect(v.steps).toBe(2);
    expect(v.trigger).toBe('小明');
  });
  it('有触发时间的会话不用历史消息的数（那是上一次回复的）', () => {
    const v = replyOf(
      base({ replyAt: 200, active: true, seedReply: { usage: { input: 1 }, steps: 9 } }),
      300,
    );
    expect(v.usage).toBeNull();
    expect(v.steps).toBeNull();
  });
  it('哪一项都没有时是空的，不编', () => {
    const v = replyOf(sess('e'), 0);
    expect(v).toEqual({
      trigger: null,
      startAt: null,
      durationMs: null,
      steps: null,
      usage: null,
      tools: [],
    });
  });
});

describe('写法', () => {
  it('fmtInput：右栏千分位，缓存跟在后面；没有输入数时没有', () => {
    expect(fmtInput({ input: 1798, cache: 768, output: 75 })).toBe('1,798（缓存 768）');
    expect(fmtInput({ input: 5 })).toBe('5');
    expect(fmtInput({ output: 5 })).toBeNull();
    expect(fmtInput(null)).toBeNull();
    expect(fmtInt(1234567)).toBe('1,234,567');
  });
  it('usageLine：栏头那句，没有千分位；进行中只写进行中；没有的项不写', () => {
    const v = replyOf(
      sess('c', {
        result: { kind: 'end', ms: 4200, usage: { input: 1798, cache: 768, output: 75 } },
      }),
      0,
    );
    expect(usageLine(v, false)).toBe('4.2 秒 · 输入 1798（缓存 768）· 输出 75');
    expect(usageLine(v, true)).toBe('进行中');
    expect(usageLine(replyOf(sess('e'), 0), false)).toBe('');
    const only = replyOf(sess('c', { result: { kind: 'error', ms: 61_000 } }), 0);
    expect(usageLine(only, false)).toBe('1 分 1 秒');
  });
  it('fmtClockSec：时分秒补零', () => {
    const d = new Date(2026, 11, 9, 8, 5, 3).getTime();
    expect(fmtClockSec(d)).toBe('08:05:03');
  });
});
