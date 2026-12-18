import { formatTimeAt } from '@luoli/ui/controls';
import type { ProfileRow } from '@luoli/ui/overlay';
import { nf, pad2 } from '@luoli/ui/util';
import type { GroupCard, ImageDescriptionEvent, ImageDetail, PersonCard } from '../../server/types';

/* 点开看详情的纯逻辑（看图层、资料卡）：文件名、尺寸和大小的写法、资料卡里的几行字。不碰界面和网络；状态与取数在 viewer.ts、profile.ts。
   界面上的字都集中在 DETAIL_TEXT（看图层、资料卡里库自带的字不在这里：库的 labels 默认值）。 */

export const DETAIL_TEXT = {
  /** 能点的头像的读屏名字：「查看 小明 的资料」 */
  openProfile: (name: string) => `查看 ${name} 的资料`,
  /** 群的种类标签 */
  groupTag: '群',
  /** 资料卡里「ID」那一行的名称、两个复制钮的悬停说明 */
  idName: 'ID',
  copyId: '复制 ID',
  copyUsername: '复制用户名',
  /** 一个人在这个会话里：说过话的三行、没说过话的一句 */
  hereMessages: (n: number) => `此会话中 ${nf(n)} 条消息`,
  hereFirst: (at: string) => `首次发言 ${at}`,
  hereLast: (at: string) => `最近发言 ${at}`,
  hereNone: '在此会话中尚未发言',
  /** 一个群：消息数加说话的人数；最早的一条 */
  groupMessages: (messages: number, speakers: number) =>
    `此群中 ${nf(messages)} 条消息 · ${nf(speakers)} 人发言`,
  groupFirst: (at: string) => `最早的消息 ${at}`,
  /** 她发出的图：名字后面接工具的显示名 */
  fromTool: (who: string, tool: string) => `${who} · ${tool}`,
} as const;

/* ---------- 文件名 ---------- */

const FILES = '/api/files/';

/** 取文件的地址里的文件存储的名字（/api/files/<名字>，可带查询）；不是这种地址（data:、别处的）是 null */
export function fileNameOfSrc(src: string): string | null {
  if (!src.startsWith(FILES)) return null;
  const rest = src.slice(FILES.length).split(/[?#]/)[0] ?? '';
  if (!rest) return null;
  try {
    return decodeURIComponent(rest);
  } catch {
    return rest;
  }
}

/** 下载原图的地址：/api/files/<名字>?download=<文件名>（编码后）；文件名没有就用文件存储的名字 */
export function downloadUrl(name: string, fileName?: string): string {
  return `${FILES}${encodeURIComponent(name)}?download=${encodeURIComponent(fileName || name)}`;
}

/* ---------- 尺寸和大小 ---------- */

/** 大小的写法（同核心给界面的 size）：不到 1 KB 写「860 B」；不到 1 MB 写 KB，不到 10 KB 带一位小数（「3.2 KB」），否则取整（「245 KB」）；
    再大写 MB，带一位小数（「12.4 MB」）。末尾的 .0 去掉；四舍五入进到下一档时照下一档写 */
export function formatBytes(bytes: number): string {
  const kb = 1024;
  const mb = kb * 1024;
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < kb) return `${Math.round(bytes)} B`;
  if (bytes < mb) {
    const tenths = Math.round((bytes / kb) * 10) / 10;
    if (tenths < 10) return `${oneDecimal(tenths)} KB`;
    const whole = Math.round(bytes / kb);
    if (whole < 1024) return `${whole} KB`;
  }
  return `${oneDecimal(Math.round((bytes / mb) * 10) / 10)} MB`;
}
function oneDecimal(v: number): string {
  const t = v.toFixed(1);
  return t.endsWith('.0') ? t.slice(0, -2) : t;
}

/** 看图层的「尺寸和大小」一行：「1280 × 960 · 245 KB」；大小没取到时只写尺寸，宽高没有时只写大小，都没有是 undefined */
export function sizeLine(width?: number, height?: number, bytes?: number): string | undefined {
  const dims = width && height ? `${width} × ${height}` : '';
  const size = bytes !== undefined ? formatBytes(bytes) : '';
  return [dims, size].filter(Boolean).join(' · ') || undefined;
}

/** 取回来的详情和这一次打开以来收到的这张图的事件合在一起：事件是取详情的请求发出以后才收到的，说的是更新的状态（写好了、写不出、此刻没有描述），
    不管谁先到都以事件为准；事件没带描述就是没有描述，不用取回来的那份。没有收到过事件时原样 */
export function settleDetail(got: ImageDetail, event?: ImageDescriptionEvent): ImageDetail {
  if (!event) return got;
  const settled: ImageDetail = { ...got };
  delete settled.description;
  if (event.description) settled.description = event.description;
  return settled;
}

/** 一张图的详情在看图层里的状态：还在取、取失败（可能有这次打开之前取过的）、取到了 */
export type DetailEntry =
  | { state: 'loading'; detail?: ImageDetail }
  | { state: 'error'; detail?: ImageDetail }
  | { state: 'ok'; detail: ImageDetail };

/** 收到这张图的描述事件：不管详情在什么状态（还在取、取失败、取到了）都按事件换上描述，口径同 settleDetail。
    取失败又没有旧详情时只有描述（大小记 0，看图层按没有大小处理） */
export function settleEntry(entry: DetailEntry, event: ImageDescriptionEvent): DetailEntry {
  const detail = settleDetail(entry.detail ?? { bytes: 0 }, event);
  return entry.state === 'ok' ? { state: 'ok', detail } : { state: entry.state, detail };
}

/* ---------- 时间 ---------- */

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

/** 资料卡里的时刻：今天写「今天 19:24」，别的是「带钟点」的写法（昨天 21:05、12-06 16:48、2025-11-02 20:13） */
export function stampOf(iso: string, now: number = Date.now()): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '';
  if (sameDay(t, new Date(now))) return `今天 ${pad2(t.getHours())}:${pad2(t.getMinutes())}`;
  return formatTimeAt(t, now);
}

