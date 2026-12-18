import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import {
  contentHashOf,
  createMemoryFileStore,
  createMemoryStorage,
  type Author,
  type Message,
  type MessageMetadata,
  type Storage,
} from '../core/index.js';
import { pngBytes, testService } from './test-kit.js';
import type {
  ConversationResponse,
  ErrorResponse,
  GroupCard,
  ImageDescriptionEvent,
  ImageDetail,
  PersonCard,
} from './types.js';

// 点开看详情的三个接口（看图层要的图片详情、人和群的资料卡）和描述有了结果时推的 image-description 事件：经真的服务
// 装配（testService，接法同 main.ts），写描述用 mock 模型

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
type Call = MockLanguageModelV4['doStreamCalls'][number];

const sse: Array<ReadableStreamDefaultReader<Uint8Array>> = [];
const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const reader of sse.splice(0)) await reader.cancel().catch(() => {});
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

let nextId = 0;
function message(
  role: 'user' | 'assistant',
  text: string,
  metadata: Partial<MessageMetadata> = {},
): Message {
  return {
    id: `d${++nextId}`,
    role,
    metadata: { createdAt: '2026-12-01T10:00:00.000Z', ...metadata },
    parts: [{ type: 'text', text }],
  };
}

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

/** 往已有的会话里接着写 */
async function add(storage: Storage, id: string, ...messages: Message[]): Promise<void> {
  const store = await storage.openConversation(id);
  for (const m of messages) await store.add(m);
}

const at = (hour: number) => `2026-12-01T${String(hour).padStart(2, '0')}:00:00.000Z`;
const said = (author: Author, hour: number, text = '说了一句') =>
  message('user', text, { author, createdAt: at(hour) });
/** 一条事件（任务到点）：不是人发的 */
const event = (hour: number) =>
  message('user', '到点了', { event: { type: 'task', taskId: 1 }, createdAt: at(hour) });

async function json<T>(response: Response | Promise<Response>): Promise<T> {
  return (await response).json() as Promise<T>;
}

// ─── 图片的详情和描述 ──────────────────────────────────────────────────────

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};
const answer = (text: string): StreamPart[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
  { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
];
function httpError(statusCode: number): APICallError {
  return new APICallError({
    message: `HTTP ${statusCode}`,
    url: 'http://mock.test/v1/chat/completions',
    requestBodyValues: {},
    statusCode,
    isRetryable: false,
  });
}

/** 这次请求里那张图的数据（base64） */
const imageIn = (call: Call) => {
  const user = call.prompt.find((m) => m.role === 'user');
  const part = user?.role === 'user' ? user.content[0] : undefined;
  const data = part?.type === 'file' && part.data.type === 'data' ? part.data.data : undefined;
  return typeof data === 'string' ? data : undefined;
};

/** 一个开关：open() 之前 wait() 一直等着 */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, wait: () => opened };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await sleep(5);
  }
}

/** 写描述的模型：按这次请求里的图（base64）回，没有对应的回答「一张测试图」 */
function captionModel(
  respond: (image: string | undefined) => Promise<StreamPart[] | Error> | StreamPart[] | Error,
) {
  return new MockLanguageModelV4({
    doStream: async (options) => {
      const next = await respond(imageIn(options));
      if (next instanceof Error) throw next;
      return { stream: simulateReadableStream({ chunks: next }) };
    },
  });
}

/**
 * 照服务的装配，带描述的队列（写描述用 model）；一个 Telegram 群，append 往里记一条带图的消息（经会话管理，照前端的
 * 做法，图放进描述的队列）。events() 连上实时事件，收下来的 image-description 事件在 described 里
 */
