import { motionOn } from '@luoli/ui/motion';
import { snapRect } from '../../shell/snap';
import { cutsOf, pickMarks } from './bins';
import { GUTTER, paint, partOf, plotLeft, running, valueOf } from './chart-paint';
import type { AxisText, Ink, Layer, Scene, Side, Tween } from './chart-paint';
import { abbrCount } from './format';
import { DATA_MS, SWAP_MS } from './motion';
import type { Series } from './series';

/* 一张图的画布：记着画哪几层、各走到哪，停着时自己重画，形变时由外壳逐帧叫 draw（shell/morph.ts 的 registerPlot）。
   卡片和整页各有一张，换范围时两张走同样的动画，展开、收起正好碰上时接得上。 */

/** 时间轴上相邻两个字的左边至少隔多远 */
const MARK_STEP = { card: 60, page: 140 };

/** 卡片里放柱子的地方多宽。整页打开时要照它知道卡片里是怎么分的 */
let cardWidth = 300;
export const cardInner = () => cardWidth;

/** 分法一样：一根代表的时间相同 */
const alike = (a: Series, b: Series) => a.unit === b.unit && a.n === b.n;
const cutsBetween = (card: Side, page: Side) =>
  card === page ? [] : cutsOf(card.s.bins.edges, page.s.bins.edges);

const css = (el: Element, name: string) => getComputedStyle(el).getPropertyValue(name).trim();

export interface Shown {
  /** 哪张图、哪个范围：换了就是旧的缩下去、新的长上来；没换只是数变了 */
  key: string;
  card: Series;
  page: Series;
  since: string;
}

export class ChartView {
  readonly canvas = document.createElement('canvas');
  private c = this.canvas.getContext('2d')!;
  private ink: Ink;
  private font: string;
  private widths = new Map<string, number>();
  private layers: Layer[] = [];
  private shown: Shown | null = null;
  private scene: Scene = { layers: [], axis: [], since: null, gutter: GUTTER, hot: -1 };
  private raf = 0;
  /** 盒子多大；画布按它定大小，路上只换画的内容 */
  private w = 0;
  private h = 0;
  /** 上一次画的大小和 k */
  private last: [number, number, number];

  constructor(
    private host: HTMLElement,
    private full: boolean,
  ) {
    this.last = [0, 0, full ? 1 : 0];
    this.ink = {
      bars: [css(host, '--ll-c0'), css(host, '--ll-c1'), css(host, '--ll-c2')],
      hot: css(host, '--ll-accent-text'),
      text: css(host, '--ll-fg-dim'),
      line: css(host, '--ll-white'),
    };
    this.font = `${css(host, '--ll-text-12')} ${getComputedStyle(host).fontFamily}`;
    host.prepend(this.canvas);
    document.fonts.addEventListener('loadingdone', this.reflow);
  }
  dispose() {
    cancelAnimationFrame(this.raf);
    document.fonts.removeEventListener('loadingdone', this.reflow);
    this.canvas.remove();
  }

  /** 盒子的大小变了：画布跟着变，内容当场补上。返回放柱子的地方多宽 */
  fit(): number {
    const dpr = window.devicePixelRatio || 1;
    const { width: w, height: h } = this.box(dpr);
    if (w > 0 && h > 0) {
      this.w = w;
      this.h = h;
      if (!this.full) cardWidth = w;
      /* 多给一个像素：外壳给的大小按两边各自取整，可能比盒子大一个 */
      const bw = Math.ceil(w * dpr) + 1;
      const bh = Math.ceil(h * dpr) + 1;
      if (this.canvas.width !== bw || this.canvas.height !== bh) {
        Object.assign(this.canvas, { width: bw, height: bh });
        Object.assign(this.canvas.style, { width: `${bw / dpr}px`, height: `${bh / dpr}px` });
        this.reflow();
      }
    }
    return this.inner();
  }
  /** 盒子占多大，和外壳量两头用同一种取整：各取各的，交接的那一帧柱子和字会差一个设备像素。
      整页可能还在路上，照它那一层算 */
  private box(dpr: number) {
    const r = this.host.getBoundingClientRect();
    const o = this.host.closest('.view-in')?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const { width, height } = snapRect(
      { left: r.left - o.left, top: r.top - o.top, width: r.width, height: r.height },
      dpr,
    );
    /* 右边减左边会带出一点小数误差，画的时候正好碰上半个像素就舍错边：再凑一次，和外壳给的一模一样 */
    const px = (v: number) => Math.round(v * dpr) / dpr;
    return { width: px(width), height: px(height) };
  }
  private inner = () => this.w - plotLeft(this.scene.gutter, this.full ? 1 : 0);