/* ---------- 资料卡里的字 ---------- */

/** 人的卡片里头部下面的几行：用户名（有的话）、ID（还不知道时不写，按用户名找人、没取回来的时候），各带一个复制钮 */
export function personRows(id: string | undefined, username?: string): ProfileRow[] {
  const rows: ProfileRow[] = [];
  if (username)
    rows.push({
      value: username,
      mono: true,
      copy: { text: username, label: DETAIL_TEXT.copyUsername },
    });
  if (id)
    rows.push({
      name: DETAIL_TEXT.idName,
      value: id,
      mono: true,
      copy: { text: id, label: DETAIL_TEXT.copyId },
    });
  return rows;
}

/** 私聊的会话标题「与 小雨 的私聊」里对方的名字；不是这个写法时原样 */
export function peerNameOf(title: string): string {
  return /^与 (.+) 的私聊$/.exec(title)?.[1] ?? title;
}

/** 人的统计：说过话三行，没说过一行 */
export function personStats(here: PersonCard['here'], now: number = Date.now()): string[] {
  if (!here.messages) return [DETAIL_TEXT.hereNone];
  const out = [DETAIL_TEXT.hereMessages(here.messages)];
  if (here.firstAt) out.push(DETAIL_TEXT.hereFirst(stampOf(here.firstAt, now)));
  if (here.lastAt) out.push(DETAIL_TEXT.hereLast(stampOf(here.lastAt, now)));
  return out;
}

/** 群的统计：消息数和说话的人数一行，最早的一条一行（没有就不写） */
export function groupStats(card: GroupCard, now: number = Date.now()): string[] {
  const out = [DETAIL_TEXT.groupMessages(card.messages, card.speakers)];
  if (card.firstAt) out.push(DETAIL_TEXT.groupFirst(stampOf(card.firstAt, now)));
  return out;
}

/** 找不到的用户：卡片的标题写「@xxx」 */
export const atName = (username: string): string => `@${username}`;
