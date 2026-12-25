import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  defineTool,
  installTools,
  runWorker,
  TextAndImages,
  type Message,
  type MessageChunk,
} from '../core/index.js';
import { createMemoryStore } from '../core/storage/memory.js';
import { fixedSettings, logsOf, readAll, recordingLogger, until } from '../core/test-kit.js';
import { testPrompts } from '../core/test-prompts.js';
import { closeAll } from '../net/test-server.js';
import { createStreamParts } from './stream-parts.js';
import type { LivePart } from './types.js';
import {
  callsTool,
  delta,
  errorThenMore,
  goesOn,
  inTurn,
  parts,
  refuses,
  reports,
  says,
  startSource,
  timeouts,
  unreadableFiles,
  type Received,
  type Respond,
  type Started,
} from './test-sources.js';

// 说到一半重来、换来源时，只有作废的那半截收回：做完的步、重来以后说完的都留在历史里，前端也看得到，下一轮照样发给模型。
// 有几家来源时，前面几家都失败，用到最后一家

afterAll(closeAll);

const alice = { id: 'u1', name: 'Alice' };
const names = ['主网关', '备用', '第三家'];
const overloaded = { message: 'Overloaded', code: 529 };

/** 说一句话，再调一次工具 */
const speaksAndCalls: Respond = (response, send) => {
  send(delta({ content: '先摇铃' }));
  callsTool(response, send);
};
/** 回了 200，一直不出字 */
const silent: Respond = (response) => {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.write(': keep-alive\n\n');
};
/** 起 answers.length 家来源，各自依次照给的回；ended 以后都回「在」 */
async function start(answers: readonly (readonly Respond[])[]) {
  let ended = false;
  const started = await Promise.all(
    answers.map((each, at) => {
      const next = inTurn(...each);
      return startSource(names[at]!, () => (ended ? says('在') : next()));
    }),
  );
  return { started, end: () => void (ended = true) };
}

function open(started: readonly Started[]) {
  const { sources, model, tools, rings } = parts(started);
  const store = createMemoryStore();
  const conversation = createConversation({
    settings: fixedSettings({ model, sources, maxRetries: 2, timeouts, curateTools: ['ring'] }),
    prompts: testPrompts('你是测试助手'),
    store,
    conversationId: 'c1',
    logger: recordingLogger().logger,
    tools,
  });
  const ask = async (text: string, abortSignal?: AbortSignal) => {
    await conversation.append({ author: alice, text });
    return readAll(conversation.reply(abortSignal ? { abortSignal } : {}));
  };
  return { conversation, store, ask, rings };
}

const spoken = (part: { type: string; text?: string; output?: unknown }) =>
  part.type === 'text' ? [part.text] : part.type === 'tool-ring' ? [`工具：${part.output}`] : [];
/** 历史里她的回复：各步的话和工具结果 */
const saved = (messages: readonly Message[]) =>
  messages
    .filter(({ role }) => role === 'assistant')
    .map((message) => message.parts.flatMap(spoken));

/** 前端照各段收下来、最后留着的（「此刻」用的那一套） */
function shown(chunks: readonly MessageChunk[]) {
  const live: LivePart[] = [];
  const stream = createStreamParts({
    parts: live,
    changed: () => {},
    now: () => '',
    redact: (text) => text,
    summarize: Object.assign(() => undefined, { title: () => undefined }),
  });
  for (const chunk of chunks) stream.apply(chunk);
  return live.flatMap((part) =>
    part.type === 'text' ? [part.text] : part.type === 'tool' ? [`工具：${part.output?.text}`] : [],
  );
}

/** 这一次请求里她说过的、调过的工具和结果 */
const sent = ({ messages }: Received) =>
  messages.flatMap((message) => [
    ...(message.role === 'assistant' && message.content ? [message.content] : []),
    ...(message.tool_calls ? ['调用'] : []),
    ...(message.role === 'tool' ? [`工具：${message.content}`] : []),
  ]);

