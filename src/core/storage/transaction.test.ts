import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { transaction } from './transaction.js';

const opened: DatabaseSync[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});
function open(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  opened.push(db);
  db.exec('CREATE TABLE notes (text TEXT)');
  return db;
}
const add = (db: DatabaseSync, text: string) =>
  db.prepare('INSERT INTO notes (text) VALUES (?)').run(text);
const notes = (db: DatabaseSync) =>
  db
    .prepare('SELECT text FROM notes ORDER BY rowid')
    .all()
    .map((row) => row.text);

describe('事务', () => {
  for (const begin of ['BEGIN', 'BEGIN DEFERRED', 'BEGIN IMMEDIATE'] as const) {
    it(`${begin}：做完提交，返回 run 的返回值`, () => {
      const db = open();
      const result = transaction(db, begin, () => {
        add(db, '一');
        add(db, '二');
        return { added: 2 };
      });
      expect(result).toEqual({ added: 2 });
      expect(db.isTransaction).toBe(false);
      expect(notes(db)).toEqual(['一', '二']);
    });
  }

  it('run 抛错：写的都撤销，抛出的就是那个错，之后照常能写', () => {
    const db = open();
    add(db, '原有的');
    const failure = new Error('写到一半');
    let thrown: unknown;
    try {
      transaction(db, 'BEGIN', () => {
        add(db, '一');
        throw failure;
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(failure);
    expect(notes(db)).toEqual(['原有的']);

    transaction(db, 'BEGIN', () => add(db, '后来的'));
    expect(notes(db)).toEqual(['原有的', '后来的']);
  });

  it('磁盘写满、SQLite 自己已经回滚：抛出的是磁盘写满的错，写的都没留下，之后照常能写', () => {
    const db = open();
    add(db, '原有的');
    db.exec('PRAGMA max_page_count = 10');
    let rolledBack: boolean | undefined;
    expect(() =>
      transaction(db, 'BEGIN', () => {
        add(db, '一');
        try {
          add(db, '长'.repeat(100_000));
        } finally {
          rolledBack = !db.isTransaction;
        }
      }),
    ).toThrow('database or disk is full');
    // 这条用例要的就是这种情形：错误出来时事务已经不在了
    expect(rolledBack).toBe(true);
    expect(notes(db)).toEqual(['原有的']);

    transaction(db, 'BEGIN', () => add(db, '后来的'));
    expect(notes(db)).toEqual(['原有的', '后来的']);
  });
});
