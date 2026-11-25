import { randomUUID } from 'node:crypto';
import { chmod, open, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/** 写 path 时同目录下的临时文件名：`.{文件名}.{随机}.tmp` */
export function tempNameOf(path: string): string {
  return join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
}

/**
 * 整个换掉一个文件（设置文件、提示词）：先写同目录下的临时文件（权限 mode）、fsync，再改名盖过去；
 * 创建时的权限受 umask 影响，写完再设一次，确保是 mode。改名以后对所在目录 fsync 一次（改名本身也落盘；
 * 做不到的平台不管）。目录须已存在。写失败时抛错，临时文件不留下，原来的文件不动
 */
export async function writeFileAtomic(path: string, text: string, mode: number): Promise<void> {
  const temp = tempNameOf(path);
  try {
    const handle = await open(temp, 'wx', mode);
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await chmod(temp, mode);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  await syncDir(dirname(path));
}

/** 对目录 fsync：改名、删除落盘。有的平台、文件系统不支持对目录 fsync，出错不管 */
export async function syncDir(dir: string): Promise<void> {
  try {
    const handle = await open(dir, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // 做不到就算了：文件本身已经写好、改名了
  }
}
