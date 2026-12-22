import type { DatabaseSync } from 'node:sqlite';

/**
 * 在一个事务里跑 run，返回它的返回值；出错时撤销这次写的，抛出原来的错。begin 是开始事务的写法，由各个库自己定
 */
export function transaction<T>(
  db: DatabaseSync,
  begin: 'BEGIN' | 'BEGIN DEFERRED' | 'BEGIN IMMEDIATE',
  run: () => T,
): T {
  db.exec(begin);
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    // 有的错（如磁盘写满）SQLite 自己已经回滚了，这时再 ROLLBACK 会报「没有事务」，把原来的错盖掉
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
