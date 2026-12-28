import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createConversation,
  createMemoryFileStore,
  createMemoryStorage,
  silentLogger,
  type Conversation,
  type Storage,
} from '../core/index.js';
import { fixedSettings } from '../core/test-kit.js';
import { testPrompts } from '../core/test-prompts.js';
import { LuoliTelegramAdapter, sdkLogger } from './adapter.js';
import { stickerOf, toAppendInput } from './content.js';
import { imageBytes, startFakeTelegram } from './fake-api.js';
import type { Download, DownloadTiming, ImageRef } from './images.js';
import { createLateImages, type LateImages } from './late-images.js';
import type { TelegramRaw } from './message.js';
import { openTelegramDb, type TelegramDb } from './telegram-db.js';
import { fakeClock, recordingLogger, waitUntil } from './test-kit.js';

// 后台补图：什么时候试、试几次、补到以后历史里是什么样。时钟是假的，下载、会话是真的那一套

const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };
const chatId = String(group.id);

const second = 1000;
const day = 24 * 60 * 60 * second;

const raw = (fields: Partial<TelegramRaw>): TelegramRaw => ({
  message_id: 7,
  date: 1793340120,
  chat: group,
  from: alice,
  ...fields,
});
const photo = (fileId: string) => [{ file_id: fileId, width: 8, height: 8 }];
const imageOf = (fileId: string): ImageRef => ({
  kind: 'photo',
  fileId,
  mediaType: 'image/jpeg',
  fallback: '[图片无法读取]',
});

/** 等正在做的都做完（下载、读写都在内存里，几轮事件循环就够） */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
}

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Setup = {
  db: TelegramDb;
  storage: Storage;
  begin: number;
  late: LateImages;
  conversation: Conversation;
};

/**
 * 一套后台补图：一个群的会话、假的下载（file_id 在 down 里的失败，在 stuck 里的卡住，别的给 files 里的内容，没有时是一张
 * jpeg）。started 是每次下载的 file_id 和时刻（从 begin 算起，毫秒）
 */
