import type { AvatarEvent } from '../../server/types';

/* 头像的纯逻辑：平台 → 平台里的 id → 取文件的地址（GET /api/avatars 的形状）；按平台和 id 找、按 avatar 事件改。
   不碰界面和网络；状态与取数在 avatars.ts。 */

export type AvatarMap = Record<string, Record<string, string>>;

/** 发言人（或群自己）在这个平台上的头像地址；没有、没给 id 都是 undefined（用首字） */
export function avatarOf(
  map: AvatarMap,
  platform: string | undefined,
  id: string | undefined,
): string | undefined {
  return platform && id ? map[platform]?.[id] : undefined;
}

/** 按事件改：有 src 是有了或换了，没有 src 是没了。没变时原样返回同一份；某个平台的头像都没了时那个平台也去掉 */
export function withAvatarEvent(map: AvatarMap, ev: AvatarEvent): AvatarMap {
  const cur = map[ev.platform]?.[ev.id];
  if (cur === ev.src) return map;
  if (ev.src !== undefined)
    return { ...map, [ev.platform]: { ...map[ev.platform], [ev.id]: ev.src } };
  const rest = Object.fromEntries(
    Object.entries(map[ev.platform] ?? {}).filter(([k]) => k !== ev.id),
  );
  const others = Object.fromEntries(Object.entries(map).filter(([k]) => k !== ev.platform));
  return Object.keys(rest).length ? { ...others, [ev.platform]: rest } : others;
}
