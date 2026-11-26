import { memo, useLayoutEffect, useRef } from 'react';
import type { CSSProperties, FocusEvent, PointerEvent as ReactPointerEvent } from 'react';
import { motion } from 'motion/react';
import { Badge, Button, IconButton } from '@luoli/ui/controls';
import { env } from '@luoli/ui/env';
import { IconGrip, IconMin, IconRestore } from '@luoli/ui/icons';
import { LitLayers } from '@luoli/ui/lit';
import { SLOW } from '../lib/debug';
import { MiniSky } from '../components/MiniSky';
import { CardIconMax, CardIconMin } from '../components/icons';
import {
  desk,
  getDef,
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
import type { FullParams, SizeKey } from '../widgets/types';

export type Variant = 'desk' | 'float' | 'island' | 'full';
interface Props {
  id: string;
  variant: Variant;
  cols: number;
  winKey?: number;
  params?: FullParams;
}

/* 部件的外壳：.w 负责位置（Motion 的 layout 动画：其他卡片让位；让位动画走的时候 .w 带 data-flip，样式见 app.css 末尾），.w-card 负责外观（入场、晃动）。
   桌面上的卡片（桌面、「此刻」浮起、窄屏的灵动岛）是光面（库的 .ll-lit，光和抖动两层由 <LitLayers /> 渲染，颜色和圆心来自部件的定义 def.lit），
   全屏窗口仍是夜空窗口（.ll-sky，下一步换）。部件的内容（.w-body，里面是窗格）铺满整块，标题栏（.w-head）浮在最上面；
   四周的细线（.w-vig，光面是库的 .ll-lit-line，夜空窗口是 .ll-sky-vig）画在窗格的模糊上面、浮层下面，不跟着被糊开（层次见 @luoli/ui 的 scroll/pane.css、Pane.tsx） */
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
  const sub = def.sub ? def.sub() : '';
  const lit = !full;
  /* 入场、退场的鼠标和焦点处理挂在 .w（不动的外层）上，不挂在 .w-card 上：入场时卡片上移 2 像素，挂在卡片上的话，鼠标停在卡片最下面那 1～2 像素时，卡片一上移鼠标就出去了，退场落回来又进来，来回抖 */
  const lh = lit ? litHandlers() : null;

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
      {lit ? (
        <i className="w-dot" aria-hidden="true" />
      ) : (
        <span className="w-icon">{def.icon}</span>
      )}
      <h2 className="w-title">{def.name}</h2>
      {fresh && !full && (
        <Badge tone="accent" className="w-new">
          新
        </Badge>
      )}
      <span className={'w-sub' + (lit ? ' w-q' : '')}>{sub}</span>
      <div className="w-btns">
        {lit ? (
          <>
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
  const litVars = {
    '--ll-lit-hue': def.lit.hue,
    '--ll-lit-x': def.lit.x,
    '--ll-lit-y': def.lit.y,
    '--ll-lit-period': def.lit.period,
    '--ll-lit-delay': def.lit.delay,
  };
  const body = (
    <div
      className={'w-card ' + (lit ? 'll-lit' : 'll-sky')}
      ref={cardRef}
      style={
        {
          ...(lit ? litVars : null),
          ...(ad != null ? { '--ad': ad + 'ms' } : null),
        } as CSSProperties
      }
      onPointerDown={(ev) => {
        if (!full) dragStart(ev, id, 'card');
      }}
    >
      {lit && <LitLayers />}
      {full && def.sky && <MiniSky n={48} />}
      <i className="ll-edge" />
      {head}
      <div className="w-body">
        <def.View mode={full ? 'full' : 'normal'} params={params || {}} handle={def._h!} />
      </div>
      <i className={'w-vig ' + (lit ? 'll-lit-line' : 'll-sky-vig')} aria-hidden="true" />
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
