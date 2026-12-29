import { afterEach, describe, expect, it } from 'vitest';
import {
  createMemoryFileStore,
  createMemoryStorage,
  type Message,
  type ModelCall,
  type StickerMark,
  type Storage,
  type StoredToolContent,
} from '../core/index.js';
import { pngBytes, testService } from './test-kit.js';
import type {
  ApiMessage,
  ConversationResponse,
  ConversationRow,
  ConversationsResponse,
  MessagesResponse,
  TodaySummary,
} from './types.js';

type Part = Message['parts'][number];

let nextId = 0;
function message(
  role: 'user' | 'assistant',
  parts: Part[] | string,
  metadata: Partial<NonNullable<Message['metadata']>> = {},
): Message {
  return {
    id: `m${++nextId}`,
    role,
    metadata: { createdAt: '2026-11-01T10:00:00.000Z', ...metadata },
    parts: typeof parts === 'string' ? [{ type: 'text', text: parts }] : parts,
  };
}

const alice = { id: '11', name: 'Alice Liddell' };
const bob = { id: '22', name: 'Bob' };

/** 依次写入消息，返回会话 id */
async function conversation(
  storage: Storage,
  info: { platform: string; platformConversationId?: string; title?: string },
  messages: Message[] = [],
): Promise<string> {
  const id = await storage.createConversation(info);
  const store = await storage.openConversation(id);
  for (const m of messages) await store.add(m);
  return id;
}

async function json<T>(response: Response | Promise<Response>): Promise<T> {
  return (await response).json() as Promise<T>;
}

