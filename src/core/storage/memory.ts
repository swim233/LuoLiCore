import { openMemoryConversation, openSqliteStorage } from './sqlite.js';
import type { ConversationStore, Storage, StorageOptions } from './types.js';

// 内存里的存储：就是 SQLite 存储，库开在内存里，不写文件，进程结束就没了。给测试用；createConversation 没给 store 时
// 也用它。和记忆（ADR-0019）不是一回事

/** 内存里的多个会话 */
export function createMemoryStorage(options?: StorageOptions): Storage {
  return openSqliteStorage(':memory:', options);
}

/**
 * 内存里的一个新会话（已有第一段），单独一个库。要同步交回：它是 createConversation 的 store 的默认值。
 * 平台从会话的存取里看不到，照没有平台会话 id 的填 cli
 */
export function createMemoryStore({ title }: { title?: string } = {}): ConversationStore {
  return openMemoryConversation({ platform: 'cli', title });
}
