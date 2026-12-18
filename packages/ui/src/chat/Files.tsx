import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Chevron, Fold, Tag } from '../controls';
import {
  IconAlert,
  IconArchive,
  IconCode,
  IconDownload,
  IconFile,
  IconFileText,
  IconFilm,
  IconImage,
  IconMusic,
  IconPause,
  IconPlay,
  IconSheet,
  IconX,
} from '../icons';
import { albumRows, fitBox, fmtDur, glyphOf, rowHeight, toneOf } from './file-rules';
import type { FileGlyph } from './file-rules';
import type { ChatLabels } from './labels';
import { Pic } from './Pic';
import type { ChatFile, ChatFileGroup } from './types';

/* 气泡里她发出的文件（ChatPart 的 files 块，Bubble.tsx 在她调用工具的那个位置画它，代替工具那一行）。
   一块里有几组（ChatFileGroup，分组由用的项目给好），每组画法：
   - 相册（album，2 个以上、都有地址）：格子，按张数排两列、三列；视频格子上有播放的标记和时长，点了在整个相册的位置上放大播放；
   - 单独的图片、动图：同气泡里别处的图片（Pic）；单独的视频：浏览器自带的控件；
   - 音频：自己画的播放条（播放钮、名称、时间、进度）；
   - 文档、压缩包：紧凑的一行卡片（图标、文件名、「PDF · 2.4 MB」、下载钮），窄了排成两行；
   - 没保存的（没有 src，发出以后已经删了）：同一张卡片，右边是「未保存」标签，悬停是整句；相册里有没保存的，整个相册逐个画，没保存的每个一张卡片，有 src 的仍按自己的种类画。
   图片、视频的角上悬停才出下载的小钮（没有鼠标的设备上一直在）；图片上不显示文件名。
   点开看大图（open 给了才有）：单张的图片、动图（Pic 变成按钮）和相册里的图片格子（格子上盖一个透明的按钮，下载钮、播放钮压在它上面）能点，视频照旧原地播放；
   说明文字（纯文字，只有网址能点，由气泡画好传进来）紧贴在第一组下面；部分失败时最下面一行「n 个未发送」，展开看每个的原因。
   同一时刻只放一个：音频、视频一开始放，别的就暂停。
   库不认识发送方的数据：名称、一行类型和大小、地址、没发出去的那几行都由用的项目写好（types.ts 的 ChatFile）。 */

/** 一个文件块里能点开的图：第几组第几个文件 → 小图的标记和点了做什么；没有（不是能点的图、没给 open）是 undefined */
export type FileOpener = (
  group: number,
  file: number,
) => { mark: string; open: () => void } | undefined;

/* ---------- 同一时刻只放一个 ---------- */
let current: HTMLMediaElement | null = null;
function claimPlayback(el: HTMLMediaElement) {
  if (current && current !== el && !current.paused) current.pause();
  current = el;
}

/* ---------- 小部件 ---------- */
function Glyph({ glyph }: { glyph: FileGlyph }) {
  switch (glyph) {
    case 'image':
      return <IconImage />;
    case 'film':
      return <IconFilm />;
    case 'music':
      return <IconMusic />;
    case 'archive':
      return <IconArchive />;
    case 'sheet':
      return <IconSheet />;
    case 'code':
      return <IconCode />;
    case 'text':
      return <IconFileText />;
    default:
      return <IconFile />;
  }
}

