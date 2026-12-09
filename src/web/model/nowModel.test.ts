import { beforeEach, describe, expect, it } from 'vitest';
import { bus } from './bus';
import { db } from './db';
import { nowModel } from './nowModel';
import { status } from './status';
import type { Conversation, MsgRow } from './types';

/* 「此刻」的会话：被拿掉（别的会话回复结束时清理）的会话，已有的行留着，同一个会话再回复时接着往下写 */
function reply(convId: string, text: string) {
  const replyId = 'r-' + convId + '-' + text;
  bus.emit('reply:start', { convId, replyId });
  bus.emit('reply:think', { convId, replyId, part: 0 });
  bus.emit('reply:thinkEnd', { convId, replyId, sec: 2, text: '想一想' });
  bus.emit('reply:delta', { convId, replyId, text, part: 1 });
  bus.emit('reply:end', { convId, replyId, ms: 1500, usage: { input: 10, output: 2 } });
}
let seq = 0;
/** 别人发的一条用户消息（和服务推来的 message 事件里的一样） */
function say(convId: string, text: string, id = 'm' + ++seq, extra: Record<string, unknown> = {}) {
  const row = {
    seq,
    id,
    role: 'user',
    createdAt: new Date().toISOString(),
    message: {
      id,
      role: 'user',
      parts: [{ type: 'text', text }],
      metadata: { author: { id: '1001', name: '小明' }, ...extra },
    },
    tools: {},
    images: {},
  } as unknown as MsgRow;
  bus.emit('message', { convId, row });
  return row;
}
const texts = (convId: string) => nowModel.get(convId)?.lines.map((l) => l.text ?? l.kind) ?? [];

const conv = (id: string): Conversation => ({
  id,
  platform: 'telegram',
  kind: 'group',
  title: id,
  createdAt: '2026-11-01T00:00:00.000Z',
  lastAt: '2026-11-01T00:00:00.000Z',
  messages: 0,
  segments: 1,
  unread: 0,
  readSeq: 0,
  memories: 0,
});