const sse: Array<ReadableStreamDefaultReader<Uint8Array>> = [];
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const reader of sse.splice(0)) await reader.cancel().catch(() => {});
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe('会话列表', () => {
  it('按最后一条消息的时间倒序；没有消息的按建立时间；种类、预览、条数、段数', async () => {
    const storage = createMemoryStorage();
    const group = await conversation(
      storage,
      { platform: 'telegram', platformConversationId: '-1001', title: '读书会' },
      [
        message('assistant', '更早'),
        message('user', '  下周\n读什么\t好呀？  ', {
          author: alice,
          createdAt: '2026-11-01T12:00:00.000Z',
        }),
      ],
    );
    const dm = await conversation(
      storage,
      { platform: 'telegram', platformConversationId: '11', title: '与 Alice Liddell 的私聊' },
      [
        message('user', [{ type: 'file', mediaType: 'image/png', url: 'luoli-file:x.png' }], {
          author: alice,
          createdAt: '2026-11-01T13:00:00.000Z',
        }),
      ],
    );
    const cli = await conversation(storage, { platform: 'cli' }, [
      message('assistant', 'x'.repeat(200), { createdAt: '2026-11-01T11:00:00.000Z' }),
    ]);
    // 洛璃的回复带列表、表格、引用，比 80 个字长
    const reply = [
      '\n\n可以看这几本：',
      '',
      '- 《三体》',
      '- 《球状闪电》',
      '',
      '> 都是刘慈欣的',
      '',
      '| 书名 | 页数 |',
      '|---|---|',
      '| 三体 | 302 |',
      '| 球状闪电 | 368 |',
      '',
      '读完再说说感想吧，下周四晚上八点在老地方见，记得带上笔记本和你最喜欢的那支笔。',
    ].join('\n');
    const reading = await conversation(storage, { platform: 'web' }, [
      message('assistant', reply, { createdAt: '2026-11-01T10:00:00.000Z' }),
    ]);
    const { request } = await testService({ storage });
    const web = await storage.createConversation({ platform: 'web', title: '新对话' });

    const { conversations } = await json<ConversationsResponse>(request('/api/conversations'));

    expect(conversations.map((c) => c.id)).toEqual([web, dm, group, cli, reading]);
    const byId = Object.fromEntries(conversations.map((c) => [c.id, c]));
    expect(byId[group]).toEqual({
      id: group,
      platform: 'telegram',
      kind: 'group',
      title: '读书会',
      platformConversationId: '-1001',
      createdAt: expect.any(String),
      lastAt: '2026-11-01T12:00:00.000Z',
      // 预览去掉首尾空白，换行和中间的空白留着（压成一行由面板做）
      last: {
        seq: 2,
        createdAt: '2026-11-01T12:00:00.000Z',
        role: 'user',
        author: 'Alice Liddell',
        text: '下周\n读什么\t好呀？',
      },
      messages: 2,
      segments: 1,
      unread: 0,
      readSeq: 2,
      memories: 0,
    });
    expect(byId[dm]).toMatchObject({ kind: 'private', last: { text: '[图片]' } });
    expect(byId[cli]).toMatchObject({ kind: 'cli', readSeq: 1 });
    expect(byId[cli]!.title).toBeUndefined();
    // 助手的消息没有作者；预览最多 80 个字符
    expect(byId[cli]!.last).toEqual({
      seq: 1,
      createdAt: '2026-11-01T11:00:00.000Z',
      role: 'assistant',
      text: 'x'.repeat(80),
    });
    // 带列表、表格、引用的回复：换行和 Markdown 的符号都留着（面板去符号再压成一行），照旧截到 80 个字
    expect(byId[reading]!.last!.text).toBe(reply.trim().slice(0, 80));
    expect(byId[reading]!.last!.text).toContain('\n- 《三体》\n- 《球状闪电》\n\n> 都是');
    expect(byId[reading]!.last!.text).toHaveLength(80);
    expect(byId[web]).toMatchObject({ kind: 'web', messages: 0, segments: 1, unread: 0 });
    expect(byId[web]!.last).toBeUndefined();
    expect(byId[web]!.lastAt).toBe(byId[web]!.createdAt);
  });

  it('预览：只有一张贴纸的写「[贴纸 😂]」、没有 emoji 时「[贴纸]」，只有照片的、几张图的写「[图片]」，有文字的写文字', async () => {
    const storage = createMemoryStorage();
    const image = (name: string) => ({
      type: 'file' as const,
      mediaType: 'image/webp',
      url: `luoli-file:${name}.webp`,
    });
    const say = (parts: Message['parts'], stickers?: StickerMark[]) =>
      conversation(storage, { platform: 'telegram' }, [
        message('user', parts, { author: alice, ...(stickers ? { stickers } : {}) }),
      ]);
    const laughing = { url: 'luoli-file:a.webp', emoji: '😂' };
    const expected: Array<[string, string]> = [
      [await say([image('a')], [laughing]), '[贴纸 😂]'],
      [await say([image('b')], [{ url: 'luoli-file:b.webp' }]), '[贴纸]'],
      [await say([image('c')]), '[图片]'],
      [await say([image('a'), image('c')], [laughing]), '[图片]'],
      [await say([{ type: 'text', text: '[贴纸 😀]' }]), '[贴纸 😀]'],
      [await say([{ type: 'text', text: '哈哈' }, image('a')], [laughing]), '哈哈'],
    ];
    const { request } = await testService({ storage });
    const { conversations } = await json<ConversationsResponse>(request('/api/conversations'));
    const texts = new Map(conversations.map((row) => [row.id, row.last?.text]));
    expect(expected.map(([id]) => texts.get(id))).toEqual(expected.map(([, text]) => text));
  });

  it('一个会话：那一行加全部段；不认识的 id 返回 404 与 JSON', async () => {
    const storage = createMemoryStorage();
    const id = await conversation(storage, { platform: 'telegram', title: '读书会' }, [
      message('user', '一', { author: alice }),
      message('user', '二', { author: alice }),
    ]);
    await (
      await storage.openConversation(id)
    ).addSegment({ startSeq: 2, startReason: 'idle', priorSummary: '聊了第一件事' });
    const { request } = await testService({ storage });

    const detail = await json<ConversationResponse>(request(`/api/conversations/${id}`));
    expect(detail.conversation).toMatchObject({ id, segments: 2, messages: 2 });
    expect(detail.segments).toEqual([
      {
        startSeq: 1,
        startReason: 'first',
        conversationTitle: '读书会',
        createdAt: expect.any(String),
      },
      {
        startSeq: 2,
        startReason: 'idle',
        conversationTitle: '读书会',
        priorSummary: '聊了第一件事',
        createdAt: expect.any(String),
      },
    ]);

    for (const path of ['/api/conversations/nope', '/api/conversations/nope/messages']) {
      const response = await request(path);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: '没有这个会话' });
    }
  });
});

