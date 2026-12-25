import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import type { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createMemoryFileStore,
  createMemoryStorage,
  defineTool,
  installTools,
  openSqliteStorage,
  TextAndImages,
  type FileStore,
  type Message,
  type Storage,
} from '../core/index.js';
import { testPrompts } from '../core/test-prompts.js';
import { startFakeTelegram } from '../telegram/fake-api.js';
import { createLive } from './live.js';
import { createSessions } from './sessions.js';
import { startTelegramFrontend } from './telegram.js';
import {
  finish as finishWith,
  gate,
  httpError,
  openPanel,
  readAll,
  reasoning,
  recordingLogger,
  scripted,
  sleep,
  testService,
  text,
  toolCall,
  waitUntil,
  type ScriptItem,
} from './test-kit.js';
import type {
  Hello,
  LiveEvent,
  LiveReasoning,
  LiveReply,
  LiveSnapshot,
  LiveText,
  LiveTool,
  MessageEvent,
  MessagesResponse,
  ServiceStatus,
} from './types.js';
import { fixedSettings } from '../core/test-kit.js';

// ─── 模型 ───────────────────────────────────────────────────────────────

/** 每次请求的用量：带缓存读和思考的 token（看「此刻」的 end 事件里的用量） */
const usage = {
  inputTokens: { total: 120, noCache: 20, cacheRead: 100, cacheWrite: undefined },
  outputTokens: { total: 30, text: 25, reasoning: 5 },
};
const finish = (reason: 'stop' | 'tool-calls') => finishWith(reason, usage);

// ─── 工具 ───────────────────────────────────────────────────────────────

/** 1×1 的 PNG */
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** give 工具按名字返回的结果：给面板的文字怎么来，各种样子各一个 */
const gifts = {
  text: () => '晴，26 度',
  // 第 2000 个字符落在一个 emoji 中间
  long: () => `${'字'.repeat(1999)}😀${'字'.repeat(500)}`,
  object: () => ({ 城市: '上海', 温度: [26, 31] }),
  longObject: () => ({ text: '长'.repeat(3000) }),
  nothing: () => undefined,
  date: () => new Date('2026-12-22T00:00:00.000Z'),
  picture: () => new TextAndImages({ images: [{ data: png, mediaType: 'image/png' }] }),
  rich: () =>
    new TextAndImages({
      text: '图'.repeat(2500),
      images: [{ data: png, mediaType: 'image/png' }],
      transient: { text: '只给模型看的话', images: [{ data: png, mediaType: 'image/png' }] },
      ui: { note: '只给界面的数据' },
    }),
} satisfies Record<string, () => unknown>;
type Gift = keyof typeof gifts;
const giftNames = Object.keys(gifts) as Gift[];

const tools = installTools(
  [
    defineTool({
      name: 'give',
      description: '返回指定的一种结果',
      input: z.object({ what: z.enum(giftNames) }),
      execute: ({ what }): unknown => gifts[what](),
    }),
    defineTool({
      name: 'take',
      description: '收下任意的参数',
      input: z.record(z.string(), z.unknown()),
      execute: () => '收下了',
    }),
    defineTool({
      name: 'look',
      description: '看一张图',
      input: z.object({ url: z.string() }),
      execute: async () => {
        await sleep(30);
        return new TextAndImages({
          text: '一张图',
          images: [{ data: png, mediaType: 'image/png' }],
        });
      },
    }),
    defineTool({
      name: 'broken',
      description: '总是出错',
      input: z.object({}),
      execute: async () => {
        throw new Error('坏了\n第二行不该出现');
      },
    }),
    defineTool({
      name: 'stuck',
      description: '一直不结束，直到被中止',
      input: z.object({}),
      execute: (_input, ctx) =>
        new Promise((_, reject) => {
          ctx.abortSignal.addEventListener('abort', () => reject(new Error('被中止')), {
            once: true,
          });
        }),
    }),
  ],
  {},
).tools;

// ─── 服务与面板 ─────────────────────────────────────────────────────────

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 服务的网页部分加会话管理（testService 给了模型），会话管理的回复由「此刻」旁听；重试两次 */
async function setup({
  model,
  storage = createMemoryStorage(),
  fileStore = createMemoryFileStore(),
  ...options
}: {
  model: MockLanguageModelV4;
  storage?: Storage;
  fileStore?: FileStore;
} & NonNullable<Parameters<typeof testService>[0]>) {
  const service = await testService({
    model,
    tools,
    maxRetries: 2,
    storage,
    fileStore,
    ...options,
  });
  const sessions = service.sessions!;
  cleanups.push(() => sessions.close(0, 200));
  return { ...service, sessions };
}

/** 新建一个会话，记一条用户消息 */
async function conversationWith(
  { observed, sessions }: Awaited<ReturnType<typeof setup>>,
  platform = 'cli',
) {
  const id = await observed.createConversation({ platform });
  const conversation = await sessions.open(id);
  await conversation.append({ author: { name: 'Alice' }, text: '你好' });
  return { id, conversation };
}

/** 连上 SSE 的面板（openPanel）：另给 hello、live 事件、状态，和等 live 事件的两个办法 */
async function panel(request: (path: string) => Response | Promise<Response>) {
  const opened = await openPanel(request, (cleanup) => cleanups.push(cleanup));
  const { received } = opened;
  const live = () => opened.of<LiveEvent>('live');
  return {
    received,
    hello: received[0]!.data as Hello,
    live,
    get ended() {
      return opened.ended;
    },
    /** 等到收到满足条件的 live 事件，返回它 */
    async next(check: (event: LiveEvent) => boolean, timeoutMs = 3000): Promise<LiveEvent> {
      await waitUntil(() => live().some(check), timeoutMs);
      return live().find(check)!;
    },
    /** 等到收到 seq 为 seq 的 live 事件（已收到全部事件） */
    async upTo(seq: number): Promise<void> {
      await waitUntil(() => (live().at(-1)?.seq ?? (received[0]!.data as Hello).live.seq) >= seq);
    },
    statuses: () => opened.of<ServiceStatus>('status'),
  };
}

/**
 * 面板该做的：从 hello 的现场出发，依次应用 live 事件。序号必须一个接一个（不丢不重），
 * 否则抛错。返回重建出的现场
 */