describe.concurrent.each([
  // 只有一家时，等不到第一段输出不重来，直接失败
  ['流里报错', 1],
  ['流里报错', 2],
  ['流里报错', 3],
  ['一直不出字', 2],
  ['一直不出字', 3],
])('做完的步留着：第 2 步一个字没有就%s，共 %i 家', (failure, count) => {
  it.each(['被中止', '也等不到输出'])('重来的那次%s', async (ending) => {
    const failing = failure === '一直不出字' ? [silent] : [reports(overloaded)];
    const last = count === 1 ? [speaksAndCalls, ...failing, silent] : [silent];
    const { started, end } = await start(
      [[speaksAndCalls, ...failing], failing, failing].slice(0, count - 1).concat([last]),
    );
    const { conversation, ask, rings } = open(started);
    const controller = new AbortController();
    const reply = ask('摇一下铃', controller.signal);
    if (ending === '被中止') {
      const { received } = started.at(-1)!;
      await until(() => received.length === (count === 1 ? 3 : 1));
      await new Promise((resolve) => setTimeout(resolve, 50));
      controller.abort();
    }
    const chunks = await reply;

    const done = ['先摇铃', '工具：响了 1 次'];
    expect(saved(await conversation.messages())).toEqual([done]);
    expect(shown(chunks)).toEqual(done);
    // 重来、换来源照样提示
    const notices = chunks.filter(({ type }) => type === 'data-retry' || type === 'data-switch');
    const retries = failure === '一直不出字' ? 0 : 2;
    expect(notices).toHaveLength(count === 1 ? 1 : (count - 1) * (retries + 1));

    end();
    await ask('再说一句');
    expect(sent(started[0]!.received.at(-1)!)).toEqual([
      '先摇铃',
      '调用',
      done[1],
      ending === '被中止' ? '（回复被中止）' : '（回复出错中断）',
    ]);
    expect(rings()).toBe(1);
  });
});

describe.concurrent.each([1, 2, 3])('流里报错、后面还有字，共 %i 家', (count) => {
  /** 前面几家都试满，最后一家重来两次才说完第 1 步，第 2 步重来一次 */
  const answers = (last: readonly Respond[]) =>
    [[errorThenMore], [errorThenMore]].slice(0, count - 1).concat([[...last]]);

  it('重来以后说完的留着，工具只执行一次', async () => {
    const { started, end } = await start(
      answers([errorThenMore, errorThenMore, speaksAndCalls, errorThenMore, says('铃响了')]),
    );
    const { conversation, ask, rings } = open(started);
    const chunks = await ask('摇一下铃');

    const done = ['先摇铃', '工具：响了 1 次', '铃响了'];
    expect(saved(await conversation.messages())).toEqual([done]);
    expect(shown(chunks)).toEqual(done);
    expect(chunks.at(-1)).toMatchObject({ type: 'finish' });

    end();
    await ask('再说一句');
    expect(sent(started[0]!.received.at(-1)!)).toEqual(['先摇铃', '调用', done[1], '铃响了']);
    expect(rings()).toBe(1);
  });

  it('整理记忆、摘要照常做完', async () => {
    // 第一句正常，之后第一家一直报错
    const [first, ...rest] = answers([
      errorThenMore,
      callsTool,
      errorThenMore,
      says('不用再整理'),
      errorThenMore,
      says('摘要写好了'),
    ]);
    const { started } = await start([[says('在'), ...first!], ...rest]);
    const { conversation, ask, rings, store } = open(started);
    await ask('在吗');
    expect((await conversation.compact({ by: alice })).result).toBe('compacted');
    expect(rings()).toBe(1);
    const { received } = started.at(-1)!;
    expect(sent(received.at(-3)!)).toEqual(['在', '调用', '工具：响了 1 次']);
    expect(sent(received.at(-1)!)).toEqual(['在']);
    expect((await store.currentSegment()).priorSummary).toBe('摘要写好了');
  });

  it('worker：结论完整，工具只执行一次；断了再接着做时，做完的步还在', async () => {
    const { started } = await start(
      answers([errorThenMore, speaksAndCalls, errorThenMore, silent, says('甲是乙')]),
    );
    const { sources, model, tools, rings } = parts(started);
    const { logger, entries } = recordingLogger();
    const result = await runWorker({
      conversation: { id: 'c1' },
      replyId: 'reply-1',
      triggers: [],
      store: createMemoryStore(),
      settings: { model, sources, maxRetries: 2, timeouts: { ...timeouts, toolMs: 1000 } },
      prompts: testPrompts('你是测试助手'),
      instructions: '查清楚甲',
      tools,
      timeoutMs: 60_000,
      logger,
    });
    expect(result).toMatchObject({ outcome: 'completed', conclusion: '甲是乙' });
    expect(rings()).toBe(1);
    expect(logsOf(entries, 'worker.interrupted')).toHaveLength(1);
    expect(sent(started.at(-1)!.received.at(-1)!)).toEqual(['先摇铃', '调用', '工具：响了 1 次']);
  });
});

