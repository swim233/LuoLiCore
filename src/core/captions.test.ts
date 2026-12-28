import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  contentHashOf,
  createCaptioner,
  createConversation,
  createMemoryFileStore,
  createMemoryStorage,
  defineTool,
  installTools,
  TextAndImages,
  type Captioner,
  type CaptionSettings,
  type Conversation,
  type ConversationStore,
  type FileStore,
  type ImageCaption,
  type Message,
  type NewFile,
  type Storage,
} from './index.js';
import { fixture, testPrompts } from './test-prompts.js';
import {
  fixedSettings,
  readAll,
  sleep,
  until,
  gate,
  recordingLogger,
  base64,
  usage,
  finish,
  textParts,
  contentFiltered,
  outOfQuota,
  httpError,
  type StreamPart,
} from './test-kit.js';
import { captionDefaults } from './captions.js';

// 图片的描述：另开的请求（只有提示词和一张图）、按图的内容存一份、所有会话共用的队列（同时最多 2 张，同一张图只写
// 一次）、失败与拒收的规矩、等描述、什么时候放进队列（记下的消息、工具结果、补写当前段）、开关、记账。
// 回复用一个模型、写描述用另一个（captionModel），看的是写描述的模型每次 doStream 收到的请求

type Call = MockLanguageModelV4['doStreamCalls'][number];

const alice = { id: 'u-alice', name: 'Alice' };
const prompts = testPrompts('你是测试助手');

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.useRealTimers();
});

// ---- 图片 ----

/** 一张 PNG（文件头对得上就能存）；seed 不同内容就不同 */
const png = (seed: number): NewFile => ({
  data: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed]),
  mediaType: 'image/png',
});

// ---- 模型 ----

/** 每一步报的用量：输入 820、输出 36（下面断言记账的数） */
const used = usage({ input: 820, output: 36 });

const answer = (text: string): StreamPart[] => [...textParts(text), finish('stop', used)];

/** 一直等着，请求被中止时以中止的原因出错 */
function waitForAbort(call: Call): StreamPart[] | Promise<never> {
  return new Promise((_, reject) => {
    call.abortSignal?.addEventListener('abort', () => reject(call.abortSignal?.reason), {
      once: true,
    });
  });
}

type Reply = StreamPart[] | Error | Promise<StreamPart[] | Error>;

/**
 * 写描述的模型：每次请求照 respond 回（看着这次请求、第几次），默认回答「一张测试图」。gates 给了时每次请求先等
 * 对应的开关（第 n 次请求等 gates[n]），能看到同时有几个在写
 */
function captionModel(respond: (call: Call, index: number) => Reply = () => answer('一张测试图')) {
  let index = 0;
  const model: MockLanguageModelV4 = new MockLanguageModelV4({
    doStream: async (options) => {
      const next = await respond(options, index++);
      if (next instanceof Error) throw next;
      return { stream: simulateReadableStream({ chunks: next }) };
    },
  });
  return model;
}

/** 回复用的模型：每次回答「好」 */
function replyModel(...script: StreamPart[][]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({ chunks: script[index++] ?? answer('好') }),
    }),
  });
}

/**
 * 装一套：内存的存储和文件存储、写描述的队列（模型是 model，开关 enabled 能拨，不重试）、会话由 conversation()
 * 新建（回复用另一个模型）。timeoutMs 给了时是写描述的时限，onSettled 给了时接在队列上
 */
function setup(
  model: MockLanguageModelV4 = captionModel(),
  { timeoutMs, onSettled }: { timeoutMs?: number; onSettled?: (url: string) => void } = {},
) {
  const storage: Storage = createMemoryStorage();
  const fileStore: FileStore = createMemoryFileStore();
  const { logger, entries } = recordingLogger();
  const switches = { enabled: true };
  const settings = (): CaptionSettings => ({ enabled: switches.enabled, model, maxRetries: 0 });
  const captioner: Captioner = createCaptioner({
    storage,
    fileStore,
    prompts,
    settings,
    logger,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(onSettled ? { onSettled } : {}),
  });
  cleanups.push(() => captioner.close());

  /** 新建一个会话（存储里的），回复用 reply，记下的图放进上面的队列 */
  async function conversation({
    reply = replyModel(),
    tools,
    sessionHeaders,
  }: {
    reply?: MockLanguageModelV4;
    tools?: Parameters<typeof createConversation>[0]['tools'];
    sessionHeaders?: (sessionId: string) => Record<string, string>;
  } = {}): Promise<{ id: string; store: ConversationStore; conversation: Conversation }> {
    const id = await storage.createConversation({ platform: 'web' });
    const store = await storage.openConversation(id);
    const conversation = createConversation({
      settings: fixedSettings({
        model: reply,
        maxRetries: 0,
        ...(sessionHeaders ? { sessionHeaders } : {}),
      }),
      prompts,
      store,
      fileStore,
      logger,
      conversationId: id,
      captions: captioner,
      ...(tools ? { tools } : {}),
    });
    cleanups.push(() => conversation.close());
    return { id, store, conversation };
  }

  /** 文件存储里这张图的地址（存进去） */
  const save = (file: NewFile) => fileStore.save(file);
  /** 存着的描述 */
  const captionOf = async (url: string): Promise<ImageCaption | undefined> =>
    (await storage.imageCaptions([contentHashOf(url)!]))[0];
  const logs = (msg: string) => entries.filter((entry) => entry.msg === msg);
  return { storage, fileStore, captioner, switches, conversation, save, captionOf, logs, entries };
}

