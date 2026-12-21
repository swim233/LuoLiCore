import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createConversation,
  createMemoryFileStore,
  createMemoryStorage,
  editMessage,
  type ForwardOrigin,
  type Message,
  type MessageMetadata,
  type ReplyTarget,
} from './index.js';
import { formatForModel } from './prompt.js';
import { testPrompts } from './test-prompts.js';
import { fixedSettings } from './test-kit.js';

/* 转发的来源、被回复的消息（ADR-0020）：存进 metadata，送模型时写成 <message> 标签的属性 */

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

// 标签里的时间按进程的时区：固定成上海
let originalTz: string | undefined;
beforeAll(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

/** 上海时间写成 ISO */
const at = (local: string) => new Date(`${local}+08:00`).toISOString();

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function replyingModel(): MockLanguageModelV4 {
  const parts: StreamPart[] = [
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: '好' },
    { type: 'text-end', id: 't' },
    {
      type: 'finish',
      finishReason: { unified: 'stop', raw: undefined },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 1, text: 1, reasoning: undefined },
      },
    },
  ];
  return new MockLanguageModelV4({
    doStream: async () => ({ stream: simulateReadableStream({ chunks: parts }) }),
  });
}

/** 第一次请求里各条用户消息的文字 */
function userTexts(model: MockLanguageModelV4): string[] {
  return (model.doStreamCalls[0]?.prompt ?? []).flatMap((m) =>
    m.role === 'user' && typeof m.content !== 'string'
      ? [m.content.map((part) => (part.type === 'text' ? part.text : `<${part.type}>`)).join('')]
      : [],
  );
}

/** 一条用户消息送模型时的开头标签 */
function openTag(metadata: MessageMetadata): string {
  const formatted = formatForModel({
    id: 'm',
    role: 'user',
    metadata,
    parts: [{ type: 'text', text: '正文' }],
  });
  const [first] = formatted.parts;
  return first?.type === 'text' ? first.text.slice(0, first.text.indexOf('\n')) : '';
}

const createdAt = at('2026-12-03T23:25:00');
const author = { id: '1002', name: '小红' };
const head = '<message from="小红" uid="1002" time="2026-12-03 23:25 周四"';

const userOrigin: ForwardOrigin = {
  name: '小明',
  type: 'user',
  uid: '1001',
  createdAt: at('2026-12-01T10:00:00'),
};
const reply: ReplyTarget = {
  name: '小明',
  uid: '1001',
  createdAt: at('2026-12-03T23:19:00'),
  text: '明天几点开会？',
};

