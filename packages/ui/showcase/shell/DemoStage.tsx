import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { LitLayers } from '../../src/lit';
import { hasPointer } from '../lib/demo';
import { STAGE_LIT, litScale, stageLight } from '../lib/stage-lit';
import type { PageDef, PresetDot, Values } from '../pages/types';
import type { Pointer } from './useAutoDemo';

/* 大舞台：一张放大的光面（库的 .ll-lit 加 LitLayers 加盖在上面的细线），光从左上角漫进来；
   光的颜色跟着页面定义算（spot：这一页的光的颜色和强弱，换颜色有过渡；没写的页按类别取色，见 lib/stage-lit.ts，参数都在那里），
   光的大小跟着舞台的宽度走。鼠标移进舞台入场（光涨开、细线换色），移出退场；关动画时光不挪，入场、换色直接到位。
   页面定义写了 plain 的页（舞台里摆的东西自己是光面）：舞台只留一个暗的底，不放光；写了 clear 的页（背景星空）：舞台透明，透出页面后面的东西。
   组件用 CSS 的 zoom 放大摆在中间；下沿一排预设；角上是演示的标记和「重播」。
   带浮层的、自己很大的组件放大倍数写 1（浮层画在页面根上，不跟着舞台放大）。
   自动演示的假指针也在这一层里（摆在舞台外面这层容器上，不被舞台里的放大影响）。
   舞台自己不管演示的逻辑：播不播、指针在哪、点了什么，都由外面传进来。
   舞台里按下、按键的真的事件（isTrusted：演示自己派发的点击不是）交给 onUser，外面据此让演示停下。 */

/** 预设按钮前面小圆点的颜色（页面定义里 dots 给的），经两个自定义属性交给样式 */
function dotStyle(dot: PresetDot | undefined): CSSProperties | undefined {
  if (dot === undefined) return undefined;
  const fill = typeof dot === 'string' ? dot : dot.fill;
  const ring = typeof dot === 'string' ? undefined : dot.ring;
  return { '--sp-dot': fill, '--sp-dot-ring': ring } as CSSProperties;
}

export function DemoStage({
  page,
  category,
  values,
  boxRef,
  run,
  auto,
  motion,
  pointer,
  onMouseEnter,
  onUser,
  onSet,
  onPreset,
  onReplay,
}: {
  page: PageDef;
  /** 这一页所在的类别（没写 spot 的页，光的颜色按类别定） */
  category?: string;
  values: Values;
  boxRef: RefObject<HTMLDivElement | null>;
  /** 重播了几次：变了舞台里的组件重新挂一次 */
  run: number;
  /** 演示正在播 */
  auto: boolean;
  /** 动画开着（关着时标记不出现） */
  motion: boolean;
  pointer: Pointer;
  /** 鼠标移进了舞台（触屏的点按不算） */
  onMouseEnter: () => void;
  /** 用户在舞台里按下、按了键（真的事件） */
  onUser: () => void;
  /** 舞台里的组件写回几项值 */
  onSet: (patch: Partial<Values>) => void;
  onPreset: (key: string, value: string) => void;
  onReplay: () => void;
}) {
  const preset = page.controls.find((c) => c.key === page.preset);
  const options = preset && 'options' in preset ? preset.options : undefined;
  const style = {
    '--sp-zoom': page.zoom,
    /* 舞台窄的时候的放大倍数，两档（page.css 的 @container）：放大的收一收，不放大的（1）还是 1 */
    '--sp-zoom-narrow': Math.max(1, Math.round(page.zoom * 68) / 100),
    '--sp-zoom-tiny': Math.max(1, Math.round(page.zoom * 50) / 100),
    '--sp-stage-h': page.stageHeight ? `${page.stageHeight}px` : undefined,
  } as CSSProperties;
  /* 光：颜色和亮度跟着这一页现在的值走；大小跟着舞台的布局宽度（不含顶栏缩放）走 */
  const stageRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const read = () => setWidth(el.offsetWidth);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const light = stageLight(page.spot?.(values), category);
  const litStyle = {
    '--ll-lit-hue': light.hue,
    '--ll-lit-x': STAGE_LIT.x,
    '--ll-lit-y': STAGE_LIT.y,
    '--ll-lit-scale': litScale(width).toFixed(2),
    '--ll-lit-bright': light.bright.toFixed(3),
  } as CSSProperties;
  /* 暗底的、透明的舞台自己不放光 */
  const bare = Boolean(page.plain || page.clear);
  const user = (e: { nativeEvent: Event }) => {
    if (e.nativeEvent.isTrusted) onUser();
  };
  return (
    <div
      className="sp-stage-wrap"
      ref={boxRef}
      data-auto={auto ? '' : undefined}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') {
          onMouseEnter();
          setEntered(true);
        }
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') setEntered(false);
      }}
      onPointerDownCapture={user}
      onKeyDownCapture={user}
    >
      <div
        ref={stageRef}
        className={`sp-stage ll-lit${page.plain ? ' sp-plain' : ''}${page.clear ? ' sp-clear' : ''}`}
        data-lit-in={bare ? undefined : entered ? '' : undefined}
        style={bare ? style : { ...style, ...litStyle }}
      >
        {!bare && <LitLayers />}
        <div className="sp-zoom" key={run}>
          <page.Stage v={values} set={onSet} />
        </div>
        <i className="ll-lit-line" aria-hidden="true" />
      </div>
      {hasPointer(page.script) && (
        <i
          className="sp-cursor"
          aria-hidden="true"
          data-show={auto && pointer.show ? '' : undefined}
          data-fast={pointer.fast ? '' : undefined}
          style={{ transform: `translate(${pointer.x}px, ${pointer.y}px)` }}
        >
          <svg viewBox="0 0 20 20">
            <path d="M3 2l13 6.4-5.4 1.7L8.7 16z" />
          </svg>
          {pointer.press > 0 && <b key={pointer.press} />}
        </i>
      )}
      {!preset && page.presetTexts && (
        <div
          className="sp-presets"
          role="group"
          aria-label={page.controls.find((c) => c.key === page.presetTexts!.key)?.label}
          data-plain=""
        >
          {page.presetTexts.items.map(([label, text]) => (
            <button
              key={label}
              type="button"
              aria-pressed={values[page.presetTexts!.key] === text}
              data-v={label}
              onClick={() => onPreset(page.presetTexts!.key, text)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {preset && options && (
        <div
          className="sp-presets"
          role="group"
          aria-label={preset.label}
          data-plain={page.dots ? undefined : ''}
        >
          {options.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={values[preset.key] === id}
              data-v={id}
              style={dotStyle(page.dots?.[id])}
              onClick={() => onPreset(preset.key, id)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="sp-stage-tools">
        {page.script && motion && <span className="sp-auto-tag">{auto ? '演示中' : '已暂停'}</span>}
        {!page.script && page.status && (
          <span className="sp-auto-tag" data-status="">
            {page.status(values, motion)}
          </span>
        )}
        <button
          type="button"
          className="sp-replay"
          title="重播"
          aria-label="重播"
          onClick={onReplay}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" />
          </svg>
        </button>
      </div>
    </div>
  );
}