/** 这次请求的 system（instructions） */
const systemOf = (call: Call) => {
  const first = call.prompt[0];
  return first?.role === 'system' ? first.content : undefined;
};

/** 这次请求里那张图的数据（base64） */
const imageIn = (call: Call) => {
  const user = call.prompt.find((message) => message.role === 'user');
  const part = user?.role === 'user' ? user.content[0] : undefined;
  return part?.type === 'file' && part.data.type === 'data' ? part.data.data : undefined;
};

/** 消息里的图片地址 */
const urlsOf = (message: Message) =>
  message.parts.flatMap((part) => (part.type === 'file' ? [part.url] : []));

describe('写描述的请求', () => {
  it('另开一次：instructions 是照片和图片的提示词，只有一条 user 消息、只有这张图（data URL），不带聊天记录；关思考、最多 1000 token、不带会话请求头', async () => {
    const model = captionModel();
    const t = setup(model);
    const { conversation } = await t.conversation({
      sessionHeaders: (sessionId) => ({ 'X-Session-Id': sessionId }),
    });
    await conversation.append({ author: alice, text: '先说一句' });
    const photo = png(1);
    const message = await conversation.append({ author: alice, text: '看这张', files: [photo] });
    const [url] = urlsOf(message);
    expect(await t.captioner.wait([url!])).toBe('settled');

    expect(model.doStreamCalls).toHaveLength(1);
    const call = model.doStreamCalls[0]!;
    expect(call.prompt).toEqual([
      { role: 'system', content: fixture('image-caption.md') },
      {
        role: 'user',
        content: [
          {
            type: 'file',
            mediaType: 'image/png',
            data: { type: 'data', data: base64(photo.data) },
            providerOptions: undefined,
          },
        ],
        providerOptions: undefined,
      },
    ]);
    expect(call.providerOptions).toEqual({ openaiCompatible: { thinking: { type: 'disabled' } } });
    expect(call.maxOutputTokens).toBe(1000);
    expect(Object.keys(call.headers ?? {}).map((name) => name.toLowerCase())).not.toContain(
      'x-session-id',
    );
    expect(call.tools).toBeUndefined();
    expect(await t.captionOf(url!)).toEqual({
      hash: contentHashOf(url!),
      kind: 'image',
      status: 'done',
      text: '一张测试图',
      failures: 0,
      model: 'mock-model-id',
      updatedAt: expect.any(String),
    });
  });

  it('贴纸用贴纸的提示词：带 emoji 时末尾另起一行写 emoji，没有时不带那一行；描述去掉首尾空白', async () => {
    const model = captionModel(() => answer('  一只猫在笑\n'));
    const t = setup(model);
    const { conversation } = await t.conversation();
    const laughing = png(2);
    const plain = png(3);
    const first = await conversation.append({
      author: alice,
      files: [{ ...laughing, sticker: { emoji: '😂' } }],
    });
    const second = await conversation.append({ author: alice, files: [{ ...plain, sticker: {} }] });
    await t.captioner.wait([...urlsOf(first), ...urlsOf(second)]);

    // 两张同时写，谁的请求先发出不定：按图对上提示词
    expect(new Map(model.doStreamCalls.map((call) => [imageIn(call), systemOf(call)]))).toEqual(
      new Map([
        [
          base64(laughing.data),
          `${fixture('sticker-caption.md')}\n${fixture('sticker-emoji.md').replace('{{emoji}}', '😂')}`,
        ],
        [base64(plain.data), fixture('sticker-caption.md')],
      ]),
    );
    expect(await t.captionOf(urlsOf(first)[0]!)).toMatchObject({
      kind: 'sticker',
      status: 'done',
      text: '一只猫在笑',
    });
    // 贴纸记在消息上（重开读得到见存储的测试），请求的图照旧
    expect(first.metadata?.stickers).toEqual([{ url: urlsOf(first)[0], emoji: '😂' }]);
    expect(second.metadata?.stickers).toEqual([{ url: urlsOf(second)[0] }]);
    expect(first.parts).toEqual([{ type: 'file', mediaType: 'image/png', url: urlsOf(first)[0] }]);
  });

  it('提示词每次开始写时读：覆盖目录、读到有错时这一次不写、不记模型调用（同别的提示词）', async () => {
    const model = captionModel();
    const storage = createMemoryStorage();
    const fileStore = createMemoryFileStore();
    const { logger, entries } = recordingLogger();
    let broken = false;
    const captioner = createCaptioner({
      storage,
      fileStore,
      prompts: {
        load: async () => {
          if (broken) throw new Error('提示词文件有误');
          return { ...(await prompts.load()), imageCaption: '改过的描述提示词' };
        },
      },
      settings: () => ({ enabled: true, model, maxRetries: 0 }),
      logger,
    });
    cleanups.push(() => captioner.close());
    const id = await storage.createConversation({ platform: 'web' });
    const store = await storage.openConversation(id);
    const url = await fileStore.save(png(4));
    captioner.request([{ url, kind: 'image' }], { conversationId: id, store });
    await captioner.wait([url]);
    expect(model.doStreamCalls.map(systemOf)).toEqual(['改过的描述提示词']);

    broken = true;
    const other = await fileStore.save(png(5));
    captioner.request([{ url: other, kind: 'image' }], { conversationId: id, store });
    await captioner.wait([other]);
    expect(model.doStreamCalls).toHaveLength(1);
    expect(await store.calls()).toHaveLength(1);
    expect(entries.filter((entry) => entry.msg === 'caption.prompt_failed')).toHaveLength(1);
  });
});

