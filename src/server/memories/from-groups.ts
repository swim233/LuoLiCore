import type { Storage } from '../../core/index.js';
import type { GroupMemory } from '../types.js';
import { kindOf } from '../views.js';
import { aboutPerson } from './about-person.js';

export type GroupSource = Pick<Storage, 'findConversation' | 'listMemories' | 'latestSpeaker'>;

/**
 * 允许的群的记忆里和 owner 有关的几条（ADR-0042），按最后改动的先后。只看普通记忆，往事不带；哪几条算见 about-person.ts。
 * chats 是设置里允许的群；title 是 owner 的私聊的名称
 */
export async function memoriesFromGroups(
  storage: GroupSource,
  chats: readonly string[],
  { userId, title }: { userId: string; title?: string | undefined },
): Promise<GroupMemory[]> {
  const found: GroupMemory[] = [];
  for (const chat of new Set(chats)) {
    if (kindOf('telegram', chat) !== 'group') continue;
    const group = await storage.findConversation('telegram', chat);
    if (!group) continue;
    for (const { content, updatedAt } of await storage.listMemories(group.id)) {
      found.push({ conversationId: group.id, title: group.title ?? chat, content, updatedAt });
    }
  }
  // 一条都没有写着他的 id 时，不用去查他的显示名
  const mentioned = found.filter(({ content }) => content.includes(userId));
  if (mentioned.length === 0) return [];
  const speaker = await storage.latestSpeaker('telegram', { id: userId });
  const names = [title, speaker?.name].filter((name) => name !== undefined);
  return mentioned
    .filter(({ content }) => aboutPerson(content, { userId, names }))
    .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
}
