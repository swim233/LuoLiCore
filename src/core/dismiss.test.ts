import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createMemoryStorage,
  defineTool,
  editMessage,
  installTools,
  type Conversation,
  type ConversationStore,
  type Message,
  type MessageMetadata,
  type ReplyLink,
} from './index.js';
import { createContextReader } from './dismissed.js';
import { createMemoryStore } from './storage/memory.js';
import {
  advance,
  afterTicks,
  calls,
  gate,
  lags,
  logsOf,
  promptOf,
  readAll,
  textParts,
  toolCall,
  unauthorized,
  until,
  type CallOptions,
} from './test-kit.js';
import {
  alice,
  messageTextsOf,
  opened,
  setupConversation,
  systemOf,
  tagged,
  type SetupOptions,
} from './test-segments.js';
import { summaryInstruction, summarySection, wholeSegmentScope } from './test-prompts.js';

// 把一条消息移出上下文（Conversation 的 dismiss）：移除什么、之后的请求里没有它、和切段的先后。开着图片的描述时的在
// caption-view.test.ts，估算在 context-usage.test.ts、context-size.test.ts，正忙、关闭以后在 compact-clear.test.ts

const bob = { id: 'u-bob', name: 'Bob' };
/** 执行的人 */
const carol = { id: 'u-carol', name: 'Carol', username: '@carol' };

const start = '2026-10-30T06:02:00.000Z';
let originalTz: string | undefined;
beforeAll(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(start) });
});
afterEach(async () => {
  for (const conversation of opened.splice(0)) await conversation.close();
  vi.useRealTimers();
});

const png = (seed: number) => ({
  data: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed]),
  mediaType: 'image/png',
});

const dice = defineTool({
  name: 'dice',
  description: '掷一个骰子',
  input: z.object({ note: z.string() }),
  execute: async () => '工具的结果四点',
});
const { tools } = installTools([dice], {});

/** 一次请求里 system 以外的全部内容写成一串字，用来搜原文 */
const bodyOf = (call: CallOptions | undefined) =>
  JSON.stringify((call?.prompt ?? []).filter((message) => message.role !== 'system'));

/** 装好的会话，多几个说话、移除的简写 */
function setup(options: SetupOptions) {
  const t = setupConversation(options);
  const { conversation } = t;
  /** Alice 说一句，平台消息 id 是 platformMessageId */
  const say = (text: string, platformMessageId?: string, more: object = {}) =>
    conversation.append({
      author: alice,
      text,
      ...(platformMessageId === undefined ? {} : { platformMessageId }),
      ...more,
    });
  /** Bob 回复平台消息 id 是 to 的那条，被回复的内容是 quoted，里面藏着 links */
  const replyTo = (to: string, quoted: string, text: string, links?: ReplyLink[]) =>
    conversation.append({
      author: bob,
      text,
      replyTo: {
        name: 'Alice',
        uid: 'u-alice',
        username: '@alice',
        createdAt: start,
        text: quoted,
        ...(links ? { links } : {}),
        platformMessageId: to,
      },
    });
  const reply = () => readAll(conversation.reply());
  const dismiss = (platformMessageId: string) =>
    conversation.dismiss({ platformMessageId, by: carol });
  return { ...t, say, replyTo, reply, dismiss };
}

/** 历史里最后一条助手消息 */
const lastReply = async (conversation: Conversation) =>
  (await conversation.messages()).findLast((message) => message.role === 'assistant')!;

/** 回复了被移除的那条以后，标签里只剩这些 */
const bareReply = (text: string, time = '2026-10-30 14:02') =>
  `<message from="Bob" uid="u-bob" time="${time} 周五" reply_to="Alice" reply_uid="u-alice" reply_username="@alice" reply_time="2026-10-30 14:02">\n${text}\n</message>`;

