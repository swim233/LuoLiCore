import { isoTime } from './tasks.js';
import type { Memory, MemoryActor, MemoryVersion } from './types.js';

// 记忆（ADR-0019）存进库里的写法和核对。文件名不叫 memory：memory.ts 是内存里的存储

/**
 * 要存的记忆：只留认得的几项，两个时间换成 isoTime 的写法（不合法时抛错）。
 * 原样放回时用，与 SQLite 读回的形状一致（往事带 digest，普通的没有这一项；origin、ownVersion 同样）
 */
export function normalizeMemory({
  ref,
  content,
  createdAt,
  updatedAt,
  createdBy,
  updatedBy,
  digest,
  origin,
  ownVersion,
}: Memory): Memory {
  return {
    ref,
    content,
    createdAt: isoTime(createdAt),
    updatedAt: isoTime(updatedAt),
    createdBy,
    updatedBy,
    ...(digest ? { digest: true } : {}),
    ...(origin === undefined ? {} : { origin }),
    ...(ownVersion ? { ownVersion: versionOf(ownVersion) } : {}),
  };
}

const versionOf = ({ content, updatedAt, updatedBy }: MemoryVersion): MemoryVersion => ({
  content,
  updatedAt: isoTime(updatedAt),
  updatedBy,
});

/**
 * 一条记忆换成 next 这一版以后的 ownVersion。elsewhere 是 next 不是在新增它的会话里写成的。别处动过以后，在自己的会话里
 * 接着改的也还记着：更新是整条替换，别处写的话会跟着带上。内容变回了那一版才不用再记
 */
export function ownVersionAfter(
  before: Memory,
  next: MemoryVersion,
  elsewhere: boolean,
): MemoryVersion | undefined {
  const own = before.ownVersion ?? (elsewhere ? versionOf(before) : undefined);
  return own?.content === next.content ? undefined : own;
}

/**
 * memories 的一行（也是 memory_backups 一行里「动之前的样子」那几列）；往事带 digest，合并后的那份里的带 origin、
 * ownVersion
 */
export function memoryFrom(row: Record<string, unknown>): Memory {
  const shared = Number(row.shared) === 1;
  return {
    ref: String(row.ref),
    content: String(row.content),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    createdBy: String(row.created_by) as MemoryActor,
    updatedBy: String(row.updated_by) as MemoryActor,
    ...(Number(row.digest) === 1 ? { digest: true as const } : {}),
    ...(shared ? { origin: String(row.conversation_id) } : {}),
    ...(shared && row.own_version !== null
      ? { ownVersion: JSON.parse(String(row.own_version)) as MemoryVersion }
      : {}),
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
