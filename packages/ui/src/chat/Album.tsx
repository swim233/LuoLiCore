import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { IconImage, IconPlay, IconX } from '../icons';
import { albumRows, fmtDur, rowHeight } from './file-rules';
import type { ChatLabels } from './labels';
import { Download, VideoPlayer } from './media';
import type { OpenSpot } from './open-groups';
import type { ChatFile } from './types';

/* 相册：几张图、几个视频排成格子（怎么排在 file-rules.ts）。图点开看大图；视频在整个相册的位置上放大播放 */

/** 没有封面的视频用自己的第一帧（0.1 秒处，避开黑场）；地址里已经带了位置的照旧 */
const firstFrame = (src: string) => (src.includes('#') ? src : `${src}#t=0.1`);

function Cell({
  f,
  style,
  onPlay,
  inert,
  L,
  opener,
}: {
  f: ChatFile;
  style: CSSProperties;
  onPlay: (button: HTMLButtonElement) => void;
  /** 被放大的视频盖住了，键盘不再走到 */
  inert: boolean;
  L: ChatLabels;
  /** 标记写在格子上，不在透明的按钮上：看图层开着时藏的是整个格子 */
  opener?: OpenSpot;
}) {
  const [bad, setBad] = useState(false);
  const lost = bad || !f.src;
  const isVideo = f.kind === 'video';
  const open = !lost && !isVideo ? opener : undefined;
  return (
    <div
      className="ll-f-cell"
      style={style}
      data-kind={f.kind}
      data-ll-open={open?.mark}
      inert={inert || undefined}
    >
      {lost ? (
        <span className="ll-f-lost">
          <IconImage />
          {L.imageLost}
        </span>
      ) : isVideo && !f.poster ? (
        <video
          className="ll-f-thumb"
          src={firstFrame(f.src!)}
          preload="metadata"
          muted
          playsInline
          tabIndex={-1}
          aria-hidden="true"
        />
      ) : (
        <img
          src={isVideo ? f.poster : f.src}
          alt={f.name || L.image}
          decoding="async"
          draggable={false}
          onError={() => setBad(true)}
        />
      )}
      {open && (
        <button
          type="button"
          className="ll-f-open"
          aria-label={f.name ? `${L.imageOpen}：${f.name}` : L.imageOpen}
          onClick={open.open}
        />
      )}
      {isVideo && (
        <>
          <button
            type="button"
            className="ll-f-play"
            aria-label={L.filePlayOf(f.name)}
            title={L.filePlay}
            onClick={(e) => onPlay(e.currentTarget)}
          >
            <span>
              <IconPlay />
            </span>
          </button>
          {f.durationMs !== undefined && <span className="ll-f-dur">{fmtDur(f.durationMs)}</span>}
        </>
      )}
      <Download f={f} over L={L} />
    </div>
  );
}

/* 浏览器的「关闭请求」（Chrome 120 起），TypeScript 的 DOM 类型里还没有 */
interface CloseWatcherLike {
  onclose: (() => void) | null;
  destroy(): void;
}
function newCloseWatcher(): CloseWatcherLike | null {
  const C = (globalThis as { CloseWatcher?: new () => CloseWatcherLike }).CloseWatcher;
  return C ? new C() : null;
}

export function Album({
  files,
  L,
  openAt,
}: {
  files: ChatFile[];
  L: ChatLabels;
  /** 第几个文件怎么点开 */
  openAt?: (file: number) => OpenSpot | undefined;
}) {
  const rows = albumRows(files.length);
  /* 三张：左边一张大的，右边两张叠着 */
  const three = files.length === 3;
  const [theater, setTheater] = useState<ChatFile | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setTheater(null);
    const b = opener.current;
    if (b) requestAnimationFrame(() => b.focus({ preventScroll: true }));
  }, []);
  /* 放大时焦点进到视频里。浏览器自带的视频控件会把按键吃掉，页面收不到 Esc，所以再登记一个 CloseWatcher；
     收得到按键时由 onKeyDownCapture 处理，它 preventDefault 以后浏览器不再发关闭请求，不会收两次 */
  useEffect(() => {
    if (!theater) return;
    stage.current?.querySelector('video')?.focus({ preventScroll: true });
    const watcher = newCloseWatcher();
    if (!watcher) return;
    watcher.onclose = close;
    return () => watcher.destroy();
  }, [theater, close]);
  const cellAt = (at: number, style: CSSProperties) => {
    const f = files[at];
    return (
      f && (
        <Cell
          key={at}
          f={f}
          L={L}
          opener={openAt?.(at)}
          inert={!!theater}
          style={style}
          onPlay={(button) => {
            opener.current = button;
            setTheater(f);
          }}
        />
      )
    );
  };
  let i = 0;
  return (
    <div
      className="ll-f-grid"
      data-three={three ? '' : undefined}
      style={
        three ? undefined : { gridTemplateRows: rows.map((k) => `${rowHeight(k)}px`).join(' ') }
      }
    >
      {three
        ? files.map((_, at) => cellAt(at, {}))
        : rows.flatMap((k) =>
            Array.from({ length: k }, () => cellAt(i++, { gridColumn: `span ${6 / k}` })),
          )}
      {theater && (
        <div
          className="ll-f-theater"
          ref={stage}
          onKeyDownCapture={(e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            close();
          }}
        >
          <VideoPlayer f={theater} fill autoPlay />
          <button
            type="button"
            className="ll-f-close"
            aria-label={L.fileClose}
            title={L.fileClose}
            onClick={close}
          >
            <IconX />
          </button>
        </div>
      )}
    </div>
  );
}
