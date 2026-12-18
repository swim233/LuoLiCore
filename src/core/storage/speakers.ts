import type { Author } from '../message.js';

/** 按用户名找发言人时比较的写法（两种存储同一个口径）：去掉首尾空白和开头的 @，转成小写 */
export function speakerUsername(username: string): string {
  return username.trim().replace(/^@+/, '').toLowerCase();
}

/** 存着的发言人（消息 metadata 里的 author，JSON）读成副本：只留 id、显示名、用户名；形状不对时为 undefined */
export function speakerOf(json: string): Author | undefined {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const { id, name, username } = value as Record<string, unknown>;
  if (typeof id !== 'string' || typeof name !== 'string') return undefined;
  return { id, name, ...(typeof username === 'string' ? { username } : {}) };
}
