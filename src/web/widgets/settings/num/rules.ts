/* 设置里数字框、滑杆的算法：按一下走到哪、滑杆两头在哪、打的字算什么数。控件在 num/ 下另几个文件里 */

const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

/** 走 d 步，停在步长的整数倍上：步长 10 时，128 往上一步是 130 */
export const stepTo = (v: number, d: number, step: number) =>
  ((d > 0 ? Math.floor(v / step + 1e-9) : Math.ceil(v / step - 1e-9)) + d) * step;

/** 数字框一步多少：不到 100 走 1，100 起走 10，一万起走 1000。往下走时看走完以后在哪一段，加一下再减一下回到原处 */
export function boxStep(v: number, d: number): number {
  const at = d < 0 ? v - 1 : v;
  return at >= 10_000 ? 1000 : at >= 100 ? 10 : 1;
}

export interface NumRange {
  min: number;
  max: number;
  /** 不写时由 boxStep 定 */
  step?: number;
  /** 能空着的（「不限」），空着时往上走到的第一个数 */
  first?: number;
}

/**
 * 数字框走一步。null 是空着，排在最小的数下面：从空着往上先到 first，没再动过（fresh）就往下，回到空着；
 * 减到最小以后再单按一下也回到空着，按住连着减的（held）停在最小
 */
export function boxNext(
  v: number | null,
  d: number,
  { min, max, step, first }: NumRange,
  { held = false, fresh = false } = {},
): number | null {
  if (v === null) return d > 0 ? (first ?? min) : null;
  if (d < 0 && first !== undefined && !held && (v <= min || (fresh && v === first))) return null;
  /* 存着的值可能本来就在范围外面：往里走照样走，不一下跳到边上 */
  return clamp(stepTo(v, d, step ?? boxStep(v, d)), Math.min(min, v), Math.max(max, v));
}

/** 滑杆两头是多少、一格多少。打字可以超出两头，仍受设置自己的上下限管 */
export interface SlideSpec {
  lo: number;
  hi: number;
  step: number;
}

/**
 * 核心服务的整数项里用滑杆的（键是设置的名字）。两头照常用的范围定，不是上下限；
 * 压缩阈值按 k token 算（见 ../rows.tsx 的 scale）
 */
export const SLIDES: Record<string, SlideSpec> = {
  LUOLI_MAX_RETRIES: { lo: 0, hi: 10, step: 1 },
  LUOLI_FIRST_CHUNK_TIMEOUT: { lo: 5, hi: 300, step: 5 },
  LUOLI_CHUNK_TIMEOUT: { lo: 5, hi: 300, step: 5 },
  LUOLI_MAX_STEPS: { lo: 2, hi: 100, step: 1 },
  LUOLI_REPLY_TIMEOUT: { lo: 30, hi: 1800, step: 30 },
  LUOLI_TOOL_TIMEOUT: { lo: 10, hi: 300, step: 10 },
  LUOLI_TOOL_HISTORY_CHARS: { lo: 500, hi: 20_000, step: 500 },
  LUOLI_IDLE_MINUTES: { lo: 10, hi: 720, step: 10 },
  LUOLI_COMPRESS_TOKENS: { lo: 10, hi: 1000, step: 10 },
  LUOLI_KEEP_MESSAGES: { lo: 1, hi: 100, step: 1 },
  LUOLI_SUMMARY_MAX_CHARS: { lo: 500, hi: 5000, step: 100 },
  LUOLI_TELEGRAM_WAIT_SECONDS: { lo: 1, hi: 60, step: 1 },
  LUOLI_TELEGRAM_MAX_WAIT_SECONDS: { lo: 1, hi: 120, step: 1 },
  LUOLI_TELEGRAM_STALE_MINUTES: { lo: 10, hi: 720, step: 10 },
};
/** 各服务的「监听最短间隔」：上限是一周，常用的只在一小时里 */
export const INTERVAL_SLIDE: SlideSpec = { lo: 1, hi: 60, step: 1 };

/** 上限是下限的这么多倍以内才用滑杆：再大的，一格走的太多，不如打字 */
const SLIDE_SPAN = 100;
/** 插件的整数项：两头都有、差得不太多的用滑杆，两头就是上下限；步长没写时按范围取一个整的 */
export function slideOf(
  min: number | undefined,
  max: number | undefined,
  step?: number,
): SlideSpec | undefined {
  if (min === undefined || max === undefined || max <= min) return undefined;
  if (max / Math.max(1, min) > SLIDE_SPAN) return undefined;
  const nice = 10 ** Math.max(0, Math.floor(Math.log10((max - min) / 90)));
  return { lo: min, hi: max, step: step ?? nice };
}

/** 滑杆上的一处（0 到 1）是哪个数：停在格子上，不出两头 */
export const slideAt = (p: number, { lo, hi, step }: SlideSpec) =>
  clamp(lo + Math.round((p * (hi - lo)) / step) * step, lo, hi);
/** 一个数在滑杆上的哪里（0 到 1），出了两头的停在头上 */
export const slidePos = (v: number, { lo, hi }: SlideSpec) => clamp((v - lo) / (hi - lo), 0, 1);

/** 打的字只留数字；decimal 时还能有一个小数点、最多三位小数 */
export function cleanDigits(text: string, decimal: boolean): string {
  if (!decimal) return text.replace(/\D/g, '');
  const [whole = '', ...rest] = text.replace(/[^\d.]/g, '').split('.');
  return rest.length ? `${whole}.${rest.join('').slice(0, 3)}` : whole;
}
/** 打完的字是什么数：空的、只有一个点的是 null */
export function typedNumber(text: string): number | null {
  const n = parseFloat(text);
  return Number.isFinite(n) ? n : null;
}
