import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errorKind, newRef, parseRef, pickRef, type Logger } from '../../core/index.js';
import type { WorkersDb } from '../worker/workers-db.js';
import type { PreparedFile, SavedFile } from './types.js';

// worker 存的文件：内容在数据目录的 worker-files/，一个文件一份，文件名是编号；名字、类型这些记在 workers.db。不进文件存储：
// 那里按内容去重，和群友发的共用一份，到期删会连群友的一起删。
//
// 先写完文件再记进库，记进库才算存成。删的时候反过来：先删库里的记录（它的 worker 那一行清掉时一起，见 WorkersDb 的
// prune），再由 sweep 删没有记录的文件。写到一半退出、清理到一半退出留下的，都由之后的 sweep 收掉

/** 文件系统的错误的代号（ENOENT、ENOSPC……），别的错误是类别 */
export const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? errorKind(error);

/** 没有记录的文件放了这么久才删（毫秒）：可能是正在写、还没记进库的 */
const strayMs = 24 * 3_600_000;

export type SavedFiles = {
  /** 存一个，给出编号这些；写不进去时抛错，不留半个文件 */
  save(
    owner: { workerId: string; conversationId: string },
    file: Omit<PreparedFile, 'index'>,
  ): Promise<SavedFile>;
  /** 这个会话里这个编号的；别的会话的、过期清掉了的没有 */
  find(conversationId: string, ref: string): SavedFile | undefined;
  /** 内容；文件不在了、读不了、大小对不上时没有 */
  read(file: SavedFile): Promise<Uint8Array | undefined>;
  /** 一个 worker 存的，按先后 */
  of(workerId: string): SavedFile[];
  /** 删掉没有记录、又放了一天以上的文件 */
  sweep(): Promise<void>;
};

export function createSavedFiles({
  dir,
  db,
  logger,
  now = () => new Date(),
}: {
  dir: string;
  db: Pick<WorkersDb, 'addFile' | 'file' | 'filesOf'>;
  logger: Logger;
  now?: () => Date;
}): SavedFiles {
  const pathOf = (ref: string) => join(dir, ref);

  return {
    async save(owner, { data, name, mediaType, category, bytes, width, height, duration, send }) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const ref = pickRef(
        newRef,
        (used) => db.file(used) !== undefined || existsSync(pathOf(used)),
      );
      const file: SavedFile = {
        ref,
        name,
        mediaType,
        category,
        bytes,
        ...(width === undefined ? {} : { width }),
        ...(height === undefined ? {} : { height }),
        ...(duration === undefined ? {} : { duration }),
        send,
      };
      try {
        await writeFile(pathOf(ref), data, { flag: 'wx', mode: 0o600 });
        db.addFile({ ...file, ...owner, createdAt: now().toISOString() });
      } catch (error) {
        // 已经有这个文件（几个同时存又抽到同一个编号）：那一个不是这次写的，不能删
        if (codeOf(error) !== 'EEXIST') await rm(pathOf(ref), { force: true }).catch(() => {});
        throw error;
      }
      return file;
    },

    find(conversationId, ref) {
      const found = db.file(ref);
      return found?.conversationId === conversationId ? found.file : undefined;
    },

    async read({ ref, bytes }) {
      try {
        const data = await readFile(pathOf(ref));
        if (data.length === bytes) return data;
        logger.warn({ ref, bytes, actual: data.length }, 'worker_file.damaged');
      } catch (error) {
        logger.warn({ ref, errorType: codeOf(error) }, 'worker_file.read_failed');
      }
      return undefined;
    },

    of: (workerId) => db.filesOf(workerId),

    async sweep() {
      // 还没有存过时没有这个目录
      const names = existsSync(dir) ? await readdir(dir) : [];
      const before = now().getTime() - strayMs;
      let count = 0;
      for (const name of names) {
        // 只动自己起的名字
        if (parseRef(name) !== name || db.file(name)) continue;
        if ((await stat(pathOf(name))).mtimeMs > before) continue;
        await rm(pathOf(name));
        count++;
      }
      if (count > 0) logger.info({ count }, 'worker_file.pruned');
    },
  };
}