describe('移除一条用户消息、一个相册', () => {
  it('一条带图的消息：下一次请求里没有正文和图；数据都在，只多了标记；记一行日志，不带正文和执行人的名字', async () => {
    const { model, store, entries, say, round, reply, dismiss } = setup({
      turns: ['答1', '答2', '答3'],
    });
    await round('第1句');
    const target = await say('要移除的正文', '11', { files: [png(1)] });
    await reply();
    expect(bodyOf(model.doStreamCalls[1])).toContain('要移除的正文');
    advance(60_000);
    const segment = await store.currentSegment();

    expect(await dismiss('11')).toEqual({ result: 'dismissed', kind: 'message' });

    await round('第3句');
    expect(messageTextsOf(model, 2)).toEqual([
      tagged('第1句'),
      '答1',
      '答2',
      tagged('第3句', '2026-10-30 14:03'),
    ]);
    // 不开新的一段：system、session id 都不变
    expect(systemOf(model, 2)).toBe(systemOf(model, 1));
    expect(await store.currentSegment()).toEqual(segment);
    expect(await store.get(target.id)).toEqual({
      ...target,
      metadata: {
        ...target.metadata,
        dismissed: { at: '2026-10-30T06:03:00.000Z', by: { id: 'u-carol', name: 'Carol' } },
      },
    });
    expect(logsOf(entries, 'dismiss.end').map((entry) => entry.fields)).toEqual([
      {
        conversationId: 'c1',
        modelId: model.modelId,
        byId: 'u-carol',
        result: 'dismissed',
        kind: 'message',
        messageId: target.id,
        seq: 3,
      },
    ]);
  });

  // 22 是视频：没有图，只在全部各条的 id 里有。以前存的相册没有记全部各条的
  const album = { albumMessageIds: ['20', '21', '22'] };
  it.each([
    ['第一条', '20', album],
    ['中间一条', '21', album],
    ['没有图的一条', '22', album],
    ['中间一条（以前存的相册）', '21', {}],
  ])('相册按%s的 id：整个相册连同说明文字都移除', async (_name, id, recorded) => {
    const { model, say, reply, dismiss } = setup({ turns: ['答1'] });
    await say('相册的说明', '20', {
      files: [
        { ...png(1), platformMessageId: '20' },
        { ...png(2), platformMessageId: '21' },
      ],
      ...recorded,
    });

    expect(await dismiss(id)).toEqual({ result: 'dismissed', kind: 'album' });

    await say('后来的');
    await reply();
    expect(messageTextsOf(model, 0)).toEqual([tagged('后来的')]);
  });

  it('移除以后又被编辑：仍然不带', async () => {
    const { model, store, say, reply, dismiss } = setup({ turns: ['答1'] });
    await say('原来的', '11');
    await dismiss('11');
    await editMessage(store, { platformMessageId: '11', text: '改过的', editedAt: start });

    await say('后来的');
    await reply();
    expect(messageTextsOf(model, 0)).toEqual([tagged('后来的')]);
  });
});

