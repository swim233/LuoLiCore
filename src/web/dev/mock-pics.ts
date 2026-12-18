/* 开发模式里的图：现画的 SVG，用文件名带着画什么（种类、两个色相、宽高、图上的字），取文件的模拟接口（files-plugin.ts）照名字画出来，
   所以它和真的图一样有地址（/api/files/<名字>）、能下载、能按名字取详情。不放图片文件、不访问外网。
   没有浏览器的东西（node 里的开发服务插件也用它）。
   种类：grad 渐变加一行字（缩略图里认得出是哪张）；wide 横的大图（风景，带刻度，放大看得出细节）；tall 竖的长图（一屏一屏的标记）；
   shot 有小字的截图（一个编辑器的窗口，小字放大才读得清）；tiny 比窗口小的小图；sticker 贴纸（透明底）。 */

export type PicKind = 'grad' | 'wide' | 'tall' | 'shot' | 'tiny' | 'sticker';
export interface PicSpec {
  kind: PicKind;
  h1: number;
  h2: number;
  w: number;
  h: number;
  label: string;
}

/* ---------- 名字 ---------- */
const b64 = (s: string) => {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64 = (s: string) => {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

/** 文件存储里的名字：mock-pic-<种类>-<色相1>-<色相2>-<宽>x<高>-<图上的字（base64url）>.svg */
export function picName(p: PicSpec): string {
  return `mock-pic-${p.kind}-${p.h1}-${p.h2}-${p.w}x${p.h}-${b64(p.label)}.svg`;
}
const NAME = /^mock-pic-([a-z]+)-(\d+)-(\d+)-(\d+)x(\d+)-([\w-]*)\.svg$/;
/** 名字里的图的样子；不是这种名字是 null */
export function parsePicName(name: string): PicSpec | null {
  const m = NAME.exec(name);
  if (!m) return null;
  try {
    return {
      kind: m[1] as PicKind,
      h1: Number(m[2]),
      h2: Number(m[3]),
      w: Number(m[4]),
      h: Number(m[5]),
      label: unb64(m[6]!),
    };
  } catch {
    return null;
  }
}

/* ---------- 画 ---------- */
const esc = (s: string) => s.replace(/[<&>]/g, '');
const head = (w: number, h: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`;

function grad(p: PicSpec): string {
  const { w, h, h1, h2 } = p;
  return (
    head(w, h) +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="hsl(${h1},45%,22%)"/><stop offset="1" stop-color="hsl(${h2},50%,35%)"/></linearGradient>` +
    `<radialGradient id="a" cx=".7" cy=".3" r=".6"><stop offset="0" stop-color="hsl(${h2},80%,75%)" stop-opacity=".9"/><stop offset="1" stop-color="hsl(${h2},80%,75%)" stop-opacity="0"/></radialGradient>` +
    `<radialGradient id="b" cx=".2" cy=".8" r=".7"><stop offset="0" stop-color="hsl(${h1},60%,45%)" stop-opacity=".95"/><stop offset="1" stop-color="hsl(${h1},60%,45%)" stop-opacity="0"/></radialGradient></defs>` +
    `<rect width="100%" height="100%" fill="url(#g)"/><rect width="100%" height="100%" fill="url(#b)"/><rect width="100%" height="100%" fill="url(#a)"/>` +
    `<text x="${w * 0.03}" y="${h * 0.96}" font-family="sans-serif" font-size="${Math.round(h / 14)}" fill="rgba(255,255,255,.8)">${esc(p.label)}</text></svg>`
  );
}

/** 横的大图：傍晚的湖和远山，底边一条带刻度的尺（放大才看得清每一格的字） */
function wide(p: PicSpec): string {
  const { w, h, h1, h2 } = p;
  const ticks: string[] = [];
  for (let x = 0; x <= w; x += 20) {
    const long = x % 100 === 0;
    ticks.push(
      `<line x1="${x}" y1="${h - 56}" x2="${x}" y2="${h - (long ? 40 : 48)}" stroke="rgba(255,255,255,.7)" stroke-width="1"/>`,
    );
    if (long)
      ticks.push(
        `<text x="${x + 3}" y="${h - 26}" font-family="monospace" font-size="13" fill="rgba(255,255,255,.85)">${x}</text>`,
      );
  }
  const ridge = (y: number, amp: number, k: number, fill: string) => {
    const pts = [`0,${h}`];
    for (let x = 0; x <= w; x += 40)
      pts.push(
        `${x},${Math.round(y + Math.sin(x / k) * amp + Math.sin(x / (k * 0.37)) * amp * 0.4)}`,
      );
    pts.push(`${w},${h}`);
    return `<polygon points="${pts.join(' ')}" fill="${fill}"/>`;
  };
  return (
    head(w, h) +
    `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${h1},55%,18%)"/><stop offset=".6" stop-color="hsl(${h2},70%,48%)"/><stop offset="1" stop-color="hsl(${h2},80%,70%)"/></linearGradient>` +
    `<radialGradient id="u" cx=".7" cy=".52" r=".25"><stop offset="0" stop-color="#fff3c4"/><stop offset=".3" stop-color="hsl(${h2},95%,75%)" stop-opacity=".9"/><stop offset="1" stop-color="hsl(${h2},95%,75%)" stop-opacity="0"/></radialGradient></defs>` +
    `<rect width="${w}" height="${h}" fill="url(#s)"/><rect width="${w}" height="${h}" fill="url(#u)"/>` +
    `<circle cx="${w * 0.7}" cy="${h * 0.52}" r="${h * 0.035}" fill="#fff6d6"/>` +
    ridge(h * 0.6, h * 0.05, 90, `hsl(${h1},40%,22%)`) +
    ridge(h * 0.68, h * 0.04, 70, `hsl(${h1},45%,15%)`) +
    ridge(h * 0.78, h * 0.02, 50, `hsl(${h1},50%,9%)`) +
    ticks.join('') +
    `<text x="${w * 0.03}" y="${h * 0.1}" font-family="sans-serif" font-size="${Math.round(h / 16)}" font-weight="600" fill="rgba(255,255,255,.92)">${esc(p.label)}</text></svg>`
  );
}

/** 竖的长图：一屏一屏的标记，每 200 像素一条带，左边一把尺 */
function tall(p: PicSpec): string {
  const { w, h, h1, h2 } = p;
  const bands: string[] = [];
  for (let y = 0; y < h; y += 200) {
    const k = y / 200;
    bands.push(
      `<rect x="0" y="${y}" width="${w}" height="200" fill="hsl(${(h1 + k * ((h2 - h1) / Math.max(1, h / 200))) % 360},45%,${18 + (k % 2) * 4}%)"/>` +
        `<text x="64" y="${y + 70}" font-family="sans-serif" font-size="34" font-weight="600" fill="rgba(255,255,255,.92)">${k + 1} / ${Math.ceil(h / 200)}</text>` +
        `<text x="64" y="${y + 110}" font-family="monospace" font-size="16" fill="rgba(255,255,255,.7)">y = ${y} – ${y + 200}</text>` +
        `<circle cx="${w - 90}" cy="${y + 100}" r="${30 + (k % 3) * 8}" fill="none" stroke="rgba(255,255,255,.55)" stroke-width="3"/>`,
    );
  }
  const ruler: string[] = [];
  for (let y = 0; y <= h; y += 25)
    ruler.push(
      `<line x1="0" y1="${y}" x2="${y % 100 === 0 ? 40 : 24}" y2="${y}" stroke="rgba(255,255,255,.6)" stroke-width="1"/>`,
    );
  return (
    head(w, h) +
    bands.join('') +
    ruler.join('') +
    `<text x="64" y="${h - 30}" font-family="sans-serif" font-size="22" fill="rgba(255,255,255,.8)">${esc(p.label)}</text></svg>`
  );
}

/** 不换行的空格：SVG 的 tspan 里连着的空格会被合并，缩进、对齐要靠它 */
const NBSP = String.fromCharCode(0xa0);
const CODE = [
  ['const', ' viewer = ', 'openViewer', '({ items, index, getThumb });'],
  ['if', ' (!items.length) ', 'return', ';'],
  ['// 小图不在页面上时，关闭改成淡出'],
  ['const', ' rect = thumb?.', 'getBoundingClientRect', '();'],
  ['const', ' k = ', 'Math.max', '(rect.width / box.width, rect.height / box.height);'],
  ['style.', 'transform', ' = `translate(${x}px, ${y}px) scale(${k})`;'],
  ['for', ' (const item of items) {'],
  ['  if (item.description?.state === ', "'pending'", ') wait(item);'],
  ['  else show(item, { zoom: ', 'fit', ' });'],
  ['}'],
  ['// 滚轮以光标所在处为中心缩放，最大是原图的 4 倍'],
  ['function', ' zoomAt(view, scale, px, py) {'],
  ['  const next = clamp(scale, min, max);'],
  ['  return { k: next, x: px - (px - view.x) * (next / view.k) };'],
  ['}'],
  ['export', ' const MAX = 4;   ', '// ← 看看这行小字读得清不清楚'],
  ['const', ' labels = { close: ', "'关闭'", ', copy: ', "'复制图片'", ' };'],
  ['type', ' Item = { key: string; src: string; width?: number };'],
  ['await', ' navigator.clipboard.write([new ClipboardItem({ [type]: blob })]);'],
  ['catch', ' (e) { toast(', "'复制失败'", '); }'],
];
/** 有小字的截图：一个编辑器的窗口（侧栏、标签、几十行小字的代码），字小到要放大才读得清 */
function shot(p: PicSpec): string {
  const { w, h, h1, h2 } = p;
  const lines: string[] = [];
  const colors = [`hsl(${h2},70%,70%)`, '#e6edf3', `hsl(${h1},70%,72%)`, '#a5d6a7'];
  CODE.forEach((segs, i) => {
    const y = 130 + i * 24;
    lines.push(
      `<text x="64" y="${y}" font-family="monospace" font-size="12" fill="#586069" text-anchor="end" transform="translate(0,0)">${i + 1}</text>`,
    );
    const spans = segs
      .map((s, k) => {
        const comment = s.trim().startsWith('//');
        const color = comment ? '#6e7681' : colors[k % colors.length];
        return `<tspan fill="${color}">${esc(s).replace(/ /g, NBSP)}</tspan>`;
      })
      .join('');
    lines.push(
      `<text x="84" y="${y}" font-family="monospace" font-size="13" xml:space="preserve">${spans}</text>`,
    );
  });
  const side = [
    'viewer',
    '  ImageViewer.tsx',
    '  zoom-math.ts',
    '  morph-math.ts',
    'chat',
    '  Pic.tsx',
    '  Bubble.tsx',
    'overlay',
    '  ProfileCard.tsx',
  ]
    .map(
      (s, i) =>
        `<text x="${20 + (s.startsWith(' ') ? 14 : 0)}" y="${116 + i * 22}" font-family="sans-serif" font-size="12" fill="${s.startsWith(' ') ? '#9da7b3' : '#c9d1d9'}">${esc(s.trim())}</text>`,
    )
    .join('');
  return (
    head(w, h) +
    `<rect width="${w}" height="${h}" fill="#0d1117"/>` +
    `<rect width="${w}" height="40" fill="#161b22"/>` +
    ['#ff5f57', '#febc2e', '#28c840']
      .map((c, i) => `<circle cx="${22 + i * 22}" cy="20" r="6.5" fill="${c}"/>`)
      .join('') +
    `<text x="${w / 2}" y="25" font-family="sans-serif" font-size="13" fill="#8b949e" text-anchor="middle">${esc(p.label)}</text>` +
    `<rect x="0" y="40" width="200" height="${h - 40}" fill="#10151c"/>` +
    `<rect x="200" y="40" width="${w - 200}" height="34" fill="#161b22"/>` +
    `<text x="216" y="62" font-family="sans-serif" font-size="12" fill="#c9d1d9">ImageViewer.tsx</text>` +
    `<line x1="200" y1="74" x2="${w}" y2="74" stroke="#30363d"/>` +
    `<g transform="translate(200,0)">${lines.join('')}</g>` +
    side +
    `<rect x="0" y="${h - 24}" width="${w}" height="24" fill="#1f6feb"/>` +
    `<text x="14" y="${h - 8}" font-family="sans-serif" font-size="11" fill="#fff">detail-popup · UTF-8 · LF · TypeScript React</text></svg>`
  );
}

function tiny(p: PicSpec): string {
  const { w, h, h1, h2 } = p;
  return (
    head(w, h) +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h1},60%,40%)"/><stop offset="1" stop-color="hsl(${h2},65%,28%)"/></linearGradient></defs>` +
    `<rect width="${w}" height="${h}" rx="12" fill="url(#g)"/>` +
    `<circle cx="${w / 2}" cy="${h * 0.42}" r="${h * 0.22}" fill="none" stroke="rgba(255,255,255,.85)" stroke-width="6"/>` +
    `<path d="M${w / 2 - h * 0.09} ${h * 0.42}l${h * 0.06} ${h * 0.07} ${h * 0.13} -${h * 0.14}" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<text x="${w / 2}" y="${h * 0.88}" font-family="sans-serif" font-size="${Math.round(h / 9)}" fill="rgba(255,255,255,.88)" text-anchor="middle">${esc(p.label)}</text></svg>`
  );
}

