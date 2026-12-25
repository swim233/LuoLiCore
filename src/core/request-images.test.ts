import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  defineTool,
  installTools,
  runWorker,
  TextAndImages,
  type ModelSource,
  type NewFile,
} from './index.js';
import { createUndecidedImages } from './request-images.js';
import { createMemoryStore } from './storage/memory.js';
import {
  answer,
  calls,
  contentFiltered,
  finish,
  fixedSettings,
  httpError,
  logsOf,
  readAll,
  recordingLogger,
  toolCall,
  until,
  usage,
  type CallOptions,
  type StreamPart,
} from './test-kit.js';
import { testPrompts } from './test-prompts.js';

// 可疑的图什么时候换成占位、什么时候写标记：每一家来源是收下、拒收、内容过滤、别的失败、不支持图片的一种，全部组合各走一遍（三家时
// 不走不支持图片的，太多），用户发的图和工具返回的图都走，再接着回复一次。各种失败的回法见
// src/server/model-switch-images.test.ts

/** 一家来源碰到带着图的历史时怎么回；不支持图片的收到的是文字 */
const kinds = {
  收下: { images: true },
  // 有图时拒收，换成占位以后答得出来
  拒收: { images: true, refuses: () => httpError(400) },
  内容过滤: { images: true, refuses: () => contentFiltered() },
  // 有没有图都失败
  失败: { images: true, fails: true },
  不看图: { images: false },
  '不看图，失败': { images: false, fails: true },
  // 换成占位以后照样拒收：拒的不是图
  总是拒收: { images: true, refuses: () => httpError(400), always: true },
  总是内容过滤: { images: true, refuses: () => contentFiltered(), always: true },
} satisfies Record<string, KindRule>;
type KindRule = { images: boolean; refuses?: () => Error; always?: boolean; fails?: boolean };
type Kind = keyof typeof kinds;
const kindOf = (kind: Kind): KindRule => kinds[kind];

const image: NewFile = {
  data: Uint8Array.from([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...[0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52],
    ...[0, 0, 3, 32, 0, 0, 2, 88, 8, 6, 0, 0, 0],
  ]),
  mediaType: 'image/png',
};
const hasImage = ({ prompt }: CallOptions) =>
  prompt.some(
    (message) =>
      typeof message.content !== 'string' &&
      message.content.some(
        (part) =>
          part.type === 'file' ||
          (part.type === 'tool-result' &&
            part.output.type === 'content' &&
            part.output.value.some((item) => item.type === 'file')),
      ),
  );

const snapTool = (images: NewFile[]) =>
  defineTool({
    name: 'snap',
    description: '截图',
    input: z.object({}),
    execute: () => Promise.resolve(new TextAndImages({ text: '截图', images })),
  });

/** 用这几家回复两次，第 1 次之前（工具返回的图时是第 1 步里）来了一张图。记下每次请求发给第几家、带没带原图 */
async function twoReplies(list: readonly Kind[], place: '用户的图' | '工具的图') {
  let seen: string[] = [];
  const sources = list.map((kind, at): ModelSource => {
    const { images, refuses, always, fails } = kindOf(kind);
    const model = new MockLanguageModelV4({
      modelId: `model-${at}`,
      doStream: async (request) => {
        // 工具的图：第 1 步还没有图，都答得出来
        if (place === '工具的图' && !request.prompt.some(({ role }) => role === 'tool')) {
          return { stream: simulateReadableStream({ chunks: calls(toolCall('snap')) }) };
        }
        const original = hasImage(request);
        seen.push(`${at}${original ? ' 原图' : ''}`);
        if (!original) expect(JSON.stringify(request.prompt)).toContain('[图片无法读取]');
        if (fails) throw httpError(503);
        if (refuses && (original || always)) throw refuses();
        return { stream: simulateReadableStream({ chunks: answer('好') }) };
      },
    });
    return { id: `s${at}`, name: `来源${at}`, model, images };
  });
  const { logger, entries } = recordingLogger();
  const store = createMemoryStore();
  const conversation = createConversation({
    settings: fixedSettings({
      model: sources[0]!.model as MockLanguageModelV4,
      sources: { sources: sources as [ModelSource, ...ModelSource[]] },
      maxRetries: 0,
    }),
    prompts: testPrompts('你是测试助手'),
    store,
    conversationId: 'c1',
    logger,
    tools: installTools([snapTool([image])], {}).tools,
  });
  const reply = async (files: NewFile[]) => {
    seen = [];
    await conversation.append({ author: { id: 'u1', name: 'Alice' }, text: '看看', files });
    const chunks = await readAll(conversation.reply());
    return { requests: seen, ok: !chunks.some((chunk) => chunk.type === 'error') };
  };
  const first = await reply(place === '用户的图' ? [image] : []);
  const marks = (await conversation.messages()).flatMap(
    ({ metadata }) => metadata?.unreadableFiles ?? [],
  );
  const second = await reply([]);
  await conversation.close();
  return { first, second, marked: marks.length, entries };
}

