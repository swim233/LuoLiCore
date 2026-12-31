import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Avatar } from '../../controls/Avatar';
import { Button } from '../../controls/Button';
import { IconButton } from '../../controls/IconButton';
import { Time } from '../../controls/Time';
import { IconCopy, IconDownload, IconX } from '../../icons';
import { Tooltip } from '../Tooltip';
import type { ViewerImage, ViewerLabels } from './types';

/* 看图层的信息：发图的人（头像、名字）、时间、尺寸和大小、这条消息里的文字、描述、几个钮。样式在 viewer.css。
   最下面的一条：左边发图的人、时间、尺寸和大小，右边三个图标钮（悬停有说明）；这条上面是消息的文字和描述，各最多 3 行，放不下出「展开」，展开后是「收起」。
   描述那一块：标题「描述」，下面原文；排着、正在写时是「描述生成中」，写不出是「无法生成描述」；item 没有 description 整块不出。 */

/** 文字最多 3 行，放不下出「展开」。放不下用量的：折叠时看内容有没有被裁（scrollHeight > clientHeight），展开以后保持有钮 */
function Clamp({ children, L, tone }: { children: ReactNode; L: ViewerLabels; tone?: 'dim' }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (!open) setOver(el.scrollHeight > el.clientHeight + 1);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, children]);
  return (
    <>
      <p ref={ref} className="ll-viewer-clamp" data-open={open ? '' : undefined} data-tone={tone}>
        {children}
      </p>
      {(over || open) && (
        <Button
          variant="link"
          className="ll-viewer-more"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? L.collapse : L.expand}
        </Button>
      )}
    </>
  );
}

function Who({ item }: { item: ViewerImage }) {
  const who = item.who;
  if (!who) return null;
  return (
    <span className="ll-viewer-who">
      {who.avatar && (
        <Avatar
          size={32}
          name={who.name}
          src={who.avatar.src}
          color={who.avatar.color}
          aria-hidden="true"
        />
      )}
      <b className="ll-viewer-name">{who.name}</b>
    </span>
  );
}

function Desc({ item, L, late }: { item: ViewerImage; L: ViewerLabels; late: boolean }) {
  const d = item.description;
  if (!d) return null;
  const body =
    d.state === 'done'
      ? d.text
      : d.state === 'pending'
        ? L.descriptionPending
        : L.descriptionFailed;
  return (
    <section
      className="ll-viewer-sec"
      data-kind="description"
      data-state={d.state}
      data-late={late ? '' : undefined}
    >
      <h3 className="ll-viewer-sec-title">{L.description}</h3>
      <Clamp L={L} tone={d.state === 'done' ? undefined : 'dim'}>
        {body}
      </Clamp>
    </section>
  );
}

function Text({ item, L }: { item: ViewerImage; L: ViewerLabels }) {
  if (!item.text) return null;
  return (
    <section className="ll-viewer-sec" data-kind="text">
      <Clamp L={L}>{item.text}</Clamp>
    </section>
  );
}

export interface ViewerInfoProps {
  item: ViewerImage;
  L: ViewerLabels;
  /** 出不出「复制图片」钮 */
  canCopy: boolean;
  onCopy: () => void;
  onClose: () => void;
  /** 提示气泡画在哪（同看图层的 container） */
  container?: HTMLElement | null;
}

export function ViewerInfo({ item, L, canCopy, onCopy, onClose, container }: ViewerInfoProps) {
  /* 这张图刚显示时还没有描述、之后才取到的，淡进来：图还没让开，字会先叠在图上 */
  const [first, setFirst] = useState({ key: item.key, had: !!item.description });
  if (first.key !== item.key) setFirst({ key: item.key, had: !!item.description });
  return (
    <aside className="ll-viewer-info">
      {(item.text || item.description) && (
        // 按图重建：换了图，文字和描述都从收起开始。同一张图的描述写好了不重建。焦点在里面时由 ImageViewer 在翻页前挪走
        <div className="ll-viewer-secs" key={item.key}>
          <Text item={item} L={L} />
          <Desc item={item} L={L} late={!first.had} />
        </div>
      )}
      <div className="ll-viewer-bar">
        <div className="ll-viewer-id">
          <Who item={item} />
          {item.at !== undefined && <Time clock value={item.at} />}
          {item.meta && (
            <span className="ll-viewer-meta" data-demo="viewer-meta">
              {item.meta}
            </span>
          )}
        </div>
        <div className="ll-viewer-actions">
          {canCopy && (
            <Tooltip content={L.copyImage} container={container}>
              <IconButton aria-label={L.copyImage} onClick={onCopy} data-act="copy">
                <IconCopy />
              </IconButton>
            </Tooltip>
          )}
          {item.download && (
            <Tooltip content={L.downloadImage} container={container}>
              <a
                className="ll-icon-btn"
                href={item.download}
                download
                aria-label={L.downloadImage}
                data-act="download"
              >
                <IconDownload />
              </a>
            </Tooltip>
          )}
          <Tooltip content={L.close} container={container}>
            <IconButton aria-label={L.close} onClick={onClose} data-act="close">
              <IconX />
            </IconButton>
          </Tooltip>
        </div>
      </div>
    </aside>
  );
}
