import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  defineTool,
  installTools,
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
  fixedSettings,
  httpError,
  readAll,
  toolCall,
  type CallOptions,
  type StreamPart,
} from './test-kit.js';
import { testPrompts } from './test-prompts.js';

// 可疑的图什么时候换成占位、什么时候写标记：来源是收下、拒收、内容过滤、别的失败、不支持图片的一种，只有一家时每一种都走一遍，两家
// 时走第一家失败或者拒收的几种，用户发的图和工具返回的图都走，再接着回复一次。各种失败的回法见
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
  return { first, second, marked: marks.length };
}

/** 照规矩该是什么样：先照先后带着原图问；都没成、没有一家收下、有一家拒收过，换成占位，从最早拒收的那一家起再问一遍 */
function expected(list: readonly Kind[], place: '用户的图' | '工具的图') {
  const pass = (original: boolean, from = 0) => {
    const requests: string[] = [];
    for (const [at, kind] of list.entries()) {
      if (at < from) continue;
      const { images, refuses, always, fails } = kindOf(kind);
      const sees = original && images;
      requests.push(`${at}${sees ? ' 原图' : ''}`);
      if (!fails && !(refuses && (sees || always))) return { requests, ok: true };
    }
    return { requests, ok: false };
  };
  const first = pass(true);
  const refused = list.findIndex((kind) => kindOf(kind).refuses);
  if (first.ok || refused === -1) return { first, second: first, marked: 0 };
  const again = pass(false, refused);
  const both = { requests: [...first.requests, ...again.requests], ok: again.ok };
  // 换了占位答得出来、每一家都拒收过才写标记，写了以后的回复直接用占位；没写的以后仍可疑，再走一遍。
  // 只有一家时，直接拒收了工具的图就写，不管换了以后答没答出来（ADR-0006）
  const alone = list.length === 1 && place === '工具的图' && !list[0]!.endsWith('内容过滤');
  const marked = alone || (again.ok && list.every((kind) => kindOf(kind).refuses));
  // 只有一家时，工具的图不记在内存里，下一次不可疑了
  const open = list.length > 1 || place === '用户的图' ? both : first;
  return { first: both, second: marked ? pass(false) : open, marked: marked ? 1 : 0 };
}

describe.each(['用户的图', '工具的图'] as const)('%s', (place) => {
  const check = async (list: readonly Kind[]) =>
    expect(await twoReplies(list, place), list.join('、')).toEqual(expected(list, place));

  it('1 家来源，每一种组合', async () => {
    for (const kind of Object.keys(kinds) as Kind[]) await check([kind]);
  });

  it('2 家来源', async () => {
    await check(['失败', '收下']);
    await check(['失败', '拒收']);
    await check(['失败', '不看图']);
    await check(['失败', '失败']);
    await check(['拒收', '收下']);
    await check(['拒收', '拒收']);
  });
});

/** 只有一家来源的一个会话。images 是工具 snap 每次返回的图 */
function openWith(source: ReturnType<typeof sourceOf>, images: NewFile[] = []) {
  const conversation = createConversation({
    settings: fixedSettings({
      model: source.model,
      sources: { sources: [source] },
      maxRetries: 0,
    }),
    prompts: testPrompts('你是测试助手'),
    store: createMemoryStore(),
    conversationId: 'c1',
    tools: installTools([snapTool(images)], {}).tools,
  });
  const say = (files: NewFile[] = []) =>
    conversation.append({ author: { id: 'u1', name: 'Alice' }, text: '看看', files });
  /** 说一句、回复一次，给出出错的说明 */
  const reply = async () => {
    await say();
    const chunks = await readAll(conversation.reply());
    return chunks.flatMap((chunk) => (chunk.type === 'error' ? [chunk.errorText] : []));
  };
  return { conversation, say, reply };
}
/** 来源 a，每次请求在 seen 里记成「a」或「a 原图」。fails 看这次请求带没带原图；says 给出说什么，不给时说一句「好」 */
function sourceOf(
  seen: string[],
  fails: (original: boolean) => Error | undefined,
  says?: () => StreamPart[] | undefined,
) {
  const model = new MockLanguageModelV4({
    modelId: 'a',
    doStream: async (request) => {
      const original = hasImage(request);
      seen.push(`a${original ? ' 原图' : ''}`);
      const error = fails(original);
      if (error) throw error;
      return { stream: simulateReadableStream({ chunks: says?.() ?? answer('好') }) };
    },
  });
  return { id: 'a', name: 'a', model };
}

describe('历史里的图，别家以前收下过', () => {
  it('只有一家：写明是太长的照旧当作图的缘故，工具的图换成占位、写标记', async () => {
    const seen: string[] = [];
    const body = JSON.stringify({ error: { code: 'context_length_exceeded', message: 'x' } });
    const { conversation, reply } = openWith(
      sourceOf(
        seen,
        (original) => (original ? httpError(400, { body }) : undefined),
        () => (seen.length === 1 ? calls(toolCall('snap')) : undefined),
      ),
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
      sourceOf(
        seen,
        () => (seen.length > 2 ? httpError(400) : undefined),
        () => calls(toolCall('snap')),
      ),
      [image],
    );
    expect(await reply()).toEqual([expect.stringContaining('400')]);
    expect(seen).toEqual(['a', 'a 原图', 'a 原图']);
  });
});

describe('还没有回复过的图，摘要先碰到', () => {
  it('只有一家：照旧带着原图、不带标记，被拒收就失败，不换', async () => {
    const seen: string[] = [];
    const only = sourceOf(seen, (original) => (original ? httpError(400) : undefined));
    const { conversation, say } = openWith(only);
    await say([image]);
    await expect(conversation.compact({ by: { name: 'Alice' } })).rejects.toThrow('HTTP 400');
    expect(seen).toEqual(['a 原图']);
    expect(JSON.stringify(only.model.doStreamCalls[0]!.prompt)).not.toContain('luoli');
  });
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
});