describe('队列', () => {
  it('同一张图只写一次：两个会话同时要也只发一个请求，记在先要它的会话下；写好以后再要不再写', async () => {
    const open = gate();
    const model = captionModel(async () => {
      await open.wait();
      return answer('同一张');
    });
    const t = setup(model);
    const a = await t.conversation();
    const b = await t.conversation();
    const photo = png(6);
    const [first, second] = await Promise.all([
      a.conversation.append({ author: alice, files: [photo] }),
      b.conversation.append({ author: alice, files: [photo] }),
    ]);
    await until(() => model.doStreamCalls.length === 1);
    open.open();
    await t.captioner.wait([...urlsOf(first), ...urlsOf(second)]);
    expect(model.doStreamCalls).toHaveLength(1);
    expect((await a.store.calls()).map((call) => call.purpose)).toEqual(['caption']);
    expect(await b.store.calls()).toEqual([]);

    await b.conversation.append({ author: alice, files: [photo] });
    await t.captioner.wait(urlsOf(second));
    expect(model.doStreamCalls).toHaveLength(1);
  });

  it('同时最多 2 张，先来先写；记下消息不等描述', async () => {
    const sent = (call: Call) =>
      (call.prompt[1]!.content as Array<{ data: { data: string } }>)[0]!.data.data;
    // 按图开闸：同时开始写的两张谁先到模型不一定（各自读提示词文件），不按请求的先后
    const seeds = [7, 8, 9];
    const gates = seeds.map(() => gate());
    const model = captionModel(async (call) => {
      const index = seeds.findIndex((seed) => base64(png(seed).data) === sent(call));
      await gates[index]!.wait();
      return answer(`第 ${index + 1} 张`);
    });
    const t = setup(model);
    const { conversation } = await t.conversation();
    const messages: Message[] = [];
    // 记下消息就返回，不等描述（这时三个请求都还没回）
    for (const seed of seeds) {
      messages.push(await conversation.append({ author: alice, files: [png(seed)] }));
    }
    await until(() => model.doStreamCalls.length === 2);
    await sleep(30);
    expect(model.doStreamCalls).toHaveLength(2);
    expect(model.doStreamCalls.map(sent).sort()).toEqual(
      [base64(png(7).data), base64(png(8).data)].sort(),
    );

    gates[1]!.open();
    await until(() => model.doStreamCalls.length === 3);
    expect(sent(model.doStreamCalls[2]!)).toBe(base64(png(9).data));
    gates[0]!.open();
    gates[2]!.open();
    await t.captioner.wait(messages.flatMap(urlsOf));
    expect((await t.captionOf(urlsOf(messages[2]!)[0]!))?.text).toBe('第 3 张');
  });

  it('文件存储里读不到的图不写，记一行 warn；不是文件存储里的图片的地址不放进队列', async () => {
    const model = captionModel();
    const t = setup(model);
    const { id, store } = await t.conversation();
    const elsewhere = await createMemoryFileStore().save(png(10));
    expect(
      t.captioner.request(
        [
          { url: elsewhere, kind: 'image' },
          { url: 'https://example.com/a.png', kind: 'image' },
        ],
        { conversationId: id, store },
      ),
    ).toBe(1);
    await t.captioner.wait([elsewhere]);
    expect(model.doStreamCalls).toHaveLength(0);
    expect(t.logs('caption.file_missing')).toEqual([
      {
        level: 'warn',
        msg: 'caption.file_missing',
        fields: { conversationId: id, image: contentHashOf(elsewhere)!.slice(0, 8), kind: 'image' },
      },
    ]);
    expect(await store.calls()).toEqual([]);
  });
});

