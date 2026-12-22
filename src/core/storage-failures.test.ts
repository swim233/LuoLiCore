import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSqliteStorage, type Conversation } from './index.js';
import { advance, logsOf, promptOf } from './test-kit.js';
import { alice, opened, setupConversation, type Turn } from './test-segments.js';

// 库出过一次错以后，会话照常：只影响出错的那一下，不会从此一直回不了、写不进。错都由真的 SQLite 报：
// 另一个连接往库里放触发器、把表改名，再改回来

// 只假冒 Date，计时器照常走
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-30T06:02:00.000Z') });
});
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  try {
    for (const conversation of opened.splice(0)) await conversation.close();
  } finally {
    // 关会话抛错时照样清理，不留下临时目录
    for (const cleanup of cleanups.splice(0)) await cleanup();
    vi.useRealTimers();
  }
});

/** 在临时的库上建一个会话；raw 是同一个库的另一个连接 */
async function setup(...turns: Turn[]) {
  const dir = await mkdtemp(join(tmpdir(), 'luolicore-db-'));
  const path = join(dir, 'luoli.db');
  const storage = openSqliteStorage(path);
  const raw = new DatabaseSync(path);
  cleanups.push(async () => {
    raw.close();
    storage.close();
    await rm(dir, { recursive: true, force: true });
  });
  const id = await storage.createConversation({ platform: 'web' });
  return {
    raw,
    ...setupConversation({
      turns,
      segments: { idleMs: 30 * 60_000 },
      store: await storage.openConversation(id),
    }),
  };
}

/** 历史里的消息：谁、说了什么 */
const historyOf = async (conversation: Conversation) =>
  (await conversation.messages()).map((message) => [
    message.role,
    message.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''),
  ]);

describe('库出过一次错以后', () => {
  it('回复写不进库：只丢这一条，会话不会一直算作回复中；下一条照常回、看得到之前的消息', async () => {
    const { raw, conversation, model, round } = await setup('写不进去的', '在的');
    raw.exec(`CREATE TRIGGER broken BEFORE INSERT ON messages WHEN NEW.role = 'assistant'
      BEGIN SELECT RAISE(ABORT, '写不进去'); END`);
    // 读流的一方怎么得知，不在这里管
    await round('早').catch(() => {});
    expect(await historyOf(conversation)).toEqual([['user', '早']]);

    raw.exec('DROP TRIGGER broken');
    await round('在吗');

    expect(await historyOf(conversation)).toEqual([
      ['user', '早'],
      ['user', '在吗'],
      ['assistant', '在的'],
    ]);
    expect(
      promptOf(model, 1)
        .filter((message) => message.role === 'user')
        .map(({ text }) => text.split('\n')[1]),
    ).toEqual(['早', '在吗']);
  });

  it('空闲检查读不了库：正在写的这条、之后的消息都照常写得进去', async () => {
    const { raw, conversation, entries, round } = await setup('早呀');
    await round('早');
    // 够久了，写下一条之前要检查：读当前段时出错
    advance(31 * 60_000);
    raw.exec('ALTER TABLE segments RENAME TO segments_away');
    await conversation.append({ author: alice, text: '在吗' });
    expect(logsOf(entries, 'summary.failed')).toHaveLength(1);

    raw.exec('ALTER TABLE segments_away RENAME TO segments');
    await conversation.append({ author: alice, text: '还在吗' });

    expect(await historyOf(conversation)).toEqual([
      ['user', '早'],
      ['assistant', '早呀'],
      ['user', '在吗'],
      ['user', '还在吗'],
    ]);
  });

  it('空闲检查连最后一条消息都读不了：这次写不进去，库好了以后照常写得进去', async () => {
    const { raw, conversation, round } = await setup('早呀');
    await round('早');
    raw.exec('ALTER TABLE messages RENAME TO messages_away');
    await expect(conversation.append({ author: alice, text: '在吗' })).rejects.toThrow(
      'no such table',
    );

    raw.exec('ALTER TABLE messages_away RENAME TO messages');
    await conversation.append({ author: alice, text: '还在吗' });

    expect(await historyOf(conversation)).toEqual([
      ['user', '早'],
      ['assistant', '早呀'],
      ['user', '还在吗'],
    ]);
  });
});
