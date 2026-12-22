import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryFileStore, editMessage, type Message } from '../core/index.js';
import { testPrompts } from '../core/test-prompts.js';
import { createSessions } from './sessions.js';
import { openPanel, sleep, testService, waitUntil, type StreamPart } from './test-kit.js';
import { wallHour } from './today.js';
import type { ConversationRow, MessageEvent, ServerEvents, TodaySummary } from './types.js';
import { fixedSettings } from '../core/test-kit.js';

function replying(text: string): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: async () => {
      const parts: StreamPart[] = [
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: text },
        { type: 'text-end', id: 't' },
        {
          type: 'finish',
          finishReason: { unified: 'stop', raw: undefined },
          usage: {
            inputTokens: { total: 10, noCache: 4, cacheRead: 6, cacheWrite: undefined },
            outputTokens: { total: 3, text: 3, reasoning: undefined },
          },
        },
      ];
      return { stream: simulateReadableStream({ chunks: parts }) };
    },
  });
}

type Received = {
  [K in keyof ServerEvents]: { event: K; data: ServerEvents[K] };
}[keyof ServerEvents];

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup({ secrets }: { secrets?: string[] } = {}) {
  const fileStore = createMemoryFileStore();
  const service = await testService({ fileStore, secrets });
  const sessions = createSessions({
    settings: fixedSettings({ model: replying('你好呀'), maxRetries: 0 }),
    prompts: testPrompts('你是测试助手'),
    storage: service.observed,
    fileStore,
    logger: { info() {}, warn() {}, error() {} },
  });
  cleanups.push(() => sessions.close(0));

  // 面板连着 SSE，收到的事件按顺序记下来；hello 不算
  const panel = await openPanel(service.request, (cleanup) => cleanups.push(cleanup));
  let taken = 1;

  /** 等到又收到 count 个事件，返回这之间收到的全部 */
  async function take(count: number): Promise<Received[]> {
    await service.relay.settled();
    await waitUntil(() => panel.received.length - taken >= count);
    // 多出来的事件也一并返回，好让断言看到
    await sleep(20);
    const events = panel.received.slice(taken) as Received[];
    taken += events.length;
    return events;
  }
  return { ...service, sessions, take };
}

const row = (event: Received) => event.data as ConversationRow;