describe('失败、写不出、读不了', () => {
  it('失败（出错、写出来是空的）不自动重试，下次有人要它时再写；连着失败 3 次记成写不出，以后不再写', async () => {
    const replies: Reply[] = [
      httpError(500, { retryable: false }),
      answer('  \n'),
      httpError(503, { retryable: false }),
    ];
    const model = captionModel((call, index) => replies[index] ?? answer('不该再写'));
    const t = setup(model);
    const { conversation } = await t.conversation();
    const photo = png(11);
    const want = async () => {
      const message = await conversation.append({ author: alice, files: [photo] });
      await t.captioner.wait(urlsOf(message));
      return urlsOf(message)[0]!;
    };

    const url = await want();
    expect(model.doStreamCalls).toHaveLength(1);
    expect(await t.captionOf(url)).toMatchObject({ status: 'pending', failures: 1 });
    expect((await t.captionOf(url))?.text).toBeUndefined();
    await sleep(30);
    expect(model.doStreamCalls).toHaveLength(1);

    await want();
    expect(await t.captionOf(url)).toMatchObject({ status: 'pending', failures: 2 });
    await want();
    expect(await t.captionOf(url)).toMatchObject({ status: 'failed', failures: 3 });
    await want();
    expect(model.doStreamCalls).toHaveLength(3);
    expect(t.logs('caption.end').map((entry) => entry.fields.outcome)).toEqual([
      'pending',
      'pending',
      'failed',
    ]);
    expect(t.logs('caption.end')[1]?.fields).toMatchObject({ empty: true });
  });

  it('成功一次就把失败次数清零', async () => {
    const replies: Reply[] = [
      httpError(500, { retryable: false }),
      httpError(500, { retryable: false }),
      answer('终于写好'),
    ];
    const model = captionModel((call, index) => replies[index]!);
    const t = setup(model);
    const { conversation } = await t.conversation();
    for (let i = 0; i < 3; i++) {
      const message = await conversation.append({ author: alice, files: [png(12)] });
      await t.captioner.wait(urlsOf(message));
    }
    const [url] = urlsOf((await conversation.messages()).at(-1)!);
    expect(await t.captionOf(url!)).toMatchObject({
      status: 'done',
      text: '终于写好',
      failures: 0,
    });
  });

  it('拒收（400、413、422）：去掉关思考的参数再发一次，仍被拒收才记成读不了，以后不再写；失败过的次数照留', async () => {
    for (const status of [400, 413, 422]) {
      const replies: Reply[] = [
        httpError(500, { retryable: false }),
        httpError(status, { retryable: false }),
        httpError(status, { retryable: false }),
      ];
      const model = captionModel((call, index) => replies[index] ?? answer('不该再写'));
      const t = setup(model);
      const { store, conversation } = await t.conversation();
      let url = '';
      for (let i = 0; i < 3; i++) {
        const message = await conversation.append({ author: alice, files: [png(13)] });
        url = urlsOf(message)[0]!;
        await t.captioner.wait([url]);
      }
      expect(model.doStreamCalls, String(status)).toHaveLength(3);
      expect(model.doStreamCalls[1]?.providerOptions, String(status)).toEqual({
        openaiCompatible: { thinking: { type: 'disabled' } },
      });
      expect(model.doStreamCalls[2]?.providerOptions, String(status)).toBeUndefined();
      expect(await t.captionOf(url), String(status)).toMatchObject({
        status: 'unreadable',
        failures: 1,
      });
      expect((await t.captionOf(url))?.text).toBeUndefined();
      // 重发那次算同一次写描述：两次请求，模型调用一行
      expect(await store.calls(), String(status)).toMatchObject([
        { purpose: 'caption', attempts: 1, outcome: 'failed' },
        { purpose: 'caption', attempts: 2, outcome: 'failed', error: `APICallError ${status}` },
      ]);
    }
  });

  it('拒收后去掉关思考的参数再发一次成功：照常存下，算同一次写描述（模型调用一行、两次请求）', async () => {
    const replies: Reply[] = [httpError(400, { retryable: false }), answer('一张测试图')];
    const model = captionModel((call, index) => replies[index] ?? answer('不该再写'));
    const t = setup(model);
    const { store, conversation } = await t.conversation();
    const message = await conversation.append({ author: alice, files: [png(16)] });
    const [url] = urlsOf(message);
    await t.captioner.wait([url!]);

    expect(model.doStreamCalls).toHaveLength(2);
    const [first, second] = model.doStreamCalls;
    expect(first?.providerOptions).toEqual({
      openaiCompatible: { thinking: { type: 'disabled' } },
    });
    expect(second?.providerOptions).toBeUndefined();
    // 除了关思考的参数，两次请求一样
    expect(second?.prompt).toEqual(first?.prompt);
    expect(second?.maxOutputTokens).toBe(1000);
    expect(await t.captionOf(url!)).toMatchObject({
      status: 'done',
      text: '一张测试图',
      failures: 0,
    });
    expect(await store.calls()).toMatchObject([
      { purpose: 'caption', attempts: 2, outcome: 'completed', steps: 1 },
    ]);
    expect(t.logs('caption.retry_without_thinking')).toHaveLength(1);
    expect(t.logs('caption.end')[0]?.fields).toMatchObject({
      outcome: 'done',
      attempts: 2,
      withoutThinking: true,
    });
  });

  it('拒收后重发的那次出错（不是拒收）、写出来是空的：算一次失败', async () => {
    for (const second of [httpError(500, { retryable: false }), answer('  ')]) {
      const replies: Reply[] = [httpError(400, { retryable: false }), second];
      const model = captionModel((call, index) => replies[index] ?? answer('不该再写'));
      const t = setup(model);
      const { conversation } = await t.conversation();
      const message = await conversation.append({ author: alice, files: [png(17)] });
      const [url] = urlsOf(message);
      await t.captioner.wait([url!]);
      expect(model.doStreamCalls).toHaveLength(2);
      expect(await t.captionOf(url!)).toMatchObject({ status: 'pending', failures: 1 });
    }
  });

  it.each<[string, () => Error, string]>([
    ['内容过滤', contentFiltered, 'content-filter'],
    ['余额不足回的 400', () => outOfQuota(400), 'balance'],
  ])(
    '%s算失败，不算拒收：不去掉关思考的参数重发，记成待重写；下次有人要它时重写',
    async (_name, refused, failure) => {
      const replies: Reply[] = [refused(), answer('一张测试图')];
      const model = captionModel((call, index) => replies[index] ?? answer('不该再写'));
      const t = setup(model);
      const { conversation } = await t.conversation();
      const [url] = urlsOf(await conversation.append({ author: alice, files: [png(19)] }));
      await t.captioner.wait([url!]);

      expect(model.doStreamCalls).toHaveLength(1);
      expect(await t.captionOf(url!)).toMatchObject({ status: 'pending', failures: 1 });
      expect(t.logs('caption.end')[0]?.fields).toMatchObject({ failure });

      await conversation.append({ author: alice, files: [png(19)] });
      await t.captioner.wait([url!]);
      expect(model.doStreamCalls[1]?.providerOptions).toEqual(
        model.doStreamCalls[0]?.providerOptions,
      );
      expect(await t.captionOf(url!)).toMatchObject({ status: 'done', failures: 0 });
    },
  );

  it('请求重试用 AI SDK 自带的（同回复）：可重试的错误、内容过滤照设置的次数重试，算一次', async () => {
    const replies: Reply[] = [
      new APICallError({
        message: 'HTTP 429',
        url: 'http://mock.test/v1/chat/completions',
        requestBodyValues: {},
        statusCode: 429,
        isRetryable: true,
        responseHeaders: { 'retry-after-ms': '0' },
      }),
      contentFiltered(),
      answer('重试以后写好'),
    ];
    const model = captionModel((call, index) => replies[index]!);
    const storage = createMemoryStorage();
    const fileStore = createMemoryFileStore();
    const captioner = createCaptioner({
      storage,
      fileStore,
      prompts,
      settings: () => ({ enabled: true, model, maxRetries: 2 }),
    });
    cleanups.push(() => captioner.close());
    const id = await storage.createConversation({ platform: 'web' });
    const store = await storage.openConversation(id);
    const url = await fileStore.save(png(14));
    captioner.request([{ url, kind: 'image' }], { conversationId: id, store });
    await captioner.wait([url]);
    expect(model.doStreamCalls).toHaveLength(3);
    expect(await store.calls()).toMatchObject([{ purpose: 'caption', attempts: 3 }]);
    expect((await storage.imageCaptions([contentHashOf(url)!]))[0]?.text).toBe('重试以后写好');
  });

  it('一次最多 60 秒，到时中止、算失败', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const model = captionModel((call) => waitForAbort(call));
    const t = setup(model);
    const { id, store } = await t.conversation();
    const url = await t.save(png(15));
    t.captioner.request([{ url, kind: 'image' }], { conversationId: id, store });
    // 假时钟只换了 setTimeout：读提示词、存储要真的 I/O，用 setImmediate 让出去等它发出请求，假时钟不走
    while (model.doStreamCalls.length === 0) await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(captionDefaults.timeoutMs - 1);
    expect(t.logs('caption.end')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    while (t.logs('caption.end').length === 0)
      await new Promise((resolve) => setImmediate(resolve));
    expect(captionDefaults.timeoutMs).toBe(60_000);
    expect(t.logs('caption.end')[0]?.fields).toMatchObject({
      outcome: 'pending',
      failures: 1,
      errorType: 'TimeoutError',
    });
    expect(await t.captionOf(url)).toMatchObject({ status: 'pending', failures: 1 });
    expect(await store.calls()).toMatchObject([
      { purpose: 'caption', outcome: 'failed', error: 'TimeoutError' },
    ]);
  });

  it('拒收后重发的那次和第一次一起算 60 秒', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const model = captionModel(async (call, index) => {
      if (index > 0) return waitForAbort(call);
      await new Promise((resolve) => setTimeout(resolve, 40_000));
      return httpError(400, { retryable: false });
    });
    const t = setup(model);
    const { id, store } = await t.conversation();
    const url = await t.save(png(18));
    t.captioner.request([{ url, kind: 'image' }], { conversationId: id, store });
    while (model.doStreamCalls.length === 0) await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(40_000);
    while (model.doStreamCalls.length < 2) await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(captionDefaults.timeoutMs - 40_000 - 1);
    expect(t.logs('caption.end')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    while (t.logs('caption.end').length === 0)
      await new Promise((resolve) => setImmediate(resolve));
    expect(t.logs('caption.end')[0]?.fields).toMatchObject({
      outcome: 'pending',
      failures: 1,
      errorType: 'TimeoutError',
      attempts: 2,
    });
    expect(await store.calls()).toMatchObject([
      { purpose: 'caption', outcome: 'failed', error: 'TimeoutError', attempts: 2 },
    ]);
  });
});

