import { describe, expect, it } from 'vitest';
import { createMemoryStorage, type Message, type MessageMetadata } from '../core/index.js';
import { selectMessages } from './message-selection.js';

// 要删除的是哪几条：直接给记录和她填的，看定下的编号。真的收消息、发请求的那一条链见 src/server/telegram-messages.test.ts

const now = Date.parse('2026-12-24T11:15:00.000Z');
const hour = 3_600_000;
const botId = '999';

type Row = Partial<MessageMetadata> & {
  id: string;
  /** 平台消息 id，她自己的可以有几个 */
  at?: number | number[];
  uid?: string;
  own?: boolean;
  hoursAgo?: number;
};

/** 一条记录。没写的是 22 刚刚说的 */
function messageOf({ id, at, uid = '22', own, hoursAgo = 1, ...metadata }: Row): Message {
  const ids = [at ?? []].flat().map(String);
  return {
    id,
    role: own ? 'assistant' : 'user',
    parts: [{ type: 'text', text: id }],
    metadata: {
      createdAt: new Date(now - hoursAgo * hour).toISOString(),
      ...(own
        ? { sentMessageIds: ids }
        : {
            author: { id: uid, name: uid },
            ...(ids[0] === undefined ? {} : { platformMessageId: ids[0] }),
            ...(ids.length > 1 ? { albumMessageIds: ids } : {}),
          }),
      ...metadata,
    },
  };
}

type Options = Partial<Omit<Parameters<typeof selectMessages>[0], 'store'>>;

/** rows 是要求删除之前的记录；要求的那条是 owner 的，编号 1000。拦下的给字，定下的给编号 */
async function select(rows: Row[], options: Options, trigger: Partial<Row> = {}) {
  const storage = createMemoryStorage();
  const store = await storage.openConversation(
    await storage.createConversation({ platform: 'telegram' }),
  );
  for (const row of rows) await store.add(messageOf(row));
  await store.add(messageOf({ id: 'trigger', at: 1000, uid: '11', ...trigger }));
  const pages: number[] = [];
  const result = await selectMessages({
    store: {
      get: (id) => store.get(id),
      page: (page) => {
        pages.push(page.limit);
        return store.page(page);
      },
    },
    select: {},
    triggers: [{ messageId: 'trigger', platformMessageId: '1000' }],
    unseen: new Set(),
    supergroup: true,
    botId,
    expiredBefore: now - 48 * hour,
    ...options,
  });
  return { pages: pages.length, result, short: result.ok ? result.ids : result.error };
}
const shortOf = async (...args: Parameters<typeof select>) => (await select(...args)).short;

describe('填得不对', () => {
  it.each<[Options['select'], string]>([
    [{}, 'ids、from、last 须填写且仅填写其中一项'],
    [{ ids: [1], from: 1 }, 'ids、from、last 须填写且仅填写其中一项'],
    [{ from: 1, last: 1 }, 'ids、from、last 须填写且仅填写其中一项'],
    [{ uid: '22' }, 'ids、from、last 须填写且仅填写其中一项'],
    [{ last: 1, to: 5 }, 'to 须与 from 一同填写'],
    [{ ids: [1], uid: '22' }, 'uid 须与 from 或 last 一同填写'],
    [{ last: 1, uid: '张三' }, 'uid 须为正整数'],
    [{ last: 1, uid: '-1001234567890' }, 'uid 须为正整数'],
    [{ last: 1, uid: '0' }, 'uid 须为正整数'],
    [{ last: 101 }, '此范围有 101 个编号，一次最多 100 个，未删除任何消息'],
  ])('%j：%s', async (given, error) => {
    expect(await shortOf([{ id: 'a', at: 1 }], { select: given })).toBe(error);
  });
});

