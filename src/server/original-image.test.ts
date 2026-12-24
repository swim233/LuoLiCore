import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { APICallError } from 'ai';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  contentHashOf,
  createMemoryFileStore,
  defineTool,
  installTools,
  isStoredToolContent,
  TextAndImages,
  type AppendFile,
  type MessageChunk,
  type NewFile,
  type StoredToolContent,
} from '../core/index.js';
import { finish, readAll, testConfig, testService, type StreamPart } from './test-kit.js';

// 再看原图的工具 get_original_image（查看原图）：经真的服务装配（testService，接法同 main.ts）、mock 模型；
// 说明、参数说明、结果、报错照用户审过的原文，一字不差。看的是 mock 模型每次
// doStream 收到的请求

type CallOptions = MockLanguageModelV4['doStreamCalls'][number];

/** 一次请求的完整回答（流里的各段）：一段文字加结尾 */
const answerParts = (text: string): StreamPart[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
  finish(),
];
let callIds = 0;
/** 这一步调几次工具（同一步里并发执行） */
const calls = (...list: Array<{ tool?: string; input: unknown }>): StreamPart[] => [
  ...list.map(({ tool = 'get_original_image', input }): StreamPart => ({
    type: 'tool-call',
    toolCallId: `call-${++callIds}`,
    toolName: tool,
    input: JSON.stringify(input),
  })),
  finish('tool-calls'),
];
/** 调一次查看原图 */
const view = (...ids: string[]) => calls({ input: { ids } });

/** 依次回应每次请求（错误就抛出），用完了回答「好」；写描述的请求（最多输出 1000 token）另外回答「图的描述」 */
function captionAwareModel(...steps: Array<StreamPart[] | Error>): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async (options) => {
      const step =
        options.maxOutputTokens === 1000
          ? answerParts('图的描述')
          : (steps[index++] ?? answerParts('好'));
      if (step instanceof Error) throw step;
      return {
        stream: new ReadableStream<StreamPart>({
          start(controller) {
            for (const part of step) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  });
}

/** 这次回复里各工具调用的结果，照先后：成功的是存进历史的文字（图片写成「[图片]」），出错的是 { error } */
function resultsOf(chunks: MessageChunk[]): Array<string | { error: string }> {
  return chunks.flatMap((chunk): Array<string | { error: string }> => {
    if (chunk.type === 'tool-output-error') return [{ error: chunk.errorText }];
    if (chunk.type !== 'tool-output-available') return [];
    const output = chunk.output as StoredToolContent;
    expect(isStoredToolContent(output)).toBe(true);
    // 原图只在这一次回复：存进历史的只有文字，transient 里是图片的说明
    expect(output.parts.every((part) => part.type === 'text')).toBe(true);
    return [output.parts.map((part) => (part.type === 'text' ? part.text : '')).join('\n')];
  });
}

/** 一张 PNG（文件头对得上就能存）；seed 不同内容就不同 */
const png = (seed: number): NewFile => ({
  data: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed]),
  mediaType: 'image/png',
});
/** 图的编号：#加内容哈希的前 8 位 */
const refOf = (file: NewFile) =>
  `#${createHash('sha256').update(file.data).digest('hex').slice(0, 8)}`;

/** 请求里的工具结果交给模型的内容，照先后：文字原样，图片写成「«原图 #…»」 */
function toolResultsOf(request: CallOptions | undefined): string[] {
  return (request?.prompt ?? []).flatMap((message) =>
    message.role === 'tool'
      ? message.content.flatMap((part) => {
          if (part.type !== 'tool-result') return [];
          const output = part.output;
          if (output.type === 'text') return [output.value];
          if (output.type === 'error-text') return [`错误：${output.value}`];
          if (output.type !== 'content') return [JSON.stringify(output)];
          return [
            output.value
              .map((item) => {
                if (item.type === 'text') return item.text;
                if (item.type !== 'file' || item.data.type !== 'data') return `«${item.type}»`;
                const data = item.data.data;
                const bytes = typeof data === 'string' ? Buffer.from(data, 'base64') : data;
                return `«原图 #${createHash('sha256').update(bytes).digest('hex').slice(0, 8)}»`;
              })
              .join('|'),
          ];
        })
      : [],
  );
}

const alice = { id: 'u-alice', name: 'Alice' };

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 默认值的设置（设置文件在临时目录里，还没有） */
function defaultSettings() {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-original-image-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return testConfig({ dir }).settings;
}

