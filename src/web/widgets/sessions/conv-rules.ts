import { formatTimeAt } from '@luoli/ui/controls';
import { convNameOf } from '../../model/conv-kind';
import { STATE_TEXT } from '../../model/status';
import type { State } from '../../model/status';
import type { ConvKind } from '../../model/types';

/* 「会话」部件的纯逻辑，不碰界面：会话的数据取到过没有、未读数、左列的筛选和搜索、当前会话是哪个、名字下面写什么、哪些消息带头像和名字。 */

/** 当前会话要用到的会话字段（列表是 db.sorted()：按最后一条消息的时间，新的在前） */
interface PvConv {
  id: string;
  unread: number;
}

/** 会话的数据取到过没有：连上着就是取到了；连不上时看手上有没有（取到过的，连不上时手上这一份留着，列表、时间线照常显示；
    第一次取就连不上的没有，显示读取失败）。phase 是和核心服务的连接，hasData 是数据层里有没有取到过的数据 */
export const convsLoaded = (phase: 'loading' | 'ready' | 'down', hasData: boolean): boolean =>
  phase === 'ready' || hasData;

/** 未读数：各会话的未读之和 */
export const unreadTotal = (convs: readonly { unread: number }[]): number =>
  convs.reduce((n, c) => n + c.unread, 0);

/** 左列筛选的几项，按这个次序排。种类是「其他」的会话只在「全部」里 */
export const FILTERS = ['all', 'group', 'private', 'web', 'cli'] as const;
export type ConvFilter = (typeof FILTERS)[number];

/** 左列里留哪些会话：种类合筛选，显示的名字里有搜索的字（不分大小写，搜索的字前后的空格不算）。次序不变 */
export function filterConvs<C extends { title: string; kind: ConvKind }>(
  convs: readonly C[],
  { kind, text }: { kind: ConvFilter; text: string },
): readonly C[] {
  const word = text.trim().toLowerCase();
  if (kind === 'all' && !word) return convs;
  return convs.filter(
    (c) =>
      (kind === 'all' || c.kind === kind) &&
      (!word || convNameOf(c.title, c.kind).toLowerCase().includes(word)),
  );
}

/** 页面刚打开时选中哪个：列表里排在最前面、有未读的那个；都没有未读就是排在最前面（最近有消息）的那个；没有会话是 null */
export function defaultConv(convs: readonly PvConv[]): string | null {
  return (convs.find((c) => c.unread > 0) ?? convs[0])?.id ?? null;
}

/** 当前会话只有这一个。写一个新对话（isNew）时没有；用户选过的（还在列表里）就是它；
    没选过、选过的已经不在了，用默认的。别的会话来了新消息不会换：默认的选出来以后由界面记进状态里，之后只随用户的选择变（sessionsState.ts） */
export function currentOf(
  convs: readonly PvConv[],
  st: { cur: string | null; isNew: boolean },
): string | null {
  if (st.isNew) return null;
  return st.cur && convs.some((c) => c.id === st.cur) ? st.cur : defaultConv(convs);
}

/** 会话名下面的一行：她在这个会话里忙着时是状态，不忙时是上次回复。last 是上次回复的时间，没有是 null；
    known 是手上的消息取到了没有：没取到就先空着，免得先写「空闲」、取到以后又换成时间 */
export function convSub(
  { state, last, known }: { state?: State; last: number | null; known: boolean },
  now: number,
): string {
  if (state) return STATE_TEXT[state];
  if (last !== null) return `上次回复 ${formatTimeAt(last, now)}`;
  return known ? STATE_TEXT.idle : '';
}

/** 要不要写名字、放头像：群里要；别的会话平时只有两个人，不写，真有不止一个人说过话也写。
    who 是每条消息的发言人标识，洛璃的、事件是 undefined，没记是谁的是空的（不算一个人） */
export const namedIn = (kind: ConvKind, who: readonly (string | undefined)[]): boolean =>
  kind === 'group' || kind === 'other' || new Set(who.filter(Boolean)).size > 1;

/** 哪些消息带头像和名字：群友的消息里，同一个人连着说的只有第一条带。who 是每条消息的发言人标识，不是群友的消息（洛璃、自己、事件）是 null，
    这样的消息不带头像（它们的名字照旧在气泡上），也把一串断开。返回和 who 一样长，true 的是带头像的第一条 */
export function headOf(who: readonly (string | null)[]): boolean[] {
  return who.map((w, i) => w !== null && w !== who[i - 1]);
}
