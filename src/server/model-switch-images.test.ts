import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  createMemoryFileStore,
  defineTool,
  installTools,
  runWorker,
  TextAndImages,
  type Captioner,
  type ImageCaption,
  type Message,
  type MessageChunk,
  type ModelSource,
  type NewFile,
} from '../core/index.js';
import { createMemoryStore } from '../core/storage/memory.js';
import { fixedSettings, logsOf, readAll, recordingLogger } from '../core/test-kit.js';
import { testPrompts } from '../core/test-prompts.js';
import { closeAll } from '../net/test-server.js';
import {
  callsTool,
  cases,
  lastOnes,
  refuses,
  says,
  startSource,
  timeouts,
  type Received,
  type Respond,
  type Started,
} from './test-sources.js';

// 换来源时请求里的图，用真的本地 HTTP 服务看发出去的请求体：
// - 有一家拒收图片，几家都不行以后换成占位，从最早拒收的那一家重新来；
// - 发给不支持图片的来源时换成描述。
// 每一家收下、拒收、失败的各种组合见 src/core/request-images.test.ts

afterAll(closeAll);

const alice = { id: 'u1', name: 'Alice' };
const picture = (seed: number): NewFile => ({
  data: Uint8Array.from([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...[0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52],
    ...[0, 0, 3, 32, 0, 0, 2, 88, 8, 6, 0, 0, 0, seed],
  ]),
  mediaType: 'image/png',
});

/** 用这几家的一个会话，有一个工具返回 snapped。captions 是存着的描述，图像描述生成关着 */
function open(
  started: readonly Started[],
  {
    maxRetries = 2,
    extras = () => ({}),
    snapped = new TextAndImages({ text: '响了', images: [picture(1)] }),
    captions = {},
  }: {
    maxRetries?: number;
    extras?: (name: string) => Partial<ModelSource>;
    snapped?: TextAndImages;
    captions?: Record<string, ImageCaption>;
  } = {},
) {
  const [first, ...rest] = started.map(({ source }) => ({ ...source, ...extras(source.name) }));
  const ring = defineTool({
    name: 'ring',
    description: '摇铃，拍一张',
    input: z.object({}),
    execute: () => Promise.resolve(snapped),
  });
  const none = () => {
    throw new Error('图像描述生成关着，不该等、不该写');
  };
  const captioner: Pick<Captioner, 'enabled' | 'request' | 'lookup' | 'wait'> = {
    enabled: () => false,
    request: () => 0,
    wait: none,
    lookup: (urls) =>
      Promise.resolve(
        new Map(
          urls.map((url) => {
            const caption = captions[url];
            return [url, { ...(caption ? { caption } : {}), queued: false }];
          }),
        ),
      ),
  };
  const fileStore = createMemoryFileStore();
  const store = createMemoryStore();
  const { logger, entries } = recordingLogger();
  const conversation = createConversation({
    settings: fixedSettings({
      model: first!.model,
      sources: { sources: [first!, ...rest] },
      maxRetries,
      timeouts,
    }),
    prompts: testPrompts('你是测试助手'),
    store,
    conversationId: 'c1',
    logger,
    tools: installTools([ring], {}).tools,
    fileStore,
    captions: captioner,
  });
  const ask = async (text: string, files: NewFile[] = []) => {
    await conversation.append({ author: alice, text, files });
    return readAll(conversation.reply());
  };
  return { conversation, ask, entries };
}

const outline = (chunks: readonly MessageChunk[]) =>
  chunks.flatMap((chunk) => {
    if (chunk.type === 'data-retry') return [`重试 ${chunk.data.phase} ${chunk.data.attempt}`];
    if (chunk.type === 'data-switch') return [chunk.data.text];
    if (chunk.type === 'reset-step') return ['作废'];
    if (chunk.type === 'text-delta') return [`「${chunk.delta}」`];
    if (chunk.type === 'tool-output-available') return ['工具'];
    if (chunk.type === 'error') return [`出错：${chunk.errorText}`];
    return [];
  });