describe('写入转成 SSE 事件', () => {
  it('转发的来源、被回复的消息（ADR-0020）：message 事件里的 metadata 带着它们', async () => {
    const { observed, sessions, take } = await setup();
    const id = await observed.createConversation({
      platform: 'telegram',
      platformConversationId: '-1001',
      title: '读书会',
    });
    await take(1);

    const conversation = await sessions.open(id);
    const forward = {
      name: '某频道',
      type: 'channel' as const,
      createdAt: '2026-12-01T02:00:00.000Z',
    };
    const replyTo = {
      name: 'Bob',
      uid: '22',
      createdAt: '2026-12-03T15:19:00.000Z',
      text: '明天几点开会？',
    };
    await conversation.append({
      author: { id: '11', name: 'Alice' },
      text: '转发的',
      platformMessageId: '100',
      forward,
      replyTo,
    });
    const appended = await take(2);
    const event = appended.find((e) => e.event === 'message')!.data as MessageEvent;
    expect(event.message.message.metadata).toMatchObject({ forward, replyTo });
  });

  it('工具的报错里带着密钥：message 事件里抹成 ***，写入的和之后改的都一样', async () => {
    const key = 'sk-test-0123456789';
    const { observed, take } = await setup({ secrets: [key] });
    const id = await observed.createConversation({ platform: 'cli' });
    await take(1);
    const store = await observed.openConversation(id);
    const failed = {
      id: 'reply',
      role: 'assistant',
      metadata: { createdAt: '2026-12-22T00:00:00.000Z' },
      parts: [
        {
          type: 'tool-fetch',
          toolCallId: 'c1',
          state: 'output-error',
          input: {},
          errorText: `Bearer ${key} 无效`,
        },
      ],
    } satisfies Message;

    await store.add(failed);
    const added = await take(2);
    await store.update(failed);
    const updated = await take(2);

    for (const [events, edited] of [
      [added, false],
      [updated, true],
    ] as const) {
      const event = events.find((e) => e.event === 'message')!.data as MessageEvent;
      expect(event.edited).toBe(edited);
      expect(event.message.message.parts).toEqual([
        { ...failed.parts[0], errorText: 'Bearer *** 无效' },
      ]);
      expect(JSON.stringify(events)).not.toContain(key);
    }
    expect(await store.get('reply')).toEqual(failed);
  });

  it('新会话、用户消息、回复、改名、编辑：面板依次收到对应的事件', async () => {
    const { observed, sessions, take } = await setup();

    // 新建会话：推这一行
    const id = await observed.createConversation({
      platform: 'telegram',
      platformConversationId: '-1001',
      title: '读书会',
    });
    const created = await take(1);
    expect(created.map((e) => e.event)).toEqual(['conversation']);
    expect(row(created[0]!)).toMatchObject({ id, title: '读书会', messages: 0, unread: 0 });

    // 用户消息：推这条消息，再推这一行（未读加一、预览）
    const conversation = await sessions.open(id);
    await conversation.append({
      author: { id: '11', name: 'Alice' },
      text: 'nori 在吗',
      platformMessageId: '100',
    });
    const appended = await take(2);
    expect(appended.map((e) => e.event)).toEqual(['message', 'conversation']);
    const userMessage = appended[0]!.data as MessageEvent;
    expect(userMessage).toMatchObject({
      conversationId: id,
      edited: false,
      message: { seq: 1, role: 'user', tools: {}, images: {} },
    });
    expect(userMessage.message.message.parts).toEqual([{ type: 'text', text: 'nori 在吗' }]);
    expect(row(appended[1]!)).toMatchObject({
      messages: 1,
      unread: 1,
      last: { seq: 1, author: 'Alice', text: 'nori 在吗' },
    });

    // 回复：助手的消息与这一行（洛璃的回复不算未读），模型调用写入后推今日概况
    const hourBefore = wallHour(new Date(), 'Asia/Singapore');
    for await (const _ of conversation.reply()) void _;
    const hourAfter = wallHour(new Date(), 'Asia/Singapore');
    const replied = await take(3);
    expect(replied.map((e) => e.event).sort()).toEqual(['conversation', 'message', 'today']);
    const assistant = replied.find((e) => e.event === 'message')!.data as MessageEvent;
    expect(assistant.message).toMatchObject({ seq: 2, role: 'assistant' });
    expect(
      assistant.message.message.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])),
    ).toEqual(['你好呀']);
    expect(row(replied.find((e) => e.event === 'conversation')!)).toMatchObject({
      messages: 2,
      unread: 1,
      last: { seq: 2, role: 'assistant', text: '你好呀' },
    });
    const today = replied.find((e) => e.event === 'today')!.data as TodaySummary;
    expect(today).toMatchObject({
      replies: 1,
      inputTokens: 10,
      cacheReadTokens: 6,
      outputTokens: 3,
      conversations: [{ id, title: '读书会', replies: 1 }],
    });
    // 每个钟点的回复数跟着更新：这次回复落在开始时（测试服务的时区）的那个钟点上
    expect(today.hours).toHaveLength(24);
    expect(today.hours.reduce((a, b) => a + b, 0)).toBe(1);
    expect([hourBefore, hourAfter]).toContain(today.hours.indexOf(1));
    expect(today.slots).toHaveLength(288);
    expect(today.slots.reduce((a, b) => a + b, 0)).toBe(1);
    expect([hourBefore, hourAfter]).toContain(Math.floor(today.slots.indexOf(1) / 12));

    // 改名：推这一行
    await observed.updateTitle(id, '新群名');
    const renamed = await take(1);
    expect(renamed.map((e) => e.event)).toEqual(['conversation']);
    expect(row(renamed[0]!)).toMatchObject({ id, title: '新群名' });

    // 编辑（Telegram 前端经包过的存储改历史）：推编辑过的消息与这一行
    await editMessage(await observed.openConversation(id), {
      platformMessageId: '100',
      text: 'nori 还在吗',
      editedAt: '2026-11-08T01:00:00.000Z',
    });
    const edited = await take(2);
    expect(edited.map((e) => e.event)).toEqual(['message', 'conversation']);
    expect(edited[0]!.data as MessageEvent).toMatchObject({
      conversationId: id,
      edited: true,
      message: { seq: 1, message: { metadata: { editedAt: '2026-11-08T01:00:00.000Z' } } },
    });
  });

  it('没有面板连着时不做事；写入照常', async () => {
    const service = await testService();
    const id = await service.observed.createConversation({ platform: 'cli' });
    const store = await service.observed.openConversation(id);
    await store.add({
      id: 'x',
      role: 'user',
      metadata: { createdAt: '2026-11-08T00:00:00.000Z' },
      parts: [{ type: 'text', text: '一' }],
    });
    await service.relay.settled();

    expect(await (await service.storage.openConversation(id)).count()).toBe(1);
    expect(service.entries.filter((e) => e.level === 'error')).toEqual([]);
  });

  it('写入出错时不通知，错误照样抛出', async () => {
    const service = await testService();
    const id = await service.observed.createConversation({ platform: 'telegram' });
    await service.relay.settled();
    const store = await service.observed.openConversation(id);
    const message = {
      id: 'dup',
      role: 'user' as const,
      metadata: { createdAt: '2026-11-08T00:00:00.000Z', platformMessageId: '1' },
      parts: [{ type: 'text' as const, text: '一' }],
    };
    await store.add(message);

    await expect(store.add({ ...message, id: 'dup2' })).rejects.toThrow();
    await expect(service.observed.updateTitle('nope', 'x')).rejects.toThrow();
  });
});
