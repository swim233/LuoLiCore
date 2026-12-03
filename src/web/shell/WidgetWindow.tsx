import { memo, useLayoutEffect, useRef } from 'react';
import type {
  CSSProperties,
  FocusEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import { motion } from 'motion/react';
import { Badge, Button, IconButton } from '@luoli/ui/controls';
import { env } from '@luoli/ui/env';
import { IconGrip, IconMin, IconRestore } from '@luoli/ui/icons';
import { LitLayers } from '@luoli/ui/lit';
import { SLOW } from '../lib/debug';
import { CardIconMax, CardIconMin } from '../components/icons';
import {
  desk,
  getDef,
  contentHueOf,
  hueOf,
  sizeKey,
  spanOf,
  SIZES,
  SIZE_LABEL,
  useDesk,
  useWidgetRefresh,
} from '../state/desk';
import {
  activate,
  closeFull,
  hideWidget,
  minimize,
  nowCtl,
  openFull,
  setSize,
} from '../state/actions';
import { fsFace, setFace } from './faces';
import { litHandlers } from './lit';
import { dragStart } from './drag';
import { positionFloat, positionIsland } from './position';
import type { Form, FullParams, SizeKey } from '../widgets/types';

export type Variant = 'desk' | 'float' | 'island' | 'full';

/* 形态（ViewProps.form）：卡片在桌面上排好以后实际占 1 列 × 1 行是 small，别的都是 large。
   spanOf 已经把占的列数收到实际的列数以内（窗口窄了、列数少了，2×1、通栏也会变成 1 列）。
   「此刻」浮起、窄屏的灵动岛不占网格的格子，比一格大，按 large；全屏不分形态，也传 large（视图不看它） */
export function formOf(variant: Variant, span: [number, number]): Form {
  return variant === 'desk' && span[0] === 1 && span[1] === 1 ? 'small' : 'large';
}
/* 小形态的卡片上，这些地方的点击留给它们自己（按钮、链接、输入框……，内容里写了 data-no-open 的，如「此刻」的徽记：它有自己的悬停弹出框），不当作「点卡片进全屏」 */
const OWN_CLICK =
  'button, a, input, textarea, select, label, summary, [role="button"], [role="slider"], [role="switch"], [role="tab"], [contenteditable="true"], .w-head, [data-no-open]';
interface Props {
  id: string;
  variant: Variant;
  cols: number;
  winKey?: number;
  params?: FullParams;
}

/* 部件的外壳：.w 负责位置（Motion 的 layout 动画：其他卡片让位；让位动画走的时候 .w 带 data-flip，样式见 app.css 末尾），.w-card 负责外观（入场、晃动）。
   所有的窗口（桌面上的卡片、「此刻」浮起、窄屏的灵动岛、全屏）都是光面（库的 .ll-lit，光和抖动两层由 <LitLayers /> 渲染，颜色和圆心来自部件的定义 def.lit）。
   全屏窗口的光按窗口放大（app.css 里 --ll-lit-scale）；全屏窗口没有入场、退场，按钮一直显示。
   部件的内容（.w-body，里面是窗格）铺满整块，标题栏（.w-head）浮在最上面；
   四周的细线（.w-vig，库的 .ll-lit-line）画在窗格的模糊上面、浮层下面，不跟着被糊开（层次见 @luoli/ui 的 scroll/pane.css、Pane.tsx） */
export const WidgetWindow = memo(function WidgetWindow({
  id,
  variant,
  cols,
  winKey,
  params,
}: Props) {
  const def = getDef(id)!;
  useWidgetRefresh(def);
  const full = variant === 'full';
  const active = useDesk((s) => s.activeId === id);
  const fresh = useDesk((s) => s.fresh.includes(id));
  const sz = useDesk(() => sizeKey(id));
  const flip = useDesk((s) => s.flip);
  const ad = useDesk((s) => s.stagger[id]);
  const wrapRef = useRef<HTMLElement | null>(null);
  const [c, r] = spanOf(id, cols);
  const form = formOf(variant, [c, r]);
  const downAt = useRef<[number, number] | null>(null);
  const cls = [
    'w',
    id === 'now' && 'now-card',
    active && !full && 'is-active',
    variant === 'float' && 'is-float',
    variant === 'island' && 'is-island',
    full && 'is-full',
  ]
    .filter(Boolean)
    .join(' ');
  const sub = def.sub ? def.sub(form, full) : '';
  const tag = def.headTag ? def.headTag(form) : null;
  const btns = def.headBtns ? def.headBtns(form) : null;
  /* 入场、退场的鼠标和焦点处理挂在 .w（不动的外层）上，不挂在 .w-card 上：入场时卡片上移 2 像素，挂在卡片上的话，鼠标停在卡片最下面那 1～2 像素时，卡片一上移鼠标就出去了，退场落回来又进来，来回抖。
     全屏窗口没有入场、退场 */
  const lh = full ? null : litHandlers();

  /* 「此刻」浮起、灵动岛：放到该在的位置（量位置，要在画出来之前） */
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    if (variant === 'float') positionFloat(el);
    else if (variant === 'island') positionIsland(el);
  });

  const setRefs = (el: HTMLElement | null) => {
    wrapRef.current = el;
    if (full) return;
    setFace(id, 'wrap')(el);
  };
  const cardRef = (el: HTMLDivElement | null) => {
    if (full) fsFace.card = el;
    else setFace(id, 'card')(el);
  };

  const head = (
    <header
      className="w-head"
      onDoubleClick={(ev) => {
        if ((ev.target as Element).closest('.w-btns')) return;
        if (full) return void closeFull();
        if (env.narrow || desk.get().arranging) return;
        openFull(id);
      }}
      onClick={(ev) => {
        if (
          full ||
          !env.narrow ||
          (ev.target as Element).closest('.w-btns') ||
          desk.get().arranging
        )
          return;
        openFull(id);
      }}
    >
      <i className="w-dot" aria-hidden="true" />
      <h2 className="w-title">{def.name}</h2>
      {fresh && !full && (
        <Badge tone="accent" className="w-new">
          新
        </Badge>
      )}
      <span className="w-sub w-q">{sub}</span>
      {!full && tag}
      <div className="w-btns">
        {!full ? (
          <>
            {btns}
            <IconButton
              className="w-ib"
              style={{ '--i': 0 } as CSSProperties}
              title="缩小到缩略"
              aria-label="缩小到缩略"
              onClick={() => minimize(id)}
            >
              <CardIconMin />
            </IconButton>
            <IconButton
              className="w-ib"
              style={{ '--i': 1 } as CSSProperties}
              title="放大到全屏（也可以双击标题栏）"
              aria-label="放大到全屏"
              onClick={() => openFull(id)}
            >
              <CardIconMax />
            </IconButton>
          </>
        ) : (
          <>
            <IconButton title="缩小到缩略" aria-label="缩小到缩略" onClick={() => minimize(id)}>
              <IconMin />
            </IconButton>
            <IconButton
              title="还原（双击标题栏、按 Esc 或点窗口外面）"
              aria-label="还原"
              onClick={() => closeFull()}
            >
              <IconRestore />
            </IconButton>
          </>
        )}
      </div>
    </header>
  );
  const arr = !full && (
    <div className="w-arr">
      <span className="w-grip" title="按住拖动换位置">
        <IconGrip className="grip-ico" />
        <span>按住这里拖动</span>
      </span>
      <div className="w-sizes" role="group" aria-label="普通大小">
        {(Object.keys(SIZES) as SizeKey[]).map((k) => (
          <Button key={k} pressed={k === sz} data-widget-size={k} onClick={() => setSize(id, k)}>
            {SIZE_LABEL[k]}
          </Button>
        ))}
      </div>
      <Button onClick={() => hideWidget(id)}>收进收纳盒</Button>
    </div>
  );
  /* --ll-lit-hue 是窗口自己的光、点、细线、阴影用的，换色时过渡 0.9 秒（逐帧变），连接断开时是灰蓝；内容用的是 --w-hue（不注册、不过渡，
     是部件自己的颜色，不看连接，app.css 里 .w-body 把它接成内容里的 --ll-lit-hue），内容里的渐变字、标签、阴影、刻度直接换成新颜色，
     不跟着逐帧重算、重画；连接断开、恢复时它不变，内容那一整棵树也不用重算 */
  const litVars = {
    '--ll-lit-hue': hueOf(def),
    '--w-hue': contentHueOf(def),
    '--ll-lit-x': def.lit.x,
    '--ll-lit-y': def.lit.y,
    '--ll-lit-period': def.lit.period,
    '--ll-lit-delay': def.lit.delay,
  };
  /* 小形态点卡片进全屏：点在按钮、链接、输入框、标题栏以外的地方；整理模式里不触发；
     按下和松开的位置差出 5 像素算拖动（选字也一样），不算点；样式里 [data-click-full] 让鼠标指针变手形（整理模式里不变） */
  const opensFull = !full && form === 'small';
  const onCardClick = (ev: ReactMouseEvent<HTMLElement>) => {
    if (desk.get().arranging || ev.button !== 0) return;
    if ((ev.target as Element).closest(OWN_CLICK)) return;
    const d = downAt.current;
    if (d && Math.hypot(ev.clientX - d[0], ev.clientY - d[1]) > 5) return;
    if (window.getSelection()?.toString()) return;
    def.beforeCardOpen?.();
    openFull(id);
  };
  const body = (
    <div
      className="w-card ll-lit"
      ref={cardRef}
      data-form={full ? undefined : form}
      data-click-full={opensFull ? '' : undefined}
      style={{ ...litVars, ...(ad != null ? { '--ad': ad + 'ms' } : null) } as CSSProperties}
      onPointerDown={(ev) => {
        if (full) return;
        downAt.current = [ev.clientX, ev.clientY];
        dragStart(ev, id, 'card');
      }}
      onClick={opensFull ? onCardClick : undefined}
    >
      <LitLayers />
      <i className="ll-edge" />
      {head}
      <div className="w-body">
        <def.View
          mode={full ? 'full' : 'normal'}
          form={form}
          params={params || {}}
          handle={def._h!}
        />
      </div>
      <i className="w-vig ll-lit-line" aria-hidden="true" />
      {arr}
    </div>
  );
  const common = {
    className: cls,
    'data-id': id,
    'data-key': winKey,
    'aria-label': def.name + (full ? '（全屏）' : ''),
    onPointerDownCapture: () => activate(id),
    onFocus: (ev: FocusEvent<HTMLElement>) => {
      activate(id);
      lh?.onFocus(ev);
    },
    onBlur: lh?.onBlur,
    onPointerEnter: lh?.onPointerEnter,
    onPointerMove: lh?.onPointerMove,
    onPointerLeave: (ev: ReactPointerEvent<HTMLElement>) => {
      lh?.onPointerLeave(ev);
      if (id === 'now') nowCtl.onLeave();
    },
  } as const;

  if (full)
    return (
      <section ref={setRefs} {...common}>
        {body}
      </section>
    );
  if (variant === 'desk') {
    return (
      <motion.section
        ref={setRefs}
        layout="position"
        transition={{ layout: { duration: flip.dur * SLOW, ease: flip.ease } }}
        onLayoutAnimationStart={() => wrapRef.current?.setAttribute('data-flip', '')}
        onLayoutAnimationComplete={() => wrapRef.current?.removeAttribute('data-flip')}
        style={{
          gridColumn: `span ${c}`,
          gridRow: `span ${r}`,
          '--ad': ad != null ? ad + 'ms' : undefined,
        }}
        {...common}
      >
        {body}
      </motion.section>
    );
  }
  return (
    <section ref={setRefs} {...common}>
      {body}
    </section>
  );
});
