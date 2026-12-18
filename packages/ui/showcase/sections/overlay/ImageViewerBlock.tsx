import { useMemo, useRef, useState } from 'react';
import { ChatBubble } from '../../../src/chat';
import type { ChatOpenRequest, ChatPart } from '../../../src/chat';
import { ImageViewer } from '../../../src/overlay';
import type { ViewerImage } from '../../../src/overlay';
import { Stage } from '../../components/Stage';
import { LOST_SRC, SAMPLE_KINDS, sample, sampleGroup } from '../../lib/viewer-samples';
import type { DescState } from '../../lib/viewer-samples';
import { filesPart } from '../chat/file-samples';
import { pic } from '../chat/samples';
import { Group } from '../controls/shared';

/* 「看图层」一块：三张一组、描述四种状态、图的四种样子、只有一张、读不出、长文字；每一格是一个非模态的看图层，画在格子里（container），
   不要焦点（autoFocus 关）。最后一格是真的模态：点一下整页打开，图从小图长出来，盖住整页。 */
const AT = Date.now() - 3 * 3600_000;

function Cell({
  name,
  caption,
  items,
  index = 0,
}: {
  name: string;
  caption: string;
  items: readonly ViewerImage[];
  index?: number;
}) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [i, setI] = useState(index);
  return (
    <div className="sc-iv-cell" data-iv-cell={name}>
      <span className="sc-ov-cap">{caption}</span>
      <div className="sc-iv-box" ref={setBox}>
        {box && (
          <ImageViewer
            open
            onOpenChange={() => {}}
            items={items}
            index={i}
            onIndexChange={setI}
            container={box}
            autoFocus={false}
          />
        )}
      </div>
    </div>
  );
}

function Real({ items }: { items: readonly ViewerImage[] }) {
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const thumbs = useRef<(HTMLElement | null)[]>([]);
  return (
    <div className="sc-iv-cell" data-iv-cell="real">
      <span className="sc-ov-cap">整页（模态）</span>
      <div className="sc-iv-thumbs" data-demo="iv-real">
        {items.map((it, k) => (
          <button
            key={it.key}
            type="button"
            className="sp-iv-thumb"
            data-iv-real={k}
            aria-label={`查看图片 ${k + 1}`}
            ref={(el) => {
              thumbs.current[k] = el;
            }}
            onClick={() => {
              setIndex(k);
              setOpen(true);
            }}
          >
            <img src={it.src} alt="" draggable={false} />
          </button>
        ))}
      </div>
      <ImageViewer
        open={open}
        onOpenChange={setOpen}
        items={items}
        index={index}
        onIndexChange={setIndex}
        getThumb={(k) => thumbs.current[k] ?? null}
      />
    </div>
  );
}

/* 气泡里点图：ChatBubble 的 onOpenImage 交出整组图和取小图的办法，用的地方把它变成看图层的 items（这里补上发图的人、时间、下载地址）。
   这一条里有图片块、她发出的相册（视频格子跳过）；点哪一张就从哪一张的小图长出来 */
const BUBBLE_PARTS: ChatPart[] = [
  { kind: 'text', text: '今天拍的几张，你看看' },
  { kind: 'image', info: pic(200, 260, 640, 400) },
  filesPart('album'),
];

function InBubble() {
  const [req, setReq] = useState<ChatOpenRequest | null>(null);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const items = useMemo<ViewerImage[]>(
    () =>
      (req?.images ?? []).map((im, i) => ({
        key: `c${i}`,
        src: im.src,
        width: im.width,
        height: im.height,
        download: im.download ?? im.src,
        who: im.name
          ? { name: '洛璃' }
          : { name: '阿远', color: 'var(--ll-who-1)', avatar: { color: 'var(--ll-who-1)' } },
        at: AT,
        text: im.caption,
        meta: im.name,
      })),
    [req],
  );
  return (
    <div className="sc-iv-cell" data-iv-cell="bubble">
      <span className="sc-ov-cap">气泡里点图</span>
      <div className="sc-iv-bubble" data-demo="iv-bubble">
        <ChatBubble
          role="other"
          side="start"
          name="阿远"
          colorKey="u-1"
          at={AT}
          parts={BUBBLE_PARTS}
          abortMark=""
          isNew={false}
          onOpenImage={(r) => {
            setReq(r);
            setIndex(r.index);
            setOpen(true);
          }}
        />
      </div>
      <ImageViewer
        open={open}
        onOpenChange={setOpen}
        items={items}
        index={index}
        onIndexChange={setIndex}
        getThumb={(i) => req?.thumb(i) ?? null}
      />
    </div>
  );
}

export function ImageViewerBlock() {
  const cells = useMemo(
    () => ({
      three: sampleGroup('landscape', 3, 'done', AT),
      desc: (d: DescState) => sampleGroup('landscape', 3, d, AT).slice(0, 1),
      kinds: SAMPLE_KINDS.map(([k, label]) => {
        const s = sample(k);
        const item: ViewerImage = {
          key: k,
          src: s.src,
          width: s.width,
          height: s.height,
          meta: s.meta,
          who: { name: '洛璃' },
          at: AT,
        };
        return [k, label, [item]] as const;
      }),
      lost: [
        {
          key: 'lost',
          src: LOST_SRC,
          width: 800,
          height: 600,
          who: { name: '阿远', color: 'var(--ll-who-1)', avatar: { color: 'var(--ll-who-1)' } },
          at: AT,
          text: '图已经读不出来了。',
          description: { state: 'failed' as const },
        } satisfies ViewerImage,
      ],
      long: sampleGroup('shot', 1, 'done', AT),
    }),
    [],
  );
  return (
    <Group id="ov-image-viewer">
      <Stage kind="page">
        <div className="sc-iv-grid" data-demo="iv-group">
          <Cell name="group" caption="三张一组（翻页、计数）" items={cells.three} index={1} />
        </div>
      </Stage>
      <Stage kind="page">
        <div className="sc-iv-grid" data-demo="iv-desc">
          <Cell name="desc-done" caption="描述：有" items={cells.desc('done')} />
          <Cell name="desc-pending" caption="描述：生成中" items={cells.desc('pending')} />
          <Cell name="desc-failed" caption="描述：写不出" items={cells.desc('failed')} />
          <Cell name="desc-none" caption="描述：没有" items={cells.desc('none')} />
        </div>
      </Stage>
      <Stage kind="page">
        <div className="sc-iv-grid" data-demo="iv-kinds">
          {cells.kinds.map(([k, label, items]) => (
            <Cell key={k} name={`kind-${k}`} caption={label} items={items} />
          ))}
        </div>
      </Stage>
      <Stage kind="page">
        <div className="sc-iv-grid" data-demo="iv-edge">
          <Cell name="lost" caption="图片已丢失" items={cells.lost} />
          <Cell name="single" caption="只有一张（没有翻页）" items={cells.long} />
          <Real items={cells.three} />
          <InBubble />
        </div>
      </Stage>
    </Group>
  );
}