describe('nowModel：结束后被拿掉的会话保留已有的行', () => {
  beforeEach(() => nowModel.reset());

  it('清理已结束的会话后，同一个会话再回复，接着原来的行往下写', () => {
    reply('a', '第一轮');
    const first = texts('a');
    expect(first).toContain('第一轮');
    reply('~', '别的会话'); // 别的会话回复结束，已结束的会话被拿掉
    expect(nowModel.get('a')).toBeUndefined();
    reply('a', '第二轮');
    const lines = texts('a');
    expect(lines.slice(0, first.length)).toEqual(first);
    expect(lines).toContain('第二轮');
    // 第二轮开始时接着用原来的会话，上一轮的思考行、用量行都还在
    expect(nowModel.get('a')!.lines.filter((l) => l.kind === 'think')).toHaveLength(2);
    expect(nowModel.get('a')!.lines.filter((l) => l.kind === 'stats')).toHaveLength(2);
  });

  it('别的会话回复结束时，更早结束的会话被拿掉、行也留着', () => {
    reply('a', 'A 的回复');
    reply('b', 'B 的回复'); // b 结束时拿掉已结束的 a
    expect(nowModel.get('a')).toBeUndefined();
    reply('a', 'A 又回复');
    expect(texts('a')).toContain('A 的回复');
    expect(texts('a')).toContain('A 又回复');
  });

  it('会话被拿掉以后别人说的话（含触发下一次回复的那一句）下一轮里看得到，按到达的顺序', () => {
    reply('a', '第一轮');
    reply('~', '别的会话'); // 别的会话回复结束，已结束的会话被拿掉
    say('a', '空闲时说的话');
    say('a', '触发回复的那句');
    reply('a', '第二轮');
    const lines = texts('a');
    const at = (t: string) => lines.indexOf(t);
    expect(at('第一轮')).toBeGreaterThanOrEqual(0);
    expect(at('空闲时说的话')).toBeGreaterThan(at('第一轮'));
    expect(at('触发回复的那句')).toBeGreaterThan(at('空闲时说的话'));
    expect(at('第二轮')).toBeGreaterThan(at('触发回复的那句'));
  });

  it('同一条消息收到两次只显示一次（复活后也一样）', () => {
    reply('a', '第一轮');
    reply('~', '别的会话'); // 别的会话回复结束，已结束的会话被拿掉
    const row = say('a', '只说一次', 'dup-1');
    reply('a', '第二轮');
    bus.emit('message', { convId: 'a', row });
    expect(texts('a').filter((t) => t === '只说一次')).toHaveLength(1);
  });

  it('重连（按现场重建）以后不再保留：这些会话再回复时按新建的来', () => {
    reply('a', '第一轮');
    reply('~', '别的会话'); // 别的会话回复结束，已结束的会话被拿掉
    nowModel.rebuild(new Set(), () => {});
    reply('a', '第二轮');
    expect(texts('a')).not.toContain('第一轮');
  });

  it('列出来的会话合起来最多 20 个，超出的去掉最久没有动静的', () => {
    for (let i = 0; i < 25; i++) reply('c' + i, '回复' + i);
    expect(nowModel.all()).toHaveLength(20);
    expect(nowModel.all().map((s) => s.convId)).not.toContain('c4');
    expect(nowModel.all().map((s) => s.convId)).toContain('c5');
    // 最早的 5 个被挤掉：再回复时只有这一轮的行
    reply('c0', '再来');
    expect(texts('c0')).not.toContain('回复0');
    // 最近的 20 个还在
    reply('c24', '再来');
    expect(texts('c24')).toContain('回复24');
  });

  it('页面刚打开时列的上次回复所在的会话，别的会话回复完以后还在列表里', () => {
    db.setConversations([conv('first'), conv('a'), conv('b')]);
    status.setLastReply('first', 1000);
    expect(nowModel.all().map((s) => s.convId)).toEqual(['first']);
    reply('a', '回复一');
    expect(nowModel.all().map((s) => s.convId)).toEqual(['a', 'first']);
    reply('b', '回复二');
    expect(
      nowModel
        .all()
        .map((s) => s.convId)
        .sort(),
    ).toEqual(['a', 'b', 'first']);
  });

  it('页面刚打开时列的上次回复所在的会话，自己回复起来时接着用同一个会话对象（终端挂在它上面，换了对象就重建），回复前别人说的话也在', () => {
    db.setConversations([conv('first')]);
    status.setLastReply('first', 1000);
    const shown = nowModel.last!;
    expect(shown.convId).toBe('first');
    say('first', '回复前来的一句');
    reply('first', '回复');
    expect(nowModel.get('first')).toBe(shown);
    expect(texts('first')).toEqual(expect.arrayContaining(['回复前来的一句', '回复']));
    expect(nowModel.all().filter((s) => s.convId === 'first')).toHaveLength(1);
  });

  it('会话被删除（conv:remove）后不再保留', () => {
    reply('a', '第一轮');
    reply('~', '别的会话'); // 别的会话回复结束，已结束的会话被拿掉
    bus.emit('conv:remove', { id: 'a' });
    reply('a', '第二轮');
    expect(texts('a')).not.toContain('第一轮');
  });

  it('每个会话最多 140 行，超出的从最前面丢', () => {
    for (let i = 0; i < 100; i++) reply('a', '第 ' + i + ' 轮');
    const lines = nowModel.get('a')!.lines;
    expect(lines).toHaveLength(140);
    expect(lines.at(-1)!.kind).toBe('stats');
  });
});

describe('「此刻」里人发的消息带着转发、回复的数据', () => {
  beforeEach(() => nowModel.reset());

  it('转发、回复的消息，这一行存着转发的来源和被回复的那一条；没有的消息什么都不存', () => {
    reply('a', '第一轮');
    const forward = { name: '某频道', type: 'channel', createdAt: '2026-12-01T02:00:00.000Z' };
    const replyTo = { name: '小明', uid: '1001', text: '明天几点开会？' };
    say('a', '转发的', undefined, { forward });
    say('a', '回复的', undefined, { replyTo });
    say('a', '都有', undefined, { forward, replyTo });
    say('a', '普通的');
    const quote = (t: string) => nowModel.get('a')!.lines.find((l) => l.text === t)?.quote;
    expect(quote('转发的')).toEqual({ forward, replyTo: undefined });
    expect(quote('回复的')).toEqual({ forward: undefined, replyTo });
    expect(quote('都有')).toEqual({ forward, replyTo });
    expect(quote('普通的')).toBeUndefined();
  });
});