/** 照规矩该是什么样：先照先后带着原图问；都没成、没有一家收下、有一家拒收过，换成占位，从最早拒收的那一家起再问一遍 */
function expected(list: readonly Kind[], place: '用户的图' | '工具的图') {
  const pass = (original: boolean, from = 0) => {
    const requests: string[] = [];
    // 换了占位以后仍拒收的
    const still: number[] = [];
    for (const [at, kind] of list.entries()) {
      if (at < from) continue;
      const { images, refuses, always, fails } = kindOf(kind);
      const sees = original && images;
      requests.push(`${at}${sees ? ' 原图' : ''}`);
      if (!fails && !(refuses && (sees || always))) return { requests, ok: true, still };
      if (always && !original) still.push(at);
    }
    return { requests, ok: false, still };
  };
  const plain = ({ requests, ok }: { requests: string[]; ok: boolean }) => ({ requests, ok });
  const first = pass(true);
  const refused = list.findIndex((kind) => kindOf(kind).refuses);
  if (first.ok || refused === -1) return { first: plain(first), second: plain(first), marked: 0 };
  const again = pass(false, refused);
  const both = { requests: [...first.requests, ...again.requests], ok: again.ok };
  // 支持图片的每一家都拒收过才写标记，写了以后的回复直接用占位；没写的以后仍可疑，再走一遍。换了占位仍拒收的不算拒收过；有
  // 几家、只有一家支持图片时，它因为内容过滤拒收的不写
  const seeing = list.flatMap((kind, at) => (kindOf(kind).images ? [{ kind, at }] : []));
  // 只有一家时，直接拒收了工具的图就写，不管换了以后答没答出来（ADR-0006）
  const alone = list.length === 1 && place === '工具的图' && !list[0]!.endsWith('内容过滤');
  const marked =
    alone ||
    (again.ok &&
      seeing.every(({ kind, at }) => kindOf(kind).refuses && !again.still.includes(at)) &&
      !(list.length > 1 && seeing.length === 1 && seeing[0]!.kind.endsWith('内容过滤')));
  // 只有一家时，工具的图不记在内存里，下一次不可疑了
  const open = list.length > 1 || place === '用户的图' ? both : plain(first);
  return { first: both, second: marked ? plain(pass(false)) : open, marked: marked ? 1 : 0 };
}

const names = Object.keys(kinds) as Kind[];
const combinations = (length: number, of: readonly Kind[]): Kind[][] =>
  length === 0
    ? [[]]
    : combinations(length - 1, of).flatMap((list) => of.map((name) => [...list, name]));

