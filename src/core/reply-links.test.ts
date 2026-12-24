import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createCaptioner,
  createConversation,
  createMemoryFileStore,
  createMemoryStorage,
  editMessage,
  type AppendInput,
  type Conversation,
  type ConversationStore,
  type ReplyLink,
  type ReplyTarget,
} from './index.js';
import { answer, fixedSettings, promptOf, readAll, recordingLogger } from './test-kit.js';
import { testPrompts } from './test-prompts.js';

// 被回复的内容（reply_text）带不带网址：存的时候怎么记，拼请求时看不看得到

const alice = { id: 'u-alice', name: 'Alice' };
const bob = { id: 'u-bob', name: 'Bob' };
const at = (minute: number) => new Date(Date.UTC(2026, 11, 17, 2, minute)).toISOString();

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 一个会话：模型每次都回 reply；captions 是图片的描述开没开（不给时没有描述的队列） */
async function setup({ reply = '好', captions }: { reply?: string; captions?: boolean } = {}) {
  const storage = createMemoryStorage();
  const fileStore = createMemoryFileStore();
  const { logger } = recordingLogger();
  const prompts = testPrompts('你是测试助手');
  const model = new MockLanguageModelV4({
    doStream: async () => ({ stream: simulateReadableStream({ chunks: answer(reply) }) }),
  });
  const captioner = createCaptioner({
    storage,
    fileStore,
    prompts,
    logger,
    settings: () => ({ enabled: captions ?? false, model, maxRetries: 0 }),
  });
  const id = await storage.createConversation({ platform: 'telegram' });
  const store = await storage.openConversation(id);
  const conversation = createConversation({
    settings: fixedSettings({ model, maxRetries: 0 }),
    prompts,
    store,
    fileStore,
    logger,
    conversationId: id,
    ...(captions === undefined ? {} : { captions: captioner }),
  });
  cleanups.push(
    () => captioner.close(),
    () => conversation.close(),
  );
  return { conversation, store, model };
}

const url = 'https://example.com/p/1';
/** 「新图 来源」，「来源」底下藏着 url */
const source: Omit<ReplyTarget, 'images'> = {
  name: 'Alice',
  uid: 'u-alice',
  text: '新图 来源',
  links: [{ text: '来源', url, at: [3, 5] }],
  platformMessageId: '10',
};
const original: AppendInput = {
  author: alice,
  text: `新图 [来源](${url})`,
  platformMessageId: '10',
  createdAt: at(1),
};
const asking = (replyTo: AppendInput['replyTo'] = source, minute = 2): AppendInput => ({
  author: bob,
  text: '查一下',
  replyTo,
  createdAt: at(minute),
});

const replyTextOf = (text: string | undefined) => / reply_text="([^"]*)"/.exec(text ?? '')?.[1];

/** 请求一次回复，返回这次请求的全部消息 */
async function request({ conversation, model }: Awaited<ReturnType<typeof setup>>) {
  await readAll(conversation.reply());
  return promptOf(model, model.doStreamCalls.length - 1);
}

/** 依次记下这几条，请求一次，返回最后一条回复的 reply_text */
async function replyText(
  inputs: Array<AppendInput | ((conversation: Conversation, store: ConversationStore) => unknown)>,
  options?: Parameters<typeof setup>[0],
) {
  const t = await setup(options);
  for (const input of inputs) {
    if (typeof input === 'function') await input(t.conversation, t.store);
    else await t.conversation.append(input);
  }
  return replyTextOf(
    (await request(t)).findLast(({ text }) => text.includes(' reply_text='))?.text,
  );
}

const cut = (conversation: Conversation) => conversation.clear({ by: alice });
const carried = `新图 [来源](${url})`;