function rebuild(snapshot: LiveSnapshot, events: LiveEvent[]): LiveSnapshot {
  const replies = new Map(
    structuredClone(snapshot.replies).map((reply) => [reply.conversationId, reply]),
  );
  let seq = snapshot.seq;
  for (const event of events) {
    if (event.seq !== seq + 1) throw new Error(`序号不连续：${seq} 之后是 ${event.seq}`);
    seq = event.seq;
    const id = event.conversationId;
    let reply = replies.get(id);
    switch (event.type) {
      case 'cancel':
      case 'end':
        replies.delete(id);
        continue;
      case 'wait':
        reply = {
          conversationId: id,
          state: event.state,
          waitingSince: event.at,
          again: false,
          parts: [],
        };
        replies.set(id, reply);
        break;
      case 'again':
        if (reply) reply.again = true;
        else {
          reply = { conversationId: id, state: event.state, again: true, parts: [] };
          replies.set(id, reply);
        }
        if (event.queuedFrom !== undefined) reply.queuedFrom = event.queuedFrom;
        break;
      case 'dequeue':
        reply!.again = false;
        delete reply!.queuedFrom;
        break;
      case 'start': {
        const waiting = reply?.startedAt === undefined ? reply?.waitingSince : undefined;
        reply = {
          conversationId: id,
          ...(event.replyId ? { replyId: event.replyId } : {}),
          state: event.state,
          ...(waiting ? { waitingSince: waiting } : {}),
          startedAt: event.at,
          again: event.again ?? false,
          ...(event.queuedFrom !== undefined ? { queuedFrom: event.queuedFrom } : {}),
          parts: [],
        };
        replies.set(id, reply);
        break;
      }
      case 'reasoning-start':
        reply!.parts[event.part] = {
          type: 'reasoning',
          step: event.step,
          text: '',
          startedAt: event.at,
        };
        break;
      case 'reasoning-delta':
        (reply!.parts[event.part] as LiveReasoning).text += event.text;
        break;
      case 'reasoning-end':
        (reply!.parts[event.part] as LiveReasoning).endedAt = event.at;
        break;
      case 'text-delta': {
        reply!.parts[event.part] ??= { type: 'text', step: event.step, text: '' };
        (reply!.parts[event.part] as LiveText).text += event.text;
        break;
      }
      case 'tool-start':
        reply!.parts[event.part] = {
          type: 'tool',
          step: event.step,
          callId: event.callId,
          name: event.name,
          input: event.input,
          startedAt: event.at,
          ...(event.summary !== undefined ? { summary: event.summary } : {}),
        };
        break;
      case 'tool-end': {
        const tool = reply!.parts[event.part] as LiveTool;
        Object.assign(tool, {
          endedAt: event.at,
          ok: event.ok,
          ...(event.error !== undefined ? { error: event.error } : {}),
          ...(event.images ? { images: event.images } : {}),
          ...(event.output ? { output: event.output } : {}),
        });
        if (event.summary !== undefined) tool.summary = event.summary;
        else delete tool.summary;
        break;
      }
      case 'retry':
        reply!.retry = event.retry;
        break;
      case 'switch':
        (reply!.switches ??= []).push(event.switch);
        break;
      case 'reset':
        reply!.parts.splice(event.keep);
        for (const switched of reply!.switches ?? []) {
          switched.part = Math.min(switched.part, event.keep);
        }
        break;
    }
    reply!.state = event.state;
    if (event.toolName) reply!.toolName = event.toolName;
    else delete reply!.toolName;
  }
  return { seq, replies: [...replies.values()] };
}

const byConversation = (snapshot: LiveSnapshot) =>
  [...snapshot.replies].sort((a, b) => a.conversationId.localeCompare(b.conversationId));

/** 一段一段地列出类型，连续同类型的逐字片段合成一项 */
function outline(events: LiveEvent[]): string[] {
  const types: string[] = [];
  for (const event of events) {
    const type =
      event.type === 'tool-start' || event.type === 'tool-end'
        ? `${event.type}:${event.callId}`
        : event.type;
    if (type.endsWith('-delta') && types.at(-1) === type) continue;
    types.push(type);
  }
  return types;
}

function textOf(events: LiveEvent[], part: number): string {
  return events
    .flatMap((event) => (event.type === 'text-delta' && event.part === part ? [event.text] : []))
    .join('');
}

function partsText(reply: LiveReply | undefined, type: 'text' | 'reasoning'): string[] {
  return (reply?.parts ?? []).flatMap((part) => (part.type === type ? [part.text] : []));
}

// ─── 测试 ───────────────────────────────────────────────────────────────