describe('最近几条', () => {
  const rows: Row[] = [
    { id: 'a', at: 10 },
    { id: '她的', own: true, at: [11, 12, 15] },
    { id: 'b', at: 13, uid: '33' },
    { id: 'c', at: 14 },
    { id: '事件', event: { type: 'plugin', plugin: 'helper' } },
    { id: '删过的', at: 16, deletedMessageIds: ['16'] },
    { id: '更早的要求', at: 17, uid: '11' },
  ];
  const triggers = [
    { messageId: '更早的要求', platformMessageId: '17' },
    { messageId: 'trigger', platformMessageId: '1000' },
  ];

  it('每条 Telegram 消息算一条，照编号的先后；要求的几条、删过的、比要求的那条晚的不算', async () => {
    const pick = (last: number, uid?: string) =>
      shortOf([...rows, { id: '后来的', at: 1001 }], { select: { last, uid }, triggers });
    expect(await pick(1)).toEqual([15]);
    expect(await pick(4)).toEqual([12, 13, 14, 15]);
    expect(await pick(100)).toEqual([10, 11, 12, 13, 14, 15]);
    expect(await pick(2, '22')).toEqual([10, 14]);
    expect(await pick(1, '033')).toEqual([13]);
    expect(await pick(2, 'self')).toEqual([12, 15]);
    expect(await pick(1, botId)).toEqual([15]);
    expect(await pick(1, '44')).toBe('没有符合条件的消息，未执行');
  });

  it('要找的隔得很远：一批批往前读到；找够了就不再读', async () => {
    const many = Array.from({ length: 900 }, (_, at): Row => ({ id: `m${at}`, at: at + 1 }));
    many[3] = { id: '很早的', at: 4, uid: '33' };
    const far = await select(many, { select: { last: 1, uid: '33' } });
    expect(far.short).toEqual([4]);
    expect(far.pages).toBe(5);
    const near = await select(many, { select: { last: 3 } });
    expect(near.short).toEqual([898, 899, 900]);
    expect(near.pages).toBeLessThan(3);
  });

  it('她的回复记在后面、编号比别人的小：照编号挑，跨着两批也对', async () => {
    const filler = Array.from({ length: 198 }, (_, at): Row => ({ id: `m${at}`, at: at + 200 }));
    // 第一批读到她的回复为止，编号更大的 501 在前一批里
    const own: Row = { id: '她的', own: true, at: [500, 502] };
    const picked = await shortOf(
      [
        ...filler,
        { id: 'x', at: 501 },
        own,
        ...Array.from({ length: 198 }, (_, at): Row => ({
          id: `e${at}`,
          event: { type: 'plugin', plugin: 'p' },
        })),
      ],
      { select: { last: 2 } },
    );
    expect(picked).toEqual([501, 502]);
  });
});

describe('范围', () => {
  const rows: Row[] = [
    { id: 'a', at: 990 },
    { id: 'b', at: 993, uid: '33' },
    { id: '她的', own: true, at: 995 },
  ];

  it('超级群里每个编号都算；普通群、私聊里只算有记录的', async () => {
    const all = Array.from({ length: 10 }, (_, at) => 990 + at);
    expect(await shortOf(rows, { select: { from: 990 } })).toEqual(all);
    expect(await shortOf(rows, { select: { from: 990 }, supergroup: false })).toEqual([
      990, 993, 995,
    ]);
    expect(await shortOf(rows, { select: { from: 991, to: 994 } })).toEqual([991, 992, 993, 994]);
    expect(await shortOf(rows, { select: { from: 991, to: 994 }, supergroup: false })).toEqual([
      993,
    ]);
    for (const to of [undefined, 999, 1000, 1001, 2000]) {
      expect(await shortOf(rows, { select: { from: 998, to } })).toEqual([998, 999]);
    }
    expect(await shortOf(rows, { select: { from: 990, uid: '33' } })).toEqual([993]);
    expect(await shortOf(rows, { select: { from: 990, uid: 'self' } })).toEqual([995]);
  });

  it('一个都没有：倒着填、从要求的那条、它之后开始', async () => {
    const none = '没有符合条件的消息，未执行';
    expect(await shortOf(rows, { select: { from: 995, to: 990 } })).toBe(none);
    expect(await shortOf(rows, { select: { from: 1000, to: 1000 } })).toBe(none);
    expect(await shortOf(rows, { select: { from: 1001 } })).toBe(none);
    expect(await shortOf(rows, { select: { from: 991, to: 992 }, supergroup: false })).toBe(none);
  });

  it('一次最多 100 个：超级群照编号数；普通群、只删一个人的照选出来的数', async () => {
    const error = (count: number) => `此范围有 ${count} 个编号，一次最多 100 个，未删除任何消息`;
    expect(await shortOf(rows, { select: { from: 900 } })).toHaveLength(100);
    expect(await shortOf(rows, { select: { from: 899 } })).toBe(error(101));
    expect(await shortOf(rows, { select: { from: -5 } })).toBe(error(999));
    expect(await shortOf(rows, { select: { from: 1, uid: '22' } })).toEqual([990]);
    const many = Array.from({ length: 130 }, (_, at): Row => ({ id: `m${at}`, at: at + 1 }));
    expect(await shortOf(many, { select: { from: 1, uid: '22' } })).toBe(error(130));
    expect(await shortOf(many, { select: { from: 1 }, supergroup: false })).toBe(error(130));
    expect(await shortOf(many, { select: { from: 31 }, supergroup: false })).toHaveLength(100);
  });
});