describe('「此刻」标出任务触发的回复', () => {
  beforeEach(() => nowModel.reset());
  const marks = (convId: string) =>
    nowModel
      .get(convId)!
      .lines.filter((l) => l.task)
      .map((l) => l.text);

  it('定时任务写「任务触发」，监听任务按服务给的 event 写「监听触发」「监听失败」，一次回复里几个任务都列出来', () => {
    bus.emit('reply:start', {
      convId: 'a',
      replyId: 'r1',
      tasks: [
        { id: 1, ref: '#a00001', action: '提醒小明交周报' },
        { id: 2, ref: '#a00002', action: '盯着天气预警', event: 'monitor' },
        { id: 3, ref: '#a00003', action: '盯着杭州的预警', event: 'monitor-failed' },
      ],
    });
    expect(marks('a')).toEqual([
      '任务触发 · 提醒小明交周报',
      '监听触发 · 盯着天气预警',
      '监听失败 · 盯着杭州的预警',
    ]);
  });

  it('人发消息触发的回复没有这几行', () => {
    bus.emit('reply:start', { convId: 'b', replyId: 'r2' });
    expect(marks('b')).toEqual([]);
  });
});

describe('nowModel：这次回复的触发时间和发出请求的时间（顶栏状态钮、左栏、右栏的用时从后者算）', () => {
  beforeEach(() => nowModel.reset());

  it('先等待合并再开始的，从等待合并的时间起算；直接开始的从开始的时间起算', () => {
    bus.emit('reply:wait', { convId: 'a', replyId: 'r1', at: 1000 });
    bus.emit('reply:start', { convId: 'a', replyId: 'r1', at: 6000 });
    expect(nowModel.get('a')!.replyAt).toBe(1000);
    bus.emit('reply:start', { convId: 'b', replyId: 'r2', at: 4000 });
    expect(nowModel.get('b')!.replyAt).toBe(4000);
  });

  it('发出请求的时间是开始的事件的时间，不含等待合并：和结束时服务给的用时同一个起点', () => {
    bus.emit('reply:wait', { convId: 'a', replyId: 'r1', at: 1000 });
    expect(nowModel.get('a')!.requestAt).toBeUndefined();
    bus.emit('reply:start', { convId: 'a', replyId: 'r1', at: 3400 });
    expect(nowModel.get('a')!.requestAt).toBe(3400);
    bus.emit('reply:start', { convId: 'b', replyId: 'r2', at: 4000 });
    expect(nowModel.get('b')!.requestAt).toBe(4000);
  });

  it('几个会话里取最早发出请求的；还在等待合并的、没有这个会话的忽略，一个都没有是 undefined', () => {
    bus.emit('reply:start', { convId: 'a', replyId: 'r1', at: 5000 });
    bus.emit('reply:start', { convId: 'b', replyId: 'r2', at: 3000 });
    bus.emit('reply:wait', { convId: 'c', at: 1000 });
    expect(nowModel.requestAt(['a', 'b', 'c'])).toBe(3000);
    expect(nowModel.requestAt(['a', 'zzz'])).toBe(5000);
    expect(nowModel.requestAt(['c'])).toBeUndefined();
    expect(nowModel.requestAt(['zzz'])).toBeUndefined();
    expect(nowModel.requestAt([])).toBeUndefined();
  });

  it('同一个会话再回复一次，用时重新起算', () => {
    bus.emit('reply:start', { convId: 'a', replyId: 'r1', at: 1000 });
    bus.emit('reply:end', { convId: 'a', replyId: 'r1', ms: 500, usage: {} });
    bus.emit('reply:start', { convId: 'a', replyId: 'r2', at: 9000 });
    expect(nowModel.get('a')!.replyAt).toBe(9000);
    expect(nowModel.get('a')!.requestAt).toBe(9000);
    bus.emit('reply:end', { convId: 'a', replyId: 'r2', ms: 500, usage: {} });
    bus.emit('reply:wait', { convId: 'a', replyId: 'r3', at: 12000 });
    expect(nowModel.get('a')!.requestAt).toBeUndefined();
  });
});