describe.concurrent.each([1, 2])('流里报了错、不再重来：就此停下，共 %i 家', (count) => {
  /** 最后一家依次照 answers 回，前面的 key 不对 */
  const lastOne = async (...answers: Respond[]) => {
    const { started } = await start([[refuses(401)], answers].slice(2 - count));
    return { started, last: started.at(-1)! };
  };
  const failures = count === 1 ? ['interrupted'] : ['auth', 'interrupted'];

  it.each(Object.entries(goesOn))(
    '%s：回复马上失败，工具不执行、不走下一步；做完的步在历史里，下一次带着',
    async (name, { broken, message }) => {
      const { started, last } = await lastOne(speaksAndCalls, broken, broken, broken, says('在'));
      const { conversation, store, ask, rings } = open(started);
      const chunks = await ask('摇一下铃');

      expect(chunks).toContainEqual(
        expect.objectContaining({
          type: 'error',
          errorText: count === 1 ? message : `主网关：API key 无效或无权限；备用：${message}`,
        }),
      );
      expect(last.received).toHaveLength(4);
      const done = ['先摇铃', '工具：响了 1 次'];
      expect(saved(await conversation.messages())).toEqual([done]);
      const [call] = await store.calls();
      expect(call).toMatchObject({ outcome: 'failed', attempts: count + 3, steps: 2 });
      expect(call!.sources!.map(({ failure }) => failure)).toEqual(failures);
      if (name === '不关连接') await until(() => last.cut() === 3);

      await ask('再说一句');
      expect(sent(last.received.at(-1)!)).toEqual(['先摇铃', '调用', done[1], '（回复出错中断）']);
      expect(rings()).toBe(1);
    },
  );

  it.each(Object.entries(goesOn))('%s：整理记忆就此失败，照常写摘要', async (name, { broken }) => {
    const { started, last } = await lastOne(says('在'), broken, broken, broken, says('摘要'));
    const { conversation, store, ask, rings } = open(started);
    await ask('摇一下铃');
    expect((await conversation.compact({ by: alice })).result).toBe('compacted');

    expect(rings()).toBe(0);
    expect(last.received).toHaveLength(5);
    const calls = await store.calls();
    expect(calls.map(({ purpose, outcome }) => [purpose, outcome])).toEqual([
      ['reply', 'completed'],
      ['curate', 'failed'],
      ['summary', 'completed'],
    ]);
    expect(calls[1]).toMatchObject({ attempts: count + 2, steps: 1 });
    expect(calls[1]!.sources!.at(-1)!.failure).toBe('interrupted');
    if (name === '不关连接') await until(() => last.cut() === 3);
  });

  it.each(Object.entries(goesOn))(
    '%s：worker 重做这一步，工具没有执行过，这一步什么都不留',
    async (name, { broken, message }) => {
      const { started, last } = await lastOne(callsTool, broken, says('甲是乙'));
      const { sources, model, tools, rings } = parts(started);
      const { logger, entries } = recordingLogger();
      const store = createMemoryStore();
      const result = await runWorker({
        conversation: { id: 'c1' },
        replyId: 'reply-1',
        triggers: [],
        store,
        settings: { model, sources, maxRetries: 0, timeouts: { ...timeouts, toolMs: 1000 } },
        prompts: testPrompts('你是测试助手'),
        instructions: '查清楚甲',
        tools,
        timeoutMs: 60_000,
        logger,
      });
      expect(result).toMatchObject({ outcome: 'completed', conclusion: '甲是乙' });
      expect(rings()).toBe(1);
      expect(last.received).toHaveLength(3);
      expect(last.received[2]!.messages).toEqual(last.received[1]!.messages);
      expect(logsOf(entries, 'worker.interrupted')).toMatchObject([
        { fields: { step: 2, error: { message } } },
      ]);
      expect(await store.calls()).toMatchObject([{ outcome: 'completed', steps: 2 }]);
      if (name === '不关连接') await until(() => last.cut() === 1);
    },
  );
});