describe('等描述', () => {
  it('都写好时马上返回；几张一起等，按最晚的算；本来就没在写的不等', async () => {
    // 按图开闸：两张同时开始写，谁先到模型不一定
    const seeds = [16, 17];
    const gates = seeds.map(() => gate());
    const model = captionModel(async (call) => {
      const data = (call.prompt[1]!.content as Array<{ data: { data: string } }>)[0]!.data.data;
      const index = seeds.findIndex((seed) => base64(png(seed).data) === data);
      await gates[index]!.wait();
      return answer(`第 ${index + 1} 张`);
    });
    const t = setup(model);
    const { id, store } = await t.conversation();
    const urls = [await t.save(png(seeds[0]!)), await t.save(png(seeds[1]!))];
    t.captioner.request(
      urls.map((url) => ({ url, kind: 'image' as const })),
      { conversationId: id, store },
    );
    let result: string | undefined;
    const waiting = t.captioner.wait(urls).then((value) => (result = value));
    gates[0]!.open();
    await until(async () => (await t.captionOf(urls[0]!))?.status === 'done');
    await sleep(20);
    expect(result).toBeUndefined();
    expect((await t.captioner.lookup(urls)).get(urls[1]!)).toEqual({ queued: true });
    gates[1]!.open();
    await waiting;
    expect(result).toBe('settled');
    const looked = await t.captioner.lookup(urls);
    expect(looked.get(urls[1]!)).toMatchObject({ queued: false, caption: { text: '第 2 张' } });

    // 都写好了、本来就没在写：马上返回
    expect(await t.captioner.wait(urls)).toBe('settled');
    expect(await t.captioner.wait([await t.save(png(18))])).toBe('settled');
  });

  it('超过 30 秒按时限返回（写的照常写）；中止时马上返回', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const open = gate();
    const model = captionModel(async () => {
      await open.wait();
      return answer('晚到的');
    });
    const t = setup(model);
    const { id, store } = await t.conversation();
    const url = await t.save(png(19));
    t.captioner.request([{ url, kind: 'image' }], { conversationId: id, store });

    let result: string | undefined;
    void t.captioner.wait([url]).then((value) => (result = value));
    await vi.advanceTimersByTimeAsync(captionDefaults.waitMs - 1);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBe('timeout');
    expect(captionDefaults.waitMs).toBe(30_000);

    const controller = new AbortController();
    const aborted = t.captioner.wait([url], { signal: controller.signal });
    controller.abort();
    expect(await aborted).toBe('aborted');
    const already = new AbortController();
    already.abort();
    expect(await t.captioner.wait([url], { signal: already.signal })).toBe('aborted');

    open.open();
    await vi.waitFor(async () => expect((await t.captionOf(url))?.text).toBe('晚到的'));
  });
});

