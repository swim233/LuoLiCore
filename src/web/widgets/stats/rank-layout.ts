/* 排行里一行胶囊的几何和深浅，纯函数（用在 StatsRank.tsx）。长度的单位是像素。
   两种大小（全屏的右栏、桌面卡片）的数只在这里写，组件把它们作为变量交给 styles/stats-rank.css。 */
export interface RankSize {
  /** 行高；胶囊最短是包着头像的一个圆，直径同行高 */
  h: number;
  avatar: number;
  /** 头像离行的左边和上下 */
  inset: number;
  /** 头像和名字、名字和数字之间 */
  gap: number;
}
export const RANK_SIZE = {
  full: { h: 36, avatar: 28, inset: 4, gap: 10 },
  card: { h: 30, avatar: 24, inset: 3, gap: 8 },
} satisfies Record<string, RankSize>;

/** 数字右边留的空 */
export const END_PAD = 14;
/** 名字排在胶囊后面时离胶囊右端 */
export const BEHIND_GAP = 10;

/** 名字从哪开始 */
export const nameAt = (s: RankSize) => s.inset + s.avatar + s.gap;

/** 胶囊的宽：f 是回复数 ÷ 最多的那个（0 到 1） */
export const capWidth = (s: RankSize, row: number, f: number) => s.h + (row - s.h) * f;

/** inside：名字整个在胶囊里；behind：排在胶囊后面；across：两样都不行，仍从固定处开始，胶囊的边从字中间过 */
export type NamePlace = 'inside' | 'behind' | 'across';

/** name、num 是名字、数字（连同「次」）自然的宽；f 用最终的值，不用动画里走到一半的 */
export function placeName({
  size,
  row,
  f,
  name,
  num,
}: {
  size: RankSize;
  row: number;
  f: number;
  name: number;
  num: number;
}): NamePlace {
  const cap = capWidth(size, row, f);
  const at = nameAt(size);
  /* 名字最多显示到这里（数字左边），再长截断 */
  const end = row - END_PAD - num - size.gap;
  const shown = Math.min(name, end - at);
  if (at + shown + END_PAD <= cap) return 'inside';
  if (cap + BEHIND_GAP + name <= end) return 'behind';
  return 'across';
}

/** 胶囊颜色在两头之间的位置，0 到 1 */
export const capTone = (f: number) => Math.pow(Math.max(0, Math.min(1, f)), 0.8);