async function imageSetup(model: MockLanguageModelV4, { captions = true } = {}) {
  const storage = createMemoryStorage();
  const fileStore = createMemoryFileStore();
  const service = await testService({ storage, fileStore, model, captions });
  cleanups.push(() => service.sessions!.close(0, 300));
  cleanups.push(() => service.captioner?.close());
  const group = await storage.createConversation({
    platform: 'telegram',
    platformConversationId: '-100',
    title: '读书会',
  });
  const alice = { id: '11', name: 'Alice' };
  const append = async (data: Uint8Array) => {
    const added = await (
      await service.sessions!.open(group)
    ).append({
      author: alice,
      files: [{ data, mediaType: 'image/png' }],
    });
    const part = added.parts.find((p) => p.type === 'file');
    return part?.type === 'file' ? part.url : '';
  };
  const nameOf = (url: string) => url.slice('luoli-file:'.length);
  const detail = (url: string) => service.request(`/api/images/${nameOf(url)}`);
  const described: ImageDescriptionEvent[] = [];
  /** 连上实时事件：之后推的 image-description 事件收进 described */
  async function events() {
    const reader = (await service.request('/api/events')).body!.getReader();
    sse.push(reader);
    const decoder = new TextDecoder();
    let text = '';
    void (async () => {
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done) return;
        text += decoder.decode(value, { stream: true });
        const blocks = text.split('\n\n');
        text = blocks.pop()!;
        for (const block of blocks) {
          if (!block.startsWith('event: image-description')) continue;
          const data = block.split('\n').find((line) => line.startsWith('data: '))!;
          described.push(JSON.parse(data.slice('data: '.length)) as ImageDescriptionEvent);
        }
      }
    })();
  }
  return { service, storage, fileStore, group, append, nameOf, detail, events, described };
}

const b64 = (data: Uint8Array) => Buffer.from(data).toString('base64');

