import { useEffect, useMemo, useRef, useState } from 'react';
import { ImageViewer } from '../../src/overlay';
import type { ImageViewerProps, ViewerImage } from '../../src/overlay';
import { DESC_STATES, SAMPLE_KINDS, sampleGroup } from '../lib/viewer-samples';
import type { DescState, SampleKind } from '../lib/viewer-samples';
import { stateDecl } from './jsx';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 看图层的页面定义：舞台里摆一排小图，点一张打开看图层。
   - 留在舞台里：container 指到舞台里的一块（page.css 里铺满舞台、只留出下面一排预设的地方，同对话框页），看图层是非模态的、暗层只盖这一块；预设和「重播」画在上面，照常点得到；
   - 演示打开时焦点不进去（autoFocus 在演示开的那一次是 false）；用户自己点小图时照库的默认（焦点进看图层、关了回到小图）；
   - 小图就是 getThumb 给的元素：打开时图从它长出来，关时缩回它；翻页以后关，缩回当时看的那一张的小图；
   - 样例图是运行时在 canvas 上画的（lib/viewer-samples.ts），文字有长有短，描述四种状态；自动演示的第二轮开着看图层时描述从「生成中」变成写好的，当场换上；
   - 「展开」「index」是演示和舞台之间传的状态（hidden），脚本换值，不靠真的点。
   真的模态（整页、盖住顶栏）在「全部状态」里。 */

const controls = [
  {
    key: 'kind',
    label: '图',
    kind: 'seg',
    options: SAMPLE_KINDS,
    init: 'landscape',
  },
  { key: 'desc', label: '描述', kind: 'seg', options: DESC_STATES, init: 'done' },
  {
    key: 'group',
    label: '一组几张',
    kind: 'seg',
    options: [
      ['1', '1'],
      ['3', '3'],
      ['5', '5'],
    ],
    init: '3',
  },
  { key: 'copy', label: '复制图片', kind: 'switch', init: true },
  { key: 'open', label: '展开', kind: 'switch', init: false, hidden: true },
  { key: 'index', label: '第几张', kind: 'slider', min: 0, max: 4, init: 0, hidden: true },
] as const satisfies readonly Control[];
export type ImageViewerValues = ValuesOf<typeof controls>;

/** 用法的几行：和默认值一样的属性不写（复制图片只在关掉时写） */
export function imageViewerUsage(v: ImageViewerValues): string {
  return [
    ...stateDecl('open', 'false'),
    ...stateDecl('index', '0'),
    '',
    '<ImageViewer',
    '  open={open}',
    '  onOpenChange={setOpen}',
    '  items={items}',
    '  index={index}',
    '  onIndexChange={setIndex}',
    '  getThumb={(i) => thumbs[i]}',
    v.copy ? null : '  copyImage={false}',
    '/>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export function imageViewerImports(): string {
  return [
    `import { useState } from 'react';`,
    `import { ImageViewer } from '@luoli/ui/overlay';`,
  ].join('\n');
}

/** 一条的时间：固定在三个小时前，页面重画时不跳 */
const AT = Date.now() - 3 * 3600_000;

export const imageViewerPage = definePage({
  zoom: 1,
  controls,
  stageHeight: 560,
  preset: 'kind',
  plain: true,
  related: ['dialog', 'bubble-parts', 'profile-card'],
  script: [
    { wait: 900, to: { sel: '[data-iv="thumb-0"]' } },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 2000, to: { sel: '.ll-viewer-nav[data-dir="next"]' } },
    { wait: 600, click: true, result: { index: 1 } },
    { wait: 1500, click: true, result: { index: 2 } },
    { wait: 1500, to: { sel: '[data-act="close"]' } },
    { wait: 700, press: true, set: { open: false }, restore: true },
    { wait: 1000, set: { index: 0, desc: 'pending' } },
    { wait: 600, to: { sel: '[data-iv="thumb-0"]' } },
    { wait: 600, press: true, popup: true, set: { open: true } },
    { wait: 1800, set: { desc: 'done' } },
    { wait: 1800, to: { sel: '[data-act="close"]' } },
    { wait: 600, press: true, set: { open: false }, restore: true },
    { wait: 800, to: 'away' },
  ],
  Stage: ({ v, set }) => {
    const [box, setBox] = useState<HTMLDivElement | null>(null);
    const kind = v.kind as SampleKind;
    const size = Number(v.group);
    const items = useMemo<ViewerImage[]>(
      () => sampleGroup(kind, size, v.desc as DescState, AT),
      [kind, size, v.desc],
    );
    const thumbs = useRef<(HTMLElement | null)[]>([]);
    /* 点小图打开的才算用户开的（焦点进去、关了回来）；演示开是改 open 这个值，不经过小图。
       用户开的标记在关了、动画走完以后放掉，免得下一次演示开时还当成用户开的 */
    const [byUser, setByUser] = useState(false);
    useEffect(() => {
      if (v.open) return;
      const t = setTimeout(() => setByUser(false), 800);
      return () => clearTimeout(t);
    }, [v.open]);
    const index = Math.min(v.index, items.length - 1);
    return (
      <div className="sp-ovl" data-viewer="" ref={setBox}>
        <div className="sp-iv-row" data-demo="iv-thumbs">
          {items.map((it, i) => (
            <button
              key={it.key}
              type="button"
              className="sp-iv-thumb"
              data-iv={`thumb-${i}`}
              aria-label={`查看图片 ${i + 1}`}
              ref={(el) => {
                thumbs.current[i] = el;
              }}
              onClick={() => {
                setByUser(true);
                set({ open: true, index: i });
              }}
            >
              <img src={it.src} alt="" draggable={false} />
            </button>
          ))}
        </div>
        {box && (
          <ImageViewer
            open={v.open}
            onOpenChange={(open) => set({ open })}
            items={items}
            index={index}
            onIndexChange={(i) => set({ index: i })}
            getThumb={(i) => thumbs.current[i] ?? null}
            copyImage={v.copy ? undefined : false}
            container={box}
            autoFocus={byUser}
          />
        )}
      </div>
    );
  },
  imports: imageViewerImports,
  usage: imageViewerUsage,
  tables: [
    named(
      'ImageViewer',
      propsTable<ImageViewerProps>([
        { name: 'open', type: 'boolean' },
        { name: 'onOpenChange', type: '(open: boolean) => void' },
        { name: 'items', type: 'readonly ViewerImage[]' },
        { name: 'index', type: 'number' },
        { name: 'onIndexChange', type: '(index: number) => void' },
        { name: 'getThumb', type: '(index) => HTMLElement | null' },
        { name: 'copyImage', type: 'boolean', def: '自动判断' },
        { name: 'container', type: 'HTMLElement | null', def: '<body>' },
        { name: 'autoFocus', type: 'boolean', def: 'true' },
        { name: 'labels', type: 'Partial<ViewerLabels>' },
      ]),
    ),
    named(
      'ViewerImage',
      propsTable<ViewerImage>([
        { name: 'key', type: 'string' },
        { name: 'src', type: 'string' },
        { name: 'width', type: 'number' },
        { name: 'height', type: 'number' },
        { name: 'download', type: 'string' },
        { name: 'who', type: 'ViewerWho' },
        { name: 'at', type: 'number | Date' },
        { name: 'text', type: 'string' },
        { name: 'meta', type: 'string' },
        { name: 'description', type: 'ViewerDescription' },
      ]),
    ),
  ],
});