describe('写进 <message> 标签', () => {
  it('转发、回复别人、回复洛璃自己：三种写法逐字出现在发给模型的请求里', async () => {
    const model = replyingModel();
    const conversation = createConversation({
      settings: fixedSettings({ model }),
      prompts: testPrompts('你是测试助手'),
    });
    await conversation.append({
      author: { id: '1001', name: '小明' },
      text: '正文',
      createdAt: at('2026-12-03T23:19:00'),
      forward: { name: '某频道', type: 'channel', createdAt: at('2026-12-01T10:00:00') },
    });
    await conversation.append({ author, text: '十点', createdAt, replyTo: reply });
    await conversation.append({
      author: { id: '1001', name: '小明' },
      text: '那明天呢',
      createdAt: at('2026-12-03T23:30:00'),
      replyTo: {
        name: '洛璃',
        uid: '999',
        assistant: true,
        createdAt: at('2026-12-03T23:26:00'),
        text: '今晚有雨，记得带伞',
      },
    });
    for await (const _ of conversation.reply()) void _;

    expect(userTexts(model)).toEqual([
      '<message from="小明" uid="1001" time="2026-12-03 23:19 周四" forward_from="某频道" forward_type="channel" forward_time="2026-12-01 10:00">\n正文\n</message>',
      '<message from="小红" uid="1002" time="2026-12-03 23:25 周四" reply_to="小明" reply_uid="1001" reply_time="2026-12-03 23:19" reply_text="明天几点开会？">\n十点\n</message>',
      '<message from="小明" uid="1001" time="2026-12-03 23:30 周四" reply_to="你" reply_time="2026-12-03 23:26" reply_text="今晚有雨，记得带伞">\n那明天呢\n</message>',
    ]);
  });

  it('转发的来源四种写法：用户带 uid；隐藏身份的用户、群、频道没有 uid', () => {
    const forward = (origin: ForwardOrigin) => openTag({ author, createdAt, forward: origin });
    expect(forward(userOrigin)).toBe(
      `${head} forward_from="小明" forward_type="user" forward_uid="1001" forward_time="2026-12-01 10:00">`,
    );
    expect(forward({ name: '匿名的人', type: 'user', createdAt: userOrigin.createdAt })).toBe(
      `${head} forward_from="匿名的人" forward_type="user" forward_time="2026-12-01 10:00">`,
    );
    expect(forward({ name: '读书会', type: 'group', createdAt: userOrigin.createdAt })).toBe(
      `${head} forward_from="读书会" forward_type="group" forward_time="2026-12-01 10:00">`,
    );
    expect(forward({ name: '某频道', type: 'channel', createdAt: userOrigin.createdAt })).toBe(
      `${head} forward_from="某频道" forward_type="channel" forward_time="2026-12-01 10:00">`,
    );
  });

  it('被回复的消息：带内容、不带内容、没有时间；在别的聊天里；是洛璃自己的（不写 reply_uid）', () => {
    const replyTo = (target: ReplyTarget) => openTag({ author, createdAt, replyTo: target });
    expect(replyTo(reply)).toBe(
      `${head} reply_to="小明" reply_uid="1001" reply_time="2026-12-03 23:19" reply_text="明天几点开会？">`,
    );
    expect(replyTo({ ...reply, text: undefined })).toBe(
      `${head} reply_to="小明" reply_uid="1001" reply_time="2026-12-03 23:19">`,
    );
    expect(replyTo({ name: '某频道' })).toBe(`${head} reply_to="某频道">`);
    expect(
      replyTo({
        name: '某频道',
        createdAt: at('2026-12-02T08:00:00'),
        text: '引用的一段',
        external: true,
      }),
    ).toBe(
      `${head} reply_to="某频道" reply_time="2026-12-02 08:00" reply_text="引用的一段" reply_external="true">`,
    );
    expect(replyTo({ name: '小明', uid: '1001', external: true, createdAt: reply.createdAt })).toBe(
      `${head} reply_to="小明" reply_uid="1001" reply_time="2026-12-03 23:19" reply_external="true">`,
    );
    expect(replyTo({ ...reply, name: '洛璃', uid: '999', assistant: true })).toBe(
      `${head} reply_to="你" reply_time="2026-12-03 23:19" reply_text="明天几点开会？">`,
    );
    expect(
      replyTo({
        name: '洛璃',
        uid: '999',
        assistant: true,
        external: true,
        createdAt: reply.createdAt,
      }),
    ).toBe(`${head} reply_to="你" reply_time="2026-12-03 23:19" reply_external="true">`);
  });

  it('转发和回复都有：先转发的四项，再回复的几项，顺序固定', () => {
    expect(
      openTag({
        author,
        createdAt,
        replyTo: { ...reply, external: true },
        forward: { ...userOrigin, name: '某人' },
      }),
    ).toBe(
      `${head} forward_from="某人" forward_type="user" forward_uid="1001" forward_time="2026-12-01 10:00"` +
        ' reply_to="小明" reply_uid="1001" reply_time="2026-12-03 23:19" reply_text="明天几点开会？" reply_external="true">',
    );
  });

  it('带图片的消息：标签拆成两段包住图片，开头那段的属性照样对', () => {
    const formatted = formatForModel({
      id: 'm',
      role: 'user',
      metadata: { author, createdAt, forward: userOrigin, replyTo: reply },
      parts: [
        { type: 'text', text: '看图' },
        { type: 'file', mediaType: 'image/png', url: 'luoli-file:abc' },
      ],
    });
    expect(formatted.parts).toEqual([
      {
        type: 'text',
        text:
          `${head} forward_from="小明" forward_type="user" forward_uid="1001" forward_time="2026-12-01 10:00"` +
          ' reply_to="小明" reply_uid="1001" reply_time="2026-12-03 23:19" reply_text="明天几点开会？">\n看图',
      },
      { type: 'file', mediaType: 'image/png', url: 'luoli-file:abc' },
      { type: 'text', text: '</message>' },
    ]);
  });

  it('没有这两项的消息、事件、助手消息：和以前逐字节相同', () => {
    expect(openTag({ author, createdAt })).toBe(`${head}>`);
    const event: Message = {
      id: 'e',
      role: 'user',
      metadata: { event: { type: 'task', taskId: 7 }, createdAt },
      parts: [{ type: 'text', text: '任务触发：提醒' }],
    };
    expect(formatForModel(event).parts).toEqual([
      {
        type: 'text',
        text: '<event type="task" task="t7" time="2026-12-03 23:25 周四">\n任务触发：提醒\n</event>',
      },
    ]);
    const assistant: Message = {
      id: 'a',
      role: 'assistant',
      metadata: { createdAt },
      parts: [{ type: 'text', text: '好' }],
    };
    expect(formatForModel(assistant)).toBe(assistant);
  });
});

