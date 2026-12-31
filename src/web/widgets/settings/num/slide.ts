/* 滑杆：左边一排竖格，右边是数。拖、点、方向键都停在格子上；点右边的数直接打，可以超出滑杆的两头。架子在 Num.tsx */
import { clamp } from '@luoli/ui/util';
import { motionOn } from '@luoli/ui/motion';
import type { NumControl, NumOptions, NumParts } from './box';
import { Held, KEY_STEPS, Readout, chase, isDigit, loopOf } from './kit';
import type { Chaser } from './kit';
import { slideAt, slidePos, stepTo } from './rules';
import type { SlideSpec } from './rules';

type Rgba = [number, number, number, number];
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const blend = (a: Rgba, b: Rgba, k: number) => a.map((x, i) => mix(x, b[i], k)) as Rgba;
const css = ([r, g, b, a]: Rgba) =>
  `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${a.toFixed(3)})`;

/* hot：0 平时、0.5 停在上面、1 拖着。走过的格、把手那一格的颜色，把手那一格高出多少。颜色跟着 hot 逐帧算，画布里用不了变量，写成数 */
const past = (hot: number): Rgba => [84 + hot * 22, 100 + hot * 24, 190 + hot * 40, 1];
const here = (hot: number): Rgba => [138 + hot * 90, 150 + hot * 85, 232 + hot * 23, 1];
const tall = (hot: number) => 9 + hot * 6;
const DEFAULT_MARK: Rgba = [170, 180, 255, 0.5];

/** 值在 lo 时把手离左边多远，在 hi 时离右边多远（像素） */
const PAD_START = 18;
const PAD_END = 8;
const HEIGHT = 38;
/** 格和格大约隔多远 */
const GAP = 6.1;

/**
 * 画一排竖格：走过的亮，离得最近的那根最高最亮，拖的时候左边跟着起伏；右边的不动，免得看着多走了几步。粗细、间隔、高低都取整到设备像素。
 * 不超过 20 步的，每一步都数得出来：一步一格；步和步离得远时像尺子那样，整步的高一点、亮一点，中间用矮格填上。
 * x 是把手在哪（像素），def 是默认值在哪（0 到 1），停在上面才亮
 */
function drawComb(
  cv: HTMLCanvasElement,
  steps: number,
  x: number,
  hot: number,
  def: number | null,
) {
  const g = cv.getContext('2d');
  const width = cv.clientWidth;
  if (!g || width < 60) return;
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(width * dpr)) {
    cv.width = Math.round(width * dpr);
    cv.height = Math.round(HEIGHT * dpr);
  }
  g.clearRect(0, 0, cv.width, cv.height);
  const bar = (at: number, h: number, color: Rgba) => {
    const w = Math.round(3 * dpr);
    const half = Math.round((h * dpr) / 2);
    g.fillStyle = css(color);
    g.beginPath();
    g.roundRect(
      Math.round(at * dpr) - Math.floor(w / 2),
      Math.round((HEIGHT / 2) * dpr - half),
      w,
      half * 2,
      w / 2,
    );
    g.fill();
  };

  const long = width - PAD_START - PAD_END;
  const few = steps <= 20;
  const per = few && long / steps > 16 ? Math.round(long / steps / GAP) : 1;
  const n = few ? steps * per : Math.round(long / GAP);
  const lit = Math.min(1, hot * 2);
  const idle: Rgba = [255, 255, 255, 0.1 + hot * 0.03];
  const at = (x - PAD_START) / (long / n);
  const top = Math.round(at);
  const peak = mix(top, at, clamp(hot * 2 - 1, 0, 1));
  const mark = def === null ? -1 : Math.round(def * n);
  for (let i = 0; i <= n; i++) {
    const far = i - peak;
    const whole = per > 1 && i % per === 0;
    const up = i > top ? 0 : i === top ? 1 : Math.exp((-far * far) / (0.45 + hot * 2.4));
    const marked = i === mark && i !== top;
    const h = Math.max(up * tall(hot), whole ? 4 : 0);
    const color =
      i === top
        ? here(hot)
        : i < top
          ? blend(past(hot), here(hot), Math.max(up * 0.5, whole ? 0.45 : 0))
          : marked
            ? blend(idle, DEFAULT_MARK, lit)
            : whole
              ? ([255, 255, 255, idle[3] + 0.1] satisfies Rgba)
              : idle;
    bar(PAD_START + (long * i) / n, 8 + (marked ? Math.max(h, 5 * lit) : h), color);
  }
}