describe.each(['用户的图', '工具的图'] as const)('%s', (place) => {
  it.each([1, 2, 3])('%i 家来源，每一种组合', async (length) => {
    for (const list of combinations(length, length < 3 ? names : names.slice(0, 4))) {
      const { first, second, marked } = await twoReplies(list, place);
      expect({ first, second, marked }, list.join('、')).toEqual(expected(list, place));
    }
  });

  it('换占位时记一行日志，回复结束那行写明换过、写了几个标记', async () => {
    const { entries } = await twoReplies(['拒收', '内容过滤'], place);
    const tool = place === '工具的图';
    const [replaced] = logsOf(entries, tool ? 'reply.tool_image_fallback' : 'reply.image_fallback');
    expect(replaced!.fields).toMatchObject({
      replaced: 1,
      urls: [expect.stringMatching(/^luoli-file:/)],
      error: { statusCode: 400 },
    });
    const [ended] = logsOf(entries, 'reply.end');
    expect(ended!.fields).toMatchObject(
      tool ? { toolImageFallback: true } : { imageFallback: true, markedUnreadable: 1 },
    );
  });
});

it.each(['用户的图', '工具的图'] as const)(
  '%s：只剩一家支持图片时，它拒收就写标记，和只有它一家时一样',
  async (place) => {
    const alone = await twoReplies(['拒收'], place);
    const both = await twoReplies(['拒收', '不看图，失败'], place);
    expect([alone.marked, both.marked]).toEqual([1, 1]);
    expect(alone.first.requests).toEqual(['0 原图', '0']);
    expect(both.first.requests).toEqual(['0 原图', '1', '0']);
    expect([alone.second.requests, both.second.requests]).toEqual([['0'], ['0']]);
  },
);

