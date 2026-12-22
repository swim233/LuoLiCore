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
const tables = ['conversations', 'segments', 'memories', 'memory_backups'];

/**
 * 一个会话：普通记忆 a00001、a00002、a00003，往事 a00005；留底两条，1 是 a00001 更新之前的，2 是删掉的 a00004。
 * raw 是同一个库的另一个连接，看得到的都是提交了的
 */
async function seeded() {
  const dir = await mkdtemp(join(tmpdir(), 'luolicore-db-'));
  const path = join(dir, 'luoli.db');
  let refs = 0;
  const storage = openSqliteStorage(path, { newRef: () => `a0000${++refs}` });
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
  act: (storage: Storage, conversationId: string) => Promise<unknown>;
};

const cases: Case[] = [
  {
    name: '合并记忆（往事、留底、更新、删除）',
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
];

describe('写到一半出错', () => {
  it.each(cases)('$name：整次撤销，修好以后照常做成', async ({ failing, act }) => {
    const { storage, c, raw, dump } = await seeded();
    const before = dump();
    raw.exec(`CREATE TRIGGER broken BEFORE ${failing} BEGIN SELECT RAISE(ABORT, '写不进去'); END`);

    await expect(act(storage, c)).rejects.toThrow('写不进去');
    expect(dump()).toEqual(before);

    raw.exec('DROP TRIGGER broken');
    await act(storage, c);
    expect(dump()).not.toEqual(before);
  });
});