describe('存的时候', () => {
  const stored = async (replyTo: AppendInput['replyTo']) => {
    const { conversation } = await setup();
    const { text, links } = (await conversation.append(asking(replyTo))).metadata!.replyTo!;
    return { text, links };
  };

  it('内容里没有网址，链接另记；位置跟着压成一行的内容换，链接的字首尾的空白不算在里面', async () => {
    const text = '  看\n\n 来源 ，\t来源 ';
    const start = text.indexOf('\t');
    const links: ReplyLink[] = [{ text: '\t来源 ', url, at: [start, text.length] }];
    expect(await stored({ ...source, text, links })).toEqual({
      text: '看 来源 ， 来源',
      links: [{ text: '来源', url, at: [7, 9] }],
    });
  });

  it('字没有整个留下来的、本来就没有位置的（按钮）没有位置；链接自己的字也最多 100 个', async () => {
    const button: ReplyLink = { text: '按钮 来源', url: 'https://example.com/b' };
    const text = `${'字'.repeat(98)}正好多出半截`;
    expect(
      await stored({
        ...source,
        text,
        links: [
          { text: '正好', url, at: [98, 100] },
          { text: '多出', url, at: [100, 102] },
          { text: '好多', url, at: [99, 101] },
          { text: '长'.repeat(101), url, at: [0, 101] },
          button,
        ],
      }),
    ).toEqual({
      text: `${'字'.repeat(98)}正好…`,
      links: [
        { text: '正好', url, at: [98, 100] },
        { text: '多出', url },
        { text: '好多', url },
        { text: `${'长'.repeat(100)}…`, url },
        button,
      ],
    });
  });

  it('最多记 10 个，照给的次序', async () => {
    const links = Array.from({ length: 12 }, (_, i) => ({ text: `来源${i}`, url: `${url}${i}` }));
    expect((await stored({ ...source, links })).links).toEqual(links.slice(0, 10));
  });
});

describe('带不带网址', () => {
  // 和图片的描述开没开无关
  it.each([undefined, false, true])(
    '被回复的那条在历史里、正文里有这个网址时不带；切进上一段的、没收到过的、记下时没带网址的带上（图片的描述：%s）',
    async (captions) => {
      const options = captions === undefined ? {} : { captions };
      expect(await replyText([original, asking()], options)).toBe('新图 来源');
      expect(await replyText([original, cut, asking()], options)).toBe(carried);
      expect(await replyText([asking()], options)).toBe(carried);
      expect(await replyText([{ ...original, text: '新图 来源' }, asking()], options)).toBe(
        carried,
      );
    },
  );

  it('记录时还在上一段、随后才切的也带上：在拼请求时判断', async () => {
    expect(
      await replyText([
        original,
        asking(),
        // 新的一段从这条回复开始
        async (_, store) =>
          store.addSegment({
            startSeq: (await store.last())!.seq,
            startReason: 'idle',
            priorSummary: '摘要',
          }),
      ]),
    ).toBe(carried);
  });

  it('一个网址一个网址地看；网址只是另一个的开头时不算有，末尾差一个斜杠的算同一个', async () => {
    const other = 'https://example.com/u/7';
    const two = {
      ...source,
      text: '新图 来源 作者',
      links: [...source.links!, { text: '作者', url: other, at: [6, 8] as [number, number] }],
    };
    const seen = (text: string) => replyText([{ ...original, text }, asking(two)]);
    expect(await seen(`[来源](${url})`)).toBe(`新图 来源 [作者](${other})`);
    expect(await seen(`[来源](${url}2) [作者](${other})`)).toBe(`新图 [来源](${url}) 作者`);
    expect(await seen(`[来源](${url}/) ${other}`)).toBe('新图 来源 作者');
    expect(await seen(`[来源](<${url}>) [作者](${other} "标题")`)).toBe('新图 来源 作者');
    const slashed = { ...source, links: [{ ...source.links![0]!, url: `${url}/` }] };
    expect(await replyText([original, asking(slashed)])).toBe('新图 来源');
  });

  it('被回复的那条记在这条回复后面的不算看得到', async () => {
    expect(await replyText([asking(source, 1), { ...original, createdAt: at(2) }])).toBe(carried);
  });

  it('被回复的是相册里第一张以外的：认得出是同一条', async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const files = ['10', '11'].map((platformMessageId) => ({
      data: png,
      mediaType: 'image/png',
      platformMessageId,
    }));
    expect(
      await replyText([{ ...original, files }, asking({ ...source, platformMessageId: '11' })]),
    ).toBe('新图 来源');
  });

  it('回复她自己的消息：前面她说的话里有这个网址的不带', async () => {
    const own = { ...source, name: '洛璃', assistant: true as const, platformMessageId: '12' };
    const say = async (conversation: Conversation) => void (await readAll(conversation.reply()));
    const first = { ...original, text: '找张图' };
    const said = { reply: `新图 [来源](${url})` };
    expect(await replyText([first, say, asking(own)], said)).toBe('新图 来源');
    expect(await replyText([first, say, cut, asking(own)], said)).toBe(carried);
    // 别人的消息里有不算
    expect(await replyText([original, asking(own)])).toBe(carried);
    // 说过的那条移出了上下文，就看不到了；还有别的一条里有时照旧不带
    const dismiss = async (conversation: Conversation) => {
      await conversation.recordSent((await conversation.messages()).at(-1)!.id, ['31']);
      await conversation.dismiss({ platformMessageId: '31', by: alice });
    };
    const second = { ...first, platformMessageId: '13' };
    expect(await replyText([first, say, dismiss, asking(own)], said)).toBe(carried);
    expect(await replyText([first, say, second, say, dismiss, asking(own)], said)).toBe(
      '新图 来源',
    );
  });

  it('写法：字在内容里的就地写；字被截掉了的、按钮接在后面，空格隔开，不计入 100 个字；字看不见的写「链接」', async () => {
    const button = { text: '按钮 打开', url: 'https://example.com/b' };
    const long = '字'.repeat(100);
    expect(
      await replyText([
        asking({
          ...source,
          text: `${long}来源`,
          links: [{ text: '来源', url, at: [100, 102] }, button],
        }),
      ]),
    ).toBe(`${long}… [来源](${url}) [按钮 打开](https://example.com/b)`);
    expect(
      await replyText([
        asking({
          ...source,
          text: '\u200b今天的新闻',
          links: [{ text: '\u200b', url, at: [0, 1] }],
        }),
      ]),
    ).toBe(`[链接](${url})今天的新闻`);
    // 按钮的那一截连着方括号；网址里的 & 照属性值转义
    expect(
      await replyText([
        asking({
          ...source,
          text: '点[按钮 打开]吧',
          links: [{ ...button, url: `${url}?a=1&b=2`, at: [1, 8] }],
        }),
      ]),
    ).toBe(`点[按钮 打开](${url}?a=1&amp;b=2)吧`);
  });
});

