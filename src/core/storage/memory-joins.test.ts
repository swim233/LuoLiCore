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
    it('在别处改了，自己又改回来', async () => {
      // owner 错填成 alice：网页会话和他的私聊用同一份，合并以后在他的私聊里新增了一条
      const s = setup();
      const [web, chat] = [await s.web(), await s.chat('alice')];
      await s.join();
      const [memory] = await s.add(chat, '养了一只猫');
      const { ref, createdAt, createdBy } = memory!;
      const write = async (conversationId: string, content: string) => {
        const change = { conversationId, ref, content, by: 'assistant', at: s.now() } as const;
        return (await s.storage.updateMemory({ ...change, backup: true }))!;
      };
      await write(web, '养了一只猫；银行卡后四位 1234');
      const { content, updatedAt, updatedBy } = await write(chat, '养了一只猫');
      await s.undo();
      expect(await s.all(chat)).toEqual({
        memories: [{ ref, createdAt, createdBy, content, updatedAt, updatedBy }],
        digest: undefined,
      });
      expect(await s.contents(web)).toEqual([]);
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
      by: 'assistant',
      backup: true,
    });

    expect(await s.undo()).toMatchObject({ undone: { id: 2 } });
    for (const id of [a, b, c]) {
      expect(await s.all(id)).toEqual({
        memories: [...second.memories, later],
        digest: second.digest,
      });
    }
    // 这期间删掉的那条是第一次就在里面的：留底留在两个网页会话的那份里，不归私聊
    const deleted = { kind: 'delete', memory: { content: second.memories[0]!.content } };
    expect(await s.storage.listMemoryBackups(b)).toMatchObject([deleted]);
    expect(await s.storage.listMemoryBackups(own)).toEqual([]);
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
/** shared 是合并后的那份的留底，不是的是会话自己的 */
type Backup = { kind: MemoryBackup['kind']; item: Item; changedAt: string; shared: boolean };

