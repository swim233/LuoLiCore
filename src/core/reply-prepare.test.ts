import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  createMemoryFileStore,
  createMemoryStorage,
  defineTool,
  installTools,
  type Conversation,
  type ConversationSettings,
  type MessageChunk,
  type ReplyOptions,
  type ToolDefinition,
} from './index.js';
import { testPrompts } from './test-prompts.js';
import {
  fixedSettings,
  recordingLogger,
  calls,
  answer,
  toolCall,
  httpError,
  type StreamPart,
} from './test-kit.js';

// 回复前问一次（ReplyOptions.prepare，ADR-0030）：这一次去掉几个工具、请求末尾在记忆后面另加几块。看的是 mock 模型
// 实际收到的请求。问过以后设置的 arrangeTools 再定一次发出去的工具，也在这里

type Prompt = MockLanguageModelV4['doStreamCalls'][number]['prompt'];

const alice = { id: 'u-alice', name: 'Alice' };
const opened: Conversation[] = [];
afterEach(async () => {
  for (const conversation of opened.splice(0)) await conversation.close();
});

type Attempt = StreamPart[] | Error;

function scripted(...attempts: Attempt[]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const next = attempts[index++];
      if (next === undefined) throw new Error('mock 模型没有更多脚本');
      if (next instanceof Error) throw next;
      return { stream: simulateReadableStream({ chunks: next }) };
    },
  });
}

/** 一次请求的消息，每条写成「角色: 文字」，工具调用与结果写成一行标记 */
function lines(prompt: Prompt): string[] {
  return prompt.map((message) => {
    const content =
      typeof message.content === 'string'
        ? message.content
        : message.content
            .map((part) => {
              if (part.type === 'text') return part.text;
              if (part.type === 'tool-call') return `<call ${part.toolName}>`;
              if (part.type === 'tool-result') return `<result ${part.toolName}>`;
              return `<${part.type}>`;
            })
            .join('');
    return `${message.role}: ${content}`;
  });
}

const requestLinesOf = (model: MockLanguageModelV4, index: number) =>
  lines(model.doStreamCalls[index]!.prompt);
const toolsOf = (model: MockLanguageModelV4, index: number) =>
  (model.doStreamCalls[index]!.tools ?? []).map((tool) => tool.name);

const tool = (name: string): ToolDefinition =>
  defineTool({
    name,
    description: `工具 ${name}`,
    input: z.object({}),
    execute: async () => `${name} 的结果`,
  });

async function setup({
  model,
  memories = [],
  maxRetries,
  arrangeTools,
}: {
  model: MockLanguageModelV4;
  memories?: string[];
  maxRetries?: number;
  arrangeTools?: ConversationSettings['arrangeTools'];
}) {
  // 记忆的编号固定（两次 setup 的请求要逐字相同）
  const storage = createMemoryStorage({ newRef: () => 'b00001' });
  const conversationId = await storage.createConversation({ platform: 'web' });
  const store = await storage.openConversation(conversationId);
  for (const content of memories) {
    await storage.addMemory({
      conversationId,
      content,
      by: 'panel',
      at: '2026-11-20T01:00:00.000Z',
    });
  }
  const { logger, entries } = recordingLogger();
  const conversation = createConversation({
    settings: fixedSettings({
      model,
      ...(maxRetries === undefined ? {} : { maxRetries }),
      ...(arrangeTools ? { arrangeTools } : {}),
    }),
    prompts: testPrompts('你是测试助手'),
    store,
    fileStore: createMemoryFileStore(),
    logger,
    conversationId,
    tools: installTools([tool('alpha'), tool('beta'), tool('gamma')], {}).tools,
  });
  opened.push(conversation);
  const round = async (text: string, options: ReplyOptions = {}) => {
    await conversation.append({ author: alice, text, createdAt: '2026-11-20T02:00:00.000Z' });
    const chunks: MessageChunk[] = [];
    for await (const chunk of conversation.reply(options)) chunks.push(chunk);
    return chunks;
  };
  return { storage, store, conversation, entries, round };
}

