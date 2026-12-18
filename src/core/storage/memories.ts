import { isoTime } from './tasks.js';
import type { Memory } from './types.js';

// 记忆（ADR-0019）在两种存储里共用的写法。文件名不叫 memory：memory.ts 是测试用的内存存储

/**
 * 要存的记忆：只留认得的几项，两个时间换成 isoTime 的写法（不合法时抛错）。
 * 原样放回时用，与 SQLite 读回的形状一致（往事带 digest，普通的没有这一项）
 */
export function normalizeMemory({
  ref,
  content,
  createdAt,
  updatedAt,
  createdBy,
  updatedBy,
  digest,
}: Memory): Memory {
  return {
    ref,
    content,
    createdAt: isoTime(createdAt),
    updatedAt: isoTime(updatedAt),
    createdBy,
    updatedBy,
    ...(digest ? { digest: true } : {}),
  };
}

/**
 * 合并记忆写之前的核对（见 MemoryMerge 的 expected）：此刻的样子和快照里的是不是同一个版本。编号、内容、两个时间、
 * 是谁写的、谁最后改的、是不是往事都相同才算；两边都没有也算
 */
export function sameMemory(now: Memory | undefined, then: Memory | undefined): boolean {
  if (now === undefined || then === undefined) return now === then;
  return (
    now.ref === then.ref &&
    now.content === then.content &&
    now.createdAt === isoTime(then.createdAt) &&
    now.updatedAt === isoTime(then.updatedAt) &&
    now.createdBy === then.createdBy &&
    now.updatedBy === then.updatedBy &&
    !!now.digest === !!then.digest
  );
}
