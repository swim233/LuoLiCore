import type { FrameSpec, Halo, Rect } from './morph';

/* 外框的另一种做法：一圈只动 transform、opacity 的小件（四条边线、四个圆角、两条交叉的底、上沿的高光），每一帧由进度 p 算出各件的 transform，
   不走 Motion 的 layout 投影，所以没有每帧重新栅格（小件都是纯色，栅格一次就够）。
   防黑边：小件的元素本身取它最大时的大小，transform 只缩小、不放大（小数缩放下 1px 的元素放大几百倍，凑整的误差会被放大成缺口）。
   颜色过渡：两端颜色、圆角不一样时摆两套小件（起点那套垫在下面，终点那套淡入盖上去）。
   外面的亮边（一圈 1 像素的线加一团光晕）是一个元素的 box-shadow，每一帧按外框此刻的矩形写它的位置和大小，颜色在两端的亮边之间换：
   它里面是空的，只画外面，每帧重画的是一个模糊的阴影，不是内容；两头真实的光面（卡片、全屏窗口）的亮边也是这样的 box-shadow，换手时接得上。 */
const SH_T = 1,
  SH_O = 0.5,
  SH_BAND = 3;
type GeoKey = 'fa' | 'fb' | 'lt' | 'lb' | 'll' | 'lr';
type Geo = Record<GeoKey, number[]>;
function geo(R: Rect, p: number): Geo {
  const L = R.left,
    T = R.top,
    W = R.width,
    H = R.height,
    t = SH_T,
    o = SH_O;
  return {
    fa: [L + p - o, T, W - 2 * p + 2 * o, H],
    fb: [L, T + p - o, W, H - 2 * p + 2 * o],
    lt: [L + p, T, W - 2 * p, t],
    lb: [L + p, T + H - t, W - 2 * p, t],
    ll: [L, T + p, t, H - 2 * p],
    lr: [L + W - t, T + p, t, H - 2 * p],
  };
}
const corner = (R: Rect, c: number, k: string) =>
  ({
    tl: [R.left, R.top],
    tr: [R.left + R.width - c, R.top],
    bl: [R.left, R.top + R.height - c],
    br: [R.left + R.width - c, R.top + R.height - c],
  })[k]!;
const px = (v: number) => v.toFixed(2) + 'px';
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const rectAt = (A: Rect, B: Rect, p: number): Rect => ({
  left: lerp(A.left, B.left, p),
  top: lerp(A.top, B.top, p),
  width: lerp(A.width, B.width, p),
  height: lerp(A.height, B.height, p),
});
const mixColor = (a: Halo['ring'], b: Halo['ring'], t: number) =>
  `rgba(${[0, 1, 2].map((i) => lerp(a[i], b[i], t).toFixed(1)).join(',')},${lerp(a[3], b[3], t).toFixed(3)})`;
