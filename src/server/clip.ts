/**
 * 给面板看的一句话截短：最多 max 个字符（按 Unicode 字符计，不切开 emoji 这类代理对），截了以「…」结尾，
 * 「…」算在 max 里
 */
export function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}