describe('「此刻」：回复的实时事件', () => {
  it('一次回复：思考、文字、成功与出错的工具调用依次到达，时间与内容都对，逐字片段合并后拼起来与原文相同', async () => {
    const thought = ['想', '一', '想'];
    const before = [...'我去查一下'];
    const after = [...'查到了，是一张 1×1 的图。'];
    const model = scripted(
      [
        ...reasoning('r', thought),
        ...text('t1', before),
        ...toolCall('look', { url: 'https://example.com/a.png' }, 'c1'),
        ...toolCall('broken', {}, 'c2'),
        finish('tool-calls'),
      ],
      [...text('t2', after), finish('stop')],
    );
    const service = await setup({ model });
    const watcher = await panel(service.request);
    const { id, conversation } = await conversationWith(service);

    await readAll(conversation.reply());
    const end = await watcher.next((event) => event.type === 'end');
    const events = watcher.live();
    const stored = (await conversation.messages()).at(-1)!;

    expect(outline(events)).toEqual([
      'start',
      'reasoning-start',
      'reasoning-delta',
      'reasoning-end',
      'text-delta',
      'tool-start:c1',
      'tool-start:c2',
      'tool-end:c2',
      'tool-end:c1',
      'text-delta',
      'end',
    ]);
    // 序号从 1 起一个接一个；都属于这个会话、这次回复（回复 id 就是写进历史的那条）
    expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index + 1));
    expect(events.every((event) => event.conversationId === id)).toBe(true);
    expect(events.every((event) => event.replyId === stored.id)).toBe(true);

    const find = <T extends LiveEvent['type']>(
      type: T,
      check: (e: LiveEvent) => boolean = () => true,
    ) =>
      events.find((event) => event.type === type && check(event)) as Extract<
        LiveEvent,
        { type: T }
      >;
    const start = find('start');
    expect(start.state).toBe('thinking');

    // 思考：开始、内容、结束（结束带开始时间）
    const thinking = find('reasoning-start');
    expect(thinking).toMatchObject({ part: 0, step: 1, state: 'thinking' });
    expect(events.flatMap((e) => (e.type === 'reasoning-delta' ? [e.text] : [])).join('')).toBe(
      thought.join(''),
    );
    const thought_end = find('reasoning-end');
    expect(thought_end.startedAt).toBe(thinking.at);
    expect(Date.parse(thought_end.at)).toBeGreaterThanOrEqual(Date.parse(thinking.at));

    // 文字：两步各一段，拼起来与原文相同；逐字片段被合并了
    expect(textOf(events, 1)).toBe(before.join(''));
    expect(textOf(events, 4)).toBe(after.join(''));
    expect(find('text-delta', (e) => e.type === 'text-delta' && e.part === 4)).toMatchObject({
      step: 2,
      state: 'replying',
    });
    const deltas = events.filter((event) => event.type === 'text-delta').length;
    expect(deltas).toBeLessThan(before.length + after.length);

    // 工具：开始带名字、参数的前一截、开始时间；结束带结果（成功的图片、出错的一句话）与耗时
    const look = find('tool-start', (e) => e.type === 'tool-start' && e.callId === 'c1');
    expect(look).toMatchObject({
      part: 2,
      step: 1,
      name: 'look',
      input: '{"url":"https://example.com/a.png"}',
      state: 'tool',
      toolName: 'look',
    });
    const lookEnd = find('tool-end', (e) => e.type === 'tool-end' && e.callId === 'c1');
    const [image] = (
      stored.parts.find((part) => part.type === 'tool-look') as {
        output: { parts: Array<{ type: string; url?: string }> };
      }
    ).output.parts.filter((part) => part.type === 'image');
    expect(lookEnd).toMatchObject({
      part: 2,
      ok: true,
      startedAt: look.at,
      images: [
        { src: `/api/files/${image!.url!.slice('luoli-file:'.length)}`, width: 1, height: 1 },
      ],
      state: 'thinking',
    });
    expect(Date.parse(lookEnd.at) - Date.parse(look.at)).toBeGreaterThanOrEqual(25);
    const broken = find('tool-end', (e) => e.type === 'tool-end' && e.callId === 'c2');
    const errorText = (
      stored.parts.find((part) => part.type === 'tool-broken') as {
        errorText: string;
      }
    ).errorText;
    expect(broken).toMatchObject({ part: 3, ok: false, error: errorText.split('\n')[0] });
    expect(broken.error).not.toContain('第二行');
    // c2 结束时 c1 还在跑：仍是调用工具，显示还在跑的那个
    expect(broken).toMatchObject({ state: 'tool', toolName: 'look' });

    // 结束：用时、用量与写进历史的相同；上次回复就是这一次
    expect(end).toMatchObject({
      type: 'end',
      outcome: 'completed',
      startedAt: start.at,
      usage: stored.metadata!.usage,
      lastReply: { conversationId: id, at: end.at },
    });
    expect(end.type === 'end' && end.usage?.cacheRead).toBe(200);

    // 结束后现场里没有了；新连上的面板拿到的上次回复也是这一次
    expect(service.live.snapshot().replies).toEqual([]);
    const late = await panel(service.request);
    expect(late.hello.live).toEqual({ seq: events.length, replies: [] });
    expect(late.hello.lastReply).toEqual({ conversationId: id, at: end.at });
    // 从空的现场重建：与收到的事件一致
    expect(rebuild({ seq: 0, replies: [] }, events)).toEqual({ seq: events.length, replies: [] });
  });

  it('重试与重新生成：推出重试；reset 之后作废的那一步不在现场里，重连拿到的也没有', async () => {
    const regenerate = gate();
    const model = scripted(
      httpError(429),
      [
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: '作废' },
        { type: 'text-delta', id: 't', delta: '的半截' },
        { type: 'error', error: { message: '服务端过载' } },
      ],
      // 重新生成的那次：SDK 在它的第一段出来时才放出重试提示与 reset-step，之后停住
      [
        { type: 'text-start', id: 't' },
        { gate: regenerate.promise },
        { type: 'text-delta', id: 't', delta: '完整' },
        { type: 'text-delta', id: 't', delta: '回复' },
        { type: 'text-end', id: 't' },
        finish('stop'),
      ],
    );
    const service = await setup({ model });
    const watcher = await panel(service.request);
    const { id, conversation } = await conversationWith(service);

    const done = readAll(conversation.reply());
    const reset = await watcher.next((event) => event.type === 'reset');
    const retries = watcher.live().filter((event) => event.type === 'retry');
    expect(retries.map((event) => event.type === 'retry' && event.retry)).toEqual([
      { phase: 'request', attempt: 1, maxRetries: 2, statusCode: 429, at: retries[0]!.at },
      { phase: 'stream', attempt: 1, maxRetries: 2, at: retries[1]!.at },
    ]);
    expect(retries[0]).toMatchObject({ state: 'retry' });
    expect(reset).toMatchObject({ step: 1, keep: 0, state: 'thinking' });
    expect(outline(watcher.live())).toEqual(['start', 'retry', 'text-delta', 'retry', 'reset']);

    // 正在重新生成：现场里没有作废的文字，最近一次重试是流中途的那次
    const [reply] = service.live.snapshot().replies;
    expect(reply).toMatchObject({ conversationId: id, parts: [], state: 'thinking' });
    expect(reply!.retry).toMatchObject({ phase: 'stream', attempt: 1 });
    const late = await panel(service.request);
    expect(late.hello.live).toEqual(service.live.snapshot());

    regenerate.open();
    await done;
    await watcher.next((event) => event.type === 'end');
    await late.next((event) => event.type === 'end');
    // 收尾前的那一刻：两个面板重建出来的都只有重新生成的文字
    for (const [seen, from] of [
      [watcher.live(), { seq: 0, replies: [] } as LiveSnapshot],
      [late.live(), late.hello.live],
    ] as const) {
      const beforeEnd = rebuild(from, seen.slice(0, -1));
      expect(partsText(beforeEnd.replies[0], 'text')).toEqual(['完整回复']);
    }
  });

  it('换模型来源：每次推一句提示，写明在第几段前面；说到一半换的，后面跟着 reset；刷新以后这次回复里出过的都在', async () => {
    const finishing = gate();
    const looks = [
      ...toolCall('look', { url: 'https://example.com/a.png' }, 'c1'),
      finish('tool-calls'),
    ];
    const service = await setup({
      model: scripted(),
      maxRetries: 0,
      secrets: ['a.test'],
      sources: {
        sources: [
          { id: 'a', name: 'a.test 网关', model: scripted(looks, httpError(429)) },
          {
            id: 'b',
            name: '备用',
            model: scripted([
              { type: 'text-start', id: 't' },
              { type: 'text-delta', id: 't', delta: '半截' },
              { type: 'error', error: { message: '服务端过载' } },
            ]),
          },
          {
            id: 'c',
            name: '第三家',
            model: scripted([
              { type: 'text-start', id: 't' },
              { type: 'text-delta', id: 't', delta: '好了' },
              { gate: finishing.promise },
              { type: 'text-end', id: 't' },
              finish('stop'),
            ]),
          },
        ],
      },
    });
    const watcher = await panel(service.request);
    const { conversation } = await conversationWith(service);
    const done = readAll(conversation.reply());
    await watcher.next((event) => event.type === 'text-delta' && event.text === '好了');

    expect(outline(watcher.live())).toEqual([
      'start',
      'tool-start:c1',
      'tool-end:c1',
      'switch',
      'text-delta',
      'switch',
      'reset',
      'text-delta',
    ]);
    const switches = watcher.live().flatMap((event) => (event.type === 'switch' ? [event] : []));
    expect(switches).toMatchObject([
      // 名称里带着的密钥照样抹掉
      {
        state: 'thinking',
        switch: { part: 1, text: '「*** 网关」请求过于频繁，已改用「备用」' },
      },
      { state: 'thinking', switch: { part: 2, text: '「备用」输出中断，已改用「第三家」' } },
    ]);
    // 刷新：两句都在，作废的那半截不占位置
    const late = await panel(service.request);
    const [reply] = late.hello.live.replies;
    expect(reply!.switches).toEqual([switches[0]!.switch, { ...switches[1]!.switch, part: 1 }]);
    expect(rebuild({ seq: 0, replies: [] }, watcher.live())).toEqual(late.hello.live);

    finishing.open();
    await done;

    // 还攒着的字先推出去，提示记在它后面
    const sent: LiveEvent[] = [];
    const live = createLive({
      broadcast: (event) => sent.push(event),
      logger: recordingLogger().logger,
    });
    const listener = live.listener({ conversationId: 'w1' });
    listener.chunk?.({ type: 'start', messageId: 'r1' });
    listener.chunk?.({ type: 'text-start', id: 't' });
    listener.chunk?.({ type: 'text-delta', id: 't', delta: '半截' });
    listener.chunk?.({ type: 'data-switch', data: { text: '已改用' }, transient: true });
    expect(sent.slice(1)).toMatchObject([
      { type: 'text-delta', text: '半截' },
      { type: 'switch', switch: { part: 1 } },
    ]);
  });

  it('出错：end 带错误的一句话与状态码，没有用量；现场里去掉，上次回复不变', async () => {
    const model = scripted(httpError(401));
    const service = await setup({ model });
    const watcher = await panel(service.request);
    const { id, conversation } = await conversationWith(service);

    await readAll(conversation.reply());
    const end = await watcher.next((event) => event.type === 'end');

    expect(outline(watcher.live())).toEqual(['start', 'end']);
    expect(end).toEqual({
      type: 'end',
      seq: 2,
      conversationId: id,
      replyId: watcher.live()[0]!.replyId,
      at: end.at,
      outcome: 'failed',
      startedAt: watcher.live()[0]!.at,
      error: 'API key 无效或无权限',
      statusCode: 401,
    });
    expect(service.live.snapshot()).toEqual({ seq: 2, replies: [] });
    expect(service.live.lastReply).toBeUndefined();
  });

  it('对方的说明只取第一行，截到 200 字；里面的数字不当成状态码', async () => {
    const service = await setup({
      model: scripted(
        httpError(400, 'HTTP 503 from upstream\n第二行'),
        httpError(400, '长'.repeat(300)),
      ),
    });
    const watcher = await panel(service.request);
    const { conversation } = await conversationWith(service);
    await readAll(conversation.reply());
    await readAll(conversation.reply());
    const ends = () => watcher.live().filter((event) => event.type === 'end');
    await waitUntil(() => ends().length === 2);

    const prefix = '请求失败（400）：';
    expect(ends()).toMatchObject([
      { error: `${prefix}HTTP 503 from upstream`, statusCode: 400 },
      { error: `${prefix}${'长'.repeat(199 - prefix.length)}…`, statusCode: 400 },
    ]);
  });

  it('重试用尽：写明最后一次的原因，带着状态码；重试事件各推一次', async () => {
    const model = scripted(httpError(503), httpError(503), httpError(503));
    const service = await setup({ model });
    const watcher = await panel(service.request);
    const { conversation } = await conversationWith(service);

    await readAll(conversation.reply());
    const end = await watcher.next((event) => event.type === 'end');

    expect(outline(watcher.live())).toEqual(['start', 'retry', 'retry', 'end']);
    expect(end).toMatchObject({ outcome: 'failed', error: '模型服务出错（503）', statusCode: 503 });
  });

  it('中止：end 为 aborted；还开着的思考与工具调用先各自收尾；现场里去掉', async () => {
    const model = scripted([
      ...reasoning('r', ['想']),
      ...text('t', ['先说一句']),
      ...toolCall('stuck', {}, 'c1'),
      finish('tool-calls'),
    ]);
    const service = await setup({ model });
    const watcher = await panel(service.request);
    const { conversation } = await conversationWith(service);

    const controller = new AbortController();
    const done = readAll(conversation.reply({ abortSignal: controller.signal }));
    await watcher.next((event) => event.type === 'tool-start');
    controller.abort();
    await done;
    const end = await watcher.next((event) => event.type === 'end');

    expect(end).toMatchObject({ outcome: 'aborted' });
    expect(end.type === 'end' && end.usage).toBeUndefined();
    const toolEnd = watcher.live().find((event) => event.type === 'tool-end');
    expect(toolEnd).toMatchObject({ callId: 'c1', ok: false });
    expect(watcher.live().indexOf(toolEnd!)).toBeLessThan(watcher.live().indexOf(end));
    expect(service.live.snapshot().replies).toEqual([]);
  });

  it('前端不读了、取消回复：也算中止，现场里去掉', async () => {
    const hold = gate();
    const model = scripted([
      ...text('t', ['一半']),
      { gate: hold.promise },
      ...text('u', ['另一半']),
      finish('stop'),
    ]);
    const service = await setup({ model });
    const watcher = await panel(service.request);
    const { conversation } = await conversationWith(service);

    const reader = conversation.reply().getReader();
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      if (read.value.type === 'text-end') break;
    }
    await reader.cancel();
    const end = await watcher.next((event) => event.type === 'end');

    expect(end).toMatchObject({ outcome: 'aborted' });
    expect(service.live.snapshot().replies).toEqual([]);
    hold.open();
  });

  it('回复进行到一半时连上：先拿到现场，再接着收；拼起来与完整的流一致，不丢不重', async () => {
    const thought = [...'先想一想这个问题该怎么回答'];
    const first = [...'这是第一段话，'.repeat(6)];
    const second = [...'这是查完之后的第二段话。'.repeat(6)];
    const pause = gate();
    const model = scripted(
      [
        ...reasoning('r', thought, 4),
        ...text('t1', first, 4),
        ...toolCall('look', { url: 'https://example.com/b.png' }, 'c1'),
        finish('tool-calls'),
      ],
      [
        ...text('t2', second.slice(0, 20), 4),
        { gate: pause.promise },
        ...text('t3', second.slice(20), 4),
        finish('stop'),
      ],
    );
    const service = await setup({ model });
    const early = await panel(service.request);
    const { id, conversation } = await conversationWith(service);

    const done = readAll(conversation.reply());
    // 回复进行期间每隔一会儿连上一个面板：有的正好在攒逐字片段时连上
    const panels: Array<Awaited<ReturnType<typeof panel>>> = [];
    const joining = (async () => {
      while (panels.length < 12) {
        await sleep(23);
        panels.push(await panel(service.request));
      }
    })();
    await joining;
    // 停在第二步中间：现场就是迄今推出的全部事件的结果，面板重建出的与它相同
    await waitUntil(() => service.live.snapshot().replies[0]?.parts.length === 4, 5000);
    const paused = service.live.snapshot();
    for (const watcher of [early, ...panels]) {
      await watcher.upTo(paused.seq);
      expect(byConversation(rebuild(watcher.hello.live, watcher.live()))).toEqual(
        byConversation(paused),
      );
    }
    const middle = await panel(service.request);
    expect(middle.hello.live).toEqual(paused);
    expect(panels.some((watcher) => watcher.hello.live.replies.length > 0)).toBe(true);

    pause.open();
    await done;
    for (const watcher of [early, middle, ...panels]) {
      await watcher.next((event) => event.type === 'end');
      // 结束前的那一刻：文字、思考与模型输出的完全相同
      const seen = watcher.live();
      const last = rebuild(watcher.hello.live, seen.slice(0, -1)).replies.find(
        (reply) => reply.conversationId === id,
      );
      expect(partsText(last, 'reasoning')).toEqual([thought.join('')]);
      expect(partsText(last, 'text')).toEqual([
        first.join(''),
        second.slice(0, 20).join(''),
        second.slice(20).join(''),
      ]);
      expect(last!.parts.filter((part): part is LiveTool => part.type === 'tool')).toEqual([
        expect.objectContaining({ callId: 'c1', ok: true }),
      ]);
      // 收到的第一个 live 事件正好接着 hello 的现场
      expect(seen[0]!.seq).toBe(watcher.hello.live.seq + 1);
    }
  });

  /** 只有会话管理与「此刻」（broadcast 由测试给），不装网页服务 */
  async function bare(model: MockLanguageModelV4, broadcast: (event: LiveEvent) => void) {
    const storage = createMemoryStorage();
    const { logger, entries } = recordingLogger();
    const live = createLive({ broadcast, logger });
    const sessions = createSessions({
      settings: fixedSettings({ model }),
      prompts: testPrompts('你是测试助手'),
      storage,
      fileStore: createMemoryFileStore(),
      logger,
    });
    sessions.onReply(live.listener);
    cleanups.push(() => sessions.close(0, 200));
    const id = await storage.createConversation({ platform: 'cli' });
    const conversation = await sessions.open(id);
    await conversation.append({ author: { name: 'Alice' }, text: '你好' });
    return { live, sessions, conversation, entries };
  }

  it('旁听出错不影响回复：推事件总是出错（含合并计时器到点时），回复照常写入历史，现场里不留，日志只记一次', async () => {
    // 片段之间隔 80 毫秒，超过合并的 50 毫秒：逐字片段由计时器到点推出（计时器里出错不能让进程退出）
    const { live, sessions, conversation, entries } = await bare(
      scripted([
        ...reasoning('r', ['想', '一想'], 80),
        ...text('t', ['照', '常'], 80),
        finish('stop'),
      ]),
      () => {
        throw new Error('推不出去');
      },
    );

    const chunks = await readAll(conversation.reply());
    // 再等过一个合并窗口：计时器都到点过了
    await sleep(120);

    expect(chunks.some((chunk) => chunk.type === 'finish')).toBe(true);
    const messages: Message[] = await conversation.messages();
    expect(messages.at(-1)?.parts.find((part) => part.type === 'text')).toMatchObject({
      text: '照常',
    });
    expect(sessions.replying).toBe(0);
    expect(live.snapshot().replies).toEqual([]);
    expect(entries.filter((entry) => entry.msg === 'live.failed')).toHaveLength(1);
    expect(entries.filter((entry) => entry.msg === 'sessions.listener_failed')).toEqual([]);
  });

  it('结束时收尾推事件出错：这一条照样从现场里去掉，end 照样推出', async () => {
    const hold = gate();
    const sent: LiveEvent[] = [];
    let failures = 0;
    // 只在推 reasoning-end（中止时给还在想的那段收尾）时出错一次
    const { live, conversation, entries } = await bare(
      scripted([
        { type: 'reasoning-start', id: 'r' },
        { type: 'reasoning-delta', id: 'r', delta: '想' },
        { gate: hold.promise },
        finish('stop'),
      ]),
      (event) => {
        if (event.type === 'reasoning-end' && failures++ === 0) throw new Error('推不出去');
        sent.push(event);
      },
    );

    const controller = new AbortController();
    const done = readAll(conversation.reply({ abortSignal: controller.signal }));
    await waitUntil(() => sent.some((event) => event.type === 'reasoning-delta'));
    expect(live.snapshot().replies).toEqual([expect.objectContaining({ state: 'thinking' })]);
    controller.abort();
    await done;

    expect(failures).toBe(1);
    expect(live.snapshot().replies).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: 'end', outcome: 'aborted' });
    expect(entries.filter((entry) => entry.msg === 'live.failed')).toHaveLength(1);
    hold.open();
  });
});

