import { createStore, useStore } from '@luoli/ui/store';
import type { AvatarEvent } from '../../server/types';
import { avatarOf, withAvatarEvent } from './avatars-rules';
import type { AvatarMap } from './avatars-rules';
import { boundApi } from './sync';

/* 头像的数据层：发言人（和群自己）的头像，平台 → 平台里的 id → 取文件的地址。
   - 读：连上核心服务（含重连）后取一次（GET /api/avatars）；取失败不报错、不重试，等下一次重连，期间用首字，已经取到的留着；
   - SSE 的 avatar 事件：有 src 是有了或换了，没有 src 是没了，按它改这一份；
   - 取的期间到的事件比取回来的新：取回来以后把这期间的事件再按顺序放一遍；
   - 会话的头像不在这里：它是会话那一行里的（Conversation.avatar），变了时服务推那一行。
   发言人按「会话的平台加消息里发言人的 id」找（useSpeakerAvatar）。 */

export const avatars = createStore<{ map: AvatarMap }>({ map: {} });

/** 取的期间到的事件（没在取时是 null） */
let during: AvatarEvent[] | null = null;
let gen = 0;

/** 取一次（连上、重连以后）。同时只认最后一次发出的 */
export async function loadAvatars(): Promise<void> {
  const mine = ++gen;
  during = [];
  try {
    const res = await boundApi().avatars();
    if (mine !== gen) return;
    const events = during;
    during = null;
    avatars.set({ map: events.reduce(withAvatarEvent, res.avatars) });
  } catch {
    if (mine === gen) during = null;
  }
}

/** SSE 的 avatar 事件 */
export function applyAvatarEvent(ev: AvatarEvent) {
  during?.push(ev);
  const map = avatars.get().map;
  const next = withAvatarEvent(map, ev);
  if (next !== map) avatars.set({ map: next });
}

/** 这个发言人在这个平台上的头像（没有是 undefined）；别人的头像变了不重画 */
export function useSpeakerAvatar(platform: string | undefined, id: string | undefined) {
  return useStore(avatars, (s) => avatarOf(s.map, platform, id));
}