describe('GET /api/images/:name', () => {
  it('大小、宽高（读文件头）；名字不是文件存储的格式 400，不是图片、文件不存在 404', async () => {
    const t = await imageSetup(
      captionModel(() => answer('一张测试图')),
      { captions: false },
    );
    const data = pngBytes(1280, 960, 'a');
    const url = await t.fileStore.save({ data, mediaType: 'image/png' });

    expect(await json<ImageDetail>(t.detail(url))).toEqual({
      bytes: data.length,
      width: 1280,
      height: 960,
    });
    const text = await t.fileStore.save({
      data: new TextEncoder().encode('一段文字'),
      mediaType: 'text/plain',
    });
    for (const name of [t.nameOf(text), `${'0'.repeat(64)}.png`]) {
      const response = await t.service.request(`/api/images/${name}`);
      expect(response.status).toBe(404);
      expect(await json<ErrorResponse>(response)).toEqual({ error: '没有这张图片' });
    }
    for (const name of ['nope.png', '..%2Fetc.png', `${'0'.repeat(64)}.exe`]) {
      expect((await t.service.request(`/api/images/${name}`)).status).toBe(400);
    }
  });

  it('没开描述的队列：存着描述也不给这一项', async () => {
    const t = await imageSetup(
      captionModel(() => answer('一张测试图')),
      { captions: false },
    );
    const url = await t.fileStore.save({ data: pngBytes(4, 3, 'b'), mediaType: 'image/png' });
    await t.storage.putImageCaption({
      hash: contentHashOf(url)!,
      kind: 'image',
      status: 'done',
      text: '一只猫',
      failures: 0,
      updatedAt: at(10),
    });
    expect((await json<ImageDetail>(t.detail(url))).description).toBeUndefined();
  });

  it('描述：排着、正在写是 pending，写好了给原文并推事件；不在写描述的范围里的、没有排着的不给', async () => {
    const writing = gate();
    const first = pngBytes(640, 480, 'c');
    const second = pngBytes(640, 480, 'd');
    const third = pngBytes(640, 480, 'e');
    const model = captionModel(async (image) => {
      await writing.wait();
      return answer(image === b64(first) ? '湖边的傍晚' : '一张测试图');
    });
    const t = await imageSetup(model);
    await t.events();
    // 同时最多写 2 张：第三张排着
    const urls = [await t.append(first), await t.append(second), await t.append(third)];
    await until(() => model.doStreamCalls.length === 2);
    for (const url of urls) {
      expect((await json<ImageDetail>(t.detail(url))).description, url).toEqual({
        state: 'pending',
      });
    }
    // 没放进过队列的图（她发出的那种）：没有这一项
    const outside = await t.fileStore.save({ data: pngBytes(4, 3, 'f'), mediaType: 'image/png' });
    expect(await json<ImageDetail>(t.detail(outside))).toEqual({
      bytes: pngBytes(4, 3, 'f').length,
      width: 4,
      height: 3,
    });

    writing.open();
    await t.service.captioner!.wait(urls);
    await t.service.relay.settled();
    expect(await json<ImageDetail>(t.detail(urls[0]!))).toMatchObject({
      width: 640,
      height: 480,
      description: { state: 'done', text: '湖边的傍晚' },
    });
    await until(() => t.described.length === 3);
    expect(t.described).toContainEqual({
      name: t.nameOf(urls[0]!),
      description: { state: 'done', text: '湖边的傍晚' },
    });
    expect(t.described.map((ev) => ev.name).sort()).toEqual(urls.map(t.nameOf).sort());
  });

  it('写不出（连着失败 3 次）、读不了（拒收）是 failed；失败了还不到 3 次的此刻没在排，不给；离开队列时都推事件，没有描述时不带；写不出的又排进队列时照旧是 failed', async () => {
    const flaky = pngBytes(10, 10, 'g');
    const rejected = pngBytes(10, 10, 'h');
    // 别的图等着这个开关：占住同时写的两个位置
    const busy = gate();
    const model = captionModel(async (image) => {
      if (image === b64(rejected)) return httpError(400);
      if (image === b64(flaky)) return httpError(500);
      await busy.wait();
      return answer('好');
    });
    const t = await imageSetup(model);
    await t.events();
    const want = async (data: Uint8Array) => {
      const url = await t.append(data);
      await t.service.captioner!.wait([url]);
      await t.service.relay.settled();
      return url;
    };

    const unreadable = await want(rejected);
    expect((await json<ImageDetail>(t.detail(unreadable))).description).toEqual({
      state: 'failed',
    });
    await until(() => t.described.length === 1);
    expect(t.described).toEqual([{ name: t.nameOf(unreadable), description: { state: 'failed' } }]);

    // 失败一次、两次：存着的是 pending，但此刻没在排、在写，不说「生成中」；事件照推，不带描述（看图层收起那一块）
    const url = await want(flaky);
    expect((await json<ImageDetail>(t.detail(url))).description).toBeUndefined();
    await want(flaky);
    expect((await json<ImageDetail>(t.detail(url))).description).toBeUndefined();
    await until(() => t.described.length === 3);
    expect(t.described.slice(1)).toEqual([{ name: t.nameOf(url) }, { name: t.nameOf(url) }]);

    await want(flaky);
    expect((await json<ImageDetail>(t.detail(url))).description).toEqual({ state: 'failed' });
    await until(() => t.described.length === 4);
    expect(t.described[3]).toEqual({ name: t.nameOf(url), description: { state: 'failed' } });
    expect(model.doStreamCalls).toHaveLength(1 + 1 + 3);

    // 写不出的图又被人发了一次：排进了队列（前面两张正在写，它排着），但不会再写，照旧说写不出；离开时推的也是写不出
    const blockers = [await t.append(pngBytes(10, 10, 'i')), await t.append(pngBytes(10, 10, 'j'))];
    await until(() => model.doStreamCalls.length === 7);
    await t.append(flaky);
    expect((await t.service.captioner!.lookup([url])).get(url)?.queued).toBe(true);
    expect((await json<ImageDetail>(t.detail(url))).description).toEqual({ state: 'failed' });
    busy.open();
    await t.service.captioner!.wait([...blockers, url]);
    expect(model.doStreamCalls).toHaveLength(7);
    await until(() => t.described.length === 7);
    expect(t.described.slice(4)).toEqual(
      expect.arrayContaining([
        { name: t.nameOf(url), description: { state: 'failed' } },
        { name: t.nameOf(blockers[0]!), description: { state: 'done', text: '好' } },
        { name: t.nameOf(blockers[1]!), description: { state: 'done', text: '好' } },
      ]),
    );
  });
});

// ─── 人的资料卡 ────────────────────────────────────────────────────────────