describe('移除助手的回复', () => {
  it.each(['31', '32', '33'])(
    '正常完成的，按它发出的哪一条（%s）都行：整条都移除，连同工具调用和结果；回复了其中任何一条的不带内容',
    async (id) => {
      const { conversation, model, say, reply, dismiss } = setup({
        turns: [
          { parts: calls(textParts('我掷一个'), toolCall('dice', { note: '参数里的字' })) },
          '掷出来了',
          '答2',
        ],
        tools,
      });
      await say('掷骰子');
      await reply();
      const { id: replyId } = await lastReply(conversation);
      // 分两次给，有重复的
      await conversation.recordSent(replyId, ['31', '32']);
      await conversation.recordSent(replyId, ['32', '33']);
      expect((await lastReply(conversation)).metadata?.sentMessageIds).toEqual(['31', '32', '33']);
      const replyToHer = (platformMessageId: string, text: string) =>
        conversation.append({
          author: bob,
          text,
          replyTo: {
            name: '洛璃',
            assistant: true,
            createdAt: start,
            text: '掷出来了',
            platformMessageId,
          },
        });
      await replyToHer('31', '移除以前回复的');

      expect(await dismiss(id)).toEqual({ result: 'dismissed', kind: 'reply' });
      expect(await conversation.inContext(replyId)).toBe(false);

      await replyToHer('33', '移除以后回复的');
      await say('后来的');
      await reply();
      const bare = (text: string) =>
        `<message from="Bob" uid="u-bob" time="2026-10-30 14:02 周五" reply_to="你" reply_time="2026-10-30 14:02">\n${text}\n</message>`;
      expect(messageTextsOf(model, 2)).toEqual([
        tagged('掷骰子'),
        bare('移除以前回复的'),
        bare('移除以后回复的'),
        tagged('后来的'),
      ]);
    },
  );

  it.each([
    ['出错中断的', 'failed'],
    ['被中止的', 'aborted'],
  ] as const)('%s：留在历史里的那几步也都移除', async (_name, ended) => {
    const never = gate();
    const { conversation, model, say, reply, dismiss } = setup({
      turns: [
        { parts: calls(textParts('我掷一个'), toolCall('dice', { note: '参数里的字' })) },
        ended === 'failed' ? unauthorized() : { text: '说不完', gate: never.wait() },
        '答2',
      ],
      tools,
    });
    await say('掷骰子');
    const controller = new AbortController();
    const replying = readAll(conversation.reply({ abortSignal: controller.signal }));
    if (ended === 'aborted') {
      await until(() => model.doStreamCalls.length === 2);
      controller.abort();
    }
    await replying;
    const stopped = await lastReply(conversation);
    expect(stopped.metadata?.[ended]).toBe(true);
    await conversation.recordSent(stopped.id, ['31']);

    expect(await dismiss('31')).toEqual({ result: 'dismissed', kind: 'reply' });

    await say('后来的');
    await reply();
    expect(messageTextsOf(model, 2)).toEqual([tagged('掷骰子'), tagged('后来的')]);
  });

  it('补记发出的 id 以后，请求和没有补记的逐字节相同', async () => {
    const requests = async (record: boolean) => {
      const { conversation, model, say, reply } = setup({
        turns: [
          { parts: calls(textParts('我掷一个'), toolCall('dice', { note: '参数里的字' })) },
          '掷出来了',
          '答2',
        ],
        tools,
      });
      await say('掷骰子');
      await reply();
      if (record) await conversation.recordSent((await lastReply(conversation)).id, ['31', '32']);
      await say('后来的');
      await reply();
      expect((await conversation.messages())[1]!.metadata?.sentMessageIds).toEqual(
        record ? ['31', '32'] : undefined,
      );
      return model.doStreamCalls.map((call) => JSON.stringify([call.prompt, call.tools]));
    };
    const recorded = await requests(true);
    expect(recorded).toHaveLength(3);
    expect(recorded).toEqual(await requests(false));
  });

  it('补记发出的 id：没写进历史的回复、不是助手的消息，什么都不做；移除以后才补上的，回复它的也不带内容', async () => {
    const { conversation, model, store, say, replyTo, round, reply, dismiss } = setup({
      turns: ['说了很长一段', '答2'],
    });
    await round('第1句');
    const [said] = await conversation.messages();
    const { id } = await lastReply(conversation);
    await conversation.recordSent('没有这条回复', ['90']);
    await conversation.recordSent(said!.id, ['91']);
    expect(await store.get(said!.id)).toEqual(said);

    await conversation.recordSent(id, ['31']);
    await dismiss('31');
    await conversation.recordSent(id, ['32']);
    await replyTo('32', '说了很长一段', '这段是什么');
    await say('后来的');
    await reply();
    expect(messageTextsOf(model, 1)).toEqual([
      tagged('第1句'),
      bareReply('这段是什么'),
      tagged('后来的'),
    ]);
  });
});