describe('什么时候写', () => {
  it('回复里工具结果存进文件存储的图（如 fetch 抓到的）放进队列，记在这个会话下；只在这一次回复交给模型的不放', async () => {
    const model = captionModel();
    const t = setup(model);
    const fetched = png(20);
    const attached = png(21);
    const tool = defineTool({
      name: 'fetch_page',
      description: '抓取网页',
      input: z.object({}),
      execute: async () =>
        new TextAndImages({
          text: '网页的正文',
          images: [fetched],
          transient: { text: '附件', images: [attached] },
        }),
    });
    const reply = replyModel(
      [
        { type: 'tool-call', toolCallId: 'call-1', toolName: 'fetch_page', input: '{}' },
        finish('tool-calls', used),
      ],
      answer('看完了'),
    );
    const { conversation, store } = await t.conversation({
      reply,
      tools: installTools([tool], {}).tools,
    });
    await conversation.append({ author: alice, text: '看看这个网页' });
    await readAll(conversation.reply());
    const url = await t.save(fetched);
    await until(() => t.logs('caption.end').length === 1);
    expect(model.doStreamCalls).toHaveLength(1);
    expect(await t.captionOf(url)).toMatchObject({ kind: 'image', status: 'done' });
    expect(await t.captionOf(await t.save(attached))).toBeUndefined();
    // 描述在后台写，和回复谁先做完没有先后
    const purposes = (await store.calls()).map((call) => call.purpose);
    expect(purposes.sort()).toEqual(['caption', 'reply']);
  });

  it('补写：只补当前段里缺描述的图（消息里的、工具结果里的），写好了、读不了、写不出的不补，失败过的补；移出了上下文的、只因为回复了它才记下的不补', async () => {
    const model = captionModel();
    const t = setup(model);
    const { id, store, conversation } = await t.conversation();
    t.switches.enabled = false;
    const old = await conversation.append({ author: alice, files: [png(22)] });
    await store.addSegment({
      startSeq: (await store.last())!.seq + 1,
      startReason: 'idle',
      priorSummary: '摘要',
    });
    const sticker = await conversation.append({
      author: alice,
      files: [{ ...png(23), sticker: { emoji: '👍' } }],
    });
    const settled = await conversation.append({
      author: alice,
      files: [png(24), png(25), png(26), png(27)],
    });
    const fetched = await t.save(png(28));
    await store.add({
      id: 'tool-reply',
      role: 'assistant',
      metadata: { createdAt: new Date().toISOString() },
      parts: [
        {
          type: 'tool-fetch_page',
          toolCallId: 'call-1',
          state: 'output-available',
          input: {},
          output: {
            type: 'luoli-content',
            parts: [{ type: 'image', url: fetched, mediaType: 'image/png', bytes: 9 }],
          },
        },
      ],
    });
    const gone = await conversation.append({
      author: alice,
      files: [png(40)],
      platformMessageId: '11',
    });
    await store.add({
      id: 'replying',
      role: 'user',
      metadata: {
        author: alice,
        createdAt: new Date().toISOString(),
        replyTo: { name: 'Alice', platformMessageId: '11', images: [{ url: urlsOf(gone)[0]! }] },
      },
      parts: [{ type: 'text', text: '这是哪' }],
    });
    await conversation.dismiss({ platformMessageId: '11', by: alice });
    expect(model.doStreamCalls).toHaveLength(0);
    const [done, unreadable, failed, pending] = urlsOf(settled);
    const put = (url: string, status: ImageCaption['status']) =>
      t.storage.putImageCaption({
        hash: contentHashOf(url)!,
        kind: 'image',
        status,
        failures: status === 'failed' ? 3 : status === 'pending' ? 1 : 0,
        updatedAt: new Date().toISOString(),
      });
    await put(done!, 'done');
    await put(unreadable!, 'unreadable');
    await put(failed!, 'failed');
    await put(pending!, 'pending');

    // 开关关着时什么都不放
    expect(await t.captioner.backfill({ conversationId: id, store })).toBe(0);
    t.switches.enabled = true;
    expect(await t.captioner.backfill({ conversationId: id, store })).toBe(3);
    const wanted = [...urlsOf(sticker), pending!, fetched];
    await t.captioner.wait(wanted);
    // 几张同时写，谁的请求先发出不定：按图对上提示词
    expect(model.doStreamCalls).toHaveLength(3);
    expect(new Map(model.doStreamCalls.map((call) => [imageIn(call), systemOf(call)]))).toEqual(
      new Map([
        [
          base64(png(23).data),
          `${fixture('sticker-caption.md')}\n${fixture('sticker-emoji.md').replace('{{emoji}}', '👍')}`,
        ],
        [base64(png(27).data), fixture('image-caption.md')],
        [base64(png(28).data), fixture('image-caption.md')],
      ]),
    );
    expect(await t.captionOf(urlsOf(old)[0]!)).toBeUndefined();
    for (const url of wanted) expect((await t.captionOf(url))?.status).toBe('done');
    // 都有了以后再补什么都不放
    expect(await t.captioner.backfill({ conversationId: id, store })).toBe(0);
  });
});

