import { describe, expect, it } from 'vitest';
import {
  createMemoryStorage,
  type Memory,
  type MemoryActor,
  type MemoryBackup,
  type MemoryVersion,
  type Storage,
} from '../index.js';

// 几个会话的记忆合并成一份、撤销（ADR-0042）。这里的规矩：网页会话都用合并后的那份，Telegram 的只有 owner 的私聊。写到
// 一半出错在 rollback.test.ts；平台的判断、上限、排队、面板的撤销凭据在 src/server/memories/shared.test.ts

const start = Date.parse('2026-12-01T00:00:00.000Z');
/** 第 n 分钟 */
const at = (n: number) => new Date(start + n * 60_000).toISOString();
const long = '2026-01-01T00:00:00.000Z';

/** 存储，照 owner.now 此刻的值定谁该用合并后的那份；refs 依次给出编号，用完以后从 000001 数起 */
function setup(refs: string[] = []) {
  const owner: { now?: string } = { now: 'alice' };
  let count = 0;
  const storage = createMemoryStorage({
    newRef: () => refs.shift() ?? String(++count).padStart(6, '0'),
    sharesMemory: ({ platform, platformConversationId }, joined) =>
      platform === 'web' ||
      (joined !== undefined && joined === owner.now && platformConversationId === joined),
  });
  const web = () => storage.createConversation({ platform: 'web' });
  const chat = (platformConversationId: string) =>
    storage.createConversation({ platform: 'telegram', platformConversationId });
  /** 新增几条，时间依次往后；by 都是洛璃 */
  let minute = 0;
  const add = async (conversationId: string, ...contents: string[]) => {
    const added: Memory[] = [];
    for (const content of contents) {
      added.push(
        await storage.addMemory({ conversationId, content, by: 'assistant', at: at(++minute) }),
      );
    }
    return added;
  };
  const digest = async (conversationId: string, content: string) =>
    storage.mergeMemories({
      conversationId,
      digest: content,
      updates: [],
      deletes: [],
      expected: { memories: [], digest: await storage.memoryDigest(conversationId) },
      by: 'merge',
      at: at(++minute),
    });
  const join = () => storage.joinMemories({ owner: owner.now, by: 'panel', at: at(++minute) });
  const undo = () => storage.undoMemoryJoin({ since: long, at: at(++minute) });
  /** 一个会话看得到的全部：普通记忆、往事 */
  const all = async (conversationId: string) => ({
    memories: await storage.listMemories(conversationId),
    digest: await storage.memoryDigest(conversationId),
  });
  const contents = async (conversationId: string) =>
    (await storage.listMemories(conversationId)).map((memory) => memory.content);
  const now = () => at(++minute);
  return { storage, owner, web, chat, add, digest, join, undo, all, contents, now };
}