describe('人的资料卡', () => {
  const alice = { id: '11', name: 'Alice' };
  const bob = { id: '22', name: 'Bob' };

  it('按 id：名字、用户名取同一个平台里他最近的一条；here 只算这个会话里人发的；会话不存在、这个平台里找不到他 404', async () => {
    const storage = createMemoryStorage();
    const group = await conversation(
      storage,
      { platform: 'telegram', platformConversationId: '-100', title: '读书会' },
      [
        said({ ...alice, name: '旧名字', username: '@old_alice' }, 8),
        said(bob, 9),
        event(10),
        message('assistant', '好', { createdAt: at(10) }),
        said({ ...alice, name: 'Alice L', username: '@old_alice' }, 11),
      ],
    );
    const dm = await conversation(storage, {
      platform: 'telegram',
      platformConversationId: '11',
      title: 'Alice',
    });
    // 别的群里最近改了名字、用户名
    await conversation(storage, { platform: 'telegram', platformConversationId: '-200' }, [
      said({ ...alice, name: 'Alice Liddell', username: '@alice' }, 12),
    ]);
    // 别的平台的不算
    await conversation(storage, { platform: 'web' }, [
      said({ ...alice, name: '网页里的名字' }, 13),
    ]);
    const { request } = await testService({ storage });

    expect(await json<PersonCard>(request(`/api/conversations/${group}/people/11`))).toEqual({
      id: '11',
      name: 'Alice Liddell',
      username: '@alice',
      here: { messages: 2, firstAt: at(8), lastAt: at(11) },
    });
    // 私聊里还没说过话：条数为 0、没有时间
    expect(await json<PersonCard>(request(`/api/conversations/${dm}/people/11`))).toEqual({
      id: '11',
      name: 'Alice Liddell',
      username: '@alice',
      here: { messages: 0 },
    });
    // 没有用户名的人：不给这一项
    expect(await json<PersonCard>(request(`/api/conversations/${group}/people/22`))).toEqual({
      id: '22',
      name: 'Bob',
      here: { messages: 1, firstAt: at(9), lastAt: at(9) },
    });

    const nobody = await request(`/api/conversations/${group}/people/999`);
    expect(nobody.status).toBe(404);
    expect(await json<ErrorResponse>(nobody)).toEqual({ error: '没有这个人' });
    const missing = await request('/api/conversations/nope/people/11');
    expect(missing.status).toBe(404);
    expect(await json<ErrorResponse>(missing)).toEqual({ error: '没有这个会话' });
  });

  it('私聊的对方在平台里一条消息都没有：按 id 取也给一张卡，名字取会话存着的标题，没有用户名，0 条；别人照旧 404', async () => {
    const storage = createMemoryStorage();
    const dm = await conversation(storage, {
      platform: 'telegram',
      platformConversationId: '11',
      title: '与 Alice 的私聊',
    });
    const group = await conversation(storage, {
      platform: 'telegram',
      platformConversationId: '-100',
    });
    const { request } = await testService({ storage });

    expect(await json<PersonCard>(request(`/api/conversations/${dm}/people/11`))).toEqual({
      id: '11',
      name: '与 Alice 的私聊',
      here: { messages: 0 },
    });
    // 不是这段私聊的对方、不是私聊：照旧 404
    expect((await request(`/api/conversations/${dm}/people/22`)).status).toBe(404);
    expect((await request(`/api/conversations/${group}/people/11`)).status).toBe(404);
    // 按用户名找不走这个例外
    expect((await request(`/api/conversations/${dm}/people?username=alice`)).status).toBe(404);

    // 说过话以后照常：名字、用户名取他最近的一条
    await add(storage, dm, said({ id: '11', name: 'Alice', username: '@alice' }, 9));
    expect(await json<PersonCard>(request(`/api/conversations/${dm}/people/11`))).toEqual({
      id: '11',
      name: 'Alice',
      username: '@alice',
      here: { messages: 1, firstAt: at(9), lastAt: at(9) },
    });
  });

  it('以群或频道身份发的消息：发言人的 id 是那个群或频道的，照样算', async () => {
    const storage = createMemoryStorage();
    const channel = { id: '-1001234', name: '某频道', username: '@some_channel' };
    const group = await conversation(
      storage,
      { platform: 'telegram', platformConversationId: '-100' },
      [said(channel, 8), said(alice, 9), said(channel, 10)],
    );
    const { request } = await testService({ storage });

    expect(await json<PersonCard>(request(`/api/conversations/${group}/people/-1001234`))).toEqual({
      ...channel,
      here: { messages: 2, firstAt: at(8), lastAt: at(10) },
    });
    expect(
      await json<PersonCard>(request(`/api/conversations/${group}/people?username=some_channel`)),
    ).toMatchObject({ id: '-1001234' });
  });

  it('按用户名：不分大小写、带不带 @ 都认；找最近一次用它发言的人，名字、用户名取他最近的；同一个用户名换了人时取后来的；别的平台的不算；不是用户名的样子 400', async () => {
    const storage = createMemoryStorage();
    const group = await conversation(
      storage,
      { platform: 'telegram', platformConversationId: '-100' },
      [
        said({ ...alice, username: '@XiaoMing' }, 8),
        said(bob, 9),
        // Alice 换了用户名
        said({ ...alice, name: 'Alice 2', username: '@alice_new' }, 10),
      ],
    );
    await conversation(storage, { platform: 'web' }, [
      said({ id: '33', name: 'Carol', username: '@web_only' }, 11),
    ]);
    const { request } = await testService({ storage });
    const find = (username: string) =>
      request(`/api/conversations/${group}/people?username=${encodeURIComponent(username)}`);

    for (const username of ['xiaoming', '@xiaoming', 'XIAOMING', '@XiaoMing']) {
      expect(await json<PersonCard>(find(username)), username).toEqual({
        id: '11',
        name: 'Alice 2',
        username: '@alice_new',
        here: { messages: 2, firstAt: at(8), lastAt: at(10) },
      });
    }

    // Bob 后来用上了这个用户名：找到的是 Bob
    await add(storage, group, said({ ...bob, username: '@xiaoming' }, 12));
    expect(await json<PersonCard>(find('xiaoming'))).toEqual({
      id: '22',
      name: 'Bob',
      username: '@xiaoming',
      here: { messages: 2, firstAt: at(9), lastAt: at(12) },
    });

    for (const username of ['nobody', 'web_only']) {
      const response = await find(username);
      expect(response.status, username).toBe(404);
      expect(await json<ErrorResponse>(response)).toEqual({ error: '没有这个人' });
    }
    for (const username of ['', '@', '@@xiaoming', 'xiao-ming', '小明', 'a'.repeat(65), 'x y']) {
      expect((await find(username)).status, username).toBe(400);
    }
    expect((await request(`/api/conversations/${group}/people`)).status).toBe(400);
    expect((await request('/api/conversations/nope/people?username=xiaoming')).status).toBe(404);
  });
});

