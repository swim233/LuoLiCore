import type { MemorySharingPreview, MemorySharingResponse } from '../../server/types';

/* 「合并记忆」的纯逻辑（ADR-0042）：面板上的字、日期的写法、数字和单位不拆行的切法。不碰界面和网络；
   状态与操作在 memory-sharing.ts。字是审过的，改之前先问。 */

type Status = MemorySharingResponse;

const two = (n: number) => String(n).padStart(2, '0');

/** 「12-23 02:12」：合并的时间，按浏览器的时区 */
export function mergedAtText(iso: string): string {
  const d = new Date(iso);
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** 「2027-01-22」：最晚什么时候能撤销 */
export function untilText(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/**
 * 切成几段，nowrap 的那几段（日期、时间、数字带单位）不许在中间折行。
 * 数字和后面的单位之间可能有空格
 */
export function unbreakable(text: string): { text: string; nowrap: boolean }[] {
  const parts = text.split(
    /(\d{4}-\d{2}-\d{2} 前|\d{2}-\d{2} \d{2}:\d{2}|\d+ (?:个群聊|个会话|天|条)|用户 id \d+)/,
  );
  return parts.flatMap((p, i) => (p ? [{ text: p, nowrap: i % 2 === 1 }] : []));
}

/** 「私聊、网页与 CLI」还是「网页与 CLI」：看 owner 的私聊在不在用合并后的那份 */
export const placesText = (status: Status): string =>
  status.owner?.joined ? '私聊、网页与 CLI' : '网页与 CLI';

/** 设置里还没合并时「合并记忆」的说明 */
export const startDesc = (hasOwner: boolean): string =>
  hasOwner
    ? '将私聊、网页与 CLI 会话的记忆合并为一份，并附上群聊中与你有关的内容。'
    : '将网页与 CLI 会话的记忆合并为一份。';

export const NO_OWNER_NOTE = '尚未填写所有者，不含 Telegram 私聊和群聊的内容。';

export const mergedDesc = (status: Status): string =>
  status.joined
    ? `${placesText(status)} 会话使用同一份记忆，合并于 ${mergedAtText(status.joined.at)}。`
    : '';

/** 合并以后正在整理重复的时，「合并记忆」那一行的说明换成这一句 */
export const TIDYING_DESC = '正在整理重复的记忆，其间可照常使用。';

/**
 * 确认框是照 before 问的，现在是 after：要不要关框、请用户重新确认。看合并的是哪一次、能撤哪一次、所有者和他的私聊
 * 在不在其中、能不能合并；只是整理开始、结束了，或者名称变了，不算
 */
export function sharingChanged(before: Status, after: Status): boolean {
  const key = (s: Status) =>
    JSON.stringify([s.joined?.at, s.joined?.undo?.id, s.owner?.userId, s.owner?.joined, s.blocked]);
  return key(before) !== key(after);
}

/** 「合并私聊的记忆」这一行要不要出：合并着，填了 owner，而他的私聊不在用合并后的那份 */
export const needsPrivate = (status: Status): boolean =>
  !!status.joined && !!status.owner && !status.owner.joined;

export const privateDesc = (replaced: boolean): string =>
  replaced ? '所有者已更换，其私聊的记忆尚未合并。' : '已填写所有者，其私聊的记忆尚未合并。';

export const undoName = (onlyPrivate: boolean): string =>
  onlyPrivate ? '撤销私聊的记忆合并' : '撤销记忆合并';

export const undoDesc = (until: string, onlyPrivate: boolean): string =>
  `${onlyPrivate ? '恢复为合并此私聊之前的记忆' : '恢复为合并前各会话独立的记忆'}，${untilText(until)} 前可撤销。合并后新增的记忆保留在新增时所在的会话，修改与删除不保留。`;

/** 已合并那一行表下面的合计；接口没给（从表里加不出来）时不写 */
export function joinedTotal(status: Status): string | undefined {
  const { duplicates, total } = status.joined ?? {};
  return duplicates === undefined || total === undefined
    ? undefined
    : totalText({ duplicates, total });
}

/** 确认框里的合计：去掉的是 0 条时只写合计 */
export function totalText(p: Pick<MemorySharingPreview, 'duplicates' | 'total'>): string {
  return p.duplicates > 0
    ? `合计 ${p.total + p.duplicates} 条，去除内容相同的 ${p.duplicates} 条后为 ${p.total} 条。`
    : `合计 ${p.total} 条。`;
}

/** 确认框里表下面的几段（先算的结果）。places 是空的时不画表、不写合计 */
export function joinNotes(p: MemorySharingPreview): string[] {
  const noChat = !!p.owner && !p.owner.chat;
  const hasPrivate = p.places.some((x) => x.place === 'private');
  return [
    ...(p.places.length ? [totalText(p)] : []),
    ...(p.fromGroups
      ? [`另附 ${p.fromGroups.groups} 个群聊中与你有关的 ${p.fromGroups.memories} 条。`]
      : []),
    ...(noChat ? [`所有者（用户 id ${p.owner!.userId}）尚无私聊，建立后将使用合并后的记忆。`] : []),
    `${hasPrivate ? '请确认以上私聊为你本人。' : ''}合并后将整理一次意思重复的内容；原有记忆保留 30 天，其间可撤销。`,
  ];
}

export const joinTitle = (onlyPrivate: boolean): string =>
  onlyPrivate ? '合并私聊的记忆？' : '合并记忆？';

/** 换所有者、撤销所有者（to 为空）的确认框里多的一句；只在现在的所有者用着合并后的记忆时出 */
export function ownerLeaveNote(status: Status | undefined, from: string, to: string): string {
  if (!status?.joined || !status.owner?.joined || !from) return '';
  return to
    ? `${from} 的私聊将不再使用合并后的记忆，${to} 的私聊须在设置中另行合并。`
    : `${from} 的私聊将不再使用合并后的记忆。`;
}

export const STATE_CHANGED = '记忆合并的状态已变化，请重新确认';