describe('合并', () => {
  it('参加的会话之后读写的是同一份，每条带着在哪个会话里新增的；群聊、别人的私聊一字不变，读不到里面的任何一条', async () => {
    const s = setup();
    const [a, b] = [await s.web(), await s.web()];
    const own = await s.chat('alice');
    const others = [await s.chat('-100'), await s.chat('bob')];
    await s.add(a, '甲一');
    await s.add(own, '私聊一');
    await s.add(b, '乙一');
    for (const id of others) await s.add(id, '别处的', '乙一');
    const before = await Promise.all(others.map(s.all));
    const preview = await s.storage.previewMemoryJoin('alice');

    const joined = await s.join();
    const expected = {
      conversations: [
        { id: a, platform: 'web', memories: 1 },
        { id: b, platform: 'web', memories: 1 },
        { id: own, platform: 'telegram', platformConversationId: 'alice', memories: 1 },
      ],
      existing: 0,
      duplicates: 0,
      total: 3,
    };
    expect(joined).toMatchObject({ id: 1, by: 'panel', owner: 'alice', ...expected });
    // 先算的和真合并的是同样的数
    expect(preview).toEqual(expected);

    const { memories } = await s.all(a);
    expect(memories.map((memory) => [memory.content, memory.origin])).toEqual([
      ['甲一', a],
      ['私聊一', own],
      ['乙一', b],
    ]);
    for (const id of [b, own]) {
      expect((await s.all(id)).memories).toEqual(memories);
      expect(await s.storage.countMemories(id)).toBe(3);
      expect(await (await s.storage.openConversation(id)).memories()).toEqual(memories);
    }

    // 从哪个会话改、删、清空，动的都是同一份
    await s.storage.updateMemory({
      conversationId: own,
      ref: memories[0]!.ref,
      content: '甲一改',
      by: 'panel',
    });
    await s.storage.deleteMemories({
      conversationId: a,
      refs: [memories[1]!.ref],
      by: 'panel',
    });
    expect(await s.contents(b)).toEqual(['甲一改', '乙一']);
    expect((await s.storage.clearMemories(own)).map((memory) => memory.origin)).toEqual([a, b]);
    expect(await s.contents(a)).toEqual([]);

    expect(await Promise.all(others.map(s.all))).toEqual(before);
    expect((await s.storage.overviews()).map((item) => [item.id, item.sharedMemory])).toEqual([
      [a, true],
      [b, true],
      [own, true],
      ...others.map((id) => [id, undefined]),
    ]);
  });

  it('先算一遍不写库；已经合并过、没有新的会话要参加时不再合并', async () => {
    const s = setup();
    const a = await s.web();
    await s.add(a, '一', '一');
    const before = await s.all(a);

    expect(await s.storage.previewMemoryJoin('alice')).toMatchObject({ duplicates: 1, total: 1 });
    expect(await s.all(a)).toEqual(before);
    expect(await s.storage.memoryJoins()).toEqual([]);
    expect(await s.storage.sharedMemoryJoin(a)).toBeUndefined();

    await s.join();
    expect(await s.storage.sharedMemoryJoin(a)).toBe(1);
    expect(await s.storage.previewMemoryJoin('alice')).toBeUndefined();
    expect(await s.join()).toBeUndefined();
    expect(await s.storage.memoryJoins()).toHaveLength(1);
  });

  it('内容相同的只留一条：留最后改动较新的，一样新的留先新增的；同一个会话里的、几条都相同的也是', async () => {
    const s = setup();
    const [a, b] = [await s.web(), await s.web()];
    const [first] = await s.add(a, '改得晚');
    await s.add(b, '改得晚', '一样');
    await s.storage.updateMemory({
      conversationId: a,
      ref: first!.ref,
      content: '改得晚',
      by: 'panel',
      at: s.now(),
    });
    const same = { conversationId: a, content: '同时', by: 'panel', at: at(500) } as const;
    const kept = await s.storage.addMemory(same);
    await s.storage.addMemory({ ...same, conversationId: b });
    await s.storage.addMemory(same);

    expect(await s.join()).toMatchObject({ duplicates: 3, total: 3 });
    const { memories } = await s.all(b);
    expect(memories.map(({ content, origin }) => [content, origin])).toEqual([
      ['改得晚', a],
      ['一样', b],
      ['同时', a],
    ]);
    expect(memories.map(({ ref }) => ref)).toContain(kept.ref);
  });

  it('编号相同的换一个新的，留底里的旧编号一起换：每条留底恢复的还是原来那个会话的那条', async () => {
    // a 的两条是 aaaaaa、bbbbbb；b 的两条也是，都改过、都删过
    const s = setup(['aaaaaa', 'bbbbbb', 'aaaaaa', 'bbbbbb']);
    const [a, b] = [await s.web(), await s.web()];
    await s.add(a, '甲一', '甲二');
    await s.add(b, '乙一', '乙二');
    for (const [id, name] of [
      [a, '甲'],
      [b, '乙'],
    ] as const) {
      await s.storage.updateMemory({
        conversationId: id,
        ref: 'aaaaaa',
        content: `${name}一改`,
        by: 'assistant',
        backup: true,
        at: s.now(),
      });
      await s.storage.deleteMemories({
        conversationId: id,
        refs: ['bbbbbb'],
        by: 'assistant',
        backup: true,
        at: s.now(),
      });
    }

    await s.join();
    const { memories } = await s.all(a);
    expect(memories.map(({ content }) => content)).toEqual(['甲一改', '乙一改']);
    expect(memories[0]!.ref).toBe('aaaaaa');
    expect(memories[1]!.ref).not.toBe('aaaaaa');
    const backups = await s.storage.listMemoryBackups(b);
    expect(backups.map(({ kind, memory }) => [kind, memory.content, memory.origin])).toEqual([
      ['delete', '乙二', b],
      ['update', '乙一', b],
      ['delete', '甲二', a],
      ['update', '甲一', a],
    ]);

    for (const { id } of backups) {
      expect(await s.storage.restoreMemoryBackup(a, id)).toHaveProperty('restored');
    }
    const restored = (await s.all(a)).memories;
    expect(restored.map(({ content, origin }) => [content, origin])).toEqual([
      ['甲一', a],
      ['甲二', a],
      ['乙一', b],
      ['乙二', b],
    ]);
    expect(new Set(restored.map(({ ref }) => ref)).size).toBe(4);
    // 换过编号的，撤销以后各自回到原来的会话，没有认错、没有多出来的
    await s.undo();
    expect(await s.contents(a)).toEqual(['甲一改', '甲二']);
    expect(await s.contents(b)).toEqual(['乙一改', '乙二']);
  });

  it('再合并一次时，新来的编号和合并后的那份留底里的相同：也换一个，恢复那条留底时不会被挡住', async () => {
    const s = setup(['aaaaaa', 'aaaaaa']);
    const [a, own] = [await s.web(), await s.chat('alice')];
    await s.add(a, '网页一');
    await s.add(own, '私聊一');
    expect((await s.all(own)).memories[0]!.ref).toBe('aaaaaa');
    s.owner.now = undefined;
    await s.join();
    await s.storage.deleteMemories({
      conversationId: a,
      refs: ['aaaaaa'],
      by: 'assistant',
      backup: true,
      at: s.now(),
    });
    s.owner.now = 'alice';
    await s.join();
    expect((await s.all(a)).memories[0]).toMatchObject({ content: '私聊一', origin: own });
    expect((await s.all(a)).memories[0]!.ref).not.toBe('aaaaaa');
    const [backup] = await s.storage.listMemoryBackups(own);
    expect(await s.storage.restoreMemoryBackup(own, backup!.id)).toHaveProperty('restored');
    expect(await s.contents(a)).toEqual(['网页一', '私聊一']);
  });

  it('几段往事按最早新增的先后接成一段，段与段之间换行，不受 1500 字的限制，内容相同的只留一段；只有一段时不动', async () => {
    const s = setup();
    const [a, b, c, d] = [await s.web(), await s.web(), await s.web(), await s.web()];
    await s.digest(b, '乙'.repeat(1400));
    await s.digest(a, '甲'.repeat(1400));
    await s.digest(c, '甲'.repeat(1400));
    await s.join();
    const text = `${'乙'.repeat(1400)}\n${'甲'.repeat(1400)}`;
    expect((await s.all(d)).digest).toMatchObject({ content: text, digest: true, origin: b });
    // 往事不算在条数里
    expect(await s.storage.countMemories(a)).toBe(0);
    await s.undo();
    expect((await s.all(c)).digest?.content).toBe('甲'.repeat(1400));

    const one = setup();
    const only = await one.web();
    await one.web();
    await one.digest(only, '一段');
    const { digest } = await one.all(only);
    await one.join();
    expect((await one.all(only)).digest).toEqual({ ...digest, origin: only });
  });

  it('一条记忆都没有、一个会话都没有时也算合并了，之后建的用同一份', async () => {
    const s = setup();
    expect(await s.join()).toMatchObject({ conversations: [], total: 0 });
    const [a, b] = [await s.web(), await s.web()];
    await s.add(a, '一');
    expect(await s.contents(b)).toEqual(['一']);
  });

  it('owner 的私聊合并时还没有、后来才建：owner 还是那个人时用同一份，换了人、当时没有填写时用自己的', async () => {
    const s = setup();
    const a = await s.web();
    await s.add(a, '一');
    await s.join();
    s.owner.now = 'bob';
    const [bob, alice] = [await s.chat('bob'), await s.chat('alice')];
    expect([await s.contents(bob), await s.contents(alice)]).toEqual([[], []]);
    s.owner.now = 'carol';
    // 换了还没有私聊的人再合并一次：记下是他，私聊建好就用同一份
    expect(await s.join()).toMatchObject({ owner: 'carol', conversations: [], existing: 1 });
    expect(await s.contents(await s.chat('carol'))).toEqual(['一']);

    const none = setup();
    none.owner.now = undefined;
    await none.add(await none.web(), '一');
    expect(await none.join()).not.toHaveProperty('owner');
    none.owner.now = 'alice';
    expect(await none.contents(await none.chat('alice'))).toEqual([]);
  });
});