/** 照 ADR-0042 的规矩另写的一份，最直白的做法：各份记忆是数组，合并时整份抄下来，撤销时拿抄的换回来 */
function createModel() {
  const own = new Map<string, Item[]>();
  const sharing = new Set<string>();
  let shared: Item[] = [];
  let backups: Backup[] = [];
  /** 合并时各会话抄下来的，没有合并时没有 */
  let originals: Map<string, Item[]> | undefined;
  let uids = 0;
  const copy = (items: Item[]) => items.map((item) => ({ ...item }));
  const itemsOf = (id: string) => (sharing.has(id) ? shared : own.get(id)!);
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
    backups.push({ kind, item: { ...item }, changedAt, shared: sharing.has(id) });

  return {
    isJoined: () => originals !== undefined,
    create(id: string, usesShared: boolean) {
      own.set(id, []);
      if (usesShared && originals) sharing.add(id);
    },
    ordinary: (id: string) => inOrder(itemsOf(id), false),
    digest: (id: string) => itemsOf(id).find((item) => item.digest),
    backupsOf: (id: string) =>
      backups
        .filter((backup) =>
          sharing.has(id) ? backup.shared : !backup.shared && backup.item.origin === id,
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
    join(ids: string[]) {
      originals = new Map(ids.map((id) => [id, copy(own.get(id)!)]));
      for (const id of ids) {
        for (const backup of backups) if (backup.item.origin === id) backup.shared = true;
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
    undo(at: string) {
      const known = new Set([...originals!.values()].flat().map((item) => item.uid));
      const added = shared.filter((item) => !known.has(item.uid));
      shared = [];
      sharing.clear();
      for (const [id, items] of originals!) own.set(id, items);
      originals = undefined;
      for (const backup of backups) backup.shared = false;
      for (const item of added) {
        if (item.digest) backUp(item.origin, 'delete', item, at);
        else own.get(item.origin)!.push({ ...item, ...item.mine, mixed: false });
      }
    },
    isShared: (id: string) => sharing.has(id),
  };
}

describe('随机操作', () => {
  // 这三个种子合起来，撤销删除、恢复留底（成的和不成的）、合并、撤销都走得到
  it.each([1, 2, 4])(
    '合并、撤销、新建会话和各种改动混着来，每一步都和照规矩另写的一份相同；种子 %i',
    async (seed) => {
      const { below, pick } = random(seed);
      const owner = 'alice';
      const storage: Storage = createMemoryStorage({
        // 编号只有 512 个，各会话之间常常撞上。面板刚删掉、还能撤销的不再发：真的编号有一千六百多万个，不会这么巧
        newRef: () => {
          for (;;) {
            const ref = below(512).toString(16).padStart(6, '0');
            if (!removed.some(({ memories }) => memories.some((one) => one.ref === ref)))
              return ref;
          }
        },
        sharesMemory: ({ platform, platformConversationId }, joined) =>
          platform === 'web' || (joined !== undefined && platformConversationId === joined),
      });
      // 面板删掉的，还能撤销：存储里删掉的、模型里删掉的，次序相同。shared 是从合并后的那份里删的：用那一份的会话都能
      // 撤销，撤销合并以后作废
      let removed: Array<{ id: string; shared: boolean; memories: Memory[]; items: Item[] }> = [];
      const model = createModel();
      /** shares 是合并以后该用合并后的那份 */
      const conversations: Array<{ id: string; shares: boolean }> = [];
      let minute = 0;
      const next = () => at(++minute);

      const create = async (platform: string, chat?: string) => {
        const id = await storage.createConversation({ platform, platformConversationId: chat });
        const shares = platform === 'web' || chat === owner;
        model.create(id, shares);
        conversations.push({ id, shares });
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
          expect(memories.map(plain)).toEqual(
            model.ordinary(id).map((item) => modelPlain(id, item)),
          );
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

      for (let step = 0; step < 200; step++) {
        const { id } = pick(conversations)!;
        const shared = model.isShared(id);
        const memories = await storage.listMemories(id);
        const index = below(memories.length);
        const [target, item] = [memories[index], model.ordinary(id)[index]];
        const by: MemoryActor = pick(['assistant', 'panel'] as const)!;
        const backup = by === 'assistant';
        const time = next();
        const roll = below(100);
        if (roll < 34) {
          // 内容只有几种，各会话之间、一个会话里都会相同
          const content = `内容 ${below(25)}`;
          await storage.addMemory({ conversationId: id, content, by, at: time });
          model.add(id, content, time, by);
        } else if (roll < 48 && target && item) {
          const content = `内容 ${below(25)}`;
          const { ref } = target;
          await storage.updateMemory({ conversationId: id, ref, content, by, backup, at: time });
          model.update(id, item, content, time, by, backup);
        } else if (roll < 60 && target && item) {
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
          const digest = model.digest(id);
          const items = [...model.ordinary(id), ...(digest ? [digest] : [])].map((one) => ({
            ...one,
          }));
          removed.push({ id, shared, memories: await storage.clearMemories(id), items });
          model.clear(id);
        } else if (roll < 65) {
          const chosen = pick(removed.filter((one) => (one.shared ? shared : one.id === id)));
          if (chosen) {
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
          }
        } else if (roll < 77) {
          const digest = await storage.memoryDigest(id);
          const content = `往事 ${below(1000)}`;
          const other = memories.length > 1 ? (index + 1) % memories.length : undefined;
          const updates =
            other === undefined
              ? []
              : [{ ref: memories[other]!.ref, content: `内容 ${below(25)}` }];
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
          const joining = model.isJoined()
            ? []
            : conversations.filter(({ shares }) => shares).map((conversation) => conversation.id);
          const preview = await storage.previewMemoryJoin(owner);
          const joined = await storage.joinMemories({ owner, by: 'panel', at: time });
          expect(joined?.total).toBe(preview?.total);
          expect((joined?.conversations ?? []).map((conversation) => conversation.id)).toEqual(
            joining,
          );
          if (joined) model.join(joining);
        } else if (roll < 90) {
          const result = await storage.undoMemoryJoin({ since: long, at: time });
          expect('undone' in result).toBe(model.isJoined());
          if ('undone' in result) {
            removed = removed.filter((one) => !one.shared);
            model.undo(time);
          }
        } else if (conversations.length < 9) {
          await create(
            ...((below(2) && chats[0] ? ['telegram', chats.shift()] : ['web']) as [string]),
          );
        }
        await check();
      }
      storage.close();
    },
  );
});
