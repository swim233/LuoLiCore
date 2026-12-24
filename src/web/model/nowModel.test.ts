import { beforeEach, describe, expect, it } from 'vitest';
import type { Api } from './api';
import { bus } from './bus';
import { db } from './db';
import { nowModel } from './nowModel';
import { status } from './status';
import { bindApi } from './sync';
import { tick } from './test-kit';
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

describe('nowModel：流到一半重新生成', () => {
  beforeEach(() => nowModel.reset());

  it('只作废这一次回复里作废了的行：以前几次回复的思考、工具、文字行都留着', () => {
    /** 一次回复的前三段：想一想、调一个工具、说一句 */
    const three = (replyId: string, text: string) => {
      bus.emit('reply:think', { convId: 'a', replyId, part: 0 });
      bus.emit('reply:thinkEnd', { convId: 'a', replyId, sec: 1, text: text + '的思考' });
      bus.emit('tool:start', { convId: 'a', replyId, callId: replyId, name: 'fetch', part: 1 });
      bus.emit('tool:end', { convId: 'a', replyId, callId: replyId, ok: true, ms: 5 });
      bus.emit('reply:delta', { convId: 'a', replyId, text, part: 2 });
    };
    bus.emit('reply:start', { convId: 'a', replyId: 'r1' });
    three('r1', '第一次');
    bus.emit('reply:end', { convId: 'a', replyId: 'r1', ms: 100, usage: {} });
    const first = texts('a');
    bus.emit('reply:start', { convId: 'a', replyId: 'r2' });
    three('r2', '第二次');
    bus.emit('reply:reset', { convId: 'a', replyId: 'r2', keep: 1 });
    expect(texts('a')).toEqual([...first, '第二次的思考']);
    bus.emit('reply:reset', { convId: 'a', replyId: 'r2', keep: 0 });
    expect(texts('a')).toEqual(first);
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

describe('nowModel：重连以后按现场和服务里的消息对一遍', () => {
  /** 服务那边各会话的消息 */
  let server: Record<string, MsgRow[]>;
  /** 攒着的回应：调一下才回来，带的是发请求那一刻的内容 */
  let held: Array<() => void> | null;
  let failing = false;
  beforeEach(() => {
    db.reset();
    nowModel.reset();
    server = {};
    held = null;
    failing = false;
    bindApi({
      messages: (id: string, { limit }: { limit: number }) => {
        if (failing) return Promise.reject(new Error('断了'));
        const messages = (server[id] ?? []).slice(-limit);
        const page = { messages, hasMore: (server[id] ?? []).length > messages.length };
        if (!held) return Promise.resolve(page);
        return new Promise((ok) => held!.push(() => ok(page)));
      },
    } as unknown as Api);
  });

  /** 服务里的一条消息（不推事件）；洛璃的回复给回复 id */
  const stored = (convId: string, text: string, replyId?: string) => {
    const list = (server[convId] ??= []);
    const id = replyId ?? `${convId}-${list.length + 1}`;
    const role = replyId ? 'assistant' : 'user';
    const row = {
      seq: list.length + 1,
      id,
      role,
      createdAt: new Date().toISOString(),
      message: {
        id,
        role,
        parts: [{ type: 'text', text }],
        metadata: role === 'user' ? { author: { id: '1001', name: '小明' } } : {},
      },
      tools: {},
      images: {},
    } as unknown as MsgRow;
    list.push(row);
    return row;
  };
  /** 页面看着这个会话问了一句、回了一次，回复写进了历史 */
  const answered = async (convId: string) => {
    stored(convId, '提问');
    reply(convId, '回答一');
    stored(convId, '回答一', `r-${convId}-回答一`);
    await tick();
  };
  const reconnect = async () => {
    nowModel.rebuild(new Set(), () => {});
    await tick();
  };
  const release = async () => {
    const waiting = held!;
    held = null;
    waiting.forEach((ok) => ok());
    await tick();
  };
  const listed = (convId: string) => nowModel.all().filter((s) => s.convId === convId);

  it('已经结束的会话：断开期间没有新内容，什么都不动；有，换成和刚刷新一样的', async () => {
    await answered('a');
    const before = nowModel.get('a')!;
    const lines = [...before.lines];
    nowModel.setView(
      'a',
      lines.find((l) => l.kind === 'think')!,
      { open: true },
    );
    await reconnect();
    expect(nowModel.get('a')).toBe(before);
    expect(before.lines).toEqual(lines);
    stored('a', '断开期间说的话');
    stored('a', '断开期间回的', 'r-missed');
    await reconnect();
    expect(nowModel.get('a')).not.toBe(before);
    expect(texts('a')).toEqual(['提问', '回答一', '断开期间说的话', '断开期间回的']);
    expect(nowModel.get('a')!.result).toBeUndefined();
    expect(listed('a')).toEqual([nowModel.get('a')]);
  });

  it('取消息失败时留着原来的，下次重连再对', async () => {
    await answered('a');
    const lines = texts('a');
    stored('a', '断开期间说的话');
    failing = true;
    await reconnect();
    expect(texts('a')).toEqual(lines);
    failing = false;
    await reconnect();
    expect(texts('a')).toContain('断开期间说的话');
  });

  it('取的途中来了新消息、又开始回复：缺的补上，不丢、不重，回复接着往下写', async () => {
    await answered('a');
    stored('a', '断开期间说的话');
    held = [];
    await reconnect();
    say('a', '重连后说的', stored('a', '重连后说的').id);
    bus.emit('reply:start', { convId: 'a', replyId: 'r3' });
    bus.emit('reply:delta', { convId: 'a', replyId: 'r3', text: '回', part: 0 });
    await release();
    bus.emit('reply:delta', { convId: 'a', replyId: 'r3', text: '答二', part: 0 });
    expect(texts('a')).toEqual(['提问', '回答一', '断开期间说的话', '重连后说的', '回答二']);
    expect(nowModel.get('a')!.active).toBe(true);
    bus.emit('reply:end', { convId: 'a', replyId: 'r3', ms: 100, usage: {} });
    expect(
      nowModel
        .get('a')!
        .lines.map((l) => l.kind)
        .slice(-2),
    ).toEqual(['luoli', 'stats']);
    expect(nowModel.get('a')!.result?.kind).toBe('end');
  });

  it('取的途中又回复了、而断开期间什么都没有：还是原来的会话对象', async () => {
    await answered('a');
    const before = nowModel.get('a')!;
    held = [];
    await reconnect();
    reply('a', '回答二');
    stored('a', '回答二', 'r-a-回答二');
    await release();
    expect(nowModel.get('a')).toBe(before);
  });

  it('连着重连两次：只认后一次取到的', async () => {
    await answered('a');
    stored('a', '第一次断开期间');
    held = [];
    await reconnect();
    stored('a', '第二次断开期间');
    await reconnect();
    await release();
    expect(texts('a')).toEqual(['提问', '回答一', '第一次断开期间', '第二次断开期间']);
  });

  it('取的途中别的会话回复结束、它被拿掉了：照样换上', async () => {
    await answered('a');
    stored('a', '断开期间说的话');
    held = [];
    await reconnect();
    reply('b', '别的会话');
    await release();
    expect(nowModel.get('a')).toBeUndefined();
    expect(listed('a')).toHaveLength(1);
    expect(listed('a')[0]!.lines.map((l) => l.text)).toContain('断开期间说的话');
  });

  it('只按服务说的上次回复列着、页面里没见过它回复的会话：一样对一遍', async () => {
    db.setConversations([conv('first')]);
    status.setLastReply('first', 1000);
    stored('first', '早先的话');
    const shown = nowModel.last!;
    await tick();
    await reconnect();
    expect(nowModel.last).toBe(shown);
    stored('first', '断开期间说的话');
    await reconnect();
    expect(nowModel.last!.lines.map((l) => l.text)).toEqual(['早先的话', '断开期间说的话']);
    expect(listed('first')).toEqual([nowModel.last]);
    expect(nowModel.get('first')).toBeUndefined();
  });

  /** 时间线里打开过这个会话：手上有它断开前的消息，补取还没回来 */
  const cache = (convId: string) => {
    db.messages.set(convId, [...server[convId]!]);
    db.msgInfo.set(convId, {
      state: 'ready',
      hasMore: false,
      older: 'idle',
      pending: [],
      token: 1,
    });
  };

  it('重连后才按上次回复列出来的：手上缓存的消息缺断开期间的，向服务对过补上', async () => {
    db.setConversations([conv('first')]);
    stored('first', '早先的话');
    cache('first');
    stored('first', '断开期间说的话');
    status.setLastReply('first', 1000);
    // 缓存的马上就有
    expect(nowModel.last!.lines.map((l) => l.text)).toEqual(['早先的话']);
    await tick();
    expect(nowModel.last!.lines.map((l) => l.text)).toEqual(['早先的话', '断开期间说的话']);
  });

  it('回复途中重连，这个会话是上次回复的那一个：这一轮只出现一次，没有停在进行中的旧行，断开期间的话也在', async () => {
    await answered('a');
    cache('a');
    const start = () => {
      bus.emit('reply:start', { convId: 'a', replyId: 'r2' });
      bus.emit('reply:delta', { convId: 'a', replyId: 'r2', text: '上半句', part: 0 });
      bus.emit('tool:start', { convId: 'a', replyId: 'r2', callId: 'c1', name: 'fetch', part: 1 });
    };
    start();
    stored('a', '断开期间说的话');
    nowModel.rebuild(new Set(['a']), start);
    await tick();
    bus.emit('tool:end', { convId: 'a', replyId: 'r2', callId: 'c1', ok: true, ms: 5 });
    bus.emit('reply:end', { convId: 'a', replyId: 'r2', ms: 100, usage: {} });
    const lines = nowModel.get('a')!.lines;
    expect(lines.filter((l) => l.text === '上半句')).toHaveLength(1);
    expect(lines.filter((l) => l.kind === 'tool').map((l) => l.done)).toEqual([true]);
    expect(texts('a').slice(0, 4)).toEqual(['提问', '回答一', '断开期间说的话', '上半句']);
  });
});
