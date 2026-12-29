import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createConversation,
  createMemoryFileStore,
  editMessage,
  type Conversation,
  type MessageChunk,
} from './index.js';
import { testPrompts } from './test-prompts.js';
import {
  fixedSettings,
  readAll,
  base64,
  recordingLogger,
  answer,
  httpError,
  contentFiltered,
  filteredInStream,
  outOfQuota,
  type StreamPart,
} from './test-kit.js';
import { createMemoryStore } from './storage/memory.js';

type Prompt = MockLanguageModelV4['doStreamCalls'][number]['prompt'];

const alice = { id: 'u-alice', name: 'Alice' };
const png = (...rest: number[]) => ({
  data: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...rest]),
  mediaType: 'image/png',
});
// 文件头完好、后面是乱码的图片：能通过文件头检查，模型服务会拒收
const broken = png(0xde, 0xad);
const fine = png(1, 2, 3);

const opened: Conversation[] = [];
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const conversation of opened.splice(0)) await conversation.close();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** 请求里所有图片的数据（base64） */
function imagesIn(prompt: Prompt): string[] {
  return prompt.flatMap((message) =>
    Array.isArray(message.content)
      ? message.content.flatMap((part) =>
          part.type === 'file' && part.data.type === 'data' ? [String(part.data.data)] : [],
        )
      : [],
  );
}

/**
 * 模型：请求里有 rejected 这张图时以 status 拒收（status 为函数时按第几次请求给；也可以直接给错误），
 * 否则依次给出 replies（用完后回复「好」）
 */
function rejecting({
  rejected = broken.data,
  status = 400,
  replies = [],
}: {
  rejected?: Uint8Array;
  status?: number | Error | ((call: number) => number | undefined);
  replies?: Array<string | StreamPart[]>;
} = {}) {
  let call = 0;
  let reply = 0;
  return new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const index = call++;
      const code = typeof status === 'function' ? status(index) : status;
      if (code !== undefined && imagesIn(prompt).includes(base64(rejected))) {
        throw code instanceof Error ? code : httpError(code);
      }
      const next = replies[reply++] ?? '好';
      const chunks = typeof next === 'string' ? answer(next) : next;
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
}

/** 模型第 call 次请求里除 system 外的消息 */
function rawMessagesOf(model: MockLanguageModelV4, call: number) {
  return (model.doStreamCalls[call]?.prompt ?? []).filter((m) => m.role !== 'system');
}

/** 请求里用户消息的内容，图片写成「<图片 前 8 位>」，便于看位置 */
function shapeOf(model: MockLanguageModelV4, call: number): string[] {
  return rawMessagesOf(model, call).map((message) =>
    Array.isArray(message.content)
      ? message.content
          .map((part) =>
            part.type === 'text'
              ? part.text
              : part.type === 'file' && part.data.type === 'data'
                ? `<图片 ${String(part.data.data) === base64(broken.data) ? 'broken' : 'fine'}>`
                : `<${part.type}>`,
          )
          .join('|')
      : String(message.content),
  );
}

function setup({ model, maxRetries = 2 }: { model: MockLanguageModelV4; maxRetries?: number }) {
  const store = createMemoryStore();
  const fileStore = createMemoryFileStore();
  const { logger, entries } = recordingLogger();
  const conversation = createConversation({
    settings: fixedSettings({ model, maxRetries }),
    prompts: testPrompts('你是测试助手'),
    store,
    fileStore,
    logger,
  });
  opened.push(conversation);
  return { conversation, store, fileStore, entries };
}

const errorsOf = (chunks: MessageChunk[]) => chunks.filter((chunk) => chunk.type === 'error');
const textOf = (chunks: MessageChunk[]) =>
  chunks.flatMap((chunk) => (chunk.type === 'text-delta' ? [chunk.delta] : [])).join('');

