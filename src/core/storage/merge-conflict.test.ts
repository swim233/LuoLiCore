import { describe, expect, it } from 'vitest';
import { createMemoryStorage } from '../index.js';

// 合并往事写之前的核对（请求模型的那几分钟里，面板和她自己都可能动了记忆）：只看这次要动的几条。
// 要更新的被改过、往事变了算冲突，在 src/server/memories/merge.test.ts

describe('合并往事的冲突核对', () => {
  it('不动的那条期间被改过：不算冲突，照常写完，改过的内容还在', async () => {
    const storage = createMemoryStorage();
    const c = await storage.createConversation({ platform: 'web' });
    for (const content of ['一', '二', '三']) {
      await storage.addMemory({ conversationId: c, content, by: 'assistant' });
    }
    const memories = await storage.listMemories(c);
    const refOf = (content: string) => memories.find((item) => item.content === content)!.ref;
    // 拿到快照以后，面板改了「三」；再照快照合并：写一条往事，更新「一」，删掉「二」，不动「三」
    await storage.updateMemory({
      conversationId: c,
      ref: refOf('三'),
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
    expect(result).toMatchObject({ merged: { digest: { content: '往事' } } });
    expect((await storage.listMemories(c)).map((item) => item.content)).toEqual([
      '一改',
      '面板改的',
    ]);
    expect((await storage.memoryDigest(c))?.content).toBe('往事');
    expect(await storage.listMemoryBackups(c)).toHaveLength(2);
  });
});