export function numSlide(
  parts: NumParts & { track: HTMLElement; canvas: HTMLCanvasElement },
  value: number,
  opt: NumOptions & { slide: SlideSpec; def: number | null },
): NumControl {
  const { box, el, track, canvas } = parts;
  const { slide, range } = opt;
  const off = new AbortController();
  const on = { signal: off.signal };
  const locked = () => box.hasAttribute('data-locked');
  const steps = (slide.hi - slide.lo) / slide.step;
  const def = opt.def === null ? null : slidePos(opt.def, slide);

  /* 把手在哪、要到哪；按下时从原处滑到手下面的那一段；亮不亮。都是 0 到 1 */
  const pos: Chaser = { p: 0, v: 0 };
  const lag: Chaser = { p: 0, v: 0 };
  const hot: Chaser = { p: 0, v: 0 };
  let goal = 0;
  let width = 0;
  let over = false;
  let drag: { grip: number; p: number; from: number | null; x: number; moved: boolean } | null =
    null;
  /* 按下了、还不知道是要拖还是要打字（按在数上）、要滚页面（手指） */
  let wait: { x: number; y: number; onText: boolean } | null = null;

  const r = new Readout(parts, { ...opt, left: false });
  const span = () => width - PAD_START - PAD_END;
  const draw = () => {
    if (width) drawComb(canvas, steps, PAD_START + span() * pos.p, hot.p, def);
  };
  const loop = loopOf((dt) => {
    let more: boolean;
    if (drag) {
      more = chase(lag, 0, dt, 22, 0.0008);
      pos.p = clamp(drag.p + lag.p, 0, 1);
      pos.v = 0;
    } else more = chase(pos, goal, dt, 22, 0.0006);
    const heat = drag ? 1 : over ? 0.5 : 0;
    if (hot.p !== heat && chase(hot, heat, dt, 20, 0.01)) more = true;
    draw();
    return more;
  });
  const glide = () => {
    if (motionOn() && width) return loop.go();
    pos.p = goal;
    pos.v = 0;
    draw();
  };
  const heatUp = () => {
    if (motionOn()) return loop.go();
    hot.p = drag ? 1 : over ? 0.5 : 0;
    draw();
  };

  const held = new Held(
    value,
    (v, dir) => {
      r.show(v, dir);
      opt.onShow(v);
      goal = slidePos(v ?? slide.lo, slide);
      if (!drag) glide();
    },
    opt.onSave,
  );
  r.show(value);
  opt.onShow(value);
  pos.p = goal = slidePos(value, slide);

  const sizes = new ResizeObserver(() => {
    width = track.clientWidth;
    if (!loop.on) draw();
  });
  sizes.observe(track);

  const type = (first?: string) =>
    r.edit(
      first,
      (v) => held.to(v, false, 'now'),
      () => track.focus({ preventScroll: true }),
    );
  const rawAt = (x: number) => {
    const at = track.getBoundingClientRect();
    return (x - at.left - PAD_START) / (at.width - PAD_START - PAD_END);
  };
  /* 按在把手上：把手不动，跟着手走。按在别处：先滑到手下面，手已经在动也照样跟 */
  const begin = (e: PointerEvent, x0 = e.clientX) => {
    width = track.clientWidth;
    held.hold();
    const p = clamp(rawAt(e.clientX), 0, 1);
    const near =
      Math.abs(clamp(rawAt(x0), 0, 1) - pos.p) * span() < (e.pointerType === 'touch' ? 22 : 12);
    drag = {
      grip: near ? rawAt(x0) - pos.p : 0,
      p: near ? pos.p : p,
      from: held.v,
      x: e.clientX,
      moved: false,
    };
    lag.p = near || !motionOn() ? 0 : pos.p - p;
    lag.v = 0;
    box.setAttribute('data-mouse', '');
    if (!near) held.to(slideAt(p, slide), true);
    if (motionOn()) loop.go();
    else heatUp();
  };
  const follow = (e: PointerEvent) => {
    if (!drag || (!drag.moved && Math.abs(e.clientX - drag.x) < 2)) return;
    drag.moved = true;
    drag.p = clamp(rawAt(e.clientX) - drag.grip, 0, 1);
    held.to(slideAt(drag.p, slide), false);
    if (loop.on) return;
    pos.p = clamp(drag.p + lag.p, 0, 1);
    draw();
  };
  const finish = () => {
    drag = null;
    goal = slidePos(held.v ?? slide.lo, slide);
    glide();
    heatUp();
  };

  box.addEventListener(
    'pointerenter',
    () => {
      over = true;
      if (!locked()) heatUp();
    },
    on,
  );
  box.addEventListener(
    'pointerleave',
    () => {
      over = false;
      heatUp();
    },
    on,
  );
  box.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button || r.editing || locked() || drag) return;
      const onText = el.contains(e.target as Node);
      box.setPointerCapture(e.pointerId);
      if (onText || e.pointerType === 'touch') wait = { x: e.clientX, y: e.clientY, onText };
      else begin(e);
    },
    on,
  );
  box.addEventListener(
    'pointermove',
    (e) => {
      if (wait) {
        const dx = Math.abs(e.clientX - wait.x);
        if (dx > 4 && dx > Math.abs(e.clientY - wait.y)) {
          const { x } = wait;
          wait = null;
          begin(e, x);
          drag!.moved = true;
        }
      }
      follow(e);
    },
    on,
  );
  box.addEventListener(
    'pointerup',
    (e) => {
      if (wait) {
        const { onText } = wait;
        wait = null;
        if (onText) return type();
        begin(e);
      }
      if (!drag) return;
      finish();
      held.save();
    },
    on,
  );
  box.addEventListener(
    'pointercancel',
    () => {
      wait = null;
      if (!drag) return;
      const { from } = drag;
      finish();
      held.to(from, true);
    },
    on,
  );
  track.addEventListener(
    'keydown',
    (e) => {
      if (locked() || held.v === null) return;
      const v = held.v;
      const d = KEY_STEPS[e.key];
      const next = d
        ? clamp(stepTo(v, d, slide.step), Math.min(slide.lo, v), Math.max(slide.hi, v))
        : e.key === 'Home'
          ? slide.lo
          : e.key === 'End'
            ? slide.hi
            : null;
      box.removeAttribute('data-mouse');
      if (next !== null) held.to(clamp(next, range.min, range.max), true, 'later');
      else if (e.key === 'Enter' && !e.repeat) type();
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
    sync: (v) => {
      if (!drag) held.sync(v);
    },
    reset: (v) => held.reset(v),
    fit: () => {
      r.fit();
      draw();
    },
    destroy() {
      held.save();
      off.abort();
      loop.stop();
      sizes.disconnect();
      r.destroy();
    },
  };
}