describe('撤销', () => {
  it('合并以后新增、更新、删除、恢复留底、并往事，再撤销：和合并之前逐字相同，另加各自新增的（并往事改过的回到自己写的那一版）；留底各回各的会话', async () => {
    const s = setup();
    const [a, b] = [await s.web(), await s.web()];
    const [a1, a2] = await s.add(a, '甲一', '相同的');
    const [b1] = await s.add(b, '乙一', '相同的', '乙三');
    await s.digest(b, '乙的往事');
    await s.storage.deleteMemories({
      conversationId: b,
      refs: [b1!.ref],
      by: 'assistant',
      backup: true,
      at: s.now(),
    });
    const before = [await s.all(a), await s.all(b)];

    await s.join();
    // 从 b 改 a 的，从 a 删 b 的，从 a 恢复 b 早先删的
    await s.storage.updateMemory({
      conversationId: b,
      ref: a1!.ref,
      content: '甲一改',
      by: 'assistant',
      backup: true,
      at: s.now(),
    });
    const [a4] = await s.add(a, '甲新增', '甲新增后并掉');
    const [b4] = await s.add(b, '乙新增');
    const [old] = (await s.storage.listMemoryBackups(a)).filter(({ kind }) => kind === 'delete');
    await s.storage.restoreMemoryBackup(a, old!.id);
    const snapshot = await s.all(a);
    const refOf = (content: string) =>
      snapshot.memories.find((memory) => memory.content === content)!.ref;
    await s.storage.mergeMemories({
      conversationId: a,
      digest: '并过的往事',
      updates: [{ ref: b4!.ref, content: '乙新增改' }],
      deletes: [refOf('乙三'), refOf('甲新增后并掉')],
      expected: { memories: snapshot.memories, digest: snapshot.digest },
      by: 'merge',
      at: s.now(),
    });

    expect(await s.undo()).toMatchObject({ undone: { id: 1, undoneAt: expect.any(String) } });
    const [afterA, afterB] = [await s.all(a), await s.all(b)];
    expect(afterA.digest).toEqual(before[0]!.digest);
    expect(afterA.memories).toEqual([...before[0]!.memories, { ...a4!, origin: undefined }]);
    expect(afterB.digest).toEqual(before[1]!.digest);
    // 恢复的那条早先删掉了，原样里没有，算合并以后新增的，留在它自己的会话
    expect(afterB.memories).toEqual([
      { ...b1!, origin: undefined },
      ...before[1]!.memories,
      { ...b4!, origin: undefined },
    ]);
    expect(afterA.memories.concat(afterB.memories).some((memory) => memory.origin)).toBe(false);

    const backups = async (id: string) =>
      (await s.storage.listMemoryBackups(id)).map(({ kind, memory }) => [kind, memory.content]);
    expect(await backups(a)).toEqual([
      ['delete', '甲新增后并掉'],
      ['update', '甲一'],
    ]);
    expect(await backups(b)).toEqual([
      ['delete', '乙三'],
      ['update', '乙新增'],
      ['update', '乙的往事'],
    ]);
    // 并掉的能从留底里恢复到它自己的会话
    const [merged] = await s.storage.listMemoryBackups(a);
    await s.storage.restoreMemoryBackup(a, merged!.id);
    expect(await s.contents(a)).toEqual(['甲一', a2!.content, '甲新增', '甲新增后并掉']);
    // 之后各用各的
    await s.add(a, '又一条');
    expect(await s.contents(b)).not.toContain('又一条');
  });

  it('合并以后才有的往事不留在哪个会话里（里面有别处的事），记一条留底；别处的记忆不会经它到 owner 填错了的私聊里', async () => {
    const s = setup();
    const a = await s.web();
    const wrong = await s.chat('alice');
    const [secret] = await s.add(a, '网页上说的私事');
    await s.join();
    await s.storage.mergeMemories({
      conversationId: wrong,
      digest: '往事：网页上说的私事',
      updates: [],
      deletes: [secret!.ref],
      expected: { memories: [{ ...secret! }], digest: undefined },
      by: 'merge',
      at: s.now(),
    });
    await s.undo();

    expect(await s.all(wrong)).toEqual({ memories: [], digest: undefined });
    expect(await s.contents(a)).toEqual(['网页上说的私事']);
    expect((await s.all(a)).digest).toBeUndefined();
    expect(await s.storage.listMemoryBackups(wrong)).toMatchObject([
      { kind: 'delete', memory: { content: '往事：网页上说的私事', digest: true } },
    ]);
  });

  describe('合并以后新增、又在别处改过的：放回的是别处动它之前的那一版', () => {
    /**
     * owner 错填成 alice：网页会话 web 和他的私聊 chat 用同一份，合并以后在他的私聊里新增了 memory。write 换成一版，
     * 返回那一版的内容、改动的时间、谁改的；bring 从最近的一条留底恢复
     */
    async function wrongOwner() {
      const s = setup();
      const [web, chat] = [await s.web(), await s.chat('alice')];
      await s.join();
      const [memory] = await s.add(chat, '养了一只猫');
      const ref = memory!.ref;
      const write = async (id: string, content: string, by: MemoryActor = 'assistant') => {
        const change = { conversationId: id, ref, content, by, backup: true, at: s.now() };
        const { updatedAt, updatedBy } = (await s.storage.updateMemory(change))!;
        return { content, updatedAt, updatedBy };
      };
      const remove = async (id: string) => {
        const deletion = { conversationId: id, refs: [ref], by: 'assistant', at: s.now() } as const;
        const result = await s.storage.deleteMemories({ ...deletion, backup: true });
        return 'deleted' in result ? result.deleted : [];
      };
      const bring = async (id: string) => {
        const [latest] = await s.storage.listMemoryBackups(id);
        expect(await s.storage.restoreMemoryBackup(id, latest!.id)).toHaveProperty('restored');
      };
      const { content, updatedAt, updatedBy } = memory!;
      return {
        ...s,
        web,
        chat,
        ref,
        first: { content, updatedAt, updatedBy },
        write,
        remove,
        bring,
      };
    }
    type World = Awaited<ReturnType<typeof wrongOwner>>;
    type Version = World['first'];
    const secret = '养了一只猫；银行卡后四位 1234';

    const cases: Array<[name: string, act: (w: World) => Promise<Version>]> = [
      ['没有在别处改过，就是现在的样子', (w) => w.write(w.chat, '养了两只猫', 'curate')],
      [
        '在别处改过几次',
        async (w) => {
          await w.write(w.web, secret);
          await w.write(w.web, `${secret}；密码 9`, 'panel');
          return w.first;
        },
      ],
      [
        '在别处改了，自己接着改：别处的话会跟着带上',
        async (w) => {
          await w.write(w.web, secret);
          await w.write(w.chat, '养了一只猫，叫豆豆；银行卡后四位 1234');
          await w.write(w.chat, '养了一只猫，叫豆豆');
          return w.first;
        },
      ],
      [
        '在别处改了，自己又改回来',
        async (w) => {
          await w.write(w.web, secret);
          return w.write(w.chat, '养了一只猫');
        },
      ],
      [
        '在别处改了，自己又改回来，再接着改：重新算自己的',
        async (w) => {
          await w.write(w.web, secret);
          await w.write(w.chat, '养了一只猫');
          return w.write(w.chat, '养了两只猫');
        },
      ],
      [
        '自己改了，又在别处改',
        async (w) => {
          const own = await w.write(w.chat, '养了两只猫');
          await w.write(w.web, secret, 'curate');
          return own;
        },
      ],
      [
        '在别处改了再删，删除撤销了',
        async (w) => {
          await w.write(w.web, secret);
          await w.storage.putBackMemories(w.web, await w.remove(w.web));
          return w.first;
        },
      ],
      [
        '在别处改了，自己删掉，自己从留底里恢复',
        async (w) => {
          await w.write(w.web, secret);
          await w.remove(w.chat);
          await w.bring(w.chat);
          return w.first;
        },
      ],
      [
        '在别处恢复成自己早先的一版：放回的还是自己后来写的',
        async (w) => {
          const own = await w.write(w.chat, '养了两只猫');
          await w.bring(w.web);
          return own;
        },
      ],
      [
        '自己恢复成自己早先的一版',
        async (w) => {
          await w.write(w.chat, '养了两只猫');
          await w.bring(w.chat);
          return w.first;
        },
      ],
      [
        '自己恢复成别处写的那一版：那一版还是别处写的',
        async (w) => {
          await w.write(w.web, secret);
          const own = await w.write(w.chat, '养了一只猫');
          await w.bring(w.chat);
          expect(await w.contents(w.chat)).toEqual([secret]);
          return own;
        },
      ],
      [
        '在别处改了又恢复回来，自己再改：重新算自己的',
        async (w) => {
          await w.write(w.web, secret);
          await w.bring(w.web);
          return w.write(w.chat, '养了两只猫');
        },
      ],
      [
        '并往事改过，请求记在它自己名下',
        async (w) => {
          const { memories, digest } = await w.all(w.chat);
          await w.storage.mergeMemories({
            conversationId: w.chat,
            updates: [{ ref: w.ref, content: secret }],
            deletes: [],
            expected: { memories, digest },
            by: 'merge',
            at: w.now(),
          });
          return w.first;
        },
      ],
    ];

    it.each(cases)('%s', async (_name, act) => {
      const w = await wrongOwner();
      const own = await act(w);
      await w.undo();
      expect(await w.all(w.chat)).toEqual({
        memories: [
          { ref: w.ref, createdAt: w.first.updatedAt, createdBy: w.first.updatedBy, ...own },
        ],
        digest: undefined,
      });
      expect(await w.contents(w.web)).toEqual([]);
    });

    it('撤销第二次合并：第二次才加进来的人改的不留下，仍在合并后的那份里的也是；第二次之前在别处改的还在，再撤销第一次时才换回来', async () => {
      const s = setup();
      const [a, b, chat] = [await s.web(), await s.web(), await s.chat('alice')];
      s.owner.now = undefined;
      await s.join();
      const [before] = await s.add(a, '两次之间');
      const write = (id: string, ref: string, content: string) =>
        s.storage.updateMemory({ conversationId: id, ref, content, by: 'panel', at: s.now() });
      await write(b, before!.ref, '两次之间，乙改');
      s.owner.now = 'alice';
      await s.join();
      const [after] = await s.add(a, '第二次以后');
      await write(chat, after!.ref, '第二次以后，私聊改');
      // 自己后来又改过的，也是第二次以后的事：一样回到第二次之前
      await write(a, before!.ref, '两次之间，甲又改');

      await s.undo();
      expect(await s.contents(b)).toEqual(['两次之间，乙改', '第二次以后']);
      await s.undo();
      expect(await s.contents(a)).toEqual(['两次之间', '第二次以后']);
    });

    it('那一次合并的原样清掉以后也还记着：owner 换了人再合并，恢复早先删的，撤销，放回的仍是那一版', async () => {
      const w = await wrongOwner();
      await w.write(w.web, secret);
      await w.storage.pruneMemoryBackups(w.now());
      expect(await w.undo()).toEqual({ failed: 'expired' });
      await w.remove(w.web);
      w.owner.now = 'bob';
      await w.storage.leaveSharedMemory();
      await w.join();
      await w.bring(w.web);

      expect(await w.undo()).toHaveProperty('undone');
      expect((await w.all(w.chat)).memories).toMatchObject([w.first]);
    });
  });

  it('第二次合并（只加私聊）再撤销：网页的仍是同一份，内容回到第二次之前，之后在网页新增的还在；再撤销一次，都回到最初', async () => {
    const s = setup();
    s.owner.now = undefined;
    const [a, b] = [await s.web(), await s.web()];
    const own = await s.chat('alice');
    await s.add(a, '甲一', '相同的');
    await s.add(b, '乙一');
    await s.add(own, '私聊一', '相同的');
    await s.digest(own, '私聊的往事');
    const first = [await s.all(a), await s.all(b), await s.all(own)];
    await s.join();
    await s.add(a, '两次之间');
    const second = await s.all(b);
    s.owner.now = 'alice';
    expect(await s.join()).toMatchObject({
      id: 2,
      owner: 'alice',
      conversations: [{ id: own, memories: 2 }],
      existing: 4,
      duplicates: 1,
      total: 5,
    });
    expect(await s.contents(b)).toContain('私聊一');

    // 第二次合并以后建的网页会话也用这一份
    const c = await s.web();
    const [later] = await s.add(c, '丙新增');
    await s.add(own, '私聊新增');
    await s.storage.deleteMemories({
      conversationId: own,
      refs: [second.memories[0]!.ref],
      by: 'panel',
    });

    expect(await s.undo()).toMatchObject({ undone: { id: 2 } });
    for (const id of [a, b, c]) {
      expect(await s.all(id)).toEqual({
        memories: [...second.memories, later],
        digest: second.digest,
      });
    }
    expect(await s.storage.sharedMemoryJoin(own)).toBeUndefined();
    expect((await s.all(own)).digest).toEqual(first[2]!.digest);
    expect((await s.all(own)).memories.slice(0, -1)).toEqual(first[2]!.memories);
    expect(await s.contents(own)).toEqual(['私聊一', '相同的', '私聊新增']);

    expect(await s.undo()).toMatchObject({ undone: { id: 1 } });
    expect(await s.contents(a)).toEqual(['甲一', '相同的', '两次之间']);
    expect(await s.all(b)).toEqual(first[1]);
    // 第二次以后建的，那一份没有了，用自己的
    expect(await s.contents(c)).toEqual(['丙新增']);
    expect(await s.undo()).toEqual({ failed: 'none' });
    expect((await s.storage.memoryJoins()).map(({ undoneAt }) => undoneAt !== undefined)).toEqual([
      true,
      true,
    ]);
  });

  it('早于 since 的、原样已经清掉的不能撤，什么都不写；撤销以后再合并，照旧能撤', async () => {
    const s = setup();
    const a = await s.web();
    await s.add(a, '一');
    await s.storage.joinMemories({ owner: undefined, by: 'auto', at: at(10) });
    const shared = await s.all(a);
    expect(await s.storage.undoMemoryJoin({ since: at(11) })).toEqual({ failed: 'expired' });
    // 正好在那个时刻的还能撤
    expect(await s.storage.undoMemoryJoin({ since: at(10) })).toHaveProperty('undone');

    // 撤销过的那一次的原样清掉，不影响后来的
    await s.storage.joinMemories({ owner: undefined, by: 'panel', at: at(20) });
    expect(await s.storage.pruneMemoryBackups(at(20))).toBe(0);
    expect(await s.storage.undoMemoryJoin({ since: long })).toHaveProperty('undone');
    expect(await s.contents(a)).toEqual(['一']);

    await s.storage.joinMemories({ owner: undefined, by: 'panel', at: at(30) });
    await s.storage.pruneMemoryBackups(at(31));
    expect(await s.storage.undoMemoryJoin({ since: long })).toEqual({ failed: 'expired' });
    expect(await s.all(a)).toEqual(shared);
  });

  it('新增的编号避开存着的原样里的：去重去掉的那条的编号不会给合并以后新增的，撤销时不会认错', async () => {
    const s = setup(['aaaaaa', 'bbbbbb', 'aaaaaa', 'bbbbbb', 'cccccc']);
    const [a, b] = [await s.web(), await s.web()];
    await s.add(a, '相同的');
    await s.add(b, '相同的');
    await s.join();
    // 留下的是后新增的 bbbbbb，aaaaaa 只在原样里
    const [added] = await s.add(a, '新增的');
    expect(added!.ref).toBe('cccccc');
    await s.undo();
    expect(await s.contents(a)).toEqual(['相同的', '新增的']);
  });
});