describe('一条条的编号', () => {
  const rows: Row[] = [
    { id: 'a', at: 990 },
    { id: '相册', at: [991, 992, 993] },
    { id: '她的', own: true, at: [994, 995] },
  ];

  it('相册的第一条算整个相册，别的只算那一条；她分几条发的只算那一条', async () => {
    const pick = (...ids: number[]) => shortOf(rows, { select: { ids } });
    expect(await pick(991)).toEqual([991, 992, 993]);
    expect(await pick(992, 992)).toEqual([992]);
    expect(await pick(994)).toEqual([994]);
    expect(await pick(1000, 990)).toEqual([990, 1000]);
  });

  it('相册摊开以后超过 100 个', async () => {
    const albums = Array.from({ length: 11 }, (_, at): Row => ({
      id: `g${at}`,
      at: Array.from({ length: 10 }, (_, n) => at * 10 + n + 1),
    }));
    expect(await shortOf(albums, { select: { ids: albums.map((_, at) => at * 10 + 1) } })).toBe(
      '此范围有 110 个编号，一次最多 100 个，未删除任何消息',
    );
  });

  it('没有记录的：超级群里比要求的那条小的认；别处只认它回复的那一条；有一个不认就整个不做', async () => {
    const pick = (ids: number[], options: Options = {}, trigger: Partial<Row> = {}) =>
      shortOf(rows, { select: { ids }, ...options }, trigger);
    expect(await pick([5, 990])).toEqual([5, 990]);
    expect(await pick([990, 1001, 0])).toBe('没有编号为 1001、0 的消息，未执行');
    const basic = { supergroup: false };
    expect(await pick([5, 990], basic)).toBe('没有编号为 5 的消息，未执行');
    const replied = { name: 'Nori', platformMessageId: '5' };
    expect(await pick([5, 990], basic, { replyTo: replied })).toEqual([5, 990]);
    expect(await pick([5, 6], basic, { replyTo: replied })).toBe('没有编号为 6 的消息，未执行');
    const external = { replyTo: { ...replied, external: true as const } };
    expect(await pick([5], basic, external)).toBe('没有编号为 5 的消息，未执行');
  });

  it('要求以后才来的、她没有看到的：当作没有记录；她看到了的认', async () => {
    const late: Row = { id: '后来的', at: 1001 };
    const storageRows = [...rows, late];
    expect(await shortOf(storageRows, { select: { ids: [1001] } })).toEqual([1001]);
    expect(await shortOf(storageRows, { select: { ids: [1001] }, unseen: new Set([1001]) })).toBe(
      '没有编号为 1001 的消息，未执行',
    );
  });

  it('删过的不再删', async () => {
    const deleted: Row = { id: '删过的', at: [980, 981], deletedMessageIds: ['980'] };
    expect(await shortOf([deleted, ...rows], { select: { ids: [980] } })).toEqual([981]);
    const gone: Row = { id: '删过的', at: 980, deletedMessageIds: ['980'] };
    expect(await shortOf([gone, ...rows], { select: { ids: [980] } })).toBe(
      '没有符合条件的消息，未执行',
    );
  });
});

describe('超过 48 小时', () => {
  const rows: Row[] = [
    { id: 'a', at: 980, hoursAgo: 60 },
    { id: 'b', at: 984, hoursAgo: 49 },
    { id: 'c', at: 988, hoursAgo: 47 },
  ];
  const all = '所选的消息均已超过 48 小时，Telegram 不允许删除';

  it('不删，数出有几条；没有记录的，比过期的早的也算过期，点名的才计入', async () => {
    const { result } = await select(rows, { select: { from: 978, to: 989 } });
    expect(result).toMatchObject({
      ids: [985, 986, 987, 988, 989],
      unrecorded: [985, 986, 987, 989],
      expired: 2,
    });
    expect((await select(rows, { select: { ids: [983, 986, 980] } })).result).toMatchObject({
      ids: [986],
      expired: 2,
    });
    expect((await select(rows, { select: { last: 2 } })).result).toMatchObject({
      ids: [988],
      expired: 1,
    });
  });

  it('全都超过了', async () => {
    expect(await shortOf(rows, { select: { from: 975, to: 984 } })).toBe(all);
    expect(await shortOf(rows, { select: { ids: [979] } })).toBe(all);
    expect(await shortOf(rows, { select: { ids: [980, 984] }, supergroup: false })).toBe(all);
  });
});
