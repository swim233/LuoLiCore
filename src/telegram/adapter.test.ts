import { describe, expect, it } from 'vitest';
import type { TelegramChat, TelegramUpdate, TelegramUser } from '@chat-adapter/telegram';
import { silentLogger } from '../core/index.js';
import { LuoliTelegramAdapter, sdkLogger } from './adapter.js';
import type { TelegramRaw } from './message.js';
import type { RequestKind, TelegramTransport } from './transport.js';

const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };

function adapter(options?: { transport: TelegramTransport }) {
  const instance = new LuoliTelegramAdapter(
    {
      botToken: '424242:FAKE-token_for_tests',
      apiUrl: 'http://127.0.0.1:9',
      mode: 'polling',
      allowedUserIds: [],
      logger: sdkLogger(silentLogger),
    },
    options,
  );
  // 没有接上 Chat 时，基类处理更新什么也不派发，只剩我们的记录
  const process = (update: TelegramUpdate) =>
    (instance as unknown as { processUpdate(update: TelegramUpdate): unknown }).processUpdate(
      update,
    );
  return { instance, process };
}

let nextUpdateId = 1;
function albumItem(message_id: number, media_group_id = 'g', chat = group): TelegramRaw {
  return { message_id, date: 0, chat, from: alice, media_group_id, photo: [] };
}

describe('适配器记下相册的各条', () => {
  it('取回已派发的那一批（id 不大于派发的那条），按消息 id 排序；之后到的留给下一批', () => {
    const { instance, process } = adapter();
    for (const id of [11, 10, 12]) {
      process({ update_id: nextUpdateId++, message: albumItem(id) });
    }

    expect(instance.takeAlbum(albumItem(11)).map((raw) => raw.message_id)).toEqual([10, 11]);
    expect(instance.takeAlbum(albumItem(12)).map((raw) => raw.message_id)).toEqual([12]);
    // 已经取走：只返回派发的那一条
    expect(instance.takeAlbum(albumItem(12)).map((raw) => raw.message_id)).toEqual([12]);
  });

  it('不同聊天、不同相册分开记；相册里某一条的编辑不记', () => {
    const { instance, process } = adapter();
    const otherGroup = { ...group, id: -1002 };
    process({ update_id: nextUpdateId++, message: albumItem(1, 'a') });
    process({ update_id: nextUpdateId++, message: albumItem(2, 'b') });
    process({ update_id: nextUpdateId++, message: albumItem(3, 'a', otherGroup) });
    process({ update_id: nextUpdateId++, edited_message: { ...albumItem(4, 'a'), edit_date: 1 } });

    expect(instance.takeAlbum(albumItem(9, 'a')).map((raw) => raw.message_id)).toEqual([1]);
    expect(instance.takeAlbum(albumItem(9, 'b')).map((raw) => raw.message_id)).toEqual([2]);
    expect(instance.takeAlbum(albumItem(9, 'a', otherGroup)).map((raw) => raw.message_id)).toEqual([
      3,
    ]);
  });
});