describe('「此刻」：工具的参数和结果', () => {
  /** 模型一步里调用这些工具，下一步说一句话；第二步停在 hold（给了时） */
  const calling = (calls: ScriptItem[][], hold?: Promise<void>) =>
    scripted(
      [...calls.flat(), finish('tool-calls')],
      [...(hold ? [{ gate: hold }] : []), ...text('t', ['好了']), finish('stop')],
    );
  const giving = (names: readonly Gift[]) =>
    names.map((what) => toolCall('give', { what }, `give-${what}`));

  /** 收到的 tool-end 事件，按调用 id */
  const toolEnds = (events: LiveEvent[]) =>
    Object.fromEntries(
      events.flatMap((event) => (event.type === 'tool-end' ? [[event.callId, event]] : [])),
    );

  it('成功的带结果的文字、总长度、截没截：超过 2000 字的截短，非字符串的转成 JSON，带图片的只算文字', async () => {
    const service = await setup({ model: calling(giving(giftNames)) });
    const watcher = await panel(service.request);
    const { conversation } = await conversationWith(service);

    await readAll(conversation.reply());
    await watcher.next((event) => event.type === 'end');
    const ends = toolEnds(watcher.live());
    const output = (what: Gift) => ends[`give-${what}`]!.output;

    expect(output('text')).toEqual({ text: '晴，26 度', chars: 6, truncated: false });
    // 不切开 emoji：少一个字符
    expect(output('long')).toEqual({ text: '字'.repeat(1999), chars: 2501, truncated: true });
    expect(output('object')).toEqual({
      text: '{"城市":"上海","温度":[26,31]}',
      chars: 24,
      truncated: false,
    });
    expect(output('longObject')).toEqual({
      text: `{"text":"${'长'.repeat(1991)}`,
      chars: 3011,
      truncated: true,
    });
    expect(output('nothing')).toEqual({ text: 'null', chars: 4, truncated: false });

    // 带图片的：图片在 images 里；只给模型看的、给界面的数据都不推
    expect(output('picture')).toEqual({ text: '', chars: 0, truncated: false });
    expect(ends['give-picture']!.images).toHaveLength(1);
    expect(output('rich')).toEqual({ text: '图'.repeat(2000), chars: 2500, truncated: true });
    expect(ends['give-rich']!.images).toHaveLength(1);
    expect(JSON.stringify(ends['give-rich'])).not.toMatch(/只给模型看的话|只给界面的数据/);
  });

  it('参数最多 2000 字：放得下的原样；字符串太长时只截短它们，仍能解析；字段太多时截整串', async () => {
    const fits = { 内容: '字'.repeat(1900), 次数: 3 };
    const long = {
      标题: '周报',
      正文: '"引号"\n'.repeat(1000),
      附录: { 段落: ['短的一段', '😀'.repeat(3000)] },
      次数: 3,
    };
    const list = {
      段落: Array.from({ length: 40 }, (_, index) => `${index}：${'字'.repeat(200)}`),
    };
    const many = Object.fromEntries(
      Array.from({ length: 500 }, (_, index) => [`字段${index}`, index]),
    );
    const service = await setup({
      model: calling([
        toolCall('take', fits, 'fits'),
        toolCall('take', long, 'long'),
        toolCall('take', list, 'list'),
        toolCall('take', many, 'many'),
      ]),
    });
    const watcher = await panel(service.request);
    const { conversation } = await conversationWith(service);

    await readAll(conversation.reply());
    await watcher.next((event) => event.type === 'end');
    const inputs = Object.fromEntries(
      watcher
        .live()
        .flatMap((event) => (event.type === 'tool-start' ? [[event.callId, event.input]] : [])),
    );

    expect(inputs.fits).toBe(JSON.stringify(fits));

    expect([...inputs.long!].length).toBeLessThanOrEqual(2000);
    // 截到刚好放得下，不多截
    expect([...inputs.long!].length).toBeGreaterThan(1990);
    const shown = JSON.parse(inputs.long!) as typeof long;
    expect(shown).toEqual({
      标题: '周报',
      正文: expect.stringMatching(/^"引号"\n[^]*…$/),
      附录: { 段落: ['短的一段', expect.stringMatching(/^(😀)+…$/u)] },
      次数: 3,
    });
    expect(long.正文.startsWith(shown.正文.slice(0, -1))).toBe(true);

    // 每个都不算长、合起来太长的也一样
    expect([...inputs.list!].length).toBeLessThanOrEqual(2000);
    const paragraphs = (JSON.parse(inputs.list!) as typeof list).段落;
    expect(paragraphs).toHaveLength(40);
    expect(paragraphs[39]).toMatch(/^39：字+…$/);

    expect(inputs.many).toBe(`${JSON.stringify(many).slice(0, 1999)}…`);
  });

  it('后连上的面板从现场里拿得到参数和结果，和照事件重建的相同', async () => {
    const hold = gate();
    const service = await setup({
      model: calling([...giving(['long', 'rich']), toolCall('broken', {}, 'c1')], hold.promise),
    });
    const watcher = await panel(service.request);
    const { conversation } = await conversationWith(service);

    const done = readAll(conversation.reply());
    await waitUntil(
      () => watcher.live().filter((event) => event.type === 'tool-end').length === 3,
      3000,
    );
    const late = await panel(service.request);
    const parts = late.hello.live.replies[0]!.parts as LiveTool[];
    expect(parts.map(({ input, output }) => ({ input, output }))).toEqual([
      {
        input: '{"what":"long"}',
        output: { text: '字'.repeat(1999), chars: 2501, truncated: true },
      },
      {
        input: '{"what":"rich"}',
        output: { text: '图'.repeat(2000), chars: 2500, truncated: true },
      },
      { input: '{}', output: undefined },
    ]);
    await watcher.upTo(late.hello.live.seq);
    expect(rebuild(watcher.hello.live, watcher.live())).toEqual(late.hello.live);
    hold.open();
    await done;
  });

  it('同一次调用，实时事件里的结果和历史消息接口给出的一致：文字、总长度、截没截', async () => {
    // 历史从数据库读回来，和实际运行时一样经过一遍 JSON
    const storage = openSqliteStorage(':memory:');
    cleanups.push(() => storage.close());
    const service = await setup({ model: calling(giving(giftNames)), storage });
    const watcher = await panel(service.request);
    const { id, conversation } = await conversationWith(service);

    await readAll(conversation.reply());
    await watcher.next((event) => event.type === 'end');
    const ends = toolEnds(watcher.live());
    const { messages } = (await (
      await service.request(`/api/conversations/${id}/messages`)
    ).json()) as MessagesResponse;
    const reply = messages.at(-1)!;

    /** 接口给出的结果里的文字：没截短的非字符串是原来的值，转成 JSON */
    const textIn = (output: unknown) => {
      if (typeof output === 'string') return output;
      const { type, parts } = (output ?? {}) as {
        type?: string;
        parts?: Array<{ type: string; text?: string }>;
      };
      return type === 'luoli-content'
        ? parts!.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')
        : JSON.stringify(output ?? null);
    };
    const stored = reply.message.parts.flatMap((part) =>
      part.type === 'tool-give' ? [part as { toolCallId: string; output?: unknown }] : [],
    );
    expect(stored).toHaveLength(giftNames.length);
    for (const { toolCallId, output } of stored) {
      const { chars, truncated } = reply.tools[toolCallId]!;
      expect(ends[toolCallId]!.output, toolCallId).toEqual({
        text: textIn(output),
        chars,
        truncated,
      });
    }
  });
});