describe('没有东西要移除', () => {
  it('没有记录、早已移除过（换了段也是）、不在当前段（带不带摘要）：各有各的结果，什么都不改', async () => {
    const { conversation, store, entries, round, say, dismiss } = setup({
      turns: ['答1', '摘要'],
    });
    await say('第1句', '11');
    await round('第2句');
    await say('第3句', '13');
    // 事件没有平台消息 id，它的正文里有这个数字也认不到
    await conversation.append({ event: { type: 'plugin', plugin: 'helper' }, text: '"99"' });
    expect(await dismiss('99')).toEqual({ result: 'not-found' });
    expect(await dismiss('13')).toMatchObject({ result: 'dismissed' });
    const before = await store.list();
    expect(await dismiss('13')).toEqual({ result: 'already-dismissed' });

    await conversation.compact({ by: bob });
    expect(await dismiss('11')).toEqual({ result: 'not-in-context', summary: true });
    expect(await dismiss('13')).toEqual({ result: 'already-dismissed' });
    await conversation.clear({ by: bob });
    expect(await dismiss('11')).toEqual({ result: 'not-in-context', summary: false });

    expect(await store.list()).toEqual(before);
    expect(logsOf(entries, 'dismiss.end').map((entry) => entry.fields.result)).toEqual([
      'not-found',
      'dismissed',
      'already-dismissed',
      'not-in-context',
      'already-dismissed',
      'not-in-context',
    ]);
  });
});

describe('别的消息回复了移除的那条', () => {
  it('移除以前、以后回复的，切了段以后才回复的：只留是谁、什么时候，藏着的网址也不带；回复别的消息的照旧', async () => {
    const { conversation, model, say, replyTo, reply, dismiss } = setup({ turns: ['答1', '答2'] });
    // 她看不到的网址本来要写进 reply_text（见 reply-links.ts）
    const links = [{ text: '来源', url: 'https://example.com/p/1' }];
    await say('要移除的正文', '11');
    await say('留着的正文', '12');
    await replyTo('11', '要移除的正文', '以前回复的', links);
    await dismiss('11');
    await replyTo('11', '要移除的正文', '以后回复的', links);
    await replyTo('12', '留着的正文', '回复别的', links);
    await reply();
    expect(messageTextsOf(model, 0)).toEqual([
      tagged('留着的正文'),
      bareReply('以前回复的'),
      bareReply('以后回复的'),
      bareReply('回复别的').replace(
        '14:02">',
        '14:02" reply_text="留着的正文 [来源](https://example.com/p/1)">',
      ),
    ]);

    // 被移除的那条不在当前段里了
    await conversation.clear({ by: bob });
    await replyTo('11', '要移除的正文', '切段以后回复的', links);
    await reply();
    expect(messageTextsOf(model, 1)).toEqual([bareReply('切段以后回复的')]);
  });

  it('自动压缩把两条切到两段里：在后一段里的照样不带内容；留最近几条照看得见的数', async () => {
    const { conversation, model, store, say, replyTo, reply, dismiss } = setup({
      turns: ['答1', { text: '答2', input: 1000 }, '压缩后的摘要', '答3'],
      segments: { compressTokens: 100, keepMessages: 3 },
    });
    await say('第1句', '11');
    await reply();
    advance(3 * 60_000);
    await say('要移除的正文', '12');
    await replyTo('12', '要移除的正文', '回复它的');
    await say('也要移除的', '13');
    await dismiss('12');
    await dismiss('13');
    await say('第2句', '14');
    await reply();
    await until(async () => (await store.currentSegment()).startReason === 'compress');

    // 看得见的最后 3 条是「回复它的」「第2句」「答2」：新段从「回复它的」（序号 4）开始
    expect((await store.currentSegment()).startSeq).toBe(4);
    expect(bodyOf(model.doStreamCalls[2])).not.toContain('要移除的正文');
    expect(bodyOf(model.doStreamCalls[2])).not.toContain('也要移除的');
    await say('第3句');
    await reply();
    expect(messageTextsOf(model, 3)).toEqual([
      bareReply('回复它的', '2026-10-30 14:05'),
      tagged('第2句', '2026-10-30 14:05'),
      '答2',
      tagged('第3句', '2026-10-30 14:05'),
    ]);
    expect(await conversation.messages()).toHaveLength(9);
  });

  it('被回复的只照名单留几项：以后 replyTo 加了别的字段也不带出去', async () => {
    const store = createMemoryStore();
    const target = {
      name: '洛璃',
      uid: '7',
      username: '@luoli',
      assistant: true as const,
      createdAt: start,
      platformMessageId: '31',
    };
    const add = (id: string, metadata: Partial<MessageMetadata>, role: Message['role'] = 'user') =>
      store.add({ id, role, metadata: { createdAt: start, ...metadata }, parts: [] });
    await add('a1', { sentMessageIds: ['31'] }, 'assistant');
    const content = {
      text: '原文',
      images: [{ url: 'luoli-file:a' }],
      links: [{ text: '来源', url: 'https://example.com/p/1' }],
      later: '以后加的',
    };
    await add('u1', { replyTo: { ...target, ...content } });

    const context = createContextReader(store);
    await context.dismiss('a1', { at: start, by: carol });

    const { messages } = await context.read();
    expect(messages.map((message) => message.metadata?.replyTo)).toEqual([target]);
  });
});