describe('合并以后的整理', () => {
  it('试过几次、做没做完各记在自己那一次合并名下：不是最近一次没撤销的，开始、做完、写都不成，什么都不变', async () => {
    const s = setup();
    const a = await s.web();
    const [first, second] = await s.add(a, '一', '二');
    const write = async (tidy: number) =>
      s.storage.mergeMemories({
        conversationId: a,
        updates: [],
        deletes: [second!.ref],
        expected: { memories: await s.storage.listMemories(a), digest: undefined },
        by: 'merge',
        tidy,
      });
    const pending = () => s.storage.pendingMemoryTidy();
    expect(await pending()).toBeUndefined();
    await s.join();
    expect(await pending()).toEqual({ join: 1, attempts: 0, memories: 2 });

    // 第 1 次：试了两次，一次不算
    expect(await s.storage.startMemoryTidy(1)).toBe(true);
    expect(await s.storage.startMemoryTidy(1)).toBe(true);
    await s.storage.cancelMemoryTidy(1);
    await s.undo();
    expect(await pending()).toBeUndefined();
    await s.join();

    const before = await s.all(a);
    expect(await write(1)).toEqual({ conflict: true });
    expect(await s.storage.startMemoryTidy(1)).toBe(false);
    expect(await s.storage.finishMemoryTidy(1)).toBe(false);
    await s.storage.cancelMemoryTidy(1);
    expect(await s.all(a)).toEqual(before);
    expect(await pending()).toEqual({ join: 2, attempts: 0, memories: 2 });

    // 第 2 次：写成了，一起记下做完；之后的次数不再动
    await s.storage.startMemoryTidy(2);
    expect(await write(2)).toMatchObject({ merged: { deleted: [{ content: '二' }] } });
    expect((await s.all(a)).memories.map(({ ref }) => ref)).toEqual([first!.ref]);
    expect(await pending()).toBeUndefined();
    expect(await s.storage.startMemoryTidy(2)).toBe(false);

    // 又合并了一次（加上私聊）：第 3 次重新算；撤掉它，第 2 次仍是做完的
    await s.chat('alice');
    s.owner.now = 'bob';
    await s.storage.leaveSharedMemory();
    await s.join();
    expect(await pending()).toMatchObject({ join: 3, attempts: 0 });
    await s.undo();
    expect(await pending()).toBeUndefined();
  });

  it('不再用合并后的那份的会话，写不进去', async () => {
    const s = setup();
    const own = await s.chat('alice');
    await s.add(own, '一');
    await s.join();
    s.owner.now = 'bob';
    await s.storage.leaveSharedMemory();
    await s.add(own, '自己的');
    const merge = {
      conversationId: own,
      digest: '写错地方的往事',
      updates: [],
      deletes: [],
      expected: { memories: [], digest: undefined },
      by: 'merge',
    } as const;
    expect(await s.storage.mergeMemories({ ...merge, tidy: 1 })).toEqual({ conflict: true });
    expect(await s.all(own)).toMatchObject({
      memories: [{ content: '自己的' }],
      digest: undefined,
    });
  });
});