/**
 * 照服务的装配：查看原图接在最后（extra 是排在它前面的工具）。settings 时照服务的接法有设置（默认值；回复类的设置
 * 经设置来源），装上记忆的三个工具；captions 时有描述的队列（写描述也用 model）。建好一个网页会话；append 记一条带图的消息，round 记一句话并回复（触发的是
 * 这句话）
 */
async function setup(
  model: MockLanguageModelV4,
  {
    extra = [],
    settings = false,
    captions = false,
  }: { extra?: Parameters<typeof installTools>[0]; settings?: boolean; captions?: boolean } = {},
) {
  const fileStore = createMemoryFileStore();
  const service = await testService({
    model,
    fileStore,
    captions,
    originalImages: true,
    tools: installTools(extra, {}).tools,
    ...(settings ? { memoryTools: true, settings: { current: defaultSettings() } } : {}),
  });
  cleanups.push(() => service.sessions!.close(0, 300));
  const newConversation = () => service.observed.createConversation({ platform: 'web' });
  const conversationId = await newConversation();
  const open = (id = conversationId) => service.sessions!.open(id);
  const append = async (files: AppendFile[], id = conversationId) =>
    (await open(id)).append({ author: alice, files });
  async function round(text = '看看原图') {
    const conversation = await open();
    const message = await conversation.append({ author: alice, text });
    return readAll(conversation.reply({ triggers: [{ author: alice, messageId: message.id }] }));
  }
  return { service, fileStore, conversationId, newConversation, open, append, round };
}

describe('发给模型的字', () => {
  it('工具在最后，说明和参数说明照原文', async () => {
    const model = captionAwareModel();
    const { round } = await setup(model);
    await round('你好');

    const tools = (model.doStreamCalls[0]!.tools ?? []) as Array<{
      name: string;
      description: string;
      inputSchema: {
        properties: Record<
          string,
          { description?: string; minItems?: number; maxItems?: number; items?: unknown }
        >;
        required?: string[];
      };
    }>;
    expect(tools.map((tool) => tool.name)).toEqual(['get_original_image']);
    const [tool] = tools;
    expect(tool!.description).toBe(
      '此工具用于查看会话中图片的原图。消息中的图片多以文字描述代替，需要描述中没有的细节时使用。填写图片的编号，一次最多 5 张；原图仅在本次回复中可见，本次回复合计最多查看 10 张。',
    );
    expect(tool!.inputSchema.properties.ids).toMatchObject({
      description: '图片的编号，即「#」后的 8 位字符。',
      minItems: 1,
      maxItems: 5,
      // 大写也认，参数结构里也写明
      items: { type: 'string', pattern: '^#?[0-9a-fA-F]{8}$' },
    });
    expect(tool!.inputSchema.required).toEqual(['ids']);
  });
});