describe('移除的同时，别处也在改这一条', () => {
  it('编辑：不管差几拍，标记和新的正文都在', async () => {
    const outcomes = [];
    for (const lag of lags) {
      const { store, say, dismiss } = setup({ turns: [] });
      const { id } = await say('原来的', '11');
      const edit = { platformMessageId: '11', text: '改过的', editedAt: start };
      const [{ result }] = await Promise.all([
        dismiss('11'),
        afterTicks(lag).then(() => editMessage(store, edit)),
      ]);
      const saved = await store.get(id);
      const marked = saved?.metadata?.dismissed !== undefined;
      outcomes.push({ lag, result, marked, parts: saved?.parts });
    }
    const parts = [{ type: 'text', text: '改过的' }];
    expect(outcomes).toEqual(
      lags.map((lag) => ({ lag, result: 'dismissed', marked: true, parts })),
    );
  });

  it('补记发出的 id：不管差几拍，标记和 id 都在，补上的 id 也算移除了的', async () => {
    const outcomes = [];
    for (const lag of lags) {
      const store = createMemoryStore();
      const metadata = { createdAt: start, sentMessageIds: ['31'] };
      await store.add({ id: 'a1', role: 'assistant', metadata, parts: [] });
      const context = createContextReader(store);
      await Promise.all([
        context.dismiss('a1', { at: start, by: carol }),
        afterTicks(lag).then(() => context.recordSent('a1', ['32'])),
      ]);
      const saved = (await store.get('a1'))?.metadata;
      const marked = saved?.dismissed !== undefined;
      const known = await context.isDismissed('32');
      outcomes.push({ lag, marked, ids: saved?.sentMessageIds, known });
    }
    expect(outcomes).toEqual(
      lags.map((lag) => ({ lag, marked: true, ids: ['31', '32'], known: true })),
    );
  });
});

describe('移除以后的请求', () => {
  it('连着几次，前一次的消息总是后一次的开头；重新打开会话再发，仍然相同', async () => {
    const store = createMemoryStore();
    const first = setup({ turns: ['答1', '答2', '答3'], store });
    await first.say('留着的', '10');
    await first.say('要移除的正文', '11');
    await first.replyTo('11', '要移除的正文', '回复它的');
    await first.reply();
    await first.dismiss('11');
    for (const text of ['第2句', '第3句']) await first.round(text);
    await first.conversation.close();
    const again = setup({ turns: ['答4'], store });
    await again.round('第4句');

    const [, second, third] = first.model.doStreamCalls.map((call) => call.prompt);
    const [fourth] = again.model.doStreamCalls.map((call) => call.prompt);
    expect(third!.slice(0, second!.length)).toEqual(second);
    expect(fourth!.slice(0, third!.length)).toEqual(third);
    expect(JSON.stringify(fourth)).not.toContain('要移除的正文');
  });

  it('哪些移除了只查一次库：没有回复别的消息的会话不查，之后的回复都不再查', async () => {
    const base = createMemoryStore();
    let scans = 0;
    const store: ConversationStore = {
      ...base,
      findContaining: async (texts) => {
        scans++;
        return base.findContaining(texts);
      },
    };
    const { replyTo, round } = setup({ turns: ['答1', '答2', '答3'], store });
    await round('第1句');
    expect(scans).toBe(0);
    await replyTo('11', '以前的', '回复的');
    await round('第2句');
    await round('第3句');
    expect(scans).toBe(1);
  });

  it('移除的同时开始回复：等移除做完，请求里没有它', async () => {
    const { model, say, reply, dismiss } = setup({ turns: ['答1'] });
    await say('要移除的正文', '11');
    await say('留着的');
    const dismissing = dismiss('11');
    await Promise.all([dismissing, reply()]);
    expect(messageTextsOf(model, 0)).toEqual([tagged('留着的')]);
  });
});