describe('未读', () => {
  it('第一次打开 web.db 时现有会话都算看过；之后来的、之后新建的会话从头算', async () => {
    const storage = createMemoryStorage();
    const old = await conversation(
      storage,
      { platform: 'telegram', platformConversationId: '-1001' },
      [message('user', '以前的', { author: alice })],
    );
    const { request } = await testService({ storage });
    await (await storage.openConversation(old)).add(message('user', '新来的', { author: bob }));
    const fresh = await conversation(
      storage,
      { platform: 'telegram', platformConversationId: '-1002' },
      [message('user', '一', { author: alice }), message('user', '二', { author: bob })],
    );

    const { conversations } = await json<ConversationsResponse>(request('/api/conversations'));
    const byId = Object.fromEntries(conversations.map((c) => [c.id, c]));
    expect(byId[old]).toMatchObject({ unread: 1, readSeq: 1 });
    expect(byId[fresh]).toMatchObject({ unread: 2, readSeq: 0 });
  });

  it('Telegram 只算用户发的，洛璃的回复不算；网页会话只算洛璃说的，中止、出错的半截也算，自己发的、事件不算；CLI 不算', async () => {
    const storage = createMemoryStorage();
    const { request } = await testService({ storage });
    const group = await conversation(
      storage,
      { platform: 'telegram', platformConversationId: '-1001' },
      [
        message('user', '一', { author: alice }),
        message('assistant', '回复'),
        message('user', '二', { author: bob }),
        message('assistant', '回复'),
      ],
    );
    const dm = await conversation(storage, { platform: 'telegram', platformConversationId: '11' }, [
      message('user', '私聊', { author: alice }),
    ]);
    const cli = await conversation(storage, { platform: 'cli' }, [
      message('user', 'CLI', { author: { name: 'Carol' } }),
    ]);
    const web = await conversation(storage, { platform: 'web' }, [
      message('user', '网页', { author: { name: 'Carol' } }),
      message('assistant', '说完的'),
      message('user', '再说说', { author: { name: 'Carol' } }),
      message('assistant', '说到一半', { aborted: true }),
      message('user', '该喝水了', { event: { type: 'task', taskId: 1 } }),
      message('assistant', '出错了', { failed: true }),
    ]);

    const { conversations } = await json<ConversationsResponse>(request('/api/conversations'));
    const unread = Object.fromEntries(conversations.map((c) => [c.id, c.unread]));
    expect(unread).toEqual({ [group]: 2, [dm]: 1, [cli]: 0, [web]: 3 });
    const read = await request(`/api/conversations/${web}/read`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ seq: 6 }),
    });
    expect(await read.json()).toMatchObject({ readSeq: 6, unread: 0 });
  });

  it('标记已读：只往前走，超过最后一条按最后一条；返回那一行并推给面板', async () => {
    const storage = createMemoryStorage();
    const { request } = await testService({ storage });
    const id = await conversation(storage, { platform: 'telegram', platformConversationId: '-1' }, [
      message('user', '一', { author: alice }),
      message('user', '二', { author: alice }),
      message('user', '三', { author: alice }),
    ]);
    const events = await request('/api/events');
    const reader = events.body!.getReader();
    sse.push(reader);
    const read = (seq: unknown) =>
      request(`/api/conversations/${id}/read`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ seq }),
      });

    expect(await json<ConversationRow>(read(2))).toMatchObject({ readSeq: 2, unread: 1 });
    expect(await json<ConversationRow>(read(1))).toMatchObject({ readSeq: 2, unread: 1 });
    expect(await json<ConversationRow>(read(999))).toMatchObject({ readSeq: 3, unread: 0 });

    // 连着的面板收到这个会话的新一行
    const decoder = new TextDecoder();
    let text = '';
    while ((text.match(/event: conversation/g) ?? []).length < 3) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    const rows = text
      .split('\n\n')
      .filter((block) => block.startsWith('event: conversation'))
      .map((block) => JSON.parse(block.split('\n')[1]!.slice('data: '.length)) as ConversationRow);
    expect(rows.map((row) => [row.id, row.readSeq, row.unread])).toEqual([
      [id, 2, 1],
      [id, 2, 1],
      [id, 3, 0],
    ]);

    // 参数不对：400；会话不存在：404；不是 JSON：415
    for (const seq of [-1, 1.5, 'x', null]) expect((await read(seq)).status).toBe(400);
    const missing = await request('/api/conversations/nope/read', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"seq":1}',
    });
    expect(missing.status).toBe(404);
    const form = await request(`/api/conversations/${id}/read`, {
      method: 'POST',
      body: 'seq=1',
    });
    expect(form.status).toBe(415);
    const broken = await request(`/api/conversations/${id}/read`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{',
    });
    expect(broken.status).toBe(400);
    expect(await broken.json()).toEqual({ error: '请求参数不对：请求体不是合法的 JSON' });
  });
});