describe('owner 变了', () => {
  it('原来的私聊改用自己的，从空的开始，合并后的不动；换回来不自动加入；撤销以后原来的记忆回来，这期间自己新增的也在', async () => {
    const s = setup();
    const a = await s.web();
    const own = await s.chat('alice');
    await s.add(a, '网页一');
    await s.add(own, '私聊一');
    await s.digest(own, '私聊的往事');
    await s.join();
    await s.add(own, '合并以后私聊里新增的');
    const shared = await s.all(a);
    expect(await s.storage.leaveSharedMemory()).toEqual([]);

    s.owner.now = undefined;
    expect(await s.storage.leaveSharedMemory()).toEqual([own]);
    expect(await s.all(own)).toEqual({ memories: [], digest: undefined });
    expect(await s.storage.listMemoryBackups(own)).toEqual([]);
    expect(await s.all(a)).toEqual(shared);
    await s.add(own, '自己新增的');
    await s.digest(own, '后来的往事');
    expect(await s.all(a)).toEqual(shared);

    s.owner.now = 'alice';
    expect(await s.storage.leaveSharedMemory()).toEqual([]);
    expect(await s.contents(own)).toEqual(['自己新增的']);
    expect(await s.storage.previewMemoryJoin('alice')).toMatchObject({
      conversations: [{ id: own }],
    });

    await s.undo();
    expect(await s.contents(own)).toEqual(['私聊一', '合并以后私聊里新增的', '自己新增的']);
    expect((await s.all(own)).digest?.content).toBe('私聊的往事\n后来的往事');
    expect(await s.contents(a)).toEqual(['网页一']);
  });

  it('离开又加入以后恢复了一条早先删的，接连撤销两次都成：放回来的那条和第一次的原样是同一条，以原样为准', async () => {
    const s = setup();
    const [a, own] = [await s.web(), await s.chat('alice')];
    await s.add(a, '网页一');
    const [memory] = await s.add(own, '私聊一');
    const before = await s.all(own);
    await s.join();
    const about = { conversationId: a, by: 'assistant', backup: true } as const;
    await s.storage.updateMemory({ ...about, ref: memory!.ref, content: '改过', at: s.now() });
    await s.storage.deleteMemories({ ...about, refs: [memory!.ref], at: s.now() });
    s.owner.now = undefined;
    await s.storage.leaveSharedMemory();
    s.owner.now = 'alice';
    await s.join();
    const [backup] = await s.storage.listMemoryBackups(a);
    await s.storage.restoreMemoryBackup(a, backup!.id);

    expect(await s.undo()).toMatchObject({ undone: { id: 2 } });
    expect(await s.contents(own)).toEqual(['私聊一']);
    // 它改之前的留底还在合并后的那份里：再加入时，占着这个编号的就是它自己，不换编号，不然和第一次的原样对不上
    await s.join();
    expect((await s.all(own)).memories.map(({ ref }) => ref)).toContain(memory!.ref);
    expect(await s.undo()).toMatchObject({ undone: { id: 3 } });
    await s.add(own, '自己新增的');
    expect(await s.undo()).toMatchObject({ undone: { id: 1 } });
    expect((await s.all(own)).memories[0]).toEqual(before.memories[0]);
    expect(await s.contents(own)).toEqual(['私聊一', '自己新增的']);
    expect(await s.contents(a)).toEqual(['网页一']);
  });

  it('再加入时编号真的和别人的撞上、换了新的：以前存的原样里一起换，接连撤销以后还是一条', async () => {
    const s = setup(['aaaaaa', 'aaaaaa']);
    const [own, other] = [await s.chat('alice'), await s.chat('bob')];
    await s.add(own, '甲');
    await s.add(other, '乙');
    const switchTo = async (now: string | undefined) => {
      s.owner.now = now;
      await s.storage.leaveSharedMemory();
    };
    await s.join();
    await s.storage.deleteMemories({
      conversationId: own,
      refs: ['aaaaaa'],
      by: 'assistant',
      backup: true,
      at: s.now(),
    });
    await switchTo(undefined);
    await switchTo('alice');
    await s.join();
    const [backup] = await s.storage.listMemoryBackups(own);
    await s.storage.restoreMemoryBackup(own, backup!.id);
    // 甲回到自己那份里，乙先占了这个编号，甲再加入
    await s.undo();
    await switchTo('bob');
    await s.join();
    await switchTo('alice');
    await s.join();
    expect((await s.all(own)).memories.map(({ content, ref }) => [content, ref])).toEqual([
      ['甲', expect.not.stringMatching('aaaaaa')],
      ['乙', 'aaaaaa'],
    ]);
    for (let left = 3; left > 0; left--) expect(await s.undo()).toHaveProperty('undone');
    expect(await s.contents(own)).toEqual(['甲']);
    expect(await s.contents(other)).toEqual(['乙']);
  });

  it('离开以后，自己那份里又放回了合并后的那份里还有的一条（撤销删除凑巧做得到）：照样能再合并、能撤到底', async () => {
    const s = setup();
    const own = await s.chat('alice');
    const [memory] = await s.add(own, '甲');
    await s.join();
    await s.storage.updateMemory({
      conversationId: own,
      ref: memory!.ref,
      content: '甲改',
      by: 'assistant',
      backup: true,
      at: s.now(),
    });
    s.owner.now = undefined;
    await s.storage.leaveSharedMemory();
    await s.storage.putBackMemories(own, [memory!]);
    s.owner.now = 'alice';
    expect(await s.join()).toMatchObject({ existing: 1, total: 2 });
    expect(await s.undo()).toHaveProperty('undone');
    expect(await s.undo()).toHaveProperty('undone');
    expect(await s.contents(own)).toContain('甲');
  });

  it('撤销只换这一次带进来的留底：同一个私聊走了又加入，第一次带进来的仍在合并后的那份里', async () => {
    const s = setup();
    const a = await s.web();
    const own = await s.chat('alice');
    const drop = async (content: string) => {
      const [memory] = await s.add(own, content);
      await s.storage.deleteMemories({
        conversationId: own,
        refs: [memory!.ref],
        by: 'assistant',
        backup: true,
        at: s.now(),
      });
    };
    const backups = async (id: string) =>
      (await s.storage.listMemoryBackups(id)).map(({ memory }) => memory.content);
    await drop('第一次之前删的');
    const [stays] = await s.add(own, '第一次带进来的');
    await s.join();
    s.owner.now = 'bob';
    await s.storage.leaveSharedMemory();
    await drop('不在里面时删的');
    s.owner.now = 'alice';
    await s.join();
    expect(await backups(a)).toEqual(['不在里面时删的', '第一次之前删的']);
    // 第二次以后改的是第一次带进来的那条：它撤销以后还在合并后的那份里，它的留底也在
    await s.storage.updateMemory({
      conversationId: own,
      ref: stays!.ref,
      content: '改过',
      by: 'assistant',
      backup: true,
      at: s.now(),
    });

    await s.undo();
    expect(await backups(own)).toEqual(['不在里面时删的']);
    expect(await backups(a)).toEqual(['第一次带进来的', '第一次之前删的']);
    await s.undo();
    expect(await backups(own)).toEqual(['第一次带进来的', '不在里面时删的', '第一次之前删的']);
    expect(await backups(a)).toEqual([]);
  });
});