async function setup({
  previous,
  db = previous?.db ?? openTelegramDb(':memory:'),
  startAt = 0,
  timing,
  via,
}: {
  /** 重启：接着用它的库和会话 */
  previous?: Setup;
  db?: TelegramDb;
  /** 从 begin 算起，什么时候起来的 */
  startAt?: number;
  timing?: Partial<DownloadTiming>;
  /** 下载换成它 */
  via?: Download;
} = {}) {
  const begin: number = previous?.begin ?? Date.now();
  const time = fakeClock(begin + startAt);
  const storage: Storage = previous?.storage ?? createMemoryStorage();
  const fileStore = createMemoryFileStore();
  const { logger, entries } = recordingLogger();
  const info = await storage.findConversation('telegram', chatId);
  const store = await storage.openConversation(
    info?.id ??
      (await storage.createConversation({ platform: 'telegram', platformConversationId: chatId })),
  );
  // 后台补图时说了不检查空闲，照它说的：这些消息的时间早过去了，查了就会切段、去读提示词文件，settle 等不到读完
  const open = (checkIdleOnCreate: boolean) =>
    createConversation({
      settings: fixedSettings({ model: new MockLanguageModelV4() }),
      prompts: testPrompts('你是测试助手'),
      store,
      fileStore,
      checkIdleOnCreate,
    });
  const files: Record<string, Uint8Array> = {};
  const down = new Set<string>();
  const stuck = new Set<string>();
  const started: Array<[fileId: string, at: number]> = [];
  const active = { now: 0, max: 0 };
  const link = { connected: true };
  const allowed = { chats: new Set([chatId]), users: new Set<string>() };
  const download = async (fileId: string, signal: AbortSignal) => {
    started.push([fileId, time.clock.now() - begin]);
    active.max = Math.max(active.max, ++active.now);
    try {
      await new Promise((resolve) => setImmediate(resolve));
      if (stuck.has(fileId)) {
        await new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason));
        });
      }
      if (down.has(fileId)) throw new Error('连不上');
      return files[fileId] ?? imageBytes('image/jpeg', fileId);
    } finally {
      active.now -= 1;
    }
  };
  const late = createLateImages({
    db,
    storage,
    fileStore,
    open: async (_id, { checkIdleOnCreate }) => open(checkIdleOnCreate),
    download: via ?? download,
    settings: () => allowed,
    connected: () => link.connected,
    logger,
    clock: time.clock,
    ...(timing ? { timing } : {}),
  });
  cleanups.push(() => late.stop());
  const conversation = open(false);
  /** 时间过去这么久，途中到点的依次做完 */
  const pass = async (ms: number) => {
    const end = time.clock.now() + ms;
    await settle();
    while (time.next !== undefined && time.clock.now() + time.next <= end) {
      time.advance(time.next);
      await settle();
    }
    time.advance(end - time.clock.now());
    await settle();
  };
  /** 收到一条消息：照正式的做法下载一次，记进历史，缺的交给后台 */
  const receive = async (...raws: TelegramRaw[]) => {
    const received = await toAppendInput(raws, {
      download,
      stored: late.stored,
      timing: { waitMs: 60 * second },
      onDownloadFailed: () => {},
      onImageRejected: () => {},
      onMotionFailed: () => {},
    });
    const { late: missing, ...input } = received!;
    const message = await conversation.append(input);
    late.rememberSticker(stickerOf(raws[0]!) ?? {}, message);
    if (missing) late.add({ chatId, messageId: String(raws[0]!.message_id) }, missing);
  };
  /** 存下的那条；id 是现生成的，去掉。哪几张是补的也去掉，只给拒收时用 */
  const stored = async () => {
    const message = (await store.findByPlatformMessageId('7'))!;
    return { ...message, id: '', metadata: { ...message.metadata!, filledImages: undefined } };
  };
  const logged = (msg: string) =>
    entries.flatMap((entry) => (entry.msg === msg ? [entry.fields] : []));
  return {
    db,
    storage,
    time,
    late,
    conversation,
    files,
    down,
    stuck,
    started,
    active,
    link,
    allowed,
    entries,
    pass,
    receive,
    stored,
    logged,
    begin,
  };
}

/** 历史里有一条缺着图的消息，记下之前已经失败了 failures 次 */
async function missingPhoto(
  { conversation, late, begin }: Pick<Setup, 'conversation' | 'late' | 'begin'>,
  { fileId = 'p', messageId = '7', failures = 4, nextAt = 15 * second } = {},
) {
  await conversation.append({
    author: { name: 'Alice' },
    text: '[图片下载失败]',
    platformMessageId: messageId,
    missing: [{ at: 0, placeholder: '[图片下载失败]', offset: 0 }],
  });
  late.add({ chatId, messageId }, [
    {
      file: { kind: 'image', at: 0, image: imageOf(fileId) },
      attempts: { failures, firstFailedAt: begin, nextAt: begin + nextAt },
    },
  ]);
}