describe('拉取更新：等多久、时限', () => {
  const plain = (update_id: number): TelegramUpdate => ({
    update_id,
    message: { message_id: update_id, date: 0, chat: group, from: alice, text: '在吗' },
  });
  const edited = (update_id: number): TelegramUpdate => ({
    update_id,
    edited_message: { ...plain(update_id).message!, edit_date: 1 },
  });

  /** 接在假的连接池上的适配器：pull 是轮询拉取一次，连接池照 outcome 回应；给出这次等多久（秒）、哪一种时限 */
  function polling() {
    let outcome: TelegramUpdate[] | Error = [];
    let asked: { timeout: number; kind: RequestKind } | undefined;
    const transport: TelegramTransport = {
      post: async (_url, body, kind, signal) => {
        const { timeout } = JSON.parse((body as { text: string }).text) as { timeout: number };
        asked = { timeout, kind };
        signal?.throwIfAborted();
        if (outcome instanceof Error) throw outcome;
        return { status: 200, text: JSON.stringify({ ok: true, result: outcome }) };
      },
      get: async () => ({ status: 404 }),
      close: async () => {},
    };
    const { instance } = adapter({ transport });
    const pull = async (next: TelegramUpdate[] | Error, signal?: AbortSignal) => {
      outcome = next;
      const fetching = (
        instance as unknown as {
          telegramFetch(method: string, payload: object, request: object): Promise<unknown>;
        }
      ).telegramFetch('getUpdates', { limit: 100, timeout: 30 }, { signal });
      // 是中止的话接在后面
      const failure = await fetching.then(
        () => undefined,
        (error: Error) => error.name,
      );
      const { timeout, kind } = asked!;
      return [timeout, kind.kind, ...(failure === 'AbortError' ? [failure] : [])];
    };
    return { instance, pull };
  }

  it('带回新消息以后的那次只等 1 秒，之后回到长轮询；取积压时带回的也一样；编辑不算', async () => {
    const { pull } = polling();
    expect(await pull([plain(1)])).toEqual([0, 'poll']);
    expect(await pull([])).toEqual([1, 'confirm']);
    expect(await pull([plain(2)])).toEqual([30, 'poll']);
    // 确认的那次又带回一条：再确认一次
    expect(await pull([plain(3)])).toEqual([1, 'confirm']);
    expect(await pull([edited(4)])).toEqual([1, 'confirm']);
    expect(await pull([])).toEqual([30, 'poll']);
  });

  it('确认的那次失败：立即重试一次还用短的时限，连着失败两次以后照平时的，直到有一次成功；算断开', async () => {
    const { instance, pull } = polling();
    await pull([plain(1)]);
    expect(await pull(new DOMException('超时', 'TimeoutError'))).toEqual([1, 'confirm']);
    expect(instance.connected).toBe(false);
    expect(await pull(new Error('断了'))).toEqual([0, 'confirm']);
    expect(await pull(new Error('断了'))).toEqual([0, 'poll']);
    expect(await pull([plain(2)])).toEqual([0, 'poll']);
    expect(instance.connected).toBe(true);
    expect(await pull([])).toEqual([1, 'confirm']);
  });

  it('轮询的中止：有新消息没确认、又有相册攒着时先压着，等到这次的结果；没有相册、或者都确认过了，马上生效；都不算断开', async () => {
    const { instance, pull } = polling();
    const aborted = AbortSignal.abort();
    const album = { update_id: 2, message: albumItem(2) };
    await pull([plain(1)]);
    expect(await pull([], aborted)).toEqual([1, 'confirm', 'AbortError']);
    expect(await pull([album])).toEqual([1, 'confirm']);
    // 相册收到以后还没有拉取成功过
    expect(await pull([], aborted)).toEqual([1, 'confirm']);
    expect(await pull([], aborted)).toEqual([30, 'poll', 'AbortError']);
    expect(instance.connected).toBe(true);
  });
});

describe('SDK 日志转写', () => {
  it('debug 丢弃；只留简单字段，去掉可能带正文的字段，错误只留类型与消息', () => {
    const entries: Array<{ level: string; msg: string; fields: object }> = [];
    const record = (level: string) => (fields: object, msg: string) =>
      entries.push({ level, msg, fields });
    const logger = sdkLogger({
      info: record('info'),
      warn: record('warn'),
      error: record('error'),
    });

    logger.debug('Bot mentioned', { threadId: 't', text: '正文' });
    logger.child('telegram').warn('Telegram polling update processing failed', {
      error: new TypeError('fetch failed'),
      updateId: 5,
      text: '正文',
      message: '正文',
      nested: { text: '正文' },
    });
    logger.error('Message processing error', new Error('boom'));

    expect(entries).toEqual([
      {
        level: 'warn',
        msg: 'chat.warn',
        fields: {
          sdk: 'chat:telegram',
          detail: 'Telegram polling update processing failed',
          error: 'TypeError: fetch failed',
          updateId: 5,
        },
      },
      {
        level: 'error',
        msg: 'chat.error',
        fields: { sdk: 'chat', detail: 'Message processing error', error: 'Error: boom' },
      },
    ]);
  });
});
