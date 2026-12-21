import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  createPromptFiles,
  defineTool,
  installTools,
  type Conversation,
  type MessageChunk,
  type PromptSource,
  type ReplyFormat,
  type ReplyFormatSource,
} from './index.js';
import { fixturePrompts } from './test-prompts.js';
import { fixedSettings } from './test-kit.js';
import { PromptFileError } from './prompt-files.js';
import { createMemoryStore } from './storage/memory.js';

/* 回复的排版（ADR-0020）：system 里格式说明之后、会话标题之前的一节，三种里的一种，由调用方经 replyFormat
   告诉核心；每次回复、每次摘要开始时取一次。提示词是测试自己写的假内容，不拿仓库里的文字做断言 */

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const alice = { id: 'u-alice', name: 'Alice' };

/** 三种排版说明在假提示词里的文字（文件里带着首尾空白，读进来去掉） */
const formatText: Record<ReplyFormat, string> = {
  'markdown-math': '假的排版说明：Markdown 与公式',
  markdown: '假的排版说明：Markdown',
  plain: '假的排版说明：纯文字',
};

const persona = '假的人设';
const messageFormat = '假的消息格式说明';
const titleSection = (title: string) => `假的当前会话：${title}`;
const summarySection = (summary: string) => `假的之前的摘要：${summary}`;

const cleanups: Array<() => Promise<void>> = [];
const opened: Conversation[] = [];
afterEach(async () => {
  for (const conversation of opened.splice(0)) await conversation.close();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/**
 * 临时目录：测试用固定提示的副本，人设、格式说明、当前会话、之前的摘要和三种排版说明换成上面的假内容
 * （排版说明的文件带首尾空白）
 */
async function promptDir() {
  const dir = await mkdtemp(join(tmpdir(), 'luolicore-reply-format-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  await cp(fixturePrompts, dir, { recursive: true });
  const files: Record<string, string> = {
    'system.md': persona,
    'message-format.md': messageFormat,
    'conversation.md': '假的当前会话：{{title}}',
    'prior-summary.md': '假的之前的摘要：{{summary}}',
    'reply-format-markdown-math.md': `\n\n${formatText['markdown-math']}\n\n`,
    'reply-format-markdown.md': `${formatText.markdown}\n`,
    'reply-format-plain.md': `  ${formatText.plain}  \n`,
  };
  for (const [file, text] of Object.entries(files)) await writeFile(join(dir, file), text);
  const write = (file: string, text: string) => writeFile(join(dir, file), text);
  return { dir, write };
}

function finish(reason: 'stop' | 'tool-calls' = 'stop'): StreamPart {
  return {
    type: 'finish',
    finishReason: { unified: reason, raw: undefined },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 1, text: 1, reasoning: undefined },
    },
  };
}

function answer(text: string): StreamPart[] {
  return [
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: text },
    { type: 'text-end', id: 't' },
    finish(),
  ];
}

/** 每次调用先执行 before（第几次调用），然后回复「好」；before 返回 Error 时这次请求以它失败 */
function model(before?: (call: number) => Promise<Error | StreamPart[] | void>) {
  let call = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const result = await before?.(call++);
      if (result instanceof Error) throw result;
      return { stream: simulateReadableStream({ chunks: result ?? answer('好') }) };
    },
  });
}

function httpError(statusCode: number): APICallError {
  return new APICallError({
    message: `HTTP ${statusCode}`,
    url: 'http://mock.test/v1/chat/completions',
    requestBodyValues: {},
    statusCode,
    responseHeaders: { 'retry-after-ms': '0' },
    responseBody: `{"error":"status ${statusCode}"}`,
  });
}

/** 模型第 call 次请求的 system */
function systemOf(mock: MockLanguageModelV4, call: number): string | undefined {
  const first = mock.doStreamCalls[call]?.prompt[0];
  return first?.role === 'system' ? first.content : undefined;
}