describe('模型拒收图片时恢复', () => {
  it('还没输出就被 400 拒收：可疑图片换成占位重试一次，流里只有重试的输出；标记写进消息，之后的请求逐字沿用', async () => {
    const model = rejecting({ replies: ['看不清这张图', '记得'] });
    const { conversation, store, fileStore, entries } = setup({ model });
    const message = await conversation.append({ author: alice, text: '看图', files: [broken] });
    const url = await fileStore.save(broken);

    const chunks = await readAll(conversation.reply());

    expect(errorsOf(chunks)).toEqual([]);
    expect(chunks.filter((chunk) => chunk.type === 'data-retry')).toEqual([]);
    expect(chunks.filter((chunk) => chunk.type === 'start')).toHaveLength(1);
    expect(textOf(chunks)).toBe('看不清这张图');
    expect(model.doStreamCalls).toHaveLength(2);
    expect(shapeOf(model, 0)[0]).toContain('<图片 broken>');
    expect(shapeOf(model, 1)[0]).toMatch(/看图\|\[图片无法读取\]\|<\/message>$/);

    const [user, reply] = await store.list();
    expect(reply?.parts).toContainEqual(expect.objectContaining({ text: '看不清这张图' }));
    expect(user?.parts).toEqual(message.parts);
    expect(user?.metadata).toEqual({ ...message.metadata, unreadableFiles: [url] });

    // 之后的请求：那个位置是占位，前缀与恢复那次的请求逐字一致
    await conversation.append({ author: alice, text: '还记得吗' });
    await readAll(conversation.reply());
    expect(model.doStreamCalls).toHaveLength(3);
    expect(rawMessagesOf(model, 2).slice(0, 1)).toEqual(rawMessagesOf(model, 1));
    expect(imagesIn(model.doStreamCalls[2]!.prompt)).toEqual([]);

    expect(entries.filter((e) => e.msg === 'reply.image_fallback')).toEqual([
      {
        level: 'warn',
        msg: 'reply.image_fallback',
        fields: expect.objectContaining({
          replaced: 1,
          urls: [url],
          error: expect.objectContaining({ statusCode: 400 }),
        }),
      },
    ]);
    expect(entries.filter((e) => e.msg === 'reply.end').map((e) => e.fields)).toEqual([
      expect.objectContaining({
        outcome: 'completed',
        imageFallback: true,
        markedUnreadable: 1,
        attempts: 2,
      }),
      expect.not.objectContaining({ imageFallback: expect.anything() }),
    ]);
    // 日志里没有图片数据
    expect(JSON.stringify(entries)).not.toContain(base64(broken.data));
  });

  it('只换可疑图片：最后一条助手回复之前的图片照常发出，也不标记', async () => {
    const model = rejecting({ replies: ['第一张看到了', '第二张看不清'] });
    const { conversation, store } = setup({ model });
    await conversation.append({ author: alice, text: '第一张', files: [fine] });
    await readAll(conversation.reply());
    await conversation.append({ author: alice, text: '第二张', files: [broken] });
    await conversation.append({ author: alice, text: '还有一张', files: [fine] });

    const chunks = await readAll(conversation.reply());

    expect(errorsOf(chunks)).toEqual([]);
    expect(shapeOf(model, 2)).toEqual([
      expect.stringContaining('第一张|<图片 fine>|'),
      '第一张看到了',
      expect.stringMatching(/第二张\|\[图片无法读取\]\|<\/message>$/),
      expect.stringMatching(/还有一张\|\[图片无法读取\]\|<\/message>$/),
    ]);
    const marks = (await store.list()).map((m) => m.metadata?.unreadableFiles?.length ?? 0);
    expect(marks).toEqual([0, 0, 1, 1, 0]);
  });

  it('先 429 重试、再 400（RetryError 包着 400）：恢复', async () => {
    const model = rejecting({ status: (call) => (call === 0 ? 429 : 400) });
    const { conversation, store } = setup({ model });
    await conversation.append({ author: alice, text: '看图', files: [broken] });

    const chunks = await readAll(conversation.reply());

    expect(errorsOf(chunks)).toEqual([]);
    expect(model.doStreamCalls).toHaveLength(3);
    expect((await store.list())[0]?.metadata?.unreadableFiles).toHaveLength(1);
  });

  describe('内容过滤', () => {
    /** 依次照 replies 回；用完后回答「好」 */
    const answering = (...replies: Array<StreamPart[] | Error>) => {
      let call = 0;
      return new MockLanguageModelV4({
        doStream: async () => {
          const next = replies[call++] ?? answer('好');
          if (next instanceof Error) throw next;
          return { stream: simulateReadableStream({ chunks: next }) };
        },
      });
    };

    it.each<[string, () => StreamPart[] | Error]>([
      ['请求时回 400', contentFiltered],
      ['流里报的', () => [filteredInStream]],
    ])('%s：先重试，次数用完了仍是它才换成占位；换了以后成功，写标记', async (_name, refused) => {
      const model = answering(refused(), refused(), refused(), answer('看不清'));
      const { conversation, store } = setup({ model });
      await conversation.append({ author: alice, text: '看图', files: [broken] });

      const chunks = await readAll(conversation.reply());

      expect(errorsOf(chunks)).toEqual([]);
      expect(textOf(chunks)).toBe('看不清');
      expect(model.doStreamCalls.map(({ prompt }) => imagesIn(prompt).length)).toEqual([
        1, 1, 1, 0,
      ]);
      expect((await store.list())[0]?.metadata?.unreadableFiles).toHaveLength(1);
    });

    it('请求时回 400：重试时通过了，图照发，不写标记', async () => {
      const model = answering(contentFiltered(), contentFiltered(), answer('一只猫'));
      const { conversation, store } = setup({ model });
      await conversation.append({ author: alice, text: '看图', files: [broken] });

      expect(textOf(await readAll(conversation.reply()))).toBe('一只猫');
      expect(imagesIn(model.doStreamCalls[2]!.prompt)).toHaveLength(1);
      expect((await store.list())[0]?.metadata).not.toHaveProperty('unreadableFiles');
    });

    it('请求时回 400：换了占位仍是它，重试的次数重新算，用完后失败，不写标记', async () => {
      const model = answering(...Array.from({ length: 6 }, contentFiltered));
      const { conversation, store } = setup({ model });
      await conversation.append({ author: alice, text: '看图', files: [broken] });

      expect(errorsOf(await readAll(conversation.reply()))).toMatchObject([
        { errorText: '内容被模型服务拒绝' },
      ]);
      expect(model.doStreamCalls.map(({ prompt }) => imagesIn(prompt).length)).toEqual([
        1, 1, 1, 0, 0, 0,
      ]);
      expect((await store.list())[0]?.metadata).not.toHaveProperty('unreadableFiles');
    });
  });

  describe('不恢复的情况：与原来一致', () => {
    it.each<[string, number | Error]>([
      ['401', 401],
      ['余额不足回的 400', outOfQuota(400)],
    ])('%s：只请求一次', async (_name, status) => {
      const model = rejecting({ status });
      const { conversation, store } = setup({ model });
      await conversation.append({ author: alice, text: '看图', files: [broken] });

      expect(errorsOf(await readAll(conversation.reply()))).toHaveLength(1);
      expect(model.doStreamCalls).toHaveLength(1);
      expect((await store.list())[0]?.metadata).not.toHaveProperty('unreadableFiles');
    });

    it('429：重试用完后失败，不再恢复', async () => {
      const model = rejecting({ status: 429 });
      const { conversation } = setup({ model, maxRetries: 1 });
      await conversation.append({ author: alice, text: '看图', files: [broken] });

      expect(errorsOf(await readAll(conversation.reply()))).toHaveLength(1);
      expect(model.doStreamCalls).toHaveLength(2);
    });

    it('已经输出过内容之后流中出错（即使是 400）：不恢复', async () => {
      const model = rejecting({
        status: () => undefined,
        replies: [
          [
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: '我看到' },
            { type: 'error', error: httpError(400) },
          ],
        ],
      });
      const { conversation, store } = setup({ model, maxRetries: 0 });
      await conversation.append({ author: alice, text: '看图', files: [broken] });

      expect(errorsOf(await readAll(conversation.reply()))).toHaveLength(1);
      expect(model.doStreamCalls).toHaveLength(1);
      expect((await store.list())[0]?.metadata).not.toHaveProperty('unreadableFiles');
    });
  });

  it('已标记的图片不再算可疑：之后再被 400 拒收（别的原因）时只请求一次', async () => {
    let call = 0;
    const model = new MockLanguageModelV4({
      doStream: async () => {
        // 第一次拒收图片；重试给出空回复（不写入回复，标记照样写入）；之后一律 400
        if (call++ === 1) return { stream: simulateReadableStream({ chunks: answer('') }) };
        throw httpError(400);
      },
    });
    const { conversation, store } = setup({ model });
    await conversation.append({ author: alice, text: '看图', files: [broken] });
    await readAll(conversation.reply());
    expect((await store.list())[0]?.metadata?.unreadableFiles).toHaveLength(1);

    // 历史里仍没有助手回复，那张图还在「上一条回复之后」，但已经标记过
    const chunks = await readAll(conversation.reply());

    expect(errorsOf(chunks)).toHaveLength(1);
    expect(model.doStreamCalls).toHaveLength(3);
  });

  it('生成期间编辑了那条消息：写入标记以最新版本为基础，编辑的正文与 editedAt 都在', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let call = 0;
    const model = new MockLanguageModelV4({
      doStream: async () => {
        if (call++ === 0) throw httpError(400);
        await gate;
        return { stream: simulateReadableStream({ chunks: answer('看不清') }) };
      },
    });
    const { conversation, store } = setup({ model });
    await conversation.append({
      author: alice,
      text: '原来的说明',
      files: [broken],
      platformMessageId: '42',
    });

    const replying = readAll(conversation.reply());
    while (model.doStreamCalls.length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
    await editMessage(store, {
      platformMessageId: '42',
      text: '改过的说明',
      editedAt: '2026-10-30T06:05:00.000Z',
    });
    release();
    await replying;

    const [user] = await store.list();
    expect(user?.parts[0]).toEqual({ type: 'text', text: '改过的说明' });
    expect(user?.metadata).toMatchObject({
      editedAt: '2026-10-30T06:05:00.000Z',
      unreadableFiles: [expect.stringMatching(/^luoli-file:/)],
    });
  });
});
