import type { CSSProperties, RefObject } from 'react';
import { hasPointer } from '../lib/demo';
import type { PageDef, PresetDot, Values } from '../pages/types';
import type { Pointer } from './useAutoDemo';

/* 大舞台：一块大的面（库的 .ll-face）。页面定义写了 plain 的页舞台只留一个暗的底，写了 clear 的页舞台透明。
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
  const user = (e: { nativeEvent: Event }) => {
    if (e.nativeEvent.isTrusted) onUser();
  };
  return (
    <div
      className="sp-stage-wrap"
      ref={boxRef}
      data-auto={auto ? '' : undefined}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') onMouseEnter();
      }}
      onPointerDownCapture={user}
      onKeyDownCapture={user}
    >
      <div
        className={`sp-stage ll-face${page.plain ? ' sp-plain' : ''}${page.clear ? ' sp-clear' : ''}`}
        style={style}
      >
        <div className="sp-zoom" key={run}>
          <page.Stage v={values} set={onSet} />
        </div>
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
