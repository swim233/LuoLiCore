import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createConversation,
  createPromptFiles,
  type Conversation,
  type PromptSource,
  type ReplyFormat,
  type ReplyFormatSource,
} from './index.js';
import { fixturePrompts } from './test-prompts.js';
import { fixedSettings, readAll, answer } from './test-kit.js';
import { createMemoryStore } from './storage/memory.js';

/* 回复的排版（ADR-0020）：system 里格式说明之后、会话标题之前的一节，三种里的一种，由调用方经 replyFormat
   告诉核心；每次回复、每次摘要开始时取一次。提示词是测试自己写的假内容，不拿仓库里的文字做断言 */

const alice = { id: 'u-alice', name: 'Alice' };

/** 三种排版说明在假提示词里的文字（文件里带着首尾空白，读进来去掉） */
const formatText: Record<ReplyFormat, string> = {
  'markdown-math': '假的排版说明：Markdown 与公式',
  markdown: '假的排版说明：Markdown',
  plain: '假的排版说明：纯文字',
};

const persona = '假的人设';
const messageFormat = '假的消息格式说明';
const fakeTitleSection = (title: string) => `假的当前会话：${title}`;
const fakeSummarySection = (summary: string) => `假的之前的摘要：${summary}`;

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
  return { dir };
}

/** 依次回复 replies，用完以后（没有给时）回复「好」 */
function model(...replies: string[]) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({ chunks: answer(replies.shift() ?? '好') }),
    }),
  });
}

/** 模型第 call 次请求的 system */
function systemOf(mock: MockLanguageModelV4, call: number): string | undefined {
  const first = mock.doStreamCalls[call]?.prompt[0];
  return first?.role === 'system' ? first.content : undefined;
}

type FormatSource = {
  /** 此刻给出的 */
  current: ReplyFormat;
  /** 被取了几次 */
  reads: number;
  get: ReplyFormatSource;
};

/** 可以拨的排版说明来源 */
function formatSource(initial: ReplyFormat): FormatSource {
  const source: FormatSource = {
    current: initial,
    reads: 0,
    get: () => {
      source.reads++;
      return source.current;
    },
  };
  return source;
}

function setup({
  prompts,
  mock = model(),
  replyFormat,
}: {
  prompts: PromptSource;
  mock?: MockLanguageModelV4;
  replyFormat?: ReplyFormatSource;
}) {
  const conversation = createConversation({
    settings: fixedSettings({ model: mock }),
    prompts,
    store: createMemoryStore({ title: '读书会' }),
    replyFormat,
  });
  opened.push(conversation);
  const round = async (text: string) => {
    await conversation.append({ author: alice, text });
    return readAll(conversation.reply());
  };
  return { conversation, mock, round };
}

/** 照这几节拼出来的 system */
const system = (...sections: string[]) => [persona, messageFormat, ...sections].join('\n\n');

describe('system 里的这一节', () => {
  it('markdown-math：在格式说明之后、会话标题之前，内容是对应文件去掉首尾空白的全文', async () => {
    const { dir } = await promptDir();
    const { mock, round } = setup({
      prompts: createPromptFiles({ dir }),
      replyFormat: () => 'markdown-math',
    });

    await round('一');

    expect(systemOf(mock, 0)).toBe(system(formatText['markdown-math'], fakeTitleSection('读书会')));
  });

  it('不给口子、口子给出 undefined：没有这一节，两种逐字相同', async () => {
    const { dir } = await promptDir();
    const without = setup({ prompts: createPromptFiles({ dir }) });
    const empty = setup({ prompts: createPromptFiles({ dir }), replyFormat: () => undefined });

    await without.round('一');
    await empty.round('一');

    expect(systemOf(without.mock, 0)).toBe(system(fakeTitleSection('读书会')));
    expect(systemOf(empty.mock, 0)).toBe(systemOf(without.mock, 0));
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

    expect(systemOf(mock, 0)).toBe(system(formatText.markdown, fakeTitleSection('读书会')));
    expect(systemOf(mock, 1)).toBe(system(formatText.plain, fakeTitleSection('读书会')));
  });
});

describe('摘要：沿用回复的前缀，开始时取一次', () => {
  it('手动压缩：摘要请求的 system 和刚才回复的相同；切段以后的回复里排版说明仍在摘要之前', async () => {
    const { dir } = await promptDir();
    const mock = model('好', 'Alice 说了一。');
    const { conversation, round } = setup({
      prompts: createPromptFiles({ dir }),
      mock,
      replyFormat: () => 'markdown-math',
    });

    await round('一');
    expect((await conversation.compact({ by: { name: 'Bob' } })).result).toBe('compacted');
    await round('二');

    const math = formatText['markdown-math'];
    expect(systemOf(mock, 0)).toBe(system(math, fakeTitleSection('读书会')));
    expect(systemOf(mock, 1)).toBe(systemOf(mock, 0));
    expect(systemOf(mock, 2)).toBe(
      system(math, fakeTitleSection('读书会'), fakeSummarySection('Alice 说了一。')),
    );
  });
});