const rgb = (s: string) => (s.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
const close = (a: string, b: string) => {
  if (a === b) return true;
  const x = rgb(a),
    y = rgb(b);
  return x.length === 3 && y.length === 3 && x.every((v, i) => Math.abs(v - y[i]) <= 2);
};

interface Piece {
  el: HTMLElement;
  kind: 'flat' | 'corner';
  key: string;
  rad: number;
  base?: number[];
  op: [number, number];
}
export function createShell(host: HTMLElement, A: FrameSpec, B: FrameSpec) {
  host.textContent = '';
  const ra = Math.max(0, Math.min(A.radius, A.width / 2, A.height / 2)),
    rb = Math.max(0, Math.min(B.radius, B.width / 2, B.height / 2));
  const radDiff = Math.abs(ra - rb) >= 0.5;
  const differ = radDiff || !close(A.bg, B.bg) || !close(A.bd, B.bd);
  const sets = [{ rad: ra, bg: A.bg, bd: A.bd, over: false }];
  if (differ) sets.push({ rad: rb, bg: B.bg, bd: B.bd, over: true });
  const pieces: Piece[] = [];
  const mk = (css: Partial<CSSStyleDeclaration>, cls: string) => {
    const i = document.createElement('i');
    i.className = cls;
    Object.assign(i.style, css);
    host.append(i);
    return i;
  };
  const bw: Record<string, string> = {
    tl: `${SH_T}px 0 0 ${SH_T}px`,
    tr: `${SH_T}px ${SH_T}px 0 0`,
    br: `0 ${SH_T}px ${SH_T}px 0`,
    bl: `0 0 ${SH_T}px ${SH_T}px`,
  };
  const brad = (k: string, c: number) =>
    ({ tl: `${c}px 0 0 0`, tr: `0 ${c}px 0 0`, br: `0 0 ${c}px 0`, bl: `0 0 0 ${c}px` })[k]!;
  /* 叠放顺序：先铺所有的底（两套），再画所有的边线（两套），最后是边角的圆环。
     不这样排，to 那套半透明的底会盖在 from 那套已经画好的边线上，中点处线的颜色被底冲淡（实测只有两端的约 80%） */
  const setsGeo = sets.map((S) => ({ S, g0: geo(A, S.rad), g1: geo(B, S.rad) }));
  /* band：线不用元素的底色画，用元素里面的一条 inset 阴影（box-shadow: inset 0 1px 0）。
     元素的底色画在取整到整个设备像素的矩形里，1px 的线在 125% 缩放下只有 1 个设备像素厚；真卡片、真窗口上沿的高光就是这样的 inset 阴影，不取整，是 1.25 个设备像素厚。
     所以上沿高光用 band：元素取 SH_BAND 这么高（高出的部分透明），线在最上面 1px，厚度和真的一样 */
  const flatPiece = (
    S: { rad: number },
    g0: Geo,
    g1: Geo,
    key: GeoKey,
    color: string,
    op: [number, number],
    band = false,
  ) => {
    const base = [Math.max(g0[key][2], g1[key][2], 1), Math.max(g0[key][3], g1[key][3], 1)];
    const el = mk(
      {
        position: 'absolute',
        left: '0',
        top: '0',
        transformOrigin: '0 0',
        width: px(base[0]),
        height: band ? `${SH_BAND}px` : px(base[1]),
        ...(band ? { boxShadow: `inset 0 ${SH_T}px 0 ${color}` } : { backgroundColor: color }),
      },
      'fs-flat',
    );
    pieces.push({ el, kind: 'flat', key, rad: S.rad, base, op });
  };
  for (const { S, g0, g1 } of setsGeo) {
    const fillOp: [number, number] = S.over ? [0, 1] : [1, 1];
    const cfOp: [number, number] = S.over ? [0, 1] : radDiff ? [1, 0] : [1, 1];
    for (const key of ['fa', 'fb'] as const) flatPiece(S, g0, g1, key, S.bg, fillOp);
    if (S.rad < 0.5) continue;
    for (const k of ['tl', 'tr', 'bl', 'br']) {
      const f = mk(
        {
          position: 'absolute',
          left: '0',
          top: '0',
          width: S.rad + 'px',
          height: S.rad + 'px',
          backgroundColor: S.bg,
          borderRadius: brad(k, S.rad),
        },
        'fs-corner',
      );
      pieces.push({ el: f, kind: 'corner', key: k, rad: S.rad, op: cfOp });
    }
  }
  /* 边线：半径相同时，颜色是不透明的，from 那套垫底不动、to 那套淡入盖上去，混出来正好是两端颜色的线性插值，中间不会变暗。
     （第 4.1 版是两套互相淡入淡出，中点处两层各只剩一部分，线的颜色只有两端的约 75%。）半径不同时两套线的位置对不上，只能互相淡入淡出 */
  const lineOpOf = (S: (typeof sets)[number]): [number, number] =>
    !differ ? [1, 1] : radDiff ? (S.over ? [0, 1] : [1, 0]) : S.over ? [0, 1] : [1, 1];
  for (const { S, g0, g1 } of setsGeo)
    for (const key of ['lt', 'lb', 'll', 'lr'] as const)
      flatPiece(S, g0, g1, key, S.bd, lineOpOf(S));
  for (const { S } of setsGeo) {
    if (S.rad < 0.5) continue;
    for (const k of ['tl', 'tr', 'bl', 'br']) {
      const r = mk(
        {
          position: 'absolute',
          left: '0',
          top: '0',
          width: S.rad + 'px',
          height: S.rad + 'px',
          boxSizing: 'border-box',
          borderStyle: 'solid',
          borderColor: S.bd,
          borderWidth: bw[k],
          borderRadius: brad(k, S.rad),
          backgroundColor: 'transparent',
        },
        'fs-corner',
      );
      pieces.push({ el: r, kind: 'corner', key: k, rad: S.rad, op: lineOpOf(S) });
    }
  }
  /* 外面的亮边：垫在最下面。只有一头有时，另一头照它的颜色（外框整体的透明度另外在走） */
  const ha = A.halo ?? B.halo;
  const hb = B.halo ?? A.halo;
  /* 上沿的高光（里面）：一条 1 像素厚的平线加左右两个圆角的上边（都是 inset 阴影，见 flatPiece 的 band），画在所有边线的上面，颜色是光的颜色占几成（Halo.top，入场着的卡片比平时浓）。
     两头颜色和圆角都一样（平常的情形）：一套，随进度换不透明度（两头的浓度不同）；不一样：两套互相淡入淡出。
     不画的话，打开的第一帧、还原的最后一帧，上沿这一道高光当场出现、消失（真卡片、真窗口上有，外框上没有） */
  if (ha && hb) {
    const [a0, a1] = [ha.top[3], hb.top[3]];
    const aMax = Math.max(a0, a1);
    const rgba = (h: Halo['top'], a: number) =>
      `rgba(${h[0].toFixed(1)}, ${h[1].toFixed(1)}, ${h[2].toFixed(1)}, ${a.toFixed(4)})`;
    const same = [0, 1, 2].every((i) => Math.abs(ha.top[i] - hb.top[i]) <= 2);
    let tops: { rad: number; color: string; op: [number, number] }[] = [];
    if (aMax > 0 && !radDiff && same)
      tops = [{ rad: ra, color: rgba(ha.top, aMax), op: [a0 / aMax, a1 / aMax] }];
    else if (aMax > 0) {
      if (a0 > 0) tops.push({ rad: ra, color: rgba(ha.top, a0), op: [1, 0] });
      if (a1 > 0) tops.push({ rad: rb, color: rgba(hb.top, a1), op: [0, 1] });
    }
    for (const t of tops) {
      flatPiece(t, geo(A, t.rad), geo(B, t.rad), 'lt', t.color, t.op, true);
      if (t.rad < 0.5) continue;
      for (const k of ['tl', 'tr']) {
        const c = mk(
          {
            position: 'absolute',
            left: '0',
            top: '0',
            width: t.rad + 'px',
            height: t.rad + 'px',
            boxSizing: 'border-box',
            borderRadius: brad(k, t.rad),
            boxShadow: `inset 0 ${SH_T}px 0 ${t.color}`,
          },
          'fs-corner',
        );
        pieces.push({ el: c, kind: 'corner', key: k, rad: t.rad, op: t.op });
      }
    }
  }
  const halo = ha && hb ? document.createElement('i') : null;
  if (halo) {
    halo.className = 'fs-halo';
    Object.assign(halo.style, { position: 'absolute', left: '0', top: '0' });
    host.prepend(halo);
  }
  let lastP = -1;
  return {
    /* p：0 在起点、1 在终点 */
    update(p: number, Rin?: Rect) {
      const R = Rin ?? rectAt(A, B, p);
      host.style.opacity = String(lerp(A.opacity, B.opacity, p));
      if (halo && ha && hb) {
        const t = halo.style;
        t.transform = `translate(${px(R.left)}, ${px(R.top)})`;
        t.width = px(R.width);
        t.height = px(R.height);
        t.borderRadius = px(lerp(A.radius, B.radius, p));
        t.boxShadow = `0 0 0 1px ${mixColor(ha.ring, hb.ring, p)}, 0 0 30px -6px ${mixColor(ha.glow, hb.glow, p)}`;
      }
      const gcache = new Map<number, Geo>();
      for (const pc of pieces) {
        if (pc.kind === 'flat') {
          let g = gcache.get(pc.rad);
          if (!g) {
            g = geo(R, pc.rad);
            gcache.set(pc.rad, g);
          }
          const a = g[pc.key as keyof Geo];
          pc.el.style.transform = `translate(${px(a[0])}, ${px(a[1])}) scale(${(Math.max(0, a[2]) / pc.base![0]).toFixed(5)}, ${(Math.max(0, a[3]) / pc.base![1]).toFixed(5)})`;
        } else {
          const a = corner(R, pc.rad, pc.key);
          pc.el.style.transform = `translate(${px(a[0])}, ${px(a[1])})`;
        }
        if (pc.op[0] !== pc.op[1] && p !== lastP)
          pc.el.style.opacity = String(lerp(pc.op[0], pc.op[1], p));
      }
      lastP = p;
    },
  };
}