describe('消息', () => {
  async function withMessages(count: number) {
    const storage = createMemoryStorage();
    const written: Message[] = [];
    for (let i = 1; i <= count; i++) {
      written.push(
        message(i % 2 ? 'user' : 'assistant', `第 ${i} 条`, i % 2 ? { author: alice } : {}),
      );
    }
    const id = await conversation(storage, { platform: 'cli' }, written);
    const service = await testService({ storage });
    const page = (query = '') =>
      json<MessagesResponse>(service.request(`/api/conversations/${id}/messages${query}`));
    return { ...service, id, written, page };
  }

  const seqs = (response: MessagesResponse) => response.messages.map((m) => m.seq);

  it('分批取：从最新往前，按序号升序；before、limit；前面还有没有', async () => {
    const { page, written } = await withMessages(7);

    const latest = await page('?limit=3');
    expect(seqs(latest)).toEqual([5, 6, 7]);
    expect(latest.hasMore).toBe(true);
    expect(latest.messages[0]).toEqual({
      seq: 5,
      id: written[4]!.id,
      role: 'user',
      createdAt: '2026-11-01T10:00:00.000Z',
      message: written[4],
      tools: {},
      images: {},
    });
    expect(seqs(await page('?before=5&limit=3'))).toEqual([2, 3, 4]);
    const first = await page('?before=2&limit=3');
    expect(seqs(first)).toEqual([1]);
    expect(first.hasMore).toBe(false);
    expect(await page('?before=1')).toEqual({ messages: [], hasMore: false });
    const all = await page();
    expect(seqs(all)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(all.hasMore).toBe(false);
  });

  it('工具结果的文字超过 2000 个字符时截短，给出原来的长度；图片照留', async () => {
    const storage = createMemoryStorage();
    const fileStore = createMemoryFileStore();
    const image = await fileStore.save({
      data: pngBytes(800, 600, 'tool'),
      mediaType: 'image/png',
    });
    const long = '字'.repeat(5000);
    const withImage: StoredToolContent = {
      type: 'luoli-content',
      parts: [
        { type: 'text', text: '图'.repeat(3000) },
        { type: 'image', url: image, mediaType: 'image/png', width: 800, height: 600, bytes: 52 },
      ],
    };
    const tools = [
      {
        type: 'tool-fetch',
        toolCallId: 'long',
        state: 'output-available',
        input: { url: 'a' },
        output: long,
      },
      {
        type: 'tool-fetch',
        toolCallId: 'short',
        state: 'output-available',
        input: { url: 'b' },
        output: { ok: true },
      },
      {
        type: 'tool-fetch',
        toolCallId: 'json',
        state: 'output-available',
        input: {},
        output: { text: 'j'.repeat(3000) },
      },
      {
        type: 'tool-fetch',
        toolCallId: 'image',
        state: 'output-available',
        input: {},
        output: withImage,
      },
      {
        type: 'tool-fetch',
        toolCallId: 'error',
        state: 'output-error',
        input: {},
        errorText: 'e'.repeat(2500),
      },
    ] as unknown as Part[];
    const stored = message('assistant', [...tools, { type: 'text', text: '读完了' }]);
    const id = await conversation(storage, { platform: 'cli' }, [stored]);
    const { request } = await testService({ storage, fileStore });

    const { messages } = await json<MessagesResponse>(request(`/api/conversations/${id}/messages`));
    const [got] = messages as [ApiMessage];
    const parts = got.message.parts as Array<Record<string, unknown>>;

    expect(got.tools).toEqual({
      long: { chars: 5000, truncated: true },
      short: { chars: 11, truncated: false },
      json: { chars: JSON.stringify({ text: 'j'.repeat(3000) }).length, truncated: true },
      image: { chars: 3000, truncated: true },
      error: { chars: 2500, truncated: true },
    });
    expect(parts[0]!.output).toBe('字'.repeat(2000));
    expect(parts[1]!.output).toEqual({ ok: true });
    expect(parts[2]!.output).toBe(JSON.stringify({ text: 'j'.repeat(3000) }).slice(0, 2000));
    expect(parts[3]!.output).toEqual({
      type: 'luoli-content',
      parts: [{ type: 'text', text: '图'.repeat(2000) }, withImage.parts[1]],
    });
    expect(parts[4]!.errorText).toBe('e'.repeat(2000));
    expect(parts[5]).toEqual({ type: 'text', text: '读完了' });
    // 工具结果里的图片也在 images 里
    expect(got.images).toEqual({
      [image]: { src: `/api/files/${image.slice('luoli-file:'.length)}`, width: 800, height: 600 },
    });
  });

  /** 一条带着这些工具调用的回复写进会话，经接口取回来；secrets 是要抹掉的秘密 */
  async function toolParts(tools: Array<Record<string, unknown>>, secrets: string[]) {
    const storage = createMemoryStorage();
    const stored = message(
      'assistant',
      tools.map((tool) => ({ type: 'tool-fetch', input: {}, ...tool })) as unknown as Part[],
    );
    const id = await conversation(storage, { platform: 'cli' }, [stored]);
    const { request } = await testService({ storage, secrets });
    const { messages } = await json<MessagesResponse>(request(`/api/conversations/${id}/messages`));
    const [got] = messages as [ApiMessage];
    return {
      got,
      parts: got.message.parts as Array<Record<string, unknown>>,
      /** 数据库里存着的那条 */
      kept: await (await storage.openConversation(id)).get(stored.id),
      stored,
    };
  }

  it('工具的报错里带着密钥：给出去的抹成 ***，存着的仍是原文；成功的结果照原样给', async () => {
    const key = 'sk-test-0123456789';
    const errorText = `请求失败：Bearer ${key} 无效`;
    const { got, parts, kept, stored } = await toolParts(
      [
        { toolCallId: 'failed', state: 'output-error', errorText },
        { toolCallId: 'plain', state: 'output-error', errorText: '找不到网页' },
        { toolCallId: 'ok', state: 'output-available', output: `正文里的 ${key}` },
      ],
      [key],
    );

    expect(parts[0]!.errorText).toBe('请求失败：Bearer *** 无效');
    expect(parts[1]!.errorText).toBe('找不到网页');
    expect(parts[2]!.output).toBe(`正文里的 ${key}`);
    // 长度按抹过的算
    expect(got.tools).toEqual({
      failed: { chars: '请求失败：Bearer *** 无效'.length, truncated: false },
      plain: { chars: 5, truncated: false },
      ok: { chars: `正文里的 ${key}`.length, truncated: false },
    });
    expect(kept).toEqual(stored);
  });

  it('工具的报错先抹密钥再截短：密钥跨在第 2000 个字符上时不漏半截，抹完放得下的不算截短', async () => {
    const key = 'sk-test-0123456789';
    const { got, parts } = await toolParts(
      [
        {
          toolCallId: 'edge',
          state: 'output-error',
          errorText: `${'e'.repeat(1990)}${key}${'f'.repeat(100)}`,
        },
        { toolCallId: 'fits', state: 'output-error', errorText: `${'e'.repeat(1990)}${key}` },
      ],
      [key],
    );

    expect(parts[0]!.errorText).toBe(`${'e'.repeat(1990)}***${'f'.repeat(7)}`);
    expect(parts[1]!.errorText).toBe(`${'e'.repeat(1990)}***`);
    expect(JSON.stringify(got)).not.toContain('sk-');
    expect(got.tools).toEqual({
      edge: { chars: 2093, truncated: true },
      fits: { chars: 1993, truncated: false },
    });
  });

  it('图片：地址 → 取图的路径与宽高；文件不在了、不是图片（ADR-0024 发的文件）为 null', async () => {
    const storage = createMemoryStorage();
    const fileStore = createMemoryFileStore();
    const photo = await fileStore.save({
      data: pngBytes(1280, 720, 'photo'),
      mediaType: 'image/png',
    });
    const lost = `luoli-file:${'0'.repeat(64)}.jpg`;
    const pdf = await fileStore.save({
      data: new TextEncoder().encode('%PDF-1.7'),
      mediaType: 'application/pdf',
    });
    const id = await conversation(storage, { platform: 'telegram' }, [
      message(
        'user',
        [
          { type: 'text', text: '看图' },
          { type: 'file', mediaType: 'image/png', url: photo },
          { type: 'file', mediaType: 'image/jpeg', url: lost },
          { type: 'file', mediaType: 'application/pdf', url: pdf },
        ],
        { author: alice },
      ),
    ]);
    const { request } = await testService({ storage, fileStore });

    const { messages } = await json<MessagesResponse>(request(`/api/conversations/${id}/messages`));
    expect(messages[0]!.images).toEqual({
      [photo]: { src: `/api/files/${photo.slice('luoli-file:'.length)}`, width: 1280, height: 720 },
      [lost]: null,
      [pdf]: null,
    });
  });
});

describe('今天的汇总', () => {
  /** 一次模型调用，默认是今天正常完成的回复 */
  function call(fields: Partial<ModelCall> = {}): ModelCall {
    return {
      purpose: 'reply',
      replyId: 'r',
      model: 'm',
      startedAt: '2026-11-08T02:00:00.000Z',
      durationMs: 1000,
      attempts: 1,
      outcome: 'completed',
      inputTokens: 100,
      cacheReadTokens: 60,
      outputTokens: 20,
      ...fields,
    };
  }

  /** 24 个钟点都没有 token */
  const noTokens = (): TodaySummary['tokenHours'] =>
    Array.from({ length: 24 }, () => ({ inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 }));

  it('服务器时区的今天 0 点起；回复数只算回复，token 算上摘要；各会话的回复数', async () => {
    const storage = createMemoryStorage();
    const group = await conversation(storage, { platform: 'telegram', title: '读书会' });
    const cli = await conversation(storage, { platform: 'cli' });
    const storeGroup = await storage.openConversation(group);
    const storeCli = await storage.openConversation(cli);
    // 新加坡（UTC+8）2026-11-08 的 0 点是 2026-11-07T16:00Z
    await storeGroup.recordCall(call({ startedAt: '2026-11-07T15:59:59.999Z' }));
    await storeGroup.recordCall(call({ startedAt: '2026-11-07T16:00:00.000Z' }));
    await storeGroup.recordCall(call());
    await storeCli.recordCall(call());
    await storeCli.recordCall(
      call({
        outcome: 'failed',
        inputTokens: 5,
        cacheReadTokens: undefined,
        outputTokens: undefined,
      }),
    );
    await storeGroup.recordCall(
      call({
        purpose: 'summary',
        replyId: undefined,
        inputTokens: 1000,
        cacheReadTokens: 0,
        outputTokens: 300,
      }),
    );
    const { request } = await testService({
      storage,
      timeZone: 'Asia/Singapore',
      now: () => new Date('2026-11-08T15:59:00.000Z'),
    });

    // 每 5 分钟的回复数：0 点的一次在第 0 段，默认的 02:00Z 是新加坡 10:00，在第 120 段
    const slots = Array.from({ length: 288 }, () => 0);
    slots[0] = 1;
    slots[120] = 2;
    // 每个钟点的 token：0 点一次回复；10 点两次回复、一次失败的回复和一次摘要
    const tokenHours = noTokens();
    tokenHours[0] = { inputTokens: 100, cacheReadTokens: 60, outputTokens: 20 };
    tokenHours[10] = {
      inputTokens: 100 * 2 + 5 + 1000,
      cacheReadTokens: 60 * 2,
      outputTokens: 20 * 2 + 300,
    };
    expect(await json<TodaySummary>(request('/api/today'))).toEqual({
      date: '2026-11-08',
      timeZone: 'Asia/Singapore',
      since: '2026-11-07T16:00:00.000Z',
      replies: 3,
      failedReplies: 1,
      inputTokens: 100 * 3 + 5 + 1000,
      cacheReadTokens: 60 * 3,
      outputTokens: 20 * 3 + 300,
      tokensByPurpose: {
        reply: { inputTokens: 100 * 3 + 5, cacheReadTokens: 60 * 3, outputTokens: 20 * 3 },
        summary: { inputTokens: 1000, cacheReadTokens: 0, outputTokens: 300 },
        curate: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
        caption: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
        merge: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
        worker: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
        title: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
      },
      // 默认的调用没有首段输出时间
      replyTiming: {
        replies: 3,
        totalMs: 3000,
        maxMs: 1000,
        firstOutputReplies: 0,
        firstOutputTotalMs: 0,
      },
      conversations: [
        {
          id: group,
          title: '读书会',
          replies: 2,
          inputTokens: 100 * 2 + 1000,
          cacheReadTokens: 60 * 2,
          outputTokens: 20 * 2 + 300,
        },
        { id: cli, replies: 1, inputTokens: 105, cacheReadTokens: 60, outputTokens: 20 },
      ],
      slots,
      tokenHours,
      callsBeforeToday: 1,
    });
  });

  it('token 按用途分、加起来等于总数；回复的耗时只算今天正常完成的回复', async () => {
    const storage = createMemoryStorage();
    const group = await conversation(storage, { platform: 'telegram', title: '读书会' });
    const cli = await conversation(storage, { platform: 'cli' });
    const storeGroup = await storage.openConversation(group);
    const storeCli = await storage.openConversation(cli);
    // 昨天（新加坡）的回复不算，耗时再长也不算
    await storeGroup.recordCall(
      call({ startedAt: '2026-11-07T15:59:59.999Z', durationMs: 99_000, firstOutputMs: 1 }),
    );
    await storeGroup.recordCall(call({ durationMs: 2000, firstOutputMs: 500 }));
    await storeCli.recordCall(call({ durationMs: 3001, firstOutputMs: undefined }));
    await storeCli.recordCall(call({ durationMs: 6000, firstOutputMs: 900 }));
    // 失败、中止的回复不进耗时
    await storeCli.recordCall(call({ outcome: 'failed', durationMs: 60_000, firstOutputMs: 1 }));
    await storeCli.recordCall(call({ outcome: 'aborted', durationMs: 60_000, firstOutputMs: 1 }));
    await storeGroup.recordCall(
      call({
        purpose: 'summary',
        replyId: undefined,
        inputTokens: 1000,
        cacheReadTokens: 400,
        outputTokens: 300,
      }),
    );
    await storeGroup.recordCall(
      call({ purpose: 'curate', inputTokens: 500, cacheReadTokens: 450, outputTokens: 50 }),
    );
    // worker 不算回复：不进回复数、耗时，失败的也不算失败的回复
    await storeGroup.recordCall(
      call({
        purpose: 'worker',
        durationMs: 90_000,
        firstOutputMs: 1,
        inputTokens: 7000,
        cacheReadTokens: 6000,
        outputTokens: 800,
      }),
    );
    await storeGroup.recordCall(
      call({
        purpose: 'worker',
        outcome: 'failed',
        inputTokens: 30,
        cacheReadTokens: 0,
        outputTokens: 1,
      }),
    );
    const { request } = await testService({
      storage,
      timeZone: 'Asia/Singapore',
      now: () => new Date('2026-11-08T15:59:00.000Z'),
    });

    const today = await json<TodaySummary>(request('/api/today'));
    expect(today.tokensByPurpose).toEqual({
      reply: { inputTokens: 100 * 5, cacheReadTokens: 60 * 5, outputTokens: 20 * 5 },
      summary: { inputTokens: 1000, cacheReadTokens: 400, outputTokens: 300 },
      curate: { inputTokens: 500, cacheReadTokens: 450, outputTokens: 50 },
      caption: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
      merge: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
      worker: { inputTokens: 7030, cacheReadTokens: 6000, outputTokens: 801 },
      title: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    });
    const purposes = Object.values(today.tokensByPurpose);
    expect(purposes.reduce((sum, t) => sum + t.inputTokens, 0)).toBe(today.inputTokens);
    expect(purposes.reduce((sum, t) => sum + t.cacheReadTokens, 0)).toBe(today.cacheReadTokens);
    expect(purposes.reduce((sum, t) => sum + t.outputTokens, 0)).toBe(today.outputTokens);
    // 三次回复；首段输出只算记了的两次
    expect(today.replyTiming).toEqual({
      replies: 3,
      totalMs: 11_001,
      maxMs: 6000,
      firstOutputReplies: 2,
      firstOutputTotalMs: 1400,
    });
    // 现有的几项照旧
    expect(today).toMatchObject({ replies: 3, failedReplies: 1 });
  });
});