describe('worker：这一步的工具开始执行过、随后失败了，不接着做', () => {
  const photo = {
    data: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    mediaType: 'image/png',
  };
  const callsBoth: Respond = (response, send) => {
    const calls = ['snap', 'note'].map((name, index) => ({
      index,
      id: `call-${name}`,
      type: 'function',
      function: { name, arguments: '{}' },
    }));
    send(delta({ tool_calls: calls }));
    send(delta({}, 'tool_calls'));
    response.end('data: [DONE]\n\n');
  };

  it.each([
    ['一次', 1],
    ['一直', Infinity],
  ])('拍的图存好以后%s读不出来：同一步的工具各执行一次', async (_, times) => {
    const only = await startSource('主网关', ({ step }) => (step === 1 ? callsBoth : says('好了')));
    const ran: string[] = [];
    const input = z.object({});
    const define = (name: string, output: unknown) =>
      defineTool({
        name,
        description: name,
        input,
        execute: () => {
          ran.push(name);
          return Promise.resolve(output);
        },
      });
    const { logger, entries } = recordingLogger();
    const store = createMemoryStore();
    const shown: string[] = [];
    const result = await runWorker({
      conversation: { id: 'c1' },
      replyId: 'reply-1',
      triggers: [],
      store,
      settings: {
        model: only.source.model,
        maxRetries: 2,
        timeouts: { ...timeouts, toolMs: 1000 },
      },
      prompts: testPrompts('你是测试助手'),
      instructions: '拍一张，记下来',
      tools: installTools(
        [
          define('snap', new TextAndImages({ text: '拍好了', images: [photo] })),
          define('note', '记下了'),
        ],
        {},
      ).tools,
      fileStore: unreadableFiles(times),
      watcher: {
        begin: () => {},
        attempt: () => (chunk) => {
          if (chunk.type === 'tool-output-available') shown.push(chunk.toolCallId);
        },
        done: (step, kept) => void shown.push(`第 ${step} 步 ${kept.length}`),
      },
      timeoutMs: 60_000,
      logger,
    });

    expect(result).toEqual({
      workerId: result.workerId,
      outcome: 'failed',
      reason: '请求模型失败',
    });
    expect(ran).toEqual(['snap', 'note']);
    expect(only.received).toHaveLength(1);
    expect(logsOf(entries, 'worker.interrupted')).toEqual([]);
    expect(logsOf(entries, 'worker.failed')).toMatchObject([
      { fields: { ranTools: true, error: { message: 'EMFILE: too many open files' } } },
    ]);
    // 执行过的照样看得到
    expect(shown.at(-1)).toBe('第 1 步 1');
    expect(new Set(shown.slice(0, -1))).toEqual(new Set(['call-snap', 'call-note']));
    expect((await store.toolCalls()).map(({ tool, outcome }) => [tool, outcome]).sort()).toEqual([
      ['note', 'completed'],
      ['snap', 'completed'],
    ]);
  });
});
