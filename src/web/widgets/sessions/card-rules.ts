import type { Form } from '../types';

/* 「会话」桌面卡片上算出来的几样，纯逻辑（画法在 SessionsCard.tsx，样式在 styles/sessions-card.css）：
   大字是什么、放在最前面的几个会话、列表里剩下哪些、卡片按宽高排成哪一种。 */

/** 会话里用到的几个字段（数据是 db 里的 Conversation，测试里只给这几个） */
export interface ConvLike {
  id: string;
  lastAt: string;
  unread: number;
}

/** 最前面放几个会话：小形态下面的三行，大形态上面的三个格子 */
export const TOP_N = 3;

/** 未读数：各会话的未读之和 */
export const unreadTotal = (convs: readonly ConvLike[]): number =>
  convs.reduce((n, c) => n + c.unread, 0);

/** 大字是什么：有未读时是未读数，没有时是会话数 */
export type HeroKind = 'unread' | 'count';
export const heroKind = (convs: readonly ConvLike[]): HeroKind =>
  unreadTotal(convs) > 0 ? 'unread' : 'count';
export const heroNumber = (convs: readonly ConvLike[], kind: HeroKind): number =>
  kind === 'unread' ? unreadTotal(convs) : convs.length;

const time = (c: ConvLike) => {
  const t = Date.parse(c.lastAt);
  return Number.isNaN(t) ? 0 : t;
};

/** 放在最前面的几个会话：有未读的排前（按最后一条消息的时间，新的在前），不够再用没有未读的补（同样按时间）。
    时间相同的保持原来的先后 */
export function topConvs<T extends ConvLike>(convs: readonly T[], n = TOP_N): T[] {
  const byTime = [...convs].sort((a, b) => time(b) - time(a));
  const unread = byTime.filter((c) => c.unread > 0);
  const read = byTime.filter((c) => c.unread <= 0);
  return [...unread, ...read].slice(0, n);
}
/** 大形态下面的列表：格子里没有的那些会话，照原来的顺序 */
export function restConvs<T extends ConvLike>(convs: readonly T[], tops: readonly T[]): T[] {
  const taken = new Set(tops.map((c) => c.id));
  return convs.filter((c) => !taken.has(c.id));
}

/* 卡片怎么排（按卡片内容区的宽高，不按尺寸的名字）：
   - small：小形态（1 列 × 1 行）：大字，下面三个会话，不滚动；
   - tiles：又宽又高（如 2×2）：上面一排三个格子，下面是其余会话的列表；
   - side：宽而矮（如 2×1、通栏）：左边大字，右边是全部会话的列表；
   - strip：窄的（如 1×2）：上面一条大字，下面是全部会话的列表。 */
export type CardLayout = 'small' | 'tiles' | 'side' | 'strip';
/** 宽的从多宽起、又高的从多高起（一格 232 + 格子下面至少放两行的列表） */
export const WIDE_FROM = 520;
export const TALL_FROM = 322;
export function layoutOf(form: Form, width: number, height: number): CardLayout {
  if (form === 'small') return 'small';
  if (width >= WIDE_FROM) return height >= TALL_FROM ? 'tiles' : 'side';
  return 'strip';
}

/** 头像里的字：标题的第一个字（按码点取，不把一个字劈成两半），标题是空的用 fallback */
export function avatarChar(title: string, fallback = '·'): string {
  const ch = [...title.trim()][0];
  return ch ?? fallback;
}
