import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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
import { openSearchDb, schemaVersion, type SearchDb } from './search-db.js';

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

  it('同一条连着几次通知：按收到的先后做，每次读存储此刻的样子，最后是最后的样子', async () => {
    const { observed, db, index } = setup();
    const { id } = await conversation(observed);
    const store = await observed.openConversation(id);
    const m = said('小红', '第一版');
    await store.add(m);
    for (const version of ['第二版', '', '第四版', '第五版']) {
      await store.update(m.id, (stored) => ({
        ...stored,
        parts: version ? [{ type: 'text', text: version }] : [],
      }));
    }
    await index.settled();
    expect(texts(db, id)).toEqual([[1, '第五版']]);
    db.check();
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
  it('缺的补上、改了的改掉、多余的删掉（不存在的序号、最新之后、最早之前、整个会话没了）；结束时记一行', async () => {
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

    // 表里的样子：一部分是旧的，几行是多余的
    db.put({ conversationId: a.id, messageId: 'old', seq: 2, kind: 'user', text: '旧的二' });
    db.put({ conversationId: a.id, messageId: 'x', seq: 6, kind: 'user', text: '预留的序号' });
    db.put({ conversationId: a.id, messageId: 'y', seq: 99, kind: 'user', text: '最新之后' });
    db.put({ conversationId: a.id, messageId: 'z', seq: 0, kind: 'user', text: '最早之前' });
    db.put({ conversationId: 'gone', messageId: 'g', seq: 1, kind: 'user', text: '没了的会话' });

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
      { conversations: 2, messages: 7, added: 6, updated: 1, deleted: 4, ms: expect.any(Number) },
    ]);
  });

  it('什么都没变时不写；已经不该进表的（编辑成空的）删掉', async () => {
    const { storage, db, index, entries } = setup();
    const m = said('小明', '要被清空的');
    const c = await conversation(storage, [m, said('小红', '留着')]);
    await index.reconcile();
    await index.reconcile();
    expect(reconciled(entries)[1]).toMatchObject({ messages: 2, added: 0, updated: 0, deleted: 0 });

    // 直接改存储（不经通知）：下次对账删掉
    await c.store.update(m.id, (stored) => ({ ...stored, parts: [] }));
    await index.reconcile();
    expect(reconciled(entries)[2]).toMatchObject({ added: 0, updated: 0, deleted: 1 });
    expect(texts(db, c.id)).toEqual([[2, '留着']]);
    db.check();
  });

  it('写第一批时出错一次：之后的消息照常同步，两个会话互相搜不到；下次对账补全', async () => {
    let failing = true;
    const { observed, storage, db, index, entries } = setup({
      wrapDb: (inner) => ({
        ...inner,
        // 这一批的第一条写进去了，第二条出错：整批回滚
        put(row) {
          if (failing && row.seq === 2) {
            failing = false;
            throw new Error('disk I/O error');
          }
          inner.put(row);
        },
      }),
    });
    const a = await conversation(storage, [said('小明', '甲群的火锅'), said('小红', '甲群的烧烤')]);
    await index.reconcile();
    expect(entries).toEqual([
      {
        level: 'warn',
        msg: 'search.reconcile_failed',
        fields: { error: 'disk I/O error', ms: expect.any(Number) },
      },
    ]);
    expect(db.indexed()).toBe(0);

    // 甲、乙各来新消息，第 3 条的序号相同
    await (await observed.openConversation(a.id)).add(said('小明', '甲群的爬山'));
    const b = await conversation(observed, [
      said('阿杰', '乙群的地铁'),
      said('阿杰', '乙群的番剧'),
      said('阿杰', '乙群的爬山'),
    ]);
    await index.settled();
    const inA = [[3, '甲群的爬山']];
    const inB = [
      [1, '乙群的地铁'],
      [2, '乙群的番剧'],
      [3, '乙群的爬山'],
    ];
    expect(texts(db, a.id)).toEqual(inA);
    expect(texts(db, b.id)).toEqual(inB);
    expect(found(db, b.id, '甲群', 5)).toEqual([]);
    expect(found(db, a.id, '乙群', 5)).toEqual([]);

    await index.reconcile();
    expect(reconciled(entries)).toMatchObject([{ added: 2, updated: 0, deleted: 0 }]);
    expect(texts(db, a.id)).toEqual([[1, '甲群的火锅'], [2, '甲群的烧烤'], ...inA]);
    expect(texts(db, b.id)).toEqual(inB);
    db.check();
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

  it('删掉 search.db，下次启动从零建起；表结构版本不对时清掉重建', async () => {
    const dir = tempDir();
    const storage = openSqliteStorage(join(dir, 'luoli.db'));
    const c = await conversation(storage, [said('小明', '女朋友'), said('小红', '爬山')]);
    const path = join(dir, 'search.db');
    const start = async () => {
      const { logger, entries } = recordingLogger();
      const opened = openHistoryIndex({ path, storage, logger });
      if (!opened.ok) throw new Error(opened.error);
      await opened.index.reconcile();
      opened.index.close();
      return entries;
    };

    expect(reconciled(await start())).toMatchObject([{ added: 2 }]);
    expect(reconciled(await start())).toMatchObject([{ added: 0 }]);
    for (const file of ['search.db', 'search.db-wal', 'search.db-shm'])
      rmSync(join(dir, file), { force: true });
    expect(reconciled(await start())).toMatchObject([{ added: 2 }]);

    const raw = new DatabaseSync(path);
    raw.exec(`PRAGMA user_version = ${schemaVersion + 1}`);
    raw.close();
    const entries = await start();
    expect(entries[0]).toEqual({
      level: 'info',
      msg: 'search.cleared',
      fields: { path, from: schemaVersion + 1 },
    });
    expect(reconciled(entries)).toMatchObject([{ added: 2 }]);

    const check = openSearchDb(path);
    expect(check.indexed(c.id)).toBe(2);
    check.check();
    check.close();
    storage.close();
  });

  it('打不开的文件（不是 SQLite 文件、别的程序的库、没有权限建、检索库本身只读）不影响启动：返回出错的原因、记一行 error，文件不动；存储照常读写', async () => {
    const dir = tempDir();
    const storage = openSqliteStorage(join(dir, 'luoli.db'));
    cleanups.push(() => storage.close());
    const garbage = join(dir, 'search.db');
    writeFileSync(garbage, 'not sqlite '.repeat(200));
    const foreign = join(dir, 'other.db');
    const raw = new DatabaseSync(foreign);
    raw.exec('CREATE TABLE t (x)');
    raw.close();
    const locked = join(dir, 'locked');
    mkdirSync(locked);
    chmodSync(locked, 0o500);
    cleanups.push(() => chmodSync(locked, 0o700));
    // 好好的检索库，文件只读（如曾用 root 起过）：SQLite 会静静地以只读打开，要到写的时候才报错
    const readonly = join(dir, 'readonly', 'search.db');
    mkdirSync(join(dir, 'readonly'));
    const valid = openSearchDb(readonly);
    valid.put({ conversationId: 'c1', messageId: 'm1', seq: 1, kind: 'user', text: '女朋友' });
    valid.close();
    chmodSync(readonly, 0o444);

    for (const path of [garbage, foreign, join(locked, 'search.db'), readonly]) {
      const { logger, entries } = recordingLogger();
      const before = readFileSyncOrUndefined(path);
      const opened = openHistoryIndex({ path, storage, logger });
      expect(opened.ok).toBe(false);
      expect(entries).toEqual([
        { level: 'error', msg: 'search.open_failed', fields: { path, error: expect.any(String) } },
      ]);
      expect(readFileSyncOrUndefined(path)).toEqual(before);
    }
    // 没有索引时存储照常（核心服务里只是不把通知交给它）
    const c = await conversation(storage, [said('小明', '照常')]);
    expect((await c.store.list()).length).toBe(1);
  });
});