async function readAll(stream: ReadableStream<MessageChunk>): Promise<MessageChunk[]> {
  const chunks: MessageChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

type FormatSource = {
  /** 此刻给出的 */
  current: ReplyFormat | undefined;
  /** 被取了几次 */
  reads: number;
  /** 下一次取时抛错 */
  failNext: boolean;
  get: ReplyFormatSource;
};

/** 可以拨的排版说明来源 */
function formatSource(initial: ReplyFormat | undefined): FormatSource {
  const source: FormatSource = {
    current: initial,
    reads: 0,
    failNext: false,
    get: () => {
      source.reads++;
      if (source.failNext) {
        source.failNext = false;
        throw new Error('读不到排版说明');
      }
      return source.current;
    },
  };
  return source;
}

function setup({
  prompts,
  mock = model(),
  replyFormat,
  title = '读书会',
  tools,
  maxSteps,
}: {
  prompts: PromptSource;
  mock?: MockLanguageModelV4;
  replyFormat?: ReplyFormatSource;
  /** 会话标题；null 时没有 */
  title?: string | null;
  tools?: Parameters<typeof createConversation>[0]['tools'];
  maxSteps?: number;
}) {
  const store = createMemoryStore({ title: title ?? undefined });
  const conversation = createConversation({
    settings: fixedSettings({ model: mock, maxSteps }),
    prompts,
    store,
    replyFormat,
    tools,
  });
  opened.push(conversation);
  const round = async (text: string) => {
    await conversation.append({ author: alice, text });
    return readAll(conversation.reply());
  };
  return { conversation, store, mock, round };
}

/** 照这几节拼出来的 system */
const system = (...sections: string[]) => [persona, messageFormat, ...sections].join('\n\n');

describe('system 里的这一节', () => {
  for (const format of ['markdown-math', 'markdown', 'plain'] as const) {
    it(`${format}：在格式说明之后、会话标题之前，内容是对应文件去掉首尾空白的全文`, async () => {
      const { dir } = await promptDir();
      const { mock, round } = setup({
        prompts: createPromptFiles({ dir }),
        replyFormat: () => format,
      });

      await round('一');

      expect(systemOf(mock, 0)).toBe(system(formatText[format], titleSection('读书会')));
    });
  }

  it('没有会话标题时排版说明在最后', async () => {
    const { dir } = await promptDir();
    const { mock, round } = setup({
      prompts: createPromptFiles({ dir }),
      replyFormat: () => 'plain',
      title: null,
    });

    await round('一');

    expect(systemOf(mock, 0)).toBe(system(formatText.plain));
  });

  it('不给口子、口子给出 undefined：没有这一节，两种逐字相同', async () => {
    const { dir } = await promptDir();
    const without = setup({ prompts: createPromptFiles({ dir }) });
    const empty = setup({ prompts: createPromptFiles({ dir }), replyFormat: () => undefined });

    await without.round('一');
    await empty.round('一');

    expect(systemOf(without.mock, 0)).toBe(system(titleSection('读书会')));
    expect(systemOf(empty.mock, 0)).toBe(systemOf(without.mock, 0));
  });

  it('排版说明的文件内容是空的：不带这一节，不多出空行', async () => {
    const { dir, write } = await promptDir();
    await write('reply-format-markdown.md', '  \n\n');
    const { mock, round } = setup({
      prompts: createPromptFiles({ dir }),
      replyFormat: () => 'markdown',
    });

    await round('一');

    expect(systemOf(mock, 0)).toBe(system(titleSection('读书会')));
  });

  it('提示词文件改了：下一次回复用新的内容', async () => {
    const { dir, write } = await promptDir();
    const { mock, round } = setup({
      prompts: createPromptFiles({ dir }),
      replyFormat: () => 'plain',
    });

    await round('一');
    await write('reply-format-plain.md', '改过的纯文字说明\n');
    await round('二');

    expect(systemOf(mock, 0)).toBe(system(formatText.plain, titleSection('读书会')));
    expect(systemOf(mock, 1)).toBe(system('改过的纯文字说明', titleSection('读书会')));
  });
});

describe('回复：开始时取一次，这次回复从头到尾用它', () => {
  it('在 reply() 返回之前同步地取，一次回复只取一次；口子的返回变了，下一次回复用新的', async () => {
    const { dir } = await promptDir();
    const source = formatSource('markdown');
    const { conversation, mock } = setup({
      prompts: createPromptFiles({ dir }),
      replyFormat: source.get,
    });
    await conversation.append({ author: alice, text: '一' });

    const stream = conversation.reply();
    expect(source.reads).toBe(1);
    // 已经取过了：这时再拨，这一次不变
    source.current = 'plain';
    await readAll(stream);
    expect(source.reads).toBe(1);

    await conversation.append({ author: alice, text: '二' });
    await readAll(conversation.reply());

    expect(systemOf(mock, 0)).toBe(system(formatText.markdown, titleSection('读书会')));
    expect(systemOf(mock, 1)).toBe(system(formatText.plain, titleSection('读书会')));
  });

  it('多步：工具执行期间口子的返回变了，下一步仍是开始时的那一种', async () => {
    const { dir } = await promptDir();
    const source = formatSource('markdown-math');
    const flip = defineTool({
      name: 'flip',
      description: '换排版',
      input: z.object({}),
      execute: async () => {
        source.current = 'plain';
        return 'ok';
      },
    });
    const toolCall: StreamPart[] = [
      { type: 'tool-call', toolCallId: 'c1', toolName: 'flip', input: '{}' },
      finish('tool-calls'),
    ];
    const mock = model(async (call) => (call === 0 ? toolCall : undefined));
    const { round } = setup({
      prompts: createPromptFiles({ dir }),
      mock,
      replyFormat: source.get,
      tools: installTools([flip], {}).tools,
    });

    await round('一');
    await round('二');

    expect(mock.doStreamCalls).toHaveLength(3);
    const math = system(formatText['markdown-math'], titleSection('读书会'));
    expect([systemOf(mock, 0), systemOf(mock, 1)]).toEqual([math, math]);
    expect(systemOf(mock, 2)).toBe(system(formatText.plain, titleSection('读书会')));
  });

  it('请求失败（429）后重试：重试前口子的返回变了，重试的请求仍是开始时的', async () => {
    const { dir } = await promptDir();
    const source = formatSource('markdown');
    const mock = model(async (call) => {
      if (call !== 0) return;
      source.current = 'plain';
      return httpError(429);
    });
    const { round } = setup({ prompts: createPromptFiles({ dir }), mock, replyFormat: source.get });

    await round('一');

    expect(mock.doStreamCalls).toHaveLength(2);
    expect(systemOf(mock, 1)).toBe(systemOf(mock, 0));
    expect(systemOf(mock, 1)).toBe(system(formatText.markdown, titleSection('读书会')));
  });

  it('流中出错后重新生成：仍是开始时的', async () => {
    const { dir } = await promptDir();
    const source = formatSource('markdown');
    const mock = model(async (call) => {
      if (call !== 0) return;
      source.current = 'plain';
      return [
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: '半' },
        { type: 'error', error: { message: '服务端过载' } },
      ];
    });
    const { round } = setup({ prompts: createPromptFiles({ dir }), mock, replyFormat: source.get });

    await round('一');

    expect(mock.doStreamCalls).toHaveLength(2);
    expect(systemOf(mock, 1)).toBe(systemOf(mock, 0));
    expect(systemOf(mock, 1)).toBe(system(formatText.markdown, titleSection('读书会')));
  });

  it('拒收图片后换成占位重试：仍是开始时的', async () => {
    const { dir } = await promptDir();
    const source = formatSource('markdown');
    const mock = model(async (call) => {
      if (call !== 0) return;
      source.current = 'plain';
      return httpError(400);
    });
    const { conversation } = setup({
      prompts: createPromptFiles({ dir }),
      mock,
      replyFormat: source.get,
    });
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

    await conversation.append({ author: alice, files: [{ data: png, mediaType: 'image/png' }] });
    await readAll(conversation.reply());

    expect(mock.doStreamCalls).toHaveLength(2);
    expect(systemOf(mock, 1)).toBe(systemOf(mock, 0));
    expect(systemOf(mock, 1)).toBe(system(formatText.markdown, titleSection('读书会')));
  });

  it('口子抛错：reply() 抛出、不发请求；之后照常回复', async () => {
    const { dir } = await promptDir();
    const source = formatSource('plain');
    const { conversation, mock } = setup({
      prompts: createPromptFiles({ dir }),
      replyFormat: source.get,
    });
    await conversation.append({ author: alice, text: '一' });

    source.failNext = true;
    expect(() => conversation.reply()).toThrow('读不到排版说明');
    expect(mock.doStreamCalls).toHaveLength(0);

    await readAll(conversation.reply());
    expect(systemOf(mock, 0)).toBe(system(formatText.plain, titleSection('读书会')));
  });
});

