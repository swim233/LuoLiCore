import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  openSqliteStorage,
  type ConversationStore,
  type Message,
  type MessageMetadata,
  type Storage,
} from '../../core/index.js';
import { observeStorage } from '../observed-storage.js';
import { recordingLogger, type LogEntry } from '../test-kit.js';
import { createHistoryIndex, openHistoryIndex, type HistoryIndex } from './indexer.js';
import { openSearchDb, type SearchDb } from './search-db.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-history-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

type Setup = {
  dir: string;
  storage: Storage;
  observed: Storage;
  db: SearchDb;
  index: HistoryIndex;
  entries: LogEntry[];
};

/** 临时目录里的真核心存储和真 search.db；包过的存储的通知交给索引。wrapDb 包一层索引用的 search.db，造出错用 */
function setup({
  dir = tempDir(),
  storage = openSqliteStorage(join(dir, 'luoli.db')),
  wrap = (inner: Storage) => inner,
  wrapDb = (inner: SearchDb) => inner,
}: {
  dir?: string;
  storage?: Storage;
  wrap?: (storage: Storage) => Storage;
  wrapDb?: (db: SearchDb) => SearchDb;
} = {}): Setup {
  const { logger, entries } = recordingLogger();
  const db = openSearchDb(join(dir, 'search.db'));
  const index = createHistoryIndex({ db: wrapDb(db), storage: wrap(storage), logger });
  const observed = observeStorage(storage, (change) => index.onChange(change));
  cleanups.push(() => {
    index.close();
    storage.close();
  });
  return { dir, storage, observed, db, index, entries };
}

let ids = 0;
function message(
  role: Message['role'],
  text: string,
  metadata: Partial<MessageMetadata> = {},
  id = `m${++ids}`,
): Message {
  return {
    id,
    role,
    parts: text === '' ? [] : [{ type: 'text', text }],
    metadata: { createdAt: '2026-12-03T13:02:00.000Z', ...metadata },
  };
}
const said = (name: string, text: string, id?: string) =>
  message('user', text, { author: { id: name, name } }, id);

async function conversation(
  storage: Storage,
  messages: Message[] = [],
): Promise<{ id: string; store: ConversationStore }> {
  const id = await storage.createConversation({
    platform: 'telegram',
    platformConversationId: `-${++ids}`,
  });
  const store = await storage.openConversation(id);
  for (const m of messages) await store.add(m);
  return { id, store };
}

const texts = (db: SearchDb, conversationId: string) =>
  db
    .rows(conversationId, { from: 0 }, 'desc')
    .map((row) => [row.seq, row.text])
    .reverse();
/** 文字里出现某个词的行的序号，最新的在前，最多 limit 条 */
const found = (db: SearchDb, conversationId: string, word: string, limit: number) =>
  db.search(conversationId, [word], {}, limit).map(({ row }) => row.seq);
const reconciled = (entries: LogEntry[]) =>
  entries.filter((e) => e.msg === 'search.reconciled').map((e) => e.fields);

