import { randomBytes } from 'node:crypto';
import type { Memory } from '../../core/index.js';
import { memoryUndo } from './rules.js';

// 面板删除、清空以后的撤销（ADR-0019）：被删的那几条留在内存里，面板拿到一个凭据，撤销时带回来。
// 凭据是随机的字符串，只对它那个会话有效，memoryUndo.seconds 秒以后作废；最多同时留 memoryUndo.maxTokens
// 个，再多时去掉最早的。只在内存里，重启就没有了；不进日志。
// 从合并后的那份（ADR-0042）里删的，此刻用这一份的会话都能撤销；不再用它的不能，不然别处的记忆就到了它自己的那份里

/** 从哪一份里删的：shared 是合并后的那份，不然是 conversationId 自己的 */
export type UndoScope = { conversationId: string; shared: boolean };

/**
 * 被删的那几条，和撤销以后最多能有几条普通记忆：删之前这一份里有几条，前面删的、还能撤销的那几次也算上。超过上限时连着
 * 删几次，不管按什么次序撤销都放得回来
 */
export type Undoable = { memories: Memory[]; count: number };

export type UndoTokens = {
  /** 记下被删的那几条，count 是这一次删之前有几条，返回凭据 */
  issue(scope: UndoScope, removed: { memories: readonly Memory[]; count: number }): string;
  /** 凭据对应的那几条；凭据不对、不是这个会话（这一份）的、已经作废时为 undefined */
  find(scope: UndoScope, token: string): Undoable | undefined;
  /** 凭据作废（撤销成功以后） */
  revoke(token: string): void;
  /** 从合并后的那份里删的全部作废（那一份已经换回了合并之前的） */
  revokeShared(): void;
};

export function createUndoTokens({
  now = () => new Date(),
  ttlMs = memoryUndo.seconds * 1000,
  max = memoryUndo.maxTokens,
}: {
  now?: () => Date;
  ttlMs?: number;
  max?: number;
} = {}): UndoTokens {
  // Map 按放进去的先后：最前面的是最早的
  const tokens = new Map<string, UndoScope & Undoable & { expiresAt: number }>();
  /** 去掉已经作废的 */
  const sweep = () => {
    const time = now().getTime();
    for (const [token, entry] of tokens) {
      if (time >= entry.expiresAt) tokens.delete(token);
    }
  };
  return {
    issue({ conversationId, shared }, { memories, count }) {
      sweep();
      while (tokens.size >= max) tokens.delete(tokens.keys().next().value!);
      const earlier = [...tokens.values()].filter((entry) =>
        shared ? entry.shared : !entry.shared && entry.conversationId === conversationId,
      );
      const token = randomBytes(18).toString('base64url');
      tokens.set(token, {
        conversationId,
        shared,
        memories: structuredClone([...memories]),
        count: Math.max(count, ...earlier.map((entry) => entry.count)),
        expiresAt: now().getTime() + ttlMs,
      });
      return token;
    },
    find({ conversationId, shared }, token) {
      sweep();
      const entry = tokens.get(token);
      if (!entry) return undefined;
      // 删的时候还没合并的，合并以后仍是那个会话自己撤销
      if (entry.shared ? !shared : entry.conversationId !== conversationId) return undefined;
      return { memories: structuredClone(entry.memories), count: entry.count };
    },
    revoke(token) {
      tokens.delete(token);
    },
    revokeShared() {
      for (const [token, entry] of tokens) if (entry.shared) tokens.delete(token);
    },
  };
}
