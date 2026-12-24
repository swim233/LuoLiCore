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
import { testPrompts } from '../core/test-prompts.js';
import {
  createSessions,
  type ReplyReach,
  type SessionOptions,
  type SessionReplyOptions,
} from './sessions.js';
import { fixedSettings } from '../core/test-kit.js';
import {
  answer,
  finish,
  gate,
  httpError,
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
    platforms = [],
    maxRetries = 0,
    tools,
  }: {
    storage?: Storage;
    replyFormat?: SessionOptions['replyFormat'];
    /** 每次取设置时给的平台记在这里 */
    platforms?: Array<string | undefined>;
    maxRetries?: number;
    tools?: SessionOptions['tools'];
  } = {},
) {
  const { logger, entries } = recordingLogger();
  const settings = fixedSettings({ model, maxRetries });
  const sessions = createSessions({
    settings: (conversation) => (platforms.push(conversation?.platform), settings()),
    prompts: testPrompts('你是测试助手'),
    storage,
    fileStore: createMemoryFileStore(),
    logger,
    replyFormat,
    ...(tools ? { tools } : {}),
  });
  let closed = false;
  cleanups.push(async () => {
    if (!closed) await sessions.close(0);
  });
  return {
    sessions,
    storage,
    entries,
    close: async (graceMs?: number, settleMs?: number) => {
      closed = true;
      await sessions.close(graceMs, settleMs);
    },
  };
}

