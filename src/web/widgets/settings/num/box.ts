/* 数字框：像下拉那样，数从左边写起，最右边一对上下小箭头。改法：点数字直接打、箭头（按住连着走，越走越快）、方向键、
   点过它以后的滚轮。界面上的架子在 Num.tsx */
import { Held, KEY_STEPS, Readout, isDigit } from './kit';
import type { ReadoutOptions, ReadoutParts } from './kit';
import { boxNext } from './rules';
import type { NumRange } from './rules';

export interface NumParts extends ReadoutParts {
  /** 整颗胶囊 */
  box: HTMLElement;
}
export interface NumOptions extends Omit<ReadoutOptions, 'left'> {
  range: NumRange;
  onSave: (v: number | null) => void;
  /** 值变了（还没存）：读屏的几样由界面写 */
  onShow: (v: number | null) => void;
}
export interface NumControl {
  readonly dirty: boolean;
  sync(v: number | null): void;
  /** 没存成：回到外面给的值 */
  reset(v: number | null): void;
  /** 缩放变了，重新量 */
  fit(): void;
  /** 拿掉时把停手那一会儿里还没存的存了 */
  destroy(): void;
}

/** 按住箭头：先走一步，停这么久再连着走 */
const HOLD_MS = 380;

export function numBox(
  parts: NumParts & { up: HTMLElement; down: HTMLElement },
  value: number | null,
  opt: NumOptions,
): NumControl {
  const { box, el, up, down } = parts;
  const { range } = opt;
  const off = new AbortController();
  const on = { signal: off.signal };
  const locked = () => box.hasAttribute('data-locked');
  const nullable = range.first !== undefined;
  /* 刚从空着往上走到 first，还没再动过 */
  let fresh = false;

  const r = new Readout(parts, { ...opt, left: true });
  const paint = (v: number | null) => {
    down.toggleAttribute('data-end', v === null || (v <= range.min && !nullable));
    up.toggleAttribute('data-end', v !== null && v >= range.max);
    opt.onShow(v);
  };
  const held = new Held(
    value,
    (v, dir) => {
      r.show(v, dir);
      paint(v);
    },
    opt.onSave,
  );
  r.show(value);
  paint(value);

  const next = (d: number, holding = false) =>
    boxNext(held.v, d, range, { held: holding, fresh: fresh && nullable });
  const go = (d: number, when?: 'later', holding = false) => {
    const v = next(d, holding);
    const rising = held.v === null && v !== null;
    held.to(v, true, when);
    fresh = rising;
  };
  const type = (first?: string) =>
    r.edit(
      first,
      (v) => held.to(v, false, 'now'),
      () => el.focus({ preventScroll: true }),
    );

  const arrow = (btn: HTMLElement, d: number) => {
    let timer = 0;
    let steps = 0;
    const stop = () => {
      if (!steps) return;
      window.clearTimeout(timer);
      steps = 0;
      held.to(held.v, false, 'later');
    };
    const step = () => {
      const v = next(d, steps > 0);
      if (Object.is(v, held.v)) return stop();
      go(d, undefined, steps > 0);
      steps++;
      timer = window.setTimeout(step, steps === 1 ? HOLD_MS : Math.max(45, 130 - steps * 7));
    };
    btn.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button || r.editing || locked()) return;
        e.preventDefault();
        e.stopPropagation();
        btn.setPointerCapture(e.pointerId);
        held.hold();
        step();
      },
      on,
    );
    for (const end of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
      btn.addEventListener(end, stop, on);
    btn.addEventListener('contextmenu', (e) => e.preventDefault(), on);
    /* 读屏软件点的没有按下、抬起 */
    btn.addEventListener(
      'click',
      (e) => {
        e.stopPropagation();
        if (!e.detail && !locked()) go(d, 'later');
      },
      on,
    );
  };
  arrow(up, 1);
  arrow(down, -1);

  /* 在胶囊上按下又松开才算点；鼠标按着移出去的不算（手指抬起时先来「离开」再来「点击」） */
  let pressed = false;
  box.addEventListener('pointerenter', () => box.setAttribute('data-over', ''), on);
  box.addEventListener(
    'pointerleave',
    (e) => {
      if (e.pointerType === 'mouse') pressed = false;
      box.removeAttribute('data-over');
    },
    on,
  );
  box.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button || r.editing || locked()) return;
      box.setAttribute('data-mouse', '');
      pressed = true;
    },
    on,
  );
  box.addEventListener('pointercancel', () => (pressed = false), on);
  box.addEventListener(
    'click',
    () => {
      if (pressed) type();
      pressed = false;
    },
    on,
  );
  /* 滚轮：焦点在它上面才认，路过时照样滚页面，免得滚着页面把数改了 */
  let turned = 0;
  box.addEventListener(
    'wheel',
    (e) => {
      if (locked() || r.editing || document.activeElement !== el) return;
      e.preventDefault();
      e.stopPropagation();
      turned = Math.abs(e.deltaY) >= 50 ? Math.sign(e.deltaY) * 30 : turned + e.deltaY;
      if (Math.abs(turned) < 30) return;
      const d = turned < 0 ? 1 : -1;
      turned = 0;
      go(d, 'later');
    },
    { ...on, passive: false },
  );
  el.addEventListener(
    'keydown',
    (e) => {
      if (e.target !== el || locked()) return;
      box.removeAttribute('data-mouse');
      const d = KEY_STEPS[e.key];
      if (d) go(d, 'later');
      else if ((e.key === 'Enter' && !e.repeat) || e.key === 'F2') type();
      else if (isDigit(e)) type(e.key);
      else return;
      e.preventDefault();
    },
    on,
  );

  return {
    get dirty() {
      return held.dirty;
    },
    sync: (v) => held.sync(v),
    reset: (v) => held.reset(v),
    fit: () => r.fit(),
    destroy() {
      held.save();
      off.abort();
      r.destroy();
    },
  };
}
