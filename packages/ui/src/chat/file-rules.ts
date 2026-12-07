import type { ChatFile } from './types';

/* 她发出的文件（Files.tsx）的纯逻辑：时长怎么写、按种类和扩展名选图标和颜色、相册怎么排、缩放到方框里。
   库不算大小、不分组：一行类型和大小（meta）、分好的组都由用的项目给；这里只管画的时候要用的几样。 */

/** 扩展名，小写；没有就是空字符串 */
export function extOf(name: string): string {
  return /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
}

/** 时长的写法：「0:08」「3:25」，一小时以上「1:02:03」；负数、不是有限数按 0 */
export function fmtDur(ms: number): string {
  const s = Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1000)) : 0;
  const sec = String(s % 60).padStart(2, '0');
  if (s < 3600) return `${Math.floor(s / 60)}:${sec}`;
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${sec}`;
}

/** 文件卡片上的图标：按种类，文档再按扩展名（表格、代码、文本，认不出的是一张空白的纸） */
export type FileGlyph = 'image' | 'film' | 'music' | 'archive' | 'sheet' | 'code' | 'text' | 'file';

const SHEET = /^(xlsx?|ods|csv)$/;
const CODE = /^(json|html?|js|ts|py|css|xml|ya?ml)$/;
const TEXT = /^(pdf|docx?|odt|rtf|md|txt)$/;
const WORD = /^(docx?|odt|rtf)$/;
const SLIDE = /^(pptx?|odp)$/;

export function glyphOf(f: Pick<ChatFile, 'kind' | 'name'>): FileGlyph {
  switch (f.kind) {
    case 'image':
    case 'animation':
      return 'image';
    case 'video':
      return 'film';
    case 'audio':
      return 'music';
    case 'archive':
      return 'archive';
    default: {
      const e = extOf(f.name);
      if (SHEET.test(e)) return 'sheet';
      if (CODE.test(e)) return 'code';
      if (TEXT.test(e)) return 'text';
      return 'file';
    }
  }
}

/** 图标底色和图标的颜色：按种类，文档再按扩展名；写在元素的 data-tone 上，颜色在 files.css */
export type FileTone =
  'pdf' | 'word' | 'sheet' | 'slide' | 'zip' | 'text' | 'audio' | 'video' | 'image';

export function toneOf(f: Pick<ChatFile, 'kind' | 'name'>): FileTone {
  switch (f.kind) {
    case 'image':
    case 'animation':
      return 'image';
    case 'video':
      return 'video';
    case 'audio':
      return 'audio';
    case 'archive':
      return 'zip';
    default: {
      const e = extOf(f.name);
      if (e === 'pdf') return 'pdf';
      if (WORD.test(e)) return 'word';
      if (SHEET.test(e)) return 'sheet';
      if (SLIDE.test(e)) return 'slide';
      return 'text';
    }
  }
}

/* 相册：一行 6 份宽，每行几格按张数定（一格占 6 ÷ 几份）；每行的高度按这一行几格定（相册宽 300 时的像素） */
const ROWS: Record<number, number[]> = {
  2: [2],
  3: [1, 2],
  4: [2, 2],
  5: [2, 3],
  6: [3, 3],
  7: [1, 3, 3],
  8: [2, 3, 3],
  9: [3, 3, 3],
  10: [1, 3, 3, 3],
};
const ROW_H: Record<number, number> = { 1: 190, 2: 150, 3: 100 };

/** 相册每行几格；超过 10 张（库里不限，这里兜底）每行三格，最后一行不满 */
export function albumRows(n: number): number[] {
  if (n <= 0) return [];
  if (n === 1) return [1];
  return ROWS[n] ?? Array.from({ length: Math.ceil(n / 3) }, () => 3);
}

/** 一行 k 格时这一行的高度（像素） */
export const rowHeight = (k: number): number => ROW_H[k] ?? ROW_H[3]!;

/** 放进方框里：宽高已知时按原来的比例、只缩小不放大；宽高不知道时（视频常是这样）按默认的比例（宽, 高）放到刚好填满方框；至少 1 像素 */
export function fitBox(
  w: number | undefined,
  h: number | undefined,
  box: number,
  dflt: readonly [number, number],
): { width: number; height: number } {
  const [ow, oh] = w && h ? [w, h] : dflt;
  const k = Math.min(w && h ? 1 : Infinity, box / ow, box / oh);
  return { width: Math.max(1, Math.round(ow * k)), height: Math.max(1, Math.round(oh * k)) };
}
