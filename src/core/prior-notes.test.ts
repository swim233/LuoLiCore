import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  conversationDefaults,
  createConversation,
  createMemoryStore,
  createPromptFiles,
  defineTool,
  installTools,
  segmentDefaults,
  type Conversation,
  type ConversationSettings,
  type MessageChunk,
  type PriorNotes,
  type PromptSource,
} from './index.js';
import { fixturePrompts } from './test-prompts.js';

/* system 里「之前的对话」那一节的附注（PriorNotes）：调用方经设置给，摘要那一节的头一句、清空的那一句各接在句号
   之前（提示词文件里的 {{note}}）；回复、摘要、整理记忆、估算上下文开始时随设置各取一次。提示词是测试自己写的
   假内容，不拿仓库里的文字做断言 */

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const alice = { id: 'u-alice', name: 'Alice' };
const persona = '假的人设';
const messageFormat = '假的消息格式说明';
const titleSection = (title: string) => `假的当前会话：${title}`;
const summarySection = (summary: string, note = '') =>
  `## 假的之前\n\n假的摘要说明${note}。\n\n${summary}`;
/** 照这几节拼出来的 system */
const system = (...sections: string[]) => [persona, messageFormat, ...sections].join('\n\n');

const cleanups: Array<() => Promise<void>> = [];
const opened: Conversation[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-18T02:00:00.000Z') });
});
afterEach(async () => {
  for (const conversation of opened.splice(0)) await conversation.close();
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.useRealTimers();
});

/** 临时目录：测试用固定提示的副本，人设、格式说明、当前会话和「之前的对话」的两个文件换成假内容（带 {{note}}） */
async function promptDir() {
  const dir = await mkdtemp(join(tmpdir(), 'luolicore-prior-notes-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  await cp(fixturePrompts, dir, { recursive: true });
  const files: Record<string, string> = {
    'system.md': persona,
    'message-format.md': messageFormat,
    'conversation.md': '假的当前会话：{{title}}',
    'prior-summary.md': '## 假的之前\n\n假的摘要说明{{note}}。\n\n{{summary}}\n',
    'cleared.md': '## 假的之前\n\n假的清空于 {{time}}{{note}}。\n',
  };
  for (const [file, text] of Object.entries(files)) await writeFile(join(dir, file), text);
  return dir;
}

const usage = (input: number) => ({
  inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
});
function answer(text: string, input = 10_000): StreamPart[] {
  return [
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: text },
    { type: 'text-end', id: 't' },
    { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage: usage(input) },
  ];
}

/** 每次调用先执行 before（第几次调用），它给了输出时照它回，不然回答「好」 */
function model(before?: (call: number) => Promise<StreamPart[] | void>) {
  let call = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const result = await before?.(call++);
      return { stream: simulateReadableStream({ chunks: result ?? answer('好') }) };
    },
  });
}

/** 模型第 call 次请求的 system */
function systemOf(mock: MockLanguageModelV4, call: number): string | undefined {
  const first = mock.doStreamCalls[call]?.prompt[0];
  return first?.role === 'system' ? first.content : undefined;
}

async function readAll(stream: ReadableStream<MessageChunk>): Promise<void> {
  const reader = stream.getReader();
  while (!(await reader.read()).done);
}

/** 整理记忆时允许执行的假工具（整理的请求要有它才会发） */
const jot = defineTool({
  name: 'jot',
  description: '记一笔',
  input: z.object({}),
  execute: () => '好',
});

/**
 * 设置来源：每次给出 source.notes 此刻的样子（测试改它就是改设置），source.reads 是来源被取了几次。记忆开着、
 * 允许整理时执行 jot，所以压缩时先整理再写摘要
 */
function settingsOf(mock: MockLanguageModelV4, source: { notes?: PriorNotes; reads: number }) {
  return (): ConversationSettings => {
    source.reads++;
    return {
      model: mock,
      maxRetries: 0,
      maxSteps: conversationDefaults.maxSteps,
      toolHistoryChars: conversationDefaults.toolHistoryChars,
      timeouts: {
        firstChunkMs: conversationDefaults.firstChunkMs,
        chunkMs: conversationDefaults.chunkMs,
        replyMs: conversationDefaults.replyMs,
        toolMs: conversationDefaults.toolMs,
      },
      segments: { ...segmentDefaults },
      memory: true,
      disabledTools: [],
      curateTools: ['jot'],
      ...(source.notes ? { priorNotes: source.notes } : {}),
    };
  };
}