  /** 换成要画的。null 是还没有数：只留横线 */
  show(next: Shown | null, animate: boolean) {
    const move = animate && motionOn();
    const now = performance.now();
    const tween = (from: number, to: number, ms: number): Tween => ({
      from,
      to,
      t0: now,
      ms: move ? ms : 0,
    });
    const cur = this.layers.at(-1);
    const same = !!next && this.shown?.key === next.key && !!cur;
    if (next && same) {
      const side = (old: Side, s: Series): Side => {
        if (old.s === s) return old;
        /* 一根代表多久变了（盒子变宽变窄）：直接换过去 */
        const fits = alike(old.s, s);
        const was = fits && old.s.segs.map((seg, j) => seg.map((_, i) => partOf(old, j, i, now)));
        return { s, was: was || null, move: tween(0, 1, was ? DATA_MS : 0) };
      };
      const page = side(cur.sides[1], next.page);
      const card = alike(next.card, next.page) ? page : side(cur.sides[0], next.card);
      this.layers = [
        ...this.layers.slice(0, -1),
        { ...cur, sides: [card, page], cuts: cutsBetween(card, page) },
      ];
    } else {
      /* 换掉的从此刻的高、深浅接着走；半路又换回来的也是 */
      const back = next && this.layers.find((l) => l.key === next.key);
      this.layers = this.layers
        .filter((l) => l !== back)
        .map((l) => ({
          ...l,
          grow: tween(valueOf(l.grow, now), 0, SWAP_MS),
          seen: tween(valueOf(l.seen, now), 0, SWAP_MS),
        }));
      if (next) {
        const still = (s: Series): Side => ({ s, was: null, move: tween(0, 1, 0) });
        const page = still(next.page);
        const card = alike(next.card, next.page) ? page : still(next.card);
        this.layers.push({
          key: next.key,
          sides: [card, page],
          cuts: cutsBetween(card, page),
          grow: tween(back ? valueOf(back.grow, now) : 0, 1, SWAP_MS),
          seen: tween(back ? valueOf(back.seen, now) : 1, 1, SWAP_MS),
        });
      }
    }
    this.shown = next;
    this.reflow();
    this.run();
  }

  /** 指着第几根 */
  point(i: number) {
    if (this.scene.hot === i) return;
    this.scene = { ...this.scene, hot: i };
    if (!this.away()) this.paint();
  }
  /** 横着第 x 个像素对着哪一根；还没到的、有记录以前的不算，是 -1 */
  at(x: number): number {
    const s = this.layers.at(-1)?.sides[this.full ? 1 : 0].s;
    if (!s || !this.shown) return -1;
    const left = this.w - this.inner();
    const i = Math.floor(((x - left) / this.inner()) * s.n);
    return i >= s.first && i <= s.now ? i : -1;
  }
  /** 第 i 根的中间离盒子左边多远 */
  middle(i: number): number {
    const n = this.layers.at(-1)?.sides[this.full ? 1 : 0].s.n ?? 1;
    return this.w - this.inner() + ((i + 0.5) / n) * this.inner();
  }

  /** 外壳逐帧叫：按这个大小画 */
  draw = (w: number, h: number, k: number) => {
    this.last = [w, h, k];
    this.paint();
  };

  private away = () => this.canvas.parentElement !== this.host;
  private measure = (text: string) => {
    let w = this.widths.get(text);
    if (w === undefined) this.widths.set(text, (w = this.c.measureText(text).width));
    return w;
  };
  /** 时间轴写哪几个、纵轴留多宽：数、大小、字体变了才重算 */
  private reflow = (e?: Event) => {
    const { c, shown } = this;
    c.font = this.font;
    if (e) this.widths.clear();
    const axis: AxisText[] = [];
    let since: Scene['since'] = null;
    let gutter = GUTTER;
    if (shown) {
      const { top } = shown.page;
      const widest = Math.max(...[top / 2, top].map((v) => this.measure(abbrCount(v))));
      gutter = Math.max(GUTTER, Math.ceil(widest) + 12);
      const pick = (s: Series, inner: number, step: number) =>
        new Set(pickMarks(s.bins.marks, s.n, inner, step, this.measure));
      const inCard = pick(shown.card, cardWidth, MARK_STEP.card);
      const inPage = this.full
        ? pick(shown.page, this.w - gutter, MARK_STEP.page)
        : new Set<number>();
      const add = (s: Series, card: Set<number>, page: Set<number>) =>
        s.bins.marks.forEach((mark, i) => {
          if (card.has(i) || page.has(i))
            axis.push({
              mark,
              n: s.n,
              width: this.measure(mark.text),
              card: card.has(i),
              page: page.has(i),
            });
        });
      const none = new Set<number>();
      /* 今天两边的根数不同，钟点在同样的地方 */
      if (shown.card.unit === shown.page.unit) add(shown.page, inCard, inPage);
      else {
        add(shown.card, inCard, none);
        add(shown.page, none, inPage);
      }
      const { n, first } = shown.page;
      const width = this.measure(shown.since);
      const room = (inner: number) => (first / n) * inner > width + 20;
      if (first > 0)
        since = {
          text: shown.since,
          width,
          n,
          first,
          card: room(cardWidth),
          page: this.full && room(this.w - gutter),
        };
    }
    this.scene = { ...this.scene, layers: this.layers, axis, since, gutter };
    this.paint();
  };
  private paint() {
    if (!this.w) return;
    /* 停着时照盒子的大小画；在外壳手里时照它上一次给的 */
    const [w, h, k] = this.away() ? this.last : [this.w, this.h, this.full ? 1 : 0];
    const dpr = window.devicePixelRatio || 1;
    this.c.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    paint(this.c, this.scene, w, h, k, dpr, this.ink, performance.now());
  }
  /** 有东西在走就一直画；在外壳手里时由它画，这里只等 */
  private run() {
    if (this.raf) return;
    const step = () => {
      const now = performance.now();
      const busy = this.layers.some(
        (l) =>
          running(l.grow, now) || running(l.seen, now) || l.sides.some((s) => running(s.move, now)),
      );
      if (!busy) {
        this.layers = this.layers.filter((l) => l.seen.to > 0);
        this.scene = { ...this.scene, layers: this.layers };
      }
      if (!this.away()) this.paint();
      this.raf = busy ? requestAnimationFrame(step) : 0;
    };
    this.raf = requestAnimationFrame(step);
  }
}