describe('服务的状态', () => {
  it('没启动 Telegram 时：hello 里 Telegram 没启动、没连上，助手名默认，唤醒词为空，没有用户名与上次回复', async () => {
    const service = await testService();
    const watcher = await panel(service.request);

    expect(watcher.hello).toEqual({
      startedAt: '2026-11-08T00:00:00.000Z',
      uptimeSeconds: watcher.hello.uptimeSeconds,
      telegram: { enabled: false, connected: false },
      assistant: { name: '洛璃', wakeWords: [] },
      web: { author: 'Alice' },
      live: { seq: 0, replies: [] },
      workers: [],
    });
    const health = (await (await service.request('/api/health')).json()) as ServiceStatus;
    expect(health).toEqual({
      ...watcher.hello,
      uptimeSeconds: health.uptimeSeconds,
      live: undefined,
      workers: undefined,
    });
  });

  it('上次回复：启动时取自数据库；回复正常完成后更新，出错的不算', async () => {
    const storage = createMemoryStorage();
    const old = await storage.createConversation({ platform: 'telegram', title: '读书会' });
    await (
      await storage.openConversation(old)
    ).recordCall({
      purpose: 'reply',
      replyId: 'r-old',
      model: 'test-model',
      startedAt: '2026-11-07T10:00:00.000Z',
      durationMs: 2500,
      attempts: 1,
      outcome: 'completed',
    });
    const model = scripted([...text('t', ['好']), finish('stop')], httpError(401));
    const service = await setup({ model, storage });

    const first = await panel(service.request);
    expect(first.hello.lastReply).toEqual({ conversationId: old, at: '2026-11-07T10:00:02.500Z' });

    const { id, conversation } = await conversationWith(service);
    await readAll(conversation.reply());
    const end = await first.next((event) => event.type === 'end');
    const latest = { conversationId: id, at: end.at };
    expect(end.type === 'end' && end.lastReply).toEqual(latest);

    await conversation.append({ author: { name: 'Alice' }, text: '再来' });
    await readAll(conversation.reply());
    const failed = await first.next((event) => event.type === 'end' && event.outcome === 'failed');
    expect(failed.type === 'end' && failed.lastReply).toEqual(latest);

    const second = await panel(service.request);
    expect(second.hello.lastReply).toEqual(latest);
    expect(
      ((await (await service.request('/api/health')).json()) as ServiceStatus).lastReply,
    ).toEqual(latest);
  });
});

