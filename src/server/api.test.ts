import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createMemoryFileStore,
  createMemoryStorage,
  openSqliteStorage,
  type Message,
  type ModelCall,
  type StickerMark,
  type Storage,
  type StoredToolContent,
} from '../core/index.js';
import { samples } from './send-files/test-files.js';
import { pngBytes, testService } from './test-kit.js';
import type {
  ApiMessage,
  ConversationResponse,
  ConversationRow,
  ConversationsResponse,
  ErrorResponse,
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

  it('只算 Telegram 里用户发的：洛璃的回复不算，CLI、网页会话不算', async () => {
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
      message('user', 'CLI', { author: { name: 'swim' } }),
    ]);
    const web = await conversation(storage, { platform: 'web' }, [
      message('user', '网页', { author: { name: 'swim' } }),
    ]);

    const { conversations } = await json<ConversationsResponse>(request('/api/conversations'));
    const unread = Object.fromEntries(conversations.map((c) => [c.id, c.unread]));
    expect(unread).toEqual({ [group]: 2, [dm]: 1, [cli]: 0, [web]: 0 });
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

  it('转发的来源、被回复的消息（ADR-0020）照样在 metadata 里带给面板', async () => {
    const storage = createMemoryStorage();
    const forwarded = message('user', '转发的正文', {
      author: alice,
      forward: { name: '某频道', type: 'channel', createdAt: '2026-11-01T02:00:00.000Z' },
      replyTo: {
        name: '洛璃',
        uid: '999',
        assistant: true,
        createdAt: '2026-11-01T09:00:00.000Z',
        text: '今晚有雨',
      },
    });
    const id = await conversation(storage, { platform: 'telegram' }, [forwarded]);
    const service = await testService({ storage });

    const { messages } = await json<MessagesResponse>(
      service.request(`/api/conversations/${id}/messages`),
    );
    expect(messages[0]?.message.metadata).toEqual(forwarded.metadata);
  });

  it('默认 200 条，最多 1000 条', async () => {
    const { page } = await withMessages(1003);

    const latest = await page();
    expect(latest.messages).toHaveLength(200);
    expect(seqs(latest)[0]).toBe(804);
    expect(latest.hasMore).toBe(true);
    const most = await page('?limit=1000');
    expect(most.messages).toHaveLength(1000);
    expect(most.hasMore).toBe(true);
    expect(seqs(await page('?before=4&limit=1000'))).toEqual([1, 2, 3]);
  });

  it('参数不对返回 400 与 JSON', async () => {
    const { request, id } = await withMessages(1);

    for (const query of [
      '?limit=0',
      '?limit=1001',
      '?limit=abc',
      '?limit=1.5',
      '?before=0',
      '?before=x',
    ]) {
      const response = await request(`/api/conversations/${id}/messages${query}`);
      expect(response.status).toBe(400);
      expect(((await response.json()) as ErrorResponse).error).toMatch(/^请求参数不对：/);
    }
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

  it('工具结果带只在这一次回复的部分、给界面的数据（ADR-0024）：长度只算常驻的文字，images 只有常驻的图片', async () => {
    const storage = createMemoryStorage();
    const fileStore = createMemoryFileStore();
    const image = await fileStore.save({
      data: pngBytes(800, 600, 'kept'),
      mediaType: 'image/png',
    });
    const output: StoredToolContent = {
      type: 'luoli-content',
      parts: [
        { type: 'text', text: '已发送' },
        { type: 'image', url: image, mediaType: 'image/png', width: 800, height: 600, bytes: 52 },
      ],
      transient: [
        { type: 'text', text: '以下附上已发送的图片。' },
        { type: 'image', mediaType: 'image/png', width: 10, height: 10, bytes: 99 },
      ],
      ui: { files: [{ name: 'cat.png' }] },
    };
    const tools = [
      { type: 'tool-send', toolCallId: 'short', state: 'output-available', input: {}, output },
      {
        type: 'tool-send',
        toolCallId: 'long',
        state: 'output-available',
        input: {},
        output: { ...output, parts: [{ type: 'text', text: '长'.repeat(3000) }] },
      },
    ] as unknown as Part[];
    const id = await conversation(storage, { platform: 'cli' }, [message('assistant', tools)]);
    const { request } = await testService({ storage, fileStore });

    const { messages } = await json<MessagesResponse>(request(`/api/conversations/${id}/messages`));
    const [got] = messages as [ApiMessage];
    const parts = got.message.parts as Array<Record<string, unknown>>;

    expect(got.tools).toEqual({
      short: { chars: 3, truncated: false },
      long: { chars: 3000, truncated: true },
    });
    expect(parts[0]!.output).toEqual(output);
    expect(parts[1]!.output).toMatchObject({ parts: [{ type: 'text', text: '长'.repeat(2000) }] });
    expect(got.images).toEqual({
      [image]: { src: `/api/files/${image.slice('luoli-file:'.length)}`, width: 800, height: 600 },
    });
  });

  it('存下来的消息形状不对：不让整批失败，缺的按空算，坏的段原样放过', async () => {
    // 核心写不出这样的消息：直接改 SQLite 里存的 JSON
    const dir = await mkdtemp(join(tmpdir(), 'luoli-odd-'));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path);
    cleanups.push(async () => {
      storage.close();
      await rm(dir, { recursive: true, force: true });
    });
    const fileStore = createMemoryFileStore();
    const good = await fileStore.save({ data: pngBytes(40, 30, 'good'), mediaType: 'image/png' });
    const id = await storage.createConversation({ platform: 'telegram' });
    const store = await storage.openConversation(id);
    for (const messageId of ['no-error-text', 'odd-parts', 'no-parts', 'not-object']) {
      await store.add(message('assistant', '占位', {}));
      const raw = new DatabaseSync(path);
      raw
        .prepare(
          'UPDATE messages SET id = ? WHERE id = (SELECT id FROM messages ORDER BY seq DESC LIMIT 1)',
        )
        .run(messageId);
      raw.close();
    }
    const createdAt = '2026-11-01T10:00:00.000Z';
    const stored: Record<string, unknown> = {
      // 工具出错但没有错误说明
      'no-error-text': {
        id: 'no-error-text',
        role: 'assistant',
        metadata: { createdAt },
        parts: [{ type: 'tool-fetch', toolCallId: 'e1', state: 'output-error', input: {} }],
      },
      // 段不是对象、图片没有地址、带图片的结果里有坏段、宽高不是数字
      'odd-parts': {
        id: 'odd-parts',
        role: 'assistant',
        metadata: { createdAt },
        parts: [
          null,
          3,
          { type: 'file', mediaType: 'image/png' },
          {
            type: 'tool-fetch',
            toolCallId: 'c1',
            state: 'output-available',
            input: {},
            output: {
              type: 'luoli-content',
              parts: [
                null,
                { type: 'text' },
                { type: 'text', text: '结果' },
                { type: 'image', mediaType: 'image/png' },
                { type: 'image', url: good, mediaType: 'image/png', width: '40', bytes: 1 },
              ],
            },
          },
          { type: 'text', text: '还在' },
        ],
      },
      // parts 不是数组；整条消息不是对象
      'no-parts': { id: 'no-parts', role: 'user', metadata: { createdAt }, parts: 'oops' },
      'not-object': null,
    };
    const raw = new DatabaseSync(path);
    for (const [messageId, value] of Object.entries(stored)) {
      raw
        .prepare('UPDATE messages SET ui_message = ? WHERE id = ?')
        .run(JSON.stringify(value), messageId);
    }
    raw.close();
    const { request } = await testService({ storage, fileStore });

    const response = await request(`/api/conversations/${id}/messages`);
    expect(response.status).toBe(200);
    const { messages } = (await response.json()) as MessagesResponse;
    const [noErrorText, oddParts, noParts, notObject] = messages as [
      ApiMessage,
      ApiMessage,
      ApiMessage,
      ApiMessage,
    ];

    expect(noErrorText.tools).toEqual({ e1: { chars: 0, truncated: false } });
    expect(noErrorText.message.parts).toEqual([
      { type: 'tool-fetch', toolCallId: 'e1', state: 'output-error', input: {} },
    ]);
    expect(oddParts.tools).toEqual({ c1: { chars: 2, truncated: false } });
    expect(oddParts.message.parts.slice(0, 3)).toEqual([
      null,
      3,
      { type: 'file', mediaType: 'image/png' },
    ]);
    expect(oddParts.message.parts.at(-1)).toEqual({ type: 'text', text: '还在' });
    // 只有地址对的图片进 images；宽高不是数字时不给宽高
    expect(oddParts.images).toEqual({
      [good]: { src: `/api/files/${good.slice('luoli-file:'.length)}` },
    });
    expect(noParts).toMatchObject({ id: 'no-parts', role: 'user', tools: {}, images: {} });
    expect(noParts.message.parts).toEqual([]);
    expect(notObject).toMatchObject({ seq: 4, id: '', role: 'user', tools: {}, images: {} });
    expect(notObject.message.parts).toEqual([]);
    // 会话列表与会话概况照常
    expect((await request('/api/conversations')).status).toBe(200);
    expect((await request(`/api/conversations/${id}`)).status).toBe(200);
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

  it('图片：动态、视频贴纸的缩略图带着原文件的地址和种类，按每条消息记着的给；没记、已经不在、记的不是贴纸文件时没有', async () => {
    const storage = createMemoryStorage();
    const fileStore = createMemoryFileStore();
    const thumb = await fileStore.save({ data: pngBytes(128, 128, 't'), mediaType: 'image/png' });
    const other = await fileStore.save({ data: pngBytes(320, 320, 'o'), mediaType: 'image/png' });
    const tgs = await fileStore.save({
      data: Uint8Array.from([0x1f, 0x8b, 0x08, 0]),
      mediaType: 'application/x-tgsticker',
    });
    const webm = await fileStore.save({ data: samples['video/webm'], mediaType: 'video/webm' });
    const say = (url: string, stickers: unknown) =>
      message('user', [{ type: 'file', mediaType: 'image/png', url }], {
        author: alice,
        stickers: stickers as StickerMark[],
      });
    const id = await conversation(storage, { platform: 'telegram' }, [
      say(thumb, [{ url: thumb, emoji: '😀', motion: tgs }]),
      say(other, [{ url: other, motion: webm }]),
      // 同一张缩略图，这一条没记原文件（没下载到）
      say(thumb, [{ url: thumb, emoji: '😀' }]),
      say(thumb, [{ url: thumb, motion: `luoli-file:${'0'.repeat(64)}.tgs` }]),
      say(thumb, [{ url: thumb, motion: other }]),
      say(thumb, [null, { url: thumb, motion: 5 }]),
      say(thumb, '坏的'),
    ]);
    const { request } = await testService({ storage, fileStore });

    const { messages } = await json<MessagesResponse>(request(`/api/conversations/${id}/messages`));
    const src = (url: string) => `/api/files/${url.slice('luoli-file:'.length)}`;
    const still = { src: src(thumb), width: 128, height: 128 };
    expect(messages.map((entry) => entry.images)).toEqual([
      { [thumb]: { ...still, motion: { src: src(tgs), kind: 'lottie' } } },
      {
        [other]: {
          src: src(other),
          width: 320,
          height: 320,
          motion: { src: src(webm), kind: 'video' },
        },
      },
      ...Array.from({ length: 5 }, () => ({ [thumb]: still })),
    ]);
    // 给的地址取得到
    expect((await request(src(tgs))).status).toBe(200);
    expect((await request(src(webm))).headers.get('content-type')).toBe('video/webm');
  });
});

describe('今日概况', () => {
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

    // 每个钟点的回复数：新加坡 0 点的一次、10 点的两次（默认 02:00Z）
    const hours = Array.from({ length: 24 }, () => 0);
    hours[0] = 1;
    hours[10] = 2;
    // 每 5 分钟：0 点的一次在第 0 段，默认的 02:00Z 是新加坡 10:00，在第 120 段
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
      },
      // 默认的调用没有首段输出时间
      replyTiming: { averageMs: 1000, maxMs: 1000 },
      conversations: [
        { id: group, title: '读书会', replies: 2 },
        { id: cli, replies: 1 },
      ],
      hours,
      slots,
      tokenHours,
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
    });
    const purposes = Object.values(today.tokensByPurpose);
    expect(purposes.reduce((sum, t) => sum + t.inputTokens, 0)).toBe(today.inputTokens);
    expect(purposes.reduce((sum, t) => sum + t.cacheReadTokens, 0)).toBe(today.cacheReadTokens);
    expect(purposes.reduce((sum, t) => sum + t.outputTokens, 0)).toBe(today.outputTokens);
    // 三次回复：平均 11001 / 3 = 3667，最长 6000；首段输出只平均记了的两次：(500 + 900) / 2
    expect(today.replyTiming).toEqual({ averageMs: 3667, maxMs: 6000, firstOutputAverageMs: 700 });
    // 现有的几项照旧
    expect(today).toMatchObject({ replies: 3, failedReplies: 1 });
  });

  it('今天没有回复时没有回复的耗时；按用途的 token 六种都给、全是 0', async () => {
    const storage = createMemoryStorage();
    const id = await conversation(storage, { platform: 'cli' });
    const store = await storage.openConversation(id);
    // 昨天的回复、今天失败的回复都不算回复
    await store.recordCall(call({ startedAt: '2026-11-07T10:00:00.000Z' }));
    await store.recordCall(
      call({
        outcome: 'failed',
        inputTokens: undefined,
        cacheReadTokens: undefined,
        outputTokens: undefined,
      }),
    );
    const { request } = await testService({
      storage,
      timeZone: 'Asia/Singapore',
      now: () => new Date('2026-11-08T15:59:00.000Z'),
    });

    const today = await json<TodaySummary>(request('/api/today'));
    expect(today.replies).toBe(0);
    expect('replyTiming' in today).toBe(false);
    const zero = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
    expect(today.tokensByPurpose).toEqual({
      reply: zero,
      summary: zero,
      curate: zero,
      caption: zero,
      merge: zero,
      worker: zero,
    });
  });

  it('每个钟点的回复数：24 项，按开始时刻在服务器时区的钟点分，和等于回复数', async () => {
    const storage = createMemoryStorage();
    const id = await conversation(storage, { platform: 'cli' });
    const store = await storage.openConversation(id);
    // 新加坡 09:30 开始、11:59 结束的一次算 9 点；09:00、09:59:59.999 也是 9 点；10:00 是 10 点
    await store.recordCall(call({ startedAt: '2026-11-08T01:30:00.000Z', durationMs: 8_940_000 }));
    await store.recordCall(call({ startedAt: '2026-11-08T01:00:00.000Z' }));
    await store.recordCall(call({ startedAt: '2026-11-08T01:59:59.999Z' }));
    await store.recordCall(call({ startedAt: '2026-11-08T02:00:00.000Z' }));
    // 23:59 开始的
    await store.recordCall(call({ startedAt: '2026-11-08T15:59:00.000Z' }));
    // 失败、中止的回复和摘要不算
    await store.recordCall(call({ startedAt: '2026-11-08T03:00:00.000Z', outcome: 'failed' }));
    await store.recordCall(call({ startedAt: '2026-11-08T03:00:00.000Z', outcome: 'aborted' }));
    await store.recordCall(
      call({ startedAt: '2026-11-08T04:00:00.000Z', purpose: 'summary', replyId: undefined }),
    );
    const { request } = await testService({
      storage,
      timeZone: 'Asia/Singapore',
      now: () => new Date('2026-11-08T15:59:30.000Z'),
    });

    const today = await json<TodaySummary>(request('/api/today'));
    expect(today.hours).toHaveLength(24);
    expect(today.hours.every((n) => Number.isInteger(n) && n >= 0)).toBe(true);
    expect(today.hours.reduce((a, b) => a + b, 0)).toBe(today.replies);
    expect(today.replies).toBe(5);
    expect(today.hours[9]).toBe(3);
    expect(today.hours[10]).toBe(1);
    expect(today.hours[23]).toBe(1);
  });

  it('夏令时结束那天：重复的那一小时两段并进同一项，每个钟点、每 5 分钟的都是', async () => {
    const storage = createMemoryStorage();
    const id = await conversation(storage, { platform: 'cli' });
    const store = await storage.openConversation(id);
    // 纽约 2026-11-01：01:30 夏令时与 01:30 冬令时各一次（1 点，第 18 段），02:30 一次（2 点，第 30 段）
    await store.recordCall(call({ startedAt: '2026-11-01T05:30:00.000Z' }));
    await store.recordCall(call({ startedAt: '2026-11-01T06:30:00.000Z' }));
    await store.recordCall(call({ startedAt: '2026-11-01T07:30:00.000Z' }));
    const { request } = await testService({
      storage,
      timeZone: 'America/New_York',
      now: () => new Date('2026-11-01T20:00:00.000Z'),
    });

    const today = await json<TodaySummary>(request('/api/today'));
    expect(today.hours).toHaveLength(24);
    expect(today.hours[1]).toBe(2);
    expect(today.hours[2]).toBe(1);
    expect(today.hours.reduce((a, b) => a + b, 0)).toBe(3);
    expect(today.slots).toHaveLength(288);
    expect(today.slots[18]).toBe(2);
    expect(today.slots[30]).toBe(1);
    expect(today.slots.reduce((a, b) => a + b, 0)).toBe(3);
  });

  it('每 5 分钟的回复数：288 项，按开始时刻在服务器时区的钟面分段，和等于回复数', async () => {
    const storage = createMemoryStorage();
    const id = await conversation(storage, { platform: 'cli' });
    const store = await storage.openConversation(id);
    // 新加坡 09:30:00、09:34:59.999 都在第 114 段（9 × 12 + 6），09:35:00 是第 115 段
    await store.recordCall(call({ startedAt: '2026-11-08T01:30:00.000Z' }));
    await store.recordCall(call({ startedAt: '2026-11-08T01:34:59.999Z' }));
    await store.recordCall(call({ startedAt: '2026-11-08T01:35:00.000Z' }));
    // 0 点整、23:59 开始的
    await store.recordCall(call({ startedAt: '2026-11-07T16:00:00.000Z' }));
    await store.recordCall(call({ startedAt: '2026-11-08T15:59:00.000Z' }));
    // 失败、中止的回复和摘要不算
    await store.recordCall(call({ startedAt: '2026-11-08T03:00:00.000Z', outcome: 'failed' }));
    await store.recordCall(call({ startedAt: '2026-11-08T03:00:00.000Z', outcome: 'aborted' }));
    await store.recordCall(
      call({ startedAt: '2026-11-08T04:00:00.000Z', purpose: 'summary', replyId: undefined }),
    );
    const { request } = await testService({
      storage,
      timeZone: 'Asia/Singapore',
      now: () => new Date('2026-11-08T15:59:30.000Z'),
    });

    const today = await json<TodaySummary>(request('/api/today'));
    expect(today.slots).toHaveLength(288);
    expect(today.slots.every((n) => Number.isInteger(n) && n >= 0)).toBe(true);
    expect(today.slots.reduce((a, b) => a + b, 0)).toBe(today.replies);
    expect(today.replies).toBe(5);
    expect(today.slots[0]).toBe(1);
    expect(today.slots[114]).toBe(2);
    expect(today.slots[115]).toBe(1);
    expect(today.slots[287]).toBe(1);
    // 每个钟点的数是它那 12 段之和
    expect(
      today.hours.map((_, h) => today.slots.slice(h * 12, h * 12 + 12).reduce((a, b) => a + b, 0)),
    ).toEqual(today.hours);
  });

  it('每 5 分钟的回复数：夏令时开始那天，被跳过的那一小时 12 段都是 0', async () => {
    const storage = createMemoryStorage();
    const id = await conversation(storage, { platform: 'cli' });
    const store = await storage.openConversation(id);
    // 纽约 2026-03-08：01:59 一次（第 23 段），凌晨 2 点跳到 3 点，03:00 一次（第 36 段）
    await store.recordCall(call({ startedAt: '2026-03-08T06:59:00.000Z' }));
    await store.recordCall(call({ startedAt: '2026-03-08T07:00:00.000Z' }));
    const { request } = await testService({
      storage,
      timeZone: 'America/New_York',
      now: () => new Date('2026-03-08T20:00:00.000Z'),
    });

    const today = await json<TodaySummary>(request('/api/today'));
    expect(today.slots).toHaveLength(288);
    expect(today.slots[23]).toBe(1);
    expect(today.slots[36]).toBe(1);
    expect(today.slots.slice(24, 36)).toEqual(Array.from({ length: 12 }, () => 0));
    expect(today.slots.reduce((a, b) => a + b, 0)).toBe(2);
  });

  it('每个钟点的 token：24 项，全部调用按开始时刻在服务器时区的钟点分，和等于三个总数', async () => {
    const storage = createMemoryStorage();
    const id = await conversation(storage, { platform: 'cli' });
    const other = await conversation(storage, { platform: 'telegram' });
    const store = await storage.openConversation(id);
    const storeOther = await storage.openConversation(other);
    const tokens = (inputTokens?: number, cacheReadTokens?: number, outputTokens?: number) => ({
      inputTokens,
      cacheReadTokens,
      outputTokens,
    });
    // 加尔各答（UTC+5:30）2026-11-08 的 0 点是 2026-11-07T18:30Z：钟点的分界在 UTC 的半点。
    // 09:59:59.999 开始、10 点以后才结束的算 9 点；10:00 是 10 点
    await store.recordCall(
      call({
        startedAt: '2026-11-08T04:29:59.999Z',
        durationMs: 3_600_000,
        ...tokens(1000, 800, 50),
      }),
    );
    await store.recordCall(call({ startedAt: '2026-11-08T04:30:00.000Z', ...tokens(200, 0, 7) }));
    // 9 点还有：另一个会话的摘要、失败的回复（没报用量）、中止的回复
    await storeOther.recordCall(
      call({
        purpose: 'summary',
        replyId: undefined,
        startedAt: '2026-11-08T03:30:00.000Z',
        ...tokens(5000, 4000, 300),
      }),
    );
    await store.recordCall(
      call({ startedAt: '2026-11-08T03:40:00.000Z', outcome: 'failed', ...tokens() }),
    );
    await store.recordCall(
      call({ startedAt: '2026-11-08T03:50:00.000Z', outcome: 'aborted', ...tokens(10, 4, 1) }),
    );
    // 没有回复的钟点也有 token：0 点整合并记忆，23 点整理记忆、描述图片
    await store.recordCall(
      call({ purpose: 'merge', startedAt: '2026-11-07T18:30:00.000Z', ...tokens(900, 0, 120) }),
    );
    await store.recordCall(
      call({ purpose: 'curate', startedAt: '2026-11-08T17:30:00.000Z', ...tokens(300, 250, 40) }),
    );
    await store.recordCall(
      call({ purpose: 'caption', startedAt: '2026-11-08T18:29:00.000Z', ...tokens(600, 0, 80) }),
    );
    // 昨天的不算
    await store.recordCall(call({ startedAt: '2026-11-07T18:29:59.999Z' }));
    const { request } = await testService({
      storage,
      timeZone: 'Asia/Kolkata',
      now: () => new Date('2026-11-08T18:29:30.000Z'),
    });

    const today = await json<TodaySummary>(request('/api/today'));
    const expected = noTokens();
    expected[0] = { inputTokens: 900, cacheReadTokens: 0, outputTokens: 120 };
    expected[9] = {
      inputTokens: 1000 + 5000 + 10,
      cacheReadTokens: 800 + 4000 + 4,
      outputTokens: 50 + 300 + 1,
    };
    expected[10] = { inputTokens: 200, cacheReadTokens: 0, outputTokens: 7 };
    expected[23] = { inputTokens: 300 + 600, cacheReadTokens: 250, outputTokens: 40 + 80 };
    expect(today.tokenHours).toEqual(expected);
    const sum = (key: 'inputTokens' | 'cacheReadTokens' | 'outputTokens') =>
      today.tokenHours.reduce((total, totals) => total + totals[key], 0);
    expect(sum('inputTokens')).toBe(today.inputTokens);
    expect(sum('cacheReadTokens')).toBe(today.cacheReadTokens);
    expect(sum('outputTokens')).toBe(today.outputTokens);
    // 每个钟点的回复数照旧只算正常完成的回复
    expect(today.hours[9]).toBe(1);
    expect(today.hours[23]).toBe(0);
  });

  it.each([
    // 01:30 夏令时与 01:30 冬令时各一次，02:30 一次：1 点两次，2 点一次
    ['结束那天，重复的那一小时并进一项', '2026-11-01', ['05:30', '06:30', '07:30'], { 1: 2, 2: 1 }],
    // 01:59 一次，凌晨 2 点跳到 3 点，03:00 一次：2 点是 0
    ['开始那天，跳过的那一小时是 0', '2026-03-08', ['06:59', '07:00'], { 1: 1, 3: 1 }],
  ])('每个钟点的 token：夏令时%s', async (_name, date, starts, calls) => {
    const storage = createMemoryStorage();
    const id = await conversation(storage, { platform: 'cli' });
    const store = await storage.openConversation(id);
    for (const time of starts)
      await store.recordCall(call({ startedAt: `${date}T${time}:00.000Z` }));
    const { request } = await testService({
      storage,
      timeZone: 'America/New_York',
      now: () => new Date(`${date}T20:00:00.000Z`),
    });

    const expected = noTokens();
    for (const [hour, n] of Object.entries(calls)) {
      expected[Number(hour)] = {
        inputTokens: 100 * n,
        cacheReadTokens: 60 * n,
        outputTokens: 20 * n,
      };
    }
    expect((await json<TodaySummary>(request('/api/today'))).tokenHours).toEqual(expected);
  });

  it('过了服务器时区的 0 点，昨天的不再算', async () => {
    const storage = createMemoryStorage();
    const id = await conversation(storage, { platform: 'cli' });
    await (
      await storage.openConversation(id)
    ).recordCall(call({ startedAt: '2026-11-08T15:00:00.000Z' }));
    let now = new Date('2026-11-08T15:59:59.000Z');
    const { request } = await testService({ storage, timeZone: 'Asia/Singapore', now: () => now });

    expect(await json<TodaySummary>(request('/api/today'))).toMatchObject({
      date: '2026-11-08',
      replies: 1,
    });
    now = new Date('2026-11-08T16:00:00.000Z');
    expect(await json<TodaySummary>(request('/api/today'))).toMatchObject({
      date: '2026-11-09',
      since: '2026-11-08T16:00:00.000Z',
      replies: 0,
      conversations: [],
      hours: Array.from({ length: 24 }, () => 0),
      slots: Array.from({ length: 288 }, () => 0),
      tokenHours: noTokens(),
    });
  });
});