/** 一个会话（有会话 id），设置来源见 settingsOf */
function setup({
  prompts,
  mock = model(),
  notes,
}: {
  prompts: PromptSource;
  mock?: MockLanguageModelV4;
  notes?: PriorNotes;
}) {
  const source = { notes, reads: 0 };
  const conversation = createConversation({
    settings: settingsOf(mock, source),
    prompts,
    store: createMemoryStore({ title: '读书会' }),
    conversationId: 'c1',
    tools: installTools([jot], {}).tools,
  });
  opened.push(conversation);
  const round = async (text: string) => {
    await conversation.append({ author: alice, text });
    await readAll(conversation.reply());
  };
  return { conversation, mock, round, source };
}

/** 摘要请求回答第几次压缩的摘要：整理的请求（compact 里的头一次）回答「好」，摘要的请求回答「摘要 N」 */
function summarizing(summaryCalls: Record<number, string>) {
  return model(async (call) => (summaryCalls[call] ? answer(summaryCalls[call]) : undefined));
}

describe('附注的位置', () => {
  it('给了时：摘要那一节的头一句、清空的那一句，各接在句号之前', async () => {
    const mock = summarizing({ 2: '摘要一' });
    const { conversation, round } = setup({
      prompts: createPromptFiles({ dir: await promptDir() }),
      mock,
      notes: { summary: '，原文可查甲', cleared: '，原文可查乙' },
    });

    await round('一');
    expect((await conversation.compact({ by: { name: 'Bob' } })).result).toBe('compacted');
    await round('二');
    expect(systemOf(mock, 3)).toBe(
      system(titleSection('读书会'), summarySection('摘要一', '，原文可查甲')),
    );

    expect((await conversation.clear({ by: { name: 'Bob' } })).result).toBe('cleared');
    await round('三');
    expect(systemOf(mock, 4)).toMatch(
      new RegExp(
        `^${system(titleSection('读书会'))}\\n\\n## 假的之前\\n\\n假的清空于 [^\\n]+，原文可查乙。$`,
      ),
    );
  });

  it('不给、给空的：system 和不带这一套时逐字节相同', async () => {
    const dir = await promptDir();
    const systems = async (notes?: PriorNotes) => {
      const mock = summarizing({ 2: '摘要一' });
      const { conversation, round } = setup({ prompts: createPromptFiles({ dir }), mock, notes });
      await round('一');
      await conversation.compact({ by: { name: 'Bob' } });
      await round('二');
      await conversation.clear({ by: { name: 'Bob' } });
      await round('三');
      return mock.doStreamCalls.map((_, call) => systemOf(mock, call));
    };

    const none = await systems();
    expect(none[3]).toBe(system(titleSection('读书会'), summarySection('摘要一')));
    expect(none[4]).toMatch(/\n\n## 假的之前\n\n假的清空于 [^\n，]+。$/);
    expect(await systems({})).toEqual(none);
    expect(await systems({ summary: '', cleared: '' })).toEqual(none);
  });

  it('覆盖目录里没有这个变量的旧文件照样能用，只是没有附注', async () => {
    const dir = await promptDir();
    const overrideDir = await mkdtemp(join(tmpdir(), 'luolicore-prior-notes-override-'));
    cleanups.push(() => rm(overrideDir, { recursive: true, force: true }));
    await writeFile(join(overrideDir, 'prior-summary.md'), '旧的摘要说明。\n\n{{summary}}\n');
    await writeFile(join(overrideDir, 'cleared.md'), '旧的清空于 {{time}}。\n');
    const prompts = createPromptFiles({ dir, overrideDir });
    await expect(prompts.load()).resolves.toBeDefined();

    const mock = summarizing({ 2: '摘要一' });
    const { conversation, round } = setup({
      prompts,
      mock,
      notes: { summary: '，原文可查甲', cleared: '，原文可查乙' },
    });
    await round('一');
    await conversation.compact({ by: { name: 'Bob' } });
    await round('二');
    await conversation.clear({ by: { name: 'Bob' } });
    await round('三');

    expect(systemOf(mock, 3)).toBe(system(titleSection('读书会'), '旧的摘要说明。\n\n摘要一'));
    expect(systemOf(mock, 4)).toMatch(/\n\n旧的清空于 [^\n，]+。$/);
  });
});

describe('给了设置来源时', () => {
  it('附注只由来源给：类型上不许另外直接给 priorNotes（从变量里带上的也不许），硬给了也不起作用', async () => {
    const mock = summarizing({ 2: '摘要一' });
    const options = {
      settings: settingsOf(mock, { reads: 0 }),
      prompts: createPromptFiles({ dir: await promptDir() }),
      store: createMemoryStore({ title: '读书会' }),
      conversationId: 'c1',
      tools: installTools([jot], {}).tools,
    };
    const fixed: { priorNotes: PriorNotes } = { priorNotes: { summary: '，原文可查甲' } };

    // @ts-expect-error 给了设置来源时，附注只能由它给
    const conversation = createConversation({ ...options, ...fixed });
    opened.push(conversation);
    await conversation.append({ author: alice, text: '一' });
    await readAll(conversation.reply());
    await conversation.compact({ by: { name: 'Bob' } });
    await conversation.append({ author: alice, text: '二' });
    await readAll(conversation.reply());

    expect(systemOf(mock, 3)).toBe(system(titleSection('读书会'), summarySection('摘要一')));
  });
});

describe('取的时机：随设置在开始时取一次', () => {
  it('回复、整理记忆、摘要各取此刻的；整理和摘要的 system 相同；摘要进行中改了，这次仍是开始时的，下一次回复用新的', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const curating = new Promise<void>((resolve) => (started = resolve));
    const mock = model(async (call) => {
      if (call === 2) return answer('摘要一');
      if (call === 4) {
        started();
        await gate;
      }
      if (call === 5) return answer('摘要二');
    });
    const { conversation, round, source } = setup({
      prompts: createPromptFiles({ dir: await promptDir() }),
      mock,
      notes: { summary: '，甲' },
    });

    await round('一'); // 0
    await conversation.compact({ by: { name: 'Bob' } }); // 1 整理、2 摘要
    expect(mock.doStreamCalls).toHaveLength(3);

    source.notes = { summary: '，乙' };
    await round('二'); // 3
    expect(systemOf(mock, 3)).toBe(
      system(titleSection('读书会'), summarySection('摘要一', '，乙')),
    );

    source.notes = { summary: '，丙' };
    const compacted = conversation.compact({ by: { name: 'Bob' } }); // 4 整理、5 摘要
    await curating;
    source.notes = { summary: '，丁' };
    release();
    expect((await compacted).result).toBe('compacted');
    const withThird = system(titleSection('读书会'), summarySection('摘要一', '，丙'));
    expect(systemOf(mock, 4)).toBe(withThird);
    expect(systemOf(mock, 5)).toBe(withThird);

    await round('三'); // 6
    expect(systemOf(mock, 6)).toBe(
      system(titleSection('读书会'), summarySection('摘要二', '，丁')),
    );
  });

  it('估算上下文（/usage、清空前后的大小）用此刻的附注', async () => {
    const dir = await promptDir();
    const long = `，${'很长的附注'.repeat(400)}`;

    // /usage：同一个会话，附注换长以后「会话摘要」那一份跟着变大
    const mock = summarizing({ 2: '摘要一' });
    const { conversation, round, source } = setup({ prompts: createPromptFiles({ dir }), mock });
    await round('一');
    await conversation.compact({ by: { name: 'Bob' } });
    await round('二');
    const plain = await conversation.contextUsage();
    source.notes = { summary: long };
    const noted = await conversation.contextUsage();
    expect(plain.kind).toBe('estimated');
    expect(noted.kind).toBe('estimated');
    if (plain.kind !== 'estimated' || noted.kind !== 'estimated') return;
    expect(noted.parts.summary!).toBeGreaterThan(plain.parts.summary! * 10);

    // 清空后的大小：带着「已被清空」那一句的附注估算
    const afterClear = async (notes?: PriorNotes) => {
      const { conversation: other, round: otherRound } = setup({
        prompts: createPromptFiles({ dir }),
        notes,
      });
      await otherRound('一');
      const outcome = await other.clear({ by: { name: 'Bob' } });
      expect(outcome.result).toBe('cleared');
      return outcome.result === 'cleared' ? outcome.context?.after : undefined;
    };
    const short = await afterClear();
    const longer = await afterClear({ cleared: long });
    expect(short).toBeDefined();
    expect(longer!).toBeGreaterThan(short!);
  });
});
