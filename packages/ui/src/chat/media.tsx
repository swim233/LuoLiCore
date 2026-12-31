import { IconDownload } from '../icons';
import type { ChatLabels } from './labels';
import type { ChatFile } from './types';

/* 相册（Album.tsx）和她发出的文件（Files.tsx）共用的几样 */

/* 同一时刻只放一个：音频、视频一开始放，别的就暂停 */
let current: HTMLMediaElement | null = null;
export function claimPlayback(el: HTMLMediaElement) {
  if (current && current !== el && !current.paused) current.pause();
  current = el;
}

/** 下载：作为附件，不在页面里打开。over：压在图片、视频的角上 */
export function Download({ f, over, L }: { f: ChatFile; over?: boolean; L: ChatLabels }) {
  if (!f.download) return null;
  return (
    <a
      className="ll-f-dl"
      data-over={over ? '' : undefined}
      href={f.download}
      download={f.name}
      aria-label={L.fileDownload(f.name)}
      title={L.fileDownload(f.name)}
    >
      <IconDownload />
    </a>
  );
}

export function VideoPlayer({
  f,
  fill,
  autoPlay,
}: {
  f: ChatFile;
  /** 铺满外面的方框（放大播放时） */
  fill?: boolean;
  autoPlay?: boolean;
}) {
  return (
    <video
      className="ll-f-video"
      data-fill={fill ? '' : undefined}
      src={f.src}
      poster={f.poster}
      controls
      autoPlay={autoPlay}
      preload="metadata"
      playsInline
      onPlay={(e) => claimPlayback(e.currentTarget)}
    />
  );
}