describe('回复前问一次', () => {
  it('另加的几块按给的先后排在记忆那一块后面，各是一条 user 消息；前面的和不问时逐字相同；不进历史、不进流', async () => {
    const plain = scripted(answer('好'));
    await (await setup({ model: plain, memories: ['回答尽量简短'] })).round('早上好');
    const model = scripted(answer('好'));
    const s = await setup({ model, memories: ['回答尽量简短'] });
    const asked: Array<readonly string[]> = [];

    const chunks = await s.round('早上好', {
      prepare: async ({ tools }) => {
        asked.push(tools);
        return { tail: ['第一块', '第二块'] };
      },
    });

    expect(asked).toEqual([['alpha', 'beta', 'gamma']]);
    const request = requestLinesOf(model, 0);
    expect(request.slice(0, -2)).toEqual(requestLinesOf(plain, 0));
    expect(request.at(-3)).toContain('<memory>');
    expect(request.slice(-2)).toEqual(['user: 第一块', 'user: 第二块']);
    const stored = JSON.stringify(await s.store.list());
    expect(stored).not.toContain('第一块');
    expect(JSON.stringify(chunks)).not.toContain('第一块');
  });

  it('去掉的工具这一次不发，下一次照旧；只认这一次清单里有的，不能加', async () => {
    const model = scripted(answer('一'), answer('二'));
    const s = await setup({ model });

    await s.round('第一句', {
      prepare: async () => ({ removeTools: ['beta', 'nosuch'] }),
    });
    await s.round('第二句');

    expect(toolsOf(model, 0)).toEqual(['alpha', 'gamma']);
    expect(toolsOf(model, 1)).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('全去掉时请求里没有工具定义', async () => {
    const model = scripted(answer('好'));
    const s = await setup({ model });
    await s.round('你好', { prepare: async () => ({ removeTools: ['alpha', 'beta', 'gamma'] }) });
    expect(model.doStreamCalls[0]!.tools ?? []).toEqual([]);
  });

  it('这一次的每一步、每次重试都带同一块，位置不变；只问一次', async () => {
    const model = scripted(
      calls(toolCall('alpha')),
      httpError(500, { body: '{"error":{"message":"status 500"}}' }),
      answer('好'),
    );
    const s = await setup({ model, maxRetries: 1 });
    let asked = 0;

    await s.round('查一下', {
      prepare: async () => {
        asked++;
        return { tail: ['插件的块'], removeTools: ['gamma'] };
      },
    });

    expect(asked).toBe(1);
    expect(model.doStreamCalls).toHaveLength(3);
    const first = requestLinesOf(model, 0);
    expect(first.at(-1)).toBe('user: 插件的块');
    // 第二步：前一步的请求是前缀，助手的调用和工具结果接在后面
    for (const index of [1, 2]) {
      const request = requestLinesOf(model, index);
      expect(request.slice(0, first.length)).toEqual(first);
      expect(request.slice(first.length)).toEqual([
        'assistant: <call alpha>',
        'tool: <result alpha>',
      ]);
      expect(toolsOf(model, index)).toEqual(['alpha', 'beta']);
    }
  });

  it('抛错时当作没有要求，记一行，回复照常', async () => {
    const model = scripted(answer('好'));
    const s = await setup({ model });

    await s.round('你好', {
      prepare: async () => {
        throw new Error('坏了');
      },
    });

    expect(toolsOf(model, 0)).toEqual(['alpha', 'beta', 'gamma']);
    expect(requestLinesOf(model, 0).at(-1)).toContain('你好');
    expect(s.entries.filter((entry) => entry.msg === 'reply.prepare_failed')).toHaveLength(1);
    expect((await s.store.list()).at(-1)?.role).toBe('assistant');
  });

  it('问的时候中止：不等它，不发请求，以中止结束', async () => {
    const model = scripted(answer('好'));
    const s = await setup({ model });
    const abort = new AbortController();

    const chunks = await s.round('你好', {
      abortSignal: abort.signal,
      prepare: () => {
        setTimeout(() => abort.abort(), 10);
        return new Promise(() => {});
      },
    });

    expect(model.doStreamCalls).toHaveLength(0);
    expect(chunks.some((chunk) => chunk.type === 'abort')).toBe(true);
  });
});

describe('最后定一次发给模型的工具（设置的 arrangeTools）', () => {
  it('问过要求以后才定：看得到哪些还在；换成同名的别的定义照换的发、照换的执行；钩子看到的是换之前的', async () => {
    const model = scripted(calls(toolCall('beta')), answer('好'), answer('好'));
    const given: string[][] = [];
    const swapped: ToolDefinition = { ...tool('beta'), description: '换过的', execute: () => '换' };
    const s = await setup({
      model,
      arrangeTools: (tools) => {
        given.push(tools.map(({ definition }) => definition.name));
        if (!tools.some(({ definition }) => definition.name === 'gamma')) return tools;
        return tools
          .filter(({ definition }) => definition.name !== 'alpha')
          .map((one) => (one.definition.name === 'beta' ? { ...one, definition: swapped } : one));
      },
    });
    const asked: Array<readonly string[]> = [];

    await s.round('你好', {
      prepare: async ({ tools }) => {
        asked.push(tools);
        return {};
      },
    });
    await s.round('你好', { prepare: async () => ({ removeTools: ['gamma'] }) });

    expect(asked).toEqual([['alpha', 'beta', 'gamma']]);
    expect(toolsOf(model, 0)).toEqual(['beta', 'gamma']);
    expect(model.doStreamCalls[0]!.tools![0]).toMatchObject({ description: '换过的' });
    expect(JSON.stringify(model.doStreamCalls[1]!.prompt.at(-1))).toContain('"换"');
    // 第二次回复：gamma 被要求去掉了，照原来的发
    expect(toolsOf(model, 2)).toEqual(['alpha', 'beta']);
    expect(given).toEqual([
      ['alpha', 'beta', 'gamma'],
      ['alpha', 'beta'],
    ]);
  });

  it('一次回复只定一次，几步、重试都用同一份；摘要的请求也经过它', async () => {
    const model = scripted(
      calls(toolCall('alpha')),
      httpError(500, { body: '{"error":{"message":"status 500"}}' }),
      answer('好'),
      answer('摘要'),
    );
    let times = 0;
    const s = await setup({
      model,
      maxRetries: 1,
      arrangeTools: (tools) => {
        times++;
        return tools.slice(0, 2);
      },
    });

    await s.round('查一下');
    expect(times).toBe(1);
    await s.conversation.compact({ by: alice });

    expect(model.doStreamCalls).toHaveLength(4);
    for (const index of [0, 1, 2, 3]) expect(toolsOf(model, index)).toEqual(['alpha', 'beta']);
  });
});