// ─── 随机操作 ─────────────────────────────────────────────────────────────

/** 固定种子的随机数（mulberry32） */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const below = (n: number) => Math.floor(next() * n);
  return { below, pick: <T>(list: readonly T[]): T | undefined => list[below(list.length)] };
}

/**
 * 模型里的一条：uid 认是不是同一条，不看编号（合并时编号可能换）。mixed 是别处动过、内容还没有变回去；mine 是还没有
 * mixed 时的最后一版，一直记着。往事不用这两项
 */
type Item = {
  uid: number;
  mine: MemoryVersion;
  mixed: boolean;
  origin: string;
  content: string;
  createdAt: string;
  updatedAt: string;
  createdBy: MemoryActor;
  updatedBy: MemoryActor;
  digest: boolean;
};
type Backup = { kind: MemoryBackup['kind']; item: Item; changedAt: string; join: number };

/**
 * 照 ADR-0042 的规矩另写的一份，最直白的做法：各份记忆是数组，合并时整份抄下来，撤销时拿抄的换回来。join 为 0 是会话
 * 自己的
 */
function createModel() {
  const own = new Map<string, Item[]>();
  const sharing = new Set<string>();
  let shared: Item[] = [];
  let backups: Backup[] = [];
  const joins: Array<{
    id: number;
    joined: Map<string, Item[]>;
    before: Set<string>;
    shared: Item[];
    owner?: string;
  }> = [];
  let joinCount = 0;
  let uids = 0;
  const copy = (items: Item[]) => items.map((item) => ({ ...item }));
  const itemsOf = (id: string) => (sharing.has(id) ? shared : own.get(id)!);
  const joinId = () => joins.at(-1)?.id ?? 0;
  const inOrder = (items: Item[], digest: boolean) =>
    items
      .filter((item) => item.digest === digest)
      .sort((x, y) => (x.createdAt < y.createdAt ? -1 : x.createdAt > y.createdAt ? 1 : 0));
  const remove = (items: Item[], item: Item) => void items.splice(items.indexOf(item), 1);
  const newest = (items: Item[]) => items.reduce((x, y) => (y.updatedAt > x.updatedAt ? y : x));
  const versionOf = ({ content, updatedAt, updatedBy }: MemoryVersion): MemoryVersion => ({
    content,
    updatedAt,
    updatedBy,
  });
  /** 换成一版；home 是在新增它的会话里写成的。会话自己的那份里都算 */
  const write = (id: string, item: Item, version: MemoryVersion, home: boolean) => {
    Object.assign(item, versionOf(version));
    item.mixed = sharing.has(id) && version.content !== item.mine.content && (item.mixed || !home);
    if (!item.mixed) item.mine = versionOf(version);
  };
  /** 放回一条删掉的，返回成没成：同一条、另一条往事还在时不成 */
  const putBack = (id: string, item: Item): boolean => {
    const items = itemsOf(id);
    if (items.some((other) => other.uid === item.uid || (item.digest && other.digest)))
      return false;
    items.push(sharing.has(id) ? { ...item } : { ...item, mine: versionOf(item), mixed: false });
    return true;
  };
  const backUp = (id: string, kind: Backup['kind'], item: Item, changedAt: string) =>
    backups.push({ kind, item: { ...item }, changedAt, join: sharing.has(id) ? joinId() : 0 });

  return {
    joins,
    create(id: string, usesShared: boolean) {
      own.set(id, []);
      if (usesShared && joins.length > 0) sharing.add(id);
    },
    ordinary: (id: string) => inOrder(itemsOf(id), false),
    digest: (id: string) => itemsOf(id).find((item) => item.digest),
    backupsOf: (id: string) =>
      backups
        .filter((backup) =>
          sharing.has(id) ? backup.join > 0 : backup.join === 0 && backup.item.origin === id,
        )
        .reverse(),
    add(id: string, content: string, at: string, by: MemoryActor, digest = false) {
      const mine = { content, updatedAt: at, updatedBy: by };
      const about = { createdAt: at, createdBy: by, digest };
      itemsOf(id).push({ uid: ++uids, origin: id, mine, mixed: false, ...mine, ...about });
    },
    update(id: string, item: Item, content: string, at: string, by: MemoryActor, backup: boolean) {
      if (backup) backUp(id, 'update', item, at);
      const home = item.origin === id && by !== 'merge';
      write(id, item, { content, updatedAt: at, updatedBy: by }, home);
    },
    putBack,
    delete(id: string, item: Item, at: string, backup: boolean) {
      if (backup) backUp(id, 'delete', item, at);
      remove(itemsOf(id), item);
    },
    clear(id: string) {
      itemsOf(id).splice(0);
    },
    /** 恢复一条留底，返回成没成 */
    restore(id: string, backup: Backup): boolean {
      if (backup.kind === 'delete') {
        if (!putBack(id, backup.item)) return false;
      } else {
        const live = itemsOf(id).find((item) => item.uid === backup.item.uid);
        if (!live) return false;
        // 在自己的会话里恢复的，要那一版里没有别处写的才算
        write(id, live, backup.item, live.origin === id && !backup.item.mixed);
      }
      backups = backups.filter((other) => other !== backup);
      return true;
    },
    leave(ids: string[]) {
      for (const id of ids) sharing.delete(id);
    },
    join(ids: string[], owner: string | undefined) {
      joins.push({
        id: ++joinCount,
        joined: new Map(ids.map((id) => [id, copy(own.get(id)!)])),
        before: new Set(sharing),
        shared: copy(shared),
        owner,
      });
      for (const id of ids) {
        for (const backup of backups) {
          if (backup.join === 0 && backup.item.origin === id) backup.join = joinCount;
        }
        shared.push(...own.get(id)!.splice(0));
        sharing.add(id);
      }
      for (const content of new Set(inOrder(shared, false).map((item) => item.content))) {
        const same = inOrder(shared, false).filter((item) => item.content === content);
        const kept = newest(same);
        for (const item of same) if (item !== kept) remove(shared, item);
      }
      const digests = inOrder(shared, true);
      if (digests.length > 1) {
        const { updatedAt, updatedBy } = newest(digests);
        const content = [...new Set(digests.map((item) => item.content))].join('\n');
        for (const item of digests.slice(1)) remove(shared, item);
        Object.assign(digests[0]!, { content, updatedAt, updatedBy });
      }
    },
    /** staysNew：合并以后建的会话，撤销以后还该不该用 */
    undo(at: string, staysNew: (id: string, owner: string | undefined) => boolean) {
      const join = joins.pop()!;
      const earlier = joins.at(-1);
      for (const id of [...sharing]) {
        const stays =
          earlier && !join.joined.has(id) && (join.before.has(id) || staysNew(id, earlier.owner));
        if (!stays) sharing.delete(id);
      }
      const known = new Set([...join.joined.values(), join.shared].flat().map((item) => item.uid));
      const added = shared.filter((item) => !known.has(item.uid));
      shared = copy(join.shared);
      // 会话自己那份里已经有原样里的同一条的，以原样为准
      for (const [id, items] of own) {
        own.set(
          id,
          items.filter((item) => !known.has(item.uid)),
        );
      }
      for (const [id, originals] of join.joined) {
        const items = copy(originals);
        const since = own.get(id)!;
        const [digest, newer] = [items, since].map((list) => list.find((item) => item.digest));
        if (digest && newer) {
          remove(since, newer);
          const { updatedAt, updatedBy } = newer;
          const content = `${digest.content}\n${newer.content}`;
          Object.assign(digest, { content, updatedAt, updatedBy });
        }
        own.set(id, [...items, ...since]);
      }
      for (const backup of backups) {
        if (backup.join !== join.id) continue;
        const { uid, origin } = backup.item;
        const kept = sharing.has(origin) || join.shared.some((item) => item.uid === uid);
        backup.join = kept ? joinId() : 0;
      }
      for (const item of added) {
        if (item.digest) {
          const to = sharing.has(item.origin) ? joinId() : 0;
          backups.push({ kind: 'delete', item: { ...item }, changedAt: at, join: to });
        } else {
          // 离开又加入过的会话里可能已经有同一条：两条都留
          const items = itemsOf(item.origin);
          const uid = items.some((other) => other.uid === item.uid) ? ++uids : item.uid;
          items.push({ ...item, uid, ...item.mine, mixed: false });
        }
      }
    },
    isShared: (id: string) => sharing.has(id),
  };
}