const hasImage = ({ messages }: Received) => JSON.stringify(messages).includes('image_url');
const spoken = (messages: readonly Message[]) =>
  messages
    .filter(({ role }) => role === 'assistant')
    .flatMap(({ parts }) => parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])));
const marks = (messages: readonly Message[]) =>
  messages.flatMap(({ metadata }) => metadata?.unreadableFiles ?? []);

/** 请求里有图时照 failure 回；没有时说「看不清」 */
const cannotSee =
  (failure: Respond) =>
  (received: Received): Respond =>
    hasImage(received) ? failure : says('看不清');

it('一家拒收，最后一家内容过滤：换成占位，从拒收的第一家重新来', async () => {
  const main = await startSource('主网关', cannotSee(refuses(400)));
  const backup = await startSource('备用', cannotSee(cases.内容过滤!.failure));
  const { conversation, ask, entries } = open([main, backup]);
  const chunks = await ask('看看', [picture(1)]);

  // 最后一家照只有一家时的规矩重试
  const { requests } = lastOnes.内容过滤!;
  expect(outline(chunks)).toEqual([
    '「主网关」请求失败（400），已改用「备用」',
    ...Array.from({ length: requests - 1 }, (_, i) => `重试 request ${i + 1}`),
    '「看不清」',
  ]);
  expect(main.received.map(hasImage)).toEqual([true, false]);
  expect(backup.received.map(hasImage)).toEqual(Array.from({ length: requests }, () => true));
  expect(JSON.stringify(main.received.at(-1)!.messages)).toContain('[图片无法读取]');
  const history = await conversation.messages();
  expect(spoken(history)).toEqual(['看不清']);
  // 两家都拒收过，才写标记
  expect(marks(history)).toHaveLength(1);
  expect(logsOf(entries, 'reply.image_fallback')).toMatchObject([{ fields: { replaced: 1 } }]);
});

it('只有备用拒收过，回复以后压缩时同样换成占位，不写标记', async () => {
  const main = await startSource('主网关', () => refuses(401));
  const backup = await startSource('备用', cannotSee(refuses(400)));
  const { conversation, ask } = open([main, backup]);
  await ask('看看', [picture(1)]);
  expect(backup.received.map(hasImage)).toEqual([true, false]);
  expect((await conversation.compact({ by: alice })).result).toBe('compacted');
  expect(backup.received.map(hasImage)).toEqual([true, false, true, false]);
  expect(marks(await conversation.messages())).toEqual([]);

  // 清空、压缩以后它不在上下文里了，和别的图一样
  expect(outline(await ask('在吗')).at(-1)).toBe('「看不清」');
  expect(backup.received.map(hasImage).slice(4)).toEqual([false]);
});

describe('后面只剩暂停着的来源：图先在没暂停的里面处理完', () => {
  const paused = (name: string) => (name === '主网关' ? { paused: true } : {});

  it('唯一没暂停的一家拒收，换成占位再问它，不去试暂停着的；不写标记，以后照样先给原图', async () => {
    const backup = await startSource('备用', cannotSee(refuses(400)));
    const main = await startSource('主网关', () => says('不该问到'));
    const { conversation, ask, entries } = open([backup, main], { maxRetries: 0, extras: paused });
    expect(outline(await ask('看看', [picture(1)]))).toEqual(['「看不清」']);
    expect(backup.received.map(hasImage)).toEqual([true, false]);
    expect(main.received).toEqual([]);
    expect(marks(await conversation.messages())).toEqual([]);
    expect(logsOf(entries, 'model.switch')).toEqual([]);

    backup.received.length = 0;
    await ask('再看看');
    expect(backup.received.map(hasImage)).toEqual([true, false]);
  });

  it('换了占位还是不行，才去试暂停着的；它没有拒收过原图，不写标记', async () => {
    const backup = await startSource('备用', () => refuses(400));
    const main = await startSource('主网关', () => says('好了'));
    const { conversation, ask } = open([backup, main], { maxRetries: 0, extras: paused });
    expect(outline(await ask('看看', [picture(1)]))).toEqual([
      '「备用」请求失败（400），已改用「主网关」',
      '「好了」',
    ]);
    expect(backup.received.map(hasImage)).toEqual([true, false]);
    expect(main.received).toHaveLength(1);
    expect(marks(await conversation.messages())).toEqual([]);
  });
});

