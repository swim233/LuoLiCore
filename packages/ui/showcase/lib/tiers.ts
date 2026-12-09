import { cssVar } from './css-read';
import { tokenNames } from './tokens-src';

/* 刻度的档位：从页面上读（tokens.css 里的 --ll-text-*、--ll-space-*、--ll-radius-* 这些），所以改了 tokens.css，刻度页跟着变 */
export interface Tier {
  /** 变量名，如 --ll-text-md */
  name: string;
  px: number;
}

/** '11px' → 11；'999px' → 999；别的写法（em、var……）返回 null */
export function parsePx(v: string): number | null {
  const m = /^(-?\d*\.?\d+)px$/.exec(v.trim());
  return m ? Number(m[1]) : null;
}

/** 读一组档位：从 tokens.css（页面的样式表）里按名字挑出这一组变量，值取页面上的计算值；不是 px 的丢掉 */
export function readTiers(match: (name: string) => boolean): Tier[] {
  const out: Tier[] = [];
  for (const name of (tokenNames() ?? []).filter(match)) {
    const px = parsePx(cssVar(name));
    if (px != null) out.push({ name, px });
  }
  return out.sort((a, b) => a.px - b.px);
}

/** 专用值（不并到档位上，也不算档位）：窗口的圆角、光面的圆角、气泡的各个值、统计数字的两个大字号 */
export const isDedicated = (name: string) =>
  /^--ll-(radius-window|radius-lit|bubble-|text-figure)/.test(name);

export const textTiers = () => readTiers((n) => n.startsWith('--ll-text-') && !isDedicated(n));
export const spaceTiers = () => readTiers((n) => n.startsWith('--ll-space-'));
/** 圆角的档位；窗口的 22（--ll-radius-window）、光面的 26（--ll-radius-lit）是专用值，不在里面 */
export const radiusTiers = () => readTiers((n) => n.startsWith('--ll-radius-') && !isDedicated(n));

/** 字号的专用值：名字 → 页面上读到的 px（统计数字的 28 和 42） */
export function dedicatedText(): Tier[] {
  return readTiers((n) => n.startsWith('--ll-text-') && isDedicated(n));
}