/** 贴纸：透明的底，一只圆脸的猫 */
function sticker(p: PicSpec): string {
  const { w, h, h1, h2 } = p;
  const s = w / 512;
  return (
    head(w, h) +
    `<g transform="scale(${s})">` +
    `<path d="M120 190 L150 60 L240 130Z M392 190 L362 60 L272 130Z" fill="hsl(${h1},70%,72%)" stroke="#2a2233" stroke-width="10" stroke-linejoin="round"/>` +
    `<circle cx="256" cy="270" r="170" fill="hsl(${h1},75%,82%)" stroke="#2a2233" stroke-width="10"/>` +
    `<ellipse cx="195" cy="260" rx="22" ry="30" fill="#2a2233"/><ellipse cx="317" cy="260" rx="22" ry="30" fill="#2a2233"/>` +
    `<circle cx="203" cy="248" r="8" fill="#fff"/><circle cx="325" cy="248" r="8" fill="#fff"/>` +
    `<ellipse cx="160" cy="315" rx="26" ry="16" fill="hsl(${h2},90%,76%)" opacity=".75"/><ellipse cx="352" cy="315" rx="26" ry="16" fill="hsl(${h2},90%,76%)" opacity=".75"/>` +
    `<path d="M236 300 Q256 322 276 300" fill="none" stroke="#2a2233" stroke-width="9" stroke-linecap="round"/>` +
    `<path d="M256 285 L246 297 L266 297Z" fill="#2a2233"/>` +
    `<path d="M120 290 L60 280 M120 310 L58 318 M392 290 L452 280 M392 310 L454 318" stroke="#2a2233" stroke-width="7" stroke-linecap="round"/>` +
    `<text x="256" y="480" font-family="sans-serif" font-size="52" font-weight="700" fill="#fff" stroke="#2a2233" stroke-width="10" stroke-linejoin="round" paint-order="stroke" text-anchor="middle">${esc(p.label)}</text></g></svg>`
  );
}

const DRAW: Record<PicKind, (p: PicSpec) => string> = { grad, wide, tall, shot, tiny, sticker };
/** 画一张图（SVG 文字） */
export const picSvg = (p: PicSpec): string => DRAW[p.kind](p);
