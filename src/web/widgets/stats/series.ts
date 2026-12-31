import type { BinKind, Bins, BinUnit } from './bins';
import { splitTokens } from './format';

/* 图里各根的数（纯函数）：从 bins.ts 分好的各根，变成画图要的几段和纵轴的顶。 */

/** 一种分法下的各根 */
export interface Series {
  kind: BinKind;
  unit: BinUnit;
  /** 一共几根；第一根有记录的；含现在的那一根（右边的都是还没到的） */
  n: number;
  first: number;
  now: number;
  /** 每一段各根的数。回复只有一段；token 是命中缓存、未命中（两段叠着）、输出（另起一根） */
  segs: readonly (readonly number[])[];
  /** 纵轴的顶 */
  top: number;
  bins: Bins;
}

/** 纵轴的顶：不到 10 取偶数，更大的取到 1、1.2、1.6、2、2.4、3、4、5、6、8 乘以 10 的几次方；至少 min。
    纵轴只标一半和顶，回复数取这些数时一半也是整数 */
export function axisTop(max: number, min: number): number {
  if (!(max > min)) return min;
  if (max <= 10) return Math.ceil(max / 2) * 2;
  const p = 10 ** Math.floor(Math.log10(max));
  return [1, 1.2, 1.6, 2, 2.4, 3, 4, 5, 6, 8, 10].find((k) => k * p >= max - 1e-6)! * p;
}

export function seriesOf(bins: Bins, kind: BinKind): Series {
  const { list, unit, first, now } = bins;
  let segs: number[][];
  let tall: number[];
  if (kind === 'reply') {
    segs = [list.map((b) => b.replies)];
    tall = segs[0];
  } else {
    const parts = list.map((b) => splitTokens(b.tokens));
    segs = [parts.map((p) => p.hit), parts.map((p) => p.miss), parts.map((p) => p.out)];
    tall = parts.map((p) => Math.max(p.hit + p.miss, p.out));
  }
  const max = tall.slice(0, now + 1).reduce((a, v) => Math.max(a, v), 0);
  const top = axisTop(max, kind === 'reply' ? 2 : 1000);
  return { kind, unit, n: list.length, first, now, segs, top, bins };
}