/** 几家来源的一个会话，每次请求记成「哪一家 原图」。名单能中途换 */
function openWith(
  sources: () => [ModelSource, ...ModelSource[]],
  segments: { compressTokens?: number; keepMessages?: number } = {},
  /** 工具 snap 每次返回的图 */
  images: NewFile[] = [],
) {
  const store = createMemoryStore();
  const { logger, entries } = recordingLogger();
  const conversation = createConversation({
    settings: () =>
      fixedSettings({
        model: sources()[0].model as MockLanguageModelV4,
        sources: { sources: sources() },
        maxRetries: 0,
        segments,
      })(),
    prompts: testPrompts('你是测试助手'),
    store,
    conversationId: 'c1',
    logger,
    tools: installTools([snapTool(images)], {}).tools,
  });
  const say = (files: NewFile[] = [], minutesAgo = 0) =>
    conversation.append({
      author: { id: 'u1', name: 'Alice' },
      text: '看看',
      files,
      createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    });
  /** 说一句、回复一次，给出出错的说明 */
  const reply = async (files: NewFile[] = [], minutesAgo = 0) => {
    await say(files, minutesAgo);
    const chunks = await readAll(conversation.reply());
    return chunks.flatMap((chunk) => (chunk.type === 'error' ? [chunk.errorText] : []));
  };
  return { conversation, store, entries, say, reply };
}
/** 一家来源。fails 看这次请求带没带原图；says 给出说什么，不给时说一句「好」 */
function sourceOf(
  id: string,
  seen: string[],
  fails: (original: boolean, request: CallOptions) => Error | undefined,
  says?: (request: CallOptions) => StreamPart[] | undefined,
) {
  const model = new MockLanguageModelV4({
    modelId: id,
    doStream: async (request) => {
      const original = hasImage(request);
      seen.push(`${id}${original ? ' 原图' : ''}`);
      const error = fails(original, request);
      if (error) throw error;
      const chunks = says?.(request) ?? answer('好', usage({ input: 200, output: 1 }));
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
  return { id, name: id, model };
}
const refusesImage = (original: boolean) => (original ? httpError(400) : undefined);

it.each([
  ['一直坏着：之后每次回复都说得出来', true],
  ['压缩时好了、收下了，后来又坏了：收下过的不再可疑，照历史里的图办', false],
])('备用拒收一张图，自动压缩以后它还在留下的几条里，第一家%s', async (_name, stillDown) => {
  const seen: string[] = [];
  /** 第一家接着还要坏几次 */
  let failures = Infinity;
  const sources: [ModelSource, ModelSource] = [
    sourceOf('a', seen, () => (failures-- > 0 ? httpError(503) : undefined)),
    sourceOf('b', seen, refusesImage),
  ];
  const segments = { compressTokens: 1000, keepMessages: 4 };
  const { conversation, store, entries, reply } = openWith(() => sources, segments);
  await reply([], 40);
  await reply([image], 20);
  segments.compressTokens = 100;
  // 第三次回复时仍坏着
  if (!stillDown) failures = 1;
  await reply([], 10);
  await until(async () => (await store.currentSegment()).startReason === 'compress');
  segments.compressTokens = 1000;
  failures = Infinity;
  entries.length = 0;
  for (let i = 0; i < 2; i++) {
    seen.length = 0;
    expect(await reply()).toEqual([]);
    expect(seen).toEqual(['a 原图', 'b 原图', 'b']);
  }
  expect(logsOf(entries, 'reply.image_fallback')).toHaveLength(stillDown ? 2 : 0);
  expect(logsOf(entries, 'reply.rejected_images_described')).toHaveLength(stillDown ? 0 : 2);
  expect(
    (await conversation.messages()).flatMap(({ metadata }) => metadata?.unreadableFiles ?? []),
  ).toEqual([]);
});

it.each(['用户又发了一次', '工具又返回了一次'] as const)(
  '有一家收下过的图，%s：不算可疑，不标记；两家都拒收时都不给原图再试一遍，仍失败就照旧报错',
  async (again) => {
    const seen: string[] = [];
    const byTool = again === '工具又返回了一次';
    let refusing = false;
    const afterTool = ({ prompt }: CallOptions) => prompt.at(-1)!.role === 'tool';
    const made = (id: string) =>
      sourceOf(
        id,
        seen,
        (_original, request) =>
          refusing && (!byTool || afterTool(request)) ? httpError(400) : undefined,
        (request) =>
          refusing && byTool && !afterTool(request) ? calls(toolCall('snap')) : undefined,
      );
    const both: [ModelSource, ModelSource] = [made('a'), made('b')];
    const { reply, conversation, entries } = openWith(() => both, {}, [image]);
    await reply([image]);
    refusing = true;
    for (const files of [byTool ? [] : [image], []]) {
      seen.length = 0;
      expect(await reply(files)).toEqual([expect.stringMatching(/^a：.*400.*；b：.*400/)]);
      expect(seen.slice(byTool ? -4 : 0)).toEqual(['a 原图', 'b 原图', 'a', 'b']);
    }
    expect(entries.filter(({ msg }) => msg.endsWith('image_fallback'))).toEqual([]);
    const messages = await conversation.messages();
    expect(messages.flatMap(({ metadata }) => metadata?.unreadableFiles ?? [])).toEqual([]);
    refusing = false;
    seen.length = 0;
    expect(await reply()).toEqual([]);
    expect(seen).toEqual(['a 原图']);
  },
);

it('带着占位答成过一步的，后面的步因为别的又拒收：它拒收过原图仍算数', async () => {
  const seen: string[] = [];
  const afterTool = ({ prompt }: CallOptions) => prompt.at(-1)!.role === 'tool';
  const { reply, conversation } = openWith(
    () => [
      sourceOf(
        'a',
        seen,
        (original, request) => (original || afterTool(request) ? httpError(400) : undefined),
        () => calls(toolCall('snap')),
      ),
      sourceOf('b', seen, refusesImage),
    ],
    {},
    [],
  );
  expect(await reply([image])).toEqual([]);
  expect(seen).toEqual(['a 原图', 'b 原图', 'a', 'a', 'b']);
  expect((await conversation.messages())[0]!.metadata!.unreadableFiles).toHaveLength(1);
});

describe('历史里的图，别家以前收下过', () => {
  /** 第一家收下了一张图，之后每次都照 fails 失败；备用照 refuses */
  async function afterAccepted(
    fails: () => Error | undefined,
    refuses: (original: boolean) => Error | undefined,
  ) {
    const seen: string[] = [];
    let down = false;
    const opened = openWith(() => [
      sourceOf('a', seen, () => (down ? fails() : undefined)),
      sourceOf('b', seen, refuses),
    ]);
    await opened.reply([image]);
    down = true;
    seen.length = 0;
    return { ...opened, seen };
  }

  it.each([
    { code: 'context_length_exceeded', message: 'Too many tokens' },
    { code: null, message: "This model's maximum context is 8192 tokens" },
    { type: 'invalid_request_error', message: 'Input exceeds the Context Length of the model' },
  ])('报错里写明是太长的不算（%o），不多试；新来的图也不换', async (error) => {
    const tooLong = () => httpError(400, { body: JSON.stringify({ error }) });
    const { conversation, reply, seen } = await afterAccepted(() => httpError(503), tooLong);
    for (const files of [[], [{ ...image, data: Uint8Array.from([...image.data, 1]) }]]) {
      seen.length = 0;
      expect(await reply(files)).toHaveLength(1);
      expect(seen).toEqual(['a 原图', 'b 原图']);
    }
    const messages = await conversation.messages();
    expect(messages.flatMap(({ metadata }) => metadata?.unreadableFiles ?? [])).toEqual([]);
  });

  it('内容过滤的不算：多半和图无关', async () => {
    const filters = (original: boolean) => (original ? contentFiltered() : undefined);
    const { reply, seen } = await afterAccepted(() => httpError(503), filters);
    expect(await reply()).toHaveLength(1);
    expect(seen).toEqual(['a 原图', 'b 原图']);
  });

  it('worker 里工具返回的图也这样', async () => {
    const seen: string[] = [];
    const sources: [ModelSource, ModelSource] = [
      // 前两步调工具，第 2 步带着图；第 3 步坏了
      sourceOf(
        'a',
        seen,
        () => (seen.length > 2 ? httpError(503) : undefined),
        () => calls(toolCall('snap')),
      ),
      sourceOf('b', seen, refusesImage),
    ];
    const result = await runWorker({
      conversation: { id: 'c1' },
      replyId: 'r1',
      triggers: [],
      store: createMemoryStore(),
      settings: {
        model: sources[0].model,
        sources: { sources },
        maxRetries: 0,
        timeouts: { firstChunkMs: 1000, chunkMs: 1000, toolMs: 1000 },
      },
      prompts: testPrompts('你是测试助手'),
      instructions: '看看',
      tools: installTools([snapTool([image])], {}).tools,
      timeoutMs: 60_000,
    });
    expect(result).toMatchObject({ outcome: 'completed', conclusion: '好' });
    expect(seen).toEqual(['a', 'a 原图', 'a 原图', 'b 原图', 'b']);
  });

  it('摘要、整理记忆不这样：照旧失败', async () => {
    const { conversation, seen } = await afterAccepted(() => httpError(503), refusesImage);
    await expect(conversation.compact({ by: { name: 'Alice' } })).rejects.toThrow('HTTP 400');
    expect(seen).toEqual(['a 原图', 'b 原图']);
  });

  it('又来了一张备用读不了的图：先只换新的这张，还不行才连历史里的一起', async () => {
    const { conversation, reply, seen, entries } = await afterAccepted(
      () => httpError(503),
      refusesImage,
    );
    expect(await reply([{ ...image, data: Uint8Array.from([...image.data, 1]) }])).toEqual([]);
    expect(seen).toEqual(['a 原图', 'b 原图', 'b 原图', 'b']);
    expect(logsOf(entries, 'reply.image_fallback')).toMatchObject([{ fields: { replaced: 1 } }]);
    const messages = await conversation.messages();
    expect(messages.flatMap(({ metadata }) => metadata?.unreadableFiles ?? [])).toEqual([]);
  });

  it('换了占位以后带着历史里的图答成过的那家，后来因为超过上限换掉、别家又失败：不算它读不了图', async () => {
    const seen: string[] = [];
    let ready = false;
    let refused = false;
    const { reply } = openWith(() => [
      {
        ...sourceOf(
          'a',
          seen,
          () => {
            if (!ready || refused) return undefined;
            refused = true;
            return httpError(400);
          },
          () =>
            ready
              ? [...toolCall('snap'), finish('tool-calls', usage({ input: 5000, output: 1 }))]
              : undefined,
        ),
        contextLimit: 1000,
      },
      sourceOf('b', seen, () => httpError(503)),
    ]);
    await reply([image]);
    ready = true;
    seen.length = 0;
    expect(await reply([{ ...image, data: Uint8Array.from([...image.data, 1]) }])).toHaveLength(1);
    expect(seen).toEqual(['a 原图', 'b 原图', 'a 原图', 'b 原图']);
  });

  it('两家都拒收时一起不给原图，每家至多一次：后一家后来超过上限跳过了，也不再从它重来', async () => {
    const seen: string[] = [];
    let down = false;
    const { reply } = openWith(() => [
      sourceOf('a', seen, () => (down ? httpError(503) : undefined)),
      sourceOf(
        'b',
        seen,
        (original, request) =>
          refusesImage(original) ??
          (request.prompt.at(-1)!.role === 'tool' ? httpError(503) : undefined),
        () => [...toolCall('snap'), finish('tool-calls', usage({ input: 5000, output: 1 }))],
      ),
      { ...sourceOf('c', seen, refusesImage), contextLimit: 1000 },
    ]);
    await reply([image]);
    down = true;
    seen.length = 0;
    expect(await reply()).toEqual([expect.stringMatching(/；c：上下文超过上限$/)]);
    expect(seen).toEqual(['a 原图', 'b 原图', 'c 原图', 'b', 'b']);
  });

  it('只有一家：写明是太长的照旧当作图的缘故，工具的图换成占位、写标记', async () => {
    const seen: string[] = [];
    const body = JSON.stringify({ error: { code: 'context_length_exceeded', message: 'x' } });
    const { conversation, reply } = openWith(
      () => [
        sourceOf(
          'a',
          seen,
          (original) => (original ? httpError(400, { body }) : undefined),
          () => (seen.length === 1 ? calls(toolCall('snap')) : undefined),
        ),
      ],
      {},
      [image],
    );
    expect(await reply()).toEqual([]);
    expect(seen).toEqual(['a', 'a 原图', 'a']);
    const messages = await conversation.messages();
    expect(messages.flatMap(({ metadata }) => metadata?.unreadableFiles ?? [])).toHaveLength(1);
  });

  it('只有一家：前面的步收下过的图，后面的步被拒收时照旧失败，不再试', async () => {
    const seen: string[] = [];
    const { reply } = openWith(
      () => [
        sourceOf(
          'a',
          seen,
          () => (seen.length > 2 ? httpError(400) : undefined),
          () => calls(toolCall('snap')),
        ),
      ],
      {},
      [image],
    );
    expect(await reply()).toEqual([expect.stringContaining('400')]);
    expect(seen).toEqual(['a', 'a 原图', 'a 原图']);
  });
});

it.each([
  ['以内容过滤结束的说不准：以后几家都拒收过就写标记', 'content-filter', 1],
  ['正常说完的算收下了', 'stop', 0],
] as const)('最后一家带着图答了，%s', async (_name, finishReason, marked) => {
  const seen: string[] = [];
  let refusing = false;
  const refuses = (original: boolean) => (refusing && original ? httpError(400) : undefined);
  const { conversation, reply } = openWith(() => [
    sourceOf('a', seen, (original) => (refusing ? refuses(original) : httpError(503))),
    sourceOf('b', seen, refuses, () => [
      ...answer('说到一半').slice(0, -1),
      finish(finishReason, usage({ input: 200, output: 1 })),
    ]),
  ]);
  expect(await reply([image])).toEqual([]);
  refusing = true;
  seen.length = 0;
  expect(await reply()).toEqual([]);
  expect(seen).toEqual(['a 原图', 'b 原图', 'a']);
  const messages = await conversation.messages();
  expect(messages.flatMap(({ metadata }) => metadata?.unreadableFiles ?? [])).toHaveLength(marked);
});

describe('还没有回复过的图，摘要先碰到', () => {
  it('几家来源：同样换成占位，不写标记，压缩做得成', async () => {
    const seen: string[] = [];
    const { conversation, entries, say } = openWith(() => [
      sourceOf('a', seen, () => httpError(503)),
      sourceOf('b', seen, refusesImage),
    ]);
    await say([image]);
    expect((await conversation.compact({ by: { name: 'Alice' } })).result).toBe('compacted');
    expect(seen).toEqual(['a 原图', 'b 原图', 'b']);
    expect((await conversation.messages())[0]!.metadata).not.toHaveProperty('unreadableFiles');
    expect(logsOf(entries, 'reply.image_fallback')[0]!.fields).toMatchObject({
      purpose: 'summary',
      replaced: 1,
    });
  });

  it('只有一家：照旧带着原图、不带标记，被拒收就失败，不换', async () => {
    const seen: string[] = [];
    const only = sourceOf('a', seen, refusesImage);
    const { conversation, say } = openWith(() => [only]);
    await say([image]);
    await expect(conversation.compact({ by: { name: 'Alice' } })).rejects.toThrow('HTTP 400');
    expect(seen).toEqual(['a 原图']);
    expect(JSON.stringify(only.model.doStreamCalls[0]!.prompt)).not.toContain('luoli');
  });
});

it('说不准的图，后来只剩一家、它收下了：以后被拒收时不再当作图的缘故', async () => {
  const seen: string[] = [];
  let refusing = false;
  const down = sourceOf('a', seen, () => httpError(503));
  const blurred = sourceOf('b', seen, refusesImage);
  const good = sourceOf('c', seen, () => (refusing ? httpError(400) : undefined));
  let list: [ModelSource, ...ModelSource[]] = [down, blurred];
  const { reply } = openWith(() => list);
  await reply([image]);
  expect(seen).toEqual(['a 原图', 'b 原图', 'b']);
  list = [good];
  seen.length = 0;
  await reply();
  refusing = true;
  expect(await reply()).toEqual([expect.stringContaining('400')]);
  expect(seen).toEqual(['c 原图', 'c 原图']);
});

describe('会话里记着的说不准的图', () => {
  const messages = (...ids: string[]) => ids.map((id) => ({ id }));
  const open = (messageId: string, url: string) => ({ messageId, url, result: 'open' as const });

  it('有一家收下、写了标记、不在上下文里了以后去掉；工具返回的记在回复那条下', () => {
    const images = createUndecidedImages();
    images.note('r1', [
      open('a', '1'),
      open('a', '2'),
      open('a', '3'),
      open('b', '1'),
      { url: '9', result: 'open' },
    ]);
    images.keep(messages('a', 'b', 'r1', 'c'));
    images.note('r2', [
      { messageId: 'a', url: '1', result: 'accepted' },
      { messageId: 'a', url: '2', result: 'unreadable' },
    ]);
    const kept = () =>
      ['a', 'b', 'r1'].flatMap((id) =>
        ['1', '2', '3', '9'].filter((url) => images.has(id, url)).map((url) => id + url),
      );
    expect(kept()).toEqual(['a3', 'b1', 'r19']);
    // b 移出了上下文，或者换段以后没有留下来
    images.keep(messages('a', 'r1', 'c', 'r2'));
    expect(kept()).toEqual(['a3', 'r19']);
    // 清空
    images.keep([]);
    images.keep(messages('a', 'r1'));
    expect(kept()).toEqual([]);
  });

  it('最多记 100 张，超过时去掉最早的', () => {
    const images = createUndecidedImages();
    images.note(
      'r1',
      Array.from({ length: 103 }, (_, at) => open('a', String(at))),
    );
    expect(['0', '2', '3', '102'].map((url) => images.has('a', url))).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });
});