describe('取回原图', () => {
  it('取几张：结果逐字，原图附在结果里、在这一次回复的后面几步以原图发出；下一次回复里只剩文字', async () => {
    const cat = png(1);
    const dog = png(2);
    const model = captionAwareModel(view(refOf(cat), refOf(dog)), answerParts('看到了'));
    const { append, round } = await setup(model);
    await append([cat]);
    await append([dog]);
    const chunks = await round();

    const text = `已附上 2 张原图：${refOf(cat)}、${refOf(dog)}`;
    expect(resultsOf(chunks)).toEqual([text]);
    expect(toolResultsOf(model.doStreamCalls[1])).toEqual([
      `${text}|«原图 ${refOf(cat)}»|«原图 ${refOf(dog)}»`,
    ]);

    await round('然后呢');
    expect(toolResultsOf(model.doStreamCalls[2])).toEqual([text]);
  });

  it('编号带不带 #、大小写都认，同一次里重复的算一个；格式不对、超过 5 个按参数不对报错', async () => {
    const cat = png(1);
    const hex = refOf(cat).slice(1);
    const model = captionAwareModel(
      view(`#${hex.toUpperCase()}`, hex, `#${hex}`),
      view('#3f9c2a7'),
      view('猫'),
      view(...Array.from({ length: 6 }, (_, i) => `#0000000${i}`)),
      answerParts('好'),
    );
    const { append, round } = await setup(model);
    await append([cat]);
    const results = resultsOf(await round());

    expect(results[0]).toBe(`已附上 1 张原图：#${hex}`);
    for (const result of results.slice(1)) {
      expect(result).toMatchObject({ error: expect.stringContaining('ids') });
    }
    expect(results).toHaveLength(4);
  });

  it('能看本会话里出现过的图：以前段里的、工具结果里的；别的会话的图哈希对得上也不认', async () => {
    const old = png(1);
    const fetched = png(2);
    const elsewhere = png(3);
    const fetchPage = defineTool({
      name: 'fetch_page',
      description: '抓取网页',
      input: z.object({}),
      execute: async () => new TextAndImages({ text: '网页的正文', images: [fetched] }),
    });
    const model = captionAwareModel(
      calls({ tool: 'fetch_page', input: {} }),
      answerParts('抓好了'),
      view(refOf(old), refOf(fetched), refOf(elsewhere)),
      answerParts('好'),
    );
    const { append, round, open, newConversation } = await setup(model, { extra: [fetchPage] });
    await append([old]);
    await (await open()).clear({ by: alice });
    await round('抓一下');
    await append([elsewhere], await newConversation());

    const results = resultsOf(await round());
    expect(results).toEqual([
      `已附上 2 张原图：${refOf(old)}、${refOf(fetched)}\n${refOf(elsewhere)} 不是本会话中的图片`,
    ]);
  });

  it('文件丢了、被模型拒收过（消息上标着的、描述记成读不了的）：逐条写在结果里；一张都没附上时以错误结束', async () => {
    const lost = { url: `luoli-file:${'ab'.repeat(32)}.png`, mediaType: 'image/png' };
    const marked = png(1);
    const unreadable = png(2);
    const model = captionAwareModel(
      view('#abababab', refOf(marked), refOf(unreadable)),
      answerParts('好'),
    );
    const { service, fileStore, conversationId, append, round } = await setup(model);
    await append([lost]);
    const message = await append([marked]);
    const [part] = message.parts;
    if (part?.type !== 'file') throw new Error('消息里没有图');
    const store = await service.storage.openConversation(conversationId);
    await store.update(message.id, (stored) => ({
      ...stored,
      metadata: { ...stored.metadata!, unreadableFiles: [part.url] },
    }));
    const url = await fileStore.save(unreadable);
    await append([unreadable]);
    await service.storage.putImageCaption({
      hash: contentHashOf(url)!,
      kind: 'image',
      status: 'unreadable',
      failures: 0,
      updatedAt: '2026-12-17T10:00:00.000Z',
    });

    expect(resultsOf(await round())).toEqual([
      {
        error: [
          '#abababab 的原图已丢失',
          `${refOf(marked)} 的原图无法读取`,
          `${refOf(unreadable)} 的原图无法读取`,
        ].join('\n'),
      },
    ]);
  });
});

describe('被回复的图', () => {
  it('记下的被回复的图（库里没有、现下载的）算本会话里出现过的图', async () => {
    const old = png(5);
    const model = captionAwareModel(view(refOf(old)), answerParts('看到了'));
    const { open, round } = await setup(model, { captions: true });
    await (
      await open()
    ).append({
      author: alice,
      text: '这张是哪',
      replyTo: { name: 'Bob', text: '[图片]', platformMessageId: '99' },
      downloadReplied: async () => [old],
    });

    expect(resultsOf(await round())).toEqual([`已附上 1 张原图：${refOf(old)}`]);
  });
});

describe('移出了上下文的', () => {
  it('移除了的消息里的图（别人发的、工具结果里的）、只因为回复了它才记下的图，都不算本会话的；别的消息里也有时照旧能看', async () => {
    const photo = png(1);
    const fetched = png(2);
    const shared = png(3);
    const late = png(4);
    const fetchPage = defineTool({
      name: 'fetch_page',
      description: '抓取网页',
      input: z.object({}),
      execute: async () => new TextAndImages({ text: '网页的正文', images: [fetched] }),
    });
    const all = view(refOf(photo), refOf(fetched), refOf(shared));
    const model = captionAwareModel(
      calls({ tool: 'fetch_page', input: {} }),
      answerParts('抓好了'),
      all,
      // 单独看这一张：请求里没有相册里的图，照样要认出它回复的是移除了的
      view(refOf(late)),
      answerParts('好'),
    );
    const { open, append, round } = await setup(model, { extra: [fetchPage], captions: true });
    const conversation = await open();
    await conversation.append({
      author: alice,
      platformMessageId: '11',
      files: [
        { ...photo, platformMessageId: '11' },
        { ...shared, platformMessageId: '12' },
      ],
      albumMessageIds: ['11', '12', '13'],
    });
    // 13 当时没有下载到：回复它的时候现下载
    for (const platformMessageId of ['11', '13']) {
      const replying = await conversation.append({
        author: alice,
        text: '这张',
        replyTo: { name: 'Alice', text: '[图片]', platformMessageId },
        downloadReplied: async () => [late],
      });
      expect(replying.metadata?.replyTo?.images).toHaveLength(1);
    }
    await append([shared]);
    await round('抓一下');
    const reply = (await conversation.messages()).at(-1)!;
    await conversation.recordSent(reply.id, ['31']);
    for (const platformMessageId of ['11', '31']) {
      await conversation.dismiss({ platformMessageId, by: alice });
    }

    expect(resultsOf(await round())).toEqual([
      [
        `已附上 1 张原图：${refOf(shared)}`,
        `${refOf(photo)} 不是本会话中的图片`,
        `${refOf(fetched)} 不是本会话中的图片`,
      ].join('\n'),
      { error: `${refOf(late)} 不是本会话中的图片` },
    ]);
  });
});