async function newConversation(storage: Storage, platform = 'web'): Promise<string> {
  return storage.createConversation({ platform });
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
      ['一个字都没说', [[finish()]], false],
      ['先说半句、调了工具，再说完', [looking, answer('好')], true],
      ['先说半句、调了工具，最后没有字', [looking, [finish()]], false],
      ['一个工具都没有，说了半句又去调工具', [looking], false, undefined, { tools: [] }],
      ['自行决定的，说了', [answer('有新的')], true, () => ({ tasks: decide })],
      ['自行决定的，丢掉了', [answer('[不回复]')], false, () => ({ tasks: decide })],
      ['出错了', [httpError(500)], false],
      ['坏了一段，后面仍正常结束', [broken], false],
      ['坏了一段，重来以后说完了', [broken, answer('好')], true, undefined, { maxRetries: 1 }],
      ['坏了一段，重来以后没有字', [broken, [finish()]], false, undefined, { maxRetries: 1 }],
      [
        '说到一半被中止',
        [[...text('t', ['说到']), { gate: new Promise(() => {}) }]],
        false,
        aborted,
      ],
    ])('%s', async (_name, script, said, options = () => ({}), setting = {}) => {
      const { sessions, storage } = setup(scripted(...script), { tools, ...setting });
      const id = await newConversation(storage);
      const store = await storage.openConversation(id);
      const heard: Array<ReplyReach | undefined> = [];
      sessions.onReply(() => ({ end: (reach) => void heard.push(reach) }));
      const conversation = await sessions.open(id);
      await conversation.append({ author, text: '在吗' });
      await readAll(conversation.reply({ ...options(), onEnd: (reach) => heard.push(reach) }));

      expect(heard).toEqual([
        { seq: 2, said },
        { seq: 2, said },
      ]);
      // 报的就是这次回复自己的序号；之后写进去的都比它大
      const own = (await store.page({ limit: 1 })).entries[0]!;
      if (own.message.role === 'assistant') expect(own.seq).toBe(2);
      const later = await conversation.append({ author, text: '还在吗' });
      expect((await store.entry(later.id))!.seq).toBeGreaterThan(2);
    });

    it('写不进历史：不算说了', async () => {
      const storage = createMemoryStorage();
      const { sessions } = setup(replying('好'), {
        storage: {
          ...storage,
          openConversation: async (id) => {
            const store = await storage.openConversation(id);
            return {
              ...store,
              add: (message, seq) =>
                message.role === 'assistant'
                  ? Promise.reject(new Error('数据库忙'))
                  : store.add(message, seq),
            };
          },
        },
      });
      const conversation = await sessions.open(await newConversation(storage));
      await conversation.append({ author, text: '在吗' });
      let reach: ReplyReach | undefined;
      await readAll(conversation.reply({ onEnd: (given) => (reach = given) })).catch(() => {});

      expect(reach).toEqual({ seq: 2, said: false });
    });
  });

  it('取消旁听之后的回复不再收到；旁听者出错只记日志，不影响回复', async () => {
    const { sessions, storage, entries } = setup(replying('一', '二'));
    const id = await newConversation(storage);
    const heard: string[] = [];
    const stop = sessions.onReply(() => ({ end: () => heard.push('end') }));
    sessions.onReply(() => ({
      chunk: () => {
        throw new Error('旁听者坏了');
      },
    }));
    const conversation = await sessions.open(id);

    await conversation.append({ author, text: '一' });
    expect(textOf(await readAll(conversation.reply()))).toBe('一');
    stop();
    await conversation.append({ author, text: '二' });
    expect(textOf(await readAll(conversation.reply()))).toBe('二');

    expect(heard).toEqual(['end']);
    expect(
      entries.filter((entry) => entry.msg === 'sessions.listener_failed').length,
    ).toBeGreaterThan(0);
  });

  it('消费方中途取消流：这次回复算结束，旁听者收到结束', async () => {
    const hold = gate();
    const { sessions, storage } = setup(replying({ text: '很长的回复', gate: hold.promise }));
    const id = await newConversation(storage);
    const ended: string[] = [];
    sessions.onReply(({ conversationId }) => ({ end: () => ended.push(conversationId) }));
    const conversation = await sessions.open(id);
    await conversation.append({ author, text: '在吗' });

    const reader = conversation.reply().getReader();
    await reader.read();
    expect(sessions.replying).toBe(1);
    await reader.cancel();
    hold.open();

    expect(ended).toEqual([id]);
    expect(sessions.replying).toBe(0);
  });

  it('前端调会话对象的 close() 不关闭它：会话由会话管理统一关闭，之后照常回复', async () => {
    const { sessions, storage } = setup(replying('还在'));
    const id = await newConversation(storage);
    const conversation = await sessions.open(id);

    await conversation.close();
    await conversation.append({ author, text: '在吗' });

    expect(textOf(await readAll(conversation.reply()))).toBe('还在');
    expect(await sessions.open(id)).toBe(conversation);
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

    it('关闭之后不再打开会话，也不再开始回复', async () => {
      const { sessions, storage, close } = setup(replying('好'));
      const id = await newConversation(storage);
      const conversation = await sessions.open(id);
      await close();

      await expect(sessions.open(id)).rejects.toThrow('核心服务正在退出');
      expect(() => conversation.reply()).toThrow('核心服务正在退出');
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

describe('回复的排版说明（ADR-0020）', () => {
  // 网页会话用 Markdown（照服务的对照表）；测试用的固定副本里这一节的标题是「## 回复的排版」
  const replyFormat = (platform: string) => (platform === 'web' ? 'markdown' : undefined);
  const heading = '## 回复的排版';
  const systemOf = (model: MockLanguageModelV4, call: number) => {
    const first = model.doStreamCalls[call]?.prompt[0];
    return first?.role === 'system' ? first.content : '';
  };

  /** 打开、发一条、回复读完 */
  async function round(sessions: ReturnType<typeof setup>['sessions'], id: string, text: string) {
    const conversation = await sessions.open(id);
    await conversation.append({ author, text });
    return textOf(await readAll(conversation.reply()));
  }

  it('打开时查一次平台，按平台带上这一节；之后的回复不再查', async () => {
    const storage = createMemoryStorage();
    const overview = storage.overview.bind(storage);
    let lookups = 0;
    storage.overview = async (...args) => {
      lookups++;
      return overview(...args);
    };
    const model = replying('好', '嗯');
    const { sessions, entries } = setup(model, { storage, replyFormat });
    const id = await newConversation(storage);

    await round(sessions, id, '一');
    await round(sessions, id, '二');

    expect(systemOf(model, 0)).toContain(heading);
    expect(systemOf(model, 1)).toBe(systemOf(model, 0));
    expect(lookups).toBe(1);
    expect(entries.filter((entry) => entry.msg === 'sessions.platform_unknown')).toEqual([]);
  });

  it('查平台出错：会话照常打开、照常回复，不带这一节；记一行 warn，只有会话 id 和错误的类别', async () => {
    const storage = createMemoryStorage();
    const overview = storage.overview.bind(storage);
    let broken = true;
    storage.overview = async (...args) => {
      if (broken) throw new TypeError('数据库坏了：某段消息的内容');
      return overview(...args);
    };
    const model = replying('好', '嗯');
    const { sessions, entries } = setup(model, { storage, replyFormat });
    const id = await newConversation(storage);

    expect(await round(sessions, id, '一')).toBe('好');
    // 这次运行里不再查：存储好了以后，这个会话照样不带
    broken = false;
    expect(await round(sessions, id, '二')).toBe('嗯');

    expect(systemOf(model, 0)).not.toContain(heading);
    expect(systemOf(model, 1)).toBe(systemOf(model, 0));
    const warns = entries.filter((entry) => entry.msg === 'sessions.platform_unknown');
    expect(warns).toEqual([
      {
        level: 'warn',
        msg: 'sessions.platform_unknown',
        fields: { conversationId: id, errorType: 'TypeError' },
      },
    ]);
    expect(JSON.stringify(entries)).not.toContain('数据库坏了');
    expect(await historyOf(storage, id)).toEqual([
      { role: 'user', text: '一', aborted: undefined },
      { role: 'assistant', text: '好', aborted: undefined },
      { role: 'user', text: '二', aborted: undefined },
      { role: 'assistant', text: '嗯', aborted: undefined },
    ]);
  });

  it('没给 replyFormat：不带这一节；平台照样查，每次取设置时都给', async () => {
    const platforms: Array<string | undefined> = [];
    const model = replying('好');
    const { sessions, storage } = setup(model, { platforms });
    const id = await newConversation(storage, 'cli');

    expect(await round(sessions, id, '一')).toBe('好');

    expect(systemOf(model, 0)).not.toContain(heading);
    expect([...new Set(platforms)]).toEqual(['cli']);
  });
});