describe('检索历史消息的索引：同步', () => {
  it('写入、编辑经包过的存储以后表跟着变；编辑成空的删掉那一行；不进表的不写', async () => {
    const { observed, db, index } = setup();
    const { id } = await conversation(observed);
    const store = await observed.openConversation(id);
    const first = said('小明', '周六去爬山吗');
    await store.add(first);
    await store.add(message('assistant', ''));
    await store.add(message('assistant', '去哪座？'));
    await index.settled();
    expect(texts(db, id)).toEqual([
      [1, '周六去爬山吗'],
      [3, '去哪座？'],
    ]);
    expect(db.row(id, 1)?.author).toEqual({ name: '小明', uid: '小明' });

    await store.update(first.id, (stored) => ({
      ...stored,
      parts: [{ type: 'text', text: '周日去香山吗' }],
    }));
    await index.settled();
    expect(found(db, id, '香山', 5)).toEqual([1]);
    expect(found(db, id, '爬山', 5)).toEqual([]);

    await store.update(first.id, (stored) => ({
      ...stored,
      parts: [{ type: 'text', text: '   ' }],
    }));
    await index.settled();
    expect(texts(db, id)).toEqual([[3, '去哪座？']]);
    expect(db.indexed(id)).toBe(1);
    db.check();
  });

  it('移出上下文的删掉；补记发出的消息 id 不重写那一行', async () => {
    let writes = 0;
    const { observed, db, index } = setup({
      wrapDb: (inner) => ({
        ...inner,
        put(row) {
          writes++;
          inner.put(row);
        },
      }),
    });
    const { id } = await conversation(observed);
    const store = await observed.openConversation(id);
    const question = said('小明', '周六去爬山吗');
    const answer = message('assistant', '去哪座？');
    await store.add(question);
    await store.add(answer);
    await index.settled();
    expect(writes).toBe(2);

    const sentMessageIds = ['31', '32'];
    await store.update(answer.id, (stored) => ({
      ...stored,
      metadata: { ...stored.metadata!, sentMessageIds },
    }));
    await index.settled();
    expect(writes).toBe(2);
    expect(texts(db, id)).toHaveLength(2);

    const dismissed = { at: '2026-12-03T14:00:00.000Z', by: { name: '小明' } };
    await store.update(question.id, (stored) => ({
      ...stored,
      metadata: { ...stored.metadata!, dismissed },
    }));
    await index.settled();
    expect(texts(db, id)).toEqual([[2, '去哪座？']]);
    // 助手的回复也一样
    await store.update(answer.id, (stored) => ({
      ...stored,
      metadata: { ...stored.metadata!, dismissed },
    }));
    await index.settled();
    expect(texts(db, id)).toEqual([]);
    // 没经过通知的，启动时的对账删掉
    const quiet = setup({ storage: observed, dir: tempDir() });
    quiet.db.put({ conversationId: id, messageId: question.id, seq: 1, kind: 'user', text: '旧' });
    await quiet.index.reconcile();
    expect(texts(quiet.db, id)).toEqual([]);
  });

  it('索引出错不影响写入：记一行 warn（会话、消息 id、错误），不重试', async () => {
    const dir = tempDir();
    const { logger, entries } = recordingLogger();
    const storage = openSqliteStorage(join(dir, 'luoli.db'));
    const db = openSearchDb(join(dir, 'search.db'));
    const broken: SearchDb = {
      ...db,
      put: () => {
        throw new Error('写不进去');
      },
    };
    const index = createHistoryIndex({ db: broken, storage, logger });
    cleanups.push(() => {
      index.close();
      storage.close();
    });
    const observed = observeStorage(storage, (change) => index.onChange(change));
    const { id } = await conversation(observed);
    const store = await observed.openConversation(id);
    const m = said('小明', '你好', 'broken-1');
    await expect(store.add(m)).resolves.toBeUndefined();
    await index.settled();
    expect(await store.get('broken-1')).toEqual(m);
    expect(entries).toEqual([
      {
        level: 'warn',
        msg: 'search.sync_failed',
        fields: { conversationId: id, messageId: 'broken-1', error: '写不进去' },
      },
    ]);
  });
});

