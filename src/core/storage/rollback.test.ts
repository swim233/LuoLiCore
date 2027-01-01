import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteStorage, type Storage } from '../index.js';

// 一次写几张表、几行的操作写到一半出错：整次撤销，库里和原来一样，没有写了一半的；修好以后照常能做。
// 出错由库里的触发器造：写到那一行时 SQLite 自己报错

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** 这些操作会写的表 */
const tables = [
  'conversations',
  'messages',
  'segments',
  'memories',
  'memory_backups',
  'memory_joins',
  'memory_join_conversations',
  'memory_join_originals',
];

/**
 * 一个会话：普通记忆 a00001、a00002、a00003，往事 a00005；留底两条，1 是 a00001 更新之前的，2 是删掉的 a00004。
 * raw 是同一个库的另一个连接，看得到的都是提交了的
 */
async function seeded() {
  const dir = await mkdtemp(join(tmpdir(), 'luolicore-db-'));
  const path = join(dir, 'luoli.db');
  let refs = 0;
  const storage = openSqliteStorage(path, {
    newRef: () => `a0000${++refs}`,
    sharesMemory: ({ platform }) => platform === 'web',
  });
  const raw = new DatabaseSync(path);
  cleanups.push(async () => {
    raw.close();
    storage.close();
    await rm(dir, { recursive: true, force: true });
  });
  const c = await storage.createConversation({ platform: 'web' });
  for (const content of ['一', '二', '三', '四']) {
    await storage.addMemory({ conversationId: c, content, by: 'assistant' });
  }
  const by = 'assistant';
  await storage.updateMemory({
    conversationId: c,
    ref: 'a00001',
    content: '一改',
    by,
    backup: true,
  });
  await storage.deleteMemories({ conversationId: c, refs: ['a00004'], by, backup: true });
  await storage.mergeMemories({
    conversationId: c,
    digest: '往事',
    updates: [],
    deletes: [],
    expected: { memories: [], digest: undefined },
    by: 'merge',
  });
  const dump = () =>
    tables.map((table) =>
      raw
        .prepare(`SELECT * FROM ${table} ORDER BY rowid`)
        .all()
        .map((row) => ({ ...row })),
    );
  return { storage, c, raw, dump };
}

type Case = {
  name: string;
  /** 写到哪一行时出错（触发器的时机和条件）：都在这次操作写过别的行以后 */
  failing: string;
  /** 在这之前先做好的 */
  prepare?: (storage: Storage) => Promise<unknown>;
  act: (storage: Storage, conversationId: string) => Promise<unknown>;
};