describe('什么时候再试', () => {
  it('间隔接着翻倍到 512 秒，一轮重试 10 次；之后第 1、2、3 天各再来一轮，都不成就不再试，占位留着', async () => {
    const test = await setup();
    test.down.add('p');
    test.late.start();
    await missingPhoto(test);
    await test.pass(10 * day);

    const round = [0, 1, 3, 7, 15, 31, 63, 127, 255, 511, 1023].map((at) => at * second);
    expect(test.started.map(([, at]) => at)).toEqual([
      ...round.slice(4),
      ...[1, 2, 3].flatMap((days) => round.map((at) => days * day + at)),
    ]);
    expect(test.logged('telegram.late_image_given_up')).toEqual([
      {
        chatId,
        messageId: '7',
        kind: 'photo',
        reason: 'network',
        attempts: 44,
        elapsedMs: 3 * day + 1023 * second,
      },
    ]);
    expect(test.db.late()).toEqual([]);
    expect((await test.stored()).parts).toEqual([{ type: 'text', text: '[图片下载失败]' }]);
  });

  it('退出时马上停，正在下载的不算次数；重启以后接着上次的次数', async () => {
    const before = await setup();
    before.down.add('p');
    before.late.start();
    await missingPhoto(before);
    await before.pass(20 * second);
    before.stuck.add('p');
    await before.pass(12 * second);
    expect(before.started.map(([, at]) => at)).toEqual([15 * second, 31 * second]);
    await before.late.stop();
    expect(before.active.now).toBe(0);

    // 停了 10 分钟：马上试第 6 次，不成就隔 32 秒
    const after = await setup({ previous: before, startAt: 600 * second });
    after.down.add('p');
    after.late.start();
    await after.pass(40 * second);
    expect(after.started).toEqual([
      ['p', 600 * second],
      ['p', 632 * second],
    ]);
  });

  it('停机错过了几轮：启动以后只补一轮，之后照第一次失败的时间接着；错过的是最后一轮，补完就不再试', async () => {
    const roundsAfter = async (startAt: number) => {
      const test = await setup({ startAt });
      test.down.add('p');
      await missingPhoto(test, { failures: 0, nextAt: day });
      test.late.start();
      await test.pass(5 * day);
      expect(test.db.late()).toEqual([]);
      const starts = test.started.map(([, at]) => at).filter((_, index) => index % 11 === 0);
      expect(test.started).toHaveLength(11 * starts.length);
      return starts.map((at) => at / day);
    };
    expect(await roundsAfter(2.5 * day)).toEqual([2.5, 3]);
    expect(await roundsAfter(3.5 * day)).toEqual([3.5]);
  });

  it('连不上 Telegram 时不试；下载到一半断了的不算次数；连上以后接着', async () => {
    const test = await setup();
    test.link.connected = false;
    test.late.start();
    await missingPhoto(test);
    await test.pass(100 * second);
    expect(test.started).toEqual([]);

    test.stuck.add('p');
    test.link.connected = true;
    test.late.connectionChanged();
    await test.pass(10 * second);
    test.link.connected = false;
    test.late.connectionChanged();
    await test.pass(60 * second);
    expect(test.started).toEqual([['p', 100 * second]]);
    expect(test.db.late()).toMatchObject([{ failures: 4, totalFailures: 4 }]);

    test.stuck.clear();
    test.link.connected = true;
    test.late.connectionChanged();
    await test.pass(0);
    expect(test.started).toEqual([
      ['p', 100 * second],
      ['p', 170 * second],
    ]);
    expect(test.logged('telegram.late_image_filled')).toEqual([
      { chatId, messageId: '7', kind: 'photo', attempts: 5, elapsedMs: 170 * second },
    ]);
  });

  it('同时最多下载 2 个；启动时已经到时间的一个个来', async () => {
    const test = await setup();
    for (const id of ['1', '2', '3', '4']) {
      await missingPhoto(test, { messageId: id, fileId: `old${id}`, nextAt: -1 });
    }
    test.late.start();
    await test.pass(0);
    expect(test.started).toHaveLength(4);
    expect(test.active.max).toBe(1);

    for (const id of ['5', '6', '7', '8']) {
      await missingPhoto(test, { messageId: id, fileId: `new${id}`, nextAt: second });
    }
    await test.pass(second);
    expect(test.started).toHaveLength(8);
    expect(test.active.max).toBe(2);
    expect(test.db.late()).toEqual([]);
  });

  it('Telegram 让等一会儿时全部等着；它说 file_id 不对时不再试；地址过期（下载时 404）时重新取', async () => {
    const api = await startFakeTelegram();
    cleanups.push(() => api.close());
    const adapter = new LuoliTelegramAdapter({
      botToken: '424242:FAKE-token_for_tests',
      apiUrl: api.url,
      mode: 'polling',
      allowedUserIds: [],
      logger: sdkLogger(silentLogger),
    });
    cleanups.push(() => adapter.transport.close());
    const test = await setup({ via: (fileId, signal) => adapter.download(fileId, signal) });
    const { time, entries } = test;
    test.late.start();
    const rows = () => test.db.late().map((row) => row.nextAt - test.begin);
    const add = (messageId: string, fileId: string, nextAt: number) =>
      missingPhoto(test, { messageId, fileId, failures: 1, nextAt });

    for (const id of ['a', 'b']) api.addFile(id, imageBytes('image/jpeg', id));
    api.failCalls('getFile', { status: 429, description: 'Too Many Requests', retryAfter: 40 });
    await add('1', 'a', second);
    await add('2', 'b', 5 * second);
    time.advance(second);
    await waitUntil(() => rows().includes(41 * second));
    time.advance(39 * second);
    await settle();
    expect(api.calls.filter(({ method }) => method === 'getFile')).toHaveLength(1);

    api.failDownloads('a', 404);
    api.failDownloads('b', 404);
    time.advance(second);
    await waitUntil(() => api.downloads.length === 2 && !rows().includes(41 * second));
    time.advance(4 * second);
    await waitUntil(() => rows().length === 0);
    expect(entries.map(({ msg }) => msg)).toEqual(Array(2).fill('telegram.late_image_filled'));

    await add('3', '没有的', 60 * second);
    time.advance(20 * second);
    await waitUntil(() => rows().length === 0);
    expect(entries.at(-1)).toMatchObject({
      msg: 'telegram.late_image_given_up',
      fields: { messageId: '3', reason: 'status', status: 400, attempts: 2 },
    });
    expect(JSON.stringify(entries)).not.toContain('没有的');
  });

  it('会话不在白名单里了、消息已经不在了、移出了上下文：不下载，删掉这一条', async () => {
    const test = await setup();
    test.late.start();
    test.allowed.chats.clear();
    await missingPhoto(test, { nextAt: 0 });
    await test.pass(0);
    test.allowed.chats.add(chatId);
    const file = { kind: 'image', at: 0, image: imageOf('p') } as const;
    const attempts = { failures: 1, firstFailedAt: test.begin, nextAt: test.begin };
    test.late.add({ chatId, messageId: '404' }, [{ file, attempts }]);
    await test.pass(0);
    await missingPhoto(test, { messageId: '8', nextAt: second });
    await test.conversation.dismiss({ platformMessageId: '8', by: { name: 'Alice' } });
    await test.pass(second);
    expect(test.started).toEqual([]);
    expect(test.logged('telegram.late_image_given_up').map(({ reason }) => reason)).toEqual([
      'not-allowed',
      'message-gone',
      'dismissed',
    ]);
    expect(test.db.late()).toEqual([]);
  });
});

