/* 数字框、滑杆共用的几样：逐帧的循环、不过头的弹簧、一位一位滚的数（Readout）。React 只画空架子（Num.tsx），字和位置都由这里直接写 */
import { motionOn } from '@luoli/ui/motion';
import { cleanDigits, typedNumber } from './rules';

export interface Loop {
  go(): void;
  stop(): void;
  readonly on: boolean;
}
/** 每帧叫一次 step(隔了多少秒)，它回假就停 */
export function loopOf(step: (dt: number) => boolean): Loop {
  let raf = 0;
  let last = 0;
  const frame = (now: number) => {
    const dt = Math.max(0.001, (now - last) / 1000);
    last = now;
    raf = 0;
    if (step(dt)) raf ||= requestAnimationFrame(frame);
  };
  return {
    go() {
      if (raf) return;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    },
    stop() {
      cancelAnimationFrame(raf);
      raf = 0;
    },
    get on() {
      return raf !== 0;
    },
  };
}

export interface Chaser {
  p: number;
  v: number;
}
/** 不过头的弹簧，直接算出隔 dt 秒以后在哪，掉帧也不会乱跳。到了（差不到 eps）回假 */
export function chase(s: Chaser, to: number, dt: number, stiff: number, eps: number): boolean {
  const x = s.p - to;
  const c = s.v + stiff * x;
  const e = Math.exp(-stiff * dt);
  s.p = to + (x + c * dt) * e;
  s.v = (s.v - c * stiff * dt) * e;
  if (Math.abs(s.p - to) >= eps || Math.abs(s.v) >= eps * 20) return true;
  s.p = to;
  s.v = 0;
  return false;
}

export function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  into: HTMLElement,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  into.append(el);
  return el;
}

/* 一个数字占多宽，取整到设备像素：每个数字落在一样的位置上，清楚的程度才一样。余下的零头给打字时的输入框当字距 */
let measured = { dpr: 0, width: 0, gap: 0 };
function digit(near: HTMLElement) {
  const dpr = window.devicePixelRatio || 1;
  if (measured.dpr === dpr) return measured;
  const probe = make('span', 'set-num-probe', near);
  probe.textContent = '0000000000';
  const raw = probe.getBoundingClientRect().width / 10;
  probe.remove();
  const width = Math.round(raw * dpr) / dpr;
  measured = { dpr, width, gap: width - raw };
  return measured;
}

interface Cell {
  el: HTMLElement;
  /** 正对着的一格、滚过来的一格 */
  a: HTMLElement;
  b: HTMLElement;
  /** 滚到第几格、要滚到第几格、多快 */
  p: number;
  to: number;
  v: number;
  text: string;
  /** 每一格上写的字 */
  at: Record<number, string>;
}

/** 滚一格走多远（像素） */
const ROLL = 20;

export interface ReadoutParts {
  /** 整个数（带单位），能拿焦点；打字时写 data-editing，空着时写 data-none */
  el: HTMLElement;
  /** 数和单位；从左边写起的，位数变了时它从原处滑过去 */
  row: HTMLElement;
  digits: HTMLElement;
}
export interface ReadoutOptions {
  /** 数从左边写起（数字框），不是靠右（滑杆） */
  left: boolean;
  /** 能空着 */
  nullable: boolean;
  /** 能打小数点 */
  decimal: boolean;
  /** 打字时输入框的读屏名 */
  label: string;
}

/** 一个会滚的数。每一位各滚各的，只有变了的几位动；停下来以后就是普通的字，没有 transform */
export class Readout {
  private cells: Cell[] = [];
  private shift: Chaser = { p: 0, v: 0 };
  private count = 0;
  private text: string | null = null;
  private input: HTMLInputElement | null = null;
  private loop: Loop;

  constructor(
    private parts: ReadoutParts,
    private opt: ReadoutOptions,
  ) {
    this.loop = loopOf((dt) => this.step(dt));
    this.fit();
  }

  get editing() {
    return this.input !== null;
  }

  /** 缩放变了：一个数字的宽重新量 */
  fit() {
    const { width, gap } = digit(this.parts.el);
    this.parts.el.style.setProperty('--dw', `${width}px`);
    this.parts.el.style.setProperty('--dg', `${gap.toFixed(3)}px`);
  }

  destroy() {
    this.loop.stop();
    this.input?.remove();
    this.input = null;
    for (const c of this.cells) c.el.remove();
    this.cells = [];
  }

  /** 换成另一个数。dir 是往哪边滚：变大从下面上来，变小从上面下来，0 是直接换 */
  show(v: number | null, dir = 0) {
    const text = v === null ? '' : String(v);
    this.parts.el.toggleAttribute('data-none', !text);
    if (text === this.text && !dir && !this.loop.on) return;
    if (!motionOn() || !this.text || !text) dir = 0;
    this.text = text;
    const chars = [...text].reverse();
    const was = this.count;
    this.count = chars.length;
    for (let i = 0; i < Math.max(this.cells.length, chars.length); i++) {
      const c = (this.cells[i] ??= this.cell(i));
      const t = chars[i] ?? '';
      if (!dir) {
        c.text = t;
        this.settle(c);
        this.draw(c);
      } else if (c.text !== t) {
        c.text = t;
        c.to += dir;
        c.at[c.to] = t;
      }
    }
    this.wide(this.count);
    if (dir) {
      if (this.opt.left) this.shift.p -= (this.count - was) * measured.width;
      this.slide();
      this.loop.go();
      return;
    }
    this.shift = { p: 0, v: 0 };
    this.slide();
    this.loop.stop();
    this.trim();
  }