describe('Telegram：等待合并、再次触发与连接状态', () => {
  const token = '123456:TEST-token_abc';
  const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
  const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };

  async function startBot(
    model: MockLanguageModelV4,
    wait = { idleMs: 150, maxMs: 1000 },
    pollTimeoutSeconds = 1,
  ) {
    const api = await startFakeTelegram();
    cleanups.push(() => api.close());
    const service = await setup({ model, telegram: { wakeWords: ['nori'] } });
    const watcher = await panel(service.request);
    const { logger } = recordingLogger();
    const telegram = await startTelegramFrontend({
      config: {
        token,
        apiUrl: api.url,
        settings: () => ({
          chats: new Set([String(group.id)]),
          users: new Set<string>(),
          wakeWords: ['nori'],
          staleMs: 60 * 60_000,
          rich: true,
          usage: true,
          waitMs: wait.idleMs,
          maxWaitMs: wait.maxMs,
        }),
      },
      redact: service.secrets.redact,
      sessions: service.sessions,
      storage: service.observed,
      logger,
      live: service.live,
      status: service.status,
      events: service.events,
      pollTimeoutSeconds,
    });
    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      await telegram.stop();
    };
    cleanups.push(stop);
    return { api, service, watcher, telegram, stop };
  }

  it('被触发：先推 wait，现场里是等待合并；回复开始接着用这条现场', async () => {
    const { api, service, watcher } = await startBot(
      scripted([...text('t', ['在的']), finish('stop')]),
    );

    api.push({ chat: group, from: alice, text: 'nori 在吗' });
    const wait = await watcher.next((event) => event.type === 'wait');
    expect(wait).toMatchObject({ state: 'waiting' });
    expect(wait.replyId).toBeUndefined();
    const waiting = await panel(service.request);
    expect(waiting.hello.live.replies).toEqual([
      {
        conversationId: wait.conversationId,
        state: 'waiting',
        waitingSince: wait.at,
        again: false,
        parts: [],
      },
    ]);

    const start = await watcher.next((event) => event.type === 'start');
    await watcher.next((event) => event.type === 'end');
    expect(start.conversationId).toBe(wait.conversationId);
    for (const seen of [watcher, waiting]) {
      const beforeEnd = rebuild(seen.hello.live, seen.live().slice(0, -1));
      expect(beforeEnd.replies).toEqual([
        expect.objectContaining({ waitingSince: wait.at, startedAt: start.at, again: false }),
      ]);
    }
  });

  it('回复中又被触发：推 again，现场里记着；这次结束后的下一次回复不再带着它', async () => {
    const hold = gate();
    const { api, service, watcher } = await startBot(
      scripted(
        [...text('t', ['第一']), { gate: hold.promise }, finish('stop')],
        [...text('t', ['第二']), finish('stop')],
      ),
    );

    api.push({ chat: group, from: alice, text: 'nori 在吗' });
    await watcher.next((event) => event.type === 'text-delta');
    api.push({ chat: group, from: alice, text: 'nori 还有一件事' });
    const again = await watcher.next((event) => event.type === 'again');
    expect(again).toMatchObject({ state: 'replying' });
    expect(service.live.snapshot().replies).toEqual([
      expect.objectContaining({ conversationId: again.conversationId, again: true }),
    ]);

    hold.open();
    await waitUntil(() => watcher.live().filter((event) => event.type === 'end').length === 2);
    const starts = watcher.live().filter((event) => event.type === 'start');
    expect(starts).toHaveLength(2);
    const seen = watcher.live();
    const second = rebuild({ seq: 0, replies: [] }, seen.slice(0, -1)).replies[0];
    expect(second).toMatchObject({ replyId: starts[1]!.replyId, again: false });
    expect(service.live.snapshot().replies).toEqual([]);
  });

  it('等待被放弃（退出时还在等）：推 cancel，现场里去掉', async () => {
    const { api, service, watcher, stop } = await startBot(
      scripted([...text('t', ['不该用到']), finish('stop')]),
      { idleMs: 5000, maxMs: 8000 },
    );

    api.push({ chat: group, from: alice, text: 'nori 在吗' });
    const wait = await watcher.next((event) => event.type === 'wait');
    await stop();
    const cancel = await watcher.next((event) => event.type === 'cancel');

    expect(cancel).toEqual({
      type: 'cancel',
      seq: wait.seq + 1,
      conversationId: wait.conversationId,
      at: cancel.at,
    });
    expect(service.live.snapshot().replies).toEqual([]);
    expect(outline(watcher.live())).toEqual(['wait', 'cancel']);
  });

  it('连接状态：启动后推一次带用户名的状态；断开、恢复时各推一次，离线时带上次在线的时间', async () => {
    const { api, watcher } = await startBot(scripted());

    await waitUntil(() => watcher.statuses().some((status) => status.telegram.connected));
    const online = watcher.statuses().find((status) => status.telegram.connected)!;
    expect(online.assistant).toEqual({
      name: '洛璃',
      wakeWords: ['nori'],
      username: 'nori_test_bot',
    });
    expect(online.telegram.lastOnlineAt).toBeDefined();
    const count = watcher.statuses().length;

    api.failPolls(true);
    await waitUntil(
      () => watcher.statuses().length > count && !watcher.statuses().at(-1)!.telegram.connected,
    );
    const offline = watcher.statuses().at(-1)!;
    expect(offline.telegram).toEqual({
      enabled: true,
      connected: false,
      lastOnlineAt: offline.telegram.lastOnlineAt,
    });
    expect(Date.parse(offline.telegram.lastOnlineAt!)).toBeLessThanOrEqual(Date.now());

    api.failPolls(false);
    await waitUntil(() => watcher.statuses().at(-1)!.telegram.connected, 5000);
    expect(watcher.statuses().at(-1)!.assistant.username).toBe('nori_test_bot');
  });

  it('断开后恢复：下一次拉取就变回在线（不等长轮询），之后照旧长轮询，不空转', async () => {
    // 长轮询 30 秒：恢复后要是还长轮询，要等它返回才知道连上了
    const { api, watcher } = await startBot(scripted(), undefined, 30);
    await waitUntil(() => watcher.statuses().some((status) => status.telegram.connected));
    // 连着时是长轮询
    await waitUntil(() => api.polls.some((poll) => poll.timeout === 30));

    api.failPolls(true);
    await waitUntil(() => !watcher.statuses().at(-1)!.telegram.connected);
    const mark = api.polls.length;
    const recoveredAt = Date.now();
    api.failPolls(false);

    // 失败后的第一次重试在 1 秒后（SDK 的退避）：立即返回、变回在线
    await waitUntil(() => watcher.statuses().at(-1)!.telegram.connected, 4000);
    expect(Date.now() - recoveredAt).toBeLessThan(4000);
    // 再等一会儿：恢复后只有那一次立即返回的拉取，接着是长轮询，没有空转
    await sleep(300);
    expect(api.polls.slice(mark).map((poll) => poll.timeout)).toEqual([0, 30]);
  });
});