describe('存进 metadata', () => {
  async function appended(input: { forward?: ForwardOrigin; replyTo?: ReplyTarget }) {
    const conversation = createConversation({
      settings: fixedSettings({ model: replyingModel() }),
      prompts: testPrompts('你是测试助手'),
    });
    return conversation.append({ author, text: '正文', createdAt, ...input });
  }

  it('两项原样存下（内容整理过），改调用方的对象不影响存下的', async () => {
    const forward = { ...userOrigin };
    const replyTo = { ...reply };
    const message = await appended({ forward, replyTo });
    forward.name = '改过';
    replyTo.name = '改过';

    expect(message.metadata).toEqual({ author, createdAt, forward: userOrigin, replyTo: reply });
  });

  it('转义：名称、内容里的 " < > & 和换行不破坏标签；内容里的换行等空白压成一个空格、去掉首尾空白', async () => {
    const message = await appended({
      forward: { name: 'A"<B>&\nC', type: 'group', createdAt: userOrigin.createdAt },
      replyTo: { name: 'D"<E>&\nF', text: '  x"<y>&z\n\n 第二行\t第三行  ' },
    });

    expect(message.metadata?.replyTo?.text).toBe('x"<y>&z 第二行 第三行');
    const [part] = formatForModel(message).parts;
    const text = part?.type === 'text' ? part.text : '';
    expect(text).toBe(
      `${head} forward_from="A&quot;&lt;B&gt;&amp;\nC" forward_type="group" forward_time="2026-12-01 10:00"` +
        ' reply_to="D&quot;&lt;E&gt;&amp;\nF" reply_text="x&quot;&lt;y&gt;&amp;z 第二行 第三行">\n正文\n</message>',
    );
    expect(text.match(/<message/g)).toHaveLength(1);
    expect(text.match(/<\/message>/g)).toHaveLength(1);
  });

  it('内容最多 100 个字（按码点数）：正好 100 个不截，101 个截成 100 个加「…」；表情算一个字', async () => {
    const textOf = async (text: string) =>
      (await appended({ replyTo: { name: '小明', text } })).metadata?.replyTo?.text;
    const hundred = '字'.repeat(100);

    expect(await textOf(hundred)).toBe(hundred);
    expect(await textOf(`${hundred}多`)).toBe(`${hundred}…`);
    // 99 个字加一个表情：100 个码点（101 个 UTF-16 码元），不截
    expect(await textOf(`${'字'.repeat(99)}😀`)).toBe(`${'字'.repeat(99)}😀`);
    // 101 个表情：截成 100 个表情加「…」，不会截出半个
    expect(await textOf('😀'.repeat(101))).toBe(`${'😀'.repeat(100)}…`);
    // 压空白、去首尾以后再数
    expect(await textOf(`  ${'字'.repeat(50)}\n\n${'字'.repeat(49)}  `)).toBe(
      `${'字'.repeat(50)} ${'字'.repeat(49)}`,
    );
  });

  it('内容整理完是空的：不存这一项，被回复的消息照样存', async () => {
    const message = await appended({ replyTo: { name: '小明', uid: '1001', text: ' \n\t ' } });
    expect(message.metadata?.replyTo).toEqual({ name: '小明', uid: '1001' });
  });

  it('编辑消息不改这两项', async () => {
    const storage = createMemoryStorage();
    const store = await storage.openConversation(
      await storage.createConversation({ platform: 'telegram' }),
    );
    const conversation = createConversation({
      settings: fixedSettings({ model: replyingModel() }),
      prompts: testPrompts('你是测试助手'),
      store,
      fileStore: createMemoryFileStore(),
    });
    await conversation.append({
      author,
      text: '原来的',
      files: [{ data: png, mediaType: 'image/png' }],
      createdAt,
      platformMessageId: '42',
      forward: userOrigin,
      replyTo: reply,
    });

    await editMessage(store, {
      platformMessageId: '42',
      text: '改过的',
      editedAt: at('2026-12-03T23:40:00'),
    });

    const [edited] = await store.list();
    expect(edited?.metadata).toEqual({
      author,
      createdAt,
      platformMessageId: '42',
      editedAt: at('2026-12-03T23:40:00'),
      forward: userOrigin,
      replyTo: reply,
    });
  });
});