// ─── 群的资料卡 ────────────────────────────────────────────────────────────

describe('群的资料卡', () => {
  const alice = { id: '11', name: 'Alice' };
  const bob = { id: '22', name: 'Bob' };

  it('消息条数同会话那一行的条数；说过话的人数按发言人的 id、不算事件和她的回复；最早一条消息的时间', async () => {
    const storage = createMemoryStorage();
    const group = await conversation(
      storage,
      { platform: 'telegram', platformConversationId: '-100', title: '读书会' },
      [
        event(7),
        said(alice, 8),
        said(bob, 9),
        said(alice, 10),
        message('assistant', '好', { createdAt: at(11) }),
        said({ name: '没有 id 的人' }, 12),
      ],
    );
    const { request } = await testService({ storage });

    const card = await json<GroupCard>(request(`/api/conversations/${group}/card`));
    expect(card).toEqual({ messages: 6, speakers: 2, firstAt: at(7) });
    const { conversation: row } = await json<ConversationResponse>(
      request(`/api/conversations/${group}`),
    );
    expect(card.messages).toBe(row.messages);
  });

  it('没有消息的群：0 条、0 人，没有最早的时间；不是群、会话不存在 404', async () => {
    const storage = createMemoryStorage();
    const group = await conversation(storage, {
      platform: 'telegram',
      platformConversationId: '-100',
    });
    const dm = await conversation(storage, { platform: 'telegram', platformConversationId: '11' }, [
      said(alice, 8),
    ]);
    const web = await conversation(storage, { platform: 'web' }, [said(alice, 8)]);
    const { request } = await testService({ storage });

    expect(await json<GroupCard>(request(`/api/conversations/${group}/card`))).toEqual({
      messages: 0,
      speakers: 0,
    });
    for (const id of [dm, web, 'nope']) {
      const response = await request(`/api/conversations/${id}/card`);
      expect(response.status, id).toBe(404);
      expect(await json<ErrorResponse>(response)).toEqual({ error: '没有这个群' });
    }
  });
});