describe('摘要：沿用回复的前缀，开始时取一次', () => {
  it('手动压缩：摘要请求的 system 和刚才回复的相同；压缩以后的回复里排版说明仍在摘要之前', async () => {
    const { dir } = await promptDir();
    const mock = model(async (call) => (call === 1 ? answer('Alice 说了一。') : undefined));
    const { conversation, round } = setup({
      prompts: createPromptFiles({ dir }),
      mock,
      replyFormat: () => 'markdown-math',
    });

    await round('一');
    expect((await conversation.compact({ by: { name: 'Bob' } })).result).toBe('compacted');
    await round('二');

    const math = formatText['markdown-math'];
    expect(systemOf(mock, 0)).toBe(system(math, titleSection('读书会')));
    expect(systemOf(mock, 1)).toBe(systemOf(mock, 0));
    expect(systemOf(mock, 2)).toBe(
      system(math, titleSection('读书会'), summarySection('Alice 说了一。')),
    );
  });

  it('摘要进行中口子的返回变了：这次摘要仍是开始时的，下一次回复用新的', async () => {
    const { dir } = await promptDir();
    const source = formatSource('markdown');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const summarizing = new Promise<void>((resolve) => (started = resolve));
    const mock = model(async (call) => {
      if (call !== 0) return;
      started();
      await gate;
      return answer('摘要');
    });
    const { conversation, round } = setup({
      prompts: createPromptFiles({ dir }),
      mock,
      replyFormat: source.get,
    });
    await conversation.append({ author: alice, text: '一' });

    const compacted = conversation.compact({ by: { name: 'Bob' } });
    await summarizing;
    expect(source.reads).toBe(1);
    source.current = 'plain';
    release();
    expect((await compacted).result).toBe('compacted');
    await round('二');

    expect(systemOf(mock, 0)).toBe(system(formatText.markdown, titleSection('读书会')));
    expect(systemOf(mock, 1)).toBe(
      system(formatText.plain, titleSection('读书会'), summarySection('摘要')),
    );
  });

  it('摘要时口子抛错：按摘要失败处理、不发请求，不切段', async () => {
    const { dir } = await promptDir();
    const source = formatSource('plain');
    const { conversation, store, mock } = setup({
      prompts: createPromptFiles({ dir }),
      replyFormat: source.get,
    });
    await conversation.append({ author: alice, text: '一' });

    source.failNext = true;
    await expect(conversation.compact({ by: { name: 'Bob' } })).rejects.toThrow('读不到排版说明');

    expect(mock.doStreamCalls).toHaveLength(0);
    expect((await store.segments()).length).toBe(1);
  });
});