function readFileSyncOrUndefined(path: string): Buffer | undefined {
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
}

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

  for (const synced of [false, true]) {
    it(`对账读出一批以后、写回之前其中一条被编辑${synced ? '、同步先写了' : ''}：最后是编辑后的样子`, async () => {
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
            if (synced) await s.index.settled();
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
  }

  it('对账开始以后才建的会话：不当作已经没有了的会话删掉', async () => {
    const dir = tempDir();
    const storage = openSqliteStorage(join(dir, 'luoli.db'));
    const first = await conversation(storage, [said('小明', '一')]);
    let created = '';
    const s = setup({
      dir,
      storage,
      wrap: interleave(
        () => first.id,
        async () => {
          created = (await conversation(s.observed, [said('小红', '新会话里的')])).id;
          await s.index.settled();
        },
      ),
    });
    await s.index.reconcile();
    expect(texts(s.db, created)).toEqual([[1, '新会话里的']]);
  });

  it('关了以后：进行中的对账静静放弃，之后的通知、对账不做，不抛错', async () => {
    const dir = tempDir();
    const storage = openSqliteStorage(join(dir, 'luoli.db'));
    const c = await conversation(storage, [said('小明', '一'), said('小红', '二')]);
    const s = setup({
      dir,
      storage,
      wrap: interleave(
        () => c.id,
        async () => s.index.close(),
      ),
    });
    await expect(s.index.reconcile()).resolves.toBeUndefined();
    const store = await s.observed.openConversation(c.id);
    await store.add(said('阿杰', '关了以后'));
    await expect(s.index.settled()).resolves.toBeUndefined();
    await expect(s.index.reconcile()).resolves.toBeUndefined();
    expect(s.index.reader()).toBeUndefined();
    expect(s.index.vectors.status()).toBeUndefined();
    expect(s.entries).toEqual([]);
    const reopened = openSearchDb(join(dir, 'search.db'));
    expect(reopened.indexed()).toBe(0);
    reopened.close();
  });
});