describe('「此刻」：带 detached 的请求', () => {
  it('另一个客户端收到的事件和网页发起的种类、顺序都相同；收到的消息就是历史接口给的那几条', async () => {
    const observe = async (detached: boolean) => {
      const service = await setup({
        model: scripted(
          [...reasoning('r', ['想想']), ...toolCall('take', {}, 'c1'), finish('tool-calls')],
          [...text('t', ['你好', '呀']), finish('stop')],
        ),
      });
      const watcher = await panel(service.request);
      const response = await service.request('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '在吗', ...(detached ? { detached } : {}) }),
      });
      const id = response.headers.get('x-conversation-id')!;
      await response.text();
      const pushed = () =>
        watcher.received.flatMap(({ event, data }) =>
          event === 'message' ? [(data as MessageEvent).message] : [],
        );
      await waitUntil(() => pushed().length === 2);
      await service.relay.settled();

      const seen: string[] = [];
      for (const { event, data } of watcher.received) {
        let name: string;
        if (event === 'message') name = (data as MessageEvent).message.role;
        else if (event === 'live') name = (data as LiveEvent).type;
        else continue;
        // 逐字的片段分几次推由时间定
        if (!(name.endsWith('-delta') && seen.at(-1) === name)) seen.push(name);
      }
      const page = await service.request(`/api/conversations/${id}/messages`);
      const { messages } = (await page.json()) as MessagesResponse;
      expect(pushed()).toEqual(messages);
      return {
        seen,
        history: messages.map(({ seq, role, message }) => [seq, role, message.parts]),
      };
    };

    const web = await observe(false);
    const detached = await observe(true);
    expect(detached).toEqual(web);
    expect(web.seen).toEqual([
      'user',
      'start',
      'reasoning-start',
      'reasoning-delta',
      'reasoning-end',
      'tool-start',
      'tool-end',
      'text-delta',
      'end',
      'assistant',
    ]);
  });
});

