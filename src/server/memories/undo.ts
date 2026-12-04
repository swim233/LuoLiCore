import { randomBytes } from 'node:crypto';
import type { Memory } from '../../core/index.js';
import { memoryUndo } from './rules.js';

// 面板删除、清空以后的撤销（ADR-0019）：被删的那几条留在内存里，面板拿到一个凭据，撤销时带回来。
// 凭据是随机的字符串，只对它那个会话有效，memoryUndo.seconds 秒以后作废；最多同时留 memoryUndo.maxTokens
// 个，再多时去掉最早的。只在内存里，重启就没有了；不进日志

export type UndoTokens = {
  /** 记下被删的那几条，返回凭据 */
  issue(conversationId: string, memories: readonly Memory[]): string;
  /** 凭据对应的那几条；凭据不对、不是这个会话的、已经作废时为 undefined */
  find(conversationId: string, token: string): Memory[] | undefined;
  /** 凭据作废（撤销成功以后） */
  revoke(token: string): void;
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
  const tokens = new Map<
    string,
    { conversationId: string; memories: Memory[]; expiresAt: number }
  >();
  /** 去掉已经作废的 */
  const sweep = () => {
    const time = now().getTime();
    for (const [token, entry] of tokens) {
      if (time >= entry.expiresAt) tokens.delete(token);
    }
  };
  return {
    issue(conversationId, memories) {
      sweep();
      while (tokens.size >= max) tokens.delete(tokens.keys().next().value!);
      const token = randomBytes(18).toString('base64url');
      tokens.set(token, {
        conversationId,
        memories: structuredClone([...memories]),
        expiresAt: now().getTime() + ttlMs,
      });
      return token;
    },
    find(conversationId, token) {
      sweep();
      const entry = tokens.get(token);
      if (!entry || entry.conversationId !== conversationId) return undefined;
      return structuredClone(entry.memories);
    },
    revoke(token) {
      tokens.delete(token);
    },
  };
}
