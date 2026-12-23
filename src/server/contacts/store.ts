import type { DatabaseSync } from 'node:sqlite';
import { transaction } from '../../core/index.js';

// 白名单外的人和群的表（ADR-0043），在 web.db 里（建表见 web-state.ts 的迁移）。记谁、什么时候清见 service.ts

/** 白名单外私聊过 bot 的一个人，或 bot 在里面、不在白名单里的一个群 */
export type ContactRecord = {
  kind: 'person' | 'group';
  /** 人的 user id，群的 chat id（负数） */
  id: string;
  /** 人的显示名、群名 */
  name: string;
  /** 人的用户名（带 @）；没有时、群没有 */
  username?: string;
  /** 第一次、最近一次的时间（ISO，照消息上的） */
  firstAt: string;
  lastAt: string;
  /** bot 已经不在这个群里 */
  gone: boolean;
};

export type ContactStore = {
  /** 全部，最久没来的在前 */
  all(): ContactRecord[];
  /** 写下 put（已有的整行覆盖）、去掉 remove 里的 id，一起成败 */
  save(changes: { put: readonly ContactRecord[]; remove: readonly string[] }): void;
};

export function createContactStore(db: DatabaseSync): ContactStore {
  const columns = 'id, kind, name, username, first_at, last_at, gone';
  const all = db.prepare(`SELECT ${columns} FROM telegram_contacts ORDER BY last_at, rowid`);
  const put = db.prepare(
    `INSERT INTO telegram_contacts (${columns}) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       kind = excluded.kind, name = excluded.name, username = excluded.username,
       first_at = excluded.first_at, last_at = excluded.last_at, gone = excluded.gone`,
  );
  const remove = db.prepare('DELETE FROM telegram_contacts WHERE id = ?');
  return {
    all: () =>
      all.all().map((row) => ({
        kind: row.kind === 'group' ? 'group' : 'person',
        id: String(row.id),
        name: String(row.name),
        ...(row.username === null ? {} : { username: String(row.username) }),
        firstAt: String(row.first_at),
        lastAt: String(row.last_at),
        gone: Number(row.gone) === 1,
      })),
    save(changes) {
      transaction(db, 'BEGIN IMMEDIATE', () => {
        for (const { id, kind, name, username, firstAt, lastAt, gone } of changes.put) {
          put.run(id, kind, name, username ?? null, firstAt, lastAt, gone ? 1 : 0);
        }
        for (const id of changes.remove) remove.run(id);
      });
    },
  };
}
