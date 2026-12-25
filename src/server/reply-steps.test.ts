import { afterAll, describe, expect, it } from 'vitest';
import { createConversation, runWorker, type Message, type MessageChunk } from '../core/index.js';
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
  inTurn,
  parts,
  reports,
  says,
  startSource,
  timeouts,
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
