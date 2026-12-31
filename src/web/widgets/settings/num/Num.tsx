import { useEffect, useRef } from 'react';
import type { KeyboardEvent } from 'react';
import { Chevron } from '@luoli/ui/controls';
import { numBox } from './box';
import type { NumControl } from './box';
import { numSlide } from './slide';
import type { SlideSpec } from './rules';

/* 数字的控件：给了 slide 是滑杆，没给是数字框。这里只画空架子，字、格子、读屏的值由 box.ts、slide.ts 直接写。
   改了什么时候存：打完字、松手马上存；箭头、方向键、滚轮停手一会儿再存；这时被拿掉（换了分组、关了窗）也照样存。
   没存进去时 value 仍是没存的那个值，写成红的（invalid） */

/** 没有上限时最多能打到几 */
const NO_MAX = 9_999_999;

export interface NumProps {
  label: string;
  value: number | null;
  /** 存一次；回假是没存成，数退回 value */
  onSave: (v: number | null) => void | Promise<boolean | void>;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  /** 能空着：空着时写的字，和空着时往上走到的第一个数（按显示的单位） */
  empty?: { text: string; first: number };
  slide?: SlideSpec;
  /** 默认值，滑杆上那一格亮一点 */
  def?: number;
  /** 显示的单位是存着的多少倍（k token 是 1000）。slide、first 按显示的单位；存着的不是整倍数时照实写小数，不改它 */
  scale?: number;
  disabled?: boolean;
  invalid?: boolean;
  id?: string;
  /** 焦点在控件上按 Esc：放弃了没存进去的值就回真，这一下不再往上走 */
  onEscape?: () => boolean;
}

export function Num({
  label,
  value,
  onSave,
  unit = '',
  min = 0,
  max = NO_MAX,
  step,
  empty,
  slide,
  def,
  scale = 1,
  disabled,
  invalid,
  id,
  onEscape,
}: NumProps) {
  const box = useRef<HTMLDivElement>(null);
  const el = useRef<HTMLSpanElement>(null);
  const row = useRef<HTMLSpanElement>(null);
  const digits = useRef<HTMLSpanElement>(null);
  const up = useRef<HTMLButtonElement>(null);
  const down = useRef<HTMLButtonElement>(null);
  const track = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const control = useRef<NumControl | null>(null);

  const out = (v: number | null) => (v === null ? null : Math.round(v * scale));
  const shown = value === null ? null : value / scale;
  const now = useRef({ onSave, shown });
  now.current = { onSave, shown };

  /* 单位里有数量级的（k token）紧跟着数，读出来也不断开 */
  const tight = unit.startsWith('k ');
  const spec = JSON.stringify([slide, min, max, step, empty?.first, def, scale, label, unit]);
  useEffect(() => {
    const parts = {
      box: box.current!,
      el: el.current!,
      row: row.current!,
      digits: digits.current!,
    };
    const stop = track.current ?? parts.el;
    const opt = {
      range: { min: min / scale, max: max / scale, step, first: empty?.first },
      nullable: !!empty,
      decimal: scale !== 1,
      label,
      onSave: (v: number | null) =>
        void Promise.resolve(now.current.onSave(out(v))).then((ok) => {
          if (ok === false) control.current?.reset(now.current.shown);
        }),
      onShow: (v: number | null) => {
        if (v === null) stop.removeAttribute('aria-valuenow');
        else stop.setAttribute('aria-valuenow', String(v));
        const text = v === null ? (empty?.text ?? '') : `${v}${tight ? '' : ' '}${unit}`;
        stop.setAttribute('aria-valuetext', text);
      },
    };
    const c = slide
      ? numSlide(
          { ...parts, track: track.current!, canvas: canvas.current! },
          now.current.shown ?? slide.lo,
          { ...opt, slide, def: def === undefined ? null : def / scale },
        )
      : numBox({ ...parts, up: up.current!, down: down.current! }, now.current.shown, opt);
    control.current = c;
    const fit = () => c.fit();
    window.addEventListener('resize', fit);
    return () => {
      window.removeEventListener('resize', fit);
      control.current = null;
      c.destroy();
    };
  }, [spec]);
  useEffect(() => control.current?.sync(shown), [shown]);

  const stop = {
    id,
    tabIndex: disabled ? -1 : 0,
    'aria-label': label,
    'aria-disabled': disabled || undefined,
    'aria-invalid': invalid || undefined,
  };
  const readout = (
    <span
      ref={el}
      className="set-num-v"
      {...(slide
        ? {}
        : {
            role: 'spinbutton',
            'aria-valuemin': min / scale,
            'aria-valuemax': max === NO_MAX ? undefined : max / scale,
            ...stop,
          })}
    >
      <span ref={row} className="set-num-row">
        {empty && <span className="set-num-none">{empty.text}</span>}
        <span ref={digits} className="set-num-digits" />
        <span className="set-num-unit" data-tight={tight ? '' : undefined}>
          {unit}
        </span>
      </span>
    </span>
  );
  return (
    <div
      ref={box}
      className="set-num"
      data-kind={slide ? 'slide' : 'box'}
      data-locked={disabled ? '' : undefined}
      data-invalid={invalid ? '' : undefined}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key === 'Escape' && onEscape?.()) e.stopPropagation();
      }}
    >
      {slide ? (
        <>
          <span
            ref={track}
            className="set-num-track"
            role="slider"
            aria-valuemin={slide.lo}
            aria-valuemax={slide.hi}
            {...stop}
          >
            <canvas ref={canvas} className="set-num-comb" />
          </span>
          {readout}
        </>
      ) : (
        <>
          {readout}
          <button
            ref={up}
            type="button"
            className="set-num-arrow"
            data-dir="up"
            tabIndex={-1}
            aria-label="增加"
            aria-disabled={disabled || undefined}
          >
            <Chevron dir="up" />
          </button>
          <button
            ref={down}
            type="button"
            className="set-num-arrow"
            data-dir="down"
            tabIndex={-1}
            aria-label="减少"
            aria-disabled={disabled || undefined}
          >
            <Chevron dir="down" />
          </button>
        </>
      )}
    </div>
  );
}
