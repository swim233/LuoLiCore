import { Fragment, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Chevron, Fold, Tag } from '../controls';
import {
  IconAlert,
  IconArchive,
  IconCode,
  IconFile,
  IconFileText,
  IconFilm,
  IconImage,
  IconMusic,
  IconPause,
  IconPlay,
  IconSheet,
} from '../icons';
import { Album } from './Album';
import { fitBox, fmtDur, glyphOf } from './file-rules';
import type { ChatLabels } from './labels';
import { claimPlayback, Download, VideoPlayer } from './media';
import type { OpenSpot } from './open-groups';
import { Pic } from './Pic';
import type { ChatFile, ChatFileGroup } from './types';

/* 她发出的文件（ChatPart 的 files 块），画在她调用工具的那个位置，代替工具那一行。一块里有几组，分组由用的项目给好：
   相册里每个都有地址时排成格子；别的逐个画：图片、视频、音频的播放条、文档的卡片。没保存的（没有地址，发出以后已经删了）一律是卡片，带「未保存」。
   说明文字紧贴在第一组下面，没发出去的几个在最下面一行，点开看原因 */

/** 第几组第几个文件怎么点开；不能点的是 undefined */
export type FileOpener = (group: number, file: number) => OpenSpot | undefined;

/** 单张图、单个视频放在这么大的方框里 */
const BOX = 300;

const GLYPH = {
  image: IconImage,
  film: IconFilm,
  music: IconMusic,
  archive: IconArchive,
  sheet: IconSheet,
  code: IconCode,
  text: IconFileText,
  file: IconFile,
};

function FileCard({ f, L }: { f: ChatFile; L: ChatLabels }) {
  const gone = !f.src;
  const Icon = GLYPH[glyphOf(f)];
  return (
    <div
      className="ll-f-card"
      data-gone={gone ? '' : undefined}
      title={gone ? L.fileGoneTip : undefined}
    >
      <span className="ll-f-ic" aria-hidden="true">
        <Icon />
      </span>
      <span className="ll-f-main">
        <span className="ll-f-name" title={f.name}>
          {f.name}
        </span>
        <span className="ll-f-meta">{f.meta}</span>
      </span>
      {gone ? <Tag>{L.fileGone}</Tag> : <Download f={f} L={L} />}
    </div>
  );
}

function SingleMedia({ f, L, opener }: { f: ChatFile; L: ChatLabels; opener?: OpenSpot }) {
  if (f.kind !== 'video')
    return (
      <span className="ll-f-media">
        <Pic
          info={{ src: f.src!, width: f.width, height: f.height }}
          name={f.name}
          box={BOX}
          labels={L}
          onOpen={opener?.open}
          openMark={opener?.mark}
        />
        <Download f={f} over L={L} />
      </span>
    );
  return (
    <span className="ll-f-media ll-f-vbox" style={fitBox(f.width, f.height, BOX, [16, 9])}>
      <VideoPlayer f={f} />
      <Download f={f} over L={L} />
    </span>
  );
}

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
    <div className="ll-f-card">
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
      <span className="ll-f-main">
        <span className="ll-f-abrow">
          <span className="ll-f-name" title={f.name}>
            {f.name}
          </span>
          <span className="ll-f-meta">
            {fmtDur(t * 1000)} / {fmtDur(dur * 1000)}
          </span>
        </span>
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
      </span>
      <Download f={f} L={L} />
    </div>
  );
}

function FileItem({ f, L, opener }: { f: ChatFile; L: ChatLabels; opener?: OpenSpot }) {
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

function Unsent({ items, L }: { items: string[]; L: ChatLabels }) {
  return (
    <Fold
      className="ll-steps ll-f-unsent"
      headClassName="ll-steps-head"
      head={
        <>
          <IconAlert />
          <span className="ll-steps-text">{L.filesUnsent(items.length)}</span>
          <Chevron edge="end" />
        </>
      }
    >
      <ul className="ll-steps-in">
        {items.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </Fold>
  );
}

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
  opener?: FileOpener;
}) {
  const cap = caption ? <div className="ll-f-cap">{caption}</div> : null;
  return (
    <div className="ll-files">
      {groups.map((g, i) => (
        <Fragment key={i}>
          {g.kind === 'album' && g.files.length > 1 && g.files.every((f) => !!f.src) ? (
            <Album files={g.files} L={L} openAt={opener && ((k) => opener(i, k))} />
          ) : (
            g.files.map((f, k) => <FileItem key={k} f={f} L={L} opener={opener?.(i, k)} />)
          )}
          {i === 0 && cap}
        </Fragment>
      ))}
      {groups.length === 0 && cap}
      {unsent && unsent.length > 0 && <Unsent items={unsent} L={L} />}
    </div>
  );
}