describe('上限', () => {
  it('同一张一次回复里只给一次；合计 10 张，超过的写一行；下一次回复重新计', async () => {
    const images = Array.from({ length: 12 }, (_, i) => png(i + 1));
    const refs = images.map(refOf);
    const model = captionAwareModel(
      view(...refs.slice(0, 5)),
      view(...refs.slice(5, 10)),
      view(refs[0]!, refs[10]!, refs[11]!),
      answerParts('好'),
      view(refs[0]!, refs[11]!),
      answerParts('好'),
    );
    const { append, round } = await setup(model);
    for (const image of images) await append([image]);

    expect(resultsOf(await round())).toEqual([
      `已附上 5 张原图：${refs.slice(0, 5).join('、')}`,
      `已附上 5 张原图：${refs.slice(5, 10).join('、')}`,
      {
        error: [`${refs[0]} 已在本次回复中查看过`, '本次回复已查看 10 张原图，已达上限'].join('\n'),
      },
    ]);
    expect(resultsOf(await round('再看'))).toEqual([`已附上 2 张原图：${refs[0]}、${refs[11]}`]);
  });

  it('部分能看、部分不能：能看的照附，不能的接在后面；同一步里并发的两次要同一张，只给一次', async () => {
    const cat = png(1);
    const model = captionAwareModel(
      calls({ input: { ids: [refOf(cat), '#00000000'] } }, { input: { ids: [refOf(cat)] } }),
      answerParts('好'),
    );
    const { append, round } = await setup(model);
    await append([cat]);
    const results = resultsOf(await round());
    expect(results).toHaveLength(2);
    expect(results).toContainEqual(`已附上 1 张原图：${refOf(cat)}\n#00000000 不是本会话中的图片`);
    expect(results).toContainEqual({ error: `${refOf(cat)} 已在本次回复中查看过` });
    // 原图只发出一次
    expect(toolResultsOf(model.doStreamCalls[1]).join('|').split('«原图').length - 1).toBe(1);
  });
});

describe('被模型拒收', () => {
  it('取回的原图被拒收：照工具结果里的图的兜底，换成占位重试这一步', async () => {
    const cat = png(1);
    const model = captionAwareModel(
      view(refOf(cat)),
      new APICallError({
        message: 'HTTP 400',
        url: 'http://mock.test/v1/chat/completions',
        requestBodyValues: {},
        statusCode: 400,
        isRetryable: false,
      }),
      answerParts('看不了'),
    );
    const { append, round } = await setup(model);
    await append([cat]);
    await round();
    expect(toolResultsOf(model.doStreamCalls[2])).toEqual([
      `已附上 1 张原图：${refOf(cat)}|[图片无法读取]`,
    ]);
  });
});

describe('整理记忆（ADR-0026）', () => {
  it('整理记忆的请求里调用查看原图：照旧不执行，以错误结束，原图不附', async () => {
    const cat = png(1);
    const model = captionAwareModel(
      answerParts('好的'),
      view(refOf(cat)),
      answerParts('完成'),
      answerParts('摘要'),
    );
    const { append, round, open } = await setup(model, { settings: true });
    await append([cat]);
    await round('早上好');

    const done = await (await open()).compact({ by: alice });

    expect(done.result).toBe('compacted');
    expect(model.doStreamCalls).toHaveLength(4);
    expect(toolResultsOf(model.doStreamCalls[2])).toEqual(['错误：此请求仅可调用记忆工具']);
  });
});
