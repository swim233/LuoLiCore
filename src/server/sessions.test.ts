import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createMemoryFileStore,
  createMemoryStorage,
  defineTool,
  installTools,
  type MessageChunk,
  type Storage,
} from '../core/index.js';
import { fixture, testPrompts } from '../core/test-prompts.js';
import {
  createSessions,
  type ReplyReach,
  type SessionOptions,
  type SessionPlugins,
  type SessionReplyOptions,
} from './sessions.js';
import { fixedSettings } from '../core/test-kit.js';
import { createSlots } from './slots.js';
import {
  answer,
  finish,
  gate,
  readAll,
  recordingLogger,
  scripted,
  sleep,
  text,
  waitUntil,
  type ScriptItem,
  type StreamPart,
} from './test-kit.js';

/** 依次回复这些文字；带 gate 的等它放行才输出 */
function replying(...turns: Array<string | { text: string; gate: Promise<void> }>) {
  let call = 0;
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      const turn = turns[call++] ?? '（没有更多脚本）';
      const { text, gate } = typeof turn === 'string' ? { text: turn, gate: undefined } : turn;
      if (gate) {
        await new Promise<void>((resolve, reject) => {
          void gate.then(resolve);
          abortSignal?.addEventListener('abort', () => reject(abortSignal.reason), { once: true });
        });
      }
      const parts: StreamPart[] = [
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: text },
        { type: 'text-end', id: 't' },
        {
          type: 'finish',
          finishReason: { unified: 'stop', raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 1, text: 1, reasoning: undefined },
          },
        },
      ];
      return { stream: simulateReadableStream({ chunks: parts }) };
    },
  });
}

/**
 * 依次吐出 a～e 五段（像 HTTP 的响应体，核心拉一段给一段），然后挂住，直到被中止
 */
function stalling(): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      const parts: StreamPart[] = [
        { type: 'text-start', id: 't' },
        ...['a', 'b', 'c', 'd', 'e'].map((delta) => ({
          type: 'text-delta' as const,
          id: 't',
          delta,
        })),
      ];
      let next = 0;
      const stream = new ReadableStream<StreamPart>(
        {
          pull(controller) {
            if (next < parts.length) {
              controller.enqueue(parts[next++]!);
              return;
            }
            return new Promise<void>((_, reject) => {
              abortSignal?.addEventListener('abort', () => reject(abortSignal.reason), {
                once: true,
              });
            });
          },
        },
        { highWaterMark: 0 },
      );
      return { stream };
    },
  });
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function setup(
  model: MockLanguageModelV4,
  {
    storage = createMemoryStorage(),
    replyFormat,
    maxRetries = 0,
    tools,
    slots,
    plugins,
  }: {
    storage?: Storage;
    replyFormat?: SessionOptions['replyFormat'];
    maxRetries?: number;
    tools?: SessionOptions['tools'];
    slots?: SessionOptions['slots'];
    plugins?: SessionOptions['plugins'];
  } = {},
) {
  const { logger, entries } = recordingLogger();
  /** 发到总线上的，照先后 */
  const emitted: Array<[string, unknown]> = [];
  const sessions = createSessions({
    settings: fixedSettings({ model, maxRetries }),
    prompts: testPrompts('你是测试助手'),
    storage,
    fileStore: createMemoryFileStore(),
    logger,
    replyFormat,
    ...(tools ? { tools } : {}),
    slots,
    plugins,
    bus: { emit: (name, event) => void emitted.push([name, event]) },
  });
  let closed = false;
  cleanups.push(async () => {
    if (!closed) await sessions.close(0);
  });
  return {
    sessions,
    storage,
    entries,
    emitted,
    close: async (graceMs?: number, settleMs?: number) => {
      closed = true;
      await sessions.close(graceMs, settleMs);
    },
  };
}

async function newConversation(storage: Storage): Promise<string> {
  return storage.createConversation({ platform: 'web' });
}

const textOf = (chunks: MessageChunk[]) =>
  chunks.map((chunk) => (chunk.type === 'text-delta' ? chunk.delta : '')).join('');

async function historyOf(storage: Storage, id: string) {
  const store = await storage.openConversation(id);
  return (await store.list()).map((message) => ({
    role: message.role,
    text: message.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''),
    aborted: message.metadata?.aborted,
  }));
}