describe('检索历史消息的索引：启动时对账', () => {
  it('缺的补上、改了的改掉；结束时记一行', async () => {
    const { storage, db, index, entries } = setup();
    const a = await conversation(storage, [
      said('小明', '一'),
      said('小红', '二'),
      message('assistant', '三'),
      message('user', '任务触发了', { event: { type: 'task', taskId: 1 } }),
      said('小明', '五'),
    ]);
    // 中间预留了没写入的序号
    await a.store.reserve();
    await a.store.add(said('小红', '七'));
    const b = await conversation(storage, [said('阿杰', '在吗')]);

    // 表里只有一行，是旧的
    db.put({ conversationId: a.id, messageId: 'old', seq: 2, kind: 'user', text: '旧的二' });

    await index.reconcile();
    expect(texts(db, a.id)).toEqual([
      [1, '一'],
      [2, '二'],
      [3, '三'],
      [4, '任务触发了'],
      [5, '五'],
      [7, '七'],
    ]);
    expect(db.row(a.id, 4)?.event).toEqual({ type: 'task' });
    expect(texts(db, b.id)).toEqual([[1, '在吗']]);
    expect(db.conversations().sort()).toEqual([a.id, b.id].sort());
    db.check();
    expect(reconciled(entries)).toEqual([
      { conversations: 2, messages: 7, added: 6, updated: 1, deleted: 0, ms: expect.any(Number) },
    ]);
  });

  it('分很多批：一个会话几千条，全部补上', async () => {
    const { storage, db, index } = setup();
    const c = await conversation(storage);
    for (let i = 1; i <= 3000; i++)
      await c.store.add(said(`u${i % 7}`, `第 ${i} 条，女朋友 GitHub ${i}`));
    await index.reconcile();
    expect(db.indexed(c.id)).toBe(3000);
    expect(found(db, c.id, '女朋友', 3)).toEqual([3000, 2999, 2998]);
    db.check();
  });

  it('打不开的文件（不是 SQLite 文件）抛错说明原因、记一行 error，文件不动；存储照常读写', async () => {
    const dir = tempDir();
    const storage = openSqliteStorage(join(dir, 'luoli.db'));
    cleanups.push(() => storage.close());
    const path = join(dir, 'search.db');
    writeFileSync(path, 'not sqlite '.repeat(200));
    const before = readFileSync(path);

    const { logger, entries } = recordingLogger();
    expect(() => openHistoryIndex({ path, storage, logger })).toThrow(
      `无法打开检索数据库（${path}）：`,
    );
    expect(entries).toEqual([
      { level: 'error', msg: 'search.open_failed', fields: { path, error: expect.any(String) } },
    ]);
    expect(readFileSync(path)).toEqual(before);
    // 没有索引时存储照常（核心服务里只是不把通知交给它）
    const c = await conversation(storage, [said('小明', '照常')]);
    expect((await c.store.list()).length).toBe(1);
  });
});

describe('检索历史消息的索引：对账和同步交错', () => {
  /** 包一层存储：对账读某个会话的第一批时，读完以后先做 during（这时通知已经发出），再把读到的交回去 */
  function interleave(conversationOf: () => string, during: () => Promise<void>) {
    return (inner: Storage): Storage => ({
      ...inner,
      async openConversation(id) {
        const store = await inner.openConversation(id);
        if (id !== conversationOf()) return store;
        let done = false;
        return {
          ...store,
          async page(options) {
            const page = await store.page(options);
            if (!done) {
              done = true;
              await during();
            }
            return page;
          },
        };
      },
    });
  }

  it('对账读出一批以后、写回之前其中一条被编辑、同步先写了：最后是编辑后的样子', async () => {
    const dir = tempDir();
    const storage = openSqliteStorage(join(dir, 'luoli.db'));
    const m = said('小明', '旧的');
    const c = await conversation(storage, [m, said('小红', '别的')]);
    const s = setup({
      dir,
      storage,
      wrap: interleave(
        () => c.id,
        async () => {
          const store = await s.observed.openConversation(c.id);
          await store.update(m.id, (stored) => ({
            ...stored,
            parts: [{ type: 'text', text: '新的' }],
          }));
          await store.add(said('阿杰', '对账期间的新消息'));
          await s.index.settled();
        },
      ),
    });
    await s.index.reconcile();
    await s.index.settled();
    expect(texts(s.db, c.id)).toEqual([
      [1, '新的'],
      [2, '别的'],
      [3, '对账期间的新消息'],
    ]);
    s.db.check();
  });
});