describe('开关', () => {
  it('关着时不往队列里放新的；排着还没开始写的也不写了，正在写的写完', async () => {
    const gates = [gate(), gate()];
    const model = captionModel(async (call, index) => {
      await gates[index]!.wait();
      return answer('写完');
    });
    const t = setup(model);
    const { conversation } = await t.conversation();
    const first = await conversation.append({ author: alice, files: [png(29)] });
    const second = await conversation.append({ author: alice, files: [png(30)] });
    const third = await conversation.append({ author: alice, files: [png(31)] });
    await until(() => model.doStreamCalls.length === 2);

    t.switches.enabled = false;
    const fourth = await conversation.append({ author: alice, files: [png(32)] });
    expect((await t.captioner.lookup(urlsOf(fourth))).get(urlsOf(fourth)[0]!)).toEqual({
      queued: false,
    });
    gates[0]!.open();
    gates[1]!.open();
    await t.captioner.wait([first, second, third, fourth].flatMap(urlsOf));
    expect(model.doStreamCalls).toHaveLength(2);
    expect((await t.captionOf(urlsOf(first)[0]!))?.status).toBe('done');
    expect((await t.captionOf(urlsOf(second)[0]!))?.status).toBe('done');
    expect(await t.captionOf(urlsOf(third)[0]!)).toBeUndefined();
    expect(await t.captionOf(urlsOf(fourth)[0]!)).toBeUndefined();
  });
});

describe('记账', () => {
  it('模型调用表一行，用途是 caption，记在要这张图的会话下；日志开始、结束各一行，不写描述的文字', async () => {
    const t = setup(captionModel(() => answer('图里写着秘密的字')));
    const { id, store, conversation } = await t.conversation();
    const message = await conversation.append({ author: alice, files: [png(33)] });
    const [url] = urlsOf(message);
    await t.captioner.wait([url!]);

    expect(await store.calls()).toEqual([
      {
        purpose: 'caption',
        model: 'mock-model-id',
        startedAt: expect.any(String),
        durationMs: expect.any(Number),
        firstOutputMs: expect.any(Number),
        attempts: 1,
        outcome: 'completed',
        finishReason: 'stop',
        inputTokens: 820,
        outputTokens: 36,
        steps: 1,
        toolCalls: 0,
      },
    ]);
    const image = contentHashOf(url!)!.slice(0, 8);
    expect(t.logs('caption.start').map((entry) => entry.fields)).toEqual([
      { conversationId: id, image, kind: 'image', modelId: 'mock-model-id' },
    ]);
    expect(t.logs('caption.end').map((entry) => entry.fields)).toEqual([
      {
        conversationId: id,
        image,
        kind: 'image',
        modelId: 'mock-model-id',
        outcome: 'done',
        failures: 0,
        durationMs: expect.any(Number),
        attempts: 1,
        usage: { input: 820, output: 36, total: 856 },
        finishReason: 'stop',
      },
    ]);
    expect(JSON.stringify(t.entries)).not.toContain('秘密');
  });

  it('关闭：中止正在写的（模型调用记成 aborted，描述不改），排着的丢掉，之后不再接新的', async () => {
    const model = captionModel((call) => waitForAbort(call));
    const t = setup(model);
    const { id, store } = await t.conversation();
    const urls = [await t.save(png(34)), await t.save(png(35)), await t.save(png(36))];
    t.captioner.request(
      urls.map((url) => ({ url, kind: 'image' as const })),
      { conversationId: id, store },
    );
    await until(() => model.doStreamCalls.length === 2);
    await t.captioner.close();
    expect(await t.captioner.wait(urls)).toBe('settled');
    expect(model.doStreamCalls).toHaveLength(2);
    expect((await store.calls()).map((call) => call.outcome)).toEqual(['aborted', 'aborted']);
    for (const url of urls) expect(await t.captionOf(url)).toBeUndefined();
    expect(t.logs('caption.end').map((entry) => entry.fields.outcome)).toEqual([
      'aborted',
      'aborted',
    ]);
    expect(t.captioner.request([{ url: urls[0]!, kind: 'image' }], { store })).toBe(0);
  });
});