const author = { id: 'u1', name: 'Alice' };

describe('会话管理', () => {
  it('同一个会话只打开一次：并发打开、之后再打开都是同一个对象', async () => {
    const { sessions, storage, entries } = setup(replying('好'));
    const id = await newConversation(storage);
    const openConversation = storage.openConversation.bind(storage);
    let opens = 0;
    storage.openConversation = async (conversationId) => {
      opens++;
      return openConversation(conversationId);
    };

    const [a, b] = await Promise.all([sessions.open(id), sessions.open(id)]);
    const c = await sessions.open(id, { checkIdleOnCreate: false });

    expect(a).toBe(b);
    expect(a).toBe(c);
    expect(opens).toBe(1);
    expect(entries.filter((entry) => entry.msg === 'sessions.open')).toEqual([
      { level: 'info', msg: 'sessions.open', fields: { conversationId: id } },
    ]);
  });

  it('打开失败（会话不存在）时不留下，之后可以再试', async () => {
    const { sessions, storage } = setup(replying('好'));
    const openConversation = storage.openConversation.bind(storage);
    let fail = true;
    storage.openConversation = async (conversationId) => {
      if (fail) throw new Error('数据库忙');
      return openConversation(conversationId);
    };
    const id = await newConversation(storage);

    await expect(sessions.open(id)).rejects.toThrow('数据库忙');
    fail = false;
    await expect(sessions.open(id)).resolves.toBeDefined();
  });

  it('回复经过会话管理：输出与核心的一样，写入历史；旁听者依次收到每个段和结束', async () => {
    const { sessions, storage } = setup(replying('你好呀'));
    const id = await newConversation(storage);
    const heard: Array<{ conversationId: string; chunks: string[]; ended: boolean }> = [];
    sessions.onReply(({ conversationId }) => {
      const record = { conversationId, chunks: [] as string[], ended: false };
      heard.push(record);
      return {
        chunk: (chunk) => record.chunks.push(chunk.type),
        end: () => (record.ended = true),
      };
    });

    const conversation = await sessions.open(id);
    await conversation.append({ author, text: '在吗' });
    const chunks = await readAll(conversation.reply());

    expect(textOf(chunks)).toBe('你好呀');
    expect(heard).toEqual([
      { conversationId: id, chunks: chunks.map((chunk) => chunk.type), ended: true },
    ]);
    expect(sessions.replying).toBe(0);
    expect(await historyOf(storage, id)).toEqual([
      { role: 'user', text: '在吗', aborted: undefined },
      { role: 'assistant', text: '你好呀', aborted: undefined },
    ]);
  });

  it('排版说明按会话的平台给', async () => {
    const model = replying('好', '好');
    const { sessions, storage } = setup(model, {
      replyFormat: (platform) => (platform === 'web' ? 'markdown' : 'plain'),
    });
    for (const platform of ['web', 'cli']) {
      const conversation = await sessions.open(await storage.createConversation({ platform }));
      await conversation.append({ author, text: '在吗' });
      await readAll(conversation.reply());
    }

    const systems = model.doStreamCalls.map(({ prompt }) => JSON.stringify(prompt[0]));
    const formats = ['reply-format-markdown.md', 'reply-format-plain.md'].map((file) =>
      JSON.stringify(fixture(file)).slice(1, -1),
    );
    expect(systems.map((system) => formats.map((text) => system.includes(text)))).toEqual([
      [true, false],
      [false, true],
    ]);
  });

  describe('结束时说清这次读到了哪里、说没说', () => {
    const decide = [{ id: 1, ref: '#a00001', action: '看看', decide: true as const }];
    const aborted = () => ({ abortSignal: AbortSignal.timeout(50) });
    const { tools } = installTools(
      [defineTool({ name: 'noop', description: '无', input: z.object({}), execute: () => 'ok' })],
      {},
    );
    /** 先说半句，再调一次工具 */
    const looking: ScriptItem[] = [
      ...text('t', ['我看看']),
      { type: 'tool-call', toolCallId: 'c1', toolName: 'noop', input: '{}' },
      finish('tool-calls'),
    ];
    const broken: ScriptItem[] = [
      ...text('t', ['说到']),
      { type: 'error', error: new Error('坏了一段') },
      finish(),
    ];
    it.each<
      [
        name: string,
        script: Parameters<typeof scripted>,
        said: boolean,
        options?: () => SessionReplyOptions,
        setting?: { maxRetries?: number; tools?: [] },
      ]
    >([
      ['说完了', [answer('好')], true],
      ['先说半句、调了工具，最后没有字', [looking, [finish()]], false],
      ['一个工具都没有，说了半句又去调工具', [looking], false, undefined, { tools: [] }],
      ['自行决定的，丢掉了', [answer('[不回复]')], false, () => ({ tasks: decide })],
      ['坏了一段，后面仍正常结束', [broken], false],
      ['坏了一段，重来以后说完了', [broken, answer('好')], true, undefined, { maxRetries: 1 }],
      [
        '说到一半被中止',
        [[...text('t', ['说到']), { gate: new Promise(() => {}) }]],
        false,
        aborted,
      ],
    ])('%s', async (_name, script, said, options = () => ({}), setting = {}) => {
      const { sessions, storage, emitted } = setup(scripted(...script), { tools, ...setting });
      const id = await newConversation(storage);
      const store = await storage.openConversation(id);
      const heard: Array<ReplyReach | undefined> = [];
      // 旁听者都收到结束以后才发到总线上：听到时那边还没有
      const early: unknown[] = [];
      const hear = (reach: ReplyReach | undefined) => {
        heard.push(reach);
        early.push(...emitted);
      };
      sessions.onReply(() => ({ end: hear }));
      const conversation = await sessions.open(id);
      await conversation.append({ author, text: '在吗' });
      await readAll(conversation.reply({ ...options(), onEnd: hear }));

      expect(heard).toEqual([
        { seq: 2, said },
        { seq: 2, said },
      ]);
      expect(early).toEqual([]);
      expect(emitted).toEqual([
        ['reply:end', { conversationId: id, replyId: expect.any(String), reach: { seq: 2, said } }],
      ]);
      // 报的就是这次回复自己的序号；之后写进去的都比它大
      const own = (await store.page({ limit: 1 })).entries[0]!;
      if (own.message.role === 'assistant') expect(own.seq).toBe(2);
      const later = await conversation.append({ author, text: '还在吗' });
      expect((await store.entry(later.id))!.seq).toBeGreaterThan(2);
    });
  });

  it('请求末尾的几块：先后固定（位置、worker、插件），不看谁先登记；会话打开以后才登记的，下一次回复就有，撤掉以后就没有', async () => {
    const model = replying('一', '二', '三');
    const slots = createSlots();
    const plugins: SessionPlugins = {
      beforeReply: async () => ({ tail: ['插件的'] }),
      messageAdded: () => {},
      conversationOpened: () => {},
    };
    const { sessions, storage } = setup(model, { slots, plugins });
    const id = await newConversation(storage);
    const conversation = await sessions.open(id);
    /** 回复一次，返回这次的请求在她最后一次说话之后、触发的那条后面另加的几块 */
    const tailOf = async (asked: string) => {
      await conversation.append({ author, text: asked });
      await readAll(conversation.reply());
      const texts = model.doStreamCalls
        .at(-1)!
        .prompt.map(({ content }) =>
          typeof content === 'string'
            ? content
            : content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
        );
      return texts.slice(texts.findLastIndex((text) => text.includes(asked)) + 1);
    };

    expect(await tailOf('第一句')).toEqual(['插件的']);
    const undo = slots.replyTail.workers.register({
      tail: (at) => `${at.conversationId} 的 worker`,
    });
    slots.replyTail.location.register({ tail: ({ place }) => `在 ${place?.platform}` });
    expect(await tailOf('第二句')).toEqual(['在 web', `${id} 的 worker`, '插件的']);
    undo();
    expect(await tailOf('第三句')).toEqual(['在 web', '插件的']);
  });

  it('还没开始就失败的回复：照样在总线上说结束了，没有回复 id、没有读到哪里', async () => {
    const storage = createMemoryStorage();
    const { sessions, emitted } = setup(replying('好'), {
      storage: {
        ...storage,
        openConversation: async (id) => ({
          ...(await storage.openConversation(id)),
          reserve: async () => Promise.reject(new Error('database is locked')),
        }),
      },
    });
    const id = await newConversation(storage);
    const conversation = await sessions.open(id);
    await conversation.append({ author, text: '在吗' });
    await readAll(conversation.reply()).catch(() => {});
    expect(emitted).toEqual([['reply:end', { conversationId: id }]]);
  });

  describe('关闭', () => {
    it('等进行中的回复完成再关闭；回复照常写入历史', async () => {
      const hold = gate();
      const { sessions, storage, close } = setup(replying({ text: '说完了', gate: hold.promise }));
      const id = await newConversation(storage);
      const conversation = await sessions.open(id);
      await conversation.append({ author, text: '讲个故事' });
      const reading = readAll(conversation.reply());
      await sleep(20);

      let closed = false;
      const closing = close(10_000).then(() => (closed = true));
      await sleep(30);
      expect(closed).toBe(false);
      hold.open();
      await closing;

      expect(textOf(await reading)).toBe('说完了');
      expect(await historyOf(storage, id)).toEqual([
        { role: 'user', text: '讲个故事', aborted: undefined },
        { role: 'assistant', text: '说完了', aborted: undefined },
      ]);
    });

    it('宽限期过后中止还没完成的回复，等它收尾再关闭', async () => {
      const never = new Promise<void>(() => {});
      const { sessions, storage, close, entries } = setup(
        replying({ text: '等不到', gate: never }),
      );
      const id = await newConversation(storage);
      const conversation = await sessions.open(id);
      await conversation.append({ author, text: '讲个故事' });
      const reading = readAll(conversation.reply());
      await sleep(20);

      const startedAt = Date.now();
      await close(50);

      expect(Date.now() - startedAt).toBeLessThan(1000);
      expect((await reading).map((chunk) => chunk.type)).toContain('abort');
      expect(sessions.replying).toBe(0);
      expect(entries.find((entry) => entry.msg === 'sessions.close')?.fields).toEqual({
        conversations: 1,
        aborted: 1,
        takenOver: 0,
        unfinished: 0,
      });
    });

    it('前端读了一段就不读、也不取消：按时结束，会话管理接手读完，中止的回复照规则写入历史', async () => {
      const { sessions, storage, close, entries } = setup(stalling());
      const id = await newConversation(storage);
      const heard: string[] = [];
      let ended = false;
      sessions.onReply(() => ({
        chunk: (chunk) => heard.push(chunk.type),
        end: () => (ended = true),
      }));
      const conversation = await sessions.open(id);
      await conversation.append({ author, text: '讲个故事' });
      const reader = conversation.reply().getReader();
      await reader.read();
      await sleep(20);

      const startedAt = Date.now();
      await close(30, 50);

      expect(Date.now() - startedAt).toBeLessThan(1000);
      expect(sessions.replying).toBe(0);
      expect(ended).toBe(true);
      expect(heard).toContain('abort');
      expect(entries.find((entry) => entry.msg === 'sessions.close')?.fields).toEqual({
        conversations: 1,
        aborted: 1,
        takenOver: 1,
        unfinished: 0,
      });
      expect(await historyOf(storage, id)).toEqual([
        { role: 'user', text: '讲个故事', aborted: undefined },
        { role: 'assistant', text: 'abcde', aborted: true },
      ]);
      // 前端之后再读，看到流结束，不会挂住
      let result = await reader.read();
      while (!result.done) result = await reader.read();
    });

    it('关闭各会话：进行中的摘要被中止，记 summary.aborted', async () => {
      const storage = createMemoryStorage();
      const id = await newConversation(storage);
      await (
        await storage.openConversation(id)
      ).add({
        id: 'old',
        role: 'user',
        metadata: { author, createdAt: new Date(Date.now() - 5 * 3_600_000).toISOString() },
        parts: [{ type: 'text', text: '很久以前' }],
      });
      const model = replying({ text: '摘要', gate: new Promise<void>(() => {}) });
      const { sessions, close, entries } = setup(model, { storage });

      // 打开时按现在的时间补做空闲切段：摘要请求挂起
      await sessions.open(id);
      await waitUntil(() => model.doStreamCalls.length > 0, 2000);
      await close(0);

      expect(entries.map((entry) => entry.msg)).toContain('summary.aborted');
    });
  });
});