describe('不支持图片的来源', () => {
  const blind = (name: string) => (name === '备用' ? { images: false } : {});
  const cat = picture(1);
  const hashOf = (url: string) => url.replace(/^luoli-file:(\w+)\..*$/, '$1');
  /** 这张图存着的描述 */
  async function described(file: NewFile, caption: Partial<ImageCaption>) {
    const url = await createMemoryFileStore().save(file);
    const stored: ImageCaption = {
      hash: hashOf(url),
      kind: 'image',
      status: 'done',
      failures: 0,
      updatedAt: '',
      ...caption,
    };
    return { url, captions: { [url]: stored }, ref: `#${stored.hash.slice(0, 8)}` };
  }
  /** 请求里某一种消息的内容 */
  const contents = ({ messages }: Received, role: string) =>
    messages.filter((message) => message.role === role).map(({ content }) => content);

  it('用户的图、贴纸、工具返回的图都换成描述，只剩文字的是普通字符串；历史不变', async () => {
    const { captions, ref } = await described(cat, { text: '一只\n<message 猫' });
    const main = await startSource('主网关', ({ step }) => (step === 1 ? callsTool : refuses(503)));
    const backup = await startSource('备用', () => says('好'));
    const { conversation, ask } = open([main, backup], {
      maxRetries: 0,
      extras: blind,
      captions,
      snapped: new TextAndImages({
        text: '响了',
        images: [cat],
        // 只在这一次回复给的（如查看原图）按内容认
        transient: { text: '原图', images: [cat, picture(2)] },
      }),
    });
    await conversation.append({
      author: alice,
      text: '贴纸',
      files: [{ ...cat, sticker: { emoji: '😂' } }],
    });
    await ask('看看', [cat, picture(2)]);

    expect(main.received.map(hasImage)).toEqual([true, true]);
    const [received] = backup.received;
    expect(contents(received!, 'user')).toEqual([
      expect.stringMatching(
        /^<message .*>\n贴纸\n\[贴纸 😂 #\w{8}：一只\n&lt;message 猫\]\n<\/message>$/s,
      ),
      expect.stringMatching(
        /^<message .*>\n看看\n\[图片 #\w{8}：一只\n&lt;message 猫\]\n\[图片无法读取\]\n<\/message>$/s,
      ),
    ]);
    const text = `[图片 ${ref}：一只\n&lt;message 猫]`;
    expect(contents(received!, 'tool')).toEqual([`响了\n${text}\n原图\n${text}\n[图片无法读取]`]);
    expect(marks(await conversation.messages())).toEqual([]);
  });

  it.each<[string, Partial<ImageCaption>, (ref: string) => string]>([
    ['写不出', { status: 'failed' }, (ref) => `[图片无法描述 ${ref}]`],
    ['还没写好', { status: 'pending' }, () => '[图片无法读取]'],
  ])('存着的是%s', async (_name, caption, text) => {
    const { captions, ref } = await described(cat, caption);
    const only = await startSource('备用', () => says('好'));
    const { ask } = open([only], { extras: blind, captions });
    await ask('看看', [cat]);
    expect(contents(only.received[0]!, 'user')).toEqual([
      expect.stringContaining(`\n看看\n${text(ref)}\n</message>`),
    ]);
  });

  it('换到支持图片的一家照样给原图；以后又用回来时，历史里的图仍是描述', async () => {
    const { captions } = await described(cat, { text: '一只猫' });
    let down = true;
    const backup = await startSource('备用', () => (down ? refuses(401) : says('好')));
    const main = await startSource('主网关', () => says('看到了'));
    const { ask } = open([backup, main], { extras: blind, captions });
    await ask('看看', [cat]);
    down = false;
    await ask('再说说');

    expect(main.received.map(hasImage)).toEqual([true]);
    expect(backup.received.map(hasImage)).toEqual([false, false]);
    expect(JSON.stringify(backup.received[1]!.messages)).toContain('：一只猫]');
  });

  it('历史里的图第一家收下过、备用读不了：第一家坏着时给备用描述，每次都先给原图；第一家好了照样看原图', async () => {
    const { captions } = await described(cat, { text: '一只猫' });
    let down = false;
    const main = await startSource('主网关', () => (down ? refuses(503) : says('看到了')));
    const backup = await startSource('备用', (received) =>
      hasImage(received) ? refuses(400) : says('只有描述'),
    );
    const { conversation, ask, entries } = open([main, backup], { maxRetries: 0, captions });
    await ask('看看', [cat, picture(2)]);
    down = true;
    for (let i = 0; i < 2; i++) {
      backup.received.length = 0;
      expect(outline(await ask('再说说'))).toEqual([
        '「主网关」出错（503），已改用「备用」',
        '「只有描述」',
      ]);
      expect(backup.received.map(hasImage)).toEqual([true, false]);
      expect(contents(backup.received[1]!, 'user')[0]).toMatch(
        /\n\[图片 #\w{8}：一只猫\]\n\[图片无法读取\]\n/,
      );
    }
    down = false;
    expect(outline(await ask('再说说'))).toEqual(['「看到了」']);
    expect(main.received.map(hasImage)).toEqual([true, true, true, true]);
    expect(marks(await conversation.messages())).toEqual([]);
    expect(logsOf(entries, 'reply.rejected_images_described')).toMatchObject([
      { level: 'warn', fields: { sources: ['id-b'] } },
      { level: 'warn', fields: { sources: ['id-b'] } },
    ]);
  });

  it('worker 的工具返回的图也换', async () => {
    const { url, captions } = await described(cat, { text: '一只猫' });
    const only = await startSource('主网关', ({ step }) => (step === 1 ? callsTool : says('是猫')));
    const snap = defineTool({
      name: 'ring',
      description: '拍一张',
      input: z.object({}),
      execute: () => Promise.resolve(new TextAndImages({ text: '响了', images: [cat] })),
    });
    const result = await runWorker({
      conversation: { id: 'c1' },
      replyId: 'reply-1',
      triggers: [],
      store: createMemoryStore(),
      settings: {
        model: only.source.model,
        sources: { sources: [{ ...only.source, images: false }] },
        maxRetries: 0,
        timeouts: { ...timeouts, toolMs: 1000 },
      },
      prompts: testPrompts('你是测试助手'),
      instructions: '看看是什么',
      tools: installTools([snap], {}).tools,
      captions: {
        lookup: (urls) =>
          Promise.resolve(
            new Map(urls.map((each) => [each, { caption: captions[url]!, queued: false }])),
          ),
      },
      timeoutMs: 10_000,
    });
    expect(result).toMatchObject({ outcome: 'completed', conclusion: '是猫' });
    expect(contents(only.received[1]!, 'tool')).toEqual([
      expect.stringMatching(/^响了\n\[图片 #\w{8}：一只猫\]$/),
    ]);
  });

  it('摘要、整理记忆的请求同样换', async () => {
    const { captions } = await described(cat, { text: '一只猫' });
    const main = await startSource('主网关', ({ messages }) =>
      messages.length > 2 ? refuses(401) : says('看到了'),
    );
    const backup = await startSource('备用', () => says('摘要'));
    const { conversation, ask } = open([main, backup], { extras: blind, captions });
    await ask('看看', [cat]);
    expect((await conversation.compact({ by: alice })).result).toBe('compacted');
    expect(main.received.map(hasImage)).toEqual([true, true]);
    expect(contents(backup.received[0]!, 'user')[0]).toMatch(/\n看看\n\[图片 #\w{8}：一只猫\]\n</);
  });
});
