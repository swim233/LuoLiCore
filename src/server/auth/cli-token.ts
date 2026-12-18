import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { writeFileAtomic } from '../atomic-file.js';

// CLI 的令牌（ADR-0034）：核心服务每次启动（开着网页服务时）生成一个新的，写到数据目录的 cli-token（权限 600，只有
// 跑服务的用户能读）；CLI 每次连接时读它，带 Authorization: Bearer。退出时不删，下次启动覆盖

/** 一个新的随机令牌（32 字节，base64url） */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/** 令牌的 SHA-256（十六进制）：库里只存这个 */
export function tokenHashOf(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** 原子地写令牌文件（目录须已存在）；写失败时抛错 */
export async function writeCliToken(path: string, token: string): Promise<void> {
  await writeFileAtomic(path, `${token}\n`, 0o600);
}

/** 比对送来的令牌和这次启动的令牌：先各取 SHA-256 再定长比较，长度不同也不提前露馅 */
export function sameToken(given: string, expected: string): boolean {
  return timingSafeEqual(
    createHash('sha256').update(given).digest(),
    createHash('sha256').update(expected).digest(),
  );
}