describe('用户名（username、forward_username、reply_username）', () => {
  const withUsername = { ...author, username: '@xiaohong' };

  it('三个属性的位置：username 在 uid 后、time 前；forward_username 在 forward_uid 后；reply_username 在 reply_uid 后', () => {
    expect(
      openTag({
        author: withUsername,
        createdAt,
        forward: { ...userOrigin, username: '@xiaoming' },
        replyTo: { ...reply, username: '@xiaoming' },
      }),
    ).toBe(
      '<message from="小红" uid="1002" username="@xiaohong" time="2026-12-03 23:25 周四"' +
        ' forward_from="小明" forward_type="user" forward_uid="1001" forward_username="@xiaoming" forward_time="2026-12-01 10:00"' +
        ' reply_to="小明" reply_uid="1001" reply_username="@xiaoming" reply_time="2026-12-03 23:19" reply_text="明天几点开会？">',
    );
  });

  it('有的写、没有的不写；没有 uid 时照样写在 uid 的位置后面；群、频道的来源也能有', () => {
    expect(openTag({ author: withUsername, createdAt })).toBe(
      '<message from="小红" uid="1002" username="@xiaohong" time="2026-12-03 23:25 周四">',
    );
    expect(openTag({ author: { name: '小红', username: '@xiaohong' }, createdAt })).toBe(
      '<message from="小红" username="@xiaohong" time="2026-12-03 23:25 周四">',
    );
    expect(
      openTag({
        author,
        createdAt,
        forward: {
          name: '某频道',
          type: 'channel',
          username: '@some_channel',
          createdAt: userOrigin.createdAt,
        },
      }),
    ).toBe(
      `${head} forward_from="某频道" forward_type="channel" forward_username="@some_channel" forward_time="2026-12-01 10:00">`,
    );
    expect(openTag({ author, createdAt, replyTo: { name: '某频道', username: '@ch' } })).toBe(
      `${head} reply_to="某频道" reply_username="@ch">`,
    );
  });

  it('被回复的是助手自己的消息：不写 reply_username（同 reply_uid）', () => {
    expect(
      openTag({
        author,
        createdAt,
        replyTo: { ...reply, name: '洛璃', uid: '999', username: '@nori_bot', assistant: true },
      }),
    ).toBe(`${head} reply_to="你" reply_time="2026-12-03 23:19" reply_text="明天几点开会？">`);
  });

  it('转义和别的属性一样', () => {
    expect(openTag({ author: { ...author, username: '@a"<b>&c' }, createdAt })).toBe(
      '<message from="小红" uid="1002" username="@a&quot;&lt;b&gt;&amp;c" time="2026-12-03 23:25 周四">',
    );
  });

  it('存的时候去掉首尾空白；是空的、有换行等控制字符的不存；没有用户名的发言人原样存', async () => {
    const conversation = createConversation({
      settings: fixedSettings({ model: replyingModel() }),
      prompts: testPrompts('你是测试助手'),
    });
    const stored = async (username: unknown) =>
      (
        await conversation.append({
          author: { ...author, username } as never,
          text: '正文',
          createdAt,
          forward: { ...userOrigin, username } as never,
          replyTo: { ...reply, username } as never,
        })
      ).metadata;

    expect(await stored('  @xiaohong ')).toMatchObject({
      author: { ...author, username: '@xiaohong' },
      forward: { ...userOrigin, username: '@xiaohong' },
      replyTo: { ...reply, username: '@xiaohong' },
    });
    for (const bad of ['', '   ', '@a\nb', '@a\tb', '@a\u0000b', '@a b', 42, null, undefined]) {
      const metadata = await stored(bad);
      expect(metadata?.author, JSON.stringify(bad)).toEqual(author);
      expect(metadata?.forward, JSON.stringify(bad)).toEqual(userOrigin);
      expect(metadata?.replyTo, JSON.stringify(bad)).toEqual(reply);
    }
    // 没有这一项：和以前一样，存的就是给的那些
    const plain = await conversation.append({ author, text: '正文', createdAt });
    expect(plain.metadata).toEqual({ author, createdAt });
  });

  it('没有用户名的消息：标签里不多出东西（和只加了星期以前一样）', async () => {
    const model = replyingModel();
    const conversation = createConversation({
      settings: fixedSettings({ model }),
      prompts: testPrompts('你是测试助手'),
    });
    await conversation.append({
      author,
      text: '十点',
      createdAt,
      forward: userOrigin,
      replyTo: reply,
    });
    for await (const _ of conversation.reply()) void _;
    expect(userTexts(model)).toEqual([
      `${head} forward_from="小明" forward_type="user" forward_uid="1001" forward_time="2026-12-01 10:00"` +
        ' reply_to="小明" reply_uid="1001" reply_time="2026-12-03 23:19" reply_text="明天几点开会？">\n十点\n</message>',
    ]);
    expect(userTexts(model)[0]).not.toContain('username');
  });
});
