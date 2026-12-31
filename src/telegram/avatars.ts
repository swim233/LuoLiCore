import { isServiceMessage } from './content.js';
import type { TelegramRaw } from './message.js';

// 头像（面板用）：Telegram 前端和核心服务之间的口子，两头各一个函数，和平台无关。前端见到谁就报告一声（report），
// 取不取、什么时候取、存在哪由服务定；服务要取时调前端给的 fetch，经 Bot API 取一次（适配器的 fetchAvatar）

/** 一个有头像的对象：群（id 是 chat id），或人（id 是 user id；私聊的 chat id 就是对方的 user id） */
export type AvatarSubject = { kind: 'group' | 'person'; id: string };

/** seen 见到了（来了它的新消息）；changed 群换了头像（服务消息）；removed 群删了头像（服务消息） */
export type AvatarChange = 'seen' | 'changed' | 'removed';

/** 取一次的结果：没有头像，或者有（唯一标识、媒体类型、下载的办法）；请求失败时抛错 */
export type FetchedAvatar =
  | { kind: 'none' }
  | { kind: 'found'; key: string; mediaType: string; download: () => Promise<Uint8Array> };

/** 报告见到了谁；马上返回 */
export type AvatarReport = (subject: AvatarSubject, change: AvatarChange) => void;

/** 接上服务：交出去取一次的办法，拿回报告的函数 */
export type AvatarHookup = (
  fetch: (subject: AvatarSubject) => Promise<FetchedAvatar>,
) => AvatarReport;

/**
 * 一条消息（白名单内、不是编辑）要报告的：
 * - 私聊：对方（一个对象管会话的头像和发言人的头像）；
 * - 群：这个群（换头像的服务消息是 changed，删头像的是 removed，别的都是 seen）；发送者本人说的话另报发言人。
 *   代发的（带 sender_chat：匿名管理员、频道）不当发言人报，服务消息不算说话
 */
export function avatarReports(
  raw: TelegramRaw,
): Array<{ subject: AvatarSubject; change: AvatarChange }> {
  const chatId = String(raw.chat.id);
  if (raw.chat.type === 'private') {
    return [{ subject: { kind: 'person', id: chatId }, change: 'seen' }];
  }
  const group: AvatarSubject = { kind: 'group', id: chatId };
  if ('new_chat_photo' in raw) return [{ subject: group, change: 'changed' }];
  if ('delete_chat_photo' in raw) return [{ subject: group, change: 'removed' }];
  const reports: Array<{ subject: AvatarSubject; change: AvatarChange }> = [
    { subject: group, change: 'seen' },
  ];
  if (raw.from && raw.sender_chat === undefined && !isServiceMessage(raw)) {
    reports.push({ subject: { kind: 'person', id: String(raw.from.id) }, change: 'seen' });
  }
  return reports;
}

/** 一张要下载的头像：下载用的 file_id，平台给的唯一标识 */
export type AvatarPhoto = { fileId: string; uniqueId: string };

/**
 * getChat 的结果（ChatFullInfo）里群的头像：photo 的小图（160×160）。没有 photo 时没有头像（undefined）；
 * 结果、photo 的样子不对时抛错（当作这次取失败）
 */
export function chatPhotoOf(chat: unknown): AvatarPhoto | undefined {
  if (!isRecord(chat)) throw new Error('getChat 的结果不是对象');
  if (chat.photo === undefined) return undefined;
  const photo = chat.photo;
  if (
    !isRecord(photo) ||
    typeof photo.small_file_id !== 'string' ||
    typeof photo.small_file_unique_id !== 'string'
  ) {
    throw new Error('无法解析 getChat 返回的 photo');
  }
  return { fileId: photo.small_file_id, uniqueId: photo.small_file_unique_id };
}

/**
 * getUserProfilePhotos（limit 1）的结果（UserProfilePhotos）里人的头像：第一张（最新的）里最小的那一档。
 * 一张都没有（没设、对 bot 隐藏了）时没有头像（undefined）；样子不对时抛错
 */
export function profilePhotoOf(result: unknown): AvatarPhoto | undefined {
  if (!isRecord(result) || !Array.isArray(result.photos)) {
    throw new Error('无法解析 getUserProfilePhotos 的结果');
  }
  const [sizes] = result.photos as unknown[];
  if (sizes === undefined) return undefined;
  if (!Array.isArray(sizes)) throw new Error('无法解析 getUserProfilePhotos 返回的照片');
  let smallest: { photo: AvatarPhoto; area: number } | undefined;
  for (const size of sizes as unknown[]) {
    if (
      !isRecord(size) ||
      typeof size.file_id !== 'string' ||
      typeof size.file_unique_id !== 'string' ||
      typeof size.width !== 'number' ||
      typeof size.height !== 'number'
    ) {
      continue;
    }
    const area = size.width * size.height;
    if (!smallest || area < smallest.area) {
      smallest = { photo: { fileId: size.file_id, uniqueId: size.file_unique_id }, area };
    }
  }
  if (!smallest) throw new Error('无法解析 getUserProfilePhotos 返回的照片');
  return smallest.photo;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