describe('离开队列时通知（onSettled）', () => {
  it('每张图离开队列时通知一次，带着地址：写好、失败、读不了，开关关了没写、读不到文件、存着的已经写好没写的都算；通知时已经不算排着', async () => {
    const photo = png(40);
    const rejected = png(41);
    const done = png(42);
    const open = gate();
    const model = captionModel(async (call) => {
      const sent = imageIn(call);
      if (sent === base64(photo.data)) return httpError(500, { retryable: false });
      if (sent === base64(rejected.data)) return httpError(400, { retryable: false });
      await open.wait();
      return answer('一只猫');
    });
    const settled: Array<{ url: string; queued: boolean | undefined }> = [];
    const t = setup(model, {
      onSettled: (url) => {
        // 通知是同步的：此刻看队列
        void t.captioner
          .lookup([url])
          .then((found) => settled.push({ url, queued: found.get(url)?.queued }));
      },
    });
    const { id, store, conversation } = await t.conversation();
    const want = async (file: NewFile) => {
      const message = await conversation.append({ author: alice, files: [file] });
      const [url] = urlsOf(message);
      await t.captioner.wait([url!]);
      return url!;
    };

    const failedUrl = await want(photo);
    const rejectedUrl = await want(rejected);
    open.open();
    const doneUrl = await want(done);
    // 写好了的又发了一次：排进去，开始写时看到存着的，不写就离开
    await want(done);
    // 文件存储里读不到
    const elsewhere = await createMemoryFileStore().save(png(43));
    t.captioner.request([{ url: elsewhere, kind: 'image' }], { conversationId: id, store });
    await t.captioner.wait([elsewhere]);
    await until(() => settled.length === 5);
    expect(settled).toEqual([
      { url: failedUrl, queued: false },
      { url: rejectedUrl, queued: false },
      { url: doneUrl, queued: false },
      { url: doneUrl, queued: false },
      { url: elsewhere, queued: false },
    ]);
    expect(model.doStreamCalls).toHaveLength(4);

    // 排着的时候开关关了：不写，离开时照样通知
    const blocked = gate();
    const slow = captionModel(async () => {
      await blocked.wait();
      return answer('慢');
    });
    const urls: string[] = [];
    const s = setup(slow, { onSettled: (url) => urls.push(url) });
    const c = await s.conversation();
    const queued = [png(44), png(45), png(46)];
    const sent: string[] = [];
    for (const file of queued) {
      sent.push(...urlsOf(await c.conversation.append({ author: alice, files: [file] })));
    }
    await until(() => slow.doStreamCalls.length === 2);
    s.switches.enabled = false;
    blocked.open();
    await s.captioner.wait(sent);
    expect(urls.sort()).toEqual([...sent].sort());
    expect(slow.doStreamCalls).toHaveLength(2);
    expect(await s.captionOf(sent[2]!)).toBeUndefined();
  });

  it('通知出错只记一行 error，描述照常存下；关闭时丢掉的、被中止的不通知', async () => {
    const t = setup(captionModel(), {
      onSettled: () => {
        throw new Error('面板那边坏了');
      },
    });
    const { id, conversation } = await t.conversation();
    const message = await conversation.append({ author: alice, files: [png(47)] });
    const [url] = urlsOf(message);
    await t.captioner.wait([url!]);
    expect(await t.captionOf(url!)).toMatchObject({ status: 'done', text: '一张测试图' });
    expect(t.logs('caption.notify_failed')).toEqual([
      {
        level: 'error',
        msg: 'caption.notify_failed',
        fields: {
          conversationId: id,
          image: contentHashOf(url!)!.slice(0, 8),
          error: { type: 'Error', message: '面板那边坏了', cause: undefined },
        },
      },
    ]);

    const model = captionModel((call) => waitForAbort(call));
    const urls: string[] = [];
    const s = setup(model, { onSettled: (settled) => urls.push(settled) });
    const c = await s.conversation();
    const files = [await s.save(png(48)), await s.save(png(49)), await s.save(png(50))];
    s.captioner.request(
      files.map((file) => ({ url: file, kind: 'image' as const })),
      { conversationId: c.id, store: c.store },
    );
    await until(() => model.doStreamCalls.length === 2);
    await s.captioner.close();
    expect(urls).toEqual([]);
  });
});