describe('启动时的检查、覆盖目录', () => {
  it('缺一个排版说明的文件：报错的写法和别的内置提示词一样', async () => {
    const { dir } = await promptDir();
    await rm(join(dir, 'reply-format-markdown.md'));
    await rm(join(dir, 'summary.md'));

    const error = await createPromptFiles({ dir })
      .load()
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    expect(error).toBeInstanceOf(PromptFileError);
    expect((error as PromptFileError).message).toBe(
      '提示词文件有误：prompts/reply-format-markdown.md（文件不存在）；prompts/summary.md（文件不存在）',
    );
  });

  it('排版说明没有变量：写了 {{…}} 算不认识的变量', async () => {
    const { dir, write } = await promptDir();
    await write('reply-format-plain.md', '纯文字 {{title}}');

    await expect(createPromptFiles({ dir }).load()).rejects.toThrow(
      '提示词文件有误：prompts/reply-format-plain.md（不认识的变量 {{title}}）',
    );
  });

  it('覆盖目录里有同名文件时读它', async () => {
    const { dir } = await promptDir();
    const overrideDir = await mkdtemp(join(tmpdir(), 'luolicore-reply-format-override-'));
    cleanups.push(() => rm(overrideDir, { recursive: true, force: true }));
    await writeFile(join(overrideDir, 'reply-format-markdown-math.md'), '\n覆盖的公式说明\n');
    const { mock, round } = setup({
      prompts: createPromptFiles({ dir, overrideDir }),
      replyFormat: () => 'markdown-math',
    });

    await round('一');

    expect(systemOf(mock, 0)).toBe(system('覆盖的公式说明', titleSection('读书会')));
  });
});
