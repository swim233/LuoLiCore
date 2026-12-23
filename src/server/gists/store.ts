import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

// 任务的标题、worker 的标题和摘要的表，在 web.db 里（建表见 web-state.ts 的迁移）。什么时候生成见 service.ts

/** 概括的是什么 */
export type GistKind = 'task-title' | 'worker-title' | 'worker-summary';

/** 哪一个：种类，和任务的 id（主库）、worker 的编号（workers.db，不带 #） */
export type GistKey = { kind: GistKind; id: string };

/**
 * 每个只有一行，记着它是照哪份原文做的（只存哈希）。读、写都要给原文，对不上就当作没有这一行：任务的内容改了以后，旧的
 * 标题读不出来，照旧内容生成、晚回来的也写不进去
 */
export type GistStore = {
  /** 生成好的；没有、还没生成好时为 undefined */
  text(key: GistKey, source: string): string | undefined;
  /** 照这份原文生成：没有记过它时新记一行（换掉照别的原文的）。返回还能试几次，已经生成好的、试完了的为 0 */
  begin(key: GistKey, source: string): number;
  /** 生成好了，不再试。已经不是照这份原文的（改了、清掉了）不写，返回 false */
  finish(key: GistKey, source: string, text: string): boolean;
  /** 这一次没有生成出来：还能试的次数减一，返回剩几次。已经不是照这份原文的为 0 */
  miss(key: GistKey, source: string): number;
  /** 去掉这一行 */
  remove(key: GistKey): void;
  /** 还没生成好、还能试的 */
  pending(): GistKey[];
  /** 去掉编号不在 keep 里的 worker 的 */
  keepWorkers(keep: readonly string[]): void;
};

/** 最多试几次 */
const maxTries = 3;

export function createGistStore(db: DatabaseSync): GistStore {
  const hashOf = (source: string) => createHash('sha256').update(source).digest('hex');
  const textOf = db.prepare('SELECT text FROM gists WHERE kind = ? AND id = ? AND source = ?');
  const triesOf = db.prepare('SELECT tries FROM gists WHERE kind = ? AND id = ? AND source = ?');
  const begin = db.prepare(
    `INSERT INTO gists (kind, id, source, tries) VALUES (?, ?, ?, ${maxTries})
     ON CONFLICT (kind, id) DO UPDATE SET source = excluded.source, text = NULL, tries = excluded.tries
     WHERE source <> excluded.source`,
  );
  const finish = db.prepare(
    'UPDATE gists SET text = ?, tries = 0 WHERE kind = ? AND id = ? AND source = ?',
  );
  const miss = db.prepare(
    `UPDATE gists SET tries = tries - 1 WHERE kind = ? AND id = ? AND source = ? AND tries > 0
     RETURNING tries`,
  );
  const remove = db.prepare('DELETE FROM gists WHERE kind = ? AND id = ?');
  const pending = db.prepare('SELECT kind, id FROM gists WHERE tries > 0 ORDER BY rowid');
  const keepWorkers = db.prepare(
    `DELETE FROM gists WHERE kind IN ('worker-title', 'worker-summary')
       AND id NOT IN (SELECT value FROM json_each(?))`,
  );
  return {
    text({ kind, id }, source) {
      const text = textOf.get(kind, id, hashOf(source))?.text;
      return text === null || text === undefined ? undefined : String(text);
    },
    begin({ kind, id }, source) {
      const hash = hashOf(source);
      begin.run(kind, id, hash);
      return Number(triesOf.get(kind, id, hash)?.tries ?? 0);
    },
    finish: ({ kind, id }, source, text) =>
      Number(finish.run(text, kind, id, hashOf(source)).changes) > 0,
    miss: ({ kind, id }, source) => Number(miss.get(kind, id, hashOf(source))?.tries ?? 0),
    remove({ kind, id }) {
      remove.run(kind, id);
    },
    pending: () =>
      pending.all().map(({ kind, id }) => ({ kind: String(kind) as GistKind, id: String(id) })),
    keepWorkers(keep) {
      keepWorkers.run(JSON.stringify(keep));
    },
  };
}