describe('进行中的自动摘要', () => {
  const idle = { idleMs: 60 * 60_000 };

  /** 聊两句，空闲太久，写下一条消息时开始空闲切段，摘要还没写完 */
  async function summarizing(turns: SetupOptions['turns']) {
    const waiting = gate();
    const t = setup({
      turns: ['答1', { text: '旧的摘要', gate: waiting.wait() }, ...turns],
      segments: idle,
    });
    await t.say('要移除的正文', '11');
    await t.say('第1句', '12');
    await t.reply();
    advance(2 * idle.idleMs);
    await t.say('又来了', '13');
    await until(() => t.model.doStreamCalls.length === 2);
    return { ...t, waiting };
  }

  it('正在写空闲切段的摘要时移除：中止它，照原来的界线重写，新的摘要请求里没有这一条；这时开始的回复等它写完、用新的一段', async () => {
    const { model, store, entries, reply, dismiss } = await summarizing(['新的摘要', '答2']);

    const dismissing = dismiss('11');
    const replying = reply();
    expect(await dismissing).toEqual({ result: 'dismissed', kind: 'message' });
    await replying;

    expect(logsOf(entries, 'summary.aborted')).toHaveLength(1);
    expect(messageTextsOf(model, 2)).toEqual([
      tagged('第1句'),
      '答1',
      summaryInstruction(wholeSegmentScope, 1500),
    ]);
    // 移除以前写下的「又来了」照原来的归新的一段
    expect(await store.currentSegment()).toMatchObject({
      startSeq: 4,
      startReason: 'idle',
      priorSummary: '新的摘要',
    });
    expect(systemOf(model, 3)).toContain(summarySection('新的摘要'));
    expect(messageTextsOf(model, 3)).toEqual([tagged('又来了', '2026-10-30 16:02')]);
  });

  it('同时移除两条：都移除，摘要只重写一次；接着的压缩排在它们后面，也看不到', async () => {
    const { conversation, model, store, dismiss } = await summarizing(['手动的摘要']);

    const results = await Promise.all([
      dismiss('11'),
      dismiss('12'),
      conversation.compact({ by: bob }),
    ]);

    expect(results.map(({ result }) => result)).toEqual(['dismissed', 'dismissed', 'compacted']);
    expect(messageTextsOf(model, 2)).toEqual([
      '答1',
      tagged('又来了', '2026-10-30 16:02'),
      summaryInstruction(wholeSegmentScope, 1500),
    ]);
    await until(async () => (await store.calls()).length === 3);
    expect((await store.segments()).map((segment) => segment.startReason)).toEqual([
      'first',
      'manual',
    ]);
  });

  it('连着移除两条，后面没有别的操作：空闲切段只重做一次，切成了，两条都不在里面', async () => {
    const { model, store, dismiss } = await summarizing(['新的摘要']);

    await Promise.all([dismiss('11'), dismiss('12')]);

    await until(async () => (await store.currentSegment()).startReason === 'idle');
    expect(await store.currentSegment()).toMatchObject({ startSeq: 4, priorSummary: '新的摘要' });
    expect(model.doStreamCalls).toHaveLength(3);
    expect(messageTextsOf(model, 2)).toEqual(['答1', summaryInstruction(wholeSegmentScope, 1500)]);
  });

  it('没有东西要移除（没有记录、不在当前段、早已移除过）：不打断它', async () => {
    const { model, store, entries, waiting, dismiss } = await summarizing([]);
    expect(await dismiss('99')).toEqual({ result: 'not-found' });

    waiting.open();
    await until(async () => (await store.currentSegment()).startReason === 'idle');
    expect(await dismiss('11')).toEqual({ result: 'not-in-context', summary: true });
    expect(model.doStreamCalls).toHaveLength(2);
    expect(logsOf(entries, 'summary.aborted')).toHaveLength(0);
  });

  it('正在自动压缩时移除：中止它，不马上重做；下一次回复再触发，摘要里没有这一条', async () => {
    const waiting = gate();
    const { model, store, entries, say, reply, dismiss } = setup({
      turns: [
        { text: '答1', input: 1000 },
        { text: '旧的摘要', gate: waiting.wait() },
        { text: '答2', input: 1000 },
        '新的摘要',
      ],
      segments: { compressTokens: 100, keepMessages: 1 },
    });
    await say('要移除的正文', '11');
    advance(60_000);
    await say('第1句');
    await reply();
    await until(() => model.doStreamCalls.length === 2);

    await dismiss('11');
    expect(logsOf(entries, 'summary.aborted')).toHaveLength(1);
    expect(model.doStreamCalls).toHaveLength(2);

    advance(60_000);
    await say('第2句');
    await reply();
    await until(async () => (await store.currentSegment()).startReason === 'compress');
    expect(promptOf(model, 3)).toHaveLength(6);
    expect(bodyOf(model.doStreamCalls[3])).not.toContain('要移除的正文');
  });
});

