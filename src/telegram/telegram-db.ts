import { DatabaseSync } from 'node:sqlite';
import { transaction } from '../core/index.js';
import type { Attempts, LateFile } from './images.js';

// Telegram 前端自己的 SQLite 文件（默认数据库所在目录下的 telegram.db，LUOLI_TELEGRAM_DB）：没下载到、等着补的图片，
// 存过的贴纸在文件存储的哪里。里面没有不能重来的：丢了只是几张图不补、贴纸重新下载一次，所以不备份。
// 第 i 项把版本 i 的库升到 i + 1
const migrations = [
  `
CREATE TABLE late_files (
  id              INTEGER PRIMARY KEY,
  chat_id         TEXT NOT NULL,
  message_id      TEXT NOT NULL,     -- 记进历史的那条的 message_id（相册是第一条的）
  file            TEXT NOT NULL,     -- 要补的文件（JSON，见 images.ts 的 LateFile）
  failures        INTEGER NOT NULL,  -- 这一轮失败了几次
  total_failures  INTEGER NOT NULL,  -- 连同以前几轮的
  first_failed_at INTEGER NOT NULL,  -- 第一次失败的时间（毫秒）
  next_at         INTEGER NOT NULL   -- 下次什么时候试（毫秒）
);
CREATE TABLE stickers (
  unique_id TEXT PRIMARY KEY,  -- Telegram 的 file_unique_id，缩略图和原文件各有自己的
  url       TEXT NOT NULL      -- 存在文件存储的哪里
);
`,
];

/** 等着补的一个文件 */
export type LateRow = Attempts & {
  id: number;
  chatId: string;
  messageId: string;
  file: LateFile;
  totalFailures: number;
};

export type TelegramDb = {
  /** 记下一条消息里等着补的几个文件 */
  addLate(
    message: { chatId: string; messageId: string },
    files: ReadonlyArray<{ file: LateFile; attempts: Attempts }>,
  ): void;
  /** 全部等着补的，先到时间的在前 */
  late(): LateRow[];
  /** 又试过了：失败的次数和下次的时间 */
  updateLate(row: Pick<LateRow, 'id' | 'failures' | 'totalFailures' | 'nextAt'>): void;
  removeLate(id: number): void;
  /** 这张贴纸（file_unique_id）存在文件存储的哪里；没存过时没有 */
  sticker(uniqueId: string): string | undefined;
  putSticker(uniqueId: string, url: string): void;
  close(): void;
};

const schemaVersion = migrations.length;

/** 打开（不存在时新建）telegram.db。目录须已存在。打不开、版本比程序新时抛错 */
export function openTelegramDb(path: string): TelegramDb {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA busy_timeout = 5000');
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
    if (version > schemaVersion) {
      throw new Error(`telegram.db 的版本比程序新（文件为 ${version}，程序支持 ${schemaVersion}）`);
    }
    if (version < schemaVersion) {
      transaction(db, 'BEGIN', () => {
        for (const migration of migrations.slice(version)) db.exec(migration);
        db.exec(`PRAGMA user_version = ${schemaVersion}`);
      });
    }
  } catch (error) {
    db.close();
    throw error;
  }

  const insertLate = db.prepare(
    `INSERT INTO late_files
       (chat_id, message_id, file, failures, total_failures, first_failed_at, next_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const allLate = db.prepare('SELECT * FROM late_files ORDER BY next_at, id');
  const updateLate = db.prepare(
    'UPDATE late_files SET failures = ?, total_failures = ?, next_at = ? WHERE id = ?',
  );
  const deleteLate = db.prepare('DELETE FROM late_files WHERE id = ?');
  const readSticker = db.prepare('SELECT url FROM stickers WHERE unique_id = ?');
  const writeSticker = db.prepare(
    `INSERT INTO stickers (unique_id, url) VALUES (?, ?)
     ON CONFLICT (unique_id) DO UPDATE SET url = excluded.url WHERE url <> excluded.url`,
  );

  return {
    addLate({ chatId, messageId }, files) {
      transaction(db, 'BEGIN', () => {
        for (const { file, attempts } of files) {
          const { failures, firstFailedAt, nextAt } = attempts;
          insertLate.run(
            chatId,
            messageId,
            JSON.stringify(file),
            failures,
            failures,
            firstFailedAt,
            nextAt,
          );
        }
      });
    },
    late: () =>
      allLate.all().map((row) => ({
        id: Number(row.id),
        chatId: String(row.chat_id),
        messageId: String(row.message_id),
        file: JSON.parse(String(row.file)) as LateFile,
        failures: Number(row.failures),
        totalFailures: Number(row.total_failures),
        firstFailedAt: Number(row.first_failed_at),
        nextAt: Number(row.next_at),
      })),
    updateLate: ({ id, failures, totalFailures, nextAt }) =>
      void updateLate.run(failures, totalFailures, nextAt, id),
    removeLate: (id) => void deleteLate.run(id),
    sticker(uniqueId) {
      const row = readSticker.get(uniqueId);
      return row && String(row.url);
    },
    putSticker: (uniqueId, url) => void writeSticker.run(uniqueId, url),
    close() {
      if (db.isOpen) db.close();
    },
  };
}
