/* 复制图片到剪贴板（看图层的「复制图片」钮）。调用时才碰 DOM，加载时不碰。
   - canCopyImage：浏览器让写剪贴板图片才有钮：安全上下文（https、localhost）而且有 ClipboardItem 和 navigator.clipboard.write；
   - copyImage：取图（fetch，data:、blob:、同源的都行；跨域又没有 CORS 头的取不到，返回 false）；剪贴板只认 PNG，
     所以不是 PNG 的（JPEG、WebP、SVG……）先画到 canvas 上再转成 PNG。ClipboardItem 里放的是还没算完的 Promise，
     点击时的「用户操作」才不会在取图、转码的等待里过期。成功返回 true。 */
export function canCopyImage(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext === true &&
    typeof ClipboardItem !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.write === 'function'
  );
}

/** 这种类型要先转成 PNG 才能写剪贴板 */
export const needsPng = (mime: string): boolean => mime.toLowerCase() !== 'image/png';

async function toPng(src: string): Promise<Blob> {
  const res = await fetch(src);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  if (!needsPng(blob.type)) return blob;
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth || 300;
    const h = img.naturalHeight || 150;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no canvas');
    ctx.drawImage(img, 0, 0, w, h);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob'))), 'image/png'),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function copyImage(src: string): Promise<boolean> {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': toPng(src) })]);
    return true;
  } catch {
    return false;
  }
}