describe('一段里全移除了', () => {
  it('当作没有消息：空闲不切段，压缩没有可做的，都不请求；清空照常开新的一段', async () => {
    const idleMs = 60 * 60_000;
    const { conversation, model, store, round, say, reply, dismiss } = setup({
      turns: ['答1', '答2'],
      segments: { idleMs },
    });
    await say('第1句', '11');
    await reply();
    await conversation.recordSent((await lastReply(conversation)).id, ['12']);
    await dismiss('11');
    await dismiss('12');

    expect(await conversation.compact({ by: bob })).toEqual({ result: 'nothing-to-compact' });
    advance(2 * idleMs);
    await say('隔了很久', '13');
    expect(await store.segments()).toHaveLength(1);
    expect(model.doStreamCalls).toHaveLength(1);
    await dismiss('13');

    expect(await conversation.clear({ by: bob })).toMatchObject({ result: 'cleared', messages: 0 });
    expect(await store.currentSegment()).toMatchObject({ startSeq: 4, startReason: 'clear' });
    await round('清空以后');
    expect(messageTextsOf(model, 1)).toEqual([tagged('清空以后', '2026-10-30 16:02')]);
  });
});

describe('在平台上删掉了的（recordDeleted、dismissDeleted）', () => {
  const idle = { idleMs: 60 * 60_000 };
  const album = {
    files: [
      { ...png(1), platformMessageId: '20' },
      { ...png(2), platformMessageId: '21' },
    ],
    albumMessageIds: ['20', '21'],
  };
  /** 记下删掉了哪几条，返回移了几条 */
  async function deleted(
    { conversation }: ReturnType<typeof setup>,
    ...list: Array<[messageId: string, ...platformMessageIds: string[]]>
  ) {
    await conversation.recordDeleted(
      list.map(([messageId, ...platformMessageIds]) => ({ messageId, platformMessageIds })),
    );
    return conversation.dismissDeleted({ messageIds: list.map(([id]) => id), by: carol });
  }

  it('一条消息、整个相册、助手的整条回复：全部删掉了才移，前后分几次的也算；记一行日志', async () => {
    const t = setup({ turns: ['答1', '答2'] });
    const one = await t.say('要移除的正文', '11');
    const photos = await t.say('相册的说明', '20', album);
    await t.reply();
    const { id: replyId } = await lastReply(t.conversation);
    await t.conversation.recordSent(replyId, ['30', '31']);

    expect(await deleted(t, [one.id, '11'], [photos.id, '21'], [replyId, '30'])).toBe(1);
    // 只记下，还没有让移的，不影响请求
    await t.conversation.recordDeleted([{ messageId: replyId, platformMessageIds: ['31'] }]);
    await t.round('第2句');
    expect(messageTextsOf(t.model, 1)).toEqual([
      expect.stringContaining('相册的说明') as string,
      '答1',
      tagged('第2句'),
    ]);

    expect(await deleted(t, [photos.id, '20'], [replyId], ['没有这一条', '99'])).toBe(2);
    const marks = (await t.conversation.messages()).map(({ metadata }) => metadata?.dismissed?.by);
    const by = { id: 'u-carol', name: 'Carol' };
    expect(marks).toEqual([by, by, by, undefined, undefined]);
    expect(await deleted(t, [photos.id, '20'])).toBe(0);
    expect(logsOf(t.entries, 'dismiss.end').map(({ fields }) => fields)).toEqual(
      [1, 2, 0].map((messages) => ({
        conversationId: 'c1',
        modelId: t.model.modelId,
        byId: 'u-carol',
        result: 'dismissed',
        kind: 'deleted',
        messages,
      })),
    );
  });

  it('以前的段里的也移，当前段里回复它的不带内容；只删了一部分的不动', async () => {
    const t = setup({ turns: ['摘要', '答1'] });
    const old = await t.say('删掉的正文', '11');
    const photos = await t.say('相册的说明', '20', album);
    await t.conversation.compact({ by: bob });
    await t.replyTo('11', '删掉的正文', '回复甲');
    await t.replyTo('20', '相册的说明', '回复乙');

    expect(await deleted(t, [old.id, '11'], [photos.id, '20'])).toBe(1);
    const dismissed = async (id: string) => (await t.store.get(id))!.metadata!.dismissed;
    expect(await dismissed(old.id)).toMatchObject({ by: { id: 'u-carol' } });
    expect(await dismissed(photos.id)).toBeUndefined();
    await t.reply();
    const body = bodyOf(t.model.doStreamCalls.at(-1));
    expect(body).toContain('回复甲');
    expect(body).not.toContain('删掉的正文');
    expect(body).toContain('相册的说明');
  });

  it('正在写空闲切段的摘要时：几条一起移，只中止、重写一次；没有要移的时不打断它', async () => {
    const waiting = gate();
    const t = setup({
      turns: ['答1', { text: '旧的摘要', gate: waiting.wait() }, '新的摘要'],
      segments: idle,
    });
    const [first, second] = [await t.say('甲', '11'), await t.say('乙', '12')];
    const photos = await t.say('相册的说明', '20', album);
    await t.reply();
    advance(2 * idle.idleMs);
    await t.say('又来了', '13');
    await until(() => t.model.doStreamCalls.length === 2);

    expect(await deleted(t, [photos.id, '20'])).toBe(0);
    expect(logsOf(t.entries, 'summary.aborted')).toHaveLength(0);
    expect(await deleted(t, [first.id, '11'], [second.id, '12'], [photos.id, '21'])).toBe(3);
    await until(async () => (await t.store.currentSegment()).startReason === 'idle');
    expect(logsOf(t.entries, 'summary.aborted')).toHaveLength(1);
    expect(t.model.doStreamCalls).toHaveLength(3);
    expect(messageTextsOf(t.model, 2)).toEqual([
      '答1',
      summaryInstruction(wholeSegmentScope, 1500),
    ]);
  });
});

describe('会话之间', () => {
  it('平台消息 id 只在自己的会话里认', async () => {
    const storage = createMemoryStorage();
    const openStore = async () =>
      storage.openConversation(await storage.createConversation({ platform: 'telegram' }));
    const here = setup({ turns: ['答1'], store: await openStore() });
    const there = setup({ turns: ['答1'], store: await openStore() });
    await here.say('这边的', '11');
    await there.say('那边的', '11');
    await here.dismiss('11');

    await there.replyTo('11', '那边的', '回复它的');
    await there.reply();
    expect(messageTextsOf(there.model, 0)).toEqual([
      tagged('那边的'),
      bareReply('回复它的').replace('14:02">', '14:02" reply_text="那边的">'),
    ]);
  });
});
