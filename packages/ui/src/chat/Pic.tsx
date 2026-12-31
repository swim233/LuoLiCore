import { useState } from 'react';
import type { CSSProperties } from 'react';
import { IconImage } from '../icons';
import { useLabels } from './labels';
import { PicMotion } from './PicMotion';
import type { ChatLabels } from './labels';
import type { ChatImage } from './types';

/* 真实的图片：用服务给的地址（/api/files/…）显示，按原图比例占位（宽高已知时不会在加载后把列表顶开）。
   文件已经不在了（服务给 null）、或者加载失败，显示「图片已丢失」。
   box：放得下它的方框的边长（默认 264；小的地方用小的）；宽高不知道时用 fallback（宽, 高）；「图片已丢失」「图片」两句话用 labels 换。
   onOpen：给了，这张图就是一个按钮（整个小图是 <button class="ll-pic" data-open>，Tab 走得到，读屏名字 labels.imageOpen，悬停手形），点了调它；
   openMark 写在这个按钮的 data-ll-open 上（气泡按它找「这张小图此刻在页面上的哪里」，见 open-groups.ts）。「图片已丢失」的不能点。
   sticker：贴纸，不看 box，最长边一律是 STICKER，没有底、边和圆角。motion：动态、视频贴纸的原文件，给了就在缩略图上面播（pic-motion.ts），大小和位置不变 */
const BOX = 264;
/* 贴纸的最长边：小的放大、大的缩小（动态贴纸的缩略图只有 128） */
const STICKER = 160;

export function Pic({
  info,
  name,
  box = BOX,
  fallback,
  labels,
  onOpen,
  openMark,
  sticker,
  motion,
}: {
  info: ChatImage | null | undefined;
  name?: string;
  box?: number;
  fallback?: [number, number];
  labels?: Partial<ChatLabels>;
  onOpen?: () => void;
  openMark?: string;
  sticker?: boolean;
  motion?: ChatImage['motion'];
}) {
  const [bad, setBad] = useState(false);
  const L = useLabels(labels);
  if (!info || bad)
    return (
      <span className="ll-pic" data-lost="" role="img" aria-label={L.imageLost}>
        <IconImage />
        <span>{L.imageLost}</span>
      </span>
    );
  const style: CSSProperties = {};
  if (info.width && info.height) {
    const { width, height } = info;
    const k = sticker ? STICKER / Math.max(width, height) : Math.min(1, box / width, box / height);
    style.width = Math.max(1, Math.round(width * k));
    style.height = Math.max(1, Math.round(height * k));
  } else if (sticker) {
    style.width = STICKER;
    style.height = STICKER;
  } else if (fallback) {
    style.width = fallback[0];
    style.height = fallback[1];
  }
  const img = (
    <img
      src={info.src}
      alt={name || L.image}
      decoding="async"
      draggable={false}
      onError={() => setBad(true)}
    />
  );
  const stickerMark = sticker ? '' : undefined;
  const body = (
    <>
      {img}
      {motion && <PicMotion src={motion.src} kind={motion.kind} />}
    </>
  );
  if (onOpen)
    return (
      <button
        type="button"
        className="ll-pic"
        data-open=""
        data-sticker={stickerMark}
        data-ll-open={openMark}
        style={style}
        aria-label={name ? `${L.imageOpen}：${name}` : L.imageOpen}
        onClick={onOpen}
      >
        {body}
      </button>
    );
  return (
    <span className="ll-pic" data-sticker={stickerMark} style={style}>
      {body}
    </span>
  );
}
