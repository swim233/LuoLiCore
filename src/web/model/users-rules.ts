import type { TelegramUser } from '../../server/types';
import { peerNameOf } from './detail-rules';

/* 选人（允许私聊的用户、所有者、登录通知）的纯逻辑：列表里的人、搜索、按群筛选、直接添加的 id、一次画几个、撤销移出时放回哪里。
   不碰界面和网络；取名单和改设置在 users.ts。 */

/** 列表里的一个人。没有发言记录的没有 user；name 是私聊会话的名称里对方的名字（有会话的话） */
export interface Person {
  id: string;
  user?: TelegramUser;
  name?: string;
}

/** 核心服务给的是会话名「与 X 的私聊」，只要 X */
const peerIn = (names: Readonly<Record<string, string>>, id: string): string | undefined =>
  names[id] === undefined ? undefined : peerNameOf(names[id]);

export const personOf = (
  id: string,
  users: readonly TelegramUser[],
  names: Readonly<Record<string, string>>,
): Person => ({ id, user: users.find((u) => u.id === id), name: peerIn(names, id) });

export const nameOf = (p: Person): string => p.user?.name ?? p.name ?? p.id;

/** 发过言的用户照接口给的次序（最近发言的在前），后面是只在 ids 里、没有记录的 */
export function everyone(
  users: readonly TelegramUser[],
  ids: readonly string[],
  names: Readonly<Record<string, string>>,
): Person[] {
  const known = new Set(users.map((u) => u.id));
  return [
    ...users.map((user) => ({ id: user.id, user, name: peerIn(names, user.id) })),
    ...[...new Set(ids)]
      .filter((id) => id && !known.has(id))
      .map((id) => ({ id, name: peerIn(names, id) })),
  ];
}

/** 显示名、用户名（带不带 @ 都行）、id 里有搜索词，不分大小写 */
export function matches(p: Person, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  if (p.id.includes(s)) return true;
  if (nameOf(p).toLowerCase().includes(s)) return true;
  const username = p.user?.username?.toLowerCase().replace(/^@/, '');
  return username !== undefined && username.includes(s.replace(/^@/, ''));
}

/** 筛选里「私聊过的用户」的值：不会和会话编号撞上 */
export const CONTACTED = ':contacted';

/** 私聊过、还没允许的：名字后面标「私聊过」，筛选里单列一项。已经允许的不算：接口只记没允许时的私聊，算进去会像漏了人 */
export const isContacted = (user: TelegramUser | undefined, allowed: readonly string[]): boolean =>
  !!user?.contacted && !allowed.includes(user.id);

/** 在不在筛选里：空串是全部，CONTACTED 见 isContacted，别的是在那个群里发过言 */
export const inConv = (p: Person, conv: string, allowed: readonly string[]): boolean =>
  !conv ||
  (conv === CONTACTED ? isContacted(p.user, allowed) : !!p.user?.conversationIds.includes(conv));

/** 搜的是一个至少 5 位、谁都不是的数字：可以直接添加的 id */
export function newIdOf(all: readonly Person[], q: string): string | undefined {
  const s = q.trim();
  return /^[1-9]\d{4,}$/.test(s) && !all.some((p) => p.id === s) ? s : undefined;
}

/** 按群筛选的选项：titleOf 只给群返回名称（私聊、已经没有的会话不列）；人多的在前 */
export function convOptions(
  users: readonly TelegramUser[],
  titleOf: (conversationId: string) => string | undefined,
): { id: string; title: string; n: number }[] {
  const count = new Map<string, number>();
  for (const u of users)
    for (const id of u.conversationIds) count.set(id, (count.get(id) ?? 0) + 1);
  return [...count]
    .flatMap(([id, n]) => {
      const title = titleOf(id);
      return title === undefined ? [] : [{ id, title, n }];
    })
    .sort((a, b) => b.n - a.n);
}

/* ---------- 要列哪些人 ---------- */

/** 三项设置：允许私聊的用户、所有者（owner）、登录通知 */
export type Role = 'allowed' | 'owner' | 'notify';

export interface ListInput {
  role: Role;
  users: readonly TelegramUser[];
  names: Readonly<Record<string, string>>;
  /** 允许私聊的用户 */
  allowed: readonly string[];
  /** owner、登录通知现在是谁；没有是空串 */
  single: string;
  q: string;
  /** 按群筛选；空串是全部 */
  conv: string;
}

/** chosen 是已经选着的，seen 是其中搜索、筛选以后还列的；rest 是可添加的；newId 是能直接添加的 id */
export function listOf({ role, users, names, allowed, single, q, conv }: ListInput): {
  chosen: Person[];
  seen: Person[];
  rest: Person[];
  newId: string | undefined;
} {
  const ids = role === 'allowed' ? allowed : single ? [single] : [];
  const chosen = ids.map((id) => personOf(id, users, names));
  const all = everyone(users, [...allowed, ...ids], names);
  // 登录通知只能在允许私聊的用户里选；另两项是发过言的，加上允许私聊、没发过言的（漏了的话他们搜不到，又不能按 id 直接添加）
  const pool = role === 'notify' ? all.filter((p) => allowed.includes(p.id)) : all;
  const hit = (p: Person) => matches(p, q) && inConv(p, conv, allowed);
  return {
    chosen,
    seen: chosen.filter(hit),
    rest: pool.filter((p) => !ids.includes(p.id) && hit(p)),
    newId: role === 'notify' ? undefined : newIdOf(all, q),
  };
}

/**
 * 小面板列哪些人（所有者、登录通知）。现在设着的人顶上那一行已经有了，没搜索时不列；搜索时他在本来的位置
 */
export function popRows(input: Omit<ListInput, 'conv'>): {
  rows: Person[];
  newId: string | undefined;
} {
  const { users, names, allowed, single, q } = input;
  const { seen, rest, newId } = listOf({ ...input, conv: '' });
  if (!q.trim()) return { rows: rest, newId };
  const hit = new Set([...seen, ...rest].map((p) => p.id));
  const all = everyone(users, [...allowed, ...(single ? [single] : [])], names);
  return { rows: all.filter((p) => hit.has(p.id)), newId };
}

/* ---------- 一次画几个 ---------- */

/** 没搜索、没筛选、没点过「显示更多」时先列几个 */
const FIRST = 8;
/** 之后一次最多再画几个 */
const PAGE = 50;

/** 可添加的画几个：pages 是点「显示更多」到了第几页 */
export const shownCount = (pages: number, searching: boolean): number =>
  pages ? pages * PAGE : searching ? PAGE : FIRST;

/** 点了一次「显示更多」以后的页数 */
export const nextPages = (pages: number, searching: boolean): number =>
  shownCount(pages, searching) < PAGE ? 1 : shownCount(pages, searching) / PAGE + 1;

/* ---------- 撤销移出 ---------- */

/**
 * 把 id 放回名单：before 是移出它之前的名单，now 是现在的（别人可能又加了、移了）。放在原来前面、现在还在的那个人后面；
 * 前面的都不在了，放在原来后面、现在还在的那个人前面。已经在里面时照原样
 */
export function putIdBack(now: readonly string[], before: readonly string[], id: string): string[] {
  if (now.includes(id)) return [...now];
  const at = before.indexOf(id);
  const prev = before
    .slice(0, at)
    .reverse()
    .find((x) => now.includes(x));
  const next = before.slice(at + 1).find((x) => now.includes(x));
  const to = prev ? now.indexOf(prev) + 1 : next ? now.indexOf(next) : now.length;
  return [...now.slice(0, to), id, ...now.slice(to)];
}
