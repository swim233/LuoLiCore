import { isoTime } from './tasks.js';
import type { Memory } from './types.js';

// 记忆（ADR-0019）在两种存储里共用的写法。文件名不叫 memory：memory.ts 是测试用的内存存储

/**
 * 要存的记忆：只留认得的几项，两个时间换成 isoTime 的写法（不合法时抛错）。
 * 原样放回时用，与 SQLite 读回的形状一致
 */
export function normalizeMemory({
  ref,
  content,
  createdAt,
  updatedAt,
  createdBy,
  updatedBy,
}: Memory): Memory {
  return {
    ref,
    content,
    createdAt: isoTime(createdAt),
    updatedAt: isoTime(updatedAt),
    createdBy,
    updatedBy,
  };
}