/** 下载钮：作为附件下载，不在页面里打开。没有下载的地址就没有它。over：压在图片、视频的角上（悬停才出现） */
function Dl({ f, over, L }: { f: ChatFile; over?: boolean; L: ChatLabels }) {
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

/** 一张卡片：图标、名称、类型和大小；右边是下载钮，没保存的是「未保存」标签。名称悬停看全；窄了排成两行（files.css） */
function FileCard({ f, L }: { f: ChatFile; L: ChatLabels }) {
  const gone = !f.src;
  return (
    <div
      className="ll-f-card ll-inset"
      data-tone={toneOf(f)}
      data-gone={gone ? '' : undefined}
      title={gone ? L.fileGoneTip : undefined}
    >
      <div className="ll-f-in">
        <span className="ll-f-ic" aria-hidden="true">
          <Glyph glyph={glyphOf(f)} />
        </span>
        <span className="ll-f-name" title={f.name}>
          {f.name}
        </span>
        <span className="ll-f-meta">{f.meta}</span>
        {gone ? <Tag>{L.fileGone}</Tag> : <Dl f={f} L={L} />}
      </div>
    </div>
  );
}

/* ---------- 图片、视频、相册 ---------- */
function VideoPlayer({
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

/** 单独的图片（动图）或视频：最大 300 的方框里按原来的比例，角上悬停出下载钮 */
function SingleMedia({
  f,
  L,
  opener,
}: {
  f: ChatFile;
  L: ChatLabels;
  opener?: { mark: string; open: () => void };
}) {
  if (f.kind !== 'video')
    return (
      <span className="ll-f-media">
        <Pic
          info={{ src: f.src!, width: f.width, height: f.height }}
          name={f.name}
          box={300}
          labels={L}
          onOpen={opener?.open}
          openMark={opener?.mark}
        />
        <Dl f={f} over L={L} />
      </span>
    );
  const { width, height } = fitBox(f.width, f.height, 300, [16, 9]);
  return (
    <span className="ll-f-media ll-f-vbox" style={{ width, height }}>
      <VideoPlayer f={f} />
      <Dl f={f} over L={L} />
    </span>
  );
}

/** 视频格子没有封面时，用视频自己的第一帧（0.1 秒处，避开黑场）；地址里已经带了位置的照旧 */
const firstFrame = (src: string) => (src.includes('#') ? src : `${src}#t=0.1`);

/** 相册里的一格：图片，或视频的封面（中间一个播放的圆钮，左下角时长）。点播放交给外面（在整个相册的位置上放大播放）。图片读不到时写「图片已丢失」 */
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
  /** 放大播放时格子被盖住：不能再被键盘走到 */
  inert: boolean;
  L: ChatLabels;
  /** 图片格子点开看大图：透明的按钮盖满格子（读不到的格子没有）。小图的标记（data-ll-open）写在格子上，不在按钮上：看图层开着时藏的是整个格子，不只是上面的按钮 */
  opener?: { mark: string; open: () => void };
}) {
  const [lost, setLost] = useState(false);
  const isVideo = f.kind === 'video';
  return (
    <div
      className="ll-f-cell"
      style={style}
      data-kind={f.kind}
      data-lost={lost ? '' : undefined}
      data-ll-open={!lost && !isVideo && opener ? opener.mark : undefined}
      inert={inert || undefined}
    >
      {lost ? (
        <span className="ll-f-lost">{L.imageLost}</span>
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
          alt={f.name}
          decoding="async"
          draggable={false}
          onError={() => setLost(true)}
        />
      )}
      {!lost && !isVideo && opener && (
        <button
          type="button"
          className="ll-f-open"
          aria-label={`${L.imageOpen}：${f.name}`}
          onClick={opener.open}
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
            <IconPlay />
          </button>
          {f.durationMs !== undefined && <span className="ll-f-dur">{fmtDur(f.durationMs)}</span>}
        </>
      )}
      <Dl f={f} over L={L} />
    </div>
  );
}

/* CloseWatcher（Chrome 120 起有）：浏览器的「关闭请求」（Esc）；TypeScript 的 DOM 类型里还没有，这里只写用到的两样；没有这个接口的浏览器不登记 */
interface CloseWatcherLike {
  onclose: (() => void) | null;
  destroy(): void;
}
function newCloseWatcher(): CloseWatcherLike | null {
  const C = (globalThis as { CloseWatcher?: new () => CloseWatcherLike }).CloseWatcher;
  return C ? new C() : null;
}

/** 相册：一行 6 份宽，每行几格、多高按张数定（file-rules.ts）。视频点播放：整个相册的位置上放大播放（焦点进到视频里，空格播放、暂停），右上角「关闭」或 Esc 回到相册，焦点回到那个播放钮 */
function Grid({
  files,
  L,
  openAt,
}: {
  files: ChatFile[];
  L: ChatLabels;
  /** 第几个文件的开图方式 */
  openAt?: (file: number) => { mark: string; open: () => void } | undefined;
}) {
  const rows = albumRows(files.length);
  const [theater, setTheater] = useState<ChatFile | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setTheater(null);
    const b = opener.current;
    if (b) requestAnimationFrame(() => b.focus());
  }, []);
  /* 放大播放时：焦点进到视频里（点播放钮时焦点还在被盖住的那个钮上，Esc 和空格都够不着放大的视频）；
     再登记一个 CloseWatcher：浏览器自带的视频控件（点了它的钮或进度条、用 Tab 走进去以后）把按键和鼠标事件都吃了，页面收不到 Esc 的按键，
     但浏览器仍会把 Esc 当成「关闭请求」交给它。收到按键时（焦点在视频本身或「关闭」钮上）由下面的 onKeyDownCapture 处理，
     它 preventDefault，这时浏览器不再发关闭请求，不会收起两次 */
  useEffect(() => {
    if (!theater) return;
    stage.current?.querySelector('video')?.focus();
    const watcher = newCloseWatcher();
    if (!watcher) return;
    watcher.onclose = close;
    return () => watcher.destroy();
  }, [theater, close]);
  let i = 0;
  return (
    <div
      className="ll-f-grid"
      style={{ gridTemplateRows: rows.map((k) => `${rowHeight(k)}px`).join(' ') }}
    >
      {rows.flatMap((k) =>
        Array.from({ length: k }, () => {
          const at = i;
          const f = files[i++];
          return f ? (
            <Cell
              key={i}
              f={f}
              L={L}
              opener={openAt?.(at)}
              inert={!!theater}
              style={{ gridColumn: `span ${6 / k}` }}
              onPlay={(button) => {
                opener.current = button;
                setTheater(f);
              }}
            />
          ) : null;
        }),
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

/* ---------- 音频 ---------- */
function AudioPlayer({ f, L }: { f: ChatFile; L: ChatLabels }) {
  const el = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [t, setT] = useState(0);
  const [dur, setDur] = useState((f.durationMs ?? 0) / 1000);
  const p = dur ? Math.min(1, t / dur) : 0;
  const toggle = () => {
    const a = el.current;
    if (!a) return;
    if (a.paused) void a.play().catch(() => undefined);
    else a.pause();
  };
  return (
    <div className="ll-f-audio ll-inset" data-tone="audio">
      <audio
        ref={el}
        src={f.src}
        preload="metadata"
        onPlay={(e) => {
          claimPlayback(e.currentTarget);
          setPlaying(true);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setT(0);
        }}
        onTimeUpdate={(e) => setT(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) =>
          Number.isFinite(e.currentTarget.duration) && setDur(e.currentTarget.duration)
        }
      />
      <button
        type="button"
        className="ll-f-pp"
        aria-label={playing ? L.filePause : L.filePlay}
        onClick={toggle}
      >
        {playing ? <IconPause /> : <IconPlay />}
      </button>
      <div className="ll-f-ab">
        <div className="ll-f-abrow">
          <span className="ll-f-name" title={f.name}>
            {f.name}
          </span>
          <span className="ll-f-meta">
            {fmtDur(t * 1000)} / {fmtDur(dur * 1000)}
          </span>
        </div>
        <input
          className="ll-f-seek"
          type="range"
          min={0}
          max={1000}
          value={Math.round(p * 1000)}
          aria-label={f.name}
          style={{ '--p': `${p * 100}%` } as CSSProperties}
          onChange={(e) => {
            const a = el.current;
            if (a && dur) a.currentTime = (Number(e.target.value) / 1000) * dur;
          }}
        />
      </div>
      <Dl f={f} L={L} />
    </div>
  );
}

/* ---------- 一组 ---------- */
/** 逐个画的一个文件：没保存的是卡片；留着的按种类（图片、动图、视频、音频、卡片） */
function FileItem({
  f,
  L,
  opener,
}: {
  f: ChatFile;
  L: ChatLabels;
  opener?: { mark: string; open: () => void };
}) {
  if (!f.src) return <FileCard f={f} L={L} />;
  switch (f.kind) {
    case 'image':
    case 'animation':
    case 'video':
      return <SingleMedia f={f} L={L} opener={opener} />;
    case 'audio':
      return <AudioPlayer f={f} L={L} />;
    default:
      return <FileCard f={f} L={L} />;
  }
}

function FileGroup({
  g,
  L,
  opener,
}: {
  g: ChatFileGroup;
  L: ChatLabels;
  /** 这一组里第几个文件的开图方式 */
  opener?: (file: number) => { mark: string; open: () => void } | undefined;
}) {
  const grid = g.kind === 'album' && g.files.length > 1 && g.files.every((f) => !!f.src);
  if (grid) return <Grid files={g.files} L={L} openAt={opener} />;
  if (g.files.length === 1) return <FileItem f={g.files[0]!} L={L} opener={opener?.(0)} />;
  return (
    <div className="ll-f-stack">
      {g.files.map((f, i) => (
        <FileItem key={i} f={f} L={L} opener={opener?.(i)} />
      ))}
    </div>
  );
}

/** 部分失败：下面一行小字「1 个未发送」，点开看每个的原因（悬停也能看） */
function Unsent({ items, L }: { items: string[]; L: ChatLabels }) {
  return (
    <Fold
      className="ll-f-unsent"
      title={items.join('\n')}
      head={
        <>
          <IconAlert className="ll-f-warn" />
          <span>{L.filesUnsent(items.length)}</span>
          <Chevron edge="end" />
        </>
      }
    >
      <ul className="ll-f-why">
        {items.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </Fold>
  );
}

/** 气泡里的一块：她发出的文件。caption 是画好的说明文字（纯文字），放在第一组的下面 */
export function FilesBlock({
  groups,
  unsent,
  caption,
  L,
  opener,
}: {
  groups: ChatFileGroup[];
  unsent?: string[];
  caption?: ReactNode;
  L: ChatLabels;
  /** 点开看大图：第几组第几个文件的开图方式（Bubble 给）；不给就都不能点 */
  opener?: FileOpener;
}) {
  const cap = caption ? <div className="ll-f-cap">{caption}</div> : null;
  return (
    <div className="ll-files">
      {groups.map((g, i) => (
        <Fragment key={i}>
          <FileGroup g={g} L={L} opener={opener && ((fi) => opener(i, fi))} />
          {i === 0 && cap}
        </Fragment>
      ))}
      {groups.length === 0 && cap}
      {unsent && unsent.length > 0 && <Unsent items={unsent} L={L} />}
    </div>
  );
}