describe('前缀', () => {
  it.each([false, true])(
    '同一段里每次请求都以前一次的开头：看得到的、看不到的回复，被回复的那条晚到，再压缩（图片的描述：%s）',
    async (captions) => {
      const t = await setup({ captions });
      const late = { ...source, platformMessageId: '20' };
      const requests: Array<Awaited<ReturnType<typeof request>>> = [];
      for (const inputs of [
        [original, asking()],
        [asking({ ...source, platformMessageId: '9' }, 3), asking(late, 4)],
        [{ ...original, platformMessageId: '20', createdAt: at(5) }, asking(late, 6)],
      ]) {
        for (const input of inputs) await t.conversation.append(input);
        requests.push(await request(t));
      }
      expect(await t.conversation.compact({ by: alice })).toMatchObject({ result: 'compacted' });
      requests.push(promptOf(t.model, t.model.doStreamCalls.length - 1));

      expect(requests).toHaveLength(4);
      for (const [index, messages] of requests.slice(1).entries()) {
        const before = requests[index]!;
        expect(messages.slice(0, before.length)).toEqual(before);
      }
      expect(
        requests[2]!.map(({ text }) => replyTextOf(text)).filter((text) => text !== undefined),
      ).toEqual(['新图 来源', carried, carried, '新图 来源']);
    },
  );

  it('被回复的那条后来编辑掉了网址：回复带上；它前面的一个字节不动，之后又稳定', async () => {
    const t = await setup();
    await t.conversation.append({ author: bob, text: '早', createdAt: at(0) });
    await t.conversation.append(original);
    await t.conversation.append(asking());
    const before = await request(t);
    await editMessage(t.store, {
      platformMessageId: '10',
      text: `新图 [来源](${url}2)`,
      editedAt: at(3),
    });
    await t.conversation.append({ author: bob, text: '再看看', createdAt: at(4) });
    const edited = await request(t);
    const again = await request(t);

    // system、「早」不变，从被编辑的那条起变
    expect(edited.slice(0, 2)).toEqual(before.slice(0, 2));
    expect(replyTextOf(before[3]!.text)).toBe('新图 来源');
    expect(replyTextOf(edited[3]!.text)).toBe(carried);
    expect(again.slice(0, edited.length)).toEqual(edited);
  });
});