describe('补到以后和当时就下载到了一样', () => {
  const sticker = (fields: object) =>
    raw({ sticker: { file_id: 'st', emoji: '😂', ...fields } as TelegramRaw['sticker'] });
  const album = [
    raw({ message_id: 7, media_group_id: 'g', photo: photo('a1') }),
    raw({ message_id: 8, media_group_id: 'g', video: { file_id: 'v', duration: 12 } as never }),
    raw({ message_id: 9, media_group_id: 'g', photo: photo('a2'), caption: '旅行 [图片下载失败]' }),
    raw({ message_id: 10, media_group_id: 'g', photo: photo('a3') }),
    raw({ message_id: 11, media_group_id: 'g', photo: photo('a4') }),
  ];
  const rich = raw({
    rich_message: {
      blocks: [
        {
          type: 'paragraph',
          text: [
            '😀 [图片下载失败]是字，',
            { type: 'url', text: '链接', url: 'https://a.example' },
          ],
        },
        { type: 'photo', photo: photo('r1'), caption: { text: '一' } },
        { type: 'blockquote', blocks: [{ type: 'photo', photo: photo('r2') }] },
        { type: 'photo', photo: photo('r3'), caption: { text: '三' } },
      ],
    },
  } as unknown as Partial<TelegramRaw>);
  const files = {
    st: imageBytes('image/webp', 'st'),
    thumb: imageBytes('image/webp', 'thumb'),
    tgs: imageBytes('application/x-tgsticker', 'tgs'),
  };
  const animated = sticker({ file_id: 'tgs', is_animated: true, thumbnail: { file_id: 'thumb' } });

  const cases: Array<[name: string, raws: TelegramRaw[], order: string[]]> = [
    ['照片带说明', [raw({ photo: photo('p'), caption: '说明' })], ['p']],
    ['只有照片', [raw({ photo: photo('p') })], ['p']],
    ['静态贴纸', [sticker({})], ['st']],
    ['动态贴纸：缩略图、原文件都缺', [animated], ['thumb', 'tgs']],
    ['动态贴纸：缩略图补到时原文件也有了', [animated], ['tgs', 'thumb']],
    ['动态贴纸：只缺原文件', [animated], ['tgs']],
    ['相册缺中间一张', album, ['a2']],
    ['相册缺头尾，先补到尾', album, ['a4', 'a1']],
    ['相册全缺，乱序补到', album, ['a3', 'a1', 'a4', 'a2']],
    ['富文本缺两张，先补到后面的', [rich], ['r3', 'r1']],
    ['富文本全缺', [rich], ['r2', 'r1', 'r3']],
  ];
  it.each(cases)('%s', async (_, raws, order) => {
    const direct = await setup();
    Object.assign(direct.files, files);
    await direct.receive(...raws);
    expect(direct.db.late()).toEqual([]);

    const test = await setup({ timing: { waitMs: 60 * second } });
    Object.assign(test.files, files);
    for (const id of order) test.down.add(id);
    await test.receive(...raws);
    const before = await test.stored();
    expect(before).not.toEqual(await direct.stored());
    test.late.start();
    for (const id of order) {
      const waiting = test.db.late().length;
      test.down.delete(id);
      for (let i = 0; test.db.late().length === waiting && i < 10; i++) {
        await test.pass(60 * second * 2 ** i);
        // 缩略图还没有时，原文件好了也没有东西可补
        if (order[0] === 'tgs' && test.down.has('thumb')) break;
      }
    }
    expect(test.db.late()).toEqual([]);
    expect(await test.stored()).toEqual(await direct.stored());
  });

  it('下载到的不是图片：占位换成它该有的那一种，不再试', async () => {
    const test = await setup();
    const text = new TextEncoder().encode('其实是文字');
    test.down.add('p');
    await test.receive(raw({ photo: photo('p'), caption: '说明' }));
    test.down.clear();
    test.files.p = text;
    test.late.start();
    await test.pass(2 * 60 * second);
    expect((await test.stored()).parts).toEqual([{ type: 'text', text: '[图片无法读取]\n说明' }]);
    expect(test.logged('telegram.late_image_given_up')).toMatchObject([{ reason: 'mismatch' }]);
    expect(test.db.late()).toEqual([]);
  });

  it('补到的贴纸记得存在哪里：再收到同一张不下载；重启以后也记得，文件不在了就照常下载', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'luoli-telegram-db-'));
    const path = join(dir, 'telegram.db');
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const same = (message_id: number) =>
      raw({
        message_id,
        sticker: {
          file_id: 'tgs',
          file_unique_id: 'u-tgs',
          is_animated: true,
          thumbnail: { file_id: 'thumb', file_unique_id: 'u-thumb' },
        } as TelegramRaw['sticker'],
      });
    const test = await setup({ db: openTelegramDb(path) });
    Object.assign(test.files, files);
    test.down.add('thumb');
    await test.receive(same(7));
    test.down.clear();
    test.late.start();
    await test.pass(2 * 60 * second);
    expect((await test.stored()).metadata?.stickers?.[0]?.motion).toBeDefined();

    test.started.length = 0;
    await test.receive(same(8));
    expect(test.started).toEqual([]);
    test.db.close();

    // 重启：库里记着，文件存储是空的
    const again = await setup({ db: openTelegramDb(path) });
    cleanups.push(() => again.db.close());
    Object.assign(again.files, files);
    await again.receive(same(7));
    expect(again.started.map(([file]) => file).sort()).toEqual(['tgs', 'thumb']);
  });
});

describe('telegram.db', () => {
  it('版本比程序新时打不开', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'luoli-telegram-db-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'telegram.db');
    openTelegramDb(path).close();
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path);
    db.exec('PRAGMA user_version = 99');
    db.close();
    expect(() => openTelegramDb(path)).toThrow('telegram.db 的版本比程序新');
  });
});
