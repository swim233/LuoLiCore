import { pad2 } from '@luoli/ui/util';
import { abbrCount } from './format';

/* 数据统计两张图（回复、token）和卡片都要的小算法：现在这一小时、纵轴、虚线、钟点。全是纯函数，不碰 DOM。
   回复图的坐标在 ticks.ts，token 图的在 tokens.ts。 */

/** 现在这一小时收到 0～23 */
export const clampHour = (now: number) =>
  Math.min(23, Math.max(0, Math.floor(Number.isFinite(now) ? now : 0)));

/** 前 now + 1 项里最大的数（图只看到「现在」；没有数是 0） */
export function maxUpTo(values: readonly number[], now: number): number {
  let m = 0;
  for (let i = 0; i <= now; i++) m = Math.max(m, values[i] ?? 0);
  return m;
}

/** 纵轴数字里一个字符的宽（估计，11 号字） */
const CHAR_W = 7;
/** 纵轴左边按几个字符留：缩写最长四个字符（2.5M、600K、100M），到 1000M 才是五个 */
const AXIS_CHARS = 4;
/** 图左边留给纵轴数字的宽。gap 是数字和纵轴隔多远。回复和 token 两张图、各个范围、各种大小都是同一个值（切换时横线和时间轴不动），
    只有纵轴的顶到了五个字符才加宽 */
export function axisGutter(axisMax: number, gap: number): number {
  const chars = Math.max(AXIS_CHARS, ...[axisMax, axisMax / 2].map((v) => abbrCount(v).length));
  return gap + Math.ceil(chars * CHAR_W);
}

/** 纵轴的顶：回复图里最多的那一根向上取到偶数（至少 2），纵轴标 0、一半、顶，三个都是整数 */
export const axisTop = (max: number) => Math.max(2, Math.ceil(max / 2) * 2);

/** 虚线的 stroke-dasharray：线长 len，短划 dash、空 gap 按这个比例排，把空的宽度调一调，让两头正好都是短划（放不下两段时画实线） */
export function dashFit(len: number, dash: number, gap: number): string {
  const n = Math.round((len + gap) / (dash + gap));
  if (n < 2) return 'none';
  const g = (len - n * dash) / (n - 1);
  return `${dash} ${Math.max(0, +g.toFixed(4))}`;
}

/** 从 0 点起过了这么多分钟的钟面写法，如「14:20」；一天的结尾写「24:00」 */
export const clockLabel = (minutes: number) =>
  `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;

export interface HourTick {
  hour: number;
  x: number;
  label: string;
  /** 24:00 靠图的右边对齐，别的居中在钟点上 */
  anchor: 'middle' | 'end';
}
/** 时间轴的钟点：从 0 到 24 每隔 step 小时一个，钟面铺满 left 到 right */
export function hourTicks(step: number, left: number, right: number): HourTick[] {
  return Array.from({ length: 24 / step + 1 }, (_, i) => {
    const hour = i * step;
    return {
      hour,
      x: left + ((right - left) * hour) / 24,
      label: clockLabel(hour * 60),
      anchor: hour === 24 ? 'end' : 'middle',
    };
  });
}

/** 上端圆角的柱（SVG 的路径）：左边在 x、底在 base、宽 w、高 h；圆角不超过半宽和高 */
export function roundTopPath(
  x: number,
  base: number,
  w: number,
  h: number,
  radius: number,
): string {
  const f = (n: number) => +n.toFixed(2);
  const r = f(Math.min(radius, w / 2, h));
  const y = base - h;
  return (
    `M${f(x)} ${f(base)}V${f(y + r)}A${r} ${r} 0 0 1 ${f(x + r)} ${f(y)}` +
    `H${f(x + w - r)}A${r} ${r} 0 0 1 ${f(x + w)} ${f(y + r)}V${f(base)}Z`
  );
}

/** 纵轴的顶取整到 1、1.2、1.6、2、2.4、3、4、5、6、8 乘以 10 的几次方，至少 min */
export function niceTop(max: number, min = 1000): number {
  if (!(max > min)) return min;
  const p = 10 ** Math.floor(Math.log10(max));
  return [1, 1.2, 1.6, 2, 2.4, 3, 4, 5, 6, 8, 10].find((k) => k * p >= max)! * p;
}
