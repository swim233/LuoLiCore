/* 文案编辑器：同一个工作区只许开着一份，两份会互相盖掉改动记录；端口被占时看占着的是不是另一份编辑器。 */
import { createHash } from 'node:crypto';
import { connect, createServer } from 'node:net';
import type { Check } from '../../src/web/dev/copy/api.js';

/**
 * 占住这个工作区，直到进程结束。已经有一份开着时，回那一份的地址；占到了回 undefined。
 * 占的是 Linux 的抽象套接字（名字以 \0 开头，不在磁盘上）：进程不管怎么没的，系统都马上收回，不会留下过期的记号
 */
export function claim(root: string, url: string): Promise<string | undefined> {
  const name = `\0luoli-copy-${createHash('sha256').update(root).digest('hex').slice(0, 32)}`;
  return new Promise((resolve, reject) => {
    // 来问的就把自己的地址告诉它
    const server = createServer((s) => s.on('error', () => {}).end(url));
    server.once('error', (e: NodeJS.ErrnoException) => {
      if (e.code !== 'EADDRINUSE') return reject(e);
      let theirs = '';
      connect(name)
        .on('data', (d) => (theirs += d))
        .on('end', () => resolve(theirs))
        .on('error', reject);
    });
    server.listen(name, () => {
      server.unref();
      resolve(undefined);
    });
  });
}

/** 这个地址上开着的是不是文案编辑器（别的工作区的）。别的程序不答、答得慢、答的不对都算不是 */
export async function isEditor(url: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/__copy/check`, { signal: AbortSignal.timeout(1000) });
    const body = (await res.json()) as Partial<Check> | null;
    return typeof body?.state === 'string' && Array.isArray(body.errors);
  } catch {
    return false;
  }
}
