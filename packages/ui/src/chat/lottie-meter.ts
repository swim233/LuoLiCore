/* 数播放库实际用掉的量（纯逻辑）。几百字节的数据能让它在播的时候把图形乘出几百万份，撑满整个标签页合用的内存；
   照数据预先估总会漏掉某个乘数，所以在它真的去建的时候数（worker 里接在哪几处见 lottie-shim.ts、lottie.worker.ts）。 */

/** 一圈里最多用这么多。515 张真实贴纸最多约 48.6 万；撑到这个数时内存涨几百 MB */
export const MAX_UNITS = 1_000_000;

/** 播放库整组复制（重复器、预合成）都经过 JSON.stringify，复制出来这么多个字符记 1 份 */
const CHARS_PER_UNIT = 50;

/** 照复制的数据量记数的 JSON.stringify */
export function countingStringify<F extends (...args: never[]) => string | undefined>(
  stringify: F,
  add: (n: number) => void,
): F {
  return ((...args: never[]) => {
    const text = stringify(...args);
    if (text !== undefined) add(Math.ceil(text.length / CHARS_PER_UNIT));
    return text;
  }) as F;
}

export function createMeter(limit: number) {
  let used = 0;
  let over = false;
  let report = () => {};
  return {
    /** 记 n 份；超了就抛错。超过一次以后每次都抛：播放库自己接住以后也走不下去 */
    add(n: number) {
      used += n;
      if (!over && used > limit) {
        over = true;
        report();
      }
      if (over) throw new Error('lottie over budget');
    },
    /** 走完一圈清零 */
    lap() {
      if (!over) used = 0;
    },
    get over() {
      return over;
    },
    /** 头一次超的时候调 */
    onOver(fn: () => void) {
      report = fn;
    },
  };
}

export const meter = createMeter(MAX_UNITS);
