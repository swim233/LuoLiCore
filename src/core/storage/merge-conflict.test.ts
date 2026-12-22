import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryStorage, openSqliteStorage, type Storage } from '../index.js';

// 合并记忆写之前的核对（请求模型的那几分钟里，面板和她自己都可能动了记忆）：只看这次要动的几条。
// 要更新的被改过、要删的已经没了、往事变了，在 storage.test.ts「往事与合并」

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function openSqlite(): Promise<Storage> {
  const dir = await mkdtemp(join(tmpdir(), 'luolicore-db-'));
  const storage = openSqliteStorage(join(dir, 'luoli.db'));
  cleanups.push(async () => {
    storage.close();
    await rm(dir, { recursive: true, force: true });
  });
  return storage;
}

describe.each([
  ['内存', async () => createMemoryStorage()],
  ['SQLite', openSqlite],
])('%s存储：合并记忆的冲突核对', (_name, open) => {
  /**
   * 三条记忆（一、二、三）。拿到快照以后，面板把 changed 那条改成「面板改的」，再照快照合并：写一条往事，更新「一」，
   * 删掉「二」，不动「三」
   */
  async function mergeAfterChange(changed: '二' | '三') {
    const storage = await open();
    const c = await storage.createConversation({ platform: 'web' });
    for (const content of ['一', '二', '三']) {
      await storage.addMemory({ conversationId: c, content, by: 'assistant' });
    }
    const memories = await storage.listMemories(c);
    const refOf = (content: string) => memories.find((item) => item.content === content)!.ref;
    await storage.updateMemory({
      conversationId: c,
      ref: refOf(changed),
      content: '面板改的',
      by: 'panel',
    });
    const result = await storage.mergeMemories({
      conversationId: c,
      digest: '往事',
      updates: [{ ref: refOf('一'), content: '一改' }],
      deletes: [refOf('二')],
      expected: { memories, digest: undefined },
      by: 'merge',
    });
    return {
      result,
      contents: (await storage.listMemories(c)).map((item) => item.content),
      digest: (await storage.memoryDigest(c))?.content,
      backups: (await storage.listMemoryBackups(c)).length,
    };
  }

  it('要删的那条期间被改过：算冲突，整次不写，改过的内容还在', async () => {
    expect(await mergeAfterChange('二')).toEqual({
      result: { conflict: true },
      contents: ['一', '面板改的', '三'],
      digest: undefined,
      backups: 0,
    });
  });

  it('不动的那条期间被改过：不算冲突，照常写完，改过的内容还在', async () => {
    expect(await mergeAfterChange('三')).toMatchObject({
      result: { merged: { digest: { content: '往事' } } },
      contents: ['一改', '面板改的'],
      digest: '往事',
      backups: 2,
    });
  });
});
