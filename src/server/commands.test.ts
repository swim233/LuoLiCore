import type { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { type Message } from '../core/index.js';
import {
  answer,
  dataOf,
  gate,
  httpError,
  readSse,
  scripted,
  sleep,
  testService,
  waitUntil,
  type ScriptItem,
} from './test-kit.js';
import type {
  ApiMessage,
  ChatChunk,
  CommandEvent,
  CommandKind,
  MessagesResponse,
} from './types.js';

// 指令的接口（POST /api/conversations/:id/compact、/clear）：app.request 加 mock 模型，不起端口

// ─── 模型 ───────────────────────────────────────────────────────────────

/** 等 hold 放行之后才回答 */
const held = (hold: { promise: Promise<void> }, ...deltas: string[]): ScriptItem[] => [
  { gate: hold.promise },
  ...answer(...deltas),
];

/** 第 index 次模型请求里所有消息（含 system）的内容 */
const promptOf = (model: MockLanguageModelV4, index: number) =>
  JSON.stringify(model.doStreamCalls[index]?.prompt ?? []);

const textOf = (message: Message | undefined) =>
  (message?.parts ?? []).flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');

// ─── 服务 ───────────────────────────────────────────────────────────────

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(
  model: MockLanguageModelV4,
  options: Omit<NonNullable<Parameters<typeof testService>[0]>, 'model'> = {},
) {
  const service = await testService({ model, ...options });
  cleanups.push(() => service.sessions!.close(0, 300));
  const post = (path: string, body: unknown) =>
    service.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  /** 发一条消息（CLI 会话，发言人 Bob），回复的流在后台一直读 */
  async function chat(body: Record<string, unknown>) {
    const response = await post('/api/chat', { platform: 'cli', author: 'Bob', ...body });
    expect(response.status).toBe(200);
    return { response, id: response.headers.get('x-conversation-id')!, ...chatStream(response) };
  }
  /** 发一条指令；事件在后台一直读 */
  async function command(
    id: string,
    kind: CommandKind,
    { author = 'Carol' }: { author?: string } = {},
  ) {
    const response = await post(`/api/conversations/${id}/${kind}`, { author });
    return { response, ...eventStream(response) };
  }
  async function history(conversationId: string): Promise<ApiMessage[]> {
    const response = await service.request(`/api/conversations/${conversationId}/messages`);
    return ((await response.json()) as MessagesResponse).messages;
  }
  /** 各段的起点、原因、执行人 */
  async function segments(conversationId: string) {
    const store = await service.storage.openConversation(conversationId);
    return (await store.segments()).map((segment) => [
      segment.startSeq,
      segment.startReason,
      segment.startedBy?.name,
    ]);
  }
  async function calls(conversationId: string) {
    const store = await service.storage.openConversation(conversationId);
    return (await store.calls()).map((call) => [call.purpose, call.summaryReason, call.outcome]);
  }
  return { ...service, post, chat, command, history, segments, calls };
}

/** 一个回复的流：后台一直读 */
function chatStream(response: Response) {
  const reader = response.body!.getReader();
  cleanups.push(() => reader.cancel().catch(() => {}));
  const chunks: ChatChunk[] = [];
  const ended = readSse(reader, (block) => {
    const chunk = dataOf<ChatChunk>(block);
    if (chunk) chunks.push(chunk);
  });
  return {
    chunks,
    get ended() {
      return ended();
    },
    async until(check: (chunks: ChatChunk[]) => boolean) {
      await waitUntil(() => check(chunks));
    },
    async end() {
      await waitUntil(ended);
    },
  };
}

/** 指令的事件流：后台一直读，事件按顺序记下 */
function eventStream(response: Response) {
  const events: CommandEvent[] = [];
  let raw = '';
  let ended = () => false;
  const reader = response.body?.getReader();
  if (reader) {
    cleanups.push(() => reader.cancel().catch(() => {}));
    ended = readSse(
      reader,
      (block) => {
        const event = dataOf<CommandEvent>(block);
        if (event) events.push(event);
      },
      (piece) => {
        raw += piece;
      },
    );
  }
  return {
    reader,
    events,
    /** 收到的原文（含心跳） */
    raw: () => raw,
    types: () => events.map((event) => event.type),
    async until(check: (events: CommandEvent[]) => boolean) {
      await waitUntil(() => check(events));
    },
    async end() {
      await waitUntil(() => ended());
    },
  };
}

// ─── 测试 ───────────────────────────────────────────────────────────────

describe('会话空着时马上执行', () => {
  it('清空：事件是开始、已清空，没有等待；多一段清空的段，执行人是请求带的名字；流以 [DONE] 结束；记一行 command.end', async () => {
    const model = scripted(answer('好'));
    const { chat, command, segments, chats, entries } = await setup(model);
    const sent = await chat({ text: '第一句' });
    await sent.end();

    const cleared = await command(sent.id, 'clear', { author: '  Carol ' });
    await cleared.end();

    expect(cleared.response.status).toBe(200);
    expect(cleared.response.headers.get('content-type')).toBe('text/event-stream');
    expect(cleared.events).toEqual([{ type: 'start' }, { type: 'result', result: 'cleared' }]);
    expect(cleared.raw().endsWith('data: [DONE]\n\n')).toBe(true);
    expect(await segments(sent.id)).toEqual([
      [1, 'first', undefined],
      [3, 'clear', 'Carol'],
    ]);
    expect(chats!.busy(sent.id)).toBe(false);
    const ended = entries.filter((entry) => entry.msg === 'command.end');
    expect(ended).toHaveLength(1);
    expect(ended[0]!.fields).toEqual({
      conversationId: sent.id,
      command: 'clear',
      result: 'cleared',
      waitedMs: expect.any(Number),
      ranMs: expect.any(Number),
    });
    // 日志不记执行人的名字与正文
    expect(JSON.stringify(entries)).not.toContain('Carol');
    expect(JSON.stringify(entries)).not.toContain('第一句');
  });

  it('压缩：开始、已压缩；之后再发消息，发给模型的 system 里是新摘要，消息只有压缩之后的', async () => {
    const model = scripted(answer('好'), answer('Bob 打了招呼。'), answer('又好'));
    const { chat, command, segments, calls } = await setup(model);
    const sent = await chat({ text: '第一句' });
    await sent.end();

    const compacted = await command(sent.id, 'compact');
    await compacted.end();

    expect(compacted.events).toEqual([{ type: 'start' }, { type: 'result', result: 'compacted' }]);
    expect(await segments(sent.id)).toEqual([
      [1, 'first', undefined],
      [3, 'manual', 'Carol'],
    ]);
    const next = await chat({ conversationId: sent.id, text: '第二句' });
    await next.end();
    expect(promptOf(model, 2)).toContain('之前的对话摘要');
    expect(promptOf(model, 2)).toContain('Bob 打了招呼。');
    expect(promptOf(model, 2)).toContain('第二句');
    expect(promptOf(model, 2)).not.toContain('第一句');
    expect(await calls(sent.id)).toEqual([
      ['reply', undefined, 'completed'],
      ['summary', 'manual', 'completed'],
      ['reply', undefined, 'completed'],
    ]);
  });
});

describe('等会话空下来再执行', () => {
  it('等待期间又有消息排队：补回复也结束之后才执行；补回复看得到排队的消息', async () => {
    const hold = gate();
    const followUpHold = gate();
    const model = scripted(held(hold, '一'), held(followUpHold, '二'));
    const { chat, command, segments } = await setup(model);
    const sent = await chat({ text: '第一句' });
    await sent.until(() => model.doStreamCalls.length === 1);

    const cleared = await command(sent.id, 'clear');
    await cleared.until((events) => events.length === 1);
    const queued = await chat({ conversationId: sent.id, text: '排队的一句' });
    await queued.until((chunks) => chunks.some((chunk) => chunk.type === 'data-queued'));

    hold.open();
    await sent.end();
    await queued.until(() => model.doStreamCalls.length === 2);
    await sleep(30);
    // 补回复还没结束：指令还在等
    expect(cleared.types()).toEqual(['waiting']);

    followUpHold.open();
    await queued.end();
    await cleared.end();

    expect(cleared.types()).toEqual(['waiting', 'start', 'result']);
    expect(promptOf(model, 1)).toContain('排队的一句');
    // 补回复（序号 4）在旧的一段里
    expect(await segments(sent.id)).toEqual([
      [1, 'first', undefined],
      [5, 'clear', 'Carol'],
    ]);
  });

  it('压缩期间发消息：消息写进历史；它的回复在压缩结束后才请求模型，system 里是新摘要、消息里有这条新消息', async () => {
    const summaryHold = gate();
    const model = scripted(answer('好'), held(summaryHold, '压缩的摘要'), answer('收到'));
    const { chat, command, history } = await setup(model);
    const sent = await chat({ text: '第一句' });
    await sent.end();
    const compacted = await command(sent.id, 'compact');
    await compacted.until(() => model.doStreamCalls.length === 2);

    const during = await chat({ conversationId: sent.id, text: '压缩期间说的话' });
    await waitUntil(() => during.chunks.length > 0);
    expect((await history(sent.id)).map((m) => textOf(m.message))).toContain('压缩期间说的话');
    await sleep(30);
    expect(model.doStreamCalls).toHaveLength(2);

    summaryHold.open();
    await compacted.end();
    await during.end();

    expect(compacted.events.at(-1)).toEqual({ type: 'result', result: 'compacted' });
    expect(model.doStreamCalls).toHaveLength(3);
    expect(promptOf(model, 2)).toContain('压缩的摘要');
    expect(promptOf(model, 2)).toContain('压缩期间说的话');
    expect(promptOf(model, 2)).not.toContain('第一句');
  });
});

describe('客户端断开', () => {
  it('等待中断开：指令不执行，段不变；会话的状态随后清掉', async () => {
    const hold = gate();
    const model = scripted(held(hold, '好'));
    const { chat, command, segments, chats, entries } = await setup(model);
    const sent = await chat({ text: '第一句' });
    const cleared = await command(sent.id, 'clear');
    await cleared.until((events) => events.length === 1);

    await cleared.reader!.cancel();
    hold.open();
    await sent.end();
    await waitUntil(() => !chats!.busy(sent.id));

    expect(cleared.types()).toEqual(['waiting']);
    expect(await segments(sent.id)).toEqual([[1, 'first', undefined]]);
    expect(entries.find((entry) => entry.msg === 'command.end')?.fields).toMatchObject({
      command: 'clear',
      result: 'aborted',
      disconnected: true,
    });
  });
});

describe('出错与拒绝', () => {
  it('压缩失败：收到出错和原因（API key 抹掉）；段不变；之后还能再压缩', async () => {
    const key = 'sk-test/secret"42';
    const model = scripted(
      answer('好'),
      httpError(401, `bad key ${key} / ${JSON.stringify(key)}`),
      answer('第二次的摘要'),
    );
    const { chat, command, segments } = await setup(model, { secrets: [key] });
    const sent = await chat({ text: '第一句' });
    await sent.end();

    const failed = await command(sent.id, 'compact');
    await failed.end();

    expect(failed.types()).toEqual(['start', 'error']);
    const error = (failed.events[1] as { error: string }).error;
    expect(error).toContain('***');
    expect(error).not.toContain('secret');
    expect(await segments(sent.id)).toEqual([[1, 'first', undefined]]);

    const again = await command(sent.id, 'compact');
    await again.end();
    expect(again.events.at(-1)).toEqual({ type: 'result', result: 'compacted' });
  });
});

describe('服务退出', () => {
  it('还在等的指令以「被中止」结束，没有执行', async () => {
    const hold = gate();
    const model = scripted(held(hold, '好'));
    const { chat, command, segments, chats, sessions } = await setup(model);
    const sent = await chat({ text: '第一句' });
    const cleared = await command(sent.id, 'clear');
    await cleared.until((events) => events.length === 1);

    chats!.close();
    await cleared.end();

    expect(cleared.events).toEqual([{ type: 'waiting' }, { type: 'result', result: 'aborted' }]);
    hold.open();
    await sent.end();
    await sessions!.close(0, 300);
    await chats!.settled();
    expect(await segments(sent.id)).toEqual([[1, 'first', undefined]]);
  });

  it('进行中的压缩被中止，以「被中止」结束，段不变；settled 等这条流写完', async () => {
    const summaryHold = gate();
    const model = scripted(answer('好'), held(summaryHold, '不会用上的摘要'));
    const { chat, command, segments, calls, chats } = await setup(model);
    const sent = await chat({ text: '第一句' });
    await sent.end();
    const compacted = await command(sent.id, 'compact');
    await compacted.until(() => model.doStreamCalls.length === 2);

    chats!.close();
    await chats!.settled();

    expect(compacted.events).toEqual([{ type: 'start' }, { type: 'result', result: 'aborted' }]);
    expect(await segments(sent.id)).toEqual([[1, 'first', undefined]]);
    expect((await calls(sent.id)).at(-1)).toEqual(['summary', 'manual', 'aborted']);
    summaryHold.open();
  });
});

describe('原有的行为', () => {
  it('指令结束后会话的状态清掉；别的会话（网页）的重试不受这个会话的指令影响', async () => {
    const hold = gate();
    const model = scripted(httpError(500, '上游坏了'), held(hold, '慢慢说'), answer('重试成功'));
    const { post, chat, command, chats } = await setup(model);
    // 网页会话：出错，一步都没写进历史，可以重试
    const webSent = await post('/api/chat', { text: '网页的一句' });
    const web = webSent.headers.get('x-conversation-id')!;
    await webSent.text();
    // CLI 会话：回复进行中，指令在等
    const sent = await chat({ text: '第一句' });
    await sent.until(() => model.doStreamCalls.length === 2);
    const cleared = await command(sent.id, 'clear');
    await cleared.until((events) => events.length === 1);

    const retry = await post('/api/chat', { conversationId: web, retry: true });
    expect(retry.status).toBe(200);
    await retry.text();

    hold.open();
    await cleared.end();
    await waitUntil(() => !chats!.busy(sent.id));
    expect(cleared.events.at(-1)).toEqual({ type: 'result', result: 'cleared' });
    expect(chats!.busy(web)).toBe(false);
  });
});
