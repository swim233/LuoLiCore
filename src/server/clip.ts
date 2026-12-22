/**
 * 给面板看的一句话截短：最多 max 个字符（按 Unicode 字符计，不切开 emoji 这类代理对），截了以「…」结尾，
 * 「…」算在 max 里
 */
export function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}

/** 开头 max 个字符（UTF-16 单位，与工具结果长度的口径相同）；不在代理对中间切开 */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = /[\uD800-\uDBFF]/.test(text[max - 1] ?? '') ? max - 1 : max;
  return text.slice(0, end);
}