describe('「此刻」：网页会话的排队', () => {
  it('排队之后才开始出第一段的回复：接着算这次回复的排队；开始之前就有的那条（上次刚结束）不算', () => {
    const sent: LiveEvent[] = [];
    const { logger } = recordingLogger();
    const live = createLive({ broadcast: (event) => sent.push(event), logger });

    // 回复已经开始（旁听者已建）、还没出第一段时排了队
    const watcher = live.listener({ conversationId: 'w1' });
    live.queue('w1', 5);
    watcher.chunk?.({ type: 'start', messageId: 'r1' });
    expect(live.snapshot().replies).toEqual([
      expect.objectContaining({
        conversationId: 'w1',
        again: true,
        queuedFrom: 5,
        state: 'thinking',
      }),
    ]);
    expect(sent.at(-1)).toMatchObject({ type: 'start', again: true, queuedFrom: 5 });

    // 上一次回复刚结束、补的那次开始之前排的队：补的这次就是「再回复一次」
    watcher.end?.();
    live.queue('w1', 7);
    const next = live.listener({ conversationId: 'w1' });
    next.chunk?.({ type: 'start', messageId: 'r2' });
    expect(live.snapshot().replies).toEqual([
      expect.objectContaining({ conversationId: 'w1', again: false, replyId: 'r2' }),
    ]);
    expect(live.snapshot().replies[0]).not.toHaveProperty('queuedFrom');
    expect(sent.at(-1)).toMatchObject({ type: 'start', again: false });
    // 面板照事件重建的与现场相同
    expect(rebuild({ seq: 0, replies: [] }, sent)).toEqual(live.snapshot());
  });

  it('取消排队：进行中的那条推 dequeue；只是在等补回复的那条推 cancel；没有排队时不推', () => {
    const sent: LiveEvent[] = [];
    const { logger } = recordingLogger();
    const live = createLive({ broadcast: (event) => sent.push(event), logger });
    const watcher = live.listener({ conversationId: 'w1' });
    watcher.chunk?.({ type: 'start', messageId: 'r1' });

    live.unqueue('w1');
    expect(sent.map((event) => event.type)).toEqual(['start']);
    live.queue('w1', 3);
    live.queue('w1', 4);
    expect(sent.map((event) => event.type)).toEqual(['start', 'again']);
    live.unqueue('w1');
    expect(sent.at(-1)).toMatchObject({ type: 'dequeue', state: 'thinking' });
    expect(live.snapshot().replies[0]).toMatchObject({ again: false });
    expect(live.snapshot().replies[0]).not.toHaveProperty('queuedFrom');

    watcher.end?.();
    live.queue('w1', 9);
    live.unqueue('w1');
    expect(sent.slice(-2).map((event) => event.type)).toEqual(['again', 'cancel']);
    expect(live.snapshot().replies).toEqual([]);
    expect(rebuild({ seq: 0, replies: [] }, sent)).toEqual(live.snapshot());
  });

  it('经对话接口：排队、取消、再排、补回复，面板照事件重建的与现场处处相同', async () => {
    const hold = gate();
    const model = scripted(
      [...text('t', ['第一次']), { gate: hold.promise }, finish('stop')],
      [...text('t', ['补的']), finish('stop')],
    );
    const service = await testService({ model });
    cleanups.push(() => service.sessions!.close(0, 200));
    const watcher = await panel(service.request);
    const post = (body: unknown) =>
      service.request('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const consistent = async () => {
      const now = service.live.snapshot();
      await watcher.upTo(now.seq);
      expect(rebuild(watcher.hello.live, watcher.live())).toEqual(now);
    };

    const first = await post({ text: '第一句' });
    const id = first.headers.get('x-conversation-id')!;
    void first.text();
    await watcher.next((event) => event.type === 'text-delta');
    const second = await post({ conversationId: id, text: '第二句' });
    const secondReader = second.body!.getReader();
    await watcher.next((event) => event.type === 'again');
    expect(service.live.snapshot().replies[0]).toMatchObject({ again: true, queuedFrom: 3 });
    await consistent();
    const late = await panel(service.request);
    expect(late.hello.live).toEqual(service.live.snapshot());

    await secondReader.cancel();
    await watcher.next((event) => event.type === 'dequeue');
    await consistent();
    const third = await post({ conversationId: id, text: '第三句' });
    void third.text();
    await waitUntil(() => watcher.live().filter((event) => event.type === 'again').length === 2);
    expect(service.live.snapshot().replies[0]).toMatchObject({ again: true, queuedFrom: 4 });
    await consistent();

    hold.open();
    await waitUntil(() => watcher.live().filter((event) => event.type === 'end').length === 2);
    const starts = watcher.live().filter((event) => event.type === 'start');
    expect(starts.map((event) => event.type === 'start' && event.again)).toEqual([false, false]);
    await consistent();
    expect(service.live.snapshot().replies).toEqual([]);
    // 另一个面板也一样
    await late.upTo(service.live.snapshot().seq);
    expect(rebuild(late.hello.live, late.live())).toEqual(service.live.snapshot());
  });
});
