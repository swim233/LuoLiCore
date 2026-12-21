import type { CSSProperties } from 'react';

/* 缩略图：输入框里待发的图片（网页对话里用户自己拖进来的），src 是预览用的 blob 地址，按方块裁 */
export function Thumb({ src, name, size }: { src: string; name?: string; size: number }) {
  const style: CSSProperties = {
    '--tw': size + 'px',
    '--th': size + 'px',
    '--img': `url("${src}")`,
  };
  return <span className="thumb" role="img" aria-label={name || '图片'} style={style} />;
}