const cases: Case[] = [
  {
    name: '合并往事（往事、留底、更新、删除）',
    failing: `DELETE ON memories WHEN OLD.ref = 'a00003'`,
    act: async (storage, c) =>
      storage.mergeMemories({
        conversationId: c,
        digest: '新的往事',
        updates: [{ ref: 'a00001', content: '一（删去了事件）' }],
        deletes: ['a00002', 'a00003'],
        expected: {
          memories: await storage.listMemories(c),
          digest: await storage.memoryDigest(c),
        },
        by: 'merge',
      }),
  },
  {
    name: '新建会话（会话和它的第一段）',
    failing: 'INSERT ON segments',
    act: (storage) =>
      storage.createConversation({ platform: 'telegram', platformConversationId: '-100' }),
  },
  {
    name: '写入一条还没有回复的事件（序号、消息和还没有回复的记录）',
    failing: 'INSERT ON unanswered_events',
    act: async (storage, c) =>
      (await storage.openConversation(c)).add(
        {
          id: 'm1',
          role: 'user',
          metadata: {
            createdAt: '2026-10-30T06:02:00.000Z',
            event: { type: 'plugin', plugin: 'books' },
          },
          parts: [{ type: 'text', text: '新书到了' }],
        },
        undefined,
        '细节',
      ),
  },
  {
    name: '更新记忆（留底和新的内容）',
    failing: 'UPDATE ON memories',
    act: (storage, c) =>
      storage.updateMemory({
        conversationId: c,
        ref: 'a00002',
        content: '二改',
        by: 'assistant',
        backup: true,
      }),
  },
  {
    name: '删除几条记忆（各自的留底和删除）',
    failing: `DELETE ON memories WHEN OLD.ref = 'a00002'`,
    act: (storage, c) =>
      storage.deleteMemories({
        conversationId: c,
        refs: ['a00001', 'a00002'],
        by: 'assistant',
        backup: true,
      }),
  },
  {
    name: '恢复被改的记忆（换回内容、去掉留底）',
    failing: 'DELETE ON memory_backups',
    act: (storage, c) => storage.restoreMemoryBackup(c, 1),
  },
  {
    name: '恢复被删的记忆（放回记忆、去掉留底）',
    failing: 'DELETE ON memory_backups',
    act: (storage, c) => storage.restoreMemoryBackup(c, 2),
  },
  {
    name: '原样放回几条记忆',
    failing: `INSERT ON memories WHEN NEW.ref = 'b00002'`,
    act: (storage, c) =>
      storage.putBackMemories(
        c,
        ['b00001', 'b00002'].map((ref) => ({
          ref,
          content: ref,
          createdAt: '2026-12-01T09:00:00.000Z',
          updatedAt: '2026-12-01T09:00:00.000Z',
          createdBy: 'assistant',
          updatedBy: 'assistant',
        })),
      ),
  },
  {
    // 第二个会话里有内容相同的、往事、留底，编号都和第一个的相同：去重、接往事、换编号都写过了，写到最后一步才出错
    name: '几个会话的记忆合并成一份',
    failing: 'UPDATE OF shared_memory ON conversations',
    prepare: secondConversation,
    act: (storage) => storage.joinMemories({ owner: undefined, by: 'panel' }),
  },
  {
    name: '撤销几个会话的记忆合并',
    failing: 'UPDATE OF undone_at ON memory_joins',
    prepare: async (storage) => {
      const second = await secondConversation(storage);
      await storage.joinMemories({ owner: undefined, by: 'panel' });
      await storage.addMemory({ conversationId: second, content: '合并以后的', by: 'panel' });
      await storage.clearMemories(second);
    },
    act: (storage) => storage.undoMemoryJoin({ since: '2026-01-01T00:00:00.000Z' }),
  },
  {
    // 最后一步才记做完：记不下来时，写过的往事、更新、删除也都不算
    name: '合并以后的整理（往事、留底、更新、删除、记做完）',
    failing: 'UPDATE OF tidied_at ON memory_joins',
    prepare: (storage) => storage.joinMemories({ owner: undefined, by: 'panel' }),
    act: async (storage, c) =>
      storage.mergeMemories({
        conversationId: c,
        digest: '合成一段的往事',
        updates: [{ ref: 'a00001', content: '一和二' }],
        deletes: ['a00002'],
        expected: {
          memories: await storage.listMemories(c),
          digest: await storage.memoryDigest(c),
        },
        by: 'merge',
        tidy: 1,
      }),
  },
];

async function secondConversation(storage: Storage): Promise<string> {
  const id = await storage.createConversation({ platform: 'web' });
  const at = '2026-12-01T09:00:00.000Z';
  const by = 'assistant';
  const about = { createdAt: at, updatedAt: at, createdBy: by, updatedBy: by } as const;
  await storage.putBackMemories(id, [
    { ...about, ref: 'a00001', content: '五' },
    { ...about, ref: 'a00002', content: '二' },
    { ...about, ref: 'a00005', content: '另一段往事', digest: true },
  ]);
  await storage.deleteMemories({ conversationId: id, refs: ['a00001'], by, backup: true });
  return id;
}

describe('写到一半出错', () => {
  it.each(cases)('$name：整次撤销，修好以后照常做成', async ({ failing, prepare, act }) => {
    const { storage, c, raw, dump } = await seeded();
    await prepare?.(storage);
    const before = dump();
    raw.exec(`CREATE TRIGGER broken BEFORE ${failing} BEGIN SELECT RAISE(ABORT, '写不进去'); END`);

    await expect(act(storage, c)).rejects.toThrow('写不进去');
    expect(dump()).toEqual(before);

    raw.exec('DROP TRIGGER broken');
    await act(storage, c);
    expect(dump()).not.toEqual(before);
  });
});