describe('nowModel：这次回复的步数、结果、用量（「此刻」全屏右栏）', () => {
  beforeEach(() => nowModel.reset());

  it('步数是事件里见到的最大一步：思考、输出、工具调用都算；没有带步数的事件时是 0', () => {
    bus.emit('reply:start', { convId: 'a', replyId: 'r1' });
    expect(nowModel.get('a')!.steps).toBe(0);
    bus.emit('reply:think', { convId: 'a', replyId: 'r1', part: 0, step: 1 });
    bus.emit('tool:start', { convId: 'a', replyId: 'r1', callId: 't1', name: 'fetch', step: 1 });
    bus.emit('tool:end', { convId: 'a', replyId: 'r1', callId: 't1', ok: true, ms: 600 });
    bus.emit('reply:delta', { convId: 'a', replyId: 'r1', text: '好', part: 2, step: 2 });
    bus.emit('reply:delta', { convId: 'a', replyId: 'r1', text: '的', part: 2, step: 2 });
    expect(nowModel.get('a')!.steps).toBe(2);
  });

  it('正常完成：记下用时和用量；丢掉的回复（自行决定）只有用时，没有用量', () => {
    bus.emit('reply:start', { convId: 'a', replyId: 'r1' });
    bus.emit('reply:end', {
      convId: 'a',
      replyId: 'r1',
      ms: 4200,
      usage: { input: 1798, cache: 768, output: 75 },
    });
    expect(nowModel.get('a')!.result).toEqual({
      kind: 'end',
      ms: 4200,
      usage: { input: 1798, cache: 768, output: 75 },
    });
    bus.emit('reply:start', { convId: 'b', replyId: 'r2' });
    bus.emit('reply:end', {
      convId: 'b',
      replyId: 'r2',
      ms: 900,
      usage: { input: 5 },
      discarded: true,
    });
    expect(nowModel.get('b')!.result).toEqual({ kind: 'discard', ms: 900 });
  });

  it('出错、中止、等待被放弃：记下是怎么结束的，用时从发出请求起算到现在（等待被放弃的从触发起算）', () => {
    bus.emit('reply:start', { convId: 'a', replyId: 'r1', at: Date.now() - 3000 });
    bus.emit('reply:error', { convId: 'a', replyId: 'r1', message: '请求失败（429）' });
    const r = nowModel.get('a')!.result!;
    expect(r.kind).toBe('error');
    expect(r.ms).toBeGreaterThanOrEqual(3000);
    expect(r.usage).toBeUndefined();
    bus.emit('reply:wait', { convId: 'b', at: Date.now() - 1000 });
    bus.emit('reply:cancel', { convId: 'b' });
    expect(nowModel.get('b')!.result?.kind).toBe('cancel');
    bus.emit('reply:start', { convId: 'c', replyId: 'r3' });
    bus.emit('reply:abort', { convId: 'c', replyId: 'r3' });
    expect(nowModel.get('c')!.result?.kind).toBe('abort');
  });

  it('同一个会话再回复一次：步数、结果重新来过', () => {
    bus.emit('reply:start', { convId: 'a', replyId: 'r1' });
    bus.emit('reply:delta', { convId: 'a', replyId: 'r1', text: '一', part: 0, step: 3 });
    bus.emit('reply:end', { convId: 'a', replyId: 'r1', ms: 10, usage: { input: 1 } });
    expect(nowModel.get('a')!.steps).toBe(3);
    bus.emit('reply:start', { convId: 'a', replyId: 'r2' });
    expect(nowModel.get('a')!.steps).toBe(0);
    expect(nowModel.get('a')!.result).toBeUndefined();
  });

  it('工具调用的行记着工具名（代码里的名字）和显示名', () => {
    bus.emit('reply:start', { convId: 'a', replyId: 'r1' });
    bus.emit('tool:start', {
      convId: 'a',
      replyId: 'r1',
      callId: 't1',
      name: 'fetch',
      title: '抓取网页',
    });
    const l = nowModel.get('a')!.lines.find((x) => x.kind === 'tool')!;
    expect(l.rawName).toBe('fetch');
    expect(l.toolName).toBe('抓取网页');
  });

  it('all()：进行中的、最近结束的、页面里留着的都列，同一个会话只列一个', () => {
    reply('a', '一');
    reply('b', '二'); // b 结束时 a 被拿掉，行留着
    bus.emit('reply:start', { convId: 'c', replyId: 'rc' });
    const ids = nowModel.all().map((s) => s.convId);
    expect(ids.sort()).toEqual(['a', 'b', 'c']);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