  /**
   * 直接打字。first 是键盘上已经敲下的那个数字，没有时全选现在的数。回车、失焦算打完（清空时：能空着的就是空着，
   * 不能的当没改），Esc 放弃；back 是用键盘结束时焦点还给谁
   */
  edit(first: string | undefined, done: (v: number | null) => void, back: () => void) {
    if (this.input) return;
    if (this.loop.on) this.show(typedNumber(this.text ?? ''));
    const i = make('input', 'set-num-in', this.parts.digits);
    this.input = i;
    i.inputMode = this.opt.decimal ? 'decimal' : 'numeric';
    i.autocomplete = 'off';
    i.maxLength = 8;
    i.value = first ?? this.text ?? '';
    i.setAttribute('aria-label', this.opt.label);
    this.parts.el.setAttribute('data-editing', '');
    const grow = () => this.wide(Math.max(1, i.value.length));
    const end = (save: boolean) => {
      if (this.input !== i) return;
      this.input = null;
      const v = typedNumber(i.value);
      this.parts.el.removeAttribute('data-editing');
      i.remove();
      this.wide(this.count);
      const was = typedNumber(this.text ?? '');
      if (save && v !== was && (v !== null || this.opt.nullable)) done(v);
    };
    i.oninput = () => {
      const v = cleanDigits(i.value, this.opt.decimal);
      if (v !== i.value) i.value = v;
      grow();
    };
    i.onblur = () => end(true);
    i.onkeydown = (e) => {
      if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      end(e.key === 'Enter');
      back();
    };
    grow();
    i.focus({ preventScroll: true });
    if (first === undefined) i.select();
  }

  private cell(i: number): Cell {
    const el = make('span', 'set-num-c', this.parts.digits);
    el.style.right = `calc(var(--dw) * ${i})`;
    const a = make('b', '', el);
    const b = make('i', '', el);
    return { el, a, b, p: 0, to: 0, v: 0, text: '', at: { 0: '' } };
  }
  private settle(c: Cell) {
    c.p = c.to = c.v = 0;
    c.at = { 0: c.text };
  }
  private draw(c: Cell) {
    const k = Math.round(c.p);
    const off = c.p - k;
    const put = (el: HTMLElement, text: string, y: number) => {
      if (el.textContent !== text) el.textContent = text;
      el.style.transform = y ? `translateY(${y.toFixed(2)}px)` : '';
      const far = Math.abs(y) / ROLL;
      el.style.opacity = y ? Math.max(0, 1 - far * far * 1.5).toFixed(3) : '';
    };
    put(c.a, c.at[k] ?? '', -off * ROLL);
    if (off) put(c.b, c.at[off > 0 ? k + 1 : k - 1] ?? '', (off > 0 ? 1 - off : -1 - off) * ROLL);
    else put(c.b, '', 0);
  }
  private step(dt: number): boolean {
    let more = false;
    for (const c of this.cells) {
      if (c.p === c.to) continue;
      if (chase(c, c.to, dt, 24, 0.006)) more = true;
      else this.settle(c);
      this.draw(c);
    }
    if (this.shift.p) {
      if (chase(this.shift, 0, dt, 24, 0.06)) more = true;
      this.slide();
    }
    this.trim();
    return more;
  }
  /** 少了的几位滚走以后拿掉 */
  private trim() {
    for (let c = this.cells.at(-1); c && !c.text && !c.to; c = this.cells.at(-1)) {
      c.el.remove();
      this.cells.pop();
    }
  }
  private slide() {
    const { p } = this.shift;
    this.parts.row.style.transform = p ? `translateX(${p.toFixed(2)}px)` : '';
  }
  private wide(n: number) {
    this.parts.digits.style.width = `calc(var(--dw) * ${n})`;
  }
}

/** 停手多久再存（毫秒）：按加减、方向键、滚轮的 */
const PAUSE_MS = 600;

/** 现在的值，和什么时候该存 */
export class Held {
  /** 最后交出去的（或外面给的）值 */
  private good: number | null;
  private timer = 0;
  constructor(
    public v: number | null,
    private paint: (v: number | null, dir: number) => void,
    private onSave: (v: number | null) => void,
  ) {
    this.good = v;
  }
  /** 改过、还没交出去 */
  get dirty() {
    return !Object.is(this.v, this.good);
  }
  /** 换成 v。roll 是滚过去；when：now 立刻存，later 停手一会儿再存，不写先不存 */
  to(v: number | null, roll: boolean, when?: 'now' | 'later') {
    if (!Object.is(v, this.v)) {
      const dir = roll ? Math.sign((v ?? 0) - (this.v ?? 0)) : 0;
      this.v = v;
      this.paint(v, dir);
    }
    if (when === 'now') this.save();
    else if (when === 'later') {
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.save(), PAUSE_MS);
    }
  }
  /** 正按着、拖着：先别存 */
  hold() {
    window.clearTimeout(this.timer);
  }
  save() {
    window.clearTimeout(this.timer);
    if (!this.dirty) return;
    this.good = this.v;
    this.onSave(this.v);
  }
  /** 外面的值变了（存好、放弃修改、撤销、别的标签页改了）。这里改过还没交出去的不盖掉 */
  sync(v: number | null) {
    if (!this.dirty) this.reset(v);
  }
  reset(v: number | null) {
    window.clearTimeout(this.timer);
    this.good = v;
    this.to(v, true);
  }
}

/** 键盘上往哪走、走几步 */
export const KEY_STEPS: Record<string, number> = {
  ArrowUp: 1,
  ArrowRight: 1,
  ArrowDown: -1,
  ArrowLeft: -1,
  PageUp: 10,
  PageDown: -10,
};
export const isDigit = (e: KeyboardEvent) =>
  /^\d$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey;