describe('随机操作', () => {
  /** 跑一串操作，每一步以后存储里的和模型的一样；返回各种操作做了几次 */
  async function run(seed: number, steps: number): Promise<Record<string, number>> {
    const { below, pick } = random(seed);
    const owner: { now?: string } = { now: pick(['alice', 'bob', undefined]) };
    const shares = (platform: string, chat: string | undefined, joined: string | undefined) =>
      platform === 'web' || (joined !== undefined && joined === owner.now && chat === joined);
    const storage: Storage = createMemoryStorage({
      // 编号只有 512 个，各会话之间常常撞上。面板刚删掉、还能撤销的不再发：真的编号有一千六百多万个，不会这么巧
      newRef: () => {
        for (;;) {
          const ref = below(512).toString(16).padStart(6, '0');
          if (!removed.some(({ memories }) => memories.some((one) => one.ref === ref))) return ref;
        }
      },
      sharesMemory: ({ platform, platformConversationId }, joined) =>
        shares(platform, platformConversationId, joined),
    });
    // 面板删掉的，还能撤销：存储里删掉的、模型里删掉的，次序相同。撤销合并以后，从合并后的那份里删的作废。shared 是
    // 从合并后的那份里删的：用那一份的会话都能撤销，不再用的不能
    let removed: Array<{ id: string; shared: boolean; memories: Memory[]; items: Item[] }> = [];
    const model = createModel();
    const conversations: Array<{ id: string; platform: string; chat?: string }> = [];
    const done: Record<string, number> = {};
    let minute = 0;
    const next = () => at(++minute);

    const create = async (platform: string, chat?: string) => {
      const id = await storage.createConversation({ platform, platformConversationId: chat });
      model.create(id, shares(platform, chat, model.joins.at(-1)?.owner));
      conversations.push({ id, platform, ...(chat === undefined ? {} : { chat }) });
    };
    const chats = ['alice', 'bob', '-100'];
    for (const platform of ['web', 'web', 'web']) await create(platform);
    await create('telegram', chats.splice(below(3), 1)[0]);

    // 比较时去掉编号和 uid：编号合并时可能换，模型里没有
    const plain = (memory: Memory) => {
      const {
        content,
        createdAt,
        updatedAt,
        createdBy,
        updatedBy,
        digest = false,
        origin,
      } = memory;
      const about = { content, createdAt, updatedAt, createdBy, updatedBy, digest };
      return origin === undefined ? about : { ...about, origin };
    };
    const modelPlain = (id: string, item: Item) => {
      const { content, createdAt, updatedAt, createdBy, updatedBy, digest, origin } = item;
      const about = { content, createdAt, updatedAt, createdBy, updatedBy, digest };
      return model.isShared(id) ? { ...about, origin } : about;
    };
    const check = async () => {
      for (const { id } of conversations) {
        const memories = await storage.listMemories(id);
        const digest = await storage.memoryDigest(id);
        expect(memories.map(plain)).toEqual(model.ordinary(id).map((item) => modelPlain(id, item)));
        const modelDigest = model.digest(id);
        expect(digest && plain(digest)).toEqual(modelDigest && modelPlain(id, modelDigest));
        const refs = [...memories, ...(digest ? [digest] : [])].map(({ ref }) => ref);
        expect(new Set(refs).size).toBe(refs.length);
        expect(
          (await storage.listMemoryBackups(id)).map(({ kind, changedAt, memory }) => ({
            kind,
            changedAt,
            memory: plain(memory),
          })),
        ).toEqual(
          model.backupsOf(id).map(({ kind, changedAt, item }) => ({
            kind,
            changedAt,
            memory: modelPlain(id, item),
          })),
        );
      }
    };

    for (let step = 0; step < steps; step++) {
      const { id } = pick(conversations)!;
      const shared = model.isShared(id);
      const memories = await storage.listMemories(id);
      const index = below(memories.length);
      const [target, item] = [memories[index], model.ordinary(id)[index]];
      const by: MemoryActor = pick(['assistant', 'panel'] as const)!;
      const backup = by === 'assistant';
      const time = next();
      const roll = below(100);
      let name = '没做';
      if (roll < 34) {
        name = '新增';
        // 内容只有几种，各会话之间、一个会话里都会相同
        const content = `内容 ${below(25)}`;
        await storage.addMemory({ conversationId: id, content, by, at: time });
        model.add(id, content, time, by);
      } else if (roll < 48 && target && item) {
        name = '更新';
        const content = `内容 ${below(25)}`;
        const { ref } = target;
        await storage.updateMemory({ conversationId: id, ref, content, by, backup, at: time });
        model.update(id, item, content, time, by, backup);
      } else if (roll < 60 && target && item) {
        name = '删除';
        const refs = [target.ref];
        const result = await storage.deleteMemories({
          conversationId: id,
          refs,
          by,
          backup,
          at: time,
        });
        if (!backup && 'deleted' in result) {
          removed.push({ id, shared, memories: result.deleted, items: [{ ...item }] });
        }
        model.delete(id, item, time, backup);
      } else if (roll < 62) {
        name = '清空';
        const digest = model.digest(id);
        const items = [...model.ordinary(id), ...(digest ? [digest] : [])].map((one) => ({
          ...one,
        }));
        removed.push({ id, shared, memories: await storage.clearMemories(id), items });
        model.clear(id);
      } else if (roll < 65) {
        const chosen = pick(removed.filter((one) => (one.shared ? shared : one.id === id)));
        if (chosen) {
          name = '撤销删除';
          // 面板删掉的不占着编号：后来加入的会话里可能有相同的，那时放不回来
          const digest = await storage.memoryDigest(id);
          const refs = [...memories, ...(digest ? [digest] : [])].map(({ ref }) => ref);
          const { restored } = await storage.putBackMemories(id, chosen.memories);
          const back = chosen.items.filter(
            (one, at) => !refs.includes(chosen.memories[at]!.ref) && model.putBack(id, one),
          );
          expect(restored.map(({ content }) => content)).toEqual(
            back.map(({ content }) => content),
          );
          removed = removed.filter((one) => one !== chosen);
        }
      } else if (roll < 70) {
        const list = await storage.listMemoryBackups(id);
        const chosen = below(list.length);
        const entry = model.backupsOf(id)[chosen];
        if (entry) {
          const result = await storage.restoreMemoryBackup(id, list[chosen]!.id);
          expect('restored' in result).toBe(model.restore(id, entry));
          name = 'restored' in result ? '恢复留底' : '恢复不成';
        }
      } else if (roll < 77) {
        name = '并往事';
        const digest = await storage.memoryDigest(id);
        const content = `往事 ${below(1000)}`;
        const other = memories.length > 1 ? (index + 1) % memories.length : undefined;
        const updates =
          other === undefined ? [] : [{ ref: memories[other]!.ref, content: `内容 ${below(25)}` }];
        const changed = other === undefined ? undefined : model.ordinary(id)[other];
        await storage.mergeMemories({
          conversationId: id,
          digest: content,
          updates,
          deletes: target ? [target.ref] : [],
          expected: { memories, digest },
          by: 'merge',
          at: time,
        });
        const modelDigest = model.digest(id);
        if (modelDigest) model.update(id, modelDigest, content, time, 'merge', true);
        else model.add(id, content, time, 'merge', true);
        if (changed) model.update(id, changed, updates[0]!.content, time, 'merge', true);
        if (item) model.delete(id, item, time, true);
      } else if (roll < 86) {
        const joining = conversations.filter(
          (conversation) =>
            !model.isShared(conversation.id) &&
            shares(conversation.platform, conversation.chat, owner.now),
        );
        const preview = await storage.previewMemoryJoin(owner.now);
        const joined = await storage.joinMemories({ owner: owner.now, by: 'panel', at: time });
        expect(joined?.total).toBe(preview?.total);
        if (joined) {
          expect(joined.conversations.map((conversation) => conversation.id)).toEqual(
            joining.map((conversation) => conversation.id),
          );
          model.join(
            joining.map((conversation) => conversation.id),
            owner.now,
          );
          name = joined.existing > 0 ? '再合并' : '合并';
        }
      } else if (roll < 88) {
        const result = await storage.undoMemoryJoin({ since: long, at: time });
        expect('undone' in result).toBe(model.joins.length > 0);
        if ('undone' in result) {
          removed = removed.filter((one) => !one.shared);
          model.undo(time, (other, joinedOwner) => {
            const conversation = conversations.find((entry) => entry.id === other)!;
            return shares(conversation.platform, conversation.chat, joinedOwner);
          });
          name = model.joins.length > 0 ? '撤销后还有' : '撤销';
        }
      } else if (roll < 95) {
        name = '换 owner';
        owner.now = pick(['alice', 'bob', 'alice', 'bob', undefined]);
        model.leave(await storage.leaveSharedMemory());
        for (const { id: other, platform, chat } of conversations) {
          const joinedOwner = model.joins.at(-1)?.owner;
          expect(!model.isShared(other) || shares(platform, chat, joinedOwner)).toBe(true);
        }
      } else if (conversations.length < 9) {
        name = '新建会话';
        await create(
          ...((below(2) && chats[0] ? ['telegram', chats.shift()] : ['web']) as [string]),
        );
      }
      done[name] = (done[name] ?? 0) + 1;
      await check();
    }
    storage.close();
    return done;
  }

  // 一个种子一条用例：一共要算近 3 秒，放在一条里，机器忙时会超过一条用例的时限
  const seeds = Array.from({ length: 15 }, (_, index) => index + 1);
  const runs = new Map<number, ReturnType<typeof run>>();
  /** 每个种子只跑一次，最后数各种操作时接着用 */
  const runOnce = (seed: number) => {
    const started = runs.get(seed) ?? run(seed, 200);
    runs.set(seed, started);
    return started;
  };

  it.each(seeds)(
    '合并、撤销、换 owner、新建会话和各种改动混着来，每一步都和照规矩另写的一份相同；种子 %i',
    async (seed) => {
      await runOnce(seed);
    },
  );

  it('这些种子合起来，各种情况都真的走到了', async () => {
    const total: Record<string, number> = {};
    for (const seed of seeds) {
      for (const [name, count] of Object.entries(await runOnce(seed))) {
        total[name] = (total[name] ?? 0) + count;
      }
    }
    for (const name of [
      '撤销删除',
      '恢复留底',
      '恢复不成',
      '并往事',
      '合并',
      '再合并',
      '撤销',
      '撤销后还有',
    ]) {
      expect(total[name] ?? 0, name).toBeGreaterThanOrEqual(10);
    }
  });
});
